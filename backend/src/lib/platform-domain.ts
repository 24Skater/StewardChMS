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

/** Means only "this machine", so a link to it works for nobody else. */
const LOCAL_HOST = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$|\.localhost$/

/** Reachable from the church's own network at most: a bare or .local name, or a private address. */
const PRIVATE_HOST =
  /^[^.[]+$|\.local$|^localhost\.$|^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$|^\[(f[cd]|fe80)/

function linkableOrigin(entry: string): string | null {
  if (entry.includes('*')) return null
  try {
    const url = new URL(entry.trim())
    const web = url.protocol === 'http:' || url.protocol === 'https:'
    return web && !LOCAL_HOST.test(url.hostname) ? url.origin : null
  } catch {
    return null
  }
}

/**
 * The address people open the app at, for a link that must work from their own
 * device: the church's host on the platform, otherwise the first CORS_ORIGIN
 * that can be linked to. Null when there is none.
 */
export function publicAddress(slug: string): string | null {
  const own = tenantUrl(slug)
  if (own) return own
  const entries = (process.env.CORS_ORIGIN ?? '').split(',')
  return entries.map(linkableOrigin).find((origin) => origin !== null) ?? null
}

/** A link is still made for these: a church may run this for its own network. */
export const isPrivateAddress = (origin: string) => PRIVATE_HOST.test(new URL(origin).hostname)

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
