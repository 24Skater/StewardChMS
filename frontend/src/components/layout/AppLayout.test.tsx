import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AppLayout } from './AppLayout'

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { name: 'Sam' } }) }))
vi.mock('@/hooks/useAuth', () => ({
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
  useMe: () => ({ data: undefined }),
}))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))

async function openMenu() {
  const user = userEvent.setup()
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="*" element={<p>page</p>} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
  const button = screen.getByRole('button', { name: 'Menu' })
  button.focus()
  await user.keyboard('{Enter}')
  return { user, button, menu: screen.getByRole('dialog', { name: 'Menu' }) }
}

describe('menu button on small screens', () => {
  it('opens the navigation and moves focus into it', async () => {
    const { menu, button } = await openMenu()

    expect(within(menu).getByRole('link', { name: 'Funds' })).toBeInTheDocument()
    expect(menu).toContainElement(document.activeElement as HTMLElement)
    expect(button).toHaveAttribute('aria-expanded', 'true')
  })

  it('closes on Escape and gives focus back', async () => {
    const { user, button } = await openMenu()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  it('closes after choosing a page', async () => {
    const { user, menu } = await openMenu()
    await user.click(within(menu).getByRole('link', { name: 'Funds' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('sidebar background', () => {
  it('falls back to the page background where the sidebar token is not set (light mode)', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="*" element={<p>page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    )

    const sidebar = document.querySelector('aside')
    expect(sidebar?.className).toContain('bg-[var(--st-sidebar-bg,var(--st-bg))]')
  })
})
