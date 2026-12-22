/**
 * Who a request counts as, for the rate limiters. The setting is read when the
 * app is built, so each case builds its own.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

async function appWith(trustProxy: string) {
  vi.resetModules()
  vi.stubEnv('TRUST_PROXY', trustProxy)
  return (await import('./app.js')).default
}

type App = Awaited<ReturnType<typeof appWith>>

/** What is left of the general limit for whoever this request counted as. */
async function remaining(app: App, forwardedFor?: string) {
  const req = request(app).get('/api/health')
  if (forwardedFor) req.set('X-Forwarded-For', forwardedFor)
  return Number((await req).headers['ratelimit-remaining'])
}

const signIn = (app: App, forwardedFor: string) =>
  request(app).post('/api/auth/login').set('X-Forwarded-For', forwardedFor).send({})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('TRUST_PROXY', () => {
  it('gives two visitors behind one proxy separate limits', async () => {
    const app = await appWith('1')
    expect(await remaining(app, '203.0.113.1')).toBe(99)
    expect(await remaining(app, '203.0.113.2')).toBe(99)
    expect(await remaining(app, '203.0.113.1')).toBe(98)
  })

  it('does not let one visitor use up everybody else\'s sign-in attempts', async () => {
    const app = await appWith('1')
    for (let i = 0; i < 5; i++) expect((await signIn(app, '203.0.113.1')).status).toBe(400)
    expect((await signIn(app, '203.0.113.1')).status).toBe(429)
    expect((await signIn(app, '203.0.113.2')).status).toBe(400)
  })

  it('ignores entries the caller added in front of the proxy\'s own', async () => {
    const app = await appWith('1')
    expect(await remaining(app, '198.51.100.1, 203.0.113.1')).toBe(99)
    expect(await remaining(app, '198.51.100.2, 203.0.113.1')).toBe(98)
  })

  it('reads one address further back with 2', async () => {
    const app = await appWith('2')
    expect(await remaining(app, '203.0.113.1, 10.0.0.2')).toBe(99)
    expect(await remaining(app, '203.0.113.2, 10.0.0.2')).toBe(99)
    expect(await remaining(app, '198.51.100.9, 203.0.113.1, 10.0.0.2')).toBe(98)
  })

  it.each(['', '0'])('is off when "%s": a forged address changes nothing', async (value) => {
    // express-rate-limit says once that the header arrived and is not trusted.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = await appWith(value)
    expect(await remaining(app, '203.0.113.1')).toBe(99)
    expect(await remaining(app, '203.0.113.2')).toBe(98)
  })

  it.each(['true', 'false', '-1', '1.5', 'loopback', '10.0.0.1'])(
    'refuses to start on "%s"',
    async (value) => {
      await expect(appWith(value)).rejects.toThrow(/TRUST_PROXY must be a whole number/)
    }
  )

  // A published backend port lets a caller skip nginx and write the header.
  it.each(['docker-compose.yml', 'docker-compose.existing-db.yml'])(
    '%s trusts its one proxy and keeps the backend port on the host only',
    (file) => {
      const compose = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
      expect(compose).toContain('TRUST_PROXY: ${TRUST_PROXY:-1}')
      expect(compose).toContain('- "127.0.0.1:3001:3001"')
      expect(compose).not.toContain('- "3001:3001"')
    }
  )

  it('nginx adds the address it saw instead of passing on the caller\'s header', () => {
    const nginx = readFileSync(new URL('../../frontend/nginx.conf', import.meta.url), 'utf8')
    const values = [...nginx.matchAll(/X-Forwarded-For\s+(\S+);/g)].map((match) => match[1])
    expect(values.length).toBeGreaterThan(0)
    expect(new Set(values)).toEqual(new Set(['$proxy_add_x_forwarded_for']))
  })
})

// These break silently: nothing in the app fails when a header is missing.
describe('frontend/nginx.conf', () => {
  const read = (file: string) =>
    readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
  const nginx = read('frontend/nginx.conf')

  it('passes an outer proxy\'s scheme on only when it is exactly http or https', () => {
    expect(nginx).toMatch(
      /map \$http_x_forwarded_proto \$forwarded_proto \{\s+default \$scheme;\s+https https;\s+http http;\s+\}/
    )
    const values = [...nginx.matchAll(/X-Forwarded-Proto\s+(\S+);/g)].map((match) => match[1])
    expect(new Set(values)).toEqual(new Set(['$forwarded_proto']))
  })

  it.each([
    'X-Frame-Options',
    'Content-Security-Policy',
    'X-Content-Type-Options',
    'Referrer-Policy',
  ])('adds %s only where the backend did not send it', (header) => {
    const upstream = header.toLowerCase().replaceAll('-', '_')
    const [, variable] = nginx.match(new RegExp(`add_header ${header} (\\$\\w+) always;`)) ?? []
    expect(variable).toBeDefined()
    expect(nginx).toContain(`map $upstream_http_${upstream} ${variable} {`)
  })

  // One add_header inside a location drops every inherited one.
  it('sets headers for the whole server, never inside a location', () => {
    const uncommented = nginx.replace(/#.*/g, '')
    const locations = [...uncommented.matchAll(/location[^{]*\{[^}]*\}/g)].map((m) => m[0])
    expect(locations.length).toBeGreaterThan(0)
    expect(locations.filter((block) => block.includes('add_header'))).toEqual([])
  })

  it('redirects without naming a scheme', () => {
    expect(nginx).toContain('absolute_redirect off;')
  })

  // nginx listens on IPv4 only, and localhost can mean ::1.
  it.each(['frontend/Dockerfile', 'docker-compose.yml', 'docker-compose.existing-db.yml'])(
    '%s checks the frontend on 127.0.0.1',
    (file) => expect(read(file)).not.toMatch(/localhost:80\b/)
  )
})

describe('the Stripe webhook and the general limit', () => {
  const webhook = '/api/online-giving/webhook'

  async function busyApp() {
    const app = await appWith('')
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_giving')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_giving')
    for (let i = 0; i < 100; i++) await request(app).get('/api/health')
    return app
  }

  const post = (app: App, path: string, body = '{}') =>
    request(app).post(path).set('Content-Type', 'application/json').send(body)

  it('lets the webhook through, and nothing that only resembles it', async () => {
    const app = await busyApp()
    expect((await request(app).get('/api/health')).status).toBe(429)

    const delivered = await post(app, webhook)
    expect(delivered.body.error).toBe('Missing Stripe signature')
    expect((await post(app, `${webhook}?x=1`)).body.error).toBe('Missing Stripe signature')

    for (const path of [
      `${webhook}/`,
      `${webhook}/x`,
      '/api/online-giving/Webhook',
      '/API/online-giving/webhook',
      '/api/online-giving/%77ebhook',
      '/api/online-giving%2Fwebhook',
      '/api//online-giving/webhook',
    ]) {
      expect((await post(app, path)).status, path).toBe(429)
    }
    expect((await request(app).get(webhook)).status).toBe(429)
    expect((await request(app).put(webhook)).status).toBe(429)
  })

  it('still refuses a body over 1mb', async () => {
    const app = await busyApp()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await post(app, webhook, JSON.stringify({ padding: 'x'.repeat(1_100_000) }))
    expect(res.status).toBe(413)
  })
})
