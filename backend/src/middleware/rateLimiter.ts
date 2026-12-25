import crypto from 'node:crypto'
import rateLimit, { type AugmentedRequest, type Options } from 'express-rate-limit'
import { createAuditLog } from '../lib/audit.js'
import { appBaseUrl } from '../lib/platform-domain.js'
import { refuse } from '../lib/refuse.js'

/**
 * Rate limiter for authentication endpoints.
 * More restrictive to prevent brute-force attacks.
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 requests per window
  message: {
    error: 'Too many authentication attempts. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: false,
})

/**
 * Rate limiter for login specifically.
 * Even more restrictive.
 */
const signInLimiter = (options?: Partial<Options>) =>
  rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // 5 login attempts per window
    message: {
      error: 'Too many login attempts. Please try again in 15 minutes.',
    },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true, // Don't count successful logins
    ...options,
  })

export const loginRateLimiter = signInLimiter()
// A failed single sign-on is a redirect, which the status alone calls a success. Not counted:
// the provider being down (our fault) and an expired handshake (it guesses nothing).
const SSO_FAILURE = /\/login\?error=(?!sso_unavailable|sso_expired)/

// Its own counter: whoever is refused for passwords is told to use single sign-on.
export const ssoRateLimiter = signInLimiter({
  requestWasSuccessful: (_req, res) =>
    res.statusCode < 400 && !SSO_FAILURE.test(String(res.getHeader('location'))),
  handler: (req, res, _next, options) => {
    const page = `${appBaseUrl(req.org?.slug ?? '')}/login?error=sso_limited`
    refuse(req, res, options.statusCode, options.message, page)
  },
})

// When each locked key's window ends, so it is written to the audit log once.
const auditedLocks = new Map<string, number>()

/**
 * Failed sign-ins for one account, from all addresses together. Counted in
 * memory, per process: a restart clears it.
 */
export const accountLoginRateLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000, // 24 hours
  // One address can fail 480 times a day, so it cannot lock an account alone.
  // Two can, in about 12 hours.
  max: 500,
  // Exactly as sent, because that is how login looks the account up. Hashed so
  // a huge address cannot make a huge key.
  keyGenerator: (req) => crypto.createHash('sha256').update(req.body.email).digest('hex'),
  skip: (req) => typeof req.body?.email !== 'string',
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  message: {
    error:
      'Too many failed sign-ins for this email address. Try again later (it can take up to 24 hours), or use single sign-on if your church offers it. Resetting the password does not unlock it.',
  },
  handler: async (req, res, _next, options) => {
    const { key, resetTime } = (req as AugmentedRequest).rateLimit
    const windowEnd = resetTime?.getTime() ?? 0
    if (auditedLocks.get(key) !== windowEnd) {
      auditedLocks.set(key, windowEnd)
      await createAuditLog({
        action: 'LOGIN_FAILED',
        entityType: 'User',
        metadata: { email: req.body.email, reason: 'Too many failed sign-ins' },
      })
    }
    res.status(options.statusCode).json(options.message)
  },
  // Its headers would tell anyone how often others have failed on an address.
  standardHeaders: false,
  legacyHeaders: false,
})

/**
 * Rate limiter for general API endpoints.
 * More permissive for authenticated users.
 */
export const apiRateLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 100, // 100 requests per minute
  // Stripe delivers in bursts from its own addresses and the signature check
  // guards this route. An exact match: look-alike paths stay limited.
  skip: (req) =>
    req.method === 'POST' && req.originalUrl.split('?')[0] === '/api/online-giving/webhook',
  message: {
    error: 'Too many requests. Please slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
})

/**
 * The unsubscribe page. It is outside /api, and a mail provider posts one-click
 * requests for many people from few addresses. It may not repeat a refused one,
 * and the reader would think they were out, so the limit is generous.
 */
export const unsubscribeRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  message: 'Too many requests. Please wait a minute and try again.',
  standardHeaders: true,
  legacyHeaders: false,
})

/**
 * Rate limiter for bulk operations (imports, exports).
 */
export const bulkOperationRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // 10 bulk operations per hour
  message: {
    error: 'Too many bulk operations. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
})

/**
 * Rate limiter for password reset requests.
 */
export const passwordResetRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // 10 per hour: a church often shares one address
  message: {
    error: 'Too many password reset requests from this network. Please try again in an hour.',
  },
  standardHeaders: true,
  legacyHeaders: false,
})

