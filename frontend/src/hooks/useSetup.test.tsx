import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useCompleteSetup, useSetupStep2, useSetupStep3, useSetupStep4 } from './useSetup'
import { removeToken, setToken } from '@/lib/api'

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
)

describe('the setup wizard after step 1', () => {
  afterEach(() => {
    removeToken()
    vi.unstubAllGlobals()
  })

  // Over plain http the Secure session cookie is dropped, so the token must go too.
  it.each([useSetupStep2, useSetupStep3, useSetupStep4, useCompleteSetup])('sends the sign-in (%o)', async (useStep) => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) })
    vi.stubGlobal('fetch', fetch)
    setToken('abc')
    const { result } = renderHook(() => useStep(), { wrapper })

    await result.current.mutateAsync({} as never)

    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer abc')
  })
})
