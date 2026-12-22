/**
 * The giving webhook. Every church in a deployment shares the Stripe keys, so
 * the church a payment belongs to comes from the signed metadata, never from
 * the hostname the event happened to arrive on.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import Stripe from 'stripe'
import app from '../app.js'
import prisma from '../lib/prisma.js'
import { signToken } from '../lib/auth.js'
import { runInOrg, withoutOrgScope } from '../lib/org-context.js'
import { clearOrgCache } from '../middleware/org.js'
import { TEST_ORG_ID } from '../testing/org.js'

const SECRET = 'whsec_giving'
const A = { orgId: '00000000-0000-0000-0000-0000000000f1', slug: 'give-a' }
const B = { orgId: '00000000-0000-0000-0000-0000000000f2', slug: 'give-b' }
const stripe = new Stripe('sk_test_giving')

let memberB = ''
let fundB = ''

function send(
  intent: Record<string, unknown>,
  { host, type = 'payment_intent.succeeded' }: { host?: string; type?: string } = {}
) {
  const payload = JSON.stringify({
    id: `evt_${intent.id}`,
    object: 'event',
    type,
    data: { object: { currency: 'usd', status: 'succeeded', amount: 500, ...intent } },
  })
  const req = request(app)
    .post('/api/online-giving/webhook')
    .set('Content-Type', 'application/json')
    .set(
      'Stripe-Signature',
      stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET })
    )
  return (host ? req.set('Host', `${host}-stewardchms.app.example.test`) : req).send(payload)
}

const donation = (orgId: string, id: string) =>
  runInOrg({ orgId, slug: '' }, async () =>
    prisma.donation.findUnique({ where: { stripePaymentIntentId: id } })
  )

async function cleanup() {
  await withoutOrgScope(async () => {
    await prisma.org.deleteMany({ where: { id: { in: [A.orgId, B.orgId] } } })
    await prisma.donation.deleteMany({
      where: { stripePaymentIntentId: { startsWith: 'pi_give_' } },
      _bypassOrgScope: true,
    } as never)
  })
}

beforeAll(async () => {
  await cleanup()
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_giving')
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  clearOrgCache()
  await cleanup()
})

describe('self-hosted', () => {
  it('records a payment with no church in its metadata', async () => {
    expect((await send({ id: 'pi_give_self', metadata: {} })).status).toBe(200)
    expect(await donation(TEST_ORG_ID, 'pi_give_self')).not.toBeNull()
  })

  it('takes a body larger than the default limit', async () => {
    const res = await send({ id: 'pi_give_big', metadata: {}, padding: 'x'.repeat(200_000) })
    expect(res.status).toBe(200)
  })

  it('answers 500 when recording fails, so Stripe retries', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await send({ id: 'pi_give_bad', amount: 'not-a-number', metadata: {} })
    expect(res.status).toBe(500)
  })

  it('does not let a late failure overwrite a success', async () => {
    await send({ id: 'pi_give_late', metadata: {} })
    const late = await send(
      { id: 'pi_give_late', status: 'requires_payment_method', metadata: {} },
      { type: 'payment_intent.payment_failed' }
    )
    expect(late.status).toBe(200)
    expect((await donation(TEST_ORG_ID, 'pi_give_late'))?.stripeStatus).toBe('succeeded')
  })
})

describe('on the platform', () => {
  beforeAll(async () => {
    vi.stubEnv('PLATFORM_ROOT_DOMAIN', 'example.test')
    clearOrgCache()
    await withoutOrgScope(async () => {
      for (const org of [A, B]) {
        await prisma.org.create({ data: { id: org.orgId, slug: org.slug, name: org.slug } })
      }
    })
    await runInOrg({ ...B, readOnly: false }, async () => {
      memberB = (
        await prisma.member.create({
          data: { orgId: B.orgId, firstName: 'Bea', lastName: 'Bishop' },
        })
      ).id
      fundB = (await prisma.fund.create({ data: { orgId: B.orgId, name: 'Roof' } })).id
    })
  })

  it('puts the church on the PaymentIntent it creates', async () => {
    const create = vi
      .spyOn(Object.getPrototypeOf(stripe.paymentIntents), 'create')
      .mockResolvedValue({ id: 'pi_x', client_secret: 's' } as never)
    const res = await request(app)
      .post('/api/online-giving/create-payment-intent')
      .set('Host', 'give-b-stewardchms.app.example.test')
      .send({ amountCents: 500 })
    expect(res.status).toBe(200)
    expect(create.mock.calls[0][0]).toMatchObject({ metadata: { orgId: B.orgId } })
    create.mockRestore()
  })

  it("stores B's payment under B when it arrives on A's host", async () => {
    const res = await send(
      { id: 'pi_give_b', metadata: { orgId: B.orgId, memberId: memberB, fundId: fundB } },
      { host: A.slug }
    )
    expect(res.status).toBe(200)
    expect(await donation(B.orgId, 'pi_give_b')).toMatchObject({
      memberId: memberB,
      fundId: fundB,
    })
    expect(await donation(A.orgId, 'pi_give_b')).toBeNull()

    const token = signToken({
      userId: 'u',
      email: 'a@example.org',
      orgId: A.orgId,
      roles: [],
      permissions: ['giving.view'],
    }).accessToken
    const stats = await request(app)
      .get('/api/online-giving/stats')
      .set('Host', 'give-a-stewardchms.app.example.test')
      .set('Authorization', `Bearer ${token}`)
    expect(stats.status).toBe(200)
    expect(JSON.stringify(stats.body)).not.toContain('Bishop')
    expect(stats.body.yearlyCount).toBe(0)
  })

  it("records a gift naming another church's member and fund without them", async () => {
    const res = await send(
      {
        id: 'pi_give_foreign',
        metadata: { orgId: A.orgId, memberId: memberB, fundId: 'gone', note: 'hi' },
      },
      { host: A.slug }
    )
    expect(res.status).toBe(200)
    const row = await donation(A.orgId, 'pi_give_foreign')
    expect(row).toMatchObject({ memberId: null, fundId: null })
    expect(row?.note).toContain('hi')
    expect(row?.note).toContain(memberB)
    expect(row?.note).toContain('gone')
  })

  it.each([
    ['no church', { donorEmail: 'donor@example.org' }],
    ['an unknown church', { orgId: 'nobody', donorEmail: 'donor@example.org' }],
  ])('records nothing for %s, without logging the donor', async (_name, metadata) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await send({ id: 'pi_give_none', metadata }, { host: A.slug })
    expect(res.status).toBe(200)
    expect(await donation(A.orgId, 'pi_give_none')).toBeNull()
    expect(error).toHaveBeenCalled()
    expect(JSON.stringify(error.mock.calls)).not.toContain('donor@example.org')
    error.mockRestore()
  })

  it("marks B's failed payment under B from A's host", async () => {
    await send(
      { id: 'pi_give_fail', status: 'processing', metadata: { orgId: B.orgId } },
      { host: A.slug }
    )
    await send(
      { id: 'pi_give_fail', metadata: { orgId: B.orgId } },
      { host: A.slug, type: 'payment_intent.payment_failed' }
    )
    expect((await donation(B.orgId, 'pi_give_fail'))?.stripeStatus).toBe('failed')
  })
})
