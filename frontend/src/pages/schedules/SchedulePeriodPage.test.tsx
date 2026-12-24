import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import SchedulePeriodPage from './SchedulePeriodPage'
import { usePeriod } from '@/hooks/useSchedules'
import { useMembers } from '@/hooks/useMembers'

let publishResult: unknown

vi.mock('@/hooks/useSchedules', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false, isError: false, error: null })
  return {
    usePeriod: vi.fn(),
    useMinistryCalendar: () => ({ data: { id: 'cal1', shareToken: 'tok123' } }),
    useAssignSlot: mutation,
    useUnassignSlot: mutation,
    usePublishPeriod: () => ({ ...mutation(), data: publishResult }),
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
