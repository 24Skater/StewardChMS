import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchPublicSchedule } from './schedules'

const slot = { slotDate: '2027-01-03', label: 'Morning', assignedMember: 'Ana S.' }

function stubFetch(ok: boolean) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok,
    json: () => Promise.resolve({ success: true, calendarName: 'Worship Leaders', data: [slot] }),
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('fetchPublicSchedule', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('calls the /public route, which is not under /api', async () => {
    const fetchMock = stubFetch(true)

    await fetchPublicSchedule('tok123')

    expect(fetchMock).toHaveBeenCalledWith('/public/schedule/tok123')
  })

  it('passes the requested month through', async () => {
    const fetchMock = stubFetch(true)

    await fetchPublicSchedule('tok123', '2027-01')

    expect(fetchMock).toHaveBeenCalledWith('/public/schedule/tok123?month=2027-01')
  })

  it('maps the response onto the shape the calendar renders', async () => {
    stubFetch(true)

    await expect(fetchPublicSchedule('tok123')).resolves.toEqual({
      calendarName: 'Worship Leaders',
      slots: [slot],
    })
  })

  it('rejects when the link is not found', async () => {
    stubFetch(false)

    await expect(fetchPublicSchedule('nope')).rejects.toThrow('Schedule not found')
  })
})
