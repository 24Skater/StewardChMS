import { Outlet } from 'react-router-dom'
import { useAuth } from '@/context/AuthContext'
import { useLogout } from '@/hooks/useAuth'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/ui/theme-toggle'
import { ReadOnlyBanner } from '@/components/layout/SubscriptionNotice'
import { useState } from 'react'
import { MobileMenu, SidebarNav } from '@/components/layout/SidebarNav'

export function AppLayout() {
  const { user } = useAuth()
  const logoutMutation = useLogout()
  const [sidebarOpen, setSidebarOpen] = useState(true)

  const handleLogout = () => {
    logoutMutation.mutate()
  }

  return (
    <div className="min-h-screen bg-[var(--st-bg)] flex">
      {/* Sidebar — always dark navy regardless of app theme */}
      <aside
        className={`${sidebarOpen ? 'w-64' : 'w-20'} transition-all duration-300 border-r border-[var(--st-sidebar-border)] bg-[var(--st-sidebar-bg,var(--st-bg))] flex flex-col fixed h-full z-40 max-md:hidden`}
      >
        <SidebarNav expanded={sidebarOpen} />

        {/* Collapse Toggle */}
        <button
          onClick={() => setSidebarOpen(!sidebarOpen)}
          className="p-4 border-t border-[var(--st-sidebar-border)] text-[var(--st-sidebar-muted)] hover:text-[var(--st-sidebar-fg)] transition-colors flex items-center justify-center"
        >
          {sidebarOpen ? '◀' : '▶'}
        </button>
      </aside>

      {/* Main Content Area */}
      <div className={`flex-1 max-md:min-w-0 ${sidebarOpen ? 'md:ml-64' : 'md:ml-20'} transition-all duration-300`}>
        {/* Top Header */}
        <header className="sticky top-0 z-30 border-b border-[var(--st-border)] bg-[var(--st-bg)]/80 backdrop-blur-sm">
          <div className="flex items-center justify-between gap-2 px-6 py-4 max-md:px-3">
            <div>
              <MobileMenu />
              {/* Breadcrumb or page title could go here */}
            </div>
            
            <div className="flex min-w-0 items-center gap-4 max-md:gap-2">
              <ThemeToggle />
              <span className="text-sm text-[var(--st-muted)] max-md:truncate">
                {user?.name || user?.email}
              </span>
              <Button
                onClick={handleLogout}
                disabled={logoutMutation.isPending}
                variant="outline"
                size="sm"
                className="border-[var(--st-border)] bg-transparent text-[var(--st-fg)] hover:bg-[var(--st-surface-hover)] hover:text-[var(--st-fg)]"
              >
                {logoutMutation.isPending ? 'Signing out...' : 'Sign out'}
              </Button>
            </div>
          </div>
        </header>

        <ReadOnlyBanner />

        {/* Page Content */}
        <main className="p-6 max-md:p-3">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

export default AppLayout
