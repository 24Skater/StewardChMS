/** Sending a message again to those it did not reach. The mail transport is faked. */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'

const sendMail = vi.fn()
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail, close: vi.fn() }) } }))

const { default: app } = await import('../app.js')
const { signToken } = await import('../lib/auth.js')
const { deliverMessage } = await import('../lib/message-delivery.js')
const { failAbandonedRecipients } = await import('../lib/pending-mail.js')
const { TEST_ORG_ID } = await import('../testing/org.js')

const prisma = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)
const orgId = TEST_ORG_ID
const USER = { id: 'resend-test-user', email: 'resend@test.example.com' }
const as = (...permissions: string[]) => ({
  Authorization: `Bearer ${signToken({ userId: USER.id, email: USER.email, orgId, roles: [], permissions }).accessToken}`,
})
const sender = () => as('communications.send', 'communications.view')
const saved = { ...process.env }
vi.setConfig({ testTimeout: 20_000 })

const LOST = 'Sending was interrupted while this was going out, so it may or may not have arrived.'
const ids: string[] = []
const address = (n: number) => `resend${n}@test.example.com`

type Row = { status: 'sent' | 'failed' | 'pending'; error?: string }

/** A message with one recipient per row, the nth row for the nth member. */
async function message(...rows: Row[]) {
  const created = await prisma.message.create({
    data: {
      orgId,
      channel: 'email',
      subject: 'News',
      body: 'Hi {{firstName}}',
      createdByUserId: USER.id,
      recipients: {
        create: rows.map((row, n) => ({ orgId, memberId: ids[n], deliveryStatus: row.status, errorMessage: row.error })),
      },
    },
  })
  return created
}

const rowsOf = async (messageId: string) => {
  const rows = await prisma.messageRecipient.findMany({ where: { messageId } })
  return ids.map((id) => rows.find((r) => r.memberId === id)).filter((r) => r !== undefined)
}
const settled = (messageId: string) =>
  vi.waitFor(
    async () => {
      const rows = await rowsOf(messageId)
      expect(rows.some((r) => r.deliveryStatus === 'pending')).toBe(false)
      return rows
    },
    { timeout: 4000 }
  )
const resend = (messageId: string, body: object = {}, headers = sender()) =>
  request(app).post(`/api/messages/${messageId}/resend`).set(headers).send(body)
const sentTo = () => sendMail.mock.calls.map((call) => call[0].to as string).sort()
const refusal = () =>
  Object.assign(new Error('no'), { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, response: '550 5.1.1 no such user' })

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.user.upsert({ where: { email: USER.email }, update: {}, create: { ...USER, passwordHash: 'x' } })
  await prisma.membership.upsert({
    where: { orgId_userId: { orgId, userId: USER.id } },
    update: {},
    create: { orgId, userId: USER.id },
  })
  for (const n of [0, 1, 2]) {
    const member = await prisma.member.create({
      data: { orgId, firstName: `Again${n}`, lastName: 'Test', email: address(n) },
    })
    ids.push(member.id)
  }
})

afterAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.member.deleteMany({ where: { id: { in: ids } } })
  await prisma.auditLog.deleteMany({ where: { actorUserId: USER.id } })
  await prisma.membership.deleteMany({ where: { userId: USER.id } })
  await prisma.user.delete({ where: { id: USER.id } })
  await prisma.$disconnect()
})

beforeEach(() => {
  sendMail.mockReset().mockResolvedValue({})
  Object.assign(process.env, { EMAIL_SERVER_HOST: 'mail.example.net', EMAIL_FROM: 'no-reply@example.net' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  process.env = { ...saved }
  vi.restoreAllMocks()
  if (!process.env.DATABASE_URL) return
  await prisma.message.deleteMany({ where: { createdByUserId: USER.id } })
  await prisma.optInPreference.deleteMany({ where: { memberId: { in: ids } } })
})

describe('sending a message again', () => {
  withDb('goes to those who failed, never to those who got it', async () => {
    const { id } = await message({ status: 'sent' }, { status: 'failed', error: 'x' }, { status: 'failed', error: 'x' })
    const res = await resend(id)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ sending: 2, unknown: 0 })
    const rows = await settled(id)
    expect(rows.map((r) => r.deliveryStatus)).toEqual(['sent', 'sent', 'sent'])
    expect(sentTo()).toEqual([address(1), address(2)])
    const audit = await prisma.auditLog.findFirst({ where: { actorUserId: USER.id, action: 'MESSAGE_RESENT' } })
    expect(audit?.entityId).toBe(id)
  })

  withDb('sends once when two people press it at once', async () => {
    const { id } = await message({ status: 'failed', error: 'x' }, { status: 'failed', error: 'x' })
    // The rows are held until both presses have read them and are waiting to write,
    // which is the only order in which one could repeat the other.
    let presses: ReturnType<typeof resend>[] = []
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM message_recipients WHERE message_id = ${id} FOR UPDATE`
        presses = [resend(id), resend(id)]
        // supertest sends nothing until then() is called.
        presses.forEach((press) => void press.then(() => {}))
        await vi.waitFor(
          async () => {
            const [{ waiting }] = await prisma.$queryRaw<{ waiting: bigint }[]>`
              SELECT count(*) AS waiting FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%message_recipients%'`
            expect(Number(waiting)).toBe(2)
          },
          { timeout: 4000 }
        )
      },
      { timeout: 10_000 }
    )
    const [first, second] = await Promise.all(presses)
    expect([first.status, second.status].sort()).toEqual([200, 409])
    await settled(id)
    expect(sentTo()).toEqual([address(0), address(1)])
  })

  withDb('sends once when two servers work on the same message', async () => {
    const stored = await message({ status: 'pending' }, { status: 'pending' }, { status: 'pending' })
    await Promise.all([deliverMessage(stored), deliverMessage(stored)])
    expect(sentTo()).toEqual([address(0), address(1), address(2)])
  })

  withDb('is safe while the first run is still going', async () => {
    let release = () => {}
    sendMail.mockRejectedValueOnce(refusal())
    sendMail.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
    const created = await request(app)
      .post('/api/messages')
      .set(sender())
      .send({ channel: 'email', body: 'Hi', target: { type: 'memberIds', memberIds: ids } })
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledTimes(2), { timeout: 4000 })

    expect((await resend(created.body.id)).body).toEqual({ sending: 1, unknown: 0 })
    release()
    await settled(created.body.id)

    const counts = ids.map((_, n) => sentTo().filter((to) => to === address(n)).length)
    expect(counts.sort()).toEqual([1, 1, 2])
  })

  withDb('leaves out an unknown result unless the sender asks for it', async () => {
    const { id } = await message(
      { status: 'failed', error: LOST },
      { status: 'failed', error: 'The server restarted before this was sent.' },
      { status: 'failed', error: 'x' }
    )
    expect((await request(app).get(`/api/messages/${id}/stats`).set(sender())).body).toMatchObject({ failed: 3, unknown: 2 })
    expect((await resend(id)).body).toEqual({ sending: 1, unknown: 2 })
    await settled(id)
    expect(sentTo()).toEqual([address(2)])

    const only = await resend(id)
    expect(only.status).toBe(409)
    expect(only.body.error).toContain('may')

    expect((await resend(id, { includeUnknown: true })).body).toEqual({ sending: 2, unknown: 0 })
    await settled(id)
    expect(sentTo()).toEqual([address(0), address(1), address(2)])
  })

  withDb('leaves out whoever cannot be emailed now, until that changes', async () => {
    await prisma.optInPreference.create({ data: { orgId, memberId: ids[0], channel: 'email', isOptedIn: false } })
    await prisma.member.update({ where: { id: ids[1] }, data: { email: null } })
    const { id } = await message(
      { status: 'failed', error: 'x' },
      { status: 'failed', error: LOST },
      { status: 'failed', error: 'x' }
    )
    const stats = async () => (await request(app).get(`/api/messages/${id}/stats`).set(sender())).body
    expect(await stats()).toMatchObject({ failed: 3, cannotEmail: 2, unknown: 0 })

    expect((await resend(id, { includeUnknown: true })).body).toEqual({ sending: 1, unknown: 0 })
    const rows = await settled(id)
    expect(rows.map((r) => r.errorMessage)).toEqual(['x', LOST, null])
    expect(sentTo()).toEqual([address(2)])

    const none = await resend(id, { includeUnknown: true })
    expect(none.status).toBe(409)
    expect(none.body.error).toContain('cannot be emailed')

    await prisma.optInPreference.deleteMany({ where: { memberId: ids[0] } })
    await prisma.member.update({ where: { id: ids[1] }, data: { email: address(1) } })
    expect(await stats()).toMatchObject({ failed: 2, cannotEmail: 0, unknown: 1 })
    expect((await resend(id)).body).toEqual({ sending: 1, unknown: 1 })
    await settled(id)
  })

  withDb('leaves out people marked inactive', async () => {
    await prisma.member.update({ where: { id: ids[0] }, data: { status: 'inactive' } })
    try {
      const { id } = await message({ status: 'failed', error: 'x' }, { status: 'failed', error: 'x' })
      const stats = await request(app).get(`/api/messages/${id}/stats`).set(sender())
      expect(stats.body).toMatchObject({ failed: 2, cannotEmail: 1 })
      expect((await resend(id)).body).toEqual({ sending: 1, unknown: 0 })
      await settled(id)
      expect(sentTo()).toEqual([address(1)])
    } finally {
      await prisma.member.update({ where: { id: ids[0] }, data: { status: 'active' } })
    }
  })

  withDb('needs the same permission and setup as the first send', async () => {
    const { id } = await message({ status: 'failed', error: 'x' })
    expect((await resend(id, {}, as('communications.view'))).status).toBe(403)
    expect((await resend('nothing')).status).toBe(404)
    process.env.EMAIL_SERVER_HOST = ''
    expect((await resend(id)).status).toBe(503)
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('says so when there is nobody to send to', async () => {
    const { id } = await message({ status: 'sent' })
    const res = await resend(id)
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('Nothing to send again')
  })
})

/**
 * A run that claimed its recipient 20 minutes ago and has had no answer to its
 * only send since. The test says how that send ends.
 */
async function stalledRun(messageId: string) {
  const past = new Date(Date.now() - 20 * 60_000)
  await prisma.message.update({ where: { id: messageId }, data: { createdAt: past } })
  let started = () => {}
  const sending = new Promise<void>((resolve) => (started = resolve))
  let fail = (_reason: Error) => {}
  sendMail.mockImplementationOnce(() => (started(), new Promise((_resolve, reject) => (fail = reject))))
  // Only the clock the claim is stamped with: recovery judges by what is stored.
  vi.useFakeTimers({ toFake: ['Date'], now: past })
  const run = deliverMessage({ id: messageId, subject: null, body: 'x' })
  await sending
  vi.useRealTimers()
  return { run, fail: (reason: Error) => fail(reason) }
}

describe('what is remembered about an unknown result', () => {
  withDb('outlasts another try that does not get through', async () => {
    const { id } = await message({ status: 'failed', error: LOST })
    sendMail.mockRejectedValueOnce(refusal())
    await resend(id, { includeUnknown: true })
    expect((await settled(id))[0].errorMessage).toBe(LOST)

    expect((await resend(id)).status).toBe(409)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('is dropped once another try gets through', async () => {
    const { id } = await message({ status: 'failed', error: LOST })
    await resend(id, { includeUnknown: true })
    expect((await settled(id))[0]).toMatchObject({ deliveryStatus: 'sent', errorMessage: null })
  })

  withDb('outlasts a run that stops before reaching the person again', async () => {
    const { id } = await message({ status: 'pending', error: LOST }, { status: 'pending', error: 'x' })
    // Queued again, which records the time, and then left.
    const past = new Date(Date.now() - 20 * 60_000)
    await prisma.message.update({ where: { id }, data: { createdAt: past } })
    await prisma.messageRecipient.updateMany({ where: { messageId: id }, data: { attemptedAt: past } })
    await failAbandonedRecipients()
    const errors = (await rowsOf(id)).map((r) => r.errorMessage)
    expect(errors[0]).toBe(LOST)
    expect(errors[1]).not.toBe('x')
    expect((await resend(id)).body).toEqual({ sending: 1, unknown: 1 })
    await settled(id)
  })

  withDb('is not overwritten by a late answer to an older run', async () => {
    const { id } = await message({ status: 'pending' })
    const old = await stalledRun(id)
    await failAbandonedRecipients()
    await resend(id, { includeUnknown: true })
    await settled(id)
    old.fail(refusal())
    await old.run
    expect((await rowsOf(id))[0]).toMatchObject({ deliveryStatus: 'sent', errorMessage: null })
  })

  withDb('is saved by a late run that nobody has replaced', async () => {
    const { id } = await message({ status: 'pending' })
    const old = await stalledRun(id)
    await failAbandonedRecipients()
    old.fail(refusal())
    await old.run
    expect((await rowsOf(id))[0].errorMessage).toContain('refused this address')
  })

  withDb('is not shown as an error while the message is on its way again', async () => {
    const { id } = await message({ status: 'pending', error: LOST }, { status: 'pending', error: 'Sending' })
    const res = await request(app).get(`/api/messages/${id}/recipients`).set(sender())
    expect(JSON.stringify(res.body)).not.toMatch(/Sending|arrived/)
    expect(res.body.recipients ?? res.body).toHaveLength(2)
  })

  withDb('has the time of the new try from the moment it is queued', async () => {
    const { id } = await message({ status: 'failed', error: 'x' }, { status: 'failed', error: 'x' })
    const old = await (async () => {
      let release = () => {}
      sendMail.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
      await resend(id)
      await vi.waitFor(() => expect(sendMail).toHaveBeenCalled(), { timeout: 4000 })
      return () => release()
    })()
    expect((await rowsOf(id)).every((r) => r.attemptedAt !== null)).toBe(true)
    old()
    await settled(id)
  })
})

describe('a send cut off between sending and saving', () => {
  withDb('is recorded as unknown, not as unsent', async () => {
    const { id } = await message({ status: 'pending' }, { status: 'pending' })
    let claimed = () => {}
    const sending = new Promise<void>((resolve) => (claimed = resolve))
    // The first send never returns, as if the server stopped during it.
    sendMail.mockImplementationOnce(() => (claimed(), new Promise(() => {})))
    void deliverMessage({ id, subject: null, body: 'x' })
    await sending

    const later = new Date(Date.now() - 20 * 60_000)
    await prisma.message.update({ where: { id }, data: { createdAt: later } })
    await prisma.messageRecipient.updateMany({ where: { messageId: id, attemptedAt: { not: null } }, data: { attemptedAt: later } })
    await failAbandonedRecipients()

    const errors = (await rowsOf(id)).map((r) => r.errorMessage).sort()
    expect(errors).toEqual(['Sending was interrupted before this was sent.', LOST])
  })
})
