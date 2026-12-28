import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { PrintFlowDatabase } from '../src/services/database/database'
import { PickupTicketService } from '../src/services/orders/pickup-ticket'

let root=''
let database:PrintFlowDatabase|null=null
afterEach(()=>{database?.close();database=null;if(root)fs.rmSync(root,{recursive:true,force:true});root=''})

describe('QR pickup tickets',()=>{
  it('creates a one-page PDF after Ready and reuses it on retries',async()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-ticket-'))
    database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('94770000001','Ticket Customer')
    const id=database.createOrder(customer,{id:'file-1',name:'Assignment.pdf',path:path.join(root,'source.pdf'),mime:'application/pdf',bytes:100,pages:8})
    database.updateOrder(id,{status:'Ready',total_cents:2000})
    const tickets=new PickupTicketService(database,path.join(root,'pickup-tickets'))
    const first=await tickets.getOrCreate('PF-0001')
    const second=await tickets.getOrCreate('PF-0001')
    expect(second.path).toBe(first.path)
    expect(fs.existsSync(first.path)).toBe(true)
    const pdf=await PDFDocument.load(fs.readFileSync(first.path))
    expect(pdf.getPageCount()).toBe(1)
    expect(database.pickupTicket(id)?.file_path).toBe(first.path)
    expect(database.pickupTicket(id)?.sent_at).toBeNull()
  })

  it('can make the order QR ticket after confirmation before the order is Ready',async()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-ticket-'))
    database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('94770000002','Ticket Customer')
    const orderId=database.createOrder(customer,{id:'file-2',name:'Assignment.pdf',path:path.join(root,'source.pdf'),mime:'application/pdf',bytes:100,pages:1})
    database.updateOrder(orderId,{status:'Pending Approval'})
    const tickets=new PickupTicketService(database,path.join(root,'pickup-tickets'))
    expect(database.pendingOrderQrCodes()).toEqual(['PF-0001'])
    const ticket=await tickets.getOrCreate('PF-0001')
    expect(path.basename(ticket.path)).toBe('PF-0001-order-qr.pdf')
    expect(fs.existsSync(ticket.path)).toBe(true)
    database.markPickupTicketSent(orderId)
    expect(database.pendingOrderQrCodes()).toEqual([])
  })

  it('does not create an order QR before customer confirmation',async()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-ticket-'))
    database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('94770000003','Ticket Customer')
    database.createOrder(customer,{id:'file-3',name:'Draft.pdf',path:path.join(root,'source.pdf'),mime:'application/pdf',bytes:100,pages:1})
    const tickets=new PickupTicketService(database,path.join(root,'pickup-tickets'))
    await expect(tickets.getOrCreate('PF-0001')).rejects.toThrow('after the customer confirms')
  })
})
