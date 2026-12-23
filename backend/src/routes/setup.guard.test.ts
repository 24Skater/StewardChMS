import { describe, it, expect, afterAll } from 'vitest'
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

  withDb('refuses someone who is not an administrator', async () => {
    const res = await step4().set('Authorization', `Bearer ${tokenWith([])}`)
    expect(res.status).toBe(403)
  })

  withDb('lets an administrator save the email step', async () => {
    const res = await step4().set('Authorization', `Bearer ${tokenWith(['admin.access'])}`)
    expect(res.status).toBe(200)
  })
})
