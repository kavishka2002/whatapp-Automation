import { describe,expect,it } from 'vitest'
import { calculateOrderPrice,parsePageRanges } from '../src/services/pricing/pricing'
import type { PriceTable } from '../src/types/models'

const prices:PriceTable={a4_bw:1000,a4_colour:2500,a3_bw:2000,a3_colour:5000,a5_bw:700,a5_colour:1800,legal_bw:1200,legal_colour:3000,letter_bw:1000,letter_colour:2500,duplex_factor:1,minimum_cents:0}

describe('page ranges',()=>{
  it('expands and sorts ranges while removing duplicate pages',()=>expect(parsePageRanges('1-3,2,5',8)).toEqual([1,2,3,5]))
  it('accepts all pages',()=>expect(parsePageRanges('all',4)).toEqual([1,2,3,4]))
  it('rejects reversed and out-of-document ranges',()=>{expect(()=>parsePageRanges('5-2',8)).toThrow();expect(()=>parsePageRanges('1-9',8)).toThrow()})
})

describe('pricing',()=>{
  it('uses the saved per-side rate and copies',()=>expect(calculateOrderPrice(10,{paperSize:'A4',colour:'bw',copies:2,sides:'single',selectedPages:'all'},prices)).toBe(20000))
  it('charges only selected pages and applies the duplex factor',()=>expect(calculateOrderPrice(20,{paperSize:'A4',colour:'bw',copies:3,sides:'duplex',selectedPages:[1,2,3,4]}, {...prices,duplex_factor:0.85})).toBe(10200))
  it('enforces minimum price',()=>expect(calculateOrderPrice(1,{paperSize:'A5',colour:'bw',copies:1,sides:'single',selectedPages:'all'}, {...prices,minimum_cents:500})).toBe(700))
})
