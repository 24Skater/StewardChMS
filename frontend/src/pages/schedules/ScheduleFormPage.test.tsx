import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import ScheduleFormPage from './ScheduleFormPage'

const updateCalendar = vi.fn()
// One stable object: the form reloads whenever this reference changes
const calendar = {
  id: 'cal1',
  name: 'Greeters',
  description: null,
  ministryId: 'm1',
  ministry: { id: 'm1', name: 'Welcome' },
  reminderDaysBeforeSlot: 5,
  serviceDayOfWeek: 0,
}

vi.mock('@/hooks/useSchedules', () => ({
  useMinistryCalendar: () => ({ data: calendar, isLoading: false }),
  useCreateCalendar: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
  useUpdateCalendar: () => ({ mutateAsync: updateCalendar, isPending: false, error: null }),
}))

vi.mock('@/hooks/useMinistries', () => ({
  useMinistries: () => ({ data: [], isLoading: false }),
}))

function saveWithReminderDays(value: string) {
  render(
    <MemoryRouter initialEntries={['/schedules/cal1/edit']}>
      <Routes>
        <Route path="/schedules/:id/edit" element={<ScheduleFormPage />} />
        <Route path="/schedules/:id" element={<p>Calendar detail</p>} />
      </Routes>
    </MemoryRouter>
  )
  fireEvent.change(screen.getByLabelText('Reminder Days Before Slot'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Update Calendar' }))
}

describe('ScheduleFormPage reminder days', () => {
  beforeEach(() => updateCalendar.mockReset().mockResolvedValue({}))

  // Zero is a real choice here, so a blank box must not quietly become it
  it('does not save a blank box as zero days', async () => {
    saveWithReminderDays('')

    expect(await screen.findByText('Enter a number of days (0 to 30)')).toBeInTheDocument()
    expect(updateCalendar).not.toHaveBeenCalled()
  })

  it('still accepts a typed zero', async () => {
    saveWithReminderDays('0')

    await waitFor(() => expect(updateCalendar).toHaveBeenCalled())
    expect(updateCalendar.mock.calls[0][0].data.reminderDaysBeforeSlot).toBe(0)
  })
})
