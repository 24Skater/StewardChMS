import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import * as Drawer from '@radix-ui/react-dialog'
import { Icon } from '@/lib/icons'
import type { IconName } from '@/lib/icons'

interface NavItem {
  label: string
  href: string
  icon: IconName
}

interface NavSection {
  title: string
  items: NavItem[]
}

const navSections: NavSection[] = [
  {
    title: 'Main',
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: 'dashboard' },
    ],
  },
  {
    title: 'People & Groups',
    items: [
      { label: 'Members', href: '/members', icon: 'members' },
      { label: 'Households', href: '/households', icon: 'households' },
      { label: 'Groups', href: '/groups', icon: 'groups' },
    ],
  },
  {
    title: 'Events & Worship',
    items: [
      { label: 'Events', href: '/events', icon: 'events' },
      { label: 'Schedules', href: '/schedules', icon: 'schedules' },
      { label: 'Kids Check-In', href: '/kids-checkin', icon: 'kids-checkin' },
      { label: 'Songs', href: '/songs', icon: 'songs' },
    ],
  },
  {
    title: 'Communication',
    items: [
      { label: 'Messages', href: '/communications', icon: 'messages' },
    ],
  },
  {
    title: 'Giving & Finance',
    items: [
      { label: 'Donations', href: '/giving', icon: 'giving' },
      { label: 'Pledges', href: '/pledges', icon: 'pledges' },
      { label: 'Funds', href: '/funds', icon: 'funds' },
      { label: 'Expenses', href: '/expenses', icon: 'expenses' },
      { label: 'Invoices', href: '/invoices', icon: 'invoices' },
      { label: 'Purchase Orders', href: '/purchase-orders', icon: 'purchase-orders' },
      { label: 'Vendors', href: '/vendors', icon: 'vendors' },
    ],
  },
  {
    title: 'Sales & Inventory',
    items: [
      { label: 'Products', href: '/products', icon: 'products' },
      { label: 'Inventory', href: '/inventory', icon: 'inventory' },
      { label: 'Sales', href: '/sales', icon: 'sales' },
    ],
  },
  {
    title: 'System',
    items: [
      { label: 'Reports', href: '/reports', icon: 'reports' },
      { label: 'Settings', href: '/admin/settings', icon: 'settings' },
    ],
  },
]

interface SidebarNavProps {
  expanded: boolean
  /** Called when a page is chosen. */
  onNavigate?: () => void
}

export function SidebarNav({ expanded, onNavigate }: SidebarNavProps) {
  const location = useLocation()

  return (
    <>
      {/* Logo — gold mark on dark navy */}
      <div className="p-4 border-b border-[var(--st-sidebar-border)]">
        <Link to="/dashboard" className="flex items-center gap-3" onClick={onNavigate}>
          <img
            src="/steward-mark.svg"
            alt="Steward"
            className="h-10 flex-shrink-0"
            style={{ width: 'auto' }}
          />
          {expanded && (
            <span className="text-lg font-semibold text-[var(--st-sidebar-fg)] whitespace-nowrap tracking-wide">
              Steward <span className="text-[var(--st-sidebar-muted)]">·</span> Congregation
            </span>
          )}
        </Link>
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-3 space-y-4 overflow-y-auto">
        {navSections.map((section) => (
          <div key={section.title}>
            {expanded && (
              <h3 className="px-3 mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--st-sidebar-muted)]">
                {section.title}
              </h3>
            )}
            <div className="space-y-1">
              {section.items.map((item) => {
                const isActive = location.pathname === item.href ||
                  (item.href !== '/dashboard' && location.pathname.startsWith(item.href))

                return (
                  <Link
                    key={item.href}
                    to={item.href}
                    onClick={onNavigate}
                    className={`flex items-center gap-3 px-3 py-2 rounded-lg transition-colors ${
                      isActive
                        ? 'bg-[var(--st-sidebar-active)] text-[var(--st-sidebar-active-fg)] font-semibold'
                        : 'text-[var(--st-sidebar-muted)] hover:bg-[var(--st-sidebar-hover)] hover:text-[var(--st-sidebar-fg)]'
                    }`}
                    title={!expanded ? item.label : undefined}
                  >
                    <Icon name={item.icon} size={18} active={isActive} className="flex-shrink-0" />
                    {expanded && <span className="text-sm font-medium">{item.label}</span>}
                  </Link>
                )
              })}
            </div>
          </div>
        ))}
      </nav>
    </>
  )
}

/** Small screens have no room for the sidebar: the same links in a drawer. */
export function MobileMenu() {
  const [open, setOpen] = useState(false)

  return (
    <Drawer.Root open={open} onOpenChange={setOpen}>
      <Drawer.Trigger className="rounded-md border border-[var(--st-border)] px-3 py-1.5 text-sm font-medium text-[var(--st-fg)] md:hidden">
        Menu
      </Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Drawer.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[90vw] flex-col bg-[var(--st-sidebar-bg,var(--st-bg))]"
        >
          <Drawer.Title className="sr-only">Menu</Drawer.Title>
          <Drawer.Close className="self-end px-4 pt-2 text-sm text-[var(--st-sidebar-muted)] hover:text-[var(--st-sidebar-fg)]">
            Close
          </Drawer.Close>
          <SidebarNav expanded onNavigate={() => setOpen(false)} />
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  )
}
