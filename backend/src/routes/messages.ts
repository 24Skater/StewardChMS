import { Router, Request, Response } from 'express'
import { z } from 'zod'
import prisma from '../lib/prisma.js'
import { requireOrgId } from '../lib/org-context.js'
import { requireAuth, requirePermission } from '../middleware/auth.js'
import { EMAIL_NOT_SET_UP, SMS_UNAVAILABLE, canSendEmail } from '../lib/mail.js'
import { deliverMessage } from '../lib/message-delivery.js'
import { isUnknownResult } from '../lib/pending-mail.js'
import { createAuditLog } from '../lib/audit.js'
import { canBeEmailed, emailReach, unsubscribedAddresses, unsubscribedAt } from '../lib/email-reach.js'
import { publicAddress } from '../lib/platform-domain.js'

// Transaction client type for Prisma $transaction callbacks
type TransactionClient = Omit<typeof prisma, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">

// Type aliases for Prisma enums (to avoid import issues with generated client)
type MessageChannel = 'email' | 'sms'
type MemberStatus = 'active' | 'inactive' | 'visitor'
type DeliveryStatus = 'pending' | 'sent' | 'failed'

const router = Router()

// ============================================
// Zod Schemas
// ============================================

const messageTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({
    type: z.literal('memberIds'),
    memberIds: z.array(z.string()).min(1, 'At least one member ID is required'),
  }),
  z.object({
    type: z.literal('status'),
    status: z.enum(['active', 'inactive', 'visitor']),
  }),
])

const createMessageSchema = z.object({
  channel: z.enum(['email', 'sms']),
  subject: z.string().max(200).optional().nullable(),
  body: z.string().min(1, 'Message body is required'),
  target: messageTargetSchema,
})

const messageSearchParamsSchema = z.object({
  channel: z.enum(['email', 'sms']).optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
})

const recipientSearchParamsSchema = z.object({
  status: z.enum(['pending', 'sent', 'failed']).optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(100).optional().default(50),
})

// ============================================
// Helper: Format message response
// ============================================

function formatMessageResponse(message: {
  id: string
  channel: MessageChannel
  subject: string | null
  body: string
  createdByUserId: string
  createdAt: Date
  createdByUser?: { id: string; name: string | null; email: string } | null
  _count?: { recipients: number }
}) {
  return {
    id: message.id,
    channel: message.channel,
    subject: message.subject,
    body: message.body,
    createdByUserId: message.createdByUserId,
    createdAt: message.createdAt.toISOString(),
    ...(message.createdByUser && { createdByUser: message.createdByUser }),
    ...(message._count && { _count: message._count }),
  }
}

// ============================================
// POST /api/messages - Create and send message
// ============================================

router.post('/', requireAuth, requirePermission('communications.send'), async (req: Request, res: Response) => {
  try {
    const parseResult = createMessageSchema.safeParse(req.body)
    if (!parseResult.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parseResult.error.flatten().fieldErrors,
      })
      return
    }

    const { channel, subject, body, target } = parseResult.data
    const userId = req.user!.userId

    if (channel === 'sms') {
      res.status(400).json({ error: SMS_UNAVAILABLE })
      return
    }
    if (!(await canSendEmail())) {
      res.status(503).json({ error: EMAIL_NOT_SET_UP })
      return
    }

    // Build member query based on target
    let memberWhere: { id?: { in: string[] }; status?: MemberStatus } = {}

    if (target.type === 'all') {
      // All active members
      memberWhere = { status: 'active' as MemberStatus }
    } else if (target.type === 'memberIds') {
      memberWhere = { id: { in: target.memberIds } }
    } else if (target.type === 'status') {
      memberWhere = { status: target.status as MemberStatus }
    }

    // Get members based on target
    const members = await prisma.member.findMany({
      where: memberWhere,
      select: { id: true, ...emailReach },
    })

    // Filter members based on contact info availability
    const stopped = await unsubscribedAddresses()
    const wanted = members.filter((m) => !unsubscribedAt(m) && !stopped(m.email))
    const unsubscribedLeftOut = members.length - wanted.length
    const validMembers = wanted.filter((m) => m.email)

    if (validMembers.length === 0) {
      res.status(400).json({
        error: 'No recipients',
        message: unsubscribedLeftOut
          ? 'Nobody chosen can be sent this: they have unsubscribed from church-wide emails, or have no email address.'
          : `No members found with ${channel} contact information`,
      })
      return
    }

    // Create message and recipients in a transaction
    const message = await prisma.$transaction(async (tx: TransactionClient) => {
      const newMessage = await tx.message.create({
        data: {
          orgId: requireOrgId(),
          channel: channel as MessageChannel,
          subject: subject ?? null,
          body,
          createdByUserId: userId,
        },
      })

      // Create recipients
      await tx.messageRecipient.createMany({
        data: validMembers.map((member: { id: string }) => ({
          orgId: requireOrgId(),
          messageId: newMessage.id,
          memberId: member.id,
          deliveryStatus: 'pending' as DeliveryStatus,
        })),
      })

      return newMessage
    })

    // Audit log
    await createAuditLog({
      actorUserId: userId,
      action: 'MESSAGE_QUEUED',
      entityType: 'Message',
      entityId: message.id,
      metadata: {
        channel,
        recipientCount: validMembers.length,
        targetType: target.type,
        unsubscribedLeftOut,
      },
    })

    // Process delivery asynchronously
    // Don't await - let it run in background
    deliverMessage(message)
      .catch(err => console.error('Message delivery error:', err))

    // Return immediate response
    const messageWithCount = await prisma.message.findUnique({
      where: { id: message.id },
      include: {
        createdByUser: { select: { id: true, name: true, email: true } },
        _count: { select: { recipients: true } },
      },
    })

    res.status(201).json({ ...formatMessageResponse(messageWithCount!), unsubscribedLeftOut })
  } catch (error) {
    console.error('Create message error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ============================================
// POST /api/messages/:id/resend - Send again to those who did not get it
// ============================================

const resendSchema = z.object({ includeUnknown: z.boolean().optional() })

type Guest = { email?: string } | null

/** Those a message did not reach, leaving out whoever cannot be emailed as things stand now. */
async function sortFailed(messageId: string) {
  const failed = await prisma.messageRecipient.findMany({
    where: { messageId, deliveryStatus: 'failed' },
    select: { id: true, errorMessage: true, guestContact: true, member: { select: emailReach } },
  })
  const stopped = await unsubscribedAddresses()
  const reachable = failed.filter((r) => {
    const email = r.member ? r.member.email : (r.guestContact as Guest)?.email
    if (stopped(email)) return false
    return r.member ? canBeEmailed(r.member) && !unsubscribedAt(r.member) : Boolean(email)
  })
  return {
    reachable,
    unknown: reachable.filter((r) => isUnknownResult(r.errorMessage)).length,
    cannotEmail: failed.length - reachable.length,
  }
}

/**
 * Puts the failed recipients back in the queue and says whose they are. Only
 * those still failed are moved, so a second press finds nothing to move.
 */
async function requeueFailed(messageId: string, includeUnknown: boolean) {
  const { reachable, unknown, cannotEmail } = await sortFailed(messageId)
  const ids = reachable.filter((r) => includeUnknown || !isUnknownResult(r.errorMessage)).map((r) => r.id)
  const moved = await prisma.messageRecipient.updateMany({
    where: { id: { in: ids }, deliveryStatus: 'failed' },
    // The old error stays, so that an unknown result is not forgotten.
    data: { deliveryStatus: 'pending', attemptedAt: new Date() },
  })
  return { ids, sending: moved.count, unknown: includeUnknown ? 0 : unknown, cannotEmail }
}

/** Why pressing Send again did nothing. */
function nothingToSend(unknown: number, cannotEmail: number): string {
  if (unknown) return 'The only people left may already have this message. To send to them anyway, tick the box first.'
  if (cannotEmail) {
    return 'Nothing to send again: those who did not get it cannot be emailed now. They have no email address, have turned email off or unsubscribed, or are marked inactive.'
  }
  return 'Nothing to send again: nobody is marked as failed.'
}

router.post('/:id/resend', requireAuth, requirePermission('communications.send'), async (req: Request, res: Response) => {
  try {
    const parseResult = resendSchema.safeParse(req.body ?? {})
    if (!parseResult.success) {
      res.status(400).json({ error: 'Validation failed', details: parseResult.error.flatten().fieldErrors })
      return
    }
    const message = await prisma.message.findUnique({ where: { id: req.params.id } })
    if (!message) {
      res.status(404).json({ error: 'Message not found' })
      return
    }
    if (message.channel === 'sms') {
      res.status(400).json({ error: SMS_UNAVAILABLE })
      return
    }
    if (!(await canSendEmail())) {
      res.status(503).json({ error: EMAIL_NOT_SET_UP })
      return
    }

    const { ids, sending, unknown, cannotEmail } = await requeueFailed(message.id, parseResult.data.includeUnknown === true)
    if (sending === 0) {
      res.status(409).json({ error: nothingToSend(unknown, cannotEmail) })
      return
    }

    await createAuditLog({
      actorUserId: req.user!.userId,
      action: 'MESSAGE_RESENT',
      entityType: 'Message',
      entityId: message.id,
      metadata: { recipientCount: sending, includeUnknown: parseResult.data.includeUnknown === true },
    })
    deliverMessage(message, ids).catch((err) => console.error('Message delivery error:', err))
    res.json({ sending, unknown })
  } catch (error) {
    console.error('Resend message error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ============================================
// GET /api/messages/sending-status - What a sender should know first
// ============================================

router.get('/sending-status', requireAuth, requirePermission('communications.send'), (req: Request, res: Response) => {
  res.json({ unsubscribeLink: publicAddress(req.org!.slug) !== null })
})

// ============================================
// GET /api/messages - List messages
// ============================================

router.get('/', requireAuth, requirePermission('communications.view'), async (req: Request, res: Response) => {
  try {
    const parseResult = messageSearchParamsSchema.safeParse(req.query)
    if (!parseResult.success) {
      res.status(400).json({
        error: 'Invalid query parameters',
        details: parseResult.error.flatten().fieldErrors,
      })
      return
    }

    const { channel, page, limit } = parseResult.data
    const skip = (page - 1) * limit

    const where = channel ? { channel: channel as MessageChannel } : {}

    const [messages, total] = await Promise.all([
      prisma.message.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          createdByUser: { select: { id: true, name: true, email: true } },
          _count: { select: { recipients: true } },
        },
      }),
      prisma.message.count({ where }),
    ])

    res.json({
      messages: messages.map(formatMessageResponse),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    })
  } catch (error) {
    console.error('List messages error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ============================================
// GET /api/messages/:id - Get single message
// ============================================

router.get('/:id', requireAuth, requirePermission('communications.view'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params

    const message = await prisma.message.findUnique({
      where: { id },
      include: {
        createdByUser: { select: { id: true, name: true, email: true } },
        _count: { select: { recipients: true } },
      },
    })

    if (!message) {
      res.status(404).json({ error: 'Message not found' })
      return
    }

    // Those left out have no row of their own, so the count is read from the log of the send.
    const queued = await prisma.auditLog.findFirst({
      where: { entityType: 'Message', entityId: id, action: 'MESSAGE_QUEUED' },
      select: { metadata: true },
    })
    const { unsubscribedLeftOut = 0 } = (queued?.metadata ?? {}) as { unsubscribedLeftOut?: number }
    res.json({ ...formatMessageResponse(message), unsubscribedLeftOut })
  } catch (error) {
    console.error('Get message error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ============================================
// GET /api/messages/:id/recipients - Get message recipients
// ============================================

router.get('/:id/recipients', requireAuth, requirePermission('communications.view'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params

    const message = await prisma.message.findUnique({ where: { id } })
    if (!message) {
      res.status(404).json({ error: 'Message not found' })
      return
    }

    const parseResult = recipientSearchParamsSchema.safeParse(req.query)
    if (!parseResult.success) {
      res.status(400).json({
        error: 'Invalid query parameters',
        details: parseResult.error.flatten().fieldErrors,
      })
      return
    }

    const { status, page, limit } = parseResult.data
    const skip = (page - 1) * limit

    const where = {
      messageId: id,
      ...(status && { deliveryStatus: status as DeliveryStatus }),
    }

    const [recipients, total] = await Promise.all([
      prisma.messageRecipient.findMany({
        where,
        skip,
        take: limit,
        include: {
          member: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              optInPreferences: emailReach.optInPreferences,
            },
          },
        },
        orderBy: { deliveryStatus: 'asc' },
      }),
      prisma.messageRecipient.count({ where }),
    ])
    const stopped = await unsubscribedAddresses()

    res.json({
      recipients: recipients.map((r: typeof recipients[0]) => ({
        id: r.id,
        messageId: r.messageId,
        memberId: r.memberId,
        guestContact: r.guestContact,
        deliveryStatus: r.deliveryStatus,
        deliveredAt: r.deliveredAt?.toISOString() || null,
        // While it is pending this holds a run's own marker, not an error.
        errorMessage: r.deliveryStatus === 'pending' ? null : r.errorMessage,
        member: r.member && {
          id: r.member.id,
          firstName: r.member.firstName,
          lastName: r.member.lastName,
          email: r.member.email,
          phone: r.member.phone,
        },
        unsubscribedAt: r.member ? unsubscribedAt(r.member) : null,
        addressUnsubscribed: stopped(r.member?.email ?? (r.guestContact as Guest)?.email),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    })
  } catch (error) {
    console.error('Get message recipients error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ============================================
// GET /api/messages/:id/stats - Get delivery stats
// ============================================

router.get('/:id/stats', requireAuth, requirePermission('communications.view'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params

    const message = await prisma.message.findUnique({ where: { id } })
    if (!message) {
      res.status(404).json({ error: 'Message not found' })
      return
    }

    const stats = await prisma.messageRecipient.groupBy({
      by: ['deliveryStatus'],
      where: { messageId: id },
      _count: true,
    })

    const result: Record<string, number> = {
      pending: 0,
      sent: 0,
      failed: 0,
      total: 0,
    }

    for (const s of stats) {
      result[s.deliveryStatus as string] = s._count
      result.total += s._count
    }

    // Both counted within `failed`, and neither is in the other.
    const { unknown, cannotEmail } = await sortFailed(id)
    Object.assign(result, { unknown, cannotEmail })

    res.json(result)
  } catch (error) {
    console.error('Get message stats error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router

