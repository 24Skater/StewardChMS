/**
 * Outgoing email: one SMTP transport.
 *
 * The environment wins (EMAIL_SERVER_HOST and EMAIL_FROM). Otherwise the current
 * church's own saved settings are used, except on the platform, where a church
 * must not be able to point the server's mail client at a host of its choosing.
 * Settings are read through the tenancy guard, so one church's mail account can
 * never serve another.
 */
import nodemailer from 'nodemailer'
import prisma from './prisma.js'
import { currentOrg } from './org-context.js'
import { isPrivateAddress, publicAddress, rootDomain } from './platform-domain.js'

export const EMAIL_NOT_SET_UP =
  'Email is not set up, so nothing was sent. An administrator can set it up in Admin Settings, under Email.'

export const SMS_UNAVAILABLE =
  'Text messages are not available because this app has no text message service. Use email instead.'

export interface Mail {
  to: string
  subject: string
  text: string
  /** Set for church-wide mail on https, for the mail program's own unsubscribe button. */
  unsubscribeUrl?: string
}

/**
 * `serverDown` means the next message would fail the same way. `refused` means
 * the server will never take this address, so there is no point trying again.
 * `mayHaveArrived` means the server had the message, so sending it again could
 * deliver it twice.
 */
export type SendResult =
  | { sent: true }
  | {
      sent: false
      error: string
      serverDown: boolean
      refused?: boolean
      optedOut?: boolean
      mayHaveArrived?: boolean
    }

export type Send = (mail: Mail) => Promise<SendResult>

interface Account {
  source: 'environment' | 'settings'
  host: string
  port: number
  user?: string
  pass?: string
  from: { name: string; address: string }
  replyTo?: string
}

const SEND_DEADLINE_MS = 15_000
// A server that has the message may be slow to say so, while it scans it.
const BODY_WAIT_MS = 60_000
// Together these keep a request that emails many people inside nginx's 60 seconds.
const RUN_BUDGET_MS = 30_000
const ANSWER_GRACE_MS = 25_000
/** The longest one message can take: a dropped first try, then a second. */
export const MAX_SEND_MS = 2 * SEND_DEADLINE_MS + BODY_WAIT_MS

// One address and nothing that could add a second one, or a header.
const ADDRESS = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+$/

const oneLine = (value: string): string => value.replace(/\p{Cc}+/gu, ' ').trim()

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const address = (value: unknown): string | undefined => (ADDRESS.test(text(value)) ? text(value) : undefined)

async function churchSettings(): Promise<Record<string, unknown>> {
  if (!currentOrg()) return {}
  const rows = await prisma.setting.findMany({ where: { category: { in: ['email', 'church'] } } })
  return Object.fromEntries(rows.map((row) => [`${row.category}.${row.key}`, row.value]))
}

const senderName = (s: Record<string, unknown>): string =>
  oneLine(text(s['email.from_name']) || text(s['church.name']))

function environmentAccount(s: Record<string, unknown>): Account | null {
  const from = process.env.EMAIL_FROM?.trim() ?? ''
  const named = /^(.*)<([^<>]+)>$/.exec(from)
  const fromAddress = address(named ? named[2] : from)
  if (!fromAddress) return null
  return {
    source: 'environment',
    host: process.env.EMAIL_SERVER_HOST!.trim(),
    port: Number(process.env.EMAIL_SERVER_PORT) || 587,
    user: process.env.EMAIL_SERVER_USER || undefined,
    pass: process.env.EMAIL_SERVER_PASSWORD,
    from: {
      name: senderName(s) || oneLine(named?.[1].replace(/"/g, '') ?? '') || 'Steward',
      address: fromAddress,
    },
    replyTo: address(s['email.from_email']),
  }
}

function settingsAccount(s: Record<string, unknown>): Account | null {
  const provider = s['email.provider']
  if (rootDomain() || (provider !== 'smtp' && provider !== 'sendgrid')) return null

  const sendgrid = provider === 'sendgrid'
  const host = sendgrid ? 'smtp.sendgrid.net' : text(s['email.smtp_host'])
  const user = sendgrid ? 'apikey' : text(s['email.smtp_user'])
  const pass = String(s[sendgrid ? 'email.sendgrid_api_key' : 'email.smtp_password'] ?? '')
  const fromAddress = address(s['email.from_email']) ?? address(user)
  if (!host || !fromAddress || (sendgrid && !pass)) return null

  return {
    source: 'settings',
    host,
    port: (!sendgrid && Number(s['email.smtp_port'])) || 587,
    user: user || undefined,
    pass,
    from: { name: senderName(s) || 'Steward', address: fromAddress },
  }
}

const environmentHost = (): boolean => Boolean(process.env.EMAIL_SERVER_HOST?.trim())

async function mailAccount(): Promise<Account | null> {
  const settings = await churchSettings()
  return environmentHost() ? environmentAccount(settings) : settingsAccount(settings)
}

/** Why the environment's account is unusable. It still takes precedence over saved settings. */
export function emailProblem(): string | null {
  if (!environmentHost() || environmentAccount({})) return null
  return 'EMAIL_SERVER_HOST is set on this server without a valid EMAIL_FROM, so email is off and saved settings are not used.'
}

export function warnIncompleteEmail(): void {
  const problem = emailProblem()
  if (problem) console.warn(`[email] ${problem}`)
  // A church's own host is always known on the platform, so this is a self-hosted setting.
  const address = publicAddress('')
  if (!address) console.warn('[email] CORS_ORIGIN is not a public address, so messages have no unsubscribe link.')
  else if (isPrivateAddress(address)) console.warn('[email] CORS_ORIGIN is a private address, so unsubscribe links work only on your own network.')
}

export async function emailSource(): Promise<'environment' | 'settings' | 'none'> {
  return (await mailAccount())?.source ?? 'none'
}

/** True when a send is worth trying: there is an account, or the development log stands in. */
export async function canSendEmail(): Promise<boolean> {
  return process.env.NODE_ENV === 'development' || (await mailAccount()) !== null
}

interface SmtpError {
  code?: string
  originalCode?: string
  command?: string
  responseCode?: number
  message?: string
  response?: string
}

export const MAY_HAVE_ARRIVED = 'may or may not have arrived'

// Enhanced status codes that say the mailbox or its domain does not exist.
const NO_SUCH_MAILBOX = /\b5\.1\.(1|2|3|6|10)\b/

const CERTIFICATE = /CERT|SELF_SIGNED|ALTNAME|certificate/i
// These carry the server's own words, which can mention anything.
const SERVER_ANSWERS = new Set(['EAUTH', 'EENVELOPE', 'EMESSAGE'])
const isCertificate = (error: SmtpError) =>
  !SERVER_ANSWERS.has(error.code ?? '') && CERTIFICATE.test(`${error.originalCode} ${error.message}`)
const isDropped = (error: SmtpError) =>
  (error.code === 'ECONNECTION' || error.code === 'ESOCKET') && !isCertificate(error)

const REASONS: Record<string, string> = {
  EAUTH: 'The mail server refused the username or password.',
  EMESSAGE: 'The mail server refused this message.',
  ETIMEDOUT: 'The mail server did not answer in time.',
  ETLS: 'The mail server would not encrypt the connection, so nothing was sent. Use port 465, or a server that offers STARTTLS.',
}

function failure(error: SmtpError, bodyRequested: boolean): SendResult {
  const code = error.code ?? 'UNKNOWN'
  const status = error.responseCode ?? 0
  const failed = (reason: string, serverDown = true) => ({ sent: false as const, error: reason, serverDown })
  // The server had the message and never said what it did with it.
  if (bodyRequested && status < 400) {
    const reason = `No answer came after the message was sent, so this ${MAY_HAVE_ARRIVED}.`
    return { ...failed(reason, false), mayHaveArrived: true }
  }
  if (isCertificate(error)) {
    return failed("The mail server's security certificate was not accepted, so nothing was sent. Check the server name with your mail provider.")
  }
  if (status >= 400 && status < 500) {
    const oneMessage = error.command === 'RCPT TO' || code === 'EMESSAGE'
    return failed('The mail server could not take this just now. Please try again later.', !oneMessage)
  }
  if (code === 'EENVELOPE') {
    if (error.command === 'MAIL FROM') return failed('The mail server refused the sender address. Check From Email.')
    const refused = status >= 500 && NO_SUCH_MAILBOX.test(error.response ?? '')
    const reason = refused
      ? 'The mail server refused this address.'
      : 'The mail server would not send to this address. If this happens for everyone, check From Email.'
    return { ...failed(reason, false), refused }
  }
  return failed(REASONS[code] ?? 'The mail server could not be reached.', code !== 'EMESSAGE')
}

const quiet = () => {}

/** A pooled transport that keeps one connection. `watch` sees what the server says. */
function createPool(account: Account, watch: (entry: { tnx?: string }, reply: unknown) => void) {
  return nodemailer.createTransport({
    pool: true,
    maxConnections: 1,
    // The pool's own retry cannot tell whether a message had gone.
    maxRequeues: 0,
    host: account.host,
    port: account.port,
    secure: account.port === 465,
    // A password must never cross the network unencrypted.
    requireTLS: Boolean(account.user),
    // Nodemailer waits minutes by default.
    dnsTimeout: 5_000,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    // One limit for every stage. Before the message, the send deadline is shorter.
    socketTimeout: BODY_WAIT_MS,
    auth: account.user ? { user: account.user, pass: account.pass } : undefined,
    transactionLog: true,
    logger: { level: quiet, trace: quiet, debug: watch, info: quiet, warn: quiet, error: quiet, fatal: quiet },
  })
}

/** One connection, reused for every message of a run. */
function openSession(account: Account, answerBy: number) {
  let bodyRequested = false
  let onBodyRequested = () => {}
  // Nodemailer's errors do not say whether the message had gone, its transaction log does.
  const transport = createPool(account, (entry, reply) => {
    if (entry.tnx !== 'server' || !String(reply).startsWith('354')) return
    bodyRequested = true
    onBodyRequested()
  })

  async function attempt(mail: Mail): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    // The timeouts above only measure silence; a server that trickles never trips them.
    const deadline = new Promise<never>((_resolve, reject) => {
      const expireIn = (ms: number) => {
        clearTimeout(timer)
        timer = setTimeout(() => reject(Object.assign(new Error('deadline'), { code: 'ETIMEDOUT' })), ms)
      }
      expireIn(SEND_DEADLINE_MS)
      onBodyRequested = () => expireIn(Math.min(BODY_WAIT_MS, answerBy - Date.now()))
    })
    try {
      await Promise.race([
        transport.sendMail({
          from: account.from,
          replyTo: account.replyTo,
          to: mail.to,
          subject: oneLine(mail.subject),
          text: mail.text,
          // RFC 8058. Prepared, so that the long address is not folded or re-encoded.
          ...(mail.unsubscribeUrl && {
            headers: {
              'List-Unsubscribe': { prepared: true, value: `<${mail.unsubscribeUrl}>` },
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }),
        }),
        deadline,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async function send(mail: Mail, retry = true): Promise<SendResult> {
    bodyRequested = false
    try {
      await attempt(mail)
      return { sent: true }
    } catch (caught) {
      const error = caught as SmtpError
      // Never once the server has asked for the message: it may have kept it.
      if (retry && !bodyRequested && isDropped(error)) return send(mail, false)
      // The code only: nodemailer's messages can carry the address.
      console.error(`[email] Send failed (${error.code ?? 'UNKNOWN'})`)
      return failure(error, bodyRequested)
    }
  }

  return { send, close: () => transport.close() }
}

function notSetUp(mail: Mail): SendResult {
  if (process.env.NODE_ENV === 'development') {
    console.log(`[email:development, not sent]\nTo: ${mail.to}\nSubject: ${mail.subject}\n${mail.text}`)
  }
  return { sent: false, error: EMAIL_NOT_SET_UP, serverDown: true }
}

/**
 * Sends a batch of plain-text emails over one connection. A mail server's failure
 * is returned, never thrown. After a failure that would repeat, or once the time
 * is used up, the rest are reported as failed without another wait.
 */
export async function withMailRun<T>(work: (send: Send) => Promise<T>, budgetMs: number = RUN_BUDGET_MS): Promise<T> {
  const deadline = Date.now() + budgetMs
  let session: ReturnType<typeof openSession> | undefined
  let stopped: SendResult | undefined

  const send: Send = async (mail) => {
    if (stopped) return stopped
    if (Date.now() > deadline) {
      return { sent: false, error: 'The mail server was too slow, so this was not tried.', serverDown: true }
    }
    if (!session) {
      const account = await mailAccount()
      if (!account) return notSetUp(mail)
      session = openSession(account, deadline + ANSWER_GRACE_MS)
    }
    const to = address(mail.to)
    if (!to) return { sent: false, error: 'This is not a valid email address.', serverDown: false, refused: true }
    const result = await session.send({ ...mail, to })
    if (result.sent) return result
    if (result.serverDown) stopped = { ...result, error: `Not tried, because of an earlier failure: ${result.error}` }
    // Its connection is still waiting for the answer, so the next message needs another.
    if (result.mayHaveArrived) {
      session.close()
      session = undefined
    }
    return result
  }

  try {
    return await work(send)
  } finally {
    session?.close()
  }
}

/** Sends one plain-text email. */
export const sendEmail = (mail: Mail): Promise<SendResult> => withMailRun((send) => send(mail))
