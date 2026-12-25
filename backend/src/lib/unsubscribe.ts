/**
 * The unsubscribe link: it names a church and a member, signed, and nothing
 * else. It does not expire, because an old email must still be able to stop the
 * next one. Changing JWT_SECRET ends every link already sent.
 */
import crypto from 'node:crypto'
import { JWT_SECRET } from './auth.js'
import { currentOrg } from './org-context.js'
import { publicAddress } from './platform-domain.js'

// A key of its own, so that nothing signed for another purpose passes for a link.
const sign = (value: string): Buffer => {
  const key = crypto.createHmac('sha256', JWT_SECRET).update('stewardchms:bulk-unsubscribe:v1').digest()
  return crypto.createHmac('sha256', key).update(value).digest()
}

export function unsubscribeToken(orgId: string, memberId: string): string {
  const named = `${orgId}.${memberId}`
  return `${named}.${sign(named).toString('base64url')}`
}

export function readUnsubscribeToken(token: string): { orgId: string; memberId: string } | null {
  const [orgId, memberId, signature, extra] = token.split('.')
  if (!signature || extra !== undefined) return null
  const expected = Buffer.from(sign(`${orgId}.${memberId}`).toString('base64url'))
  const given = Buffer.from(signature)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null
  return { orgId, memberId }
}

/** The member's link, or null if this install does not know its public address. */
export function unsubscribeUrl(memberId: string): string | null {
  const org = currentOrg()
  const base = org && publicAddress(org.slug)
  return base ? `${base}/public/unsubscribe/${unsubscribeToken(org.orgId, memberId)}` : null
}

/** For the administrator, when church-wide email goes out without a link. */
export function unsubscribeProblem(): string | null {
  const org = currentOrg()
  if (!org || publicAddress(org.slug)) return null
  return 'Messages go out with no unsubscribe link, because this server does not know the address people open it at. Whoever runs it can set CORS_ORIGIN to that address and restart.'
}
