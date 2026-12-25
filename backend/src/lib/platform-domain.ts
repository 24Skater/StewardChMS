/**
 * Every hostname this app knows about, derived from one environment variable.
 *
 * The platform root domain is configuration and never a source constant. It has
 * changed once already, while the product was being named, and the only reason
 * that was a one-line change rather than a search-and-replace across five repos
 * is that nothing hardcodes it. `scripts/ci/check-platform-boundaries.sh` keeps
 * it that way.
 */

/** The label this application answers to under the tenant root. */
export const APP_LABEL = 'stewardchms'

/**
 * The platform root domain, or null when this is a self-hosted install.
 *
 * Null is not an error. A church running its own copy has one organization on
 * one hostname of its own choosing, and asking it to invent a platform domain
 * would be asking it to pretend to be the platform.
 */
export function rootDomain(): string | null {
  const value = process.env.PLATFORM_ROOT_DOMAIN?.trim()
  return value ? value : null
}

/**
 * The root domain with any port removed.
 *
 * A Host header carries the port the browser dialled; a hostname comparison
 * cannot. Local development is the only place the root domain is configured
 * with one — `localhost:3000` is what `.env.example` documents — so a root that
 * kept its port matched no host at all, and the platform could not be exercised
 * end to end on one machine. Production roots have no port and are unaffected.
 */
function rootHostname(): string | null {
  const root = rootDomain()
  return root ? root.split(':')[0].toLowerCase() : null
}

/** Where a given church's Congregation lives, e.g. `grace-stewardchms.app.example.org`. */
export function tenantHost(slug: string): string | null {
  const root = rootDomain()
  return root ? `${slug}-${APP_LABEL}.app.${root}` : null
}

/** The full https URL for a church's Congregation. */
export function tenantUrl(slug: string): string | null {
  const host = tenantHost(slug)
  return host ? `https://${host}` : null
}

/**
 * The address to put in an email for a church. Built from configuration and the
 * resolved organization only: a link taken from the request's Host header could
 * be pointed at someone else's server.
 */
export function appBaseUrl(slug: string): string {
  const own = tenantUrl(slug)
  if (own) return own
  return (process.env.CORS_ORIGIN || 'http://localhost').split(',')[0].trim().replace(/\/+$/, '')
}

/**
 * The address people open the app at, for a link that must work from their own
 * device: the church's host on the platform, otherwise the first CORS_ORIGIN.
 * Null when that is unset or only means "this machine".
 */
export function publicAddress(slug: string): string | null {
  const own = tenantUrl(slug)
  if (own) return own
  try {
    const url = new URL((process.env.CORS_ORIGIN ?? '').split(',')[0].trim())
    const local = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$|\.localhost$/.test(url.hostname)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !local ? url.origin : null
  } catch {
    return null
  }
}

/**
 * The organization slug in a Host header, or null.
 *
 * Ports are stripped, case is ignored, and anything that is not exactly
 * `{slug}-{APP_LABEL}.app.{root}` returns null — including a host for a
 * different Steward application, which must not resolve here.
 */
export function extractTenantSlug(host: string | undefined): string | null {
  const root = rootHostname()
  if (!host || !root) return null

  const hostname = host.split(':')[0].trim().toLowerCase()
  const suffix = `.app.${root}`
  if (!hostname.endsWith(suffix)) return null

  const label = hostname.slice(0, -suffix.length)
  const marker = `-${APP_LABEL}`
  if (!label.endsWith(marker)) return null

  const slug = label.slice(0, -marker.length)
  // A slug is what the console allows: lowercase letters, digits and hyphens,
  // not empty, and not leading or trailing a hyphen.
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) ? slug : null
}

/**
 * Whether an Origin may call this API.
 *
 * Self-hosted installs keep the single `CORS_ORIGIN` they always had. On the
 * platform, each church's browser origin is its own tenant host, so the set is
 * open-ended and has to be matched by shape rather than listed.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return false

  const configured = process.env.CORS_ORIGIN || 'http://localhost:5173'
  if (configured.split(',').some((entry) => entry.trim() === origin)) return true

  try {
    const url = new URL(origin)
    if (url.protocol !== 'https:') return false
    return extractTenantSlug(url.host) !== null
  } catch {
    return false
  }
}
