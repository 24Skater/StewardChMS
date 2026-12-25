import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import EventDetailPage from './EventDetailPage'

const deleteEvent = vi.fn()

vi.mock('../../hooks/useEvents', () => ({
  useEvent: () => ({
    data: { id: 'ev-1', title: 'Harvest Supper', isRecurring: false, occurrences: [] },
    isLoading: false,
    error: null,
  }),
  useDeleteEvent: () => ({ mutateAsync: deleteEvent }),
  useGenerateOccurrences: () => ({ mutateAsync: vi.fn() }),
}))

describe('EventDetailPage delete', () => {
  it('stays on the event and says so when the delete fails', async () => {
    deleteEvent.mockRejectedValue(new Error('network down'))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <MemoryRouter initialEntries={['/events/ev-1']}>
        <Routes>
          <Route path="/events/:id" element={<EventDetailPage />} />
          <Route path="/events" element={<p>events list</p>} />
        </Routes>
      </MemoryRouter>
    )

    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete the event. Try again.')
    expect(screen.getByRole('heading', { name: 'Harvest Supper' })).toBeInTheDocument()
  })
})
