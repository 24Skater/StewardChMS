import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import SchedulePreviewPage from './SchedulePreviewPage'
import { useMinistryCalendar, usePeriod } from '@/hooks/useSchedules'

vi.mock('@/hooks/useSchedules', () => ({
  useMinistryCalendar: vi.fn(),
  usePeriod: vi.fn(),
}))

function mockData(status: 'draft' | 'published') {
  vi.mocked(useMinistryCalendar).mockReturnValue({ data: { name: 'Worship Leaders' } } as never)
  vi.mocked(usePeriod).mockReturnValue({
    data: {
      year: 2027,
      month: 1,
      status,
      slots: [
        {
          slotDate: '2027-01-03T12:00:00.000Z',
          label: 'Morning',
          assignment: { member: { firstName: 'Ana', lastName: 'Santiago' } },
        },
        { slotDate: '2027-01-17T12:00:00.000Z', label: 'Morning', assignment: null },
      ],
    },
  } as never)
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/schedules/cal1/periods/per1/preview']}>
      <Routes>
        <Route path="/schedules/:id/periods/:periodId/preview" element={<SchedulePreviewPage />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('SchedulePreviewPage', () => {
  beforeEach(() => {
    vi.mocked(useMinistryCalendar).mockReset()
    vi.mocked(usePeriod).mockReset()
  })

  it('shows a draft month with full names and open slots', () => {
    mockData('draft')
    renderPage()

    expect(screen.getByText(/Private draft preview/)).toBeInTheDocument()
    expect(screen.getByText('January 2027')).toBeInTheDocument()
    expect(screen.getByText('Ana Santiago')).toBeInTheDocument()
    expect(screen.getByText('TBD')).toBeInTheDocument()
  })

  it('does not claim to auto-refresh', () => {
    mockData('draft')
    renderPage()

    expect(screen.queryByText(/Auto-refreshes/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Updated/)).not.toBeInTheDocument()
  })

  it('says so when the month has since been published', () => {
    mockData('published')
    renderPage()

    expect(screen.getByText(/This month is published/)).toBeInTheDocument()
  })

  it('links back to the schedule', () => {
    mockData('draft')
    renderPage()

    expect(screen.getByRole('link', { name: 'Back to schedule' })).toHaveAttribute(
      'href',
      '/schedules/cal1/periods/per1'
    )
  })

  it('reports a load failure', () => {
    vi.mocked(useMinistryCalendar).mockReturnValue({ data: undefined } as never)
    vi.mocked(usePeriod).mockReturnValue({ data: undefined, error: new Error('nope') } as never)
    renderPage()

    expect(screen.getByText('Error loading calendar')).toBeInTheDocument()
  })
})
