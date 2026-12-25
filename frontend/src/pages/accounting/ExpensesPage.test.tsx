import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ExpensesPage from './ExpensesPage'
import { ApiClientError } from '@/lib/api'

const deleteExpense = vi.fn()

vi.mock('../../hooks/useAccounting', () => ({
  useExpenses: () => ({
    data: {
      expenses: [
        {
          id: 'exp-1',
          expenseDate: '2026-01-05T00:00:00.000Z',
          category: 'Supplies',
          amountCents: 1250,
          createdAt: '2026-01-05T00:00:00.000Z',
          vendor: null,
          fund: null,
        },
      ],
      page: 1,
      totalPages: 1,
    },
    isLoading: false,
    error: null,
  }),
  useDeleteExpense: () => ({ mutateAsync: deleteExpense }),
  useFunds: () => ({ data: { funds: [] } }),
  useVendors: () => ({ data: { vendors: [] } }),
}))

function renderPage() {
  return render(
    <MemoryRouter>
      <ExpensesPage />
    </MemoryRouter>
  )
}

describe('ExpensesPage delete', () => {
  beforeEach(() => {
    deleteExpense.mockReset()
    vi.restoreAllMocks()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('shows the server reason and keeps the row when the delete fails', async () => {
    deleteExpense.mockRejectedValue(new ApiClientError(409, { error: 'Expense is linked to a closed period' }))
    renderPage()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete' }))

    expect(await screen.findByText('Expense is linked to a closed period')).toBeInTheDocument()
    expect(screen.getByText('Supplies')).toBeInTheDocument()
  })

  it('shows a plain message when the failure has no reason from the server', async () => {
    deleteExpense.mockRejectedValue(new Error('network down'))
    renderPage()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() =>
      expect(screen.getByText('Could not delete the expense. Try again.')).toBeInTheDocument()
    )
    expect(screen.getByText('Supplies')).toBeInTheDocument()
  })

  it('says so at once when the browser is offline, instead of queueing the delete', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderPage()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete the expense. Try again.')
    expect(deleteExpense).not.toHaveBeenCalled()
  })
})
