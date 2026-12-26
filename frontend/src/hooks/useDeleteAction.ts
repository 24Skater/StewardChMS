import { useState } from 'react'
import { ApiClientError } from '@/lib/api'
import { failureMessage } from '@/lib/failure-message'

/** Runs a delete and keeps what the page has to say when it did not happen. */
export function useDeleteAction() {
  const [deleteError, setDeleteError] = useState('')

  /** True when it was deleted. */
  const runDelete = async (remove: () => Promise<unknown>, fallback: string) => {
    setDeleteError('')
    try {
      // TanStack Query holds a mutation while offline and sends it later, saying nothing.
      if (!navigator.onLine) throw new TypeError('offline')
      await remove()
      return true
    } catch (error) {
      console.error(fallback, error)
      // Deletes send no fields, so a 400 is the server's reason, not a validation list.
      const isReason = error instanceof ApiClientError && error.status === 400
      setDeleteError(isReason ? error.message : failureMessage(error, fallback))
      return false
    }
  }

  return { deleteError, runDelete }
}
