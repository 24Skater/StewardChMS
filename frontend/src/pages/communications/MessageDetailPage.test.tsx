import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import MessageDetailPage from './MessageDetailPage'
import { ApiClientError } from '../../lib/api'

const mutate = vi.fn()
let stats = { total: 0, sent: 0, pending: 0, failed: 0, unknown: 0, cannotEmail: 0 }
let resend: object
let recipients: object[] = []
let leftOut: number | undefined

let channel = 'email'
let permissions = ['communications.view', 'communications.send']

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', permissions } }) }))
vi.mock('../../hooks/useCommunications', () => ({
  useMessage: () => ({
    data: { id: 'm1', channel, body: 'Hi', createdAt: '2027-01-03T12:00:00.000Z', unsubscribedLeftOut: leftOut },
    isLoading: false,
  }),
  useMessageStats: () => ({ data: stats }),
  useMessageRecipients: () => ({ data: { recipients, totalPages: 1 }, isLoading: false }),
  useResendMessage: () => resend,
}))

const renderPage = (failed: number, unknown: number, cannotEmail = 0) => {
  stats = { total: 10, sent: 10 - failed, pending: 0, failed, unknown, cannotEmail }
  return render(
    <MemoryRouter initialEntries={['/communications/m1']}>
      <Routes>
        <Route path="/communications/:id" element={<MessageDetailPage />} />
      </Routes>
    </MemoryRouter>
  )
}
const button = () => screen.queryByRole('button', { name: /send again/i })

describe('sending again from a message', () => {
  beforeEach(() => {
    mutate.mockReset()
    channel = 'email'
    permissions = ['communications.view', 'communications.send']
    resend = { mutate, isPending: false, data: undefined, error: null }
  })

  it('offers nothing when everyone got it', () => {
    renderPage(0, 0)
    expect(button()).not.toBeInTheDocument()
  })

  it('says how many did not get it and sends to them by keyboard', async () => {
    renderPage(2, 0)
    expect(screen.getByText('2 people did not get this message.')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    button()!.focus()
    await userEvent.keyboard('{Enter}')
    expect(button()).toHaveTextContent('Send again to 2 people')
    expect(mutate).toHaveBeenCalledWith(false)
  })

  it('leaves unknown results to the sender', async () => {
    renderPage(3, 1)
    expect(screen.getByText('2 people did not get this message.')).toBeInTheDocument()
    expect(screen.getByText('We cannot tell whether 1 person got it.')).toBeInTheDocument()
    expect(button()).toHaveTextContent('Send again to 2 people')
    await userEvent.click(screen.getByRole('checkbox', { name: /they may get it twice/i }))
    expect(button()).toHaveTextContent('Send again to 3 people')
    await userEvent.click(button()!)
    expect(mutate).toHaveBeenCalledWith(true)
  })

  it('marks a recipient who has since unsubscribed', () => {
    const member = { id: 'p1', firstName: 'Ann', lastName: 'Lee', email: 'ann@example.org', phone: null }
    recipients = [{ id: 'r1', member, deliveryStatus: 'sent', unsubscribedAt: '2027-01-04T12:00:00.000Z' }]
    renderPage(0, 0)
    expect(screen.getByText(/Unsubscribed from church-wide email/)).toBeInTheDocument()
    recipients = []
  })

  it('marks a recipient whose address unsubscribed, and says who was left out', () => {
    const member = { id: 'p2', firstName: 'Bo', lastName: 'Lee', email: 'ann@example.org', phone: null }
    recipients = [{ id: 'r2', member, deliveryStatus: 'sent', unsubscribedAt: null, addressUnsubscribed: true }]
    leftOut = 2
    renderPage(0, 0)
    expect(screen.getByText('Address unsubscribed from church-wide email')).toBeInTheDocument()
    expect(screen.getByText('2 chosen people were left out because they unsubscribed.')).toBeInTheDocument()
    recipients = []
    leftOut = undefined
  })

  it('does not count those who cannot be emailed', () => {
    renderPage(3, 0, 2)
    expect(screen.getByText('1 person did not get this message.')).toBeInTheDocument()
    expect(screen.getByText(/2 people cannot be emailed/)).toBeInTheDocument()
    expect(button()).toHaveTextContent('Send again to 1 person')
  })

  it('offers nothing to press when nobody can be emailed', () => {
    renderPage(1, 0, 1)
    expect(screen.getByText(/1 person cannot be emailed/)).toBeInTheDocument()
    expect(button()).not.toBeInTheDocument()
  })

  it('is not offered to someone who may only look', () => {
    permissions = ['communications.view']
    renderPage(2, 0)
    expect(button()).not.toBeInTheDocument()
  })

  it('is not offered on a text message', () => {
    channel = 'sms'
    renderPage(2, 0)
    expect(button()).not.toBeInTheDocument()
  })

  it('waits for the tick when only unknown results are left', () => {
    renderPage(1, 1)
    expect(button()).toBeDisabled()
    expect(screen.queryByText(/did not get this message/)).not.toBeInTheDocument()
  })

  it('says what happened', () => {
    resend = { mutate, isPending: false, data: { sending: 1, unknown: 0 }, error: null }
    renderPage(0, 0)
    expect(screen.getByRole('status')).toHaveTextContent('Sending again to 1 person.')
  })

  it('leaves a subscription refusal to the notice', () => {
    resend = { mutate, isPending: false, data: undefined, error: new ApiClientError(402, { error: 'Read only.' }) }
    renderPage(1, 0)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says why it could not', () => {
    resend = { mutate, isPending: false, data: undefined, error: new Error('Email is not set up.') }
    renderPage(1, 0)
    expect(screen.getByRole('alert')).toHaveTextContent('Email is not set up.')
  })
})
