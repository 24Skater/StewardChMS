import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import AdminSettingsPage from './AdminSettingsPage'

const saveSettings = vi.fn()
// One stable object: the forms reload whenever this reference changes
const settings = {}

vi.mock('@/hooks/useSettings', () => ({
  useSettings: () => ({ data: settings, isLoading: false }),
  useBulkUpdateSettings: () => ({ mutateAsync: saveSettings, isPending: false }),
}))

function openSecurityTab() {
  render(<AdminSettingsPage />)
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Security' }), { button: 0 })
}

const submit = () => fireEvent.submit(screen.getByRole('tabpanel').querySelector('form')!)

const savedValue = (key: string) =>
  saveSettings.mock.calls[0][0].settings.find((s: { key: string }) => s.key === key)?.value

describe('AdminSettingsPage blank security numbers', () => {
  beforeEach(() => saveSettings.mockReset().mockResolvedValue(undefined))

  it.each(['Session Timeout (days)', 'Minimum Password Length', 'Max Login Attempts'])(
    'does not save a blank "%s" as zero',
    async (label) => {
      openSecurityTab()
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } })

      submit()

      expect(await screen.findByText('Enter a number')).toBeInTheDocument()
      expect(saveSettings).not.toHaveBeenCalled()
    }
  )

  it('saves the security numbers that are filled in', async () => {
    openSecurityTab()
    fireEvent.change(screen.getByLabelText('Minimum Password Length'), {
      target: { value: '14' },
    })

    submit()

    await waitFor(() => expect(saveSettings).toHaveBeenCalled())
    expect(savedValue('password_min_length')).toBe(14)
    expect(savedValue('session_timeout')).toBe(7)
  })
})
