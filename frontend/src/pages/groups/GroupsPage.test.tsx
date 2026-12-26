import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import GroupsPage from './GroupsPage'
import { ApiClientError } from '@/lib/api'

const updateGroup = vi.fn()
const deleteMinistry = vi.fn()

const group = (id: string, name: string, capacity: number | null) => ({
  id,
  name,
  ministryId: 'm1',
  ministry: { id: 'm1', name: 'Worship' },
  description: null,
  meetingDay: null,
  meetingTime: null,
  location: null,
  capacity,
  isActive: true,
  _count: { members: 0, leaders: 0 },
})

const mutation = (mutateAsync = vi.fn()) => ({ mutateAsync, isPending: false })

vi.mock('@/hooks/useMinistries', () => ({
  useMinistries: () => ({ data: [{ id: 'm1', name: 'Worship' }], isLoading: false }),
  useCreateMinistry: () => mutation(),
  useUpdateMinistry: () => mutation(),
  useDeleteMinistry: () => mutation(deleteMinistry),
}))

vi.mock('@/hooks/useGroups', () => ({
  useGroups: () => ({
    data: [group('open', 'Open Choir', null), group('capped', 'Small Study', 25)],
    isLoading: false,
  }),
  useCreateGroup: () => mutation(),
  useUpdateGroup: () => mutation(updateGroup),
  useDeleteGroup: () => mutation(),
}))

function editGroup(name: string) {
  render(<GroupsPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Groups' }))
  const row = screen.getByRole('row', { name: new RegExp(name) })
  fireEvent.click(within(row).getByRole('button', { name: 'Edit' }))
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Update' }))

describe('GroupsPage capacity', () => {
  beforeEach(() => updateGroup.mockReset().mockResolvedValue({}))

  it('saves a group that has no capacity', async () => {
    editGroup('Open Choir')
    save()

    await waitFor(() => expect(updateGroup).toHaveBeenCalled())
    expect(updateGroup.mock.calls[0][0]).toMatchObject({ id: 'open', capacity: null })
  })

  it('keeps a capacity that was not touched', async () => {
    editGroup('Small Study')
    save()

    await waitFor(() => expect(updateGroup).toHaveBeenCalled())
    expect(updateGroup.mock.calls[0][0]).toMatchObject({ id: 'capped', capacity: 25 })
  })

  // null, not undefined: an omitted field leaves the stored limit in place
  it('removes the limit when the capacity is cleared', async () => {
    editGroup('Small Study')
    fireEvent.change(screen.getByLabelText('Capacity'), { target: { value: '' } })
    save()

    await waitFor(() => expect(updateGroup).toHaveBeenCalled())
    expect(updateGroup.mock.calls[0][0]).toMatchObject({ id: 'capped', capacity: null })
  })
})

describe('GroupsPage delete', () => {
  it('shows why the server refused to delete a ministry that still has groups', async () => {
    deleteMinistry.mockRejectedValue(new ApiClientError(400, { error: 'Move or delete its groups first.' }))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<GroupsPage />)

    fireEvent.click(within(screen.getByRole('row', { name: /Worship/ })).getByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Move or delete its groups first.')
    expect(screen.getByRole('row', { name: /Worship/ })).toBeInTheDocument()
  })
})
