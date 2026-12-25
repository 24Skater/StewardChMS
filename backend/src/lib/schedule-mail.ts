import prisma from './prisma.js'
import { withMailRun, type Send, type SendResult } from './mail.js'
import { canBeEmailed } from './email-reach.js'

interface Member {
  id: string
  firstName: string
  lastName: string
  email: string | null
}

export interface NoticeSlot {
  slotDate: Date
  assignment: {
    id: string
    notifiedAt: Date | null
    reminderSentAt: Date | null
    member: Member
  } | null
}

type ReachableSlot = NoticeSlot & { assignment: { member: Parameters<typeof canBeEmailed>[0] } | null }

/** Tells one person they are serving, or reminds them, unless they turned email off. */
export async function emailServingNotice(
  send: Send,
  member: Member,
  slotDate: Date,
  kind: 'assigned' | 'reminder' = 'assigned'
): Promise<SendResult> {
  const preference = await prisma.optInPreference.findUnique({
    where: { memberId_channel: { memberId: member.id, channel: 'email' } },
  })
  if (preference && !preference.isOptedIn) {
    const error = `${member.firstName} ${member.lastName} has turned email off.`
    return { sent: false, error, serverDown: false, optedOut: true }
  }
  if (!member.email) return { sent: false, error: 'No email address is on file.', serverDown: false }
  const day = slotDate.toDateString()
  return send({
    to: member.email,
    subject: kind === 'reminder' ? 'Upcoming service reminder' : 'You have been scheduled to serve',
    text:
      kind === 'reminder'
        ? `Hi ${member.firstName}, this is a reminder that you are scheduled to serve on ${day}.`
        : `Hi ${member.firstName}, you have been scheduled to serve on ${day}.`,
  })
}

const calendarDay = (date: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)

/** Today where the church is, or where the server is if the church's timezone is unusable. */
export async function churchToday(): Promise<string> {
  const saved = await prisma.setting.findFirst({ where: { category: 'church', key: 'timezone' } })
  try {
    return calendarDay(new Date(), String(saved?.value || '') || undefined)
  } catch {
    return calendarDay(new Date())
  }
}

// shortcut: forgotten on restart, so a refused address is then tried once more.
const refused = new Set<string>()

type Told = 'notifiedAt' | 'reminderSentAt'
type Assignment = NonNullable<NoticeSlot['assignment']>

const mark = (id: string, field: Told, from: null | { not: null }, to: Date | null) =>
  prisma.slotAssignment.updateMany({ where: { id, [field]: from }, data: { [field]: to } })

const GIVE_BACK_TRIES = 4
const GIVE_BACK_WAIT_MS = 500

/** A claim left behind reads as "told", so a database that is briefly away is waited for. */
async function giveBack(id: string, field: Told): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await mark(id, field, { not: null }, null)
      return
    } catch (error) {
      if (attempt === GIVE_BACK_TRIES) {
        console.error(`Assignment ${id}: the person was not told, but it still reads as told.`)
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, GIVE_BACK_WAIT_MS * attempt))
    }
  }
}

/**
 * Claims the email in the database before sending, so that no other request or
 * server sends it too. The claim is given back only if it certainly did not go.
 * Returns null if it was already claimed.
 */
export async function emailOnce(send: Send, slotDate: Date, assignment: Assignment, field: Told) {
  const claim = await mark(assignment.id, field, null, new Date())
  if (claim.count === 0) return null
  const release = () => giveBack(assignment.id, field)
  const kind = field === 'notifiedAt' ? 'assigned' : 'reminder'
  const result = await emailServingNotice(send, assignment.member, slotDate, kind).catch(async (error) => {
    await release()
    throw error
  })
  if (!result.sent && !result.mayHaveArrived) await release()
  return result
}

const fullName = (member: Member) => `${member.firstName} ${member.lastName}`

/** Emails everyone not yet told. */
export async function notifyAssigned(slots: NoticeSlot[]) {
  let sent = 0
  let notSent = 0
  let reason: string | null = null
  const optedOut = new Set<string>()
  const unknown = new Set<string>()

  await withMailRun(async (send) => {
    for (const { slotDate, assignment } of slots) {
      if (!assignment || assignment.notifiedAt !== null) continue
      const result = await emailOnce(send, slotDate, assignment, 'notifiedAt')
      if (!result) continue
      if (result.sent) {
        sent += 1
      } else if (result.optedOut) {
        optedOut.add(fullName(assignment.member))
      } else if (result.mayHaveArrived) {
        unknown.add(fullName(assignment.member))
      } else {
        notSent += 1
        // The first says why; those after it only say they were not tried.
        reason ??= result.error
      }
    }
  })

  const lost = unknown.size > 0 ? { unknown: [...unknown] } : {}
  return { sent, notSent, reason, optedOut: [...optedOut], ...lost }
}

/**
 * The same, for a period already published: dates from today on, and only those
 * who can be emailed as things stand now. The page names the others.
 */
export async function notifyUpcoming(slots: ReachableSlot[]) {
  const today = await churchToday()
  return notifyAssigned(
    slots.filter(
      ({ slotDate, assignment }) =>
        calendarDay(slotDate) >= today &&
        // Someone already reminded knows the date.
        assignment &&
        !assignment.reminderSentAt &&
        canBeEmailed(assignment.member)
    )
  )
}

/** Reminds those serving from today on. Call only for a published period. */
export async function sendDueReminders(slots: NoticeSlot[], daysBefore: number): Promise<void> {
  const today = await churchToday()
  const now = new Date()
  const due = slots.flatMap(({ slotDate, assignment }) => {
    if (!assignment || assignment.reminderSentAt !== null || calendarDay(slotDate) < today) return []
    const opens = new Date(slotDate)
    opens.setDate(opens.getDate() - daysBefore)
    // Someone told inside the reminder window has only just been given the date.
    if (now < opens || (assignment.notifiedAt && assignment.notifiedAt >= opens)) return []
    const key = `${assignment.id}:${assignment.member.email}`
    return refused.has(key) ? [] : [{ slotDate, assignment, key }]
  })

  await withMailRun(async (send) => {
    for (const { slotDate, assignment, key } of due) {
      const result = await emailOnce(send, slotDate, assignment, 'reminderSentAt')
      if (result && !result.sent && result.refused) refused.add(key)
    }
  }, Infinity)
}
