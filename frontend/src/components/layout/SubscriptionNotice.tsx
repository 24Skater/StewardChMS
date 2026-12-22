import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMe } from '@/hooks/useAuth'
import { SUBSCRIPTION_REFUSED_EVENT, type ApiError } from '@/lib/api'

function BillingLink({ href }: { href: string }) {
  return (
    <a href={href} className="font-semibold underline">
      Manage billing
    </a>
  )
}

/** Shown to signed-in staff while the church's subscription is read-only. */
export function ReadOnlyBanner() {
  const { data } = useMe()
  if (!data?.readOnly) return null

  return (
    <div
      role="status"
      className="border-b border-[var(--st-border)] bg-[var(--st-warning)] px-6 py-2 text-sm text-[var(--st-warningFg)]"
    >
      <strong>Read-only.</strong> The Steward subscription has lapsed, so changes cannot be saved.
      You can still view and export everything.{' '}
      {data.readOnly.billingUrl && <BillingLink href={data.readOnly.billingUrl} />}
    </div>
  )
}

/** Explains a refused request on any page, signed in or not. */
export function WriteRefusedNotice() {
  const [refusal, setRefusal] = useState<ApiError | null>(null)

  useEffect(() => {
    const show = (event: Event) => setRefusal((event as CustomEvent<ApiError>).detail)
    window.addEventListener(SUBSCRIPTION_REFUSED_EVENT, show)
    return () => window.removeEventListener(SUBSCRIPTION_REFUSED_EVENT, show)
  }, [])

  if (!refusal) return null

  // On the body, above dialogs: most writes are made from a modal one, which
  // hides and disables everything inside the app root.
  return createPortal(
    <div
      role="alert"
      className="pointer-events-auto fixed bottom-4 left-1/2 z-[10000] flex w-[min(32rem,90vw)] -translate-x-1/2 items-start gap-3 rounded-lg border border-[var(--st-border)] bg-[var(--st-surface)] p-4 text-sm text-[var(--st-fg)] shadow-lg"
    >
      <p className="flex-1">
        {refusal.error} {refusal.billingUrl && <BillingLink href={refusal.billingUrl} />}
      </p>
      <button type="button" className="underline" onClick={() => setRefusal(null)}>
        Dismiss
      </button>
    </div>,
    document.body
  )
}
