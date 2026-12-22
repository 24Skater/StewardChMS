/**
 * Everything a church may still do when its subscription says it may not write.
 * Each entry has a reason; add one only with a reason and a test.
 */

const READ_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
])

/** Models the data layer lets a read-only church write. */
const WRITABLE_MODELS = new Set([
  'auditlog', // the record of who did what must not have gaps
  'revokedtoken', // signing out has to revoke the token
  'passwordresettoken', // a person must be able to get back in to export
])

/**
 * A person's own password, which is all the password routes write and signing
 * in writes nothing. Any other key on `user`, nested relations included, is
 * refused.
 */
function isPasswordChange(operation: string, args: unknown): boolean {
  if (operation !== 'update' && operation !== 'updateMany') return false
  const keys = Object.keys((args as { data?: object } | undefined)?.data ?? {})
  return keys.length === 1 && keys[0] === 'passwordHash'
}

/** Anything not named as a read counts as a write, so new operations fail closed. */
export function needsWriteAccess(model: string, operation: string, args?: unknown): boolean {
  if (READ_OPERATIONS.has(operation)) return false
  const name = model.toLowerCase()
  if (name === 'user') return !isPasswordChange(operation, args)
  return !WRITABLE_MODELS.has(name)
}

interface ExemptRequest {
  reason: string
  /** Also allowed when the church has no access at all. */
  whenInactive?: boolean
  /** Writes church data, so the data layer is opened for this request too. */
  recordsData?: boolean
}

/** Requests with an unsafe method that are still served, keyed by path. All are POST. */
const EXEMPT_POSTS: Record<string, ExemptRequest> = {
  '/api/auth/login': { reason: 'sign in to read and export' },
  '/api/auth/logout': { reason: 'sign out and revoke the token', whenInactive: true },
  '/api/auth/change-password': { reason: "a person's own credential" },
  '/api/auth/forgot-password': { reason: 'password reset' },
  '/api/auth/reset-password': { reason: 'password reset' },
  '/api/auth/validate-password': { reason: 'only checks strength; writes nothing' },
  '/api/kiosk/activate': { reason: 'only issues a sign-in token; writes nothing' },
  '/api/kids-checkin/checkout': {
    reason: 'a child already checked in must always be able to be checked out',
    recordsData: true,
  },
  // The handler opens the data layer itself, for the church in the signed event.
  '/api/online-giving/webhook': {
    reason: 'money already taken must always be recorded',
    whenInactive: true,
  },
}

/** Express matches routes ignoring case and a trailing slash, so this does too. */
function normalizePath(path: string): string {
  return path.toLowerCase().replace(/(?<=.)\/+$/, '')
}

export function findExemption(method: string, path: string): ExemptRequest | undefined {
  if (method !== 'POST') return undefined
  // Staff check one child out at /checkout/:checkInId; the policy is the same.
  const key = normalizePath(path).replace(/^(\/api\/kids-checkin\/checkout)\/[^/]+$/, '$1')
  return EXEMPT_POSTS[key]
}
