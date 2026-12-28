import { describe, expect, it } from 'vitest'
import { normalizeOrderCode } from '../src/services/orders/order-code'

describe('job number lookup', () => {
  it.each(['PF-0001', 'pf0001', '1', ' 0001 '])('normalizes %s to an order code', input => {
    expect(normalizeOrderCode(input)).toBe('PF-0001')
  })

  it('rejects strings that are not job numbers', () => {
    expect(() => normalizeOrderCode('assignment.pdf')).toThrow('valid job number')
  })
})
