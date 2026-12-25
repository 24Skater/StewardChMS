import { Router, Request, Response } from 'express'
import { z } from 'zod'
import prisma from '../lib/prisma.js'
import { requireOrgId } from '../lib/org-context.js'
import { requireAuth, requirePermission } from '../middleware/auth.js'
import { createAuditLog } from '../lib/audit.js'
import { EMAIL_NOT_SET_UP, emailProblem, emailSource, sendEmail } from '../lib/mail.js'
import { unsubscribeProblem } from '../lib/unsubscribe.js'
import { rootDomain } from '../lib/platform-domain.js'

const router = Router()

// All settings routes require admin.access permission
router.use(requireAuth)
router.use(requirePermission('admin.access'))

// ============================================
// Schemas
// ============================================

const updateSettingSchema = z.object({
  value: z.unknown(),
})

const updateMultipleSettingsSchema = z.object({
  settings: z
    .array(z.object({
      category: z.string(),
      key: z.string(),
      // Optional here only: a form field left undefined arrives with no value
      value: z.unknown().optional(),
    }))
    .refine(
      (settings) => new Set(settings.map((s) => JSON.stringify([s.category, s.key]))).size === settings.length,
      'Each setting may be sent only once.'
    ),
})

const SENSITIVE_KEYS = ['smtp_password', 'sendgrid_api_key', 'jwt_secret']
const MASK = '[CONFIGURED]'
const masked = (key: string, value: unknown) => (SENSITIVE_KEYS.includes(key) ? (value ? MASK : null) : value)

/** A saved password belongs to the server it was typed for. */
async function forgetPasswordForNewHost(updates: { category: string; key: string; value?: unknown }[]) {
  const sent = (key: string) => updates.find((u) => u.category === 'email' && u.key === key)?.value
  const host = sent('smtp_host')
  const password = sent('smtp_password')
  if (host === undefined || (password && password !== MASK)) return

  const saved = await prisma.setting.findFirst({ where: { category: 'email', key: 'smtp_host' } })
  if ((saved?.value ?? '') !== host) {
    await prisma.setting.deleteMany({ where: { category: 'email', key: 'smtp_password' } })
  }
}

// ============================================
// GET /api/settings
// Get all settings grouped by category
// ============================================
router.get('/', async (_req: Request, res: Response) => {
  try {
    const settings = await prisma.setting.findMany({
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    })

    // Group by category
    const grouped: Record<string, Record<string, unknown>> = {}
    for (const setting of settings) {
      if (!grouped[setting.category]) {
        grouped[setting.category] = {}
      }
      
      grouped[setting.category][setting.key] = masked(setting.key, setting.value)
    }

    res.json(grouped)
  } catch (error) {
    console.error('Get settings error:', error)
    res.status(500).json({ error: 'Failed to get settings' })
  }
})

// ============================================
// Email: where the account comes from, and a test to yourself
// ============================================
router.get('/email/status', async (_req: Request, res: Response) => {
  try {
    res.json({
      source: await emailSource(),
      hosted: rootDomain() !== null,
      problem: emailProblem(),
      unsubscribeProblem: unsubscribeProblem(),
    })
  } catch (error) {
    console.error('Email status error:', error)
    res.status(500).json({ error: 'Failed to check email' })
  }
})

router.post('/email/test', async (req: Request, res: Response) => {
  try {
    // Only ever to the signed-in person: nothing in the request picks the address.
    const to = req.user!.email
    const result = await sendEmail({
      to,
      subject: 'Steward test email',
      text: 'This is a test email from Steward. Email is working.',
    })
    if (!result.sent) {
      res.status(result.error === EMAIL_NOT_SET_UP ? 503 : 502).json({ error: result.error })
      return
    }
    res.json({ sentTo: to })
  } catch (error) {
    console.error('Test email error:', error)
    res.status(500).json({ error: 'Failed to send the test email' })
  }
})

// ============================================
// GET /api/settings/:category
// Get settings for a specific category
// ============================================
router.get('/:category', async (req: Request, res: Response) => {
  try {
    const { category } = req.params

    const settings = await prisma.setting.findMany({
      where: { category },
      orderBy: { key: 'asc' },
    })

    const result: Record<string, unknown> = {}
    for (const setting of settings) {
      result[setting.key] = masked(setting.key, setting.value)
    }

    res.json(result)
  } catch (error) {
    console.error('Get settings category error:', error)
    res.status(500).json({ error: 'Failed to get settings' })
  }
})

// ============================================
// PUT /api/settings/:category/:key
// Update a single setting
// ============================================
router.put('/:category/:key', async (req: Request, res: Response) => {
  try {
    const { category, key } = req.params
    
    const parseResult = updateSettingSchema.safeParse(req.body)
    if (!parseResult.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parseResult.error.flatten().fieldErrors,
      })
      return
    }

    const { value } = parseResult.data
    // The mask is what this API shows for a saved secret, never a new one.
    if (SENSITIVE_KEYS.includes(key) && value === MASK) {
      const saved = await prisma.setting.findFirst({ where: { category, key } })
      res.json({ category, key, value: masked(key, saved?.value) })
      return
    }
    await forgetPasswordForNewHost([{ category, key, value }])

    const setting = await prisma.setting.upsert({
      where: { org_category_key: { orgId: requireOrgId(), category, key } },
      update: { 
        value: value as object,
        updatedBy: req.user?.userId,
      },
      create: { 
        orgId: requireOrgId(),
        category, 
        key, 
        value: value as object,
        updatedBy: req.user?.userId,
      },
    })

    // Audit log
    await createAuditLog({
      actorUserId: req.user?.userId,
      action: 'SETTING_UPDATED',
      entityType: 'Setting',
      entityId: setting.id,
      metadata: { category, key },
    })

    res.json({ ...setting, value: masked(key, setting.value) })
  } catch (error) {
    console.error('Update setting error:', error)
    res.status(500).json({ error: 'Failed to update setting' })
  }
})

// ============================================
// PUT /api/settings
// Update multiple settings at once
// ============================================
router.put('/', async (req: Request, res: Response) => {
  try {
    const parseResult = updateMultipleSettingsSchema.safeParse(req.body)
    if (!parseResult.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parseResult.error.flatten().fieldErrors,
      })
      return
    }

    // There is nothing to save for an entry with no value, and the column
    // is required, so one of them would otherwise fail the whole request
    // The mask coming back means "unchanged", never a new password
    const settings = parseResult.data.settings.filter(
      (s) => s.value !== undefined && !(SENSITIVE_KEYS.includes(s.key) && s.value === MASK)
    )
    await forgetPasswordForNewHost(settings)

    const results = await Promise.all(
      settings.map((s) =>
        prisma.setting.upsert({
          where: { org_category_key: { orgId: requireOrgId(), category: s.category, key: s.key } },
          update: { 
            value: s.value as object,
            updatedBy: req.user?.userId,
          },
          create: { 
            orgId: requireOrgId(),
            category: s.category, 
            key: s.key, 
            value: s.value as object,
            updatedBy: req.user?.userId,
          },
        })
      )
    )

    // Audit log
    await createAuditLog({
      actorUserId: req.user?.userId,
      action: 'SETTINGS_BULK_UPDATED',
      entityType: 'Setting',
      metadata: { count: settings.length, categories: [...new Set(settings.map(s => s.category))] },
    })

    res.json({ success: true, count: results.length })
  } catch (error) {
    console.error('Bulk update settings error:', error)
    res.status(500).json({ error: 'Failed to update settings' })
  }
})

// ============================================
// GET /api/settings/public/branding
// Get public branding settings (no auth required)
// ============================================
// Note: This endpoint is mounted separately without auth middleware

export const publicSettingsRouter = Router()

publicSettingsRouter.get('/public/branding', async (_req: Request, res: Response) => {
  try {
    const settings = await prisma.setting.findMany({
      where: { category: 'branding' },
    })

    const result: Record<string, unknown> = {}
    for (const setting of settings) {
      result[setting.key] = setting.value
    }

    // Also get church name for header
    const churchName = await prisma.setting.findUnique({
      where: { org_category_key: { orgId: requireOrgId(), category: 'church', key: 'name' } },
    })
    if (churchName) {
      result['church_name'] = churchName.value
    }

    res.json(result)
  } catch (error) {
    console.error('Get public branding error:', error)
    res.status(500).json({ error: 'Failed to get branding' })
  }
})

export default router

