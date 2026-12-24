import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import ForgotPasswordPage from './ForgotPasswordPage'
import { ApiClientError, forgotPassword, getAuthMethods } from '@/lib/api'

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  forgotPassword: vi.fn(),
  getAuthMethods: vi.fn(async () => ({ password: true, sso: false, ssoLabel: '', email: true })),
}))
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))

describe('ForgotPasswordPage', () => {
  it('says why when the reset limit is reached', async () => {
    const message = 'Too many password reset requests from this network. Please try again in an hour.'
    vi.mocked(forgotPassword).mockRejectedValue(new ApiClientError(429, { error: message }))
    render(
      <MemoryRouter>
        <ForgotPasswordPage />
      </MemoryRouter>
    )

    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'a@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    expect(await screen.findByText(message)).toBeTruthy()
  })

  it('says so when this site cannot send email, instead of offering to', async () => {
    vi.mocked(getAuthMethods).mockResolvedValueOnce({ password: true, sso: false, ssoLabel: '', email: false })
    render(
      <MemoryRouter>
        <ForgotPasswordPage />
      </MemoryRouter>
    )

    expect(await screen.findByText(/cannot send email/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send reset link' })).toBeNull()
  })
})
