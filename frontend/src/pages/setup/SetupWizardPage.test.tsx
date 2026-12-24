import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import SetupWizardPage from './SetupWizardPage'

let auth: { user: object | null; isLoading: boolean }

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ ...auth, setUser: vi.fn(), setToken: vi.fn() }),
}))
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/hooks/useSetup', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false, isIdle: true })
  return {
    // Step 1 was done before the reload; the rest was not.
    useSetupStatus: () => ({ data: { needsSetup: true, hasPrimaryAdmin: true }, isLoading: false }),
    useSetupSummary: () => ({ data: undefined }),
    useSetupStep1: mutation,
    useSetupStep2: mutation,
    useSetupStep3: mutation,
    useSetupStep4: mutation,
    useCompleteSetup: mutation,
  }
})

function SignInPage() {
  const from = (useLocation().state as { from?: { pathname: string } })?.from?.pathname
  return <p>Sign-in page, then {from}</p>
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/setup']}>
      <Routes>
        <Route path="/setup" element={<SetupWizardPage />} />
        <Route path="/login" element={<SignInPage />} />
        <Route path="/dashboard" element={<p>Dashboard</p>} />
      </Routes>
    </MemoryRouter>
  )

const admin = { id: 'u1', permissions: ['admin.access'] }

describe('SetupWizardPage after a reload', () => {
  beforeEach(() => {
    auth = { user: admin, isLoading: false }
  })

  it('continues at step 2 for the signed-in administrator', async () => {
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Church Profile' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Create Admin Account' })).not.toBeInTheDocument()
  })

  it('sends a visitor to sign in, and back here afterwards', async () => {
    auth.user = null
    renderPage()
    expect(await screen.findByText('Sign-in page, then /setup')).toBeInTheDocument()
  })

  it('waits until it knows who is signed in', () => {
    auth = { user: null, isLoading: true }
    renderPage()
    expect(screen.queryByText(/Sign-in page/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Create Admin Account' })).not.toBeInTheDocument()
  })

  it('does not bounce someone who cannot finish setup to sign-in and back', async () => {
    auth.user = { id: 'u2', permissions: [] }
    renderPage()
    expect(await screen.findByText('Dashboard')).toBeInTheDocument()
  })
})
