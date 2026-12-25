/**
 * The page behind the unsubscribe link. No sign-in and no script: the signed
 * token is the authority. Opening it (GET) changes nothing, because mail
 * scanners open links.
 */
import { Router, Request, Response, NextFunction } from 'express'
import prisma from '../lib/prisma.js'
import { runInOrg } from '../lib/org-context.js'
import { createAuditLog } from '../lib/audit.js'
import { readUnsubscribeToken } from '../lib/unsubscribe.js'
import { unsubscribeRateLimiter } from '../middleware/rateLimiter.js'

const router = Router()

/** `ask` offers to unsubscribe; the others say what has happened. */
type View = 'ask' | 'unsubscribed' | 'resubscribed'

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const page = (body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Church-wide emails</title>
<style>
body { font: 1.125rem/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 32rem; padding: 1.5rem 1rem; overflow-wrap: anywhere; }
button { font: inherit; padding: .75rem 1.5rem; cursor: pointer; }
</style>
</head>
<body>
<main>
<h1>Church-wide emails</h1>
${body}
</main>
</body>
</html>`

const button = (action: string, label: string) =>
  `<form method="post" action="${escape(action)}"><button type="submit">${label}</button></form>`

const DATES = 'You will still get messages about dates you are scheduled to serve.'

function show(view: View, church: string, path: string) {
  const name = escape(church)
  if (view === 'unsubscribed') {
    return `<p role="status">You are unsubscribed from church-wide emails from ${name}. ${DATES}</p>
${button(`${path}/subscribe`, 'Subscribe again')}`
  }
  const lead =
    view === 'ask'
      ? `<p>Stop church-wide emails from ${name}? ${DATES}</p>`
      : `<p role="status">You are subscribed to church-wide emails from ${name} again.</p>`
  return `${lead}\n${button(path, 'Unsubscribe')}`
}

async function churchName(): Promise<string> {
  const saved = await prisma.setting.findFirst({ where: { category: 'church', key: 'name' } })
  return String(saved?.value || '') || 'your church'
}

/** Records the choice. Someone no longer on file is left alone, and told nothing different. */
async function choose(orgId: string, memberId: string, unsubscribe: boolean) {
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true } })
  if (!member) return
  const preference = { memberId, channel: 'email' as const }
  await prisma.optInPreference.createMany({ data: [{ ...preference, orgId }], skipDuplicates: true })
  // Only a change is written, so the first date stands and it is logged once.
  const { count } = await prisma.optInPreference.updateMany({
    where: { ...preference, bulkUnsubscribedAt: unsubscribe ? null : { not: null } },
    data: { bulkUnsubscribedAt: unsubscribe ? new Date() : null },
  })
  if (count === 0) return
  const action = unsubscribe ? 'BULK_UNSUBSCRIBED' : 'BULK_RESUBSCRIBED'
  await createAuditLog({ action, entityType: 'Member', entityId: memberId })
}

/** `unsubscribe` is what a POST asks for; a GET leaves it out and writes nothing. */
const handle = (unsubscribe?: boolean) => async (req: Request, res: Response) => {
  try {
    const link = readUnsubscribeToken(req.params.token)
    if (!link) {
      res.status(404).send(page('<p>This link does not work. Check that you opened the whole link from the email.</p>'))
      return
    }
    // Unsubscribing is the reader's right whatever the church's subscription says.
    await runInOrg({ orgId: link.orgId, slug: '', readOnly: false }, async () => {
      let view: View = 'ask'
      if (unsubscribe === undefined) {
        const saved = await prisma.optInPreference.findFirst({
          where: { memberId: link.memberId, channel: 'email', bulkUnsubscribedAt: { not: null } },
        })
        if (saved) view = 'unsubscribed'
      } else {
        await choose(link.orgId, link.memberId, unsubscribe)
        view = unsubscribe ? 'unsubscribed' : 'resubscribed'
      }
      res.send(page(show(view, await churchName(), `${req.baseUrl}/${req.params.token}`)))
    })
  } catch (error) {
    console.error('Unsubscribe page error:', error)
    res.status(500).send(page('<p>Something went wrong. Please open the link again in a few minutes.</p>'))
  }
}

function headers(_req: Request, res: Response, next: NextFunction) {
  // The app's usual policy upgrades to https, which breaks the form on a plain http install.
  res.set({
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
  })
  next()
}

router.use(unsubscribeRateLimiter, headers)
router.get('/:token', handle())
router.post('/:token', handle(true))
router.post('/:token/subscribe', handle(false))

export default router
