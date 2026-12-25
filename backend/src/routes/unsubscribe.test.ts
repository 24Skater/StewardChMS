/** The unsubscribe link in church-wide email, and what it does. The mail transport is faked. */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import crypto from 'node:crypto'
import { PrismaClient } from '@prisma/client'

const sendMail = vi.fn()
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail, close: vi.fn() }) } }))

const { default: app } = await import('../app.js')
const { signToken } = await import('../lib/auth.js')
const { deliverMessage } = await import('../lib/message-delivery.js')
const { emailServingNotice } = await import('../lib/schedule-mail.js')
const { publicAddress } = await import('../lib/platform-domain.js')
const { JWT_SECRET } = await import('../lib/auth.js')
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
  await prisma.member.deleteMany({ where: { lastName: 'Same' } })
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
  await prisma.member.deleteMany({ where: { lastName: 'Same' } })
  await prisma.member.update({ where: { id: ids[0] }, data: { email: address(0) } })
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

  withDb.each(['http://chms', 'http://chms.local', 'http://192.168.1.20', 'http://10.0.0.5', 'http://172.20.0.2', 'http://localhost.'])(
    'is kept for %s, with a warning that it only works on that network',
    async (origin) => {
      process.env.CORS_ORIGIN = origin
      expect(publicAddress('grace')).toBe(origin)
      const res = await request(app).get('/api/settings/email/status').set(staff)
      expect(res.body.unsubscribeProblem).toContain('own network')
    }
  )

  it('takes the first entry of CORS_ORIGIN that can be used', () => {
    process.env.CORS_ORIGIN = 'http://localhost, https://*.example.org, ,https://church.example.org,https://other.example.org'
    expect(publicAddress('grace')).toBe('https://church.example.org')
    process.env.CORS_ORIGIN = 'https://*.example.org'
    expect(publicAddress('grace')).toBeNull()
  })

  withDb('lets whoever may only send learn that there will be no link', async () => {
    const sender = signToken({ userId: USER.id, email: USER.email, orgId, roles: [], permissions: ['communications.send'] })
    const status = () => request(app).get('/api/messages/sending-status').set({ Authorization: `Bearer ${sender.accessToken}` })
    expect((await status()).body).toEqual({ unsubscribeLink: true })
    process.env.CORS_ORIGIN = 'http://localhost'
    expect((await status()).body).toEqual({ unsubscribeLink: false })
  })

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
    expect(res.headers['ratelimit-limit']).toBe('600')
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

  withDb('says so when the church has turned email off for them', async () => {
    await oneClick()
    await request(app).put(`/api/members/${ids[0]}/opt-in`).set(staff).send({ email: false })
    const res = await request(app).post(`${link()}/subscribe`)
    expect(res.text).toContain('your church has turned email off for you')
    expect(res.text).not.toContain('You are subscribed')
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
    ['the server’s own secret as its signature', () => {
      const named = `${orgId}.${ids[0]}`
      return `/public/unsubscribe/${named}.${crypto.createHmac('sha256', JWT_SECRET).update(named).digest('base64url')}`
    }],
    ['a sign-in token in its place', () => `/public/unsubscribe/${staff.Authorization.slice('Bearer '.length)}`],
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
    expect(preferences.body).toEqual({
      email: true,
      sms: true,
      unsubscribedAt: (await unsubscribedAt())!.toISOString(),
      addressUnsubscribed: false,
    })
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

describe('an address that has unsubscribed', () => {
  /** A second record for the first member’s inbox, spelt differently. */
  const second = (email = `  ${address(0).toUpperCase()} `) =>
    prisma.member.create({ data: { orgId, firstName: 'Other', lastName: 'Same', email } })
  const optIn = async (id: string) => (await request(app).get(`/api/members/${id}/opt-in`).set(staff)).body

  withDb('is left out on every record that has it, and staff see why', async () => {
    const other = await second()
    await oneClick()
    const res = await send([ids[0], ids[1], other.id])
    expect(res.status).toBe(201)
    expect(res.body.unsubscribedLeftOut).toBe(2)
    await settled(res.body.id)
    expect(mails().map((m) => m.to)).toEqual([address(1)])
    expect((await request(app).get(`/api/messages/${res.body.id}`).set(staff)).body.unsubscribedLeftOut).toBe(2)
    expect(await optIn(other.id)).toMatchObject({ unsubscribedAt: null, addressUnsubscribed: true })
    expect(await optIn(ids[1])).toMatchObject({ addressUnsubscribed: false })
    expect((await request(app).get(link(other.id))).text).toContain('Subscribe again')
  })

  withDb('is not sent what was waiting for another record or a guest, nor offered it again', async () => {
    const other = await second()
    await oneClick()
    const message = await prisma.message.create({
      data: {
        orgId,
        channel: 'email',
        body: 'Hi',
        createdByUserId: USER.id,
        recipients: {
          create: [
            { orgId, memberId: other.id, deliveryStatus: 'pending' },
            { orgId, guestContact: { email: address(0).toUpperCase() }, deliveryStatus: 'pending' },
          ],
        },
      },
    })
    await runInOrg({ orgId, slug: 'test' }, () => deliverMessage(message))
    expect(sendMail).not.toHaveBeenCalled()
    for (const row of await settled(message.id)) {
      expect(row.errorMessage).toBe('This address has unsubscribed from church-wide emails')
    }
    const stats = await request(app).get(`/api/messages/${message.id}/stats`).set(staff)
    expect(stats.body).toMatchObject({ failed: 2, cannotEmail: 2 })
    expect((await request(app).post(`/api/messages/${message.id}/resend`).set(staff)).status).toBe(409)
    const rows = await request(app).get(`/api/messages/${message.id}/recipients`).set(staff)
    expect(rows.body.recipients.find((r: { memberId: string }) => r.memberId === other.id).addressUnsubscribed).toBe(true)
  })

  withDb('is subscribed again on every record by one of them', async () => {
    const other = await second()
    await oneClick()
    await oneClick(link(other.id))
    await request(app).post(`${link(other.id)}/subscribe`).expect(200)
    expect(await unsubscribedAt(ids[0])).toBeNull()
    expect(await unsubscribedAt(other.id)).toBeNull()
  })
})

describe('an unsubscribed address that staff move', () => {
  const NEW = 'moved@test.example.com'
  const person = (email: string) => prisma.member.create({ data: { orgId, firstName: 'Next', lastName: 'Same', email } })
  const rename = (email: string | null) =>
    request(app).put(`/api/members/${ids[0]}`).set(staff).send({ email }).expect(200)
  const preference = (memberId = ids[0]) => prisma.optInPreference.findFirstOrThrow({ where: { memberId, channel: 'email' } })
  const hashOf = (email: string, org = orgId) => crypto.createHash('sha256').update(`${org}:${email}`).digest('hex')
  const reached = async (memberIds: string[]) => {
    sendMail.mockClear()
    const res = await send(memberIds)
    if (res.status === 201) await settled(res.body.id)
    return mails().map((m) => m.to).sort()
  }

  withDb('is remembered only as a hash of this church’s own', async () => {
    await oneClick()
    expect((await preference()).bulkUnsubscribedAddressHash).toBe(hashOf(address(0)))
    expect(hashOf(address(0))).not.toBe(hashOf(address(0), 'another-church'))
    await request(app).post(`${link()}/subscribe`).expect(200)
    expect(await preference()).toMatchObject({ bulkUnsubscribedAt: null, bulkUnsubscribedAddressHash: null })
  })

  withDb.each([
    ['cleared on the old record', null],
    ['changed on the old record', NEW],
  ])('stays stopped when %s and entered on a new one', async (_name, email) => {
    await oneClick()
    await rename(email)
    const next = await person(address(0).toUpperCase())
    expect(await reached([next.id, ids[1]])).toEqual([address(1)])
    expect(await reached([ids[0], ids[1]])).toEqual([address(1)])
    const seen = await request(app).get(`/api/members/${next.id}/opt-in`).set(staff)
    expect(seen.body.addressUnsubscribed).toBe(true)

    const message = await prisma.message.create({
      data: {
        orgId,
        channel: 'email',
        body: 'Hi',
        createdByUserId: USER.id,
        recipients: { create: [{ orgId, memberId: next.id, deliveryStatus: 'pending' }] },
      },
    })
    sendMail.mockClear()
    await runInOrg({ orgId, slug: 'test' }, () => deliverMessage(message))
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('stays stopped at the corrected address too, on any record that has it', async () => {
    await oneClick()
    await rename(NEW)
    const next = await person(NEW.toUpperCase())
    expect(await reached([next.id, ids[1]])).toEqual([address(1)])
  })

  withDb('can be subscribed again by the person who left, which frees the address', async () => {
    await oneClick()
    await rename(NEW)
    const next = await person(address(0))
    await request(app).post(`${link()}/subscribe`).expect(200)
    expect(await reached([next.id, ids[0]])).toEqual([address(0), NEW])
  })

  withDb('gives up the address on a moved record, which keeps its own choice', async () => {
    await oneClick()
    const next = await person(address(0).toUpperCase())
    await oneClick(link(next.id))
    await request(app).put(`/api/members/${next.id}`).set(staff).send({ email: NEW }).expect(200)
    await request(app).post(`${link()}/subscribe`).expect(200)
    expect((await preference(next.id)).bulkUnsubscribedAt).not.toBeNull()
    expect(await reached([ids[0], next.id])).toEqual([address(0)])
  })

  withDb('can be subscribed again by whoever has it now, and the one who left stays out', async () => {
    await oneClick()
    const left = (await preference()).bulkUnsubscribedAt
    await rename(NEW)
    const next = await person(address(0))
    expect((await request(app).get(link(next.id))).text).toContain('Subscribe again')
    await request(app).post(`${link(next.id)}/subscribe`).expect(200)
    expect((await preference()).bulkUnsubscribedAt).toEqual(left)
    expect(await reached([next.id, ids[0]])).toEqual([address(0)])
    expect((await request(app).get(link())).text).toContain('Subscribe again')

    // The address they have now is remembered too, if staff move them once more.
    await rename('again@test.example.com')
    const third = await person(NEW)
    expect(await reached([third.id, ids[1]])).toEqual([address(1)])
  })

  /** Left, lost their address, and somebody else then freed the old one. */
  const leftWithNoHash = async () => {
    await oneClick()
    await rename(null)
    const next = await person(address(0))
    await request(app).post(`${link(next.id)}/subscribe`).expect(200)
    expect(await preference()).toMatchObject({ bulkUnsubscribedAt: expect.any(Date), bulkUnsubscribedAddressHash: null })
    await rename(NEW)
    return next
  }

  withDb('stays stopped with no hash left, and unsubscribing again remembers the address', async () => {
    const next = await leftWithNoHash()
    const left = (await preference()).bulkUnsubscribedAt
    expect(await reached([ids[0], next.id])).toEqual([address(0)])
    await oneClick()
    expect(await preference()).toMatchObject({ bulkUnsubscribedAt: left, bulkUnsubscribedAddressHash: hashOf(NEW) })
  })

  withDb('can subscribe again with no hash left', async () => {
    const next = await leftWithNoHash()
    await request(app).post(`${link()}/subscribe`).expect(200)
    expect(await preference()).toMatchObject({ bulkUnsubscribedAt: null, bulkUnsubscribedAddressHash: null })
    expect(await reached([ids[0], next.id])).toEqual([address(0), NEW])
  })
})
