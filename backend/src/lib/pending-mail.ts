import prisma from './prisma.js'
import { MAY_HAVE_ARRIVED } from './mail.js'

/** Marks a pending recipient as taken by a run, so that no other run sends it too. */
export const SENDING = 'Sending'

const NOT_SENT = 'The server restarted, so this was not sent.'
const CUT_OFF = `The server stopped while sending this, so it ${MAY_HAVE_ARRIVED}.`
// What earlier versions wrote for everyone, including the one they were sending.
const OLD_RESTART = 'The server restarted before this was sent.'

/** Matches the failed recipients who may have the message after all. */
export const UNKNOWN_RESULT = {
  OR: [{ errorMessage: { contains: MAY_HAVE_ARRIVED } }, { errorMessage: OLD_RESTART }],
}
export const isUnknownResult = (error: string | null) =>
  error !== null && (error.includes(MAY_HAVE_ARRIVED) || error === OLD_RESTART)

// Well over the longest a single message can take (MAX_SEND_MS), however many there are.
export const STALLED_AFTER_SECONDS = 300
const CHECK_EVERY_MS = 60_000

/**
 * Fails the recipients of messages on which no send has started for a while.
 * Whoever was being sent to is unknown, and so is everyone on a message with no
 * record of any send, which an earlier version may have been working through.
 * `delivered_at` counts too: it is the only progress an earlier version records.
 */
export function failAbandonedRecipients(): Promise<number> {
  return prisma.$executeRaw`
    WITH progress AS (
      SELECT m.id, max(r.attempted_at) AS attempted,
        GREATEST(m.created_at, max(r.attempted_at), max(r.delivered_at)) AS latest
      FROM messages AS m JOIN message_recipients AS r ON r.message_id = m.id
      WHERE m.id IN (SELECT message_id FROM message_recipients WHERE delivery_status = 'pending')
      GROUP BY m.id
    )
    UPDATE message_recipients AS r SET delivery_status = 'failed', error_message =
      CASE
        WHEN r.error_message = ${SENDING} OR p.attempted IS NULL THEN ${CUT_OFF}
        -- Queued again after an unknown result, which is still unknown.
        WHEN r.error_message LIKE ${`%${MAY_HAVE_ARRIVED}%`} OR r.error_message = ${OLD_RESTART} THEN r.error_message
        ELSE ${NOT_SENT}
      END
    FROM progress AS p
    WHERE r.message_id = p.id AND r.delivery_status = 'pending'
      AND p.latest < (now() AT TIME ZONE 'utc') - make_interval(secs => ${STALLED_AFTER_SECONDS})`
}

/** At startup, and again every minute for what was too recent to judge then. */
export function recoverAbandonedMail(): void {
  const run = () =>
    failAbandonedRecipients().catch((error) => console.error('Error recovering unsent messages:', error))
  void run()
  setInterval(run, CHECK_EVERY_MS).unref()
}
