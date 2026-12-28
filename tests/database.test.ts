import { afterEach,describe,expect,it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrintFlowDatabase } from '../src/services/database/database'

let root='';let database:PrintFlowDatabase|null=null
afterEach(()=>{database?.close();database=null;if(root)fs.rmSync(root,{recursive:true,force:true});root=''})

describe('local database',()=>{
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
