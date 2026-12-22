import { generateKeyPairSync, createPublicKey } from 'node:crypto'
import { SignJWT, exportJWK, importPKCS8 } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformClient } from './client.js'
import { billingUrl, orgAccess, platformClient, resetPlatformClient } from './entitlements.js'
import type { EntitlementState } from './entitlement-state.js'

const ENV = {
  PLATFORM_CONSOLE_URL: 'https://console.example.org/',
  PLATFORM_SERVICE_TOKEN: 'stw_svc_chms_test',
}

const returning = (state: EntitlementState | undefined) =>
  ({ getState: vi.fn().mockResolvedValue(state) }) as unknown as PlatformClient

afterEach(() => {
  resetPlatformClient(undefined)
  vi.unstubAllGlobals()
})

describe('self-hosted', () => {
  it.each([
    ['neither set', {}],
    ['no token', { PLATFORM_CONSOLE_URL: ENV.PLATFORM_CONSOLE_URL }],
    ['no console', { PLATFORM_SERVICE_TOKEN: ENV.PLATFORM_SERVICE_TOKEN }],
  ])('%s: full access and no network call', async (_name, env) => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    expect(platformClient(env)).toBeNull()
    expect(await orgAccess('org-a', env)).toBe('full')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('has no billing link', () => {
    expect(billingUrl({})).toBeNull()
    expect(billingUrl(ENV)).toBe('https://console.example.org/dashboard')
  })
})

describe('states', () => {
  it.each([
    ['ACTIVE', 'full'],
    ['GRACE', 'full'],
    ['READ_ONLY', 'read_only'],
    ['REVOKED', 'inactive'],
    [undefined, 'inactive'],
  ] as const)('%s is %s', async (state, access) => {
    resetPlatformClient(returning(state))
    expect(await orgAccess('org-a', ENV)).toBe(access)
  })

  it('asks about chms, for the org it was given', async () => {
    const client = returning('ACTIVE')
    resetPlatformClient(client)
    await orgAccess('org-b', ENV)
    expect(client.getState).toHaveBeenCalledWith('org-b', 'chms')
  })
})

describe('console down', () => {
  async function consoleStub(state: EntitlementState) {
    const { privateKey } = generateKeyPairSync('ed25519')
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const jwk = { ...(await exportJWK(createPublicKey(pem))), kid: 'k', alg: 'EdDSA' }
    const control = { online: true, now: Date.now() }
    const fetchImpl = (async (url: string) => {
      if (!control.online) throw new Error('ECONNREFUSED')
      if (url.endsWith('jwks.json')) return new Response(JSON.stringify({ keys: [jwk] }))
      const token = await new SignJWT({
        org: { id: 'org-a', slug: 'a', status: 'ACTIVE' },
        entitlements: { chms: { state, limits: {}, expiresAt: null } },
      })
        .setProtectedHeader({ alg: 'EdDSA', kid: 'k' })
        .setIssuer('https://console.example.org')
        .setAudience('steward-apps')
        .setExpirationTime(Math.floor(control.now / 1000) + 300)
        .sign(await importPKCS8(pem, 'EdDSA'))
      return new Response(JSON.stringify({ token, issuer: 'https://console.example.org' }))
    }) as unknown as typeof fetch
    resetPlatformClient(
      new PlatformClient({
        consoleUrl: 'https://console.example.org',
        serviceToken: 'x',
        fetch: fetchImpl,
        now: () => control.now,
      })
    )
    return control
  }

  it('allows an org it has never seen', async () => {
    const control = await consoleStub('READ_ONLY')
    control.online = false
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await orgAccess('org-a', ENV)).toBe('full')
  })

  it.each([
    ['ACTIVE', 'full'],
    ['READ_ONLY', 'read_only'],
    ['REVOKED', 'inactive'],
  ] as const)('keeps a cached %s', async (state, access) => {
    const control = await consoleStub(state)
    expect(await orgAccess('org-a', ENV)).toBe(access)
    control.online = false
    control.now += 2 * 60 * 60 * 1000
    expect(await orgAccess('org-a', ENV)).toBe(access)
  })

  it('never restores REVOKED, even past the fail-open window', async () => {
    const control = await consoleStub('REVOKED')
    await orgAccess('org-a', ENV)
    control.online = false
    control.now += 48 * 60 * 60 * 1000
    expect(await orgAccess('org-a', ENV)).toBe('inactive')
  })
})
