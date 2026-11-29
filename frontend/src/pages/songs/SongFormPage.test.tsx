import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import SongFormPage from './SongFormPage'

const createSong = vi.fn()
const updateSong = vi.fn()
// One stable object: the form reloads whenever this reference changes
const existingSong = { title: 'Doxology', artist: null, defaultKey: null, bpm: 90, lyrics: null }

vi.mock('../../hooks/useSongs', () => ({
  useSong: (id?: string) => ({ data: id ? existingSong : undefined, isLoading: false }),
  useCreateSong: () => ({ mutateAsync: createSong }),
  useUpdateSong: () => ({ mutateAsync: updateSong }),
}))

function renderForm(path = '/songs/new') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/songs/new" element={<SongFormPage />} />
        <Route path="/songs/:id/edit" element={<SongFormPage />} />
        <Route path="/songs" element={<p>Song list</p>} />
      </Routes>
    </MemoryRouter>
  )
}

const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

// Covers the wiring between the form, the Zod resolver and the router
describe('SongFormPage', () => {
  beforeEach(() => {
    createSong.mockReset().mockResolvedValue({})
    updateSong.mockReset().mockResolvedValue({})
  })

  it('saves a song whose BPM was left blank', async () => {
    renderForm()
    type(/title/i, 'No Tempo')

    fireEvent.click(screen.getByRole('button', { name: 'Add Song' }))

    expect(await screen.findByText('Song list')).toBeInTheDocument()
    expect(createSong).toHaveBeenCalledWith(expect.objectContaining({ bpm: null }))
  })

  it('removes the BPM when it is cleared on an existing song', async () => {
    renderForm('/songs/s1/edit')
    type(/bpm/i, '')

    fireEvent.click(screen.getByRole('button', { name: 'Update Song' }))

    expect(await screen.findByText('Song list')).toBeInTheDocument()
    expect(updateSong).toHaveBeenCalledWith({
      id: 's1',
      data: expect.objectContaining({ bpm: null }),
    })
  })

  it('says why a BPM of zero is not accepted', async () => {
    renderForm()
    type(/title/i, 'Zero Tempo')
    type(/bpm/i, '0')

    // Submit the form directly: the input's own min would stop a click first
    fireEvent.submit(screen.getByRole('button', { name: 'Add Song' }).closest('form')!)

    expect(await screen.findByText('Enter a whole number above 0')).toBeInTheDocument()
    expect(createSong).not.toHaveBeenCalled()
  })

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
