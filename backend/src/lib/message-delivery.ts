/** Emails a message's pending recipients, after the response has gone. */
import prisma from './prisma.js'
import { withMailRun, type Mail, type Send } from './mail.js'
import { unsubscribeUrl } from './unsubscribe.js'
import { unsubscribedAddresses } from './email-reach.js'
import { isUnknownResult, SENDING } from './pending-mail.js'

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

/** The text with the way to stop these emails under it, and the same for the mail program. */
function withUnsubscribe(memberId: string, text: string) {
  const url = unsubscribeUrl(memberId)
  if (!url) return { text }
  return {
    text: `${text}\n\n--\nTo stop church-wide emails from us, open this link:\n${url}`,
    // One-click unsubscribing is only defined for https.
    ...(url.startsWith('https:') && { unsubscribeUrl: url }),
  }
}

const ADDRESS_UNSUBSCRIBED = 'This address has unsubscribed from church-wide emails'

/** The address and text for one recipient, or why they get nothing. */
async function prepare(recipient: Recipient, body: string): Promise<Omit<Mail, 'subject'> | { error: string }> {
  const { member } = recipient
  if (member) {
    // Default to opted in if no preference exists
    const optIn = await prisma.optInPreference.findUnique({
      where: { memberId_channel: { memberId: member.id, channel: 'email' } },
    })
    if (optIn && !optIn.isOptedIn) return { error: 'Member opted out of this channel' }
    // Read now, not when the message was written: they may have just unsubscribed.
    if (optIn?.bulkUnsubscribedAt) return { error: 'Unsubscribed from church-wide emails' }
    // shortcut: reads every unsubscribed record for each send; store the addresses if a church has thousands.
    if ((await unsubscribedAddresses())(member.email)) return { error: ADDRESS_UNSUBSCRIBED }
    if (member.email) return { to: member.email, ...withUnsubscribe(member.id, substituteVariables(body, member)) }
  } else {
    const guest = recipient.guestContact as { name?: string; email?: string } | null
    if (guest?.email) {
      if ((await unsubscribedAddresses())(guest.email)) return { error: ADDRESS_UNSUBSCRIBED }
      return { to: guest.email, text: guest.name ? body.replace(/\{\{firstName\}\}/gi, guest.name) : body }
    }
  }
  return { error: 'No email contact info available' }
}

/**
 * Takes the recipient for this run, unless another run has it or it is no longer
 * pending. `attemptedAt` marks the claim as this run's; `before` is how an earlier
 * try ended, if there was one.
 */
async function claim(id: string) {
  const row = await prisma.messageRecipient.findUnique({
    where: { id },
    select: { deliveryStatus: true, errorMessage: true },
  })
  if (row?.deliveryStatus !== 'pending' || row.errorMessage === SENDING) return null
  const attemptedAt = new Date()
  const { count } = await prisma.messageRecipient.updateMany({
    where: { id, deliveryStatus: 'pending', errorMessage: row.errorMessage },
    data: { errorMessage: SENDING, attemptedAt },
  })
  return count === 1 ? { attemptedAt, before: row.errorMessage } : null
}

/** Sends to one recipient. Returns why not, or null if sent. */
async function deliverOne(send: Send, recipient: Recipient, message: StoredMessage) {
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
    // Before anything else, so that only the run holding it sends.
    const held = await claim(recipient.id)
    if (!held) continue
    const error = await deliverOne(send, recipient, message)
    // Only while the claim is still this run's: a later try must not be overwritten.
    await prisma.messageRecipient.updateMany({
      where: { id: recipient.id, attemptedAt: held.attemptedAt },
      data: {
        deliveryStatus: error ? 'failed' : 'sent',
        deliveredAt: error ? null : new Date(),
        // A new failure does not settle whether an earlier try arrived.
        errorMessage: error && isUnknownResult(held.before) ? held.before : error,
      },
    })
  }
}

/** Sends to everyone pending, or only to `ids`. No time limit: only a failing server stops it. */
export function deliverMessage(message: StoredMessage, ids?: string[]) {
  return withMailRun((send) => deliverPending(send, message, ids), Infinity)
}
