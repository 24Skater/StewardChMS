import type { Mail, SendResult } from './mail.js'

interface Member {
  firstName: string
  email: string | null
}

/** Tells one person they are serving, or reminds them. */
export async function emailServingNotice(
  send: (mail: Mail) => Promise<SendResult>,
  member: Member,
  slotDate: Date,
  kind: 'assigned' | 'reminder' = 'assigned'
): Promise<SendResult> {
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
