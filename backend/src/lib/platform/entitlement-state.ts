/**
 * The shape of an entitlement, as the Steward console issues it. Only the
 * reading half of the contract, kept in this repository rather than in a
 * package so a self-hosted install needs nothing from the platform to build.
 */

export const ENTITLEMENT_STATES = ['ACTIVE', 'GRACE', 'READ_ONLY', 'REVOKED'] as const

export type EntitlementState = (typeof ENTITLEMENT_STATES)[number]

export interface Entitlement {
  state: EntitlementState
  limits: Record<string, unknown>
  /** Epoch seconds, or null when the entitlement has no deadline. */
  expiresAt: number | null
}

export interface OrgSnapshot {
  id: string
  slug: string
  status: string
}

export interface EntitlementSnapshot {
  org: OrgSnapshot
  entitlements: Record<string, Entitlement | undefined>
  /** When this snapshot was produced, epoch millis. */
  fetchedAt: number
  /** Served from cache because a refresh failed. The states are still the real ones. */
  stale: boolean
  /**
   * The outage outlasted the fail-open window, so states have been clamped to
   * READ_ONLY. Worth alerting on: it means this app has been cut off from the
   * console for a full day.
   */
  degraded: boolean
}

/** ACTIVE and GRACE may write. READ_ONLY may not - that is the whole point of it. */
export function canWrite(state: EntitlementState | undefined): boolean {
  return state === 'ACTIVE' || state === 'GRACE'
}

/** Everything except REVOKED may read, so a lapsed org can still export its data. */
export function canRead(state: EntitlementState | undefined): boolean {
  return state !== undefined && state !== 'REVOKED'
}
