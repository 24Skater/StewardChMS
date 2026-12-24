import prisma from './prisma.js'
import { MAX_SEND_MS } from './mail.js'

const REASON = 'The server restarted before this was sent.'
const CHECK_EVERY_MS = 10 * 60_000

const SECONDS_EACH = Math.ceil(MAX_SEND_MS / 1000)

/**
 * Fails the recipients that no process can still be sending. A run spends at most
 * MAX_SEND_MS on each recipient, so a message older than that for all
 * of them (plus five minutes) has been abandoned. Age is the only test, so a
 * second process, or the old one in a rolling restart, keeps what it is working on.
 */
export function failAbandonedRecipients(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE message_recipients AS r SET delivery_status = 'failed', error_message = ${REASON}
    FROM messages AS m
    WHERE r.message_id = m.id AND r.delivery_status = 'pending'
      AND m.created_at < (now() AT TIME ZONE 'utc') - make_interval(
        secs => 300 + ${SECONDS_EACH} * (SELECT count(*) FROM message_recipients AS c WHERE c.message_id = m.id))`
}

/** At startup, and again later for what was too recent to judge then. */
export function recoverAbandonedMail(): void {
  const run = () =>
    failAbandonedRecipients().catch((error) => console.error('Error recovering unsent messages:', error))
  void run()
  setInterval(run, CHECK_EVERY_MS).unref()
}
