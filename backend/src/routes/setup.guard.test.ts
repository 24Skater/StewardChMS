import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import app from '../app.js'
import { signToken } from '../lib/auth.js'
import { TEST_ORG_ID } from '../testing/org.js'

const prisma = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)

const tokenWith = (permissions: string[]) =>
  signToken({
    userId: 'setup-guard-user',
    email: 'setup-guard@test.example.com',
    orgId: TEST_ORG_ID,
    roles: [],
    permissions,
    isPrimaryAdmin: false,
  }).accessToken

const step4 = () => request(app).post('/api/setup/step4').send({ emailProvider: 'none' })

describe('the setup wizard after step 1', () => {
  afterEach(() => vi.unstubAllEnvs())

  afterAll(async () => {
    if (!process.env.DATABASE_URL) return
    await prisma.setting.deleteMany({ where: { orgId: TEST_ORG_ID, category: { in: ['email', 'setup'] } } })
    await prisma.$disconnect()
  })

  withDb.each(['step2', 'step3', 'step4', 'complete'])('refuses %s without a sign-in', async (step) => {
    const res = await request(app).post(`/api/setup/${step}`).send({ churchName: 'X' })
    expect(res.status).toBe(401)
  })

  withDb('does not show the summary without a sign-in', async () => {
    expect((await request(app).get('/api/setup/summary')).status).toBe(401)
  })

  withDb.each([
    ['post', 'step2'],
    ['post', 'step3'],
    ['post', 'step4'],
    ['post', 'complete'],
    ['get', 'summary'],
  ] as const)('refuses %s %s from someone who is not an administrator', async (method, step) => {
    const res = await request(app)[method](`/api/setup/${step}`).set('Authorization', `Bearer ${tokenWith([])}`)
    expect(res.status).toBe(403)
  })

  withDb('has no step 1 on the platform, where the console creates the church', async () => {
    vi.stubEnv('PLATFORM_ROOT_DOMAIN', 'example.test')
    const res = await request(app)
      .post('/api/setup/step1')
      .set('Host', 'test-stewardchms.app.example.test')
      .send({ email: 'stranger@example.test', password: 'Stranger-Passw0rd!', name: 'Stranger' })
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('Setup is not available here. Your church was set up for you.')
  })

  withDb('lets an administrator save the email step', async () => {
    const res = await step4().set('Authorization', `Bearer ${tokenWith(['admin.access'])}`)
    expect(res.status).toBe(200)
  })
})
