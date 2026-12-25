/**
 * The unsubscribe link: it names a church, a member and a hash of the address
 * the mail went to, signed, so later edits do not change what it means. It does not expire, because an old email must still be able to stop the
 * next one. Changing JWT_SECRET ends every link already sent.
 */
import crypto from 'node:crypto'
import { JWT_SECRET } from './auth.js'
import { addressHash } from './email-reach.js'
import { currentOrg } from './org-context.js'
import { isPrivateAddress, publicAddress } from './platform-domain.js'

// A key of its own, so that nothing signed for another purpose passes for a link.
const sign = (value: string): Buffer => {
  const key = crypto.createHmac('sha256', JWT_SECRET).update('stewardchms:bulk-unsubscribe:v1').digest()
  return crypto.createHmac('sha256', key).update(value).digest()
}

export function unsubscribeToken(orgId: string, memberId: string, addressHash: string): string {
  const named = `${orgId}.${memberId}.${addressHash}`
  return `${named}.${sign(named).toString('base64url')}`
}

export function readUnsubscribeToken(token: string): { orgId: string; memberId: string; addressHash: string } | null {
  const [orgId, memberId, addressHash, signature, extra] = token.split('.')
  if (!signature || extra !== undefined) return null
  const expected = Buffer.from(sign(`${orgId}.${memberId}.${addressHash}`).toString('base64url'))
  const given = Buffer.from(signature)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null
  return { orgId, memberId, addressHash }
}

/** The member's link, or null if this install does not know its public address. */
export function unsubscribeUrl(memberId: string, email: string): string | null {
  const org = currentOrg()
  const base = org && publicAddress(org.slug)
  return base ? `${base}/public/unsubscribe/${unsubscribeToken(org.orgId, memberId, addressHash(email))}` : null
}

/** What is wrong with the links for this address, or null. */
export function addressProblem(base: string | null): string | null {
  if (!base) {
    return 'Messages go out with no unsubscribe link, because this server does not know the address people open it at. Whoever runs it can set CORS_ORIGIN to that address and restart.'
  }
  if (!isPrivateAddress(base)) return null
  return `Unsubscribe links in messages start with ${base}, which works only on your own network. If people read email elsewhere, ask whoever runs the server to set CORS_ORIGIN to the public address.`
}

/** For the administrator. */
export function unsubscribeProblem(): string | null {
  const org = currentOrg()
  return org ? addressProblem(publicAddress(org.slug)) : null
}
