import { Router, Request, Response } from 'express'
import { z } from 'zod'
import Stripe from 'stripe'
import prisma from '../lib/prisma.js'
import { currentOrg, currentOrgId, requireOrgId, runInOrg } from '../lib/org-context.js'
import { rootDomain } from '../lib/platform-domain.js'
import { requireAuth, requirePermission } from '../middleware/auth.js'

const router = Router()

// Initialize Stripe lazily to allow for runtime configuration
let stripe: Stripe | null = null

function getStripe(): Stripe | null {
  if (stripe) return stripe
  
  const secretKey = process.env.STRIPE_SECRET_KEY
  if (!secretKey) return null
  
  stripe = new Stripe(secretKey, {
    typescript: true,
  })
  return stripe
}

// ============================================
// Schemas
// ============================================

const createPaymentIntentSchema = z.object({
  amountCents: z.number().int().min(100, 'Minimum donation is $1.00'),
  fundId: z.string().optional(),
  email: z.string().email().optional(),
  name: z.string().optional(),
  memberId: z.string().optional(),
  note: z.string().optional(),
})

// ============================================
// Public Routes (No auth required for donors)
// ============================================

/**
 * GET /api/online-giving/config
 * Get public configuration for the giving page
 */
router.get('/config', async (_req: Request, res: Response) => {
  try {
    // Get public Stripe key from settings
    const stripePublicKey = await prisma.setting.findUnique({
      where: { org_category_key: { orgId: requireOrgId(), category: 'stripe', key: 'public_key' } },
    })
    
    const givingEnabled = await prisma.setting.findUnique({
      where: { org_category_key: { orgId: requireOrgId(), category: 'giving', key: 'online_enabled' } },
    })

    const churchName = await prisma.setting.findUnique({
      where: { org_category_key: { orgId: requireOrgId(), category: 'branding', key: 'church_name' } },
    })

    // Get active funds that accept online giving
    const funds = await prisma.fund.findMany({
      where: {
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        description: true,
      },
      orderBy: { name: 'asc' },
    })

    res.json({
      stripePublicKey: stripePublicKey?.value || null,
      // Off while the subscription is read-only, so no donor fills in a form
      // that would be refused.
      givingEnabled: givingEnabled?.value === true && !currentOrg()?.readOnly,
      churchName: churchName?.value || 'Church',
      funds,
    })
  } catch (error) {
    console.error('Get giving config error:', error)
    res.status(500).json({ error: 'Failed to get giving configuration' })
  }
})

/**
 * POST /api/online-giving/create-payment-intent
 * Create a Stripe PaymentIntent for a donation
 */
router.post('/create-payment-intent', async (req: Request, res: Response) => {
  try {
    const stripeInstance = getStripe()
    if (!stripeInstance) {
      res.status(503).json({ error: 'Online giving is not configured' })
      return
    }

    const parseResult = createPaymentIntentSchema.safeParse(req.body)
    if (!parseResult.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parseResult.error.flatten().fieldErrors,
      })
      return
    }

    const { amountCents, fundId, email, name, memberId, note } = parseResult.data

    // Validate fund if provided
    if (fundId) {
      const fund = await prisma.fund.findUnique({ where: { id: fundId } })
      if (!fund || !fund.isActive) {
        res.status(400).json({ error: 'Invalid fund selected' })
        return
      }
    }

    // Validate member if provided
    if (memberId) {
      const member = await prisma.member.findUnique({ where: { id: memberId } })
      if (!member) {
        res.status(400).json({ error: 'Invalid member ID' })
        return
      }
    }

    // Get church name for description
    const churchNameSetting = await prisma.setting.findUnique({
      where: { org_category_key: { orgId: requireOrgId(), category: 'branding', key: 'church_name' } },
    })
    const churchName = (churchNameSetting?.value as string) || 'Church'

    // Get fund name for description
    let fundName = 'General'
    if (fundId) {
      const fund = await prisma.fund.findUnique({ where: { id: fundId } })
      fundName = fund?.name || 'General'
    }

    // Create PaymentIntent
    const paymentIntent = await stripeInstance.paymentIntents.create({
      amount: amountCents,
      currency: 'usd',
      description: `Donation to ${churchName} - ${fundName}`,
      metadata: {
        // The webhook trusts this, not the hostname it arrives on.
        orgId: requireOrgId(),
        fundId: fundId || '',
        memberId: memberId || '',
        donorName: name || '',
        donorEmail: email || '',
        note: note || '',
      },
      receipt_email: email || undefined,
    })

    res.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
    })
  } catch (error) {
    console.error('Create payment intent error:', error)
    if (error instanceof Stripe.errors.StripeError) {
      res.status(400).json({ error: error.message })
    } else {
      res.status(500).json({ error: 'Failed to create payment' })
    }
  }
})

/**
 * POST /api/online-giving/webhook
 * Handle Stripe webhooks
 */
router.post('/webhook', async (req: Request, res: Response) => {
  const stripeInstance = getStripe()
  if (!stripeInstance) {
    res.status(503).json({ error: 'Stripe not configured' })
    return
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    console.error('Stripe webhook secret not configured')
    res.status(500).json({ error: 'Webhook not configured' })
    return
  }

  const sig = req.headers['stripe-signature'] as string
  if (!sig) {
    res.status(400).json({ error: 'Missing Stripe signature' })
    return
  }

  let event: Stripe.Event

  try {
    // req.body is the raw bytes here: see the parser in app.ts.
    event = stripeInstance.webhooks.constructEvent(
      req.body,
      sig,
      webhookSecret
    )
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error'
    console.error('Webhook signature verification failed:', errorMessage)
    res.status(400).json({ error: `Webhook Error: ${errorMessage}` })
    return
  }

  if (
    event.type !== 'payment_intent.succeeded' &&
    event.type !== 'payment_intent.payment_failed'
  ) {
    console.log(`Unhandled event type: ${event.type}`)
    res.json({ received: true })
    return
  }

  try {
    await recordPayment(event.type, event.data.object as Stripe.PaymentIntent)
  } catch (error) {
    // A 500 makes Stripe deliver it again, so a paid donation is not lost.
    console.error('Webhook handling error:', error)
    res.status(500).json({ error: 'Failed to process webhook' })
    return
  }

  res.json({ received: true })
})

/**
 * Runs the event inside the church it belongs to. Churches share the Stripe
 * keys, so that is whatever the signed metadata says, not the host the event
 * arrived on. Money already taken is recorded whatever the subscription says.
 */
async function recordPayment(type: string, paymentIntent: Stripe.PaymentIntent) {
  // Only a self-hosted install, with its one church, may fall back to the host.
  const orgId = paymentIntent.metadata?.orgId || (rootDomain() ? null : currentOrgId())
  const org = orgId
    ? await prisma.org.findUnique({ where: { id: orgId }, select: { id: true, slug: true } })
    : null

  if (!org) {
    // The id only: the metadata carries donor details.
    console.error('Webhook payment has no known church; nothing recorded:', paymentIntent.id)
    return
  }

  await runInOrg({ orgId: org.id, slug: org.slug, readOnly: false }, async () => {
    if (type === 'payment_intent.succeeded') {
      await handlePaymentSuccess(paymentIntent)
      return
    }

    console.log('Payment failed:', paymentIntent.id)
    // A failure that arrives late must not undo a success.
    await prisma.donation.updateMany({
      where: { stripePaymentIntentId: paymentIntent.id, stripeStatus: { not: 'succeeded' } },
      data: { stripeStatus: 'failed' },
    })
  })
}

async function handlePaymentSuccess(paymentIntent: Stripe.PaymentIntent) {
  // Check if donation already exists
  const existing = await prisma.donation.findUnique({
    where: { stripePaymentIntentId: paymentIntent.id },
  })
  
  if (existing) {
    // Update status
    await prisma.donation.update({
      where: { id: existing.id },
      data: {
        stripeStatus: paymentIntent.status,
        stripeChargeId: paymentIntent.latest_charge as string || null,
      },
    })
    return
  }

  // Create new donation record
  const metadata = paymentIntent.metadata
  const donorName = metadata.donorName || null
  const donorEmail = metadata.donorEmail || null

  // Looked up inside this church. A fund or member that is gone, or is another
  // church's, is left off and kept in the note: the gift is still recorded.
  const fund = metadata.fundId
    ? await prisma.fund.findUnique({ where: { id: metadata.fundId }, select: { id: true } })
    : null
  const member = metadata.memberId
    ? await prisma.member.findUnique({ where: { id: metadata.memberId }, select: { id: true } })
    : null
  const note = [
    metadata.note,
    metadata.fundId && !fund && `[Unknown fund id: ${metadata.fundId}]`,
    metadata.memberId && !member && `[Unknown member id: ${metadata.memberId}]`,
  ]
    .filter(Boolean)
    .join(' ')

  await prisma.donation.create({
    data: {
      orgId: requireOrgId(),
      amountCents: paymentIntent.amount,
      currency: paymentIntent.currency.toUpperCase(),
      fundId: fund?.id,
      memberId: member?.id,
      guestName: !member ? donorName : null,
      guestEmail: !member ? donorEmail : null,
      method: 'online',
      receivedAt: new Date(),
      note: note || null,
      stripePaymentIntentId: paymentIntent.id,
      stripeChargeId: paymentIntent.latest_charge as string || null,
      stripeStatus: paymentIntent.status,
      isOnline: true,
    },
  })
}

// ============================================
// Admin Routes (Auth required)
// ============================================

/**
 * GET /api/online-giving/stats
 * Get online giving statistics
 */
router.get('/stats', requireAuth, requirePermission('giving.view'), async (_req: Request, res: Response) => {
  try {
    const now = new Date()
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1)
    const startOfYear = new Date(now.getFullYear(), 0, 1)

    // Total online donations this month
    const monthlyOnline = await prisma.donation.aggregate({
      where: {
        isOnline: true,
        receivedAt: { gte: startOfMonth },
        stripeStatus: 'succeeded',
      },
      _sum: { amountCents: true },
      _count: true,
    })

    // Total online donations this year
    const yearlyOnline = await prisma.donation.aggregate({
      where: {
        isOnline: true,
        receivedAt: { gte: startOfYear },
        stripeStatus: 'succeeded',
      },
      _sum: { amountCents: true },
      _count: true,
    })

    // Recent online donations
    const recentDonations = await prisma.donation.findMany({
      where: {
        isOnline: true,
        stripeStatus: 'succeeded',
      },
      orderBy: { receivedAt: 'desc' },
      take: 10,
      include: {
        member: {
          select: { firstName: true, lastName: true },
        },
        fund: {
          select: { name: true },
        },
      },
    })

    res.json({
      monthlyTotal: monthlyOnline._sum.amountCents || 0,
      monthlyCount: monthlyOnline._count,
      yearlyTotal: yearlyOnline._sum.amountCents || 0,
      yearlyCount: yearlyOnline._count,
      recentDonations: recentDonations.map((d: typeof recentDonations[0]) => ({
        id: d.id,
        amountCents: d.amountCents,
        receivedAt: d.receivedAt,
        donorName: d.member 
          ? `${d.member.firstName} ${d.member.lastName}`
          : d.guestName || 'Anonymous',
        fundName: d.fund?.name || 'General',
      })),
    })
  } catch (error) {
    console.error('Get online giving stats error:', error)
    res.status(500).json({ error: 'Failed to get statistics' })
  }
})

export default router

