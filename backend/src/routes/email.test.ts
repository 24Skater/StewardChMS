import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'

const sendMail = vi.fn()
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail, close: vi.fn() }) } }))

const { default: app } = await import('../app.js')
const { signToken } = await import('../lib/auth.js')
const { TEST_ORG_ID } = await import('../testing/org.js')
const { clearOrgCache } = await import('../middleware/org.js')

const prisma = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)

const USER = { id: 'email-test-admin', email: 'email-admin@test.example.com' }
const OUTSIDER = 'email-outsider@test.example.com'
const token = signToken({
  userId: USER.id,
  email: USER.email,
  orgId: TEST_ORG_ID,
  roles: [],
  permissions: ['admin.access', 'communications.send', 'communications.view', 'schedules.manage'],
  isPrimaryAdmin: false,
}).accessToken
const auth = { Authorization: `Bearer ${token}` }

const saved = { ...process.env }
const memberIds: string[] = []
let log: ReturnType<typeof vi.spyOn>
let errorLog: ReturnType<typeof vi.spyOn>

const configure = () =>
  Object.assign(process.env, {
    EMAIL_SERVER_HOST: 'mail.example.net',
    EMAIL_FROM: 'no-reply@example.net',
    CORS_ORIGIN: 'https://church.example.org',
  })
const down = () => sendMail.mockRejectedValue(Object.assign(new Error('nope'), { code: 'ECONNECTION' }))
const forgot = (email: string, headers: Record<string, string> = {}) =>
  request(app).post('/api/auth/forgot-password').set(headers).send({ email })

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.user.upsert({ where: { email: USER.email }, update: {}, create: { ...USER, passwordHash: 'x', isActive: true } })
  await prisma.user.upsert({ where: { email: OUTSIDER }, update: {}, create: { email: OUTSIDER, passwordHash: 'x', isActive: true } })
  await prisma.membership.upsert({
    where: { orgId_userId: { orgId: TEST_ORG_ID, userId: USER.id } },
    update: {},
    create: { orgId: TEST_ORG_ID, userId: USER.id },
  })
  for (const n of [1, 2, 3]) {
    const member = await prisma.member.create({
      data: { orgId: TEST_ORG_ID, firstName: `Mail${n}`, lastName: 'Test', email: `mail${n}-${Date.now()}@test.example.com`, status: 'active' },
    })
    memberIds.push(member.id)
  }
})

afterAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.message.deleteMany({ where: { createdByUserId: USER.id } })
  await prisma.member.deleteMany({ where: { id: { in: memberIds } } })
  await prisma.passwordResetToken.deleteMany({ where: { userId: USER.id } })
  await prisma.membership.deleteMany({ where: { userId: USER.id } })
  await prisma.auditLog.deleteMany({ where: { actorUserId: USER.id } })
  await prisma.user.deleteMany({ where: { email: { in: [USER.email, OUTSIDER] } } })
  await prisma.$disconnect()
})

beforeEach(() => {
  sendMail.mockReset().mockResolvedValue({})
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.env = { ...saved }
  clearOrgCache()
  vi.restoreAllMocks()
})

// The send starts after the answer, and a busy machine can take seconds to get to it.
const sending = () => vi.waitFor(() => expect(sendMail).toHaveBeenCalled(), { timeout: 4000 })

const sentLink = async () => {
  await sending()
  return sendMail.mock.calls[0][0].text as string
}

describe('password reset email', () => {
  withDb('links to the configured address, never to the Host header', async () => {
    configure()
    const res = await forgot(USER.email, { Host: 'evil.example.net', 'X-Forwarded-Host': 'evil.example.net' })
    expect(res.status).toBe(200)
    const text = await sentLink()
    expect(text).toContain('https://church.example.org/reset-password?token=')
    expect(text).not.toContain('evil')
  })

  withDb("links to the church's own host on the platform", async () => {
    configure()
    process.env.PLATFORM_ROOT_DOMAIN = 'example.test'
    clearOrgCache()
    await forgot(USER.email, { Host: 'test-stewardchms.app.example.test:8443', 'X-Forwarded-Host': 'evil.example.net' })
    expect(await sentLink()).toContain('https://test-stewardchms.app.example.test/reset-password?token=')
  })

  withDb('sends nothing for a Host that is not a church', async () => {
    configure()
    process.env.PLATFORM_ROOT_DOMAIN = 'example.test'
    clearOrgCache()
    const res = await forgot(USER.email, { Host: 'test-stewardchms.app.evil.example.net' })
    expect(res.status).toBe(404)
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('writes no link or token to the log', async () => {
    configure()
    await forgot(USER.email)
    const text = await sentLink()
    const resetToken = text.split('token=')[1].split(/\s/)[0]
    expect(JSON.stringify([...log.mock.calls, ...errorLog.mock.calls])).not.toContain(resetToken)
  })

  withDb('answers without waiting for a mail server that hangs', async () => {
    configure()
    sendMail.mockReturnValue(new Promise(() => {}))
    const res = await forgot(USER.email).timeout(3000)
    expect(res.status).toBe(200)
    // Let it reach the server here, not during the next test.
    await sending()
  })

  withDb('gives the same answer when sending fails, and for an unknown address', async () => {
    configure()
    down()
    const known = await forgot(USER.email)
    await sentLink()
    const unknown = await forgot('nobody@test.example.com')
    expect(known.status).toBe(200)
    expect(known.body).toEqual(unknown.body)
  })

  withDb('sends nothing to someone who does not belong to this church', async () => {
    configure()
    const res = await forgot(OUTSIDER)
    expect(res.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('says the whole install cannot send email, the same for everyone', async () => {
    const known = await forgot(USER.email)
    const unknown = await forgot('nobody@test.example.com')
    expect(known.status).toBe(503)
    expect(known.body).toEqual(unknown.body)
    expect((await request(app).get('/api/auth/methods')).body.email).toBe(false)
    configure()
    expect((await request(app).get('/api/auth/methods')).body.email).toBe(true)
  })
})

describe('messages to members', () => {
  const send = (body: object) =>
    request(app).post('/api/messages').set(auth).send({ subject: 'News', body: 'Hi {{firstName}}', target: { type: 'memberIds', memberIds }, ...body })
  const settled = async (id: string) =>
    vi.waitFor(async () => {
      const rows = await prisma.messageRecipient.findMany({ where: { messageId: id } })
      expect(rows.every((r) => r.deliveryStatus !== 'pending')).toBe(true)
      return rows
    }, { timeout: 4000 })

  withDb('are refused, and not recorded, when email is not set up', async () => {
    const before = await prisma.message.count()
    const res = await send({ channel: 'email' })
    expect(res.status).toBe(503)
    expect(res.body.error).toContain('not set up')
    expect(await prisma.message.count()).toBe(before)
  })

  withDb('are refused by text message', async () => {
    configure()
    const res = await send({ channel: 'sms' })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('Text messages')
    const template = await request(app).post('/api/message-templates').set(auth).send({ name: 'SMS', channel: 'sms', body: 'x' })
    expect(template.status).toBe(400)
  })

  withDb('are marked failed, after one retry, when the server is down', async () => {
    configure()
    down()
    const res = await send({ channel: 'email' })
    const rows = await settled(res.body.id)
    expect(rows).toHaveLength(3)
    expect(rows.every((r) => r.deliveryStatus === 'failed' && !r.deliveredAt && r.errorMessage)).toBe(true)
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  withDb('are marked sent when the server takes them', async () => {
    configure()
    const res = await send({ channel: 'email' })
    const rows = await settled(res.body.id)
    expect(rows.every((r) => r.deliveryStatus === 'sent')).toBe(true)
  })
})

describe('the test email', () => {
  const test = () => request(app).post('/api/settings/email/test').set(auth).send({ to: 'someone@else.example' })

  withDb('goes to the person asking, and nobody else', async () => {
    configure()
    expect((await test()).status).toBe(200)
    expect(sendMail.mock.calls[0][0].to).toBe(USER.email)
  })

  withDb('says why it failed', async () => {
    configure()
    down()
    const res = await test()
    expect(res.status).toBe(502)
    expect(res.body.error).toContain('mail server')
  })

  withDb('reports where the mail account comes from', async () => {
    const status = async () => (await request(app).get('/api/settings/email/status').set(auth)).body.source
    expect(await status()).toBe('none')
    configure()
    expect(await status()).toBe('environment')
  })
})

describe('messages to members, further', () => {
  const send = () =>
    request(app).post('/api/messages').set(auth).send({ channel: 'email', body: 'Hi', target: { type: 'memberIds', memberIds } })
  const settled = (id: string) =>
    vi.waitFor(async () => {
      const rows = await prisma.messageRecipient.findMany({ where: { messageId: id } })
      expect(rows.every((r) => r.deliveryStatus !== 'pending')).toBe(true)
      return rows
    }, { timeout: 4000 })

  withDb('leave out someone who turned email off, and say so', async () => {
    configure()
    await prisma.optInPreference.create({ data: { orgId: TEST_ORG_ID, memberId: memberIds[0], channel: 'email', isOptedIn: false } })
    const rows = await settled((await send()).body.id)
    await prisma.optInPreference.deleteMany({ where: { memberId: memberIds[0] } })
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(rows.find((r) => r.memberId === memberIds[0])).toMatchObject({ deliveryStatus: 'failed', errorMessage: 'Member opted out of this channel' })
  })

  withDb('are not cut off after 30 seconds', async () => {
    configure()
    const realNow = Date.now
    let slow = 0
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + slow)
    sendMail.mockImplementation(async () => {
      slow += 31_000
      return {}
    })
    const rows = await settled((await send()).body.id)
    expect(rows.filter((r) => r.deliveryStatus === 'sent')).toHaveLength(3)
  })

  withDb('are audited as queued, since nothing has been sent yet', async () => {
    configure()
    const res = await send()
    await settled(res.body.id)
    const entry = await prisma.auditLog.findFirst({ where: { entityId: res.body.id } })
    expect(entry!.action).toBe('MESSAGE_QUEUED')
  })
})

describe('password reset, further', () => {
  withDb('sends nothing to a switched-off account', async () => {
    configure()
    await prisma.user.update({ where: { id: USER.id }, data: { isActive: false } })
    const res = await forgot(USER.email)
    await new Promise((resolve) => setTimeout(resolve, 200))
    await prisma.user.update({ where: { id: USER.id }, data: { isActive: true } })
    expect(res.status).toBe(200)
    expect(sendMail).not.toHaveBeenCalled()
  })
})

describe('a saved mail password', () => {
  const where = { orgId: TEST_ORG_ID, category: 'email' }
  const saveAll = (values: Record<string, string>) =>
    request(app)
      .put('/api/settings')
      .set(auth)
      .send({ settings: Object.entries(values).map(([key, value]) => ({ category: 'email', key, value })) })
  const saveOne = (key: string, value: string) => request(app).put(`/api/settings/email/${key}`).set(auth).send({ value })
  const password = async () => (await prisma.setting.findFirst({ where: { ...where, key: 'smtp_password' } }))?.value

  afterEach(async () => {
    await prisma.setting.deleteMany({ where })
  })

  withDb('is kept while the server stays the same', async () => {
    await saveAll({ smtp_host: 'a.example.org', smtp_password: 'one' })
    await saveAll({ smtp_host: 'a.example.org', smtp_user: 'u' })
    await saveOne('smtp_host', 'a.example.org')
    expect(await password()).toBe('one')
  })

  it.each([
    ['all settings', () => saveAll({ smtp_host: 'b.example.org' })],
    ['all settings, with the mask sent back', () => saveAll({ smtp_host: 'b.example.org', smtp_password: '[CONFIGURED]' })],
    ['one setting', () => saveOne('smtp_host', 'b.example.org')],
  ])('is forgotten when the server is changed (%s)', async (_how, change) => {
    if (!process.env.DATABASE_URL) return
    await saveAll({ smtp_host: 'a.example.org', smtp_password: 'one' })
    expect((await change()).status).toBe(200)
    expect(await password()).toBeUndefined()
  })

  withDb('is replaced when a new one comes with the new server', async () => {
    await saveAll({ smtp_host: 'a.example.org', smtp_password: 'one' })
    await saveAll({ smtp_host: 'b.example.org', smtp_password: 'two' })
    expect(await password()).toBe('two')
  })

  withDb('is not overwritten by the mask on the single-setting route', async () => {
    await saveAll({ smtp_host: 'a.example.org', smtp_password: 'one' })
    const res = await saveOne('smtp_password', '[CONFIGURED]')
    expect(res.status).toBe(200)
    expect(await password()).toBe('one')
  })

  withDb('refuses the same setting twice in one request', async () => {
    await saveAll({ smtp_host: 'a.example.org', smtp_password: 'one' })
    const res = await request(app)
      .put('/api/settings')
      .set(auth)
      .send({ settings: ['a.example.org', 'b.example.org'].map((value) => ({ category: 'email', key: 'smtp_host', value })) })
    expect(res.status).toBe(400)
    expect((await prisma.setting.findFirst({ where: { ...where, key: 'smtp_host' } }))?.value).toBe('a.example.org')
  })

  it.each(['smtp_password', 'sendgrid_api_key'])('is not sent back when %s is saved', async (key) => {
    if (!process.env.DATABASE_URL) return
    const res = await saveOne(key, 'very-secret')
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).not.toContain('very-secret')
  })
})

describe('an incomplete mail account in the environment', () => {
  withDb('is named in the status', async () => {
    const status = async () => (await request(app).get('/api/settings/email/status').set(auth)).body
    expect((await status()).problem).toBeNull()
    process.env.EMAIL_SERVER_HOST = 'mail.example.net'
    expect((await status()).problem).toContain('EMAIL_FROM')
  })
})
