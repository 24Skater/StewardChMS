import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import SetupWizardPage from './SetupWizardPage'

let auth: { user: object | null; isLoading: boolean }
let summary: { data?: object; isError?: boolean; isFetching?: boolean; isFetchedAfterMount?: boolean }
const save = vi.hoisted(() => ({ step2: vi.fn(), step3: vi.fn(), step4: vi.fn() }))

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ ...auth, setUser: vi.fn(), setToken: vi.fn() }),
}))
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/hooks/useSetup', () => {
  const mutation = (mutateAsync = vi.fn()) => () => ({ mutateAsync, isPending: false, isIdle: true })
  return {
    // Step 1 was done before the reload; the rest was not.
    useSetupStatus: () => ({ data: { needsSetup: true, hasPrimaryAdmin: true }, isLoading: false }),
    useSetupSummary: () => summary,
    useSetupStep1: mutation(),
    useSetupStep2: mutation(save.step2),
    useSetupStep3: mutation(save.step3),
    useSetupStep4: mutation(save.step4),
    useCompleteSetup: mutation(),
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

// What a church that has been working for a while already has.
const working = {
  church: { name: 'Grace Chapel', city: 'Springfield', timezone: 'America/Halifax', currency: 'CAD' },
  branding: { logo_url: '/uploads/logo.png', primary_color: '#112233', tagline: 'Come as you are' },
  email: {
    provider: 'smtp',
    smtp_host: 'mail.example.org',
    smtp_port: 2525,
    smtp_user: 'office',
    smtp_password: '[CONFIGURED]',
    sendgrid_api_key: '[NOT SET]',
    from_email: 'office@example.org',
    from_name: 'Grace Chapel',
  },
}

describe('SetupWizardPage after a reload', () => {
  beforeEach(() => {
    auth = { user: admin, isLoading: false }
    summary = { data: {}, isFetchedAfterMount: true }
    vi.clearAllMocks()
  })

  it('saves back what was already there when each step is just continued', async () => {
    summary.data = working
    const user = userEvent.setup()
    renderPage()
    const next = () => user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByLabelText('Church Name *')).toHaveValue('Grace Chapel')

    await next()
    await screen.findByRole('heading', { name: 'Branding' })
    await next()
    expect(await screen.findByLabelText('Password')).toHaveValue('')
    expect(screen.getByText('Leave blank to keep the saved password.')).toBeInTheDocument()
    await next()

    await waitFor(() => expect(save.step4).toHaveBeenCalled())
    expect(save.step2.mock.calls[0][0]).toMatchObject({
      churchName: 'Grace Chapel',
      city: 'Springfield',
      timezone: 'America/Halifax',
      currency: 'CAD',
    })
    expect(save.step3.mock.calls[0][0]).toEqual({ primaryColor: '#112233', tagline: 'Come as you are' })
    expect(save.step4.mock.calls[0][0]).toMatchObject({
      emailProvider: 'smtp',
      smtpHost: 'mail.example.org',
      smtpPort: 2525,
      smtpUser: 'office',
      smtpPassword: '',
      fromEmail: 'office@example.org',
      fromName: 'Grace Chapel',
    })
  })

  it('shows no form until the saved settings have arrived', () => {
    summary = { data: undefined }
    renderPage()
    expect(screen.queryByRole('heading', { name: 'Church Profile' })).not.toBeInTheDocument()
  })

  it('says so, and shows no form, when the saved settings cannot be loaded', () => {
    summary = { data: undefined, isError: true, isFetching: false }
    renderPage()
    expect(screen.getByRole('alert')).toHaveTextContent('could not load your saved settings')
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()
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
