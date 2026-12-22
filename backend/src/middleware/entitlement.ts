import { NextFunction, Request, Response } from 'express'
import { runInOrg } from '../lib/org-context.js'
import {
  billingUrl,
  INACTIVE_MESSAGE,
  orgAccess,
  READ_ONLY_MESSAGE,
} from '../lib/platform/entitlements.js'
import { findExemption, normalizePath, PUBLIC_REFUSALS } from '../lib/platform/write-policy.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Mounted right after `resolveOrg`. A church with no access gets 402; a
 * read-only church gets 402 for any unsafe method that `write-policy.ts` does
 * not exempt. The data layer is told too, as the backstop.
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
    const publicMessage = PUBLIC_REFUSALS[normalizePath(req.path)]
    res.status(402).json({
      error: publicMessage ?? (inactive ? INACTIVE_MESSAGE : READ_ONLY_MESSAGE),
      code: inactive ? 'subscription_inactive' : 'subscription_read_only',
      billingUrl: publicMessage ? undefined : billingUrl(),
    })
    return
  }

  runInOrg({ ...req.org, readOnly: access !== 'full' && !exempt?.recordsData }, next)
}
