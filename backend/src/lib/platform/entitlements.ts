/**
 * What this app lets a church do, according to its Steward subscription.
 *
 * Self-hosted installs have no console: with `PLATFORM_CONSOLE_URL` or
 * `PLATFORM_SERVICE_TOKEN` unset every check answers `full` without a network
 * call. On the platform:
 *
 *   ACTIVE / GRACE        full
 *   READ_ONLY             read_only: reads and exports, no writes
 *   REVOKED / not bought  inactive
 *
 * An unreachable console never locks a church out: see `client.ts` for the
 * cache, and `orgAccess` for a church the client has never seen.
 */

import { currentOrg } from '../org-context.js'
import { PlatformClient } from './client.js'
import { canWrite, type EntitlementState } from './entitlement-state.js'

const PRODUCT = 'chms'

export const READ_ONLY_MESSAGE =
  "This church's Steward subscription is read-only, so nothing can be changed. " +
  'You can still view and export everything.'

export const INACTIVE_MESSAGE =
  "This church's Steward subscription does not currently include Congregation."

export type Access = 'full' | 'read_only' | 'inactive'

/** Thrown by the data layer when a read-only church tries to write. */
export class EntitlementError extends Error {
  readonly status = 402
  readonly code = 'subscription_read_only'

  constructor() {
    super(READ_ONLY_MESSAGE)
    this.name = 'EntitlementError'
  }
}

let client: PlatformClient | null | undefined

/** One shared client, so its caches work; null when there is no console. */
export function platformClient(env: NodeJS.ProcessEnv = process.env): PlatformClient | null {
  if (client !== undefined) return client

  const consoleUrl = env.PLATFORM_CONSOLE_URL
  const serviceToken = env.PLATFORM_SERVICE_TOKEN

  client =
    consoleUrl && serviceToken
      ? new PlatformClient({
          consoleUrl,
          serviceToken,
          onWarning: (message, detail) => console.warn(`[entitlements] ${message}`, detail),
        })
      : null

  return client
}

/** Test seam. */
export function resetPlatformClient(next?: PlatformClient | null): void {
  client = next
}

export async function orgAccess(
  orgId: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<Access> {
  const platform = platformClient(env)
  if (!platform) return 'full'

  let state: EntitlementState | undefined
  try {
    state = await platform.getState(orgId, PRODUCT)
  } catch (error) {
    // Thrown only when nothing was ever cached for this church.
    console.warn('[entitlements] No entitlement available; allowing.', error)
    return 'full'
  }

  if (state === undefined || state === 'REVOKED') return 'inactive'
  return canWrite(state) ? 'full' : 'read_only'
}

/** Refuses when the church in context may not write. A no-op outside a church. */
export async function assertWritable(): Promise<void> {
  const org = currentOrg()
  if (!org) return

  const readOnly = org.readOnly ?? (await orgAccess(org.orgId)) !== 'full'
  if (readOnly) throw new EntitlementError()
}

/** Where someone goes to renew, or null on a self-hosted install. */
export function billingUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = env.PLATFORM_CONSOLE_URL?.replace(/\/+$/, '')
  return base ? `${base}/dashboard` : null
}
