import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'

const sendMail = vi.fn()
const createTransport = vi.fn((_options: unknown) => ({ sendMail, close: vi.fn() }))
vi.mock('nodemailer', () => ({ default: { createTransport: (o: unknown) => createTransport(o) } }))

let rows: { category: string; key: string; value: unknown }[] = []
vi.mock('./prisma.js', () => ({ default: { setting: { findMany: vi.fn(async () => rows) } } }))

const { EMAIL_NOT_SET_UP, emailSource, emailProblem, sendEmail, withMailRun, warnIncompleteEmail } = await import('./mail.js')
const { default: prisma } = await import('./prisma.js')
const { runInOrg } = await import('./org-context.js')

const church = <T>(fn: () => Promise<T>) => runInOrg({ orgId: 'org-a', slug: 'grace' }, fn)
const settings = (email: Record<string, unknown>, name = 'Grace Church') => [
  ...Object.entries(email).map(([key, value]) => ({ category: 'email', key, value })),
  { category: 'church', key: 'name', value: name },
]
const mail = { to: 'ann@example.org', subject: 'Hello', text: 'A private line' }
const options = () => createTransport.mock.calls[0][0] as Record<string, unknown>
const message = () => sendMail.mock.calls[0][0]

const saved = { ...process.env }
let log: ReturnType<typeof vi.spyOn>
let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith('EMAIL_')) delete process.env[key]
  delete process.env.PLATFORM_ROOT_DOMAIN
  process.env.NODE_ENV = 'production'
  rows = []
  sendMail.mockReset().mockResolvedValue({})
  createTransport.mockClear()
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.env = { ...saved }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const logged = () => JSON.stringify([...log.mock.calls, ...errorLog.mock.calls])

describe('which mail account is used', () => {
  it('says email is not set up, and sends nothing', async () => {
    const result = await church(() => sendEmail(mail))
    expect(result).toMatchObject({ sent: false, error: EMAIL_NOT_SET_UP })
    expect(createTransport).not.toHaveBeenCalled()
    expect(await church(emailSource)).toBe('none')
  })

  it("uses the church's saved SMTP settings", async () => {
    rows = settings({ provider: 'smtp', smtp_host: 'mail.example.org', smtp_port: 465, smtp_user: 'u', smtp_password: 'p', from_email: 'office@example.org', from_name: 'Grace Office' })
    expect(await church(() => sendEmail(mail))).toEqual({ sent: true })
    expect(options()).toMatchObject({ host: 'mail.example.org', port: 465, secure: true, auth: { user: 'u', pass: 'p' } })
    expect(message().from).toEqual({ name: 'Grace Office', address: 'office@example.org' })
    expect(await church(emailSource)).toBe('settings')
  })

  it('sends SendGrid through its SMTP server', async () => {
    rows = settings({ provider: 'sendgrid', sendgrid_api_key: 'SG.key', from_email: 'office@example.org' })
    await church(() => sendEmail(mail))
    expect(options()).toMatchObject({ host: 'smtp.sendgrid.net', port: 587, secure: false, auth: { user: 'apikey', pass: 'SG.key' } })
    expect(message().from).toEqual({ name: 'Grace Church', address: 'office@example.org' })
  })

  it("lets the environment win, with the church as sender name and its address as reply-to", async () => {
    Object.assign(process.env, { EMAIL_SERVER_HOST: 'platform.example.net', EMAIL_SERVER_USER: 'platform', EMAIL_SERVER_PASSWORD: 'secret', EMAIL_FROM: 'Steward <no-reply@example.net>' })
    rows = settings({ provider: 'smtp', smtp_host: 'church.example.org', from_email: 'office@example.org' })
    await church(() => sendEmail(mail))
    expect(options()).toMatchObject({ host: 'platform.example.net', port: 587 })
    expect(message().from).toEqual({ name: 'Grace Church', address: 'no-reply@example.net' })
    expect(message().replyTo).toBe('office@example.org')
    expect(await church(emailSource)).toBe('environment')
  })

  it("never connects a hosted install to a server a church typed in", async () => {
    process.env.PLATFORM_ROOT_DOMAIN = 'example.test'
    rows = settings({ provider: 'smtp', smtp_host: '10.0.0.5', from_email: 'office@example.org' })
    expect(await church(() => sendEmail(mail))).toMatchObject({ sent: false, error: EMAIL_NOT_SET_UP })
    expect(createTransport).not.toHaveBeenCalled()
  })
})

describe('what can be put into a message', () => {
  beforeEach(() => {
    Object.assign(process.env, { EMAIL_SERVER_HOST: 'mail.example.net', EMAIL_FROM: 'no-reply@example.net' })
  })

  it.each(['a@example.org, b@example.org', 'a@example.org\r\nBcc: b@example.org', 'Ann <a@example.org>', 'not-an-address'])(
    'refuses the recipient %j',
    async (to) => {
      expect(await church(() => sendEmail({ ...mail, to }))).toMatchObject({ sent: false, serverDown: false })
      expect(sendMail).not.toHaveBeenCalled()
    }
  )

  it('keeps names and subjects on one line, and sends plain text only', async () => {
    rows = settings({}, 'Grace\r\nBcc: x@example.org')
    await church(() => sendEmail({ ...mail, subject: 'Hi\r\nBcc: x@example.org' }))
    expect(message().subject).toBe('Hi Bcc: x@example.org')
    expect(message().from.name).toBe('Grace Bcc: x@example.org')
    expect(message().html).toBeUndefined()
  })
})

describe('when the mail server fails', () => {
  beforeEach(() => {
    Object.assign(process.env, { EMAIL_SERVER_HOST: 'mail.example.net', EMAIL_FROM: 'no-reply@example.net' })
  })

  it.each([
    ['EAUTH', true],
    ['ECONNECTION', true],
    ['EENVELOPE', false],
  ])('reports %s without logging the address or the text', async (code, serverDown) => {
    sendMail.mockRejectedValue(Object.assign(new Error(`failed for ${mail.to}`), { code }))
    const result = await church(() => sendEmail(mail))
    expect(result).toMatchObject({ sent: false, serverDown })
    expect(JSON.stringify(result)).not.toContain(mail.to)
    expect(logged()).toContain(code)
    expect(logged()).not.toContain(mail.to)
    expect(logged()).not.toContain(mail.text)
  })

  it('gives up on a send that never finishes', async () => {
    vi.useFakeTimers()
    sendMail.mockReturnValue(new Promise(() => {}))
    const result = church(() => sendEmail(mail))
    await vi.advanceTimersByTimeAsync(45_000)
    const settled = await result
    expect(settled).toMatchObject({ sent: false, serverDown: true })
    expect(settled).not.toHaveProperty('mayHaveArrived', true)
  })

  it('tries a dropped connection once more, then stops trying', async () => {
    sendMail.mockRejectedValue(Object.assign(new Error('down'), { code: 'ECONNECTION' }))
    const results = await church(() => withMailRun(async (send) => [await send(mail), await send(mail)]))
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(results[1]).toMatchObject({ sent: false, error: expect.stringContaining('Not tried') })
  })

  /** A server that asks for the message and then says nothing. */
  const silentAfterBody = () => {
    const { logger } = createTransport.mock.calls.at(-1)![0] as { logger: { debug: (e: object, m: string) => void } }
    logger.debug({ tnx: 'server' }, '354 go ahead')
    return new Promise(() => {})
  }

  it('says a message the server has may have arrived, and still tries the next', async () => {
    vi.useFakeTimers()
    sendMail.mockImplementationOnce(silentAfterBody)
    const results = church(() => withMailRun(async (send) => [await send(mail), await send(mail)], Infinity))
    await vi.advanceTimersByTimeAsync(60_000)
    const [first, second] = await results
    expect(first).toMatchObject({ sent: false, serverDown: false, mayHaveArrived: true, error: expect.stringContaining('may or may not have arrived') })
    expect(second).toEqual({ sent: true })
  })

  it.each([
    { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, message: '<concert@x.test> refused' },
    { code: 'EMESSAGE', message: 'rejected: certificate spam' },
    { code: 'EAUTH', message: 'no certificate of authority' },
  ])('does not take the word cert in a refusal ($code) for a certificate error', async (failure) => {
    sendMail.mockRejectedValue(Object.assign(new Error(failure.message), failure))
    const result = await church(() => sendEmail(mail))
    expect(!result.sent && result.error).not.toContain('certificate')
  })

  it.each([
    { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 451 },
    { code: 'ECONNECTION', command: 'CONN', responseCode: 421 },
    { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 450 },
  ])('asks to try again later after a temporary $responseCode at $command', async (failure) => {
    sendMail.mockRejectedValue(Object.assign(new Error('busy'), failure))
    const result = await church(() => sendEmail(mail))
    expect(result).toMatchObject({ sent: false, error: expect.stringContaining('try again later') })
    expect(!result.sent && result.error).not.toContain('From Email')
  })

  it.each([
    ['a refused password', { code: 'EAUTH' }, 1],
    ['a refused sender', { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 550 }, 1],
    ['one refused message', { code: 'EMESSAGE' }, 2],
    ['one refused address', { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }, 2],
  ])('after %s makes %s attempts for two messages', async (_what, failure, attempts) => {
    sendMail.mockRejectedValue(Object.assign(new Error('no'), failure))
    await church(() => withMailRun(async (send) => [await send(mail), await send(mail)]))
    expect(sendMail).toHaveBeenCalledTimes(attempts)
  })

  it.each([
    { code: 'ETLS', originalCode: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' },
    { code: 'ESOCKET', originalCode: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'Hostname does not match' },
    { code: 'ESOCKET', originalCode: 'CERT_HAS_EXPIRED', message: 'certificate has expired' },
  ])('says so when the certificate is refused ($originalCode)', async (failure) => {
    sendMail.mockRejectedValue(Object.assign(new Error(failure.message), failure))
    const result = await church(() => sendEmail(mail))
    expect(result).toMatchObject({ sent: false, serverDown: true, error: expect.stringContaining('certificate') })
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  it('stops when a run has used up its time', async () => {
    vi.useFakeTimers()
    const result = await church(() =>
      withMailRun(async (send) => {
        vi.advanceTimersByTime(1001)
        return send(mail)
      }, 1000)
    )
    expect(result).toMatchObject({ sent: false })
    expect(sendMail).not.toHaveBeenCalled()
  })
})

describe('an environment that turns email off', () => {
  const valid = { provider: 'smtp', smtp_host: 'mail.example.org', from_email: 'office@example.org' }

  it('is what the demo example file does', async () => {
    const file = readFileSync(new URL('../../../docker.env.demo.example', import.meta.url), 'utf8')
    for (const [, key, value] of file.matchAll(/^(EMAIL_[A-Z_]+)=(.*?)\r?$/gm)) process.env[key] = value
    rows = settings(valid)
    expect(await church(() => sendEmail(mail))).toMatchObject({ sent: false, error: EMAIL_NOT_SET_UP })
    expect(createTransport).not.toHaveBeenCalled()
  })

  it('is reported when EMAIL_FROM is missing, at startup too', async () => {
    rows = settings(valid)
    expect(emailProblem()).toBeNull()
    process.env.EMAIL_SERVER_HOST = 'mail.example.net'
    expect(emailProblem()).toContain('EMAIL_FROM')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    warnIncompleteEmail()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EMAIL_FROM'))
  })

  it('reads only the email and church settings', async () => {
    await church(emailSource)
    expect(prisma.setting.findMany).toHaveBeenLastCalledWith({ where: { category: { in: ['email', 'church'] } } })
  })
})

describe('the development log', () => {
  it('shows the message in development, and still does not call it sent', async () => {
    process.env.NODE_ENV = 'development'
    expect(await church(() => sendEmail(mail))).toMatchObject({ sent: false })
    expect(logged()).toContain(mail.text)
  })

  it.each(['production', ''])('writes no message when NODE_ENV is %j', async (nodeEnv) => {
    process.env.NODE_ENV = nodeEnv
    await church(() => sendEmail(mail))
    expect(logged()).not.toContain(mail.text)
    expect(logged()).not.toContain(mail.to)
  })
})
