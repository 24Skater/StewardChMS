// What a family at the check-in kiosk may read when the server refuses for billing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { apiRequest } from '@/lib/api'
import { WriteRefusedNotice } from '@/components/layout/SubscriptionNotice'
import KioskModePage from './KioskModePage'

const NEUTRAL = 'Check-in is not available right now. Please ask a staff member.'
const BILLING_WORDS = /billing|subscription|lapsed|unpaid|payment|\bplan\b|read-only/i

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const refused = () =>
  json(402, {
    error: "This church's Steward subscription is read-only, so nothing can be changed.",
    code: 'subscription_read_only',
    billingUrl: 'https://console.example.org/dashboard',
  })
const occurrence = { id: 'o', startsAt: '2026-01-04T10:00:00Z', event: { id: 'e', title: 'Sunday' } }
const child = { id: 'c', firstName: 'Ada', lastName: 'Lee', allergies: null, medicalNotes: null }

/** Answers by path; anything not listed is refused for billing. */
const serve = (ok: Record<string, unknown> = {}) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = Object.keys(ok).find((p) => url.includes(p))
      return path ? json(200, ok[path]) : refused()
    })
  )

const renderKiosk = (path = '/kids-checkin/kiosk') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <WriteRefusedNotice />
      <KioskModePage />
    </MemoryRouter>
  )

const click = async (name: RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

const enterPhone = async () => {
  fireEvent.change(screen.getByPlaceholderText('(555) 123-4567'), {
    target: { value: '5551234567' },
  })
  await click(/^check in$/i)
}

const expectNeutralOnly = () => {
  expect(screen.getByRole('alert')).toHaveTextContent(NEUTRAL)
  expect(document.body.textContent).not.toMatch(BILLING_WORDS)
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
}

describe('kiosk privacy', () => {
  beforeEach(() => localStorage.setItem('kiosk_token', 'kiosk'))
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('refused activation', async () => {
    localStorage.removeItem('kiosk_token')
    serve()
    renderKiosk()
    await click(/activate kiosk/i)
    expectNeutralOnly()
  })

  it('refused phone lookup', async () => {
    serve()
    renderKiosk()
    await enterPhone()
    expectNeutralOnly()
  })

  it('refused check-in', async () => {
    serve({ '/occurrences': [occurrence], '/lookup': { children: [child] } })
    renderKiosk()
    await enterPhone()
    await click(/ada/i)
    await click(/confirm check-in/i)
    expectNeutralOnly()
  })

  it('refused check-out', async () => {
    serve({ '/occurrences': [] })
    renderKiosk()
    await click(/^check out$/i)
    fireEvent.change(screen.getByPlaceholderText('XXXX'), { target: { value: 'AB12' } })
    await click(/^check out$/i)
    expectNeutralOnly()
  })

  it.each(['/kids-checkin/kiosk', '/Kids-Checkin/Kiosk/', '/kiosk/schedule-token'])(
    'shows no notice for another refused request on %s',
    async (path) => {
      serve({ '/occurrences': [] })
      renderKiosk(path)
      await act(async () => {
        await apiRequest('/auth/me').catch(() => {})
      })
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(document.body.textContent).not.toMatch(BILLING_WORDS)
    }
  )
})
