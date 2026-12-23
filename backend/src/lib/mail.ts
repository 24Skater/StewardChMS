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
import { rootDomain } from './platform-domain.js'

export const EMAIL_NOT_SET_UP =
  'Email is not set up, so nothing was sent. An administrator can set it up in Admin Settings, under Email.'

export const SMS_UNAVAILABLE =
  'Text messages are not available because this app has no text message service. Use email instead.'

export interface Mail {
  to: string
  subject: string
  text: string
}

/** `serverDown` means the next message would fail the same way. */
export type SendResult = { sent: true } | { sent: false; error: string; serverDown: boolean }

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
// Keeps a request that emails many people inside nginx's 60 seconds.
const RUN_BUDGET_MS = 30_000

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

async function mailAccount(): Promise<Account | null> {
  const settings = await churchSettings()
  return process.env.EMAIL_SERVER_HOST?.trim() ? environmentAccount(settings) : settingsAccount(settings)
}

export async function emailSource(): Promise<'environment' | 'settings' | 'none'> {
  return (await mailAccount())?.source ?? 'none'
}

/** True when a send is worth trying: there is an account, or the development log stands in. */
export async function canSendEmail(): Promise<boolean> {
  return process.env.NODE_ENV === 'development' || (await mailAccount()) !== null
}

function failure(code: string): SendResult {
  const reasons: Record<string, string> = {
    EAUTH: 'The mail server refused the username or password.',
    EENVELOPE: 'The mail server refused the sender or this address.',
    EMESSAGE: 'The mail server refused this message.',
    ETIMEDOUT: 'The mail server did not answer in time.',
  }
  return {
    sent: false,
    error: reasons[code] ?? 'The mail server could not be reached.',
    serverDown: code !== 'EENVELOPE' && code !== 'EMESSAGE',
  }
}

async function deliver(account: Account, mail: Mail & { to: string }): Promise<void> {
  const transport = nodemailer.createTransport({
    host: account.host,
    port: account.port,
    secure: account.port === 465,
    // Nodemailer waits minutes by default.
    dnsTimeout: 5_000,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
    auth: account.user ? { user: account.user, pass: account.pass } : undefined,
  })
  let timer: NodeJS.Timeout | undefined
  // The timeouts above only measure silence; a server that trickles never trips them.
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('deadline'), { code: 'ETIMEDOUT' })), SEND_DEADLINE_MS)
  })
  try {
    await Promise.race([
      transport.sendMail({
        from: account.from,
        replyTo: account.replyTo,
        to: mail.to,
        subject: oneLine(mail.subject),
        text: mail.text,
      }),
      deadline,
    ])
  } finally {
    clearTimeout(timer)
    transport.close()
  }
}

/** Sends one plain-text email. A mail server's failure is returned, never thrown. */
export async function sendEmail(mail: Mail): Promise<SendResult> {
  const account = await mailAccount()
  if (!account) {
    if (process.env.NODE_ENV === 'development') {
      console.log(`[email:development, not sent]\nTo: ${mail.to}\nSubject: ${mail.subject}\n${mail.text}`)
    }
    return { sent: false, error: EMAIL_NOT_SET_UP, serverDown: true }
  }
  const to = address(mail.to)
  if (!to) return { sent: false, error: 'This is not a valid email address.', serverDown: false }
  try {
    await deliver(account, { ...mail, to })
    return { sent: true }
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'UNKNOWN'
    // The code only: nodemailer's messages can carry the address.
    console.error(`[email] Send failed (${code})`)
    return failure(code)
  }
}

/**
 * A sender for one batch. After a failure that would repeat, or once the time is
 * used up, the rest are reported as failed without another wait.
 */
export function createMailRun(budgetMs: number = RUN_BUDGET_MS): (mail: Mail) => Promise<SendResult> {
  const deadline = Date.now() + budgetMs
  let stopped: SendResult | null = null
  return async (mail) => {
    if (stopped) return stopped
    if (Date.now() > deadline) {
      return { sent: false, error: 'The mail server was too slow, so this was not tried.', serverDown: true }
    }
    const result = await sendEmail(mail)
    if (!result.sent && result.serverDown) stopped = result
    return result
  }
}
