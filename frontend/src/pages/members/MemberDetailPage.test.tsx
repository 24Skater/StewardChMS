import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MemberDetailPage from './MemberDetailPage'

let permissions = ['members.read', 'members.write']
const save = vi.fn()
let unsubscribedAt: string | null = null
let addressUnsubscribed = false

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
  useMemberOptIn: () => ({ data: { email: true, sms: true, unsubscribedAt, addressUnsubscribed } }),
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

  it('says when this person unsubscribed themselves, and offers no way to undo it', () => {
    unsubscribedAt = '2027-01-03T12:00:00.000Z'
    show()
    expect(screen.getByText(/Unsubscribed from church-wide email on/)).toHaveTextContent(/only they can subscribe again/i)
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    unsubscribedAt = null
  })

  it('says when this address unsubscribed through another record', () => {
    addressUnsubscribed = true
    show()
    expect(screen.getByText(/This address has unsubscribed/)).toHaveTextContent(/use a different address for them/)
    addressUnsubscribed = false
  })

  it('cannot be changed without permission to edit members', () => {
    permissions = ['members.read']
    show()
    expect(box()).toBeDisabled()
  })
})
