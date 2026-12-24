import { describe, it, expect, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { failAbandonedRecipients } from './pending-mail.js'
import { TEST_ORG_ID } from '../testing/org.js'

const db = new PrismaClient()
const withDb = it.skipIf(!process.env.DATABASE_URL)
const USER = { id: 'pending-mail-user', email: 'pending-mail@test.example.com' }
const orgId = TEST_ORG_ID

/** A message `minutesAgo` old with this many recipients still pending, and one already sent. */
async function message(minutesAgo: number, pending: number) {
  return db.message.create({
    data: {
      orgId,
      channel: 'email',
      body: 'x',
      createdByUserId: USER.id,
      createdAt: new Date(Date.now() - minutesAgo * 60_000),
      recipients: {
        create: [
          ...Array.from({ length: pending }, () => ({ orgId, deliveryStatus: 'pending' as const })),
          { orgId, deliveryStatus: 'sent' as const },
        ],
      },
    },
  })
}

const statuses = async (messageId: string) =>
  (await db.messageRecipient.findMany({ where: { messageId } })).map((r) => r.deliveryStatus).sort()

afterAll(async () => {
  if (!process.env.DATABASE_URL) return
  await db.message.deleteMany({ where: { createdByUserId: USER.id } })
  await db.user.delete({ where: { id: USER.id } })
  await db.$disconnect()
})

describe('recipients left pending by a process that stopped', () => {
  withDb('are failed only once no process can still be sending them', async () => {
    await db.user.upsert({ where: { email: USER.email }, update: {}, create: { ...USER, passwordHash: 'x' } })
    const abandoned = await message(60, 2)
    const fresh = await message(2, 2)
    // An hour old, but 200 recipients can still be going out to a slow server.
    const long = await message(60, 200)
    // Twenty slow recipients, each tried twice, can take most of an hour.
    const slow = await message(30, 20)

    await failAbandonedRecipients()

    expect(await statuses(abandoned.id)).toEqual(['failed', 'failed', 'sent'])
    expect(await statuses(fresh.id)).toEqual(['pending', 'pending', 'sent'])
    expect((await statuses(slow.id)).filter((s) => s === 'pending')).toHaveLength(20)
    expect((await statuses(long.id)).filter((s) => s === 'pending')).toHaveLength(200)
    const failed = await db.messageRecipient.findFirst({ where: { messageId: abandoned.id, deliveryStatus: 'failed' } })
    expect(failed!.errorMessage).toBe('The server restarted before this was sent.')
  })
})
