import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { TEST_ORG_ID } from '../testing/org.js'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import app from '../app.js'
import { signToken } from '../lib/auth.js'

/**
 * An update that names one field must leave every other field alone.
 *
 * The update schemas are `createSchema.partial()`, and the create schemas carry
 * defaults. If a default is ever applied to a field the request left out, the
 * handler cannot tell it from a deliberate change and writes it: a paid invoice
 * goes back to draft, a restricted fund loses its restriction. Each record here
 * is created with values that differ from those defaults.
 */

const DATABASE_URL = process.env.DATABASE_URL
const describeWithDb = DATABASE_URL ? describe : describe.skip

const PERMISSIONS = [
  'members.read', 'members.write', 'events.read', 'events.write',
  'groups.view', 'groups.edit', 'giving.view', 'giving.edit',
  'accounting.view', 'accounting.edit',
]

const TAG = `partial-update-${Date.now()}`

describeWithDb('partial updates keep the fields they do not mention', () => {
  const db = new PrismaClient()
  const cleanup: Array<() => Promise<unknown>> = []
  let memberId: string
  let ministryId: string
  let token: string

  async function send(method: 'post' | 'put', path: string, body: object) {
    const res = await request(app)[method](path).set('Authorization', `Bearer ${token}`).send(body)
    expect(res.status, `${method.toUpperCase()} ${path}: ${JSON.stringify(res.body)}`).toBe(
      method === 'post' ? 201 : 200
    )
    return res.body
  }

  /** Creates a record, remembers to delete it, and returns its id. */
  async function create(
    path: string,
    body: object,
    remove: (id: string) => Promise<unknown>
  ): Promise<string> {
    const created = await send('post', path, body)
    const id: string = created.id ?? created.data.id
    cleanup.push(() => remove(id))
    return id
  }

  beforeAll(async () => {
    // A real user: a purchase order records who requested it
    const user = await db.user.create({
      data: { email: `${TAG}@example.com`, passwordHash: 'not-used' },
    })
    cleanup.push(() => db.user.delete({ where: { id: user.id } }))
    token = signToken({
      orgId: TEST_ORG_ID,
      userId: user.id,
      email: user.email,
      roles: ['admin'],
      permissions: PERMISSIONS,
    }).accessToken

    memberId = await create(
      '/api/members',
      { firstName: 'Partial', lastName: TAG, status: 'visitor' },
      (id) => db.member.delete({ where: { id } })
    )
    ministryId = await create(
      '/api/ministries',
      { name: TAG, isActive: false },
      (id) => db.ministry.delete({ where: { id } })
    )
  })

  afterAll(async () => {
    await db.auditLog.deleteMany({ where: { actorUser: { email: `${TAG}@example.com` } } })
    // Newest first, so nothing is deleted while something still points at it
    for (const remove of cleanup.reverse()) await remove()
    await db.$disconnect()
  })

  it('member: status', async () => {
    await send('put', `/api/members/${memberId}`, { phone: '555-0100' })

    expect(await db.member.findUnique({ where: { id: memberId } })).toMatchObject({
      phone: '555-0100',
      status: 'visitor',
    })
  })

  it('ministry: isActive', async () => {
    await send('put', `/api/ministries/${ministryId}`, { description: 'edited' })

    expect(await db.ministry.findUnique({ where: { id: ministryId } })).toMatchObject({
      description: 'edited',
      isActive: false,
    })
  })

  it('group: isActive', async () => {
    const id = await create(
      '/api/groups',
      { name: TAG, ministryId, isActive: false },
      (id) => db.group.delete({ where: { id } })
    )

    await send('put', `/api/groups/${id}`, { location: 'Room 2' })

    expect(await db.group.findUnique({ where: { id } })).toMatchObject({
      location: 'Room 2',
      isActive: false,
    })
  })

  // Leaving a field out keeps it; sending null is how a limit is removed
  it('group: capacity is removed by null and by nothing else', async () => {
    const id = await create(
      '/api/groups',
      { name: `${TAG}-capacity`, ministryId, capacity: 25 },
      (id) => db.group.delete({ where: { id } })
    )

    await send('put', `/api/groups/${id}`, { location: 'Room 3' })
    expect(await db.group.findUnique({ where: { id } })).toMatchObject({ capacity: 25 })

    await send('put', `/api/groups/${id}`, { capacity: null })
    expect(await db.group.findUnique({ where: { id } })).toMatchObject({ capacity: null })
  })

  it('event: isRecurring', async () => {
    const id = await create(
      '/api/events',
      {
        title: TAG,
        isRecurring: true,
        recurrenceRule: JSON.stringify({ frequency: 'weekly', dayOfWeek: 0 }),
      },
      (id) => db.event.delete({ where: { id } })
    )

    await send('put', `/api/events/${id}`, { location: 'Sanctuary' })

    expect(await db.event.findUnique({ where: { id } })).toMatchObject({
      location: 'Sanctuary',
      isRecurring: true,
    })
  })

  it('fund: isRestricted', async () => {
    const id = await create(
      '/api/funds',
      { name: TAG, isRestricted: true },
      (id) => db.fund.delete({ where: { id } })
    )

    await send('put', `/api/funds/${id}`, { description: 'edited' })

    expect(await db.fund.findUnique({ where: { id } })).toMatchObject({
      description: 'edited',
      isRestricted: true,
    })
  })

  it('donation: currency', async () => {
    const id = await create(
      '/api/donations',
      { amountCents: 5000, currency: 'EUR', method: 'cash', receivedAt: '2026-01-15' },
      (id) => db.donation.delete({ where: { id } })
    )

    await send('put', `/api/donations/${id}`, { note: 'edited' })

    expect(await db.donation.findUnique({ where: { id } })).toMatchObject({
      note: 'edited',
      currency: 'EUR',
    })
  })

  it('expense: currency', async () => {
    const id = await create(
      '/api/expenses',
      { amountCents: 2500, currency: 'EUR', expenseDate: '2026-01-15' },
      (id) => db.expense.delete({ where: { id } })
    )

    await send('put', `/api/expenses/${id}`, { note: 'edited' })

    expect(await db.expense.findUnique({ where: { id } })).toMatchObject({
      note: 'edited',
      currency: 'EUR',
    })
  })

  it('pledge: status', async () => {
    const id = await create(
      '/api/pledges',
      { memberId, amountCents: 10000, status: 'completed' },
      (id) => db.pledge.delete({ where: { id } })
    )

    await send('put', `/api/pledges/${id}`, { amountCents: 12000 })

    expect(await db.pledge.findUnique({ where: { id } })).toMatchObject({
      amountCents: 12000,
      status: 'completed',
    })
  })

  it('invoice: status and tax', async () => {
    const id = await create(
      '/api/invoices',
      {
        billToName: TAG,
        issueDate: '2026-01-15',
        status: 'paid',
        taxCents: 150,
        items: [{ description: 'Rental', quantity: 1, unitPriceCents: 1000 }],
      },
      (id) => db.invoice.delete({ where: { id } })
    )

    await send('put', `/api/invoices/${id}`, { note: 'edited' })

    expect(await db.invoice.findUnique({ where: { id } })).toMatchObject({
      note: 'edited',
      status: 'paid',
      taxCents: 150,
      totalCents: 1150,
    })
  })

  it('purchase order: status and tax', async () => {
    const id = await create(
      '/api/purchase-orders',
      {
        issueDate: '2026-01-15',
        status: 'approved',
        taxCents: 150,
        items: [{ description: 'Chairs', quantity: 1, unitPriceCents: 1000 }],
      },
      (id) => db.purchaseOrder.delete({ where: { id } })
    )

    await send('put', `/api/purchase-orders/${id}`, { note: 'edited' })

    expect(await db.purchaseOrder.findUnique({ where: { id } })).toMatchObject({
      note: 'edited',
      status: 'approved',
      taxCents: 150,
      totalCents: 1150,
    })
  })
})
