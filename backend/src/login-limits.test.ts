/**
 * The limits on guessing one account's password and on asking for reset emails.
 * The counters live in the limiters, so each case builds its own app. Each
 * X-Forwarded-For address is another visitor.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { TEST_ORG_ID } from './testing/org.js'

const ADMIN = 'limit-admin@example.com'
const OTHER = 'limit-other@example.com'
const PASSWORD = 'correct-horse-battery'

async function freshApp() {
  vi.resetModules()
  // The database client outlives a module reset and would read the old tenancy context.
  delete (globalThis as { prisma?: unknown }).prisma
  vi.stubEnv('TRUST_PROXY', '1')
  return (await import('./app.js')).default
}

type App = Awaited<ReturnType<typeof freshApp>>

let visitors = 0
const newAddress = () => `198.18.${Math.floor(++visitors / 250)}.${visitors % 250}`

const signIn = (app: App, email: unknown, password = 'wrong', from = newAddress()) =>
  request(app).post('/api/auth/login').set('X-Forwarded-For', from).send({ email, password })

/** Wrong passwords, five from each address so the per-address limit allows them. */
async function fail(app: App, email: string, times: number) {
  const senders = Array.from({ length: times / 5 }, () => newAddress())
  const failFive = async (from: string) => {
    for (let i = 0; i < 5; i++) expect((await signIn(app, email, 'wrong', from)).status).toBe(401)
  }
  while (senders.length > 0) await Promise.all(senders.splice(0, 20).map(failFive))
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.skipIf(!process.env.DATABASE_URL)('sign-in and reset limits', () => {
  const db = new PrismaClient()
  const emails = [ADMIN, OTHER]

  beforeAll(async () => {
    // A cheap hash: these cases check a password about a thousand times.
    const passwordHash = await bcrypt.hash(PASSWORD, 4)
    for (const email of emails) {
      await db.user.upsert({
        where: { email },
        update: { passwordHash },
        create: { email, passwordHash, memberships: { create: { orgId: TEST_ORG_ID } } },
      })
    }
  })

  afterAll(async () => {
    const users = await db.user.findMany({ where: { email: { in: emails } } })
    const ids = users.map((user) => user.id)
    await db.auditLog.deleteMany({ where: { orgId: TEST_ORG_ID, actorUserId: { in: ids } } })
    await db.user.deleteMany({ where: { id: { in: ids } } })
    await db.$disconnect()
  })

  it('stops an account after 500 failures, whatever the address', async () => {
    const app = await freshApp()
    await fail(app, ADMIN, 500)
    const refused = await signIn(app, ADMIN, PASSWORD)
    expect(refused.status).toBe(429)
    expect(refused.body.error).toMatch(/single sign-on/)
    expect((await signIn(app, OTHER, PASSWORD)).status).toBe(200)

    // Login matches the address exactly, so another spelling is another account.
    expect((await signIn(app, ADMIN.toUpperCase(), PASSWORD)).status).toBe(401)

    await fail(app, 'nobody@example.com', 500)
    const unknown = await signIn(app, 'nobody@example.com')
    expect(unknown.status).toBe(429)
    expect(unknown.body).toEqual(refused.body)
  }, 30_000)

  it('does not count refused, successful or invalid requests', async () => {
    const app = await freshApp()
    const attacker = newAddress()
    for (let i = 0; i < 5; i++) await signIn(app, ADMIN, 'wrong', attacker)
    for (let i = 0; i < 20; i++) {
      expect((await signIn(app, ADMIN, 'wrong', attacker)).status).toBe(429)
    }
    for (let i = 0; i < 10; i++) {
      expect((await signIn(app, ADMIN, PASSWORD)).status).toBe(200)
      expect((await signIn(app, ADMIN, '')).status).toBe(400)
      expect((await signIn(app, ` ${ADMIN}`)).status).toBe(400)
    }
    await fail(app, ADMIN, 495)
    expect((await signIn(app, ADMIN)).status).toBe(429)
  }, 30_000)

  it('copes with a missing, non-string or huge email', async () => {
    const app = await freshApp()
    for (const email of [undefined, null, 42, ['a@example.com'], { a: 1 }]) {
      expect((await signIn(app, email)).status).toBe(400)
    }
    const bare = await request(app).post('/api/auth/login').set('X-Forwarded-For', newAddress())
    expect(bare.status).toBe(400)
    expect((await signIn(app, `${'a'.repeat(200_000)}@example.com`)).status).toBe(401)
  })

  it('allows three reset requests an hour per address, known email or not', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const app = await freshApp()
    const forgot = (email: string, from: string) =>
      request(app).post('/api/auth/forgot-password').set('X-Forwarded-For', from).send({ email })

    for (const email of [ADMIN, 'nobody@example.com']) {
      const from = newAddress()
      for (let i = 0; i < 3; i++) expect((await forgot(email, from)).status).toBe(200)
      const refused = await forgot(email, from)
      expect(refused.status).toBe(429)
      expect(refused.body.error).toMatch(/password reset/)
      expect((await forgot(email, newAddress())).status).toBe(200)
      expect((await signIn(app, ADMIN, PASSWORD, from)).status).toBe(200)
    }
  })
})
