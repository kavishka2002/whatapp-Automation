import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import puppeteer from 'puppeteer'

const executable=await puppeteer.executablePath()
if(!fs.existsSync(executable)){
  console.warn('Puppeteer Chrome is not cached. PrintFlow LK will use installed Chrome or Microsoft Edge at runtime.')
  process.exit(0)
}
const source=path.dirname(executable)
const target=path.join(process.cwd(),'resources','browser',path.basename(source))
fs.mkdirSync(path.dirname(target),{recursive:true})
fs.rmSync(target,{recursive:true,force:true})
fs.cpSync(source,target,{recursive:true})
console.log(`Bundled WhatsApp browser runtime in ${path.relative(process.cwd(),target)}`)
