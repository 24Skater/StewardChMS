import prisma from './prisma.js'
import { withMailRun, type Send, type SendResult } from './mail.js'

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
async function churchToday(): Promise<string> {
  const saved = await prisma.setting.findFirst({ where: { category: 'church', key: 'timezone' } })
  try {
    return calendarDay(new Date(), String(saved?.value || '') || undefined)
  } catch {
    return calendarDay(new Date())
  }
}

// Stops two views of one period from sending the same reminder at once.
const inFlight = new Set<string>()
// shortcut: forgotten on restart, so a refused address is then tried once more.
const refused = new Set<string>()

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
    return inFlight.has(assignment.id) || refused.has(key) ? [] : [{ slotDate, assignment, key }]
  })
  due.forEach(({ assignment }) => inFlight.add(assignment.id))

  try {
    await withMailRun(async (send) => {
      for (const { slotDate, assignment, key } of due) {
        const result = await emailServingNotice(send, assignment.member, slotDate, 'reminder')
        if (result.sent) {
          await prisma.slotAssignment.update({ where: { id: assignment.id }, data: { reminderSentAt: new Date() } })
        } else if (result.refused) {
          refused.add(key)
        }
      }
    }, Infinity)
  } finally {
    due.forEach(({ assignment }) => inFlight.delete(assignment.id))
  }
}
