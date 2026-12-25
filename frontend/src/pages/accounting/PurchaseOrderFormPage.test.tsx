import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import PurchaseOrderFormPage from './PurchaseOrderFormPage'

vi.mock('../../hooks/useAccounting', () => ({
  useCreatePurchaseOrder: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useVendors: () => ({ data: { vendors: [] }, isLoading: false }),
}))

describe('PurchaseOrderFormPage at 320px', () => {
  it('stacks every form grid into one column so nothing is squeezed', () => {
    const { container } = render(
      <MemoryRouter>
        <PurchaseOrderFormPage />
      </MemoryRouter>
    )

    const grids = container.querySelectorAll('form .grid')
    expect(grids.length).toBeGreaterThan(0)
    grids.forEach((grid) => expect(grid).toHaveClass('grid-cols-1'))
  })
})
