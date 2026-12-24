/** Emails a message's pending recipients, after the response has gone. */
import prisma from './prisma.js'
import { withMailRun, type Send } from './mail.js'
import { SENDING } from './pending-mail.js'

interface StoredMessage {
  id: string
  subject: string | null
  body: string
}

type Recipient = Awaited<ReturnType<typeof pendingRecipients>>[number]

function substituteVariables(
  body: string,
  member: { firstName: string; lastName: string; email?: string | null }
): string {
  return body
    .replace(/\{\{firstName\}\}/gi, member.firstName)
    .replace(/\{\{lastName\}\}/gi, member.lastName)
    .replace(/\{\{email\}\}/gi, member.email || '')
}

function pendingRecipients(messageId: string, ids?: string[]) {
  return prisma.messageRecipient.findMany({
    where: { messageId, deliveryStatus: 'pending', ...(ids && { id: { in: ids } }) },
    include: { member: true },
  })
}

/** The address and text for one recipient, or why they get nothing. */
async function prepare(recipient: Recipient, body: string): Promise<{ to: string; text: string } | { error: string }> {
  const { member } = recipient
  if (member) {
    // Default to opted in if no preference exists
    const optIn = await prisma.optInPreference.findUnique({
      where: { memberId_channel: { memberId: member.id, channel: 'email' } },
    })
    if (optIn && !optIn.isOptedIn) return { error: 'Member opted out of this channel' }
    if (member.email) return { to: member.email, text: substituteVariables(body, member) }
  } else {
    const guest = recipient.guestContact as { name?: string; email?: string } | null
    if (guest?.email) {
      return { to: guest.email, text: guest.name ? body.replace(/\{\{firstName\}\}/gi, guest.name) : body }
    }
  }
  return { error: 'No email contact info available' }
}

/** Takes the recipient for this run. False if another run has, or it is no longer pending. */
async function claim(id: string): Promise<boolean> {
  const { count } = await prisma.messageRecipient.updateMany({
    where: { id, deliveryStatus: 'pending', errorMessage: null },
    data: { errorMessage: SENDING, attemptedAt: new Date() },
  })
  return count === 1
}

/** Sends to one recipient. Returns why not, null if sent, or nothing if it is not this run's. */
async function deliverOne(send: Send, recipient: Recipient, message: StoredMessage) {
  // Before anything else, so that only the run holding it ever writes a result.
  if (!(await claim(recipient.id))) return undefined
  try {
    const prepared = await prepare(recipient, message.body)
    if ('error' in prepared) return prepared.error
    const result = await send({ ...prepared, subject: message.subject || 'A message from your church' })
    return result.sent ? null : result.error
  } catch (caught) {
    console.error(`Error sending to recipient ${recipient.id}:`, caught)
    return 'Something went wrong while sending.'
  }
}

async function deliverPending(send: Send, message: StoredMessage, ids?: string[]) {
  for (const recipient of await pendingRecipients(message.id, ids)) {
    const error = await deliverOne(send, recipient, message)
    if (error === undefined) continue
    await prisma.messageRecipient.update({
      where: { id: recipient.id },
      data: {
        deliveryStatus: error ? 'failed' : 'sent',
        deliveredAt: error ? null : new Date(),
        errorMessage: error,
      },
    })
  }
}

/** Sends to everyone pending, or only to `ids`. No time limit: only a failing server stops it. */
export function deliverMessage(message: StoredMessage, ids?: string[]) {
  return withMailRun((send) => deliverPending(send, message, ids), Infinity)
}
