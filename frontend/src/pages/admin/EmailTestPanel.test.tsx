import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import EmailTestPanel from './EmailTestPanel'
import { ApiClientError, apiRequest } from '@/lib/api'

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  apiRequest: vi.fn(),
}))

const answer = (status: object, test: () => Promise<unknown>) =>
  vi.mocked(apiRequest).mockImplementation(((path: string) =>
    path.endsWith('/status') ? Promise.resolve(status) : test()) as typeof apiRequest)

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EmailTestPanel />
    </QueryClientProvider>
  )
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Send a test email to me' }))

describe('EmailTestPanel', () => {
  beforeEach(() => {
    vi.mocked(apiRequest).mockReset()
  })

  it('says nothing is sent when email is not set up', async () => {
    answer({ source: 'none', hosted: false }, async () => ({}))
    show()
    expect(await screen.findByText(/Email is not set up/)).toBeTruthy()
  })

  it('says where the test went', async () => {
    answer({ source: 'settings', hosted: false }, async () => ({ sentTo: 'me@example.com' }))
    show()
    press()
    expect(await screen.findByText(/sent to me@example\.com/)).toBeTruthy()
  })

  it('shows why the test failed', async () => {
    answer({ source: 'environment', hosted: false }, async () => {
      throw new ApiClientError(502, { error: 'The mail server could not be reached.' })
    })
    show()
    press()
    expect(await screen.findByText('The mail server could not be reached.')).toBeTruthy()
  })
})
