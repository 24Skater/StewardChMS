/**
 * The entitlement gate through the whole stack: two churches on the platform,
 * each on its own hostname, in different states in one process.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import Stripe from 'stripe'
import app from '../app.js'
import prisma from '../lib/prisma.js'
import { hashPassword, signToken } from '../lib/auth.js'
import { runInOrg, withoutOrgScope } from '../lib/org-context.js'
import { clearOrgCache } from './org.js'
import { TEST_ORG_ID } from '../testing/org.js'
import { EntitlementError, resetPlatformClient } from '../lib/platform/entitlements.js'
import type { PlatformClient } from '../lib/platform/client.js'
import type { EntitlementState } from '../lib/platform/entitlement-state.js'

// A mail server that accepts everything.
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: async () => ({}), close: () => {} }) },
}))

// Reset links need a mail account; nothing leaves this process.
process.env.EMAIL_SERVER_HOST = 'mail.example.net'
process.env.EMAIL_FROM = 'no-reply@example.net'

const A = { orgId: '00000000-0000-0000-0000-0000000000e1', slug: 'ent-a' }
const B = { orgId: '00000000-0000-0000-0000-0000000000e2', slug: 'ent-b' }
const NEW_ORG = '00000000-0000-0000-0000-0000000000e3'
const EMAIL = 'entitlement-gate@example.org'
const PASSWORD = 'Correct-Horse-9-Battery'
const HOST = (slug: string) => `${slug}-stewardchms.app.example.test`
const PERMISSIONS = [
  'members.read',
  'members.write',
  'accounting.view',
  'accounting.edit',
  'checkin.operate',
  'schedules.view',
]

const states = new Map<string, EntitlementState | undefined>()
const setState = (org: typeof A, state: EntitlementState | undefined) =>
  states.set(org.orgId, state)

let userId = ''
let roleId = ''
let passwordHash = ''

const tokenFor = (org: typeof A) =>
  signToken({
    userId,
    email: EMAIL,
    orgId: org.orgId,
    roles: ['admin'],
    permissions: PERMISSIONS,
  }).accessToken

type Method = 'get' | 'post' | 'put' | 'delete'
const call = (org: typeof A, method: Method, path: string, token?: string) => {
  const req = request(app)[method](path).set('Host', HOST(org.slug))
  return token ? req.set('Authorization', `Bearer ${token}`) : req
}

async function cleanup() {
  await withoutOrgScope(async () => {
    await prisma.org.deleteMany({ where: { id: { in: [A.orgId, B.orgId, NEW_ORG] } } })
    await prisma.user.deleteMany({
      where: { email: { in: [EMAIL, 'ent-owner@example.org'] } },
    })
  })
}

beforeAll(async () => {
  await cleanup()
  vi.stubEnv('PLATFORM_ROOT_DOMAIN', 'example.test')
  vi.stubEnv('PLATFORM_CONSOLE_URL', 'https://console.example.org')
  vi.stubEnv('PLATFORM_SERVICE_TOKEN', 'stw_svc_chms_test')
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_entitlement')
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_entitlement')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  clearOrgCache()

  // Nothing to refuse while the fixtures are planted.
  resetPlatformClient({ getState: async () => 'ACTIVE' } as unknown as PlatformClient)
  passwordHash = await hashPassword(PASSWORD)
  await withoutOrgScope(async () => {
    for (const org of [A, B]) {
      await prisma.org.create({ data: { id: org.orgId, slug: org.slug, name: org.slug } })
    }
    userId = (await prisma.user.create({ data: { email: EMAIL, passwordHash } })).id
    roleId = (
      await prisma.role.upsert({ where: { name: 'admin' }, update: {}, create: { name: 'admin' } })
    ).id
  })
  await runInOrg({ ...A, readOnly: false }, async () => {
    await prisma.membership.create({ data: { orgId: A.orgId, userId } })
    await prisma.userRole.create({ data: { orgId: A.orgId, userId, roleId } })
  })
})

beforeEach(() => {
  states.clear()
  setState(A, 'READ_ONLY')
  setState(B, 'ACTIVE')
  resetPlatformClient({
    getState: async (orgId: string) => states.get(orgId),
  } as unknown as PlatformClient)
})

afterAll(async () => {
  resetPlatformClient(undefined)
  vi.unstubAllEnvs()
  clearOrgCache()
  await cleanup()
})

const addFund = (org: typeof A) =>
  call(org, 'post', '/api/funds', tokenFor(org)).send({ name: `Fund ${Math.random()}` })

describe('reads and writes by state', () => {
  it.each(['ACTIVE', 'GRACE'] as const)('%s reads and writes', async (state) => {
    setState(A, state)
    expect((await call(A, 'get', '/api/funds', tokenFor(A))).status).toBe(200)
    expect((await addFund(A)).status).toBe(201)
  })

  it('READ_ONLY reads and exports', async () => {
    expect((await call(A, 'get', '/api/funds', tokenFor(A))).status).toBe(200)
    expect((await call(A, 'get', '/api/members', tokenFor(A))).status).toBe(200)
  })

  it.each([
    ['post', '/api/funds'],
    ['put', '/api/funds/x'],
    ['delete', '/api/funds/x'],
    ['post', '/API/Funds/'],
    ['post', '/api/members/import'],
    ['post', '/api/kids-checkin/checkin'],
  ] as const)('READ_ONLY refuses %s %s with 402', async (method, path) => {
    const res = await call(A, method, path, tokenFor(A)).send({ name: 'x' })
    expect(res.status).toBe(402)
    expect(res.body.code).toBe('subscription_read_only')
    expect(res.body.error).toMatch(/read-only/i)
    expect(res.body.billingUrl).toBe('https://console.example.org/dashboard')
  })

  const NEUTRAL = { error: 'This is not available right now.', code: 'not_available' }

  it.each([
    ['nobody', () => undefined],
    ['a bad token', () => 'not-a-token'],
    ["another church's session", () => tokenFor(B)],
  ])('tells %s nothing about billing', async (_who, token) => {
    for (const state of ['READ_ONLY', 'REVOKED'] as const) {
      setState(A, state)
      const res = await call(A, 'post', '/api/funds', token()).send({ name: 'x' })
      expect(res.status).toBe(402)
      expect(res.body).toEqual(NEUTRAL)
    }
  })

  it.each(['REVOKED', undefined] as const)('%s reads nothing and writes nothing', async (state) => {
    setState(A, state)
    for (const res of [await call(A, 'get', '/api/funds', tokenFor(A)), await addFund(A)]) {
      expect(res.status).toBe(402)
      expect(res.body.code).toBe('subscription_inactive')
    }
  })

  it('health still answers when REVOKED', async () => {
    setState(A, 'REVOKED')
    expect((await call(A, 'get', '/api/health')).status).toBe(200)
  })

  it('one church lapsing does not touch another in the same process', async () => {
    expect((await addFund(A)).status).toBe(402)
    await runInOrg({ ...B, readOnly: false }, async () => {
      await prisma.membership.upsert({
        where: { orgId_userId: { orgId: B.orgId, userId } },
        update: {},
        create: { orgId: B.orgId, userId },
      })
    })
    const [a, b] = await Promise.all([addFund(A), addFund(B)])
    expect(a.status).toBe(402)
    expect(b.status).toBe(201)
  })

  it('says whether the church is read-only on the current user', async () => {
    const lapsed = await call(A, 'get', '/api/auth/me', tokenFor(A))
    expect(lapsed.body.readOnly).toEqual({ billingUrl: 'https://console.example.org/dashboard' })
    setState(A, 'ACTIVE')
    const paid = await call(A, 'get', '/api/auth/me', tokenFor(A))
    expect(paid.body.readOnly).toBeUndefined()
  })
})

describe('the data layer backstop', () => {
  const inA = <T>(fn: () => Promise<T>) => runInOrg(A, async () => await fn())
  const fund = () => ({ orgId: A.orgId, name: `Direct ${Math.random()}` })

  it.each([
    ['create', () => prisma.fund.create({ data: fund() })],
    ['createMany', () => prisma.fund.createMany({ data: [fund()] })],
    ['createManyAndReturn', () => prisma.fund.createManyAndReturn({ data: [fund()] })],
    ['update', () => prisma.fund.update({ where: { id: 'x' }, data: { name: 'y' } })],
    ['updateMany', () => prisma.fund.updateMany({ data: { name: 'y' } })],
    ['upsert', () => prisma.fund.upsert({ where: { id: 'x' }, update: {}, create: fund() })],
    ['delete', () => prisma.fund.delete({ where: { id: 'x' } })],
    ['deleteMany', () => prisma.fund.deleteMany({})],
    ['$executeRaw', () => prisma.$executeRaw`SELECT 1`],
    ['$executeRawUnsafe', () => prisma.$executeRawUnsafe('SELECT 1')],
    ['$transaction', () => prisma.$transaction([prisma.fund.create({ data: fund() })])],
    ['interactive tx', () => prisma.$transaction((tx) => tx.fund.create({ data: fund() }))],
  ])('refuses %s in a READ_ONLY church', async (_name, write) => {
    const error = await inA<unknown>(write).then(
      () => null,
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(EntitlementError)
    expect(error).toMatchObject({ status: 402, code: 'subscription_read_only' })
  })

  it('still reads', async () => {
    await expect(inA(() => prisma.fund.findMany())).resolves.toBeDefined()
  })

  it.each([
    [
      'audit rows',
      () => prisma.auditLog.create({ data: { orgId: A.orgId, action: 'T', entityType: 'T' } }),
    ],
    [
      'token revocations',
      () => prisma.revokedToken.create({ data: { jti: `j${Math.random()}`, expiresAt: new Date() } }),
    ],
    [
      'password reset tokens',
      () => prisma.passwordResetToken.deleteMany({ where: { userId: 'nobody' } }),
    ],
    [
      'a new password',
      () => prisma.user.updateMany({ where: { id: 'no' }, data: { passwordHash: 'h' } }),
    ],
  ])('allows %s', async (_name, write) => {
    await expect(inA<unknown>(write)).resolves.toBeDefined()
  })

  const person = () => ({ email: `p${Math.random()}@example.org`, passwordHash: 'h' })
  const me = () => ({ id: userId })

  it.each([
    ['create', () => prisma.user.create({ data: person() })],
    ['createMany', () => prisma.user.createMany({ data: [person()] })],
    ['delete', () => prisma.user.delete({ where: { id: 'no' } })],
    ['deleteMany', () => prisma.user.deleteMany({ where: { id: 'no' } })],
    ['upsert', () => prisma.user.upsert({ where: me(), update: {}, create: person() })],
    ['a rename', () => prisma.user.update({ where: me(), data: { name: 'x' } })],
    [
      'deactivation beside a password',
      () => prisma.user.update({ where: me(), data: { passwordHash, isActive: false } }),
    ],
    [
      'a nested write',
      () =>
        prisma.user.update({
          where: me(),
          data: { passwordHash, userRoles: { deleteMany: {} } },
        }),
    ],
    ['an empty update', () => prisma.user.update({ where: me(), data: {} })],
  ])('refuses user %s', async (_name, write) => {
    await expect(inA<unknown>(write)).rejects.toBeInstanceOf(EntitlementError)
  })
})

describe('what a READ_ONLY church can still do', () => {
  it('signs in, then out, and the token is revoked', async () => {
    const login = await call(A, 'post', '/api/auth/login').send({
      email: EMAIL,
      password: PASSWORD,
    })
    expect(login.status).toBe(200)
    expect((await call(A, 'post', '/api/auth/logout', login.body.token)).status).toBe(200)
    expect((await call(A, 'get', '/api/auth/me', login.body.token)).status).toBe(401)
    const audit = await runInOrg(A, async () =>
      prisma.auditLog.findMany({ where: { action: { in: ['LOGIN_SUCCESS', 'LOGOUT'] } } })
    )
    expect(audit.length).toBeGreaterThanOrEqual(2)
  })

  it('signs out even when REVOKED', async () => {
    setState(A, 'REVOKED')
    expect((await call(A, 'post', '/api/auth/logout', tokenFor(A))).status).toBe(200)
  })

  it('changes a password', async () => {
    const res = await call(A, 'post', '/api/auth/change-password', tokenFor(A)).send({
      currentPassword: PASSWORD,
      newPassword: 'Another-Horse-7-Staple',
    })
    expect(res.status).toBe(200)
    await withoutOrgScope(async () => {
      await prisma.user.update({ where: { id: userId }, data: { passwordHash } })
    })
  })

  it('asks for a reset link and checks a password', async () => {
    const forgot = await call(A, 'post', '/api/auth/forgot-password').send({ email: EMAIL })
    expect(forgot.status).toBe(200)
    const check = await call(A, 'post', '/api/auth/validate-password').send({ password: PASSWORD })
    expect(check.status).toBe(200)
  })

  it('resets a password', async () => {
    const { createHash } = await import('node:crypto')
    await withoutOrgScope(async () => {
      await prisma.passwordResetToken.create({
        data: {
          userId,
          tokenHash: createHash('sha256').update('ent-reset').digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
        },
      })
    })
    const res = await call(A, 'post', '/api/auth/reset-password').send({
      token: 'ent-reset',
      newPassword: PASSWORD,
    })
    expect(res.status).toBe(200)
  })

  it('activates a kiosk', async () => {
    expect((await call(A, 'post', '/api/kiosk/activate', tokenFor(A))).status).toBe(200)
  })

  it('refuses a new online donation before any charge', async () => {
    const res = await call(A, 'post', '/api/online-giving/create-payment-intent').send({
      amountCents: 500,
    })
    expect(res.status).toBe(402)
    expect(res.body).toEqual({
      error: 'This is not available right now.',
      code: 'not_available',
    })
  })

  it('tells donors that giving is off, before they fill in the form', async () => {
    const enabled = { orgId: A.orgId, category: 'giving', key: 'online_enabled' }
    await runInOrg({ ...A, readOnly: false }, async () => {
      await prisma.setting.upsert({
        where: { org_category_key: enabled },
        update: { value: true },
        create: { ...enabled, value: true },
      })
    })
    expect((await call(A, 'get', '/api/online-giving/config')).body.givingEnabled).toBe(false)
    setState(A, 'ACTIVE')
    expect((await call(A, 'get', '/api/online-giving/config')).body.givingEnabled).toBe(true)
  })

  it('checks a child out, but not in', async () => {
    const code = 'ZZ99'
    const checkInId = await runInOrg({ ...A, readOnly: false }, async () => {
      const orgId = A.orgId
      const child = await prisma.member.create({
        data: { orgId, firstName: 'Kid', lastName: 'Lee', isChild: true, securityCode: code },
      })
      const event = await prisma.event.create({ data: { orgId, title: 'Sunday' } })
      const occurrence = await prisma.eventOccurrence.create({
        data: { orgId, eventId: event.id, startsAt: new Date() },
      })
      const checkIn = await prisma.checkIn.create({
        data: { orgId, eventOccurrenceId: occurrence.id, memberId: child.id },
      })
      return checkIn.id
    })

    const checkIn = await call(A, 'post', '/api/kids-checkin/checkin', tokenFor(A)).send({})
    expect(checkIn.status).toBe(402)

    setState(A, 'REVOKED')
    const revoked = await call(A, 'post', '/api/kids-checkin/checkout', tokenFor(A)).send({
      securityCode: code,
    })
    expect(revoked.status).toBe(402)
    const checkOutById = () =>
      call(A, 'post', `/api/kids-checkin/checkout/${checkInId}`, tokenFor(A))
    expect((await checkOutById()).status).toBe(402)

    setState(A, 'READ_ONLY')
    const res = await call(A, 'post', '/api/kids-checkin/checkout', tokenFor(A)).send({
      securityCode: code,
    })
    expect(res.status).toBe(200)
    expect(res.body.checkedOutAt).toBeTruthy()

    // The button beside each child on the staff page.
    await runInOrg({ ...A, readOnly: false }, async () => {
      await prisma.checkIn.update({ where: { id: checkInId }, data: { checkedOutAt: null } })
    })
    const byId = await checkOutById()
    expect(byId.status).toBe(200)
    expect(byId.body.checkedOutAt).toBeTruthy()
  })

  it('opens a schedule period without sending or stamping reminders', async () => {
    const ids = await runInOrg({ ...A, readOnly: false }, async () => {
      const orgId = A.orgId
      const ministry = await prisma.ministry.create({ data: { orgId, name: 'Music' } })
      const member = await prisma.member.create({
        data: { orgId, firstName: 'Sam', lastName: 'Lee', email: 'sam@example.org' },
      })
      const calendar = await prisma.ministryCalendar.create({
        data: {
          orgId,
          name: 'Band',
          ministryId: ministry.id,
          shareToken: 'ent-share',
          createdById: userId,
        },
      })
      const period = await prisma.schedulePeriod.create({
        data: { orgId, calendarId: calendar.id, year: 2020, month: 1 },
      })
      const slot = await prisma.scheduleSlot.create({
        data: { orgId, periodId: period.id, slotDate: new Date('2020-01-05') },
      })
      const assignment = await prisma.slotAssignment.create({
        data: { orgId, slotId: slot.id, memberId: member.id, assignedById: userId },
      })
      return { calendar: calendar.id, period: period.id, assignment: assignment.id }
    })

    const res = await call(
      A,
      'get',
      `/api/ministry-calendars/${ids.calendar}/periods/${ids.period}`,
      tokenFor(A)
    )
    expect(res.status).toBe(200)
    const assignment = await runInOrg(A, async () =>
      prisma.slotAssignment.findUnique({ where: { id: ids.assignment } })
    )
    expect(assignment?.reminderSentAt).toBeNull()
  })

  it.each(['READ_ONLY', 'REVOKED', undefined] as const)(
    'records a completed payment when %s',
    async (state) => {
      setState(A, state)
      const id = `pi_ent_${state}`
      const payload = JSON.stringify({
        id: `evt_${state}`,
        object: 'event',
        type: 'payment_intent.succeeded',
        data: {
          object: { id, amount: 1234, currency: 'usd', status: 'succeeded', metadata: { orgId: A.orgId } },
        },
      })
      const signature = new Stripe('sk_test_entitlement').webhooks.generateTestHeaderString({
        payload,
        secret: 'whsec_entitlement',
      })
      const res = await call(A, 'post', '/api/online-giving/webhook')
        .set('Stripe-Signature', signature)
        .set('Content-Type', 'application/json')
        .send(payload)
      expect(res.status).toBe(200)
      const donation = await runInOrg(A, async () =>
        prisma.donation.findUnique({ where: { stripePaymentIntentId: id } })
      )
      expect(donation?.amountCents).toBe(1234)
    }
  )
})

describe('provisioning', () => {
  it('is not gated, though the new church has no entitlement yet', async () => {
    // The test process runs inside the test church (see testing/setup.ts) and
    // the server inherits that; a real server has no church here.
    states.set(TEST_ORG_ID, 'ACTIVE')
    const res = await request(app)
      .post('/api/internal/provision')
      .set('Authorization', 'Bearer stw_svc_chms_test')
      .send({
        orgId: NEW_ORG,
        slug: 'ent-new',
        organizationName: 'New Church',
        ownerEmail: 'ent-owner@example.org',
      })
    expect(res.status).toBe(201)
  })
})

describe('self-hosted', () => {
  it('writes as before, with no console and no network call', async () => {
    resetPlatformClient(undefined)
    vi.stubEnv('PLATFORM_CONSOLE_URL', '')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      expect((await addFund(A)).status).toBe(201)
      const me = await call(A, 'get', '/api/auth/me', tokenFor(A))
      expect(me.body.readOnly).toBeUndefined()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      vi.stubEnv('PLATFORM_CONSOLE_URL', 'https://console.example.org')
    }
  })
})
