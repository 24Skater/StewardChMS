import { useEffect, useRef, useState } from 'react'
import { useMatch } from 'react-router-dom'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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

/** The element focused last outside the notice, to go back to on dismissal. */
function useLastFocused() {
  const last = useRef<HTMLElement | null>(null)

  useEffect(() => {
    // Remembered as it happens: the button that saved is disabled, and so
    // unfocused, by the time the refusal arrives.
    const remember = (event: FocusEvent) => {
      const target = event.target as HTMLElement
      if (!target.closest('[role="alertdialog"]')) last.current = target
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])

  return last
}

/**
 * Explains a refused request on any page, signed in or not. A modal of its own,
 * because most writes are made from one: anything else over a modal dialog
 * closes it when clicked or on Escape, and cannot be reached by keyboard.
 */
export function WriteRefusedNotice() {
  const [refusal, setRefusal] = useState<ApiError | null>(null)
  const lastFocused = useLastFocused()
  // Families read the kiosks: nothing about billing may appear on them.
  const onCheckin = useMatch('/kids-checkin/kiosk')
  const onSchedule = useMatch('/kiosk/:token')

  useEffect(() => {
    const show = (event: Event) => setRefusal((event as CustomEvent<ApiError>).detail)
    window.addEventListener(SUBSCRIPTION_REFUSED_EVENT, show)
    return () => window.removeEventListener(SUBSCRIPTION_REFUSED_EVENT, show)
  }, [])

  if (!refusal || onCheckin || onSchedule) return null

  return (
    <AlertDialog open onOpenChange={() => setRefusal(null)}>
      <AlertDialogContent
        className="pointer-events-auto w-[min(32rem,90vw)] rounded-lg bg-[var(--st-surface)] text-[var(--st-fg)]"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          lastFocused.current?.focus()
        }}
      >
        <AlertDialogTitle>That did not go through</AlertDialogTitle>
        <AlertDialogDescription className="text-[var(--st-fg)]">
          {refusal.error}
        </AlertDialogDescription>
        {refusal.billingUrl && <BillingLink href={refusal.billingUrl} />}
        <AlertDialogFooter>
          <AlertDialogCancel>Dismiss</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
