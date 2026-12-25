import crypto from 'node:crypto'
import type { Prisma } from '@prisma/client'
import prisma from './prisma.js'
import { requireOrgId } from './org-context.js'

/** What to select from a member to know whether email can reach them. */
export const emailReach = {
  email: true,
  status: true,
  optInPreferences: { where: { channel: 'email' as const }, select: { isOptedIn: true, bulkUnsubscribedAt: true } },
}

/**
 * Has an address, has not turned email off (no preference means opted in), and
 * is not inactive. Whether a message was addressed to inactive people is not
 * stored, so sending again always leaves them out.
 */
export const canBeEmailed = (member: {
  email: string | null
  status: string
  optInPreferences: { isOptedIn: boolean }[]
}): boolean =>
  Boolean(member.email) && member.status !== 'inactive' && member.optInPreferences[0]?.isOptedIn !== false

/** Asked for no more church-wide messages. Notices about their own dates still go. */
export const unsubscribedAt = (member: { optInPreferences: { bulkUnsubscribedAt: Date | null }[] }) =>
  member.optInPreferences[0]?.bulkUnsubscribedAt ?? null

/** How an address is remembered: per church, so it cannot be matched between two. */
export const addressHash = (email: string) =>
  crypto.createHash('sha256').update(`${requireOrgId()}:${email.trim().toLowerCase()}`).digest('hex')

/** The records that have unsubscribed: the address each had then, and the one it has now. */
export const unsubscribedRecords = (where: Prisma.OptInPreferenceWhereInput = {}) =>
  prisma.optInPreference.findMany({
    where: { channel: 'email', bulkUnsubscribedAt: { not: null }, ...where },
    select: { memberId: true, bulkUnsubscribedAddressHash: true, member: { select: { email: true } } },
  })

/** An unsubscribed record stops the address it had then and the one it has now. */
export const stoppedHashes = (record: Awaited<ReturnType<typeof unsubscribedRecords>>[number]) => {
  const hashes = [record.bulkUnsubscribedAddressHash, record.member.email && addressHash(record.member.email)]
  return hashes.filter((hash): hash is string => Boolean(hash))
}

/**
 * Whether an address has unsubscribed, on whichever record. An inbox is one
 * reader, however the address is typed and wherever staff have put it. Naming
 * the one address asked about keeps the read small.
 */
export async function unsubscribedAddresses(only?: string): Promise<(email: string | null | undefined) => boolean> {
  const records =
    only === undefined
      ? await unsubscribedRecords()
      : (
          await Promise.all([
            unsubscribedRecords({ bulkUnsubscribedAddressHash: addressHash(only) }),
            unsubscribedRecords({ member: { email: { contains: only.trim(), mode: 'insensitive' } } }),
          ])
        ).flat()
  const stopped = new Set(records.flatMap(stoppedHashes))
  return (email) => Boolean(email) && stopped.has(addressHash(email!))
}
