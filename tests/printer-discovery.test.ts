import {afterEach,describe,expect,it,vi} from 'vitest'
import {PrintingService,type Printer} from '../src/services/printing/printing'
import type {PrintFlowDatabase} from '../src/services/database/database'
import type {DocumentService} from '../src/services/documents/documents'
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers()})
describe('printer discovery cache',()=>{
  it('shares concurrent discovery, reuses recent data and allows forced checks before printing',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-29T10:00:00Z'))
    const service=new PrintingService({} as PrintFlowDatabase,{} as DocumentService,'/test')
    let finish!:(value:Printer[])=>void
    const discover=vi.spyOn(service as any,'discoverPrinters').mockImplementation(()=>new Promise(resolve=>{finish=resolve}))
    const first=service.refreshPrinters(),second=service.refreshPrinters()
    expect(second).toBe(first);expect(discover).toHaveBeenCalledTimes(1)
    finish([]);await first
    await service.refreshPrinters();expect(discover).toHaveBeenCalledTimes(1)
    const forced=service.refreshPrinters(true);expect(discover).toHaveBeenCalledTimes(2);finish([]);await forced
    vi.advanceTimersByTime(15001)
    const expired=service.refreshPrinters();expect(discover).toHaveBeenCalledTimes(3);finish([]);await expired
  })
  it('retries after a failed discovery instead of caching a failure',async()=>{
    const service=new PrintingService({} as PrintFlowDatabase,{} as DocumentService,'/test')
    const discover=vi.spyOn(service as any,'discoverPrinters').mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([])
    await expect(service.refreshPrinters()).rejects.toThrow('Offline')
    await expect(service.refreshPrinters()).resolves.toEqual([])
    expect(discover).toHaveBeenCalledTimes(2)
  })
})
