import { describe, it, expect, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { failAbandonedRecipients, STALLED_AFTER_SECONDS } from './pending-mail.js'
import { MAX_SEND_MS } from './mail.js'
import { TEST_ORG_ID } from '../testing/org.js'

const db = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)
const USER = { id: 'pending-mail-user', email: 'pending-mail@test.example.com' }
const orgId = TEST_ORG_ID

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)

/**
 * A message `minutesAgo` old with this many recipients still pending, and one
 * already sent. `progressAgo` is how long since a send was last started.
 */
async function message(minutesAgo: number, pending: number, progressAgo?: number) {
  return db.message.create({
    data: {
      orgId,
      channel: 'email',
      body: 'x',
      createdByUserId: USER.id,
      createdAt: ago(minutesAgo),
      recipients: {
        create: [
          ...Array.from({ length: pending }, () => ({ orgId, deliveryStatus: 'pending' as const })),
          {
            orgId,
            deliveryStatus: 'sent' as const,
            attemptedAt: progressAgo === undefined ? null : ago(progressAgo),
          },
        ],
      },
    },
  })
}

const statuses = async (messageId: string) =>
  (await db.messageRecipient.findMany({ where: { messageId } })).map((r) => r.deliveryStatus).sort()
const pendingCount = async (messageId: string) => (await statuses(messageId)).filter((s) => s === 'pending').length
const reason = async (messageId: string) =>
  (await db.messageRecipient.findFirst({ where: { messageId, deliveryStatus: 'failed' } }))?.errorMessage

afterAll(async () => {
  if (!process.env.DATABASE_URL) return
  await db.message.deleteMany({ where: { createdByUserId: USER.id } })
  await db.user.delete({ where: { id: USER.id } })
  await db.$disconnect()
})

describe('recipients left pending by a process that stopped', () => {
  withDb('are judged by when the run last made progress, not by its size', async () => {
    await db.user.upsert({ where: { email: USER.email }, update: {}, create: { ...USER, passwordHash: 'x' } })
    // Stopped six minutes ago, with far too many left to wait out one by one.
    const stopped = await message(60, 3000, 6)
    // Hours old and slow, but a send was started within the longest one can take.
    const slow = await message(600, 20, 2)
    const fresh = await message(2, 2)
    const neverStarted = await message(6, 2)

    await failAbandonedRecipients()

    expect(await pendingCount(stopped.id)).toBe(0)
    // Those who had it already are left as they were.
    expect(await statuses(stopped.id)).toContain('sent')
    expect(await statuses(neverStarted.id)).toEqual(['failed', 'failed', 'sent'])
    expect(await pendingCount(slow.id)).toBe(20)
    expect(await pendingCount(fresh.id)).toBe(2)
    expect(await pendingCount(neverStarted.id)).toBe(0)
    expect(await reason(stopped.id)).toBe('Sending was interrupted before this was sent.')
    // With no record of any send, an earlier version may have been sending it.
    expect(await reason(neverStarted.id)).toContain('may or may not have arrived')
  })

  withDb('are kept while an earlier version is still delivering', async () => {
    const rolling = await message(60, 2)
    await db.messageRecipient.updateMany({
      where: { messageId: rolling.id, deliveryStatus: 'sent' },
      data: { deliveredAt: ago(1) },
    })
    await failAbandonedRecipients()
    expect(await pendingCount(rolling.id)).toBe(2)
  })

  it('wait longer than any one message can take', () => {
    expect(STALLED_AFTER_SECONDS * 1000).toBeGreaterThan(2 * MAX_SEND_MS)
  })
})
