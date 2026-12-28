import type { PriceTable } from '../../types/models'

export interface PrintSettings { paperSize:string; colour:'bw'|'colour'; copies:number; sides:'single'|'duplex'; selectedPages:'all'|number[] }
export function parsePageRanges(input:string,totalPages:number):number[] {
  if(!Number.isInteger(totalPages)||totalPages<1) throw new Error('Document page count is invalid')
  const normalized=input.trim().toLowerCase()
  if(normalized==='all'||normalized==='all pages') return Array.from({length:totalPages},(_,i)=>i+1)
  if(!normalized) throw new Error('Enter one or more page numbers or ranges')
  const out=new Set<number>()
  for(const token of normalized.split(',')) {
    const part=token.trim(); const m=part.match(/^(\d+)(?:\s*-\s*(\d+))?$/)
    if(!m) throw new Error(`Invalid page range: ${part}`)
    const a=Number(m[1]),b=Number(m[2]??m[1]); if(a<1||b<a||b>totalPages) throw new Error(`Pages must be between 1 and ${totalPages}`)
    for(let p=a;p<=b;p++)out.add(p)
  }
  return [...out].sort((a,b)=>a-b)
}
export function calculatePrice(settings:PrintSettings, prices:PriceTable):number {
  if(!Number.isInteger(settings.copies)||settings.copies<1) throw new Error('Copies must be at least 1')
  const key=`${settings.paperSize.toLowerCase()}_${settings.colour}` as keyof PriceTable
  const perSide=prices[key]
  if(typeof perSide!=='number') throw new Error(`Pricing is not configured for ${settings.paperSize} ${settings.colour}`)
  const pageCount=settings.selectedPages==='all'?0:settings.selectedPages.length
  const count=pageCount
  const charge=Math.ceil(count*perSide*(settings.sides==='duplex'?(prices.duplex_factor||1):1))
  return Math.max(Math.round(charge*settings.copies),Math.round(prices.minimum_cents||0))
}
export function calculateOrderPrice(pageCount:number, settings:Omit<PrintSettings,'selectedPages'> & {selectedPages:'all'|number[]}, prices:PriceTable):number {
  const selected=settings.selectedPages==='all'?Array.from({length:pageCount},(_,i)=>i+1):settings.selectedPages
  return calculatePrice({...settings,selectedPages:selected},prices)
}
export const money = (cents:number) => new Intl.NumberFormat('en-LK',{style:'currency',currency:'LKR'}).format(cents/100)
