import { z } from 'zod'

/**
 * Wraps the schema of a number input so that a blank box means "not filled in".
 *
 * A blank input reads as "", and `Number("")` is 0. Coercing it directly either
 * rejects the form because 0 is not positive, or, where 0 is allowed, saves a
 * zero nobody typed. With this, the wrapped schema sees `undefined` and decides
 * for itself what that means:
 *
 * - `z.coerce.number().optional()`     the field is left empty
 * - `z.coerce.number().default(1)`     the default is used
 * - `z.coerce.number({ error: '…' })`  the field is required, with that message
 */
export function numberField<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === '' || value === null ? undefined : value), schema)
}

/** An optional whole number of at least 1, such as a capacity or a tempo. */
export function optionalPositiveInteger() {
  const error = 'Enter a whole number above 0'
  return numberField(z.coerce.number({ error }).int(error).positive(error).optional())
}
