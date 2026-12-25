/** The real nodemailer against sockets on this machine. No container is needed. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import net from 'node:net'

vi.mock('./prisma.js', () => ({ default: { setting: { findMany: vi.fn(async () => []) } } }))
const { sendEmail, withMailRun } = await import('./mail.js')

const saved = { ...process.env }
afterEach(() => {
  process.env = { ...saved }
})

const useServer = (port: number) =>
  Object.assign(process.env, {
    EMAIL_SERVER_HOST: '127.0.0.1',
    EMAIL_SERVER_PORT: String(port),
    EMAIL_FROM: 'no-reply@example.net',
  })
const mail = { to: 'ann@example.org', subject: 'Hello', text: 'Body' }
const listen = (server: net.Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)))

describe('a real SMTP conversation', () => {
  it('fails at once when nothing is listening', async () => {
    const server = net.createServer()
    const port = await listen(server)
    server.close()
    useServer(port)
    expect(await sendEmail(mail)).toMatchObject({ sent: false, serverDown: true })
  })

  it('gives up on a server that accepts and then says nothing', async () => {
    const sockets: net.Socket[] = []
    const server = net.createServer((socket) => sockets.push(socket))
    useServer(await listen(server))
    const started = Date.now()
    expect(await sendEmail(mail)).toMatchObject({ sent: false, serverDown: true })
    expect(Date.now() - started).toBeLessThan(8000)
    sockets.forEach((socket) => socket.destroy())
    server.close()
  }, 12_000)

  // Optional: run a mail catcher and set MAILPIT_SMTP_PORT and MAILPIT_URL.
  it.skipIf(!process.env.MAILPIT_URL)('delivers to a mail catcher', async () => {
    useServer(Number(process.env.MAILPIT_SMTP_PORT))
    const subject = `Integration ${Date.now()}`
    expect(await sendEmail({ ...mail, subject })).toEqual({ sent: true })
    const response = await fetch(`${process.env.MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`)
    const found = (await response.json()) as { messages: { To: { Address: string }[] }[] }
    expect(found.messages).toHaveLength(1)
    expect(found.messages[0].To.map((t) => t.Address)).toEqual([mail.to])
  })
})

/**
 * A scripted mail server, so a connection can be dropped at an exact step.
 * `drop` closes the socket when the given command arrives; 'BODY' is the end of a message.
 */
interface Script {
  rcpt?: string
  drop?: (connection: number, step: 'RCPT' | 'BODY') => boolean
  /** How long the server takes to answer the end of a message. */
  bodyDelayMs?: number
  hangUpBeforeGreeting?: boolean
}

async function fakeServer(script: Script = {}) {
  const seen = { connections: 0, commands: [] as string[], messages: 0, body: [] as string[] }
  const server = net.createServer((socket) => {
    const connection = ++seen.connections
    if (script.hangUpBeforeGreeting) return void socket.end()
    let inBody = false
    let buffer = ''
    const reply = (line: string) => socket.write(`${line}\r\n`)
    const dropped = (step: 'RCPT' | 'BODY') => {
      if (!script.drop?.(connection, step)) return false
      socket.destroy()
      return true
    }
    const onLine = (line: string) => {
      if (inBody) {
        if (line !== '.') return void seen.body.push(line)
        inBody = false
        seen.messages += 1
        if (!dropped('BODY')) setTimeout(() => reply('250 queued'), script.bodyDelayMs ?? 0)
        return
      }
      seen.commands.push(line)
      const verb = line.split(' ')[0].toUpperCase()
      if (verb === 'EHLO') reply('250-fake\r\n250 AUTH PLAIN LOGIN')
      else if (verb === 'RCPT') {
        if (!dropped('RCPT')) reply(script.rcpt ?? '250 ok')
      } else if (verb === 'DATA') {
        inBody = true
        reply('354 go ahead')
      } else if (verb === 'STARTTLS') reply('502 not supported')
      else if (verb === 'QUIT') socket.end('221 bye\r\n')
      else reply('250 ok')
    }
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      const lines = buffer.split('\r\n')
      buffer = lines.pop()!
      lines.forEach(onLine)
    })
    reply('220 fake')
  })
  useServer(await listen(server))
  return { seen, close: () => server.close() }
}

const three = () => withMailRun(async (send) => [await send(mail), await send(mail), await send(mail)])

describe('a password needs encryption', () => {
  it('is never sent to a server that offers no STARTTLS', async () => {
    const fake = await fakeServer()
    Object.assign(process.env, { EMAIL_SERVER_USER: 'office', EMAIL_SERVER_PASSWORD: 'secret' })
    const result = await sendEmail(mail)
    expect(result).toMatchObject({ sent: false, serverDown: true, error: expect.stringContaining('encrypt') })
    expect(fake.seen.commands.filter((c) => /^(AUTH|MAIL)/i.test(c))).toEqual([])
    expect(fake.seen.messages).toBe(0)
    fake.close()
  })

  it('is not asked of a relay without sign-in', async () => {
    const fake = await fakeServer()
    expect(await sendEmail(mail)).toEqual({ sent: true })
    expect(fake.seen.messages).toBe(1)
    fake.close()
  })
})

describe('the unsubscribe headers', () => {
  it('go out as written, with the address neither folded nor encoded', async () => {
    const fake = await fakeServer()
    const unsubscribeUrl = `https://church.example.org/public/unsubscribe/${'a1.'.repeat(30)}`
    expect(await sendEmail({ ...mail, unsubscribeUrl })).toEqual({ sent: true })
    expect(fake.seen.body).toContain(`List-Unsubscribe: <${unsubscribeUrl}>`)
    expect(fake.seen.body).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click')
    fake.close()
  })
})

describe('a batch over one connection', () => {
  it('uses one connection for several messages', async () => {
    const fake = await fakeServer()
    expect((await three()).every((r) => r.sent)).toBe(true)
    expect(fake.seen).toMatchObject({ connections: 1, messages: 3 })
    fake.close()
  })

  it('tries once more when the connection drops before the message went', async () => {
    let drops = 0
    const fake = await fakeServer({ drop: (_c, step) => step === 'RCPT' && ++drops === 2 })
    expect((await three()).every((r) => r.sent)).toBe(true)
    expect(fake.seen).toMatchObject({ connections: 2, messages: 3 })
    fake.close()
  })

  it('never sends again a message the server may have taken, and carries on', async () => {
    let bodies = 0
    const fake = await fakeServer({ drop: (_c, step) => step === 'BODY' && ++bodies === 2 })
    const results = await three()
    expect(results.map((r) => r.sent)).toEqual([true, false, true])
    expect(results[1]).toMatchObject({ mayHaveArrived: true, error: expect.stringContaining('may or may not have arrived') })
    expect(fake.seen.messages).toBe(3)
    fake.close()
  })

  it('gives up after the second drop', async () => {
    const fake = await fakeServer({ drop: (_c, step) => step === 'RCPT' })
    expect((await three()).map((r) => r.sent)).toEqual([false, false, false])
    expect(fake.seen.connections).toBe(2)
    fake.close()
  })

  it('waits for a server that takes its time after the message', async () => {
    const fake = await fakeServer({ bodyDelayMs: 11_000 })
    expect(await sendEmail(mail)).toEqual({ sent: true })
    expect(fake.seen.messages).toBe(1)
    fake.close()
  }, 20_000)

  it('retries itself only: nodemailer does not requeue', async () => {
    const fake = await fakeServer({ hangUpBeforeGreeting: true })
    expect(await sendEmail(mail)).toMatchObject({ sent: false, serverDown: true })
    expect(fake.seen.connections).toBe(2)
    fake.close()
  })

  it.each([
    ['550 5.1.1 no such user', true],
    ['553 5.7.1 Sender address rejected: not owned by user', false],
    ['550 refused', false],
    ['450 4.2.0 try later', false],
  ])('marks an address refused only for good: %s', async (rcpt, refused) => {
    const fake = await fakeServer({ rcpt })
    const result = await sendEmail(mail)
    expect(result).toMatchObject({ sent: false, serverDown: false })
    expect(Boolean(!result.sent && result.refused)).toBe(refused)
    fake.close()
  })
})
