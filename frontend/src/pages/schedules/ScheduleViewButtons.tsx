import { useState } from 'react'
import { Button } from '@/components/ui/button'

interface ScheduleViewButtonsProps {
  calendarId: string
  periodId: string
  year: number
  month: number
  isPublished: boolean
  shareToken: string
}

const BUTTON_CLASS =
  'border-[var(--st-border)] bg-transparent text-[var(--st-fg)] hover:bg-[var(--st-surface-hover)]'

/** "View Calendar" and "Copy link": a private link for drafts, a public one once published. */
export function ScheduleViewButtons({
  calendarId, periodId, year, month, isPublished, shareToken,
}: ScheduleViewButtonsProps) {
  // Remembers which link was copied, so the label resets when publishing changes it
  const [copyResult, setCopyResult] = useState<{ url: string; ok: boolean } | null>(null)

  const path = isPublished
    ? `/kiosk/${shareToken}?month=${year}-${String(month).padStart(2, '0')}`
    : `/schedules/${calendarId}/periods/${periodId}/preview`
  const url = `${window.location.origin}${path}`
  const linkKind = isPublished ? 'Public' : 'Private'

  const handleCopy = async () => {
    try {
      // The clipboard is only available on localhost or HTTPS
      await navigator.clipboard.writeText(url)
      setCopyResult({ url, ok: true })
    } catch {
      setCopyResult({ url, ok: false })
    }
  }

  const current = copyResult?.url === url ? copyResult : null

  return (
    // Keep clicks from also opening the table row these buttons can sit in
    <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
      <Button asChild variant="outline" size="sm" className={BUTTON_CLASS}>
        <a href={path} target="_blank" rel="noreferrer">View Calendar</a>
      </Button>
      <Button variant="outline" size="sm" onClick={handleCopy} className={BUTTON_CLASS}>
        {current?.ok ? 'Link Copied' : `Copy ${linkKind} Link`}
      </Button>
      {current && !current.ok && (
        <input
          readOnly
          autoFocus
          value={url}
          aria-label={`${linkKind} calendar link`}
          onFocus={(e) => e.target.select()}
          className="w-72 rounded border border-[var(--st-border)] bg-[var(--st-surface)] px-2 py-1 text-xs text-[var(--st-fg)]"
        />
      )}
    </div>
  )
}
