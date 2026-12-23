import { Button } from '@/components/ui/button'
import { useEmailStatus, useSendTestEmail } from '@/hooks/useSettings'

const NOTHING_SENT = 'so nothing is sent: no password reset links, schedule notices or messages.'

function statusText(source: string, hosted: boolean): string {
  if (source === 'environment') {
    return 'This install sends email with its own mail account. From Name below is the sender name, and From Email is where replies go.'
  }
  if (source === 'settings') return 'Email is sent with the settings saved below.'
  return hosted
    ? `Email is not set up for this install, ${NOTHING_SENT} Ask your Steward provider.`
    : `Email is not set up, ${NOTHING_SENT} Save a provider and a From Email below, then send a test.`
}

/** What sends this church's email, and a test to the signed-in person. */
export default function EmailTestPanel() {
  const { data: status } = useEmailStatus()
  const test = useSendTestEmail()

  return (
    <div className="mb-6 space-y-3 rounded-lg border border-[var(--st-border)] p-4">
      {status && (
        <p className="text-sm text-[var(--st-fg)]">{statusText(status.source, status.hosted)}</p>
      )}
      <Button type="button" variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
        {test.isPending ? 'Sending...' : 'Send a test email to me'}
      </Button>
      <p className="text-xs text-[var(--st-muted)]">The test uses what is saved, so save your changes first.</p>
      <div aria-live="polite">
        {test.data && (
          <p className="break-words text-sm text-[var(--st-fg)]">
            Test email sent to {test.data.sentTo}. Check your inbox.
          </p>
        )}
        {test.error && <p className="text-sm text-[var(--st-danger)]">{test.error.message}</p>}
      </div>
    </div>
  )
}
