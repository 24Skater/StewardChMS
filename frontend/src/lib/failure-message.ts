import { ApiClientError } from '@/lib/api'

/**
 * What a page says after a request failed. Empty for a subscription refusal,
 * which the notice has already explained. A 409 carries the server's reason.
 */
export function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    if (error.status === 402) return ''
    if (error.status === 409) return error.message
  }
  return fallback
}
