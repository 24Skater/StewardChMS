import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import SongFormPage from './SongFormPage'

const createSong = vi.fn()

vi.mock('../../hooks/useSongs', () => ({
  useSong: () => ({ data: undefined, isLoading: false }),
  useCreateSong: () => ({ mutateAsync: createSong }),
  useUpdateSong: () => ({ mutateAsync: vi.fn() }),
}))

function renderForm() {
  render(
    <MemoryRouter initialEntries={['/songs/new']}>
      <Routes>
        <Route path="/songs/new" element={<SongFormPage />} />
        <Route path="/songs" element={<p>Song list</p>} />
      </Routes>
    </MemoryRouter>
  )
}

const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

// Covers the wiring between the form, the Zod resolver and the router
describe('SongFormPage', () => {
  beforeEach(() => createSong.mockReset().mockResolvedValue({}))

  it('submits the parsed values, with BPM as a number, and returns to the list', async () => {
    renderForm()
    type(/title/i, 'Amazing Grace')
    type(/bpm/i, '72')

    fireEvent.click(screen.getByRole('button', { name: 'Add Song' }))

    expect(await screen.findByText('Song list')).toBeInTheDocument()
    expect(createSong).toHaveBeenCalledWith({
      title: 'Amazing Grace',
      artist: null,
      defaultKey: null,
      bpm: 72,
      lyrics: null,
    })
  })

  it('shows the schema message and does not submit without a title', async () => {
    renderForm()
    type(/bpm/i, '72')

    fireEvent.click(screen.getByRole('button', { name: 'Add Song' }))

    await waitFor(() => expect(screen.getByText('Title is required')).toBeInTheDocument())
    expect(createSong).not.toHaveBeenCalled()
  })
})
