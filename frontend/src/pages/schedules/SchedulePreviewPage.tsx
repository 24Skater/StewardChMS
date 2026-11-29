import { Link, useParams } from 'react-router-dom'
import { useMinistryCalendar, usePeriod } from '@/hooks/useSchedules'
import { useKioskTheme } from '@/hooks/useKioskTheme'
import { ScheduleCalendar } from './ScheduleKioskPage'

/**
 * Private calendar view of one schedule period. It sits behind sign-in, so a
 * draft can be reviewed without being exposed on the public share link.
 */
function SchedulePreviewPage() {
  const { id: calendarId = '', periodId = '' } = useParams<{ id: string; periodId: string }>()
  const { data: calendar, error: calendarError } = useMinistryCalendar(calendarId)
  const { data: period, error: periodError } = usePeriod(calendarId, periodId)
  const { isDark, toggle } = useKioskTheme()

  if (calendarError || periodError) {
    return <div className="p-8 text-center text-red-500">Error loading calendar</div>
  }
  if (!calendar || !period) {
    return <div className="p-8 text-center text-[var(--st-muted)]">Loading calendar...</div>
  }

  const slots = [...period.slots]
    .sort((a, b) => a.slotDate.localeCompare(b.slotDate))
    .map((slot) => ({
      slotDate: slot.slotDate.slice(0, 10),
      label: slot.label,
      assignedMember: slot.assignment
        ? `${slot.assignment.member.firstName} ${slot.assignment.member.lastName}`
        : null,
    }))

  return (
    <>
      <div className="flex items-center justify-between gap-4 bg-amber-400 px-4 py-2 text-sm text-gray-900">
        <span className="font-semibold">
          {period.status === 'published'
            ? 'Private view (sign-in required). This month is published.'
            : 'Private draft preview (sign-in required). Not published yet.'}
        </span>
        <Link to={`/schedules/${calendarId}/periods/${periodId}`} className="underline">
          Back to schedule
        </Link>
      </div>
      <ScheduleCalendar
        schedule={{ calendarName: calendar.name, slots }}
        monthKey={`${period.year}-${String(period.month).padStart(2, '0')}`}
        isDark={isDark}
        toggle={toggle}
      />
    </>
  )
}

export default SchedulePreviewPage
