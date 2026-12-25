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
  calculatePKCECodeChallenge: async () => 'challenge',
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

const get = (path: string, host: string) => request(app).get(`/api/auth/sso/${path}`).set('Host', host)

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
})
