import {afterEach,describe,expect,it,vi} from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {PrintFlowDatabase} from '../src/services/database/database'

let root='',db:PrintFlowDatabase|null=null
afterEach(()=>{vi.restoreAllMocks();db?.close();db=null;if(root)fs.rmSync(root,{recursive:true,force:true});root=''})
describe('bounded dashboard loading',()=>{
  it('loads files in bulk and preserves the same record as an individual QR lookup',()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printflow-loading-'));db=new PrintFlowDatabase(path.join(root,'shop.db'))
    const customer=db.ensureCustomer('94770000888','Loading test')
    for(let index=0;index<25;index++){
      const order=db.createOrder(customer,{id:`photo-${index}`,name:`photo-${index}.png`,path:'/test/photo.png',mime:'image/png',bytes:100,pages:1})
      db.addFileToOrder(order,{id:`extra-${index}`,name:'extra.png',path:'/test/extra.png',mime:'image/png',bytes:100,pages:1})
      db.updateOrder(order,{status:index%2?'Ready':'Pending Approval',selected_pages:'2',total_cents:2000})
    }
    const queries=vi.spyOn(db.db,'prepare')
    const orders=db.listOrders()
    expect(queries).toHaveBeenCalledTimes(2)
    expect(orders).toHaveLength(25)
    expect(orders[0].fileCount).toBe(2)
    expect(orders[0].imageOnly).toBe(true)
    expect(orders[0].files[0].settings.pageMode).toBe('none')
    expect(orders[0].files[1].settings.selectedPages).toBe('1')
    expect(orders[0]).toEqual(db.getOrderRecord(orders[0].id))
    queries.mockClear()
    const dashboard=db.dashboard('connected',true)
    expect(queries).toHaveBeenCalledTimes(5)
    expect(dashboard.recentOrders).toHaveLength(6)
    expect(dashboard.recentOrders.map(order=>order.id)).toEqual(orders.slice(0,6).map(order=>order.id))
    expect(dashboard.pendingOrders).toBe(13)
    expect(dashboard.completedOrders).toBe(12)
    expect(db.listOrders('Ready')).toHaveLength(12)
  })
})
