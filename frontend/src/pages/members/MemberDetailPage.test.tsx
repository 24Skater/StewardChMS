import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MemberDetailPage from './MemberDetailPage'

let permissions = ['members.read', 'members.write']
const save = vi.fn()

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { permissions } }) }))
vi.mock('@/hooks/useMembers', () => ({
  useMember: () => ({
    data: { id: 'm1', firstName: 'Ann', lastName: 'Lee', status: 'active', createdAt: '2026-01-01T00:00:00.000Z' },
    isLoading: false,
    error: null,
  }),
  useDeleteMember: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('@/hooks/useCommunications', () => ({
  useMemberOptIn: () => ({ data: { email: true, sms: true } }),
  useUpdateMemberOptIn: () => ({ mutate: save, isPending: false, error: null }),
}))

const show = () =>
  render(
    <MemoryRouter>
      <MemberDetailPage />
    </MemoryRouter>
  )
const box = () => screen.getByRole('checkbox', { name: 'Send email to this person' })

describe('MemberDetailPage email switch', () => {
  it('turns email off for this person', () => {
    show()
    expect(box()).toBeChecked()
    fireEvent.click(box())
    expect(save).toHaveBeenCalledWith({ memberId: 'm1', data: { email: false } })
  })

  it('cannot be changed without permission to edit members', () => {
    permissions = ['members.read']
    show()
    expect(box()).toBeDisabled()
  })
})
