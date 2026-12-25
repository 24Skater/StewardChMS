import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import SchedulePeriodPage from './SchedulePeriodPage'
import { usePeriod } from '@/hooks/useSchedules'
import { useMembers } from '@/hooks/useMembers'

let publishResult: unknown
let assignResult: unknown
let notifyResult: unknown
const notify = vi.fn()

vi.mock('@/hooks/useSchedules', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false, isError: false, error: null })
  return {
    usePeriod: vi.fn(),
    useMinistryCalendar: () => ({ data: { id: 'cal1', shareToken: 'tok123' } }),
    useAssignSlot: () => ({ ...mutation(), data: assignResult }),
    useUnassignSlot: mutation,
    usePublishPeriod: () => ({ ...mutation(), data: publishResult }),
    useNotifyPeriod: () => ({ ...mutation(), mutate: notify, data: notifyResult }),
  }
})

vi.mock('@/hooks/useMembers', () => ({
  useMembers: vi.fn(() => ({ data: { members: [] } })),
}))

function renderPage(status: 'draft' | 'published') {
  vi.mocked(usePeriod).mockReturnValue({
    data: {
      id: 'per1',
      year: 2027,
      month: 1,
      status,
      // The detail endpoint sends no slotCount, only the slots themselves
      slots: [
        { id: 's1', slotDate: '2027-01-03T12:00:00.000Z', label: 'Morning', assignment: null },
        { id: 's2', slotDate: '2027-01-10T12:00:00.000Z', label: 'Morning', assignment: null },
      ],
    },
    isLoading: false,
    error: null,
  } as never)

  return render(
    <MemoryRouter initialEntries={['/schedules/cal1/periods/per1']}>
      <Routes>
        <Route path="/schedules/:id/periods/:periodId" element={<SchedulePeriodPage />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('SchedulePeriodPage', () => {
  it('formats the ISO timestamps the API sends', () => {
    renderPage('draft')

    expect(screen.getByText('Sun, Jan 3')).toBeInTheDocument()
    expect(screen.getByText('Sun, Jan 10')).toBeInTheDocument()
    expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument()
  })

  it('counts the slots it received', () => {
    renderPage('draft')

    expect(screen.getByText('2 slots')).toBeInTheDocument()
  })

  it('asks for enough members to fill the pickers', () => {
    renderPage('draft')

    expect(useMembers).toHaveBeenCalledWith({ limit: 500 })
  })

  it('gives a draft pickers, a publish button and a private link', () => {
    renderPage('draft')

    expect(screen.getAllByRole('combobox')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Publish Period' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy Private Link' })).toBeInTheDocument()
  })

  it('shows a published month read-only with a public link', () => {
    renderPage('published')

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Publish Period' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View Calendar' })).toHaveAttribute(
      'href',
      '/kiosk/tok123?month=2027-01'
    )
  })

  it('says when people could not be emailed', () => {
    publishResult = { notifications: { sent: 1, notSent: 2, reason: 'The mail server could not be reached.' } }

    renderPage('published')

    expect(screen.getByRole('alert')).toHaveTextContent(
      '2 people were not emailed. The mail server could not be reached. Please tell them yourself.'
    )
    publishResult = undefined
  })

  it('names who was left out because they turned email off', () => {
    publishResult = { notifications: { sent: 1, notSent: 0, reason: null, optedOut: ['Ann Lee', 'Bo Ray'] } }

    renderPage('published')

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Not emailed because they have turned email off: Ann Lee, Bo Ray. Please tell them yourself.'
    )
    publishResult = undefined
  })
})

describe('people not yet emailed about a published schedule', () => {
  const slotFor = (id: string, slotDate: string, notifiedAt: string | null) => ({
    id,
    slotDate,
    label: '',
    assignment: { memberId: id, notifiedAt, member: { firstName: 'A', lastName: id } },
  })
  const show = (...slots: object[]) => {
    vi.mocked(usePeriod).mockReturnValue({
      data: { id: 'per1', year: 2027, month: 1, status: 'published', today: '2027-01-05', slots },
      isLoading: false,
      error: null,
    } as never)
    render(
      <MemoryRouter initialEntries={['/schedules/cal1/periods/per1']}>
        <Routes>
          <Route path="/schedules/:id/periods/:periodId" element={<SchedulePeriodPage />} />
        </Routes>
      </MemoryRouter>
    )
  }
  const button = () => screen.queryByRole('button', { name: 'Email them now' })

  beforeEach(() => {
    notify.mockReset()
    notifyResult = undefined
    publishResult = undefined
  })

  it('are counted, and can be emailed', async () => {
    show(
      slotFor('a', '2099-01-03T12:00:00.000Z', null),
      slotFor('b', '2099-01-10T12:00:00.000Z', null),
      slotFor('c', '2099-01-17T12:00:00.000Z', '2026-01-01T00:00:00.000Z')
    )
    expect(screen.getByText('2 upcoming notices have not been emailed.')).toBeInTheDocument()
    await userEvent.click(button()!)
    expect(notify).toHaveBeenCalledWith({ calendarId: 'cal1', periodId: 'per1' })
  })

  it('leave out those who cannot be emailed, and name them', () => {
    const unreachable = slotFor('b', '2099-01-10T12:00:00.000Z', null)
    Object.assign(unreachable.assignment, { canBeEmailed: false })
    show(slotFor('a', '2099-01-03T12:00:00.000Z', null), unreachable)
    expect(screen.getByText('1 upcoming notice has not been emailed.')).toBeInTheDocument()
    expect(screen.getByText(/Cannot be emailed: A b\./)).toBeInTheDocument()
  })

  it('offer no button when nobody left can be emailed', () => {
    const unreachable = slotFor('b', '2099-01-10T12:00:00.000Z', null)
    Object.assign(unreachable.assignment, { canBeEmailed: false })
    show(unreachable)
    expect(screen.getByText(/Cannot be emailed: A b\./)).toBeInTheDocument()
    expect(button()).not.toBeInTheDocument()
  })

  it('go by the date where the church is, not where the browser is', () => {
    show(slotFor('a', '2027-01-04T12:00:00.000Z', null), slotFor('b', '2027-01-05T12:00:00.000Z', null))
    expect(screen.getByText('1 upcoming notice has not been emailed.')).toBeInTheDocument()
  })

  it('do not include someone already reminded', () => {
    const reminded = slotFor('a', '2099-01-03T12:00:00.000Z', null)
    Object.assign(reminded.assignment, { reminderSentAt: '2027-01-01T00:00:00.000Z' })
    show(reminded)
    expect(button()).not.toBeInTheDocument()
  })

  it('do not say someone was not emailed when they may have been', () => {
    assignResult = {
      notification: { sent: false, mayHaveArrived: true, reason: 'No answer came, so this may or may not have arrived.' },
    }
    show()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'We cannot tell whether that person was emailed. No answer came, so this may or may not have arrived. Please check with them.'
    )
    assignResult = undefined
  })

  it('do not include dates already past', () => {
    show(slotFor('a', '2020-01-03T12:00:00.000Z', null))
    expect(button()).not.toBeInTheDocument()
  })

  it('are reported after sending', () => {
    notifyResult = { notifications: { sent: 2, notSent: 0, reason: null, unknown: ['Sam Lee'] } }
    show(slotFor('a', '2099-01-03T12:00:00.000Z', '2026-01-01T00:00:00.000Z'))
    expect(screen.getByRole('status')).toHaveTextContent('Emailed 2 notices.')
    expect(screen.getByRole('alert')).toHaveTextContent('We cannot tell whether these people were emailed: Sam Lee.')
  })
})
