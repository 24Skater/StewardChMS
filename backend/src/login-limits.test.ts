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

// A mail server that accepts everything.
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: async () => ({}), close: () => {} }) },
}))

// Reset links need a mail account; nothing leaves this process.
process.env.EMAIL_SERVER_HOST = 'mail.example.net'
process.env.EMAIL_FROM = 'no-reply@example.net'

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

/** Moves the clock only: the limiters' windows are read from it, nothing waits. */
function hoursLater(hours: number) {
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now + hours * 60 * 60 * 1000)
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.skipIf(!process.env.DATABASE_URL)('sign-in and reset limits', () => {
  const db = new PrismaClient()
  const emails = [ADMIN, OTHER]

  /** The audit entries saying an address reached its limit. */
  const locks = (email: string) =>
    db.auditLog.findMany({
      where: {
        orgId: TEST_ORG_ID,
        action: 'LOGIN_FAILED',
        AND: [
          { metadata: { path: ['email'], equals: email } },
          { metadata: { path: ['reason'], equals: 'Too many failed sign-ins' } },
        ],
      },
    })
  const clearLocks = () =>
    db.auditLog.deleteMany({
      where: {
        orgId: TEST_ORG_ID,
        metadata: { path: ['reason'], equals: 'Too many failed sign-ins' },
      },
    })

  beforeAll(async () => {
    await clearLocks()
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
    await clearLocks()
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
    expect(refused.body.error).toBe(
      'Too many failed sign-ins for this email address. Try again later (it can take up to 24 hours), or use single sign-on if your church offers it. Resetting the password does not unlock it.'
    )
    expect((await signIn(app, OTHER, PASSWORD)).status).toBe(200)

    // Login matches the address exactly, so another spelling is another account.
    expect((await signIn(app, ADMIN.toUpperCase(), PASSWORD)).status).toBe(401)

    await fail(app, 'nobody@example.com', 500)
    const unknown = await signIn(app, 'nobody@example.com')
    expect(unknown.status).toBe(429)
    expect(unknown.body).toEqual(refused.body)
    // The headers are the caller's own address limit, not the account's.
    expect(unknown.headers['ratelimit-limit']).toBe('5')
    expect(unknown.headers['ratelimit-remaining']).toBe('4')
  }, 60_000)

  it('writes one audit entry per locked day, and unlocks after 24 hours', async () => {
    const app = await freshApp()
    const email = 'locked@example.com'
    await fail(app, email, 500)
    expect(await locks(email)).toHaveLength(0)
    for (let i = 0; i < 3; i++) expect((await signIn(app, email)).status).toBe(429)
    expect(await locks(email)).toHaveLength(1)

    hoursLater(23)
    expect((await signIn(app, email)).status).toBe(429)
    expect(await locks(email)).toHaveLength(1)

    hoursLater(2)
    await fail(app, email, 500)
    expect((await signIn(app, email)).status).toBe(429)
    expect(await locks(email)).toHaveLength(2)
  }, 60_000)

  it('leaves single sign-on open to an address refused for passwords', async () => {
    const app = await freshApp()
    const from = newAddress()
    for (let i = 0; i < 5; i++) await signIn(app, ADMIN, 'wrong', from)
    expect((await signIn(app, ADMIN, 'wrong', from)).status).toBe(429)
    // Both SSO routes count on one counter of their own, which starts untouched.
    for (const [path, left] of [['start', '4'], ['callback', '3']]) {
      const res = await request(app).get(`/api/auth/sso/${path}`).set('X-Forwarded-For', from)
      expect(res.status, path).not.toBe(429)
      expect(res.headers['ratelimit-remaining'], path).toBe(left)
    }
  })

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
  }, 60_000)

  it('copes with a missing, non-string or huge email', async () => {
    const app = await freshApp()
    for (const email of [undefined, null, 42, ['a@example.com'], { a: 1 }]) {
      expect((await signIn(app, email)).status).toBe(400)
    }
    const bare = await request(app).post('/api/auth/login').set('X-Forwarded-For', newAddress())
    expect(bare.status).toBe(400)
    expect((await signIn(app, `${'a'.repeat(200_000)}@example.com`)).status).toBe(401)
  })

  it('allows ten reset requests an hour per address, known email or not', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const app = await freshApp()
    const forgot = (email: string, from: string) =>
      request(app).post('/api/auth/forgot-password').set('X-Forwarded-For', from).send({ email })

    for (const email of [ADMIN, 'nobody@example.com']) {
      const from = newAddress()
      for (let i = 0; i < 10; i++) expect((await forgot(email, from)).status).toBe(200)
      const refused = await forgot(email, from)
      expect(refused.status).toBe(429)
      expect(refused.body.error).toBe(
        'Too many password reset requests from this network. Please try again in an hour.'
      )
      expect((await forgot(email, newAddress())).status).toBe(200)
      expect((await signIn(app, ADMIN, PASSWORD, from)).status).toBe(200)

      hoursLater(0.9)
      expect((await forgot(email, from)).status).toBe(429)
      hoursLater(0.2)
      expect((await forgot(email, from)).status).toBe(200)
      vi.useRealTimers()
    }
  })
})
