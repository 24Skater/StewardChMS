import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import FundsPage from './accounting/FundsPage'

const sources = import.meta.glob('../**/*.tsx', { query: '?raw', import: 'default', eager: true })

const fund = { id: 'f', name: 'Roof', description: null, isRestricted: false }

/** Reads succeed; every write gets `status`. */
const serve = (status: number, error: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'GET'
        ? new Response(JSON.stringify({ funds: [fund] }))
        : new Response(JSON.stringify({ error }), { status })
    )
  )

const renderFunds = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FundsPage />
    </QueryClientProvider>
  )

async function saveNewFund() {
  const user = userEvent.setup()
  renderFunds()
  await user.click(screen.getByRole('button', { name: 'Add Fund' }))
  await user.type(screen.getByRole('dialog').querySelector('input')!, 'Van')
  await user.click(screen.getByRole('button', { name: 'Create' }))
}

beforeEach(() => {
  vi.stubGlobal('alert', vi.fn())
  // jsdom has none, and the form's checkbox measures itself
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => vi.unstubAllGlobals())

describe('errors are shown in the page', () => {
  it('has no browser alert anywhere', () => {
    const offenders = Object.entries(sources)
      .filter(([path, text]) => !path.includes('.test.') && /\balert\(/.test(text as string))
      .map(([path]) => path)

    expect(offenders).toEqual([])
  })

  it('says a save failed, inside the form', async () => {
    serve(500, 'Failed to create fund')
    await saveNewFund()

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the fund.')
    expect(screen.getByRole('dialog')).toContainElement(screen.getByRole('alert'))
    expect(window.alert).not.toHaveBeenCalled()
  })

  it('says why a delete was refused', async () => {
    serve(409, 'Cannot delete fund with existing donations, pledges, or expenses')
    vi.stubGlobal('confirm', () => true)
    renderFunds()
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('existing donations')
  })

  it('leaves a subscription refusal to the notice', async () => {
    serve(402, 'Nothing can be changed.')
    await saveNewFund()
    await new Promise((done) => setTimeout(done, 50))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
