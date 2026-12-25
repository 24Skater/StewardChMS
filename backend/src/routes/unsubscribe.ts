/**
 * The page behind the unsubscribe link. No sign-in and no script: the signed
 * token is the authority. Opening it (GET) changes nothing, because mail
 * scanners open links.
 */
import { Router, Request, Response, NextFunction } from 'express'
import prisma from '../lib/prisma.js'
import { runInOrg } from '../lib/org-context.js'
import { addressHash as hashOfEmail, emailReach, unsubscribedAddresses, unsubscribedAt } from '../lib/email-reach.js'
import { createAuditLog } from '../lib/audit.js'
import { readUnsubscribeToken } from '../lib/unsubscribe.js'
import { unsubscribeRateLimiter } from '../middleware/rateLimiter.js'

const router = Router()

/** `ask` offers to unsubscribe; the others say what has happened. `held`: another press stops their address. */
type View = 'ask' | 'unsubscribed' | 'resubscribed' | 'email-off' | 'held'
type Link = NonNullable<ReturnType<typeof readUnsubscribeToken>>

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
    held: `<p role="status">Church-wide emails from ${name} are still stopped for you, because somebody asked for them to stop at the email address the church has for you now. This link cannot turn them back on. Use the link in an earlier email sent to that address, or ask the church office to use a different one. ${DATES}</p>`,
    'email-off': `<p role="status">You are no longer unsubscribed, but your church has turned email off for you, so nothing from ${name} will arrive. Ask the church office to turn it on.</p>`,
  }[view]
  return `${lead}\n${button(path, 'Unsubscribe')}`
}

async function churchName(): Promise<string> {
  const saved = await prisma.setting.findFirst({ where: { category: 'church', key: 'name' } })
  return String(saved?.value || '') || 'your church'
}

const email = { channel: 'email' as const }

/** Makes two presses for one person take turns, so the two facts cannot end up split. */
const takeTurns = (memberId: string) => prisma.optInPreference.updateMany({ where: { ...email, memberId }, data: email })

const findMember = (id: string) => prisma.member.findUnique({ where: { id }, select: { id: true, ...emailReach } })

/** Whether the address the church has for them now is stopped. */
async function isHeld(member: { email: string | null }) {
  return Boolean(member.email) && (await unsubscribedAddresses(member.email!))(member.email)
}

/**
 * Records two facts: the address the mail went to is stopped, and, while their
 * record is on file, the person is too. Returns whether either is new.
 */
async function leave({ orgId, memberId, addressHash }: Link, onFile: boolean): Promise<boolean> {
  if (onFile) await prisma.optInPreference.createMany({ data: [{ ...email, orgId, memberId }], skipDuplicates: true })
  const [, address, person] = await prisma.$transaction([
    takeTurns(memberId),
    prisma.stoppedAddress.createMany({ data: [{ orgId, addressHash }], skipDuplicates: true }),
    // The first date stands.
    prisma.optInPreference.updateMany({
      where: { ...email, memberId, bulkUnsubscribedAt: null },
      data: { bulkUnsubscribedAt: new Date() },
    }),
  ])
  return address.count + person.count > 0
}

/** Takes back this link's two facts. No other record and no other address is touched. */
async function rejoin({ memberId, addressHash }: Link): Promise<boolean> {
  const [, address, person] = await prisma.$transaction([
    takeTurns(memberId),
    prisma.stoppedAddress.deleteMany({ where: { addressHash } }),
    prisma.optInPreference.updateMany({
      where: { ...email, memberId, bulkUnsubscribedAt: { not: null } },
      data: { bulkUnsubscribedAt: null },
    }),
  ])
  return address.count + person.count > 0
}

/** Records the choice. Someone no longer on file is told nothing different. */
async function choose(link: Link, unsubscribe: boolean): Promise<View> {
  const member = await findMember(link.memberId)
  const changed = unsubscribe ? await leave(link, Boolean(member)) : await rejoin(link)
  if (changed) {
    const action = unsubscribe ? 'BULK_UNSUBSCRIBED' : 'BULK_RESUBSCRIBED'
    await createAuditLog({ action, entityType: 'Member', entityId: link.memberId })
  }
  if (unsubscribe) return 'unsubscribed'
  if (member && (await isHeld(member))) return 'held'
  return member?.optInPreferences[0]?.isOptedIn === false ? 'email-off' : 'resubscribed'
}

/** What opening the link shows. */
async function current({ memberId, addressHash }: Link): Promise<View> {
  const member = await findMember(memberId)
  const pressed = await prisma.stoppedAddress.findFirst({ where: { addressHash } })
  // Somebody else's press at an address this reader has since left does not speak for them.
  const stillThere = !member || (member.email !== null && addressHash === hashOfEmail(member.email))
  if ((pressed && stillThere) || (member && unsubscribedAt(member))) return 'unsubscribed'
  return member && (await isHeld(member)) ? 'held' : 'ask'
}

/** `unsubscribe` is what a POST asks for; a GET leaves it out and writes nothing. */
const handle = (unsubscribe?: boolean) => async (req: Request, res: Response) => {
  try {
    const link = readUnsubscribeToken(req.params.token)
    // A deleted church's links are as dead as a mistyped one.
    if (!link || !(await prisma.org.findUnique({ where: { id: link.orgId }, select: { id: true } }))) {
      res.status(404).send(page('<p>This link does not work. Check that you opened the whole link from the email.</p>'))
      return
    }
    // Unsubscribing is the reader's right whatever the church's subscription says.
    await runInOrg({ orgId: link.orgId, slug: '', readOnly: false }, async () => {
      const view = unsubscribe === undefined ? await current(link) : await choose(link, unsubscribe)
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
