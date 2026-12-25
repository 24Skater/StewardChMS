import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import LoginPage from './LoginPage'

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: false }) }))
vi.mock('@/hooks/useAuth', () => ({ useLogin: () => ({ mutate: vi.fn(), isPending: false }) }))
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/lib/api', () => ({
  getAuthMethods: () => new Promise(() => {}),
  ssoStartUrl: () => '/api/auth/sso/start',
}))

describe('why single sign-on sent someone back', () => {
  it.each([
    ['sso_limited', /Too many single sign-on attempts from this network/],
    ['sso_closed', /Single sign-on is not available at this address/],
  ])('says what %s means', (code, sentence) => {
    render(
      <MemoryRouter initialEntries={[`/login?error=${code}`]}>
        <LoginPage />
      </MemoryRouter>
    )
    expect(screen.getByText(sentence)).toBeInTheDocument()
  })
})
