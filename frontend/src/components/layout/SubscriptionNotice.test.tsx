import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiRequest } from '@/lib/api'
import { ReadOnlyBanner, WriteRefusedNotice } from './SubscriptionNotice'

const respond = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })))

const renderBanner = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReadOnlyBanner />
    </QueryClientProvider>
  )

afterEach(() => vi.unstubAllGlobals())

describe('ReadOnlyBanner', () => {
  it('says the church is read-only and links to billing', async () => {
    respond(200, { readOnly: { billingUrl: 'https://console.example.org/dashboard' } })
    renderBanner()

    expect(await screen.findByRole('status')).toHaveTextContent(/read-only/i)
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      'https://console.example.org/dashboard'
    )
  })

  it('shows nothing otherwise', async () => {
    respond(200, { id: 'u' })
    renderBanner()
    await act(async () => {})

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

describe('WriteRefusedNotice', () => {
  it('announces the message of a refused write', async () => {
    respond(402, { error: 'Nothing can be changed.', code: 'subscription_read_only' })
    render(<WriteRefusedNotice />)

    await act(async () => {
      await apiRequest('/funds', { method: 'POST', body: {} }).catch(() => {})
    })

    expect(screen.getByRole('alert')).toHaveTextContent('Nothing can be changed.')
  })

  it('ignores other errors', async () => {
    respond(500, { error: 'Boom' })
    render(<WriteRefusedNotice />)

    await act(async () => {
      await apiRequest('/funds').catch(() => {})
    })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
