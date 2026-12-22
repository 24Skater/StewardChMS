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
  'user', // a person's own password; the account is not the church's data
])

/** Anything not named as a read counts as a write, so new operations fail closed. */
export function needsWriteAccess(model: string, operation: string): boolean {
  return !READ_OPERATIONS.has(operation) && !WRITABLE_MODELS.has(model.toLowerCase())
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
  '/api/online-giving/webhook': {
    reason: 'money already taken must always be recorded',
    whenInactive: true,
    recordsData: true,
  },
}

/** Donors are members of the public and are not told about the church's billing. */
export const PUBLIC_REFUSALS: Record<string, string> = {
  '/api/online-giving/create-payment-intent': 'Online giving is not available right now.',
}

/** Express matches routes ignoring case and a trailing slash, so this does too. */
export function normalizePath(path: string): string {
  return path.toLowerCase().replace(/(?<=.)\/+$/, '')
}

export function findExemption(method: string, path: string): ExemptRequest | undefined {
  return method === 'POST' ? EXEMPT_POSTS[normalizePath(path)] : undefined
}
