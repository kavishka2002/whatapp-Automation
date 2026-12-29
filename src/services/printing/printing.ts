import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PrintFlowDatabase } from '../database/database'
import type { DocumentService } from '../documents/documents'
import { parsePageRanges } from '../pricing/pricing'
import type { FilePrintSettings } from '../../types/models'
import { photoProfileKey, selectedPageIndexes, selectedPhotoPageNumbers } from '../orders/photo-plan'

export interface Printer {name:string;status:string;isDefault:boolean;driver:string;paperSizes:string[];customPaperSizes:Array<{name:string;widthMm:number;heightMm:number}>;paperSources:Array<{name:string;kind:number}>;resolutions:number[];supportsColour:boolean|null;supportsDuplex:boolean|null}
export class PrintingService {
  private cached:Printer[]=[]
  private discoveryInFlight:Promise<Printer[]>|null=null
  private discoveredAt=0
  constructor(private db:PrintFlowDatabase,private docs:DocumentService,private resourcesPath:string,private appPath=process.cwd()){}
  refreshPrinters(force=false):Promise<Printer[]> {
    if(this.discoveryInFlight)return this.discoveryInFlight
    if(!force&&this.discoveredAt&&Date.now()-this.discoveredAt<15000)return Promise.resolve(this.cached)
    const request=this.discoverPrinters().then(rows=>{this.cached=rows;this.discoveredAt=Date.now();return rows})
    const pending=request.finally(()=>{if(this.discoveryInFlight===pending)this.discoveryInFlight=null})
    this.discoveryInFlight=pending
    return pending
  }
  private async discoverPrinters():Promise<Printer[]> {
    if(process.platform!=='win32')throw new Error('Installed printer discovery is available in the Windows desktop build.')
    const capabilityScript='Add-Type -AssemblyName System.Drawing; Get-CimInstance Win32_Printer | ForEach-Object { $s=New-Object System.Drawing.Printing.PrinterSettings; $s.PrinterName=$_.Name; $papers=@();$custom=@();$sources=@();$res=@();$canDuplex=$null;try{$canDuplex=[bool]$s.CanDuplex;foreach($p in $s.PaperSizes){$papers+=([string]$p.PaperName);if([int]$p.RawKind -eq 0){$custom+=@{name=[string]$p.PaperName;widthMm=[math]::Round([double]$p.Width*0.254,1);heightMm=[math]::Round([double]$p.Height*0.254,1)}}};foreach($source in $s.PaperSources){$sources+=@{name=[string]$source.SourceName;kind=[int]$source.RawKind}};foreach($resolution in $s.PrinterResolutions){if([int]$resolution.X -gt 0){$res+=([int]$resolution.X)}}}catch{};[pscustomobject]@{Name=[string]$_.Name;PrinterStatus=[int]$_.PrinterStatus;DriverName=[string]$_.DriverName;Default=[bool]$_.Default;PaperSizes=@($papers);CustomPaperSizes=@($custom);PaperSources=@($sources);Resolutions=@($res|Select-Object -Unique);Color=[bool]$_.Color;Duplex=$canDuplex}} | ConvertTo-Json -Depth 6 -Compress'
    const fallbackScript='Get-CimInstance Win32_Printer | Select-Object Name,PrinterStatus,DriverName,Default,PrinterPaperNames,Color,Duplex | ConvertTo-Json -Compress'
    let raw:any[]=[]
    try{const result=await this.runProcess('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',capabilityScript],15000);const text=result.stdout.trim();const parsed=text?JSON.parse(text):[];raw=Array.isArray(parsed)?parsed:parsed?[parsed]:[]}catch{}
    if(!raw.length){try{const result=await this.runProcess('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',fallbackScript],15000);const text=result.stdout.trim();const parsed=text?JSON.parse(text):[];raw=Array.isArray(parsed)?parsed:parsed?[parsed]:[]}catch(error){throw new Error(`Unable to read installed Windows printers: ${String(error)}`)}}
    const rows=raw.map((p:any)=>({name:String(p.Name),status:this.printerStatus(Number(p.PrinterStatus)),isDefault:Boolean(p.Default),driver:String(p.DriverName??''),paperSizes:Array.isArray(p.PaperSizes)?p.PaperSizes.map(String):Array.isArray(p.PrinterPaperNames)?p.PrinterPaperNames.map(String):typeof p.PrinterPaperNames==='string'?[p.PrinterPaperNames]:[],customPaperSizes:Array.isArray(p.CustomPaperSizes)?p.CustomPaperSizes.map((size:any)=>({name:String(size.name),widthMm:Number(size.widthMm),heightMm:Number(size.heightMm)})):[],paperSources:Array.isArray(p.PaperSources)?p.PaperSources.map((source:any)=>({name:String(source.name),kind:Number(source.kind)})):[],resolutions:Array.isArray(p.Resolutions)?p.Resolutions.map(Number).filter((n:number)=>Number.isFinite(n)&&n>0):[],supportsColour:typeof p.Color==='boolean'?p.Color:null,supportsDuplex:typeof p.Duplex==='boolean'?p.Duplex:null})) as Printer[]
    this.cached=rows;this.db.replacePrinters(rows.map(p=>({...p,capabilities:{paperSizes:p.paperSizes,customPaperSizes:p.customPaperSizes,paperSources:p.paperSources,resolutions:p.resolutions,supportsColour:p.supportsColour,supportsDuplex:p.supportsDuplex}})))
    const configured=this.db.getSettings().default_printer
    const windowsDefault=rows.find(p=>p.isDefault)
    if(!configured&&windowsDefault)this.db.updateSettings({default_printer:windowsDefault.name})
    return rows
  }  get cachedPrinters(){return this.cached}
  private printerStatus(value:number){return ({1:'Other',2:'Unknown',3:'Ready',4:'Printing',5:'Warmup',6:'Stopped',7:'Offline'} as Record<number,string>)[value]??'Unknown'}
  private async enginePath(){const configured=this.db.getSettings().print_engine_path;if(configured){if(path.basename(configured).toLowerCase()!=='sumatrapdf.exe')throw new Error('The print engine path must point to SumatraPDF.exe');if(await this.exists(configured))return configured}
    const candidates=[path.join(this.resourcesPath,'SumatraPDF.exe'),path.join(this.appPath,'resources','printing','SumatraPDF.exe'),path.join(process.env.ProgramFiles??'C:\\Program Files','SumatraPDF','SumatraPDF.exe'),path.join(process.env['ProgramFiles(x86)']??'C:\\Program Files (x86)','SumatraPDF','SumatraPDF.exe'),path.join(process.env.LOCALAPPDATA??'','SumatraPDF','SumatraPDF.exe')]
    for(const candidate of candidates)if(await this.exists(candidate))return candidate
    throw new Error('SumatraPDF was not found. Install SumatraPDF for Windows or set its executable path in Settings.')
  }
  private async exists(file:string){try{await fs.access(file);return true}catch{return false}}
  private runProcess(executable:string,args:string[],timeout:number):Promise<{stdout:string;stderr:string;code:number}>{return new Promise((resolve,reject)=>{const child=spawn(executable,args,{windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',settled=false;child.stdout.on('data',b=>stdout+=b.toString());child.stderr.on('data',b=>stderr+=b.toString());const timer=setTimeout(()=>{if(settled)return;settled=true;child.kill();reject(new Error('Print engine timed out. Check the printer before retrying; submission status is uncertain.'))},timeout);child.once('error',e=>{if(settled)return;settled=true;clearTimeout(timer);reject(e)});child.once('close',code=>{if(settled)return;settled=true;clearTimeout(timer);if(code!==0)reject(new Error(stderr.trim()||`Process exited with code ${code}`));else resolve({stdout,stderr,code:code??0})})})}
  private pageSelection(file:{page_count:number;settings:FilePrintSettings}):'all'|number[]{const settings=file.settings;if(settings.pageMode==='none')return[];if(settings.pageMode==='all')return'all';if(settings.pageMode==='current')return settings.currentPage<=file.page_count?[settings.currentPage]:[];if(settings.pageMode==='odd')return Array.from({length:file.page_count},(_,index)=>index+1).filter(page=>page%2===1);if(settings.pageMode==='even')return Array.from({length:file.page_count},(_,index)=>index+1).filter(page=>page%2===0);return settings.selectedPages.trim().toLowerCase()==='all'?'all':parsePageRanges(settings.selectedPages,file.page_count)}
  async printOrder(code:string,explicitReprint=false):Promise<{message:string;jobId:string}>{
    if(this.db.getSettings().pause_all_printing)throw new Error('All printing is paused. Resume printing in the dashboard first.')
    const raw=this.db.getOrder(code);if(!raw)throw new Error('Order not found')
    if(!['Pending Approval','Queued','Failed','Submitted to Printer'].includes(raw.status))throw new Error(`Order status ${raw.status} is not eligible to print`)
    if(this.db.getSettings().require_payment&&raw.payment_status!=='verified')throw new Error('Payment must be verified before printing this order')
    const previous=this.db.latestPrintJob(raw.id)
    if(previous&&!explicitReprint)throw new Error(`A print job already exists (${previous.status}). Verify the physical output, then use Reprint if another copy is intended.`)
    const printers=await this.refreshPrinters(true);const shopSettings=this.db.getSettings();const defaultPrinter=shopSettings.default_printer||printers.find(p=>p.isDefault)?.name
    if(!defaultPrinter)throw new Error('No default printer is configured. Choose an installed printer in Settings.')
    const engine=await this.enginePath();const files=this.db.filesForCode(code);if(!files.length)throw new Error('Order has no document files')
    const routes:Array<{files:typeof files;printer:string;settings:FilePrintSettings;selectedPages?:number[]}> = []
    const sharedPhotos=new Map<string,{files:typeof files;printer:string;settings:FilePrintSettings;selectedPages:number[]}>()
    for(const file of files){const hasSelectedPages=file.settings.layoutMode==='photo_grid'?selectedPageIndexes(file.settings,1).length>0:(()=>{const selected=this.pageSelection(file);return selected==='all'||selected.length>0})();if(!hasSelectedPages)continue;const routePrinter=file.settings.printerName||defaultPrinter;if(file.settings.layoutMode==='photo_grid'){const key=photoProfileKey(file.settings,routePrinter);const group=sharedPhotos.get(key)??{files:[],printer:routePrinter,settings:file.settings,selectedPages:[]};group.files.push(file);sharedPhotos.set(key,group)}else routes.push({files:[file],printer:routePrinter,settings:file.settings})}
    for(const group of sharedPhotos.values())group.selectedPages=selectedPhotoPageNumbers(group.files)
    routes.push(...sharedPhotos.values())
    if(!routes.length)throw new Error('No pages are selected in this order. Edit the file settings and choose at least one page.')
    for(const route of routes){
      const selected=printers.find(p=>p.name===route.printer);if(!selected)throw new Error(`Printer "${route.printer}" for ${route.files.map(file=>file.display_name).join(', ')} is not currently installed.`)
      const settings=route.settings;const normalized=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]/g,'')
      if(settings.paperSize==='Custom'&&!selected.customPaperSizes.some(size=>Math.abs(size.widthMm-settings.customWidthMm)<1&&Math.abs(size.heightMm-settings.customHeightMm)<1))throw new Error(`${route.files[0].display_name}: the selected custom dimensions are not reported by ${route.printer}.`)
      if(selected.paperSizes.length&&!selected.paperSizes.some(size=>normalized(size)===normalized(settings.paperSize)||normalized(size).startsWith(normalized(settings.paperSize)+' ')))throw new Error(`${route.printer} does not report support for ${settings.paperSize} paper on ${route.files.map(file=>file.display_name).join(', ')}.`)
      if(settings.colour==='colour'&&selected.supportsColour===false)throw new Error(`${route.printer} reports that colour printing is not supported for ${route.files.map(file=>file.display_name).join(', ')}.`)
      if(settings.sides!=='single'&&selected.supportsDuplex===false)throw new Error(`${route.printer} reports that duplex printing is not supported for ${route.files.map(file=>file.display_name).join(', ')}.`)
      if(settings.sides==='manual-duplex')throw new Error('Manual duplex needs operator-assisted reinsertion and is not available for automatic submission yet. Choose single side or printer duplex.')
      if(settings.paperSource&&!selected.paperSources.some(source=>source.kind===settings.paperSource))throw new Error(`The selected paper tray is no longer available on ${route.printer}. Refresh the printer list and choose another tray.`)
    }
    const printer=routes.map(route=>route.printer).filter((value,index,all)=>all.indexOf(value)===index).join(', ')
    const artifacts:string[]=[];const jobId=this.db.createPrintJob(raw.id,printer);this.db.setJob(jobId,'Printing');this.db.updateOrder(raw.id,{status:'Printing',printer_name:printer});let submitted=0
    try{
      let outputSheets=0,estimatedPaperSheets=0
      for(const route of routes){
        const {files:routeFiles,printer:routePrinter,settings}=route
        const artifact=path.join(os.tmpdir(),`printfLow-${crypto.randomUUID()}.pdf`);artifacts.push(artifact)
        const pageSelection=settings.layoutMode==='photo_grid'?route.selectedPages??[]:this.pageSelection(routeFiles[0])
        const composedSides=await this.docs.compose(routeFiles,pageSelection,artifact,settings.paperSize,settings.orientation,settings.scale,settings.layoutMode,settings.pagesPerSheet,settings)
        outputSheets+=composedSides
        const simplex=settings.sides==='single'||(settings.layoutMode==='booklet'&&settings.bookletSide!=='both')
        estimatedPaperSheets+=Math.ceil(composedSides/(simplex?1:2))*settings.copies
        const printerDevice=printers.find(device=>device.name===routePrinter);const normalize=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]/g,'');const driverPaper=printerDevice?.paperSizes.find(name=>normalize(name)===normalize(settings.paperSize)||normalize(name).startsWith(normalize(settings.paperSize)+' '))
        const paper=settings.paperSize==='Custom'?`${settings.customWidthMm}mm x ${settings.customHeightMm}mm`:settings.paperSize==='Letter'?'letter':driverPaper??settings.paperSize
        const printPdf=await PDFDocument.load(await fs.readFile(artifact))
        const firstOutputPage=printPdf.getPage(0)
        const duplexFlip=settings.layoutMode==='photo_grid'&&settings.orientation==='auto'?(firstOutputPage.getWidth()>firstOutputPage.getHeight()?'short':'long'):settings.duplexFlip
        const duplex=settings.layoutMode==='booklet'&&settings.bookletSide!=='both'?'simplex':settings.sides==='single'?'simplex':duplexFlip==='short'?'duplexshort':'duplexlong'
        const printSettings=[`paper=${paper}`,settings.orientation==='auto'?'':settings.orientation,settings.scale==='fit'?'fit':settings.scale==='shrink'?'shrink':settings.scale==='actual'?'noscale':'noscale',settings.colour==='colour'?'color':'monochrome',duplex,settings.collate?'collate':'nocollate',settings.paperSource?`bin=${settings.paperSource}`:'bin=auto',`${settings.copies}x`].filter(Boolean).join(',')
        await this.runProcess(engine,['-print-to',routePrinter,'-print-settings',printSettings,'-silent',artifact],120000);submitted++
      }
      this.db.setJob(jobId,'Submitted to Printer');this.db.updateOrder(raw.id,{status:'Submitted to Printer',printer_name:printer})
      return {message:`Submitted ${files.length} separately configured file(s) in ${routes.length} printer run(s). PrintFlow composed ${outputSheets} side(s) before copies and estimates ${estimatedPaperSheets} physical paper sheet(s) across all copies for ${printer}. Check every output before marking the order ready.`,jobId}
    }catch(error){const detail=submitted?`Partial submission: ${submitted} file(s) were submitted before a later file failed. Check every printer before taking action. `:'';this.db.setJob(jobId,submitted?'Submitted to Printer':'Failed',detail+String(error).slice(0,250));this.db.updateOrder(raw.id,{status:submitted?'Submitted to Printer':'Failed'});throw new Error(detail+String(error))}
    finally{await Promise.all(artifacts.map(artifact=>fs.rm(artifact,{force:true}).catch(()=>{})))}
  }  async testPrint():Promise<{message:string}>{
    const settings=this.db.getSettings();const printers=await this.refreshPrinters(true);const printer=settings.default_printer||printers.find(p=>p.isDefault)?.name;if(!printer)throw new Error('No default printer is configured. Choose an installed printer in Settings.')
    const engine=await this.enginePath();const doc=await PDFDocument.create();const page=doc.addPage([595.28,841.89]);const font=await doc.embedFont(StandardFonts.Helvetica);page.drawText('PrintFlow LK — Printer Test',{x:50,y:760,size:18,font,color:rgb(0.05,0.35,0.25)});page.drawText(`Printer: ${printer}\nDate: ${new Date().toLocaleString('en-LK',{timeZone:'Asia/Colombo'})}\n\nIf you can read this page, the print test was submitted.`,{x:50,y:700,size:12,font,lineHeight:20});const file=path.join(os.tmpdir(),`printfLow-test-${crypto.randomUUID()}.pdf`);await fs.writeFile(file,await doc.save())
    try{await this.runProcess(engine,['-print-to',printer,'-print-settings','paper=A4,portrait,fit,monochrome,1x,simplex','-silent',file],120000);return {message:`Printer test submitted to ${printer}. Check the printed page.`}}finally{await fs.rm(file,{force:true}).catch(()=>{})}
  }
}
