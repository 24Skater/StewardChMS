/**
 * Where single sign-on leaves the browser. The session cookie belongs to the
 * host the callback arrived on, so on the platform that must be where the
 * person ends up too. The identity provider is a stub.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import request from 'supertest'
import * as client from 'openid-client'
import app from '../app.js'
import { resetPlatformClient } from '../lib/platform/entitlements.js'
import type { PlatformClient } from '../lib/platform/client.js'
import { TEST_ORG_ID } from '../testing/org.js'

vi.mock('openid-client', () => ({
  discovery: vi.fn(async () => ({})),
  randomPKCECodeVerifier: () => 'verifier',
  calculatePKCECodeChallenge: vi.fn(async () => 'challenge'),
  randomState: () => 'state',
  randomNonce: () => 'nonce',
  buildAuthorizationUrl: () => new URL('https://id.example.test/authorize'),
  authorizationCodeGrant: vi.fn(),
}))

const prisma = new PrismaClient()
const email = `sso-return-${Date.now()}@example.org`
const CHURCH = 'test-stewardchms.app.example.test'
const HOSTED = { PLATFORM_ROOT_DOMAIN: 'example.test', CORS_ORIGIN: 'https://main.example.test' }
const cookies = ['steward_sso_verifier=v', 'steward_sso_state=state', 'steward_sso_nonce=nonce']

function set(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
}

// Each request is another visitor unless it says otherwise, so the limit stays out of the way.
app.set('trust proxy', 1)
let visitors = 0
const newAddress = () => `198.18.1.${++visitors}`

const get = (path: string, host: string, from = newAddress()) =>
  request(app).get(`/api/auth/sso/${path}`).set('Host', host).set('X-Forwarded-For', from)

/** As a browser asks when a person opens the address. */
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

const comesBackAs = (claims: object) =>
  vi.mocked(client.authorizationCodeGrant).mockResolvedValueOnce({ claims: () => claims } as never)

describe.skipIf(!process.env.DATABASE_URL)('where single sign-on leaves the browser', () => {
  beforeAll(async () => {
    set({ AUTH0_ISSUER: 'https://id.example.test', AUTH0_CLIENT_ID: 'c', AUTH0_CLIENT_SECRET: 's' })
    await prisma.user.create({
      data: { email, passwordHash: 'x', memberships: { create: { orgId: TEST_ORG_ID } } },
    })
  })
  afterEach(() => resetPlatformClient())
  afterAll(async () => {
    await prisma.auditLog.deleteMany({ where: { actorUser: { email } } })
    await prisma.user.deleteMany({ where: { email } })
    await prisma.$disconnect()
    vi.unstubAllEnvs()
  })

  // First, both: the provider's details are kept once they have been fetched.
  it('does not ask the provider for a callback it refuses, since nobody would catch the failure', async () => {
    set(HOSTED)
    await get('callback', CHURCH)
    expect(client.discovery).not.toHaveBeenCalled()
  })

  it('returns to the church when the provider cannot be reached', async () => {
    set(HOSTED)
    vi.mocked(client.discovery).mockRejectedValueOnce(new Error('down'))
    const res = await get('start', CHURCH)
    expect(res.headers.location).toBe(`https://${CHURCH}/login?error=sso_unavailable`)
  })

  const paths: Array<[string, () => unknown, string[], string]> = [
    ['success', () => comesBackAs({ email, email_verified: true }), cookies, '/'],
    ['an expired handshake', () => undefined, [], '/login?error=sso_expired'],
    ['an unverified address', () => comesBackAs({ email }), cookies, '/login?error=sso_unverified'],
    [
      'no account here',
      () => comesBackAs({ email: 'nobody@example.org', email_verified: true }),
      cookies,
      '/login?error=sso_no_account',
    ],
    [
      'a failed check',
      () => vi.mocked(client.authorizationCodeGrant).mockRejectedValueOnce(new Error('state')),
      cookies,
      '/login?error=sso_failed',
    ],
  ]

  it.each(paths)('returns to the church after %s', async (_name, arrange, sent, path) => {
    set(HOSTED)
    arrange()
    const res = await get('callback?code=c&state=state', CHURCH).set('Cookie', sent)
    expect(res.headers.location).toBe(`https://${CHURCH}${path}`)
  })

  const subscription = (state: string) =>
    resetPlatformClient({ getState: async () => state } as unknown as PlatformClient)

  it('signs a person in to a read-only church, on its own host', async () => {
    set(HOSTED)
    subscription('READ_ONLY')
    comesBackAs({ email, email_verified: true })
    const res = await get('callback?code=c&state=state', CHURCH).set('Cookie', cookies)
    expect(res.headers.location).toBe(`https://${CHURCH}/`)
  })

  it.each(['start', 'callback?code=c&state=state'])(
    'sends nobody anywhere from %s when the church has no access or does not exist',
    async (path) => {
      set(HOSTED)
      subscription('REVOKED')
      const revoked = await get(path, CHURCH).set('Cookie', cookies)
      const unknown = await get(path, 'nobody-stewardchms.app.example.test').set('Cookie', cookies)
      expect([revoked.status, unknown.status]).toEqual([402, 404])
      expect(revoked.headers.location ?? unknown.headers.location).toBeUndefined()
      expect(revoked.headers['set-cookie']).toBeUndefined()
    }
  )

  it.each([
    ['http://localhost:5173', 'http://localhost:5173'],
    ['https://church.example.org/', 'https://church.example.org'],
    ['https://church.example.org, http://192.168.1.5', 'https://church.example.org'],
    ['', 'http://localhost'],
  ])('self-hosted with CORS_ORIGIN %j returns to %s, whatever the Host says', async (origins, to) => {
    set({ PLATFORM_ROOT_DOMAIN: '', CORS_ORIGIN: origins })
    // Self-hosted resolves the sole church, and other suites may have left more.
    const res = await get('callback', 'evil.example').set('Cookie', [])
    expect(res.headers.location).toBe(`${to}/login?error=sso_expired`)
  })

  const callback = (from: string) =>
    get('callback?code=c&state=state', CHURCH, from).set('Accept', BROWSER).set('Cookie', cookies)

  /** A callback the provider's answer fails: a wrong state, a used code. */
  const failed = (from: string) => {
    vi.mocked(client.authorizationCodeGrant).mockRejectedValueOnce(new Error('state'))
    return callback(from)
  }

  it('stops an address after five failed callbacks, and says so on the sign-in page', async () => {
    set(HOSTED)
    const from = newAddress()
    for (let i = 0; i < 5; i++) {
      expect((await failed(from)).headers.location).toBe(`https://${CHURCH}/login?error=sso_failed`)
    }

    for (let i = 0; i < 2; i++) {
      const refused = await callback(from)
      expect(refused.status).toBe(302)
      expect(refused.headers.location).toBe(`https://${CHURCH}/login?error=sso_limited`)
    }
    const api = await get('start', CHURCH, from).set('Accept', 'application/json')
    expect(api.status).toBe(429)
    expect(api.body.error).toMatch(/too many/i)
  })

  it('does not count what is not the visitor failing to prove who they are', async () => {
    set(HOSTED)
    const office = newAddress()
    for (let i = 0; i < 8; i++) {
      vi.mocked(client.calculatePKCECodeChallenge).mockRejectedValueOnce(new Error('down'))
      const down = await get('start', CHURCH, office)
      expect(down.headers.location).toBe(`https://${CHURCH}/login?error=sso_unavailable`)
      const late = await get('callback', CHURCH, office)
      expect(late.headers.location).toBe(`https://${CHURCH}/login?error=sso_expired`)
    }
    // Untouched: this failure is the first one counted.
    expect((await failed(office)).headers['ratelimit-remaining']).toBe('4')
  })

  it.each<[string, () => Promise<Response>]>([
    ['cannot be reached', () => fetch('https://127.0.0.1:1')],
    ['answers with an error page', async () => new Response('down', { status: 503 })],
    ['answers with an error in JSON', async () => Response.json({ error: 'server_error' }, { status: 500 })],
    ['takes too long', () => Promise.reject(new DOMException('slow', 'TimeoutError'))],
  ])('does not count a provider that %s once the visitor is back', async (_name, answer) => {
    set(HOSTED)
    // The library itself, so that these are the errors it really gives.
    const real = await vi.importActual<typeof client>('openid-client')
    const provider = new real.Configuration(
      { issuer: 'https://id.example.test', token_endpoint: 'https://id.example.test/token' },
      'c',
      's'
    )
    provider[real.customFetch] = answer
    const office = newAddress()
    for (let i = 0; i < 6; i++) {
      vi.mocked(client.authorizationCodeGrant).mockImplementationOnce((_config, url, checks) =>
        real.authorizationCodeGrant(provider, url, { ...checks, expectedNonce: 'nonce' })
      )
      const back = await callback(office)
      expect(back.headers.location).toBe(`https://${CHURCH}/login?error=sso_unavailable`)
    }
    // Untouched: this failure is the first one counted.
    expect((await failed(office)).headers['ratelimit-remaining']).toBe('4')
  })

  it('does not count sign-ins that succeed, however many share an address', async () => {
    set(HOSTED)
    const office = newAddress()
    for (let i = 0; i < 8; i++) {
      expect((await get('start', CHURCH, office)).headers.location).toContain('id.example.test')
      comesBackAs({ email, email_verified: true })
      const back = await get('callback?code=c&state=state', CHURCH, office).set('Cookie', cookies)
      expect(back.headers.location).toBe(`https://${CHURCH}/`)
    }
    // Untouched: this failure is the first one counted.
    expect((await failed(office)).headers['ratelimit-remaining']).toBe('4')
  })

  describe('a person who opens the sign-in address of a church that is closed to them', () => {
    const closed: Array<[string, string, string]> = [
      ['does not exist', 'nobody-stewardchms.app.example.test', 'ACTIVE'],
      ['has no subscription', CHURCH, 'REVOKED'],
    ]

    it.each(closed)('gets the sign-in page when it %s', async (_why, host, state) => {
      set(HOSTED)
      subscription(state)
      for (const path of ['start', 'callback?code=c&state=state']) {
        const res = await get(path, host).set('Accept', BROWSER)
        expect(res.status).toBe(302)
        // Relative: only this host, whatever it is.
        expect(res.headers.location).toBe('/login?error=sso_closed')
        expect(res.headers['set-cookie']).toBeUndefined()
      }
    })

    it.each(closed)('is answered as before elsewhere when it %s', async (_why, host, state) => {
      set(HOSTED)
      subscription(state)
      const res = await request(app).get('/api/members').set('Host', host).set('Accept', BROWSER)
      expect(res.status).toBe(state === 'REVOKED' ? 402 : 404)
      expect(res.body.error).toBeTruthy()
    })
  })
})
