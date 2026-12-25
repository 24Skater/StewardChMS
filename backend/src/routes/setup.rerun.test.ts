/** The wizard run again on a church that is already working must not lose settings. */
import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import app from '../app.js'
import { signToken } from '../lib/auth.js'
import { TEST_ORG_ID } from '../testing/org.js'

const prisma = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)

const token = signToken({
  userId: 'setup-rerun-user',
  email: 'setup-rerun@test.example.com',
  orgId: TEST_ORG_ID,
  roles: [],
  permissions: ['admin.access'],
  isPrimaryAdmin: false,
}).accessToken

const SAVED = {
  'branding.logo_url': '/uploads/logo.png',
  'branding.primary_color': '#112233',
  'branding.tagline': 'Come as you are',
  'email.provider': 'smtp',
  'email.smtp_host': 'mail.example.org',
  'email.smtp_port': 2525,
  'email.smtp_user': 'office',
  'email.smtp_password': 'saved-password',
  'email.sendgrid_api_key': 'saved-key',
}

const post = (step: string, body: object) =>
  request(app).post(`/api/setup/${step}`).set('Authorization', `Bearer ${token}`).send(body)

const saved = async () => {
  const rows = await prisma.setting.findMany({
    where: { orgId: TEST_ORG_ID, category: { in: ['branding', 'email'] } },
  })
  return Object.fromEntries(rows.map((r) => [`${r.category}.${r.key}`, r.value]))
}

const clear = () =>
  prisma.setting.deleteMany({ where: { orgId: TEST_ORG_ID, category: { in: ['branding', 'email', 'setup'] } } })

const smtp = { emailProvider: 'smtp', smtpHost: 'mail.example.org', smtpUser: 'office', smtpPassword: '' }

describe('running the setup wizard on a working church', () => {
  beforeEach(async () => {
    if (!process.env.DATABASE_URL) return
    await clear()
    for (const [name, value] of Object.entries(SAVED)) {
      const [category, key] = name.split('.')
      await prisma.setting.create({ data: { orgId: TEST_ORG_ID, category, key, value } })
    }
  })

  afterAll(async () => {
    if (!process.env.DATABASE_URL) return
    await clear()
    await prisma.$disconnect()
  })

  withDb('names the field that stops a step', async () => {
    const res = await post('step2', { churchName: 'Grace', website: 'grace.org' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Validation failed: website (Invalid URL)')
  })

  withDb('leaves alone what was not sent', async () => {
    expect((await post('step3', { tagline: 'New words' })).status).toBe(200)
    expect((await post('step4', { fromName: 'Office' })).status).toBe(200)
    expect(await saved()).toEqual({ ...SAVED, 'branding.tagline': 'New words', 'email.from_name': 'Office' })
  })

  withDb('keeps the saved password and key when those fields are blank', async () => {
    expect((await post('step4', { ...smtp, sendgridApiKey: '' })).status).toBe(200)
    expect(await saved()).toEqual(SAVED)
  })

  withDb('asks for the password again for another mail server, and saves nothing', async () => {
    const res = await post('step4', { ...smtp, smtpHost: 'elsewhere.example.net' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('The mail server changed, so enter its password again.')
    expect(await saved()).toEqual(SAVED)
  })

  withDb('saves a new server with its new password', async () => {
    const res = await post('step4', { ...smtp, smtpHost: 'elsewhere.example.net', smtpPassword: 'new-password' })
    expect(res.status).toBe(200)
    expect(await saved()).toMatchObject({
      'email.smtp_host': 'elsewhere.example.net',
      'email.smtp_password': 'new-password',
    })
  })

  withDb.each([
    ['a server with no sign-in', { ...smtp, smtpHost: 'relay.example.net', smtpUser: '' }],
    ['no email at all', { ...smtp, emailProvider: 'none', smtpHost: '' }],
  ])('forgets the old password when changing to %s', async (_name, body) => {
    expect((await post('step4', body)).status).toBe(200)
    expect((await saved())['email.smtp_password']).toBeUndefined()
  })
})
