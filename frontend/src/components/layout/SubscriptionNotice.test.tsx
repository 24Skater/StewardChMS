import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiRequest } from '@/lib/api'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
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

const renderNotice = () => render(<WriteRefusedNotice />, { wrapper: MemoryRouter })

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
    renderNotice()

    await act(async () => {
      await apiRequest('/funds', { method: 'POST', body: {} }).catch(() => {})
    })

    expect(screen.getByRole('alertdialog')).toHaveTextContent('Nothing can be changed.')
  })

  it('announces the neutral refusal an anonymous visitor gets, with no billing link', async () => {
    respond(402, { error: 'This is not available right now.', code: 'not_available' })
    renderNotice()

    await act(async () => {
      await apiRequest('/online-giving/create-payment-intent', { method: 'POST' }).catch(() => {})
    })

    expect(screen.getByRole('alertdialog')).toHaveTextContent('This is not available right now.')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('stays usable over a modal dialog, which disables the rest of the app', async () => {
    respond(402, { error: 'Nothing can be changed.', code: 'subscription_read_only' })
    const { container } = renderNotice()

    await act(async () => {
      await apiRequest('/funds', { method: 'POST', body: {} }).catch(() => {})
    })

    const notice = screen.getByRole('alertdialog')
    expect(container).not.toContainElement(notice)
    expect(notice).toHaveClass('pointer-events-auto')
  })

  it('ignores other errors', async () => {
    respond(500, { error: 'Boom' })
    renderNotice()

    await act(async () => {
      await apiRequest('/funds').catch(() => {})
    })

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})

describe('dismissing the notice over a form dialog', () => {
  const save = () => apiRequest('/funds', { method: 'POST', body: {} }).catch(() => {})

  async function openFormAndSave() {
    respond(402, { error: 'Nothing can be changed.', code: 'subscription_read_only' })
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <WriteRefusedNotice />
        <Dialog>
          <DialogTrigger>Add fund</DialogTrigger>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>New fund</DialogTitle>
            <input aria-label="Name" />
            <button onClick={save}>Save</button>
          </DialogContent>
        </Dialog>
      </MemoryRouter>
    )
    await user.click(screen.getByRole('button', { name: 'Add fund' }))
    await user.type(screen.getByLabelText('Name'), 'Roof')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('alertdialog')
    return user
  }

  const expectFormKept = () => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'New fund' })).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Roof')
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus()
  }

  it('takes focus and is announced with its message', async () => {
    await openFormAndSave()

    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(/nothing can be changed/i)
  })

  it('by clicking the button', async () => {
    const user = await openFormAndSave()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expectFormKept()
  })

  it('by tapping the button on a touch screen', async () => {
    const user = await openFormAndSave()
    await user.pointer({ keys: '[TouchA]', target: screen.getByRole('button', { name: 'Dismiss' }) })
    await act(() => new Promise((done) => setTimeout(done, 20)))
    expectFormKept()
  })

  it('by pressing Escape', async () => {
    const user = await openFormAndSave()
    await user.keyboard('{Escape}')
    expectFormKept()
  })

  it('by pressing Enter on the button', async () => {
    const user = await openFormAndSave()
    await user.keyboard('{Enter}')
    expectFormKept()
  })
})
