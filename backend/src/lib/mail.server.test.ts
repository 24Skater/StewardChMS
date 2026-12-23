/** The real nodemailer against sockets on this machine. No container is needed. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import net from 'node:net'

vi.mock('./prisma.js', () => ({ default: { setting: { findMany: vi.fn(async () => []) } } }))
const { sendEmail } = await import('./mail.js')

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
