import crypto from 'node:crypto'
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

/**
 * Whether somebody unsubscribed at an address, whoever's record holds it now.
 * Naming the one address asked about makes it a single lookup.
 */
export async function unsubscribedAddresses(only?: string): Promise<(email: string | null | undefined) => boolean> {
  const rows = await prisma.stoppedAddress.findMany({
    where: only ? { addressHash: addressHash(only) } : {},
    select: { addressHash: true },
  })
  const stopped = new Set(rows.map((row) => row.addressHash))
  return (email) => Boolean(email) && stopped.has(addressHash(email!))
}
