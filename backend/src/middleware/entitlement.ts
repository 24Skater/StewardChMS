import { NextFunction, Request, Response } from 'express'
import { verifyToken } from '../lib/auth.js'
import { runInOrg } from '../lib/org-context.js'
import { refuse } from '../lib/refuse.js'
import { extractToken } from './auth.js'
import {
  billingUrl,
  INACTIVE_MESSAGE,
  orgAccess,
  READ_ONLY_MESSAGE,
} from '../lib/platform/entitlements.js'
import { findExemption } from '../lib/platform/write-policy.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Whether the caller holds a valid session for the church it is asking. */
async function isSignedIn(req: Request): Promise<boolean> {
  const token = extractToken(req)
  const session = token ? await verifyToken(token) : null
  return session !== null && session.orgId === req.org?.orgId
}

/**
 * Mounted right after `resolveOrg`. A church with no access gets 402; a
 * read-only church gets 402 for any unsafe method that `write-policy.ts` does
 * not exempt. The data layer is told too, as the backstop. Only signed-in
 * callers are told why: a church's billing is not the public's business.
 */
export async function requireEntitlement(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  // A self-hosted install before setup has no church to check.
  if (!req.org) {
    next()
    return
  }

  const access = await orgAccess(req.org.orgId)
  const exempt = findExemption(req.method, req.path)

  const inactive = access === 'inactive' && !exempt?.whenInactive
  const refused =
    inactive || (access === 'read_only' && !SAFE_METHODS.has(req.method) && !exempt)

  if (refused) {
    if (!(await isSignedIn(req))) {
      refuse(req, res, 402, { error: 'This is not available right now.', code: 'not_available' })
      return
    }
    refuse(req, res, 402, {
      error: inactive ? INACTIVE_MESSAGE : READ_ONLY_MESSAGE,
      code: inactive ? 'subscription_inactive' : 'subscription_read_only',
      billingUrl: billingUrl(),
    })
    return
  }

  runInOrg({ ...req.org, readOnly: access !== 'full' && !exempt?.recordsData }, next)
}
