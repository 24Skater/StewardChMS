import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useSetupSummary } from './useSetup'

afterEach(() => vi.unstubAllGlobals())

describe('useSetupSummary', () => {
  it('asks again each time the wizard opens, however recent the last answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ church: { name: 'New' } }) }))
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 1000 * 60 * 5 } } })
    client.setQueryData(['setup', 'summary'], { church: { name: 'Old' } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(() => useSetupSummary(), { wrapper })

    await waitFor(() => expect(result.current.isFetchedAfterMount).toBe(true))
    expect(result.current.data?.church?.name).toBe('New')
  })
})
