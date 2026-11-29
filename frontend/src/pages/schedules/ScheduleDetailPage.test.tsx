import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ScheduleDetailPage from './ScheduleDetailPage'

vi.mock('@/hooks/useSchedules', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false })
  return {
    useMinistryCalendar: () => ({
      data: {
        id: 'cal1',
        name: 'Worship Leaders',
        shareToken: 'tok123',
        serviceDayOfWeek: 0,
        reminderDaysBeforeSlot: 2,
        description: null,
        ministry: { id: 'm1', name: 'Worship' },
        rotationMembers: [],
      },
      isLoading: false,
      error: null,
    }),
    usePeriods: () => ({
      data: [
        { id: 'dec', year: 2026, month: 12, status: 'published', slotCount: 4 },
        { id: 'jan', year: 2027, month: 1, status: 'draft', slotCount: 5 },
      ],
      isLoading: false,
    }),
    useCreatePeriod: mutation,
    useUpdateRotation: mutation,
  }
})

vi.mock('@/hooks/useMembers', () => ({
  useMembers: () => ({ data: { members: [] } }),
}))

describe('ScheduleDetailPage calendar links', () => {
  it('gives each month the link that matches its status', () => {
    render(
      <MemoryRouter initialEntries={['/schedules/cal1']}>
        <Routes>
          <Route path="/schedules/:id" element={<ScheduleDetailPage />} />
        </Routes>
      </MemoryRouter>
    )

    const published = within(screen.getByRole('row', { name: /December 2026/ }))
    expect(published.getByText('Published')).toBeInTheDocument()
    expect(published.getByRole('link', { name: 'View Calendar' })).toHaveAttribute(
      'href',
      '/kiosk/tok123?month=2026-12'
    )

    const draft = within(screen.getByRole('row', { name: /January 2027/ }))
    expect(draft.getByText('Draft')).toBeInTheDocument()
    expect(draft.getByRole('link', { name: 'View Calendar' })).toHaveAttribute(
      'href',
      '/schedules/cal1/periods/jan/preview'
    )
  })
})
