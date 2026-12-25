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
