import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from './context/ThemeContext'
import App from './App'
import { useAuth } from './context/AuthContext'

vi.mock('./context/AuthContext', () => ({ useAuth: vi.fn() }))

vi.mock('./pages/schedules/SchedulePreviewPage', () => ({
  default: () => <div>preview contents</div>,
}))

function Location() {
  return <div data-testid="path">{useLocation().pathname}</div>
}

function renderPreviewRoute() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/schedules/cal1/periods/per1/preview']}>
        <ThemeProvider>
          <App />
          <Location />
        </ThemeProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function signIn(permissions: string[] | null) {
  vi.mocked(useAuth).mockReturnValue({
    user: permissions ? { permissions } : null,
    isAuthenticated: !!permissions,
    isLoading: false,
  } as never)
}

describe('private schedule preview route', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }))
  })

  afterEach(() => vi.unstubAllGlobals())

  it('sends a signed-out visitor to sign in', async () => {
    signIn(null)
    renderPreviewRoute()

    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/login'))
    expect(screen.queryByText('preview contents')).not.toBeInTheDocument()
  })

  it('refuses a user without schedules.view', () => {
    signIn(['members.read'])
    renderPreviewRoute()

    expect(screen.getByText('Access Denied')).toBeInTheDocument()
    expect(screen.queryByText('preview contents')).not.toBeInTheDocument()
  })

  it('shows the preview to a user with schedules.view', () => {
    signIn(['schedules.view'])
    renderPreviewRoute()

    expect(screen.getByText('preview contents')).toBeInTheDocument()
  })
})
