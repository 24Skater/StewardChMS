import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import { numberField, optionalPositiveInteger } from './form-numbers'

describe('numberField', () => {
  const form = z.object({
    optional: optionalPositiveInteger(),
    defaulted: numberField(z.coerce.number().default(587)),
    required: numberField(z.coerce.number({ error: 'Enter a number' })),
  })

  it.each(['', null, undefined])('treats %j as not filled in', (blank) => {
    const result = form.safeParse({ optional: blank, defaulted: blank, required: 1 })

    expect(result.data).toEqual({ optional: undefined, defaulted: 587, required: 1 })
  })

  it('accepts a form where an optional field is missing altogether', () => {
    expect(form.safeParse({ required: '3' }).data).toEqual({ defaulted: 587, required: 3 })
  })

  it('asks for a required number instead of assuming zero', () => {
    const result = form.safeParse({ required: '' })

    expect(result.error?.issues.map((i) => [i.path[0], i.message])).toEqual([
      ['required', 'Enter a number'],
    ])
  })

  it('keeps a zero that was typed', () => {
    expect(form.safeParse({ defaulted: '0', required: '0' }).data).toMatchObject({
      defaulted: 0,
      required: 0,
    })
  })

  it.each(['0', '-1', '1.5', 'abc'])('explains why "%s" is not a positive whole number', (bad) => {
    const result = form.safeParse({ optional: bad, required: 1 })

    expect(result.error?.issues[0].message).toBe('Enter a whole number above 0')
  })
})
