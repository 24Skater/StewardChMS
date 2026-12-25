import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { FormError } from '../../components/ui/form-error'
import { failureMessage } from '../../lib/failure-message'
import { useResendMessage } from '../../hooks/useCommunications'

const people = (count: number) => (count === 1 ? '1 person' : `${count} people`)

interface SendAgainProps {
  messageId: string
  failed: number
  /** Counted within `failed`, as is `cannotEmail`. */
  unknown: number
  cannotEmail: number
}

/** Offers to send again to those a message did not reach. */
export function SendAgain({ messageId, failed, unknown, cannotEmail }: SendAgainProps) {
  const [includeUnknown, setIncludeUnknown] = useState(false)
  const resend = useResendMessage(messageId)
  const notReached = failed - unknown - cannotEmail
  const count = notReached + (includeUnknown ? unknown : 0)

  return (
    <div className="mb-6 space-y-3">
      {failed > 0 && (
        <div className="space-y-3 rounded-lg border border-[var(--st-border)] bg-[var(--st-surface)] p-4 text-[var(--st-fg)]">
          {notReached > 0 && <p>{people(notReached)} did not get this message.</p>}
          {unknown > 0 && (
            <>
              <p>We cannot tell whether {people(unknown)} got it.</p>
              <label className="flex items-start gap-2">
                <Checkbox checked={includeUnknown} onCheckedChange={(value) => setIncludeUnknown(value === true)} />
                <span>Also send to {unknown === 1 ? 'that person' : 'those people'}. They may get it twice.</span>
              </label>
            </>
          )}
          {cannotEmail > 0 && (
            <p>
              {people(cannotEmail)} cannot be emailed: there is no email address, email is turned off, they have
              unsubscribed, or they are marked inactive.
            </p>
          )}
          {notReached + unknown > 0 && (
            <Button disabled={count === 0 || resend.isPending} onClick={() => resend.mutate(includeUnknown)}>
              {count === 0 ? 'Send again' : `Send again to ${people(count)}`}
            </Button>
          )}
        </div>
      )}
      {resend.data && (
        <p role="status" className="text-[var(--st-fg)]">
          Sending again to {people(resend.data.sending)}.
        </p>
      )}
      <FormError message={resend.error ? failureMessage(resend.error, resend.error.message) : ''} />
    </div>
  )
}
