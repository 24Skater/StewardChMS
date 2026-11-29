import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import OccurrenceDetailPage from './OccurrenceDetailPage'

const createRegistration = vi.fn()
const createWorshipItem = vi.fn()

const idle = (mutateAsync = vi.fn()) => ({ mutateAsync, isPending: false })
const occurrence = {
  id: 'occ1',
  status: 'scheduled',
  startDatetime: '2026-12-06T15:00:00.000Z',
  endDatetime: null,
  event: { id: 'e1', title: 'Sunday Service' },
  registrations: [],
  checkIns: [],
}
const worshipPlan = { id: 'wp1', title: null, notes: null, items: [] }

vi.mock('../../hooks/useOccurrences', () => ({
  useOccurrence: () => ({ data: occurrence, isLoading: false, error: null }),
  useUpdateOccurrence: () => idle(),
  useCreateRegistration: () => idle(createRegistration),
  useCancelRegistration: () => idle(),
  useCreateCheckIn: () => idle(),
}))

vi.mock('../../hooks/useWorshipPlans', () => ({
  useWorshipPlan: () => ({ data: worshipPlan, error: null }),
  useCreateWorshipPlan: () => idle(),
  useCreateWorshipPlanItem: () => idle(createWorshipItem),
  useDeleteWorshipPlanItem: () => idle(),
  useReorderWorshipPlanItems: () => idle(),
}))

vi.mock('../../hooks/useSongs', () => ({ useSongs: () => ({ data: { songs: [] } }) }))
vi.mock('../../hooks/useMembers', () => ({ useMembers: () => ({ data: { members: [] } }) }))

function openForm(button: string) {
  render(
    <MemoryRouter initialEntries={['/occurrences/occ1']}>
      <Routes>
        <Route path="/occurrences/:id" element={<OccurrenceDetailPage />} />
      </Routes>
    </MemoryRouter>
  )
  fireEvent.click(screen.getByRole('button', { name: button }))
}

const numberBox = () => screen.getByRole('spinbutton')

describe('OccurrenceDetailPage blank numbers', () => {
  beforeEach(() => {
    createRegistration.mockReset().mockResolvedValue({})
    createWorshipItem.mockReset().mockResolvedValue({})
  })

  it('registers a party of one when party size is left blank', async () => {
    openForm('Add Registration')
    fireEvent.change(numberBox(), { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(createRegistration).toHaveBeenCalled())
    expect(createRegistration.mock.calls[0][0].data.partySize).toBe(1)
  })

  it('adds a worship item that has no duration', async () => {
    openForm('Add Item')
    const form = numberBox().closest('form')!
    fireEvent.change(form.querySelector('input[name="title"]')!, { target: { value: 'Welcome' } })

    fireEvent.submit(form)

    await waitFor(() => expect(createWorshipItem).toHaveBeenCalled())
    expect(createWorshipItem.mock.calls[0][0].data.durationMinutes).toBeNull()
  })
})
