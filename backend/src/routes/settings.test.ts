import { describe, it, expect, afterAll } from 'vitest'
import { TEST_ORG_ID } from '../testing/org.js'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import app from '../app.js'
import { signToken } from '../lib/auth.js'

const DATABASE_URL = process.env.DATABASE_URL
const describeWithDb = DATABASE_URL ? describe : describe.skip

const token = signToken({
  orgId: TEST_ORG_ID,
  userId: 'test-user-id',
  email: 'test@example.com',
  roles: ['admin'],
  permissions: ['admin.access'],
}).accessToken

const CATEGORY = `settings-test-${Date.now()}`

describeWithDb('Settings API: saving', () => {
  const db = new PrismaClient()

  afterAll(async () => {
    await db.setting.deleteMany({ where: { category: CATEGORY } })
    await db.$disconnect()
  })

  const put = (path: string, body: object) =>
    request(app).put(path).set('Authorization', `Bearer ${token}`).send(body)

  // The settings forms send every field. One that was left undefined arrives
  // with no `value` at all, because JSON drops it.
  it('saves the rest of a bulk update when one entry has no value', async () => {
    const response = await put('/api/settings', {
      settings: [
        { category: CATEGORY, key: 'provider', value: 'none' },
        { category: CATEGORY, key: 'smtp_port' },
      ],
    })

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.count).toBe(1)

    const saved = await db.setting.findMany({ where: { category: CATEGORY } })
    expect(saved.map((s) => [s.key, s.value])).toEqual([['provider', 'none']])
  })

  it('keeps falsy values such as false, 0 and an empty string', async () => {
    const response = await put('/api/settings', {
      settings: [
        { category: CATEGORY, key: 'flag', value: false },
        { category: CATEGORY, key: 'count', value: 0 },
        { category: CATEGORY, key: 'text', value: '' },
      ],
    })

    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.body.count).toBe(3)
  })

  it('rejects a single-setting update that has no value', async () => {
    const response = await put(`/api/settings/${CATEGORY}/provider`, {})

    expect(response.status).toBe(400)
  })
})
