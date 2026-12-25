/** The unsubscribe link in church-wide email, and what it does. The mail transport is faked. */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'

const sendMail = vi.fn()
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail, close: vi.fn() }) } }))

const { default: app } = await import('../app.js')
const { signToken } = await import('../lib/auth.js')
const { deliverMessage } = await import('../lib/message-delivery.js')
const { emailServingNotice } = await import('../lib/schedule-mail.js')
const { publicAddress } = await import('../lib/platform-domain.js')
const { runInOrg } = await import('../lib/org-context.js')
const { resetPlatformClient } = await import('../lib/platform/entitlements.js')
const { unsubscribeToken } = await import('../lib/unsubscribe.js')
const { TEST_ORG_ID } = await import('../testing/org.js')

const prisma = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)
const orgId = TEST_ORG_ID
const USER = { id: 'unsubscribe-test-user', email: 'unsubscribe@test.example.com' }
const PUBLIC = 'https://church.example.org'
const saved = { ...process.env }
vi.setConfig({ testTimeout: 20_000 })

const staff = {
  Authorization: `Bearer ${
    signToken({
      userId: USER.id,
      email: USER.email,
      orgId,
      roles: [],
      permissions: ['communications.send', 'communications.view', 'members.read', 'members.write', 'admin.access'],
    }).accessToken
  }`,
}
const address = (n: number) => `leave${n}@test.example.com`
const ids: string[] = []

const link = (id = ids[0]) => `/public/unsubscribe/${unsubscribeToken(orgId, id)}`
/** What a mail provider posts for one click (RFC 8058): a form, and no cookie or origin. */
const oneClick = (path = link()) => request(app).post(path).type('form').send('List-Unsubscribe=One-Click')
const unsubscribedAt = async (memberId = ids[0]) =>
  (await prisma.optInPreference.findFirst({ where: { memberId, channel: 'email' } }))?.bulkUnsubscribedAt ?? null

const send = (memberIds = ids) =>
  request(app)
    .post('/api/messages')
    .set(staff)
    .send({ channel: 'email', subject: 'News', body: 'Hi {{firstName}}', target: { type: 'memberIds', memberIds } })
const settled = (messageId: string) =>
  vi.waitFor(
    async () => {
      const rows = await prisma.messageRecipient.findMany({ where: { messageId } })
      expect(rows.some((r) => r.deliveryStatus === 'pending')).toBe(false)
      return rows
    },
    { timeout: 4000 }
  )
const delivered = async (memberIds = ids) => {
  const res = await send(memberIds)
  expect(res.status).toBe(201)
  await settled(res.body.id)
  return res.body.id as string
}
const mails = () => sendMail.mock.calls.map((call) => call[0] as { to: string; text: string; headers?: Record<string, { value: string } | string> })
const linkIn = (text: string) => /https?:\/\/\S+\/public\/unsubscribe\/\S+/.exec(text)?.[0]

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.user.upsert({ where: { email: USER.email }, update: {}, create: { ...USER, passwordHash: 'x' } })
  await prisma.membership.upsert({
    where: { orgId_userId: { orgId, userId: USER.id } },
    update: {},
    create: { orgId, userId: USER.id },
  })
  for (const n of [0, 1]) {
    const member = await prisma.member.create({
      data: { orgId, firstName: `Leave${n}`, lastName: 'Test', email: address(n) },
    })
    ids.push(member.id)
  }
})

afterAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.member.deleteMany({ where: { lastName: 'Test', firstName: { startsWith: 'Leave' } } })
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: USER.id }, { entityId: { in: ids } }] } })
  await prisma.membership.deleteMany({ where: { userId: USER.id } })
  await prisma.user.delete({ where: { id: USER.id } })
  await prisma.$disconnect()
})

beforeEach(() => {
  sendMail.mockReset().mockResolvedValue({})
  Object.assign(process.env, {
    EMAIL_SERVER_HOST: 'mail.example.net',
    EMAIL_FROM: 'no-reply@example.net',
    CORS_ORIGIN: PUBLIC,
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  process.env = { ...saved }
  resetPlatformClient(undefined)
  vi.restoreAllMocks()
  if (!process.env.DATABASE_URL) return
  await prisma.message.deleteMany({ where: { createdByUserId: USER.id } })
  await prisma.optInPreference.deleteMany({ where: { memberId: { in: ids } } })
  await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } })
})

describe('the link in a church-wide email', () => {
  withDb('is each person’s own, names no address, and is offered to the mail program', async () => {
    await delivered()
    const [first, second] = mails().sort((a, b) => a.to.localeCompare(b.to))
    expect(linkIn(first.text)).toBe(`${PUBLIC}${link(ids[0])}`)
    expect(linkIn(second.text)).toBe(`${PUBLIC}${link(ids[1])}`)
    expect(first.text).toContain('Hi Leave0')
    expect(linkIn(first.text)).not.toContain('leave0')
    expect(first.headers).toEqual({
      'List-Unsubscribe': { prepared: true, value: `<${linkIn(first.text)}>` },
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    })
  })

  withDb('has no one-click headers on a plain http address', async () => {
    process.env.CORS_ORIGIN = 'http://chms.church.lan'
    await delivered([ids[0]])
    expect(linkIn(mails()[0].text)).toContain('http://chms.church.lan/public/')
    expect(mails()[0].headers).toBeUndefined()
  })

  withDb.each(['', 'http://localhost', 'http://127.0.0.1:5173', 'not an address'])(
    'is left out, and the administrator told, when the public address is "%s"',
    async (origin) => {
      process.env.CORS_ORIGIN = origin
      await delivered([ids[0]])
      expect(linkIn(mails()[0].text)).toBeUndefined()
      expect(mails()[0].text).toBe('Hi Leave0')
      const res = await request(app).get('/api/settings/email/status').set({ ...staff })
      expect(res.body.unsubscribeProblem).toContain('CORS_ORIGIN')
    }
  )

  withDb('raises no warning when there is an address', async () => {
    const res = await request(app).get('/api/settings/email/status').set(staff)
    expect(res.body.unsubscribeProblem).toBeNull()
  })

  it('uses the church’s own host on the platform, whatever CORS_ORIGIN says', () => {
    process.env.PLATFORM_ROOT_DOMAIN = 'example.test'
    process.env.CORS_ORIGIN = 'https://elsewhere.example.org'
    expect(publicAddress('grace')).toBe('https://grace-stewardchms.app.example.test')
  })
})

describe('opening the link', () => {
  withDb('changes nothing, because mail scanners open links', async () => {
    await prisma.setting.deleteMany({ where: { orgId, category: 'church', key: 'name' } })
    await prisma.setting.create({ data: { orgId, category: 'church', key: 'name', value: 'Grace <Church>' } })
    const res = await request(app).get(link())
    expect(res.status).toBe(200)
    expect(res.text).toContain('Grace &#60;Church&#62;?')
    await prisma.setting.deleteMany({ where: { orgId, category: 'church', key: 'name' } })
    expect(res.type).toBe('text/html')
    expect(res.text).toContain('<form method="post"')
    expect(res.text).toContain('>Unsubscribe</button>')
    expect(res.text).not.toContain('<script')
    expect(res.text).not.toContain('leave0')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['content-security-policy']).not.toContain('upgrade-insecure-requests')
    expect(res.headers['ratelimit-limit']).toBe('60')
    expect(await unsubscribedAt()).toBeNull()
  })

  withDb('then one click unsubscribes without sign-in, once', async () => {
    const res = await oneClick()
    expect(res.status).toBe(200)
    expect(res.text).toContain('You are unsubscribed')
    const first = await unsubscribedAt()
    expect(first).not.toBeNull()
    await oneClick()
    expect(await unsubscribedAt()).toEqual(first)
    expect(await unsubscribedAt(ids[1])).toBeNull()
    expect(await prisma.auditLog.count({ where: { entityId: ids[0], action: 'BULK_UNSUBSCRIBED' } })).toBe(1)
    expect((await request(app).get(link())).text).toContain('Subscribe again')
  })

  withDb('takes the post a mail program or a no-referrer page really sends', async () => {
    const multipart = await request(app).post(link()).field('List-Unsubscribe', 'One-Click')
    expect(multipart.status).toBe(200)
    const page = await request(app).post(link(ids[1])).set('Origin', 'null').type('form').send('')
    expect(page.status).toBe(200)
    expect(await unsubscribedAt(ids[0])).not.toBeNull()
    expect(await unsubscribedAt(ids[1])).not.toBeNull()
  })

  withDb('can subscribe again from the same page', async () => {
    await oneClick()
    const res = await request(app).post(`${link()}/subscribe`)
    expect(res.text).toContain('You are subscribed')
    expect(await unsubscribedAt()).toBeNull()
    await delivered([ids[0]])
    expect(mails()).toHaveLength(1)
  })

  withDb('works for a read-only church, and for one with no access', async () => {
    for (const state of ['READ_ONLY', 'REVOKED']) {
      resetPlatformClient({ getState: async () => state } as never)
      expect((await oneClick()).status).toBe(200)
      expect(await unsubscribedAt()).not.toBeNull()
      expect((await request(app).post(`${link()}/subscribe`)).status).toBe(200)
      expect(await unsubscribedAt()).toBeNull()
    }
  })

  withDb.each([
    ['a changed signature', () => `${link().slice(0, -2)}${link().endsWith('AA') ? 'BB' : 'AA'}`],
    ['another member’s name on it', () => `/public/unsubscribe/${orgId}.${ids[1]}.${link().split('.').pop()}`],
    ['part of it missing', () => `/public/unsubscribe/${orgId}.${ids[0]}`],
    ['nonsense', () => '/public/unsubscribe/nonsense'],
  ])('refuses a link with %s', async (_name, path) => {
    for (const res of [await request(app).get(path()), await oneClick(path())]) {
      expect(res.status).toBe(404)
      expect(res.text).toContain('This link does not work')
    }
    expect(await unsubscribedAt(ids[0])).toBeNull()
    expect(await unsubscribedAt(ids[1])).toBeNull()
  })

  withDb('says the same for someone no longer there as for anyone else', async () => {
    const gone = link('cm0000000000000000000gone')
    const [mine, theirs] = [await request(app).get(link()), await request(app).get(gone)]
    expect(theirs.status).toBe(200)
    expect(theirs.text.replaceAll(gone, '')).toBe(mine.text.replaceAll(link(), ''))
    expect((await oneClick(gone)).text.replaceAll(gone, '')).toBe((await oneClick()).text.replaceAll(link(), ''))
    expect(await prisma.optInPreference.count({ where: { memberId: 'cm0000000000000000000gone' } })).toBe(0)
  })
})

describe('someone who has unsubscribed', () => {
  withDb('is left out of a new message', async () => {
    await oneClick()
    await delivered()
    expect(mails().map((m) => m.to)).toEqual([address(1)])

    const none = await send([ids[0]])
    expect(none.status).toBe(400)
    expect(none.body.message).toContain('unsubscribed')
  })

  withDb('is not sent what was still waiting, and is not offered it again', async () => {
    await oneClick()
    const message = await prisma.message.create({
      data: {
        orgId,
        channel: 'email',
        body: 'Hi',
        createdByUserId: USER.id,
        recipients: { create: [{ orgId, memberId: ids[0], deliveryStatus: 'pending' }] },
      },
    })
    await runInOrg({ orgId, slug: 'test' }, () => deliverMessage(message))
    expect(sendMail).not.toHaveBeenCalled()
    const [row] = await settled(message.id)
    expect(row.errorMessage).toBe('Unsubscribed from church-wide emails')

    const stats = await request(app).get(`/api/messages/${message.id}/stats`).set(staff)
    expect(stats.body).toMatchObject({ failed: 1, cannotEmail: 1 })
    expect((await request(app).post(`/api/messages/${message.id}/resend`).set(staff)).status).toBe(409)
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('still hears about the dates they serve', async () => {
    await oneClick()
    const member = await prisma.member.findUniqueOrThrow({ where: { id: ids[0] } })
    const result = await emailServingNotice(async () => ({ sent: true }), member, new Date())
    expect(result.sent).toBe(true)
  })

  withDb('is shown to staff, on the person and on the message', async () => {
    const id = await delivered([ids[0]])
    await oneClick()
    const preferences = await request(app).get(`/api/members/${ids[0]}/opt-in`).set(staff)
    expect(preferences.body).toEqual({ email: true, sms: true, unsubscribedAt: (await unsubscribedAt())!.toISOString() })
    const recipients = await request(app).get(`/api/messages/${id}/recipients`).set(staff)
    expect(recipients.body.recipients[0].unsubscribedAt).toBe(preferences.body.unsubscribedAt)
    expect(recipients.body.recipients[0].member.optInPreferences).toBeUndefined()
  })

  withDb('stays unsubscribed whatever staff edit or import', async () => {
    await oneClick()
    const first = await unsubscribedAt()
    const put = await request(app).put(`/api/members/${ids[0]}/opt-in`).set(staff).send({ email: true })
    expect(put.body.unsubscribedAt).toBe(first!.toISOString())
    await request(app).put(`/api/members/${ids[0]}`).set(staff).send({ email: 'moved@test.example.com' }).expect(200)
    await request(app).put(`/api/members/${ids[0]}`).set(staff).send({ email: address(0) }).expect(200)
    const imported = await request(app)
      .post('/api/members/import')
      .set(staff)
      .send({ data: [{ first_name: 'Leave0', last_name: 'Test', email: address(0) }] })
    expect(imported.body.success).toBe(0)
    expect(await unsubscribedAt()).toEqual(first)
  })
})
