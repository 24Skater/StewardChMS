/** An error beside the thing that failed, read out when it appears. */
export function FormError({ message }: { message: string }) {
  if (!message) return null
  return (
    <p
      role="alert"
      className="rounded-lg border border-[var(--st-danger)]/50 bg-[var(--st-danger)]/10 p-3 text-sm text-[var(--st-danger)]"
    >
      {message}
    </p>
  )
}
