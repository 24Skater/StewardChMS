/**
 * The page behind the unsubscribe link. No sign-in and no script: the signed
 * token is the authority. Opening it (GET) changes nothing, because mail
 * scanners open links.
 */
import { Router, Request, Response, NextFunction } from 'express'
import prisma from '../lib/prisma.js'
import { runInOrg } from '../lib/org-context.js'
import {
  addressHash,
  emailReach,
  unsubscribedAddresses,
  unsubscribedAt,
  unsubscribedRecords,
} from '../lib/email-reach.js'
import { createAuditLog } from '../lib/audit.js'
import { readUnsubscribeToken } from '../lib/unsubscribe.js'
import { unsubscribeRateLimiter } from '../middleware/rateLimiter.js'

const router = Router()

/** `ask` offers to unsubscribe; the others say what has happened. */
type View = 'ask' | 'unsubscribed' | 'resubscribed' | 'email-off'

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
  const lead = {
    ask: `<p>Stop church-wide emails from ${name}? ${DATES}</p>`,
    resubscribed: `<p role="status">You are subscribed to church-wide emails from ${name} again.</p>`,
    'email-off': `<p role="status">You are no longer unsubscribed, but your church has turned email off for you, so nothing from ${name} will arrive. Ask the church office to turn it on.</p>`,
  }[view]
  return `${lead}\n${button(path, 'Unsubscribe')}`
}

async function churchName(): Promise<string> {
  const saved = await prisma.setting.findFirst({ where: { category: 'church', key: 'name' } })
  return String(saved?.value || '') || 'your church'
}

const email = { channel: 'email' as const }

/** Returns how many records changed, so that only a change is logged. */
async function leave(orgId: string, memberId: string, address: string | null): Promise<number> {
  const hash = address ? addressHash(address) : null
  await prisma.optInPreference.createMany({ data: [{ ...email, orgId, memberId }], skipDuplicates: true })
  // The first date and address stand.
  const { count } = await prisma.optInPreference.updateMany({
    where: { ...email, memberId, bulkUnsubscribedAt: null },
    data: { bulkUnsubscribedAt: new Date(), bulkUnsubscribedAddressHash: hash },
  })
  // Somebody else subscribing may have left the date with no address.
  if (count === 0 && hash) {
    await prisma.optInPreference.updateMany({
      where: { ...email, memberId, bulkUnsubscribedAddressHash: null },
      data: { bulkUnsubscribedAddressHash: hash },
    })
  }
  return count
}

/**
 * Clears the choice on their own record and any now at their address. A record
 * that has since moved elsewhere keeps its choice, and gives up only this address.
 */
async function rejoin(memberId: string, address: string | null): Promise<number> {
  const records = await unsubscribedRecords()
  const here = address ? addressHash(address) : null
  const hashOfNow = (r: (typeof records)[number]) => (r.member.email ? addressHash(r.member.email) : null)
  const same = records.filter((r) => r.memberId === memberId || (here && hashOfNow(r) === here))
  const freed = new Set([here, ...same.map((r) => r.bulkUnsubscribedAddressHash)].filter(Boolean))
  const moved = records.filter((r) => !same.includes(r) && freed.has(r.bulkUnsubscribedAddressHash))
  await prisma.optInPreference.updateMany({
    where: { ...email, memberId: { in: same.map((r) => r.memberId) } },
    data: { bulkUnsubscribedAt: null, bulkUnsubscribedAddressHash: null },
  })
  // The address each has now takes the old one's place, so it is kept if staff move them again.
  for (const record of moved) {
    await prisma.optInPreference.updateMany({
      where: { ...email, memberId: record.memberId },
      data: { bulkUnsubscribedAddressHash: hashOfNow(record) },
    })
  }
  return same.length + moved.length
}

/** Records the choice. Someone no longer on file is left alone, and told nothing different. */
async function choose(orgId: string, memberId: string, unsubscribe: boolean): Promise<View> {
  const done: View = unsubscribe ? 'unsubscribed' : 'resubscribed'
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, ...emailReach } })
  if (!member) return done
  const changed = unsubscribe ? await leave(orgId, memberId, member.email) : await rejoin(memberId, member.email)
  if (changed > 0) {
    const action = unsubscribe ? 'BULK_UNSUBSCRIBED' : 'BULK_RESUBSCRIBED'
    await createAuditLog({ action, entityType: 'Member', entityId: memberId })
  }
  return !unsubscribe && member.optInPreferences[0]?.isOptedIn === false ? 'email-off' : done
}

/** What opening the link shows. */
async function current(memberId: string): Promise<View> {
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: emailReach })
  if (!member) return 'ask'
  const stopped = unsubscribedAt(member) || (await unsubscribedAddresses(member.email ?? undefined))(member.email)
  return stopped ? 'unsubscribed' : 'ask'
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
      const view =
        unsubscribe === undefined ? await current(link.memberId) : await choose(link.orgId, link.memberId, unsubscribe)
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
