import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import InvoicesPage from './InvoicesPage'

const deleteInvoice = vi.fn()

vi.mock('../../hooks/useAccounting', () => ({
  useInvoices: () => ({
    data: {
      invoices: [
        { id: 'inv-1', status: 'draft', issuedAt: '2026-01-05T00:00:00.000Z', dueAt: null, totalCents: 500, vendor: null },
      ],
      page: 1,
      totalPages: 1,
    },
    isLoading: false,
    error: null,
  }),
  useDeleteInvoice: () => ({ mutateAsync: deleteInvoice }),
  useVendors: () => ({ data: { vendors: [] } }),
}))

describe('InvoicesPage delete', () => {
  it('announces a failed delete and keeps the row', async () => {
    deleteInvoice.mockRejectedValue(new Error('network down'))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <MemoryRouter>
        <InvoicesPage />
      </MemoryRouter>
    )

    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete the invoice. Try again.')
    expect(screen.getByRole('row', { name: /draft/i })).toBeInTheDocument()
  })
})
