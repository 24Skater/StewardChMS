import prisma from './prisma.js'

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

const sameAddress = (email: string) => email.trim().toLowerCase()

/** The records in this church that have unsubscribed, and the address each has now. */
export const unsubscribedRecords = () =>
  prisma.optInPreference.findMany({
    where: { channel: 'email', bulkUnsubscribedAt: { not: null } },
    select: { memberId: true, member: { select: { email: true } } },
  })

/**
 * Whether an address has unsubscribed, on whichever record. An inbox is one
 * reader, however the address is typed and wherever staff have put it.
 */
export async function unsubscribedAddresses(): Promise<(email: string | null | undefined) => boolean> {
  const stopped = new Set((await unsubscribedRecords()).map((r) => sameAddress(r.member.email ?? '')))
  stopped.delete('')
  return (email) => Boolean(email) && stopped.has(sameAddress(email!))
}

export const isSameAddress = (a: string | null, b: string | null) => Boolean(a && b) && sameAddress(a!) === sameAddress(b!)
