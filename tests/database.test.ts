import { afterEach,describe,expect,it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrintFlowDatabase } from '../src/services/database/database'

let root='';let database:PrintFlowDatabase|null=null
afterEach(()=>{database?.close();database=null;if(root)fs.rmSync(root,{recursive:true,force:true});root=''})

describe('local database',()=>{
  it('counts daily income by payment verification in Sri Lanka time, independently of order creation',()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printflow-income-'));database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('94770000999','Income test')
    const create=(id:string,total:number)=>{
      const order=database!.createOrder(customer,{id,name:`${id}.pdf`,path:path.join(root,`${id}.pdf`),mime:'application/pdf',bytes:100,pages:1})
      database!.updateOrder(order,{status:'Awaiting Payment',total_cents:total})
      return order
    }
    const olderOrder=create('older-order',6000)
    database.db.prepare("UPDATE orders SET created_at=datetime('now','-3 days') WHERE id=?").run(olderOrder)
    database.verifyPayment(olderOrder,'cash','Received today')
    const priorPayment=create('prior-payment',3000)
    database.verifyPayment(priorPayment,'bank_transfer','Received before today')
    database.db.prepare("UPDATE payments SET verified_at=datetime(date('now','+5 hours','+30 minutes'),'-5 hours','-30 minutes','-1 second') WHERE order_id=?").run(priorPayment)
    const unpaid=create('unpaid',9000)
    database.db.prepare("INSERT INTO payments(order_id,method,amount_cents,status) VALUES(?,'bank_transfer',9000,'pending')").run(unpaid)
    const dashboard=database.dashboard('disconnected',false)
    expect(dashboard.todayIncomeCents).toBe(6000)
    expect(dashboard.totalIncomeCents).toBe(9000)
    expect(()=>database!.verifyPayment(olderOrder,'cash','Duplicate')).toThrow()
  })
  it('persists a customer session and deduplicates WhatsApp message ids',()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-test-'));database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('94770000000','Customer One')
    database.setSession(customer,'copies',{orderId:9})
    expect(database.saveMessage('wa-message-1',customer,'in','two copies')).toBe(true)
    expect(database.saveMessage('wa-message-1',customer,'in','two copies')).toBe(false)
    database.close();database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    expect(database.session(customer).state).toBe('copies')
    expect(database.findCustomer('94770000000')?.id).toBe(customer)
  })
  it('creates stable human order codes and keeps statuses queryable',()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-test-'));database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('94771111111','Customer Two')
    const orderId=database.createOrder(customer,{id:'f-1',name:'job.pdf',path:path.join(root,'job.pdf'),mime:'application/pdf',bytes:100,pages:3})
    expect(database.rawOrder(orderId).order_code).toBe('PF-0001')
    database.updateOrder(orderId,{status:'Pending Approval',copies:2,total_cents:6000})
    expect(database.listOrders('Pending Approval')[0].totalCents).toBe(6000)
  })
  it('persists the original WhatsApp chat address for replies to linked-device IDs',()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-test-'));database=new PrintFlowDatabase(path.join(root,'shop.sqlite3'))
    const customer=database.ensureCustomer('169282528903373','Customer Three')
    database.setWhatsAppJid(customer,'169282528903373@lid')
    expect(database.whatsappJid('169282528903373')).toBe('169282528903373@lid')
    expect(database.whatsappJid('+169282528903373')).toBe('169282528903373@lid')
  })
})
