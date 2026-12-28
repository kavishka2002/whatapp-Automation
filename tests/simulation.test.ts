import { afterEach,describe,expect,it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SimulationService } from '../src/services/orders/simulation'

let root='';let simulation:SimulationService|null=null
afterEach(()=>{simulation?.close();simulation=null;if(root)fs.rmSync(root,{recursive:true,force:true});root=''})

describe('isolated order simulation',()=>{
  it('runs a customer through confirmation and generates a local output PDF',async()=>{
    root=fs.mkdtempSync(path.join(os.tmpdir(),'printfLow-sim-'));simulation=new SimulationService(root);const number='94770000001'
    await simulation.samplePdf(number,2)
    expect(simulation.messages(number).some(message=>message.direction==='out'&&message.body.includes('භාෂාව / Language තෝරන්න'))).toBe(true)
    for(const reply of ['2','DONE','1','1','1','1','2','1','1','1','1','1'])await simulation.text(number,reply)
    const confirmed=simulation.orders()[0]
    expect(confirmed.status).toBe('Pending Approval')
    expect(confirmed.totalCents).toBe(4000)
    const output=await simulation.generateOutput(confirmed.id)
    expect(output.pages).toBe(2)
    expect(fs.existsSync(output.path)).toBe(true)
    expect(simulation.orders()[0].status).toBe('Completed')
  })
})
