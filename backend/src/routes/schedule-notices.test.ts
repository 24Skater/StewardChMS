/** Who is emailed about serving, and when. The mail transport is faked. */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'

const sendMail = vi.fn()
let transportLog: { debug: (entry: object, reply: string) => void }
vi.mock('nodemailer', () => ({
  default: {
    createTransport: (options: { logger: typeof transportLog }) => {
      transportLog = options.logger
      return { sendMail, close: vi.fn() }
    },
  },
}))

const { default: app } = await import('../app.js')
const { signToken } = await import('../lib/auth.js')
const { TEST_ORG_ID } = await import('../testing/org.js')
const { resetPlatformClient } = await import('../lib/platform/entitlements.js')
const { emailOnce, sendDueReminders } = await import('../lib/schedule-mail.js')
const { default: appPrisma } = await import('../lib/prisma.js')

const prisma = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)
const orgId = TEST_ORG_ID
const USER = { id: 'notice-test-user', email: 'notices@test.example.com' }
const token = () =>
  signToken({ userId: USER.id, email: USER.email, orgId, roles: [], permissions: ['schedules.view', 'schedules.manage'] })
    .accessToken
const saved = { ...process.env }
// Each test makes several requests and waits on background sends: slow on a loaded machine.
vi.setConfig({ testTimeout: 20_000 })

let calendarId = ''
let periodId = ''
let memberId = ''
let secondId = ''
let month = 0

/** Midnight `offset` days from today, as generated slots are stored. */
const day = (offset: number) => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
}

async function period(status: 'DRAFT' | 'PUBLISHED') {
  month += 1
  const row = await prisma.schedulePeriod.create({
    data: { orgId, calendarId, year: 2030 + Math.floor(month / 12), month: (month % 12) + 1, status },
  })
  periodId = row.id
}

async function slot(offset: number, assignment?: { memberId?: string; notifiedAt?: Date; reminderSentAt?: Date }) {
  const row = await prisma.scheduleSlot.create({ data: { orgId, periodId, slotDate: day(offset) } })
  if (assignment) {
    await prisma.slotAssignment.create({
      data: { orgId, slotId: row.id, assignedById: USER.id, memberId, ...assignment },
    })
  }
  return row.id
}

const assignments = () => prisma.slotAssignment.findMany({ where: { slot: { periodId } } })
const url = () => `/api/ministry-calendars/${calendarId}/periods/${periodId}`
const auth = () => ({ Authorization: `Bearer ${token()}` })
const publish = () => request(app).post(`${url()}/publish`).set(auth())
const assign = (slotId: string) => request(app).post(`/api/schedule-slots/${slotId}/assign`).set(auth()).send({ memberId })
/** Opens the period page, then waits for the sends expected so far and a moment for any extra one. */
const open = async (sends = 0) => {
  expect((await request(app).get(url()).set(auth())).status).toBe(200)
  await vi.waitFor(() => expect(sendMail.mock.calls.length).toBeGreaterThanOrEqual(sends), { timeout: 4000 })
  await new Promise((resolve) => setTimeout(resolve, 300))
}
const recorded = () =>
  vi.waitFor(async () => expect((await assignments())[0].reminderSentAt).not.toBeNull(), { timeout: 4000 })
const optOut = () => prisma.optInPreference.create({ data: { orgId, memberId, channel: 'email', isOptedIn: false } })
const failWith = (failure: object) => sendMail.mockRejectedValue(Object.assign(new Error('no'), failure))

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return
  await prisma.user.upsert({ where: { email: USER.email }, update: {}, create: { ...USER, passwordHash: 'x' } })
  await prisma.membership.upsert({
    where: { orgId_userId: { orgId, userId: USER.id } },
    update: {},
    create: { orgId, userId: USER.id },
  })
  const ministry = await prisma.ministry.create({ data: { orgId, name: `Notices ${Date.now()}` } })
  const calendar = await prisma.ministryCalendar.create({
    data: { orgId, name: 'Notices', ministryId: ministry.id, shareToken: `notices-${Date.now()}`, createdById: USER.id },
  })
  calendarId = calendar.id
  const members = await Promise.all(
    ['One', 'Two'].map((lastName) =>
      prisma.member.create({ data: { orgId, firstName: 'Notice', lastName, email: `${lastName.toLowerCase()}@notices.example.com` } })
    )
  )
  ;[memberId, secondId] = members.map((m) => m.id)
})

afterAll(async () => {
  if (!process.env.DATABASE_URL) return
  const calendar = await prisma.ministryCalendar.delete({ where: { id: calendarId } })
  await prisma.ministry.delete({ where: { id: calendar.ministryId } })
  await prisma.member.deleteMany({ where: { id: { in: [memberId, secondId] } } })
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
  resetPlatformClient(undefined)
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (!process.env.DATABASE_URL) return
  await prisma.schedulePeriod.deleteMany({ where: { calendarId } })
  await prisma.optInPreference.deleteMany({ where: { memberId } })
  await prisma.setting.deleteMany({ where: { orgId, category: 'church', key: 'timezone' } })
  await prisma.member.update({ where: { id: memberId }, data: { email: 'one@notices.example.com' } })
})

describe('reminders when a period page is opened', () => {
  withDb('are sent once, for a published slot inside the reminder window', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    await open(1)
    await recorded()
    await open(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0].subject).toBe('Upcoming service reminder')
  })

  withDb('are sent on the day itself', async () => {
    await period('PUBLISHED')
    await slot(0, {})
    await open(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a draft', 'DRAFT', 1, {}],
    ['a past slot', 'PUBLISHED', -1, {}],
    ['an old published period', 'PUBLISHED', -90, {}],
    ['a slot still too far off', 'PUBLISHED', 5, {}],
    ['a reminder already sent', 'PUBLISHED', 1, { reminderSentAt: new Date() }],
    ['someone just told, inside the window', 'PUBLISHED', 1, { notifiedAt: new Date() }],
  ] as const)('send nothing about %s', async (_what, status, offset, data) => {
    if (!process.env.DATABASE_URL) return
    await period(status)
    await slot(offset, data)
    await open()
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('still remind someone told before the window opened', async () => {
    await period('PUBLISHED')
    await slot(1, { notifiedAt: day(-10) })
    await open(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Pacific/Kiritimati', 0],
    ['America/New_York', 1],
    ['not/a-zone', 1],
  ])("judge today by the church's timezone (%s)", async (zone, sends) => {
    if (!process.env.DATABASE_URL) return
    vi.useFakeTimers({ toFake: ['Date'] })
    // 11 March already at UTC+14, still 10 March in New York.
    vi.setSystemTime(new Date('2027-03-10T15:00:00Z'))
    await prisma.setting.create({ data: { orgId, category: 'church', key: 'timezone', value: zone } })
    await period('PUBLISHED')
    await slot(0, {})
    await open(sends)
    expect(sendMail).toHaveBeenCalledTimes(sends)
  })

  withDb('are not recorded as sent when the server fails, and are tried next time', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    failWith({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 450 })
    await open(1)
    // The claim is given back after the send fails, however long the database takes.
    await vi.waitFor(async () => expect((await assignments())[0].reminderSentAt).toBeNull(), { timeout: 4000 })
    await open(2)
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  withDb('are not sent again when the server may already have them', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    sendMail.mockImplementation(async () => {
      transportLog.debug({ tnx: 'server' }, '354 go ahead')
      throw Object.assign(new Error('closed'), { code: 'ECONNECTION' })
    })
    await open(1)
    for (let again = 0; again < 4; again += 1) await open(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect((await assignments())[0].reminderSentAt).not.toBeNull()
  })

  withDb('are claimed in the database, so a second server with older data sends nothing', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    const stale = await prisma.scheduleSlot.findMany({
      where: { periodId },
      include: { assignment: { include: { member: true } } },
    })
    await sendDueReminders(stale, 2)
    await sendDueReminders(stale, 2)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('do not retry a refused address until it changes', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    failWith({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, response: '550 5.1.1 no such user' })
    await open(1)
    await open(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
    await prisma.member.update({ where: { id: memberId }, data: { email: 'fixed@notices.example.com' } })
    await open(2)
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  withDb('are sent once when two people open the page at once', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    sendMail.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({}), 150)))
    await Promise.all([open(1), open(1)])
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('are not sent for a read-only church', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    resetPlatformClient({ getState: async () => 'READ_ONLY' } as never)
    await open()
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('are not sent to someone who turned email off', async () => {
    await period('PUBLISHED')
    await slot(1, {})
    await optOut()
    await open()
    expect(sendMail).not.toHaveBeenCalled()
    expect((await assignments())[0].reminderSentAt).toBeNull()
  })
})

describe('publishing', () => {
  withDb('tells each person once, however many press it', async () => {
    await period('DRAFT')
    await slot(7, {})
    const statuses = (await Promise.all([publish(), publish()])).map((r) => r.status).sort()
    expect(statuses).toEqual([200, 409])
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('does not tell again someone already told', async () => {
    await period('DRAFT')
    await slot(7, { notifiedAt: day(-1) })
    expect((await publish()).body.data.notifications).toMatchObject({ sent: 0, notSent: 0 })
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('is followed by no reminder for the same slot', async () => {
    await period('DRAFT')
    await slot(1, {})
    await publish()
    await open(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('names who has turned email off, and emails the others', async () => {
    await period('DRAFT')
    await slot(7, {})
    await slot(14, { memberId: secondId })
    await optOut()
    const res = await publish()
    expect(res.body.data.notifications).toMatchObject({ sent: 1, notSent: 0, optedOut: ['Notice One'] })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect((await assignments()).find((a) => a.memberId === memberId)!.notifiedAt).toBeNull()
  })
})

describe('assigning into a published period', () => {
  withDb('does not record a failed notice as given', async () => {
    await period('PUBLISHED')
    failWith({ code: 'ECONNECTION' })
    const res = await assign(await slot(7))
    expect(res.body.data.notification.sent).toBe(false)
    expect((await assignments())[0].notifiedAt).toBeNull()
  })

  withDb('says when the person has turned email off', async () => {
    await period('PUBLISHED')
    await optOut()
    const res = await assign(await slot(7))
    expect(res.body.data.notification).toEqual({ sent: false, reason: 'Notice One has turned email off.' })
    expect(sendMail).not.toHaveBeenCalled()
  })
})

describe('sending notices again after publishing', () => {
  const notify = () => request(app).post(`${url()}/notify`).set(auth())
  const told = async () => (await assignments()).map((a) => [a.memberId, a.notifiedAt !== null])

  withDb('goes only to those who were not told', async () => {
    await period('PUBLISHED')
    await slot(3, { notifiedAt: day(-1) })
    await slot(4, { memberId: secondId })
    const res = await notify()
    expect(res.status).toBe(200)
    expect(res.body.data.notifications).toEqual({ sent: 1, notSent: 0, reason: null, optedOut: [] })
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0].to).toBe('two@notices.example.com')
    expect((await told()).every(([, was]) => was)).toBe(true)
    expect((await notify()).body.data.notifications.sent).toBe(0)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('leaves out whoever cannot be emailed now, until that changes', async () => {
    await period('PUBLISHED')
    await slot(3, {})
    await slot(4, { memberId: secondId })
    await prisma.optInPreference.create({ data: { orgId, memberId, channel: 'email', isOptedIn: false } })
    await prisma.member.update({ where: { id: secondId }, data: { email: null } })
    const reachable = async () => {
      const res = await request(app).get(url()).set(auth())
      return res.body.data.slots.map((s: { assignment: { canBeEmailed: boolean } }) => s.assignment.canBeEmailed)
    }
    try {
      expect(await reachable()).toEqual([false, false])
      expect((await notify()).body.data.notifications).toEqual({ sent: 0, notSent: 0, reason: null, optedOut: [] })
      expect(sendMail).not.toHaveBeenCalled()
    } finally {
      await prisma.optInPreference.deleteMany({ where: { memberId } })
      await prisma.member.update({ where: { id: secondId }, data: { email: 'two@notices.example.com' } })
    }
    expect(await reachable()).toEqual([true, true])
    expect((await notify()).body.data.notifications.sent).toBe(2)
  })

  withDb('counts a reminder as having told them', async () => {
    await period('PUBLISHED')
    await slot(3, { reminderSentAt: day(-1) })
    expect((await notify()).body.data.notifications.sent).toBe(0)
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('leaves out people marked inactive', async () => {
    await period('PUBLISHED')
    await slot(3, {})
    await prisma.member.update({ where: { id: memberId }, data: { status: 'inactive' } })
    try {
      expect((await notify()).body.data.notifications.sent).toBe(0)
      expect(sendMail).not.toHaveBeenCalled()
    } finally {
      await prisma.member.update({ where: { id: memberId }, data: { status: 'active' } })
    }
  })

  withDb('refuses a calendar that is no longer active', async () => {
    await period('PUBLISHED')
    await slot(3, {})
    await prisma.ministryCalendar.update({ where: { id: calendarId }, data: { isActive: false } })
    try {
      expect((await notify()).status).toBe(404)
      expect(sendMail).not.toHaveBeenCalled()
    } finally {
      await prisma.ministryCalendar.update({ where: { id: calendarId }, data: { isActive: true } })
    }
  })

  withDb('refuses a period asked for under another calendar', async () => {
    await period('PUBLISHED')
    await slot(3, {})
    const mine = await prisma.ministryCalendar.findUniqueOrThrow({ where: { id: calendarId } })
    const other = await prisma.ministryCalendar.create({
      data: {
        orgId,
        name: 'Other',
        ministryId: mine.ministryId,
        shareToken: `other-${Date.now()}`,
        createdById: USER.id,
      },
    })
    try {
      const res = await request(app)
        .post(`/api/ministry-calendars/${other.id}/periods/${periodId}/notify`)
        .set(auth())
      expect(res.status).toBe(404)
      expect(sendMail).not.toHaveBeenCalled()
    } finally {
      await prisma.ministryCalendar.delete({ where: { id: other.id } })
    }
  })

  withDb('goes by today where the church is', async () => {
    await period('PUBLISHED')
    const row = await prisma.scheduleSlot.create({
      data: { orgId, periodId, slotDate: new Date(2031, 2, 10, 12) },
    })
    await prisma.slotAssignment.create({ data: { orgId, slotId: row.id, assignedById: USER.id, memberId } })
    const key = { orgId, category: 'church', key: 'timezone' }
    const value = 'Pacific/Kiritimati'
    await prisma.setting.upsert({ where: { org_category_key: key }, update: { value }, create: { ...key, value } })
    // Still the 10th here, already the 11th there.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2031-03-10T11:00:00Z') })
    try {
      expect((await request(app).get(url()).set(auth())).body.data.today).toBe('2031-03-11')
      expect((await notify()).body.data.notifications.sent).toBe(0)
      expect(sendMail).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      await prisma.setting.deleteMany({ where: { orgId, category: 'church', key: 'timezone' } })
    }
  })

  withDb('says when the server may have the message to one just assigned', async () => {
    await period('PUBLISHED')
    const slotId = await slot(3)
    sendMail.mockImplementation(async () => {
      transportLog.debug({ tnx: 'server' }, '354 go ahead')
      throw Object.assign(new Error('closed'), { code: 'ECONNECTION' })
    })
    expect((await assign(slotId)).body.data.notification).toMatchObject({ sent: false, mayHaveArrived: true })
  })

  withDb('sends once when two people press it at once', async () => {
    await period('PUBLISHED')
    await slot(3, {})
    await Promise.all([notify(), notify()])
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('can follow a publish that failed', async () => {
    await period('DRAFT')
    await slot(3, {})
    failWith({ code: 'EAUTH' })
    expect((await publish()).body.data.notifications.sent).toBe(0)
    sendMail.mockResolvedValue({})
    expect((await notify()).body.data.notifications.sent).toBe(1)
  })

  withDb('does not send again what may have arrived, and says who', async () => {
    await period('PUBLISHED')
    await slot(3, {})
    sendMail.mockImplementation(async () => {
      transportLog.debug({ tnx: 'server' }, '354 go ahead')
      throw Object.assign(new Error('closed'), { code: 'ECONNECTION' })
    })
    expect((await notify()).body.data.notifications).toMatchObject({ sent: 0, notSent: 0, unknown: ['Notice One'] })
    await notify()
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  withDb('says nothing about dates already past', async () => {
    await period('PUBLISHED')
    await slot(-1, {})
    expect((await notify()).body.data.notifications.sent).toBe(0)
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('waits for the period to be published', async () => {
    await period('DRAFT')
    await slot(3, {})
    const res = await notify()
    expect(res.status).toBe(409)
    expect(res.body.error).toContain('Publish')
    expect(sendMail).not.toHaveBeenCalled()
  })

  withDb('needs permission to manage schedules', async () => {
    await period('PUBLISHED')
    const viewer = signToken({ userId: USER.id, email: USER.email, orgId, roles: [], permissions: ['schedules.view'] }).accessToken
    const res = await request(app).post(`${url()}/notify`).set({ Authorization: `Bearer ${viewer}` })
    expect(res.status).toBe(403)
  })
})

describe('a claim on a notice that did not go', () => {
  const one = async () => {
    await period('PUBLISHED')
    await slot(3, {})
    const stored = await prisma.scheduleSlot.findFirstOrThrow({
      where: { periodId },
      include: { assignment: { include: { member: true } } },
    })
    return { slotDate: stored.slotDate, assignment: stored.assignment! }
  }
  const claimed = async () => (await assignments())[0].notifiedAt !== null
  const refuse = async () => ({ sent: false as const, error: 'no', serverDown: false })

  /** Lets the claim through, then fails the next `failures` writes, as if the database were away. */
  const databaseAway = (failures: number) => {
    const write = appPrisma.slotAssignment.updateMany.bind(appPrisma.slotAssignment)
    let calls = 0
    return vi.spyOn(appPrisma.slotAssignment, 'updateMany').mockImplementation(((args: Parameters<typeof write>[0]) => {
      calls += 1
      return calls > 1 && calls <= failures + 1 ? Promise.reject(new Error('database away')) : write(args)
    }) as never)
  }

  withDb('is given back when sending throws', async () => {
    const { slotDate, assignment } = await one()
    const boom = async () => {
      throw new Error('boom')
    }
    await expect(emailOnce(boom, slotDate, assignment, 'notifiedAt')).rejects.toThrow('boom')
    expect(await claimed()).toBe(false)
  })

  withDb('is given back once the database answers again', async () => {
    const { slotDate, assignment } = await one()
    databaseAway(2)
    await emailOnce(refuse, slotDate, assignment, 'notifiedAt')
    expect(await claimed()).toBe(false)
  })

  withDb('is reported, not looped on, when the database stays away', async () => {
    const { slotDate, assignment } = await one()
    const spy = databaseAway(100)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(emailOnce(refuse, slotDate, assignment, 'notifiedAt')).rejects.toThrow('database away')
    expect(spy.mock.calls.length).toBeLessThan(6)
    expect(log).toHaveBeenCalledWith(
      `Assignment ${assignment.id}: the person was not told, but it still reads as told.`
    )
  })
})
