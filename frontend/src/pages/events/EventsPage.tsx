import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useEvents } from '../../hooks/useEvents'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table'
import { Badge } from '../../components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card'
import { DatePicker } from '../../components/ui/date-picker'
import { getEvents } from '@/lib/api'
import { downloadCSV, generateExportFilename, formatDateTime, formatBoolean } from '@/lib/csv'
import { FormError } from '@/components/ui/form-error'
import { failureMessage } from '@/lib/failure-message'

export default function EventsPage() {
  const [exportError, setExportError] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [category, setCategory] = useState('')
  const [page, setPage] = useState(1)

  const { data, isLoading, error } = useEvents({
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    category: category || undefined,
    page,
    limit: 20,
  })
  const [isExporting, setIsExporting] = useState(false)

  const handleExport = async () => {
    setIsExporting(true)
    setExportError('')
    try {
      const allData = await getEvents({
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        category: category || undefined,
        limit: 10000,
      })

      const headers = [
        'Title',
        'Category',
        'Location',
        'Start Date',
        'End Date',
        'Recurrence Rule',
        'Is Recurring',
        'Description',
        'Created At',
      ]

      const rows = allData.events.map(event => [
        event.title,
        event.category || '',
        event.location || '',
        formatDateTime(event.startDatetime),
        formatDateTime(event.endDatetime),
        event.recurrenceRule || 'One-time',
        formatBoolean(event.isRecurring),
        event.description || '',
        formatDateTime(event.createdAt),
      ])

      downloadCSV(generateExportFilename('events'), headers, rows)
    } catch (error) {
      console.error('Export failed:', error)
      setExportError(failureMessage(error, 'Could not export events. Try again.'))
    } finally {
      setIsExporting(false)
    }
  }

  const formatDate = (dateString: string | null) => {
    if (!dateString) return '-'
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center max-md:flex-wrap max-md:gap-3">
        <h1 className="text-3xl font-bold text-[var(--st-fg)]">Events</h1>
        <div className="flex gap-3 max-md:flex-wrap">
          <Button
            variant="outline"
            onClick={handleExport}
            disabled={isExporting}
            className="border-[var(--st-border)] bg-transparent text-[var(--st-fg)] hover:bg-[var(--st-surface-hover)]"
          >
            {isExporting ? 'Exporting...' : 'Export CSV'}
          </Button>
          <Link to="/events/new">
            <Button className="bg-[var(--st-primary)] text-[var(--st-primaryFg)] hover:bg-[var(--st-primary-hover)]">
              Create Event
            </Button>
          </Link>
        </div>
      </div>

      <FormError message={exportError} />

      {/* Filters */}
      <Card className="border-[var(--st-border)] bg-[var(--st-surface)]/50">
        <CardHeader>
          <CardTitle className="text-lg text-[var(--st-fg)]">Filters</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1 text-[var(--st-fg)]">From Date</label>
              <DatePicker
                value={dateFrom}
                onChange={setDateFrom}
                placeholder="Select start date"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1 text-[var(--st-fg)]">To Date</label>
              <DatePicker
                value={dateTo}
                onChange={setDateTo}
                placeholder="Select end date"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1 text-[var(--st-fg)]">Category</label>
              <Input
                placeholder="Filter by category..."
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="border-[var(--st-border)] bg-[var(--st-surface)] text-[var(--st-fg)]"
              />
            </div>
            <div className="flex items-end">
              <Button
                variant="outline"
                onClick={() => {
                  setDateFrom('')
                  setDateTo('')
                  setCategory('')
                  setPage(1)
                }}
                className="border-[var(--st-border)] bg-transparent text-[var(--st-fg)] hover:bg-[var(--st-surface-hover)]"
              >
                Clear Filters
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Error state */}
      {error && (
        <div className="bg-red-500/10 text-red-500 p-4 rounded-lg border border-red-500/50">
          Error loading events: {error.message}
        </div>
      )}

      {/* Loading state */}
      {isLoading && (
        <div className="text-center py-8 text-[var(--st-muted)]">Loading events...</div>
      )}

      {/* Events table */}
      {data && (
        <>
          <Card className="border-[var(--st-border)] bg-[var(--st-surface)]/50">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--st-border)]">
                  <TableHead className="text-[var(--st-muted)]">Title</TableHead>
                  <TableHead className="text-[var(--st-muted)]">Category</TableHead>
                  <TableHead className="text-[var(--st-muted)]">Location</TableHead>
                  <TableHead className="text-[var(--st-muted)]">Start Date</TableHead>
                  <TableHead className="text-[var(--st-muted)]">Type</TableHead>
                  <TableHead className="text-right text-[var(--st-muted)]">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.events.length === 0 ? (
                  <TableRow className="border-[var(--st-border)]">
                    <TableCell colSpan={6} className="text-center py-8 text-[var(--st-muted)]">
                      No events found
                    </TableCell>
                  </TableRow>
                ) : (
                  data.events.map((event) => (
                    <TableRow key={event.id} className="border-[var(--st-border)]">
                      <TableCell className="font-medium text-[var(--st-fg)]">
                        <Link
                          to={`/events/${event.id}`}
                          className="text-[var(--st-link)] hover:underline"
                        >
                          {event.title}
                        </Link>
                      </TableCell>
                      <TableCell className="text-[var(--st-fg)]">
                        {event.category && (
                          <Badge variant="secondary">{event.category}</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-[var(--st-fg)]">{event.location || '-'}</TableCell>
                      <TableCell className="text-[var(--st-fg)]">{formatDate(event.startDatetime)}</TableCell>
                      <TableCell>
                        {event.isRecurring ? (
                          <Badge variant="outline">Recurring</Badge>
                        ) : (
                          <Badge variant="outline">One-time</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Link to={`/events/${event.id}`}>
                          <Button variant="ghost" size="sm" className="text-[var(--st-muted)] hover:text-[var(--st-fg)]">
                            View
                          </Button>
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </Card>

          {/* Pagination */}
          {data.totalPages > 1 && (
            <div className="flex justify-center gap-2 mt-4">
              <Button
                variant="outline"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="border-[var(--st-border)] text-[var(--st-fg)]"
              >
                Previous
              </Button>
              <span className="flex items-center px-4 text-[var(--st-fg)]">
                Page {page} of {data.totalPages}
              </span>
              <Button
                variant="outline"
                onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                disabled={page === data.totalPages}
                className="border-[var(--st-border)] text-[var(--st-fg)]"
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
