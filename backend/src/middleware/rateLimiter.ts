import crypto from 'node:crypto'
import rateLimit from 'express-rate-limit'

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
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 login attempts per window
  message: {
    error: 'Too many login attempts. Please try again in 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // Don't count successful logins
})

/**
 * Failed sign-ins for one account, from all addresses together. Mount it after
 * loginRateLimiter, so what that refuses is not counted against the account.
 * Counted in memory, per process: a restart clears it.
 */
export const accountLoginRateLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000, // 24 hours
  // One address can fail about 480 times a day, so it cannot lock an account alone.
  max: 500,
  // Exactly as sent, because that is how login looks the account up. Hashed so
  // a huge address cannot make a huge key.
  keyGenerator: (req) => crypto.createHash('sha256').update(req.body.email).digest('hex'),
  skip: (req) => typeof req.body?.email !== 'string',
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  message: {
    error:
      'Too many failed sign-ins for this email address. Try again in 24 hours, or use single sign-on if your church offers it.',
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
  max: 3, // 3 reset requests per hour
  message: {
    error: 'Too many password reset requests. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
})

