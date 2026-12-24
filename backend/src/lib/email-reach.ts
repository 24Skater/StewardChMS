/** What to select from a member to know whether email can reach them. */
export const emailReach = {
  email: true,
  optInPreferences: { where: { channel: 'email' as const }, select: { isOptedIn: true } },
}

/** Has an address and has not turned email off. No preference means opted in. */
export const canBeEmailed = (member: { email: string | null; optInPreferences: { isOptedIn: boolean }[] }): boolean =>
  Boolean(member.email) && member.optInPreferences[0]?.isOptedIn !== false
