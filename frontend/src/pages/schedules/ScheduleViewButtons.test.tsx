import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ScheduleViewButtons } from './ScheduleViewButtons'

const writeText = vi.fn()

const props = {
  calendarId: 'cal1',
  periodId: 'per1',
  year: 2027,
  month: 1,
  shareToken: 'tok123',
}

const privatePath = '/schedules/cal1/periods/per1/preview'
const publicPath = '/kiosk/tok123?month=2027-01'

describe('ScheduleViewButtons', () => {
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  })

  it('links a draft to the private preview and never exposes the share token', () => {
    const { container } = render(<ScheduleViewButtons {...props} isPublished={false} />)

    expect(screen.getByRole('link', { name: 'View Calendar' })).toHaveAttribute('href', privatePath)
    expect(screen.getByRole('button', { name: 'Copy Private Link' })).toBeInTheDocument()
    expect(container.innerHTML).not.toContain('tok123')
  })

  it('links a published month to the public calendar for that month', () => {
    render(<ScheduleViewButtons {...props} isPublished />)

    expect(screen.getByRole('link', { name: 'View Calendar' })).toHaveAttribute('href', publicPath)
    expect(screen.getByRole('button', { name: 'Copy Public Link' })).toBeInTheDocument()
  })

  it('copies the full URL and confirms it', async () => {
    render(<ScheduleViewButtons {...props} isPublished />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy Public Link' }))

    expect(await screen.findByRole('button', { name: 'Link Copied' })).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${publicPath}`)
  })

  it('offers the link as selectable text when the clipboard is unavailable', async () => {
    writeText.mockRejectedValue(new Error('insecure context'))
    render(<ScheduleViewButtons {...props} isPublished={false} />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy Private Link' }))

    expect(await screen.findByLabelText('Private calendar link')).toHaveValue(
      `${window.location.origin}${privatePath}`
    )
  })

  it('drops the "copied" label once publishing changes the link', async () => {
    const { rerender } = render(<ScheduleViewButtons {...props} isPublished={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy Private Link' }))
    await screen.findByRole('button', { name: 'Link Copied' })

    rerender(<ScheduleViewButtons {...props} isPublished />)

    expect(screen.getByRole('button', { name: 'Copy Public Link' })).toBeInTheDocument()
  })

  it('does not pass clicks on to a surrounding table row', () => {
    const onRowClick = vi.fn()
    render(
      <div onClick={onRowClick}>
        <ScheduleViewButtons {...props} isPublished />
      </div>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy Public Link' }))
    fireEvent.click(screen.getByRole('link', { name: 'View Calendar' }))

    expect(onRowClick).not.toHaveBeenCalled()
  })
})
