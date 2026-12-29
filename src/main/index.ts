import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } from 'electron'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { z } from 'zod'
import { PrintFlowDatabase } from '../services/database/database'
import { DocumentService } from '../services/documents/documents'
import { ChatbotService } from '../services/chatbot/chatbot'
import { WhatsAppService } from '../services/whatsapp/whatsapp'
import { PrintingService } from '../services/printing/printing'
import { OrderService } from '../services/orders/orders'
import { normalizeOrderCode } from '../services/orders/order-code'
import { PickupTicketService } from '../services/orders/pickup-ticket'
import { createPinHash, verifyPin } from '../services/security/pin'
import { writeOrdersReport } from '../services/reports/reports'
import { SimulationService } from '../services/orders/simulation'
import { parsePageRanges } from '../services/pricing/pricing'
import { selectedPageIndexes } from '../services/orders/photo-plan'
import { createInvoiceJpeg } from '../services/orders/invoice-image'
import { money } from '../services/pricing/pricing'
import type { AppSettings, FilePrintSettings, OrderStatus } from '../types/models'

const hasSingleInstanceLock=app.requestSingleInstanceLock()
if(!hasSingleInstanceLock){app.quit();process.exit(0)}
let mainWindow:BrowserWindow|null=null;let tray:Tray|null=null;let quitting=false;let unlocked=false;let shutdownStarted=false;let shutdownComplete=false
app.on('second-instance',()=>{if(mainWindow){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus()}})
const userData=app.getPath('userData');const db=new PrintFlowDatabase(path.join(userData,'printfLow.sqlite3'))
const documentsRoot=path.join(userData,'documents');const docs=new DocumentService(documentsRoot,()=>db.getSettings().max_file_mb*1024*1024)
let whatsapp:WhatsAppService
let shopInvoiceLogo=''
const printing=new PrintingService(db,docs,process.resourcesPath,app.getAppPath())
const orderService=new OrderService(db)
const pickupTicketRoot=path.join(userData,'pickup-tickets');const pickupTickets=new PickupTicketService(db,pickupTicketRoot)
const simulation=new SimulationService(path.join(userData,'simulation'))
const bot=new ChatbotService(db,docs,async(n,b)=>whatsapp.send(n,b),async(code)=>{await printing.printOrder(code)},async(n,id)=>whatsapp.deleteSentMessage(n,id),async(n,q,o)=>whatsapp.sendPoll(n,q,o),async(code)=>{await deliverOrderQr(code)},async(n,customerId,invoice)=>{const jpg=await createInvoiceJpeg({...invoice,shopName:db.getSettings().shop_name,total:money(invoice.totalCents),logoDataUrl:shopInvoiceLogo});await whatsapp.sendJpeg(n,invoice.orderCode,jpg,invoice.caption);db.addMessage(customerId,'out',invoice.caption)})
whatsapp=new WhatsAppService(path.join(userData,'whatsapp-auth'),db,bot,process.resourcesPath,pickupTicketRoot)
db.recoverInterruptedJobs()

const ensureSender=(event:Electron.IpcMainInvokeEvent)=>{if(!mainWindow||event.sender!==mainWindow.webContents)throw new Error('Untrusted IPC sender')}
function register<T extends z.ZodTypeAny>(channel:string,schema:T,handler:(data:z.infer<T>)=>unknown|Promise<unknown>){ipcMain.handle(channel,async(event,...args)=>{ensureSender(event);if(!unlocked&&!channel.startsWith('security:'))throw new Error('Unlock PrintFlow LK to continue');const parsed=schema.safeParse(args[0]);if(!parsed.success)throw new Error(`Invalid request for ${channel}`);return handler(parsed.data)})}
const noArgs=z.undefined();const idSchema=z.string().min(1).max(80);const settingsSchema=z.object({shop_name:z.string().trim().min(1).max(100).optional(),default_language:z.enum(['en','si']).optional(),auto_replies:z.boolean().optional(),trigger_keyword:z.string().trim().max(40).optional(),auto_printing:z.boolean().optional(),pause_all_printing:z.boolean().optional(),require_payment:z.boolean().optional(),max_file_mb:z.number().int().min(1).max(100).optional(),max_pages:z.number().int().min(1).max(10000).optional(),max_files_per_order:z.number().int().min(1).max(50).optional(),max_copies:z.number().int().min(1).max(1000).optional(),retention_days:z.number().int().min(1).max(3650).optional(),session_expiry_minutes:z.number().int().min(1).max(10080).optional(),default_printer:z.string().max(256).optional(),print_engine_path:z.string().max(1024).optional()}).strict()
const priceSchema=z.object({a4_bw:z.number().nonnegative().optional(),a4_colour:z.number().nonnegative().optional(),a3_bw:z.number().nonnegative().optional(),a3_colour:z.number().nonnegative().optional(),a5_bw:z.number().nonnegative().optional(),a5_colour:z.number().nonnegative().optional(),legal_bw:z.number().nonnegative().optional(),legal_colour:z.number().nonnegative().optional(),letter_bw:z.number().nonnegative().optional(),letter_colour:z.number().nonnegative().optional(),duplex_factor:z.number().min(0.01).max(2).optional(),minimum_cents:z.number().nonnegative().optional()}).strict()
const filePrintSettingsSchema=z.object({printerName:z.string().max(256),paperSource:z.number().int().min(0).max(255),copies:z.number().int().min(1).max(1000),paperSize:z.enum(['A3','A4','A5','A6','B4','B5','Letter','Legal','Executive','Custom']),colour:z.enum(['bw','colour','grayscale']),sides:z.enum(['single','duplex','manual-duplex']),duplexFlip:z.enum(['long','short']),collate:z.boolean(),reverseOrder:z.boolean(),selectedPages:z.string().trim().min(1).max(2000),pageMode:z.enum(['all','current','selected','odd','even','none']),currentPage:z.number().int().min(1).max(10000),orientation:z.enum(['portrait','landscape','auto']),scale:z.enum(['fit','actual','shrink','custom']),scalePercent:z.number().min(10).max(400),layoutMode:z.enum(['normal','booklet','photo_grid','nup']),pagesPerSheet:z.number().int().min(1).max(16),nupRows:z.number().int().min(1).max(4),nupColumns:z.number().int().min(1).max(4),pageOrder:z.enum(['horizontal','vertical']),pageSpacing:z.number().min(0).max(50),pageBorders:z.boolean(),horizontalAlign:z.enum(['left','center','right']),verticalAlign:z.enum(['top','center','bottom']),bookletBinding:z.enum(['left','right']),bookletSide:z.enum(['both','front','back']),bindingMargin:z.number().min(0).max(50),bookletCreep:z.number().min(-5).max(5),customWidthMm:z.number().min(50).max(1000),customHeightMm:z.number().min(50).max(1000),margins:z.object({top:z.number().min(0).max(50),right:z.number().min(0).max(50),bottom:z.number().min(0).max(50),left:z.number().min(0).max(50)}).strict()}).strict()
const orderSettingsSchema=z.object({files:z.array(z.object({fileId:idSchema,settings:filePrintSettingsSchema}).strict()).min(1).max(50)}).strict()
const statusSchema=z.enum(['Pending Approval','Queued','Submitted to Printer','Ready','Completed','Failed','Cancelled'])

async function deliverOrderQr(orderCode:string,force=false){
  const raw=db.getOrder(orderCode);if(!raw)throw new Error('Order not found')
  const ticket=await pickupTickets.getOrCreate(orderCode)
  const previous=db.pickupTicket(raw.id)
  if(!force&&previous?.sent_at&&previous.file_path===ticket.path)return{message:`The ${orderCode} order QR was already sent to ${raw.customer_number}.`}
  const caption=`PrintFlow job ${orderCode}. Show this QR at the print shop, or enter ${orderCode} in PrintFlow LK to open the job. This QR identifies the order; it is not proof of payment.`
  if(whatsapp.status().state!=='connected'){
    db.recordNotification(raw.customer_id,raw.id,'order_qr',caption,'pending')
    return{message:`${orderCode} QR ticket is saved locally. WhatsApp is offline; reconnect and use Send order QR to retry.`}
  }
  try{
    await whatsapp.sendOrderQr(raw.customer_number,orderCode,caption)
    db.markPickupTicketSent(raw.id);db.recordNotification(raw.customer_id,raw.id,'order_qr',caption,'sent')
    db.addMessage(raw.customer_id,'out',`[Order QR sent for ${orderCode}] ${caption}`)
    return{message:`${orderCode} QR sent to ${raw.customer_number}. Scan it with a QR scanner or enter the job number in PrintFlow LK.`}
  }catch(error){
    db.recordNotification(raw.customer_id,raw.id,'order_qr',caption,'failed')
    return{message:`${orderCode} is saved, but WhatsApp could not send its QR: ${String(error).slice(0,160)}. Use Send order QR to retry.`}
  }
}
async function sendPendingOrderQrs(){for(const code of db.pendingOrderQrCodes())await deliverOrderQr(code)}

async function notifyOrderCustomer(raw:any,kind:string,body:string){
  if(whatsapp.status().state!=='connected'){db.recordNotification(raw.customer_id,raw.id,kind,body,'pending');return false}
  try{await whatsapp.send(raw.customer_number,body);db.addMessage(raw.customer_id,'out',body);db.recordNotification(raw.customer_id,raw.id,kind,body,'sent');return true}
  catch{db.recordNotification(raw.customer_id,raw.id,kind,body,'failed');return false}
}

function setupIpc(){
  register('security:status',noArgs,()=>({configured:!!db.pinHash(),unlocked}))
  register('security:setup',z.string().regex(/^\d{4,12}$/),pin=>{if(db.pinHash())throw new Error('A PIN is already set. Unlock the application first.');db.setPinHash(createPinHash(pin));unlocked=true;return true})
  register('security:unlock',z.string().regex(/^\d{4,12}$/),pin=>{const stored=db.pinHash();if(!stored)throw new Error('Create a local PIN to protect this shop workspace');if(!verifyPin(pin,stored))throw new Error('Incorrect PIN');unlocked=true;return true})
  register('security:lock',noArgs,()=>{unlocked=false;return true})
  register('dashboard:get',noArgs,()=>db.dashboard(whatsapp.status().state,printing.cachedPrinters.some(p=>['Ready','Printing','Warmup'].includes(p.status))))
  register('orders:list',z.string().max(80).optional(),status=>db.listOrders(status))
  register('orders:lookup',z.string().trim().min(1).max(80),input=>{const order=db.getOrderRecord(normalizeOrderCode(input));if(!order)throw new Error(`No job found for ${normalizeOrderCode(input)}.`);return order})
  register('orders:preview',idSchema,async code=>{const order=db.getOrder(code);if(!order)throw new Error('Order not found');const files=db.filesForCode(code);if(!files.length)throw new Error('Order has no document files');for(const file of files){const absolute=path.resolve(file.stored_path);if(!absolute.startsWith(path.resolve(documentsRoot)+path.sep))throw new Error('Order file is outside protected document storage')}const output=path.join(os.tmpdir(),`printfLow-preview-${crypto.randomUUID()}.pdf`);try{await renderFile(files[0],files[0].settings,output);const data=await fs.readFile(output);return{mime:'application/pdf',data:data.toString('base64'),name:`${files[0].display_name}-print-preview.pdf`}}finally{await fs.rm(output,{force:true}).catch(()=>{})}})
  register('orders:update-settings',z.object({id:idSchema,settings:orderSettingsSchema}),async({id,settings})=>{const result=orderService.updatePrintSettings(id,settings);if(result.needsReconfirmation){const connected=whatsapp.status().state==='connected';await bot.requestReconfirmation(id,connected);return{message:connected?`${id} per-file settings saved. A new summary was sent to the customer; printing is paused until they confirm.`:`${id} settings saved. The customer must confirm the updated order when WhatsApp reconnects.`}}return{message:`${id} settings saved.`}})
  register('print-presets:list',noArgs,()=>db.printPresets())
  register('print-presets:save',z.object({name:z.string().trim().min(1).max(40),settings:filePrintSettingsSchema}).strict(),({name,settings})=>{db.savePrintPreset(name,settings);return true})
  const safeOrderFile=(orderId:string,fileId:string)=>{const raw=db.getOrder(orderId);if(!raw)throw new Error('Order not found');const file=db.filesForCode(orderId).find(entry=>entry.id===fileId);if(!file)throw new Error('The selected file does not belong to this order.');const absolute=path.resolve(file.stored_path);if(!absolute.startsWith(path.resolve(documentsRoot)+path.sep))throw new Error('Order file is outside protected document storage');return file}
  const renderFile=(file:any,settings:FilePrintSettings,output:string)=>{if(settings.pageMode==='none')throw new Error('This file currently has no pages selected. Choose All pages or a page range to preview it.');const selected=settings.pageMode==='all'?'all':settings.pageMode==='current'?[settings.currentPage]:settings.pageMode==='odd'?Array.from({length:file.page_count},(_,index)=>index+1).filter(page=>page%2===1):settings.pageMode==='even'?Array.from({length:file.page_count},(_,index)=>index+1).filter(page=>page%2===0):settings.selectedPages.trim().toLowerCase()==='all'?'all':parsePageRanges(settings.selectedPages,file.page_count);if(selected!=='all'&&!selected.length)throw new Error('The selected page filter has no pages in this file.');return docs.compose([file],selected,output,settings.paperSize,settings.orientation,settings.scale,settings.layoutMode,settings.pagesPerSheet,settings)}
  const filePreviewSchema=z.object({orderId:idSchema,fileId:idSchema,settings:filePrintSettingsSchema,fileIds:z.array(idSchema).max(50).optional()}).strict()
  register('orders:preview-file',filePreviewSchema,async({orderId,fileId,settings,fileIds})=>{const file=safeOrderFile(orderId,fileId);const output=path.join(os.tmpdir(),`printfLow-preview-${crypto.randomUUID()}.pdf`);try{if(settings.layoutMode==='photo_grid'&&fileIds?.length){const group=[...new Set([fileId,...fileIds])].map(id=>safeOrderFile(orderId,id)).filter(candidate=>candidate.mime.startsWith('image/')&&selectedPageIndexes(settings,1).length>0);if(!group.length)throw new Error('No image files were selected for the photo sheet.');await docs.compose(group,'all',output,settings.paperSize,settings.orientation,settings.scale,'photo_grid',settings.pagesPerSheet,settings)}else await renderFile(file,settings,output);const data=await fs.readFile(output);return{mime:'application/pdf',data:data.toString('base64'),name:`${file.display_name}-print-preview.pdf`}}finally{await fs.rm(output,{force:true}).catch(()=>{})}})
  register('orders:save-file-pdf',filePreviewSchema,async({orderId,fileId,settings,fileIds})=>{const file=safeOrderFile(orderId,fileId);const result=await dialog.showSaveDialog(mainWindow!,{title:'Save configured print PDF',defaultPath:path.join(app.getPath('documents'),`${path.parse(file.display_name).name}-printflow.pdf`),filters:[{name:'PDF document',extensions:['pdf']}]});if(result.canceled||!result.filePath)return null;if(settings.layoutMode==='photo_grid'&&fileIds?.length){const group=[...new Set([fileId,...fileIds])].map(id=>safeOrderFile(orderId,id)).filter(candidate=>candidate.mime.startsWith('image/')&&selectedPageIndexes(settings,1).length>0);if(!group.length)throw new Error('No image files were selected for the photo sheet.');await docs.compose(group,'all',result.filePath,settings.paperSize,settings.orientation,settings.scale,'photo_grid',settings.pagesPerSheet,settings)}else await renderFile(file,settings,result.filePath);return{path:result.filePath}})
  register('printers:list',noArgs,async()=>{try{return(await printing.refreshPrinters()).map(p=>({name:p.name,status:p.status,isDefault:p.isDefault,driver:p.driver,paperSizes:p.paperSizes,customPaperSizes:p.customPaperSizes,paperSources:p.paperSources,resolutions:p.resolutions,supportsColour:p.supportsColour,supportsDuplex:p.supportsDuplex}))}catch(error){return db.listPrinters().map(p=>{let capabilities:any={};try{capabilities=JSON.parse(p.capabilities_json)}catch{}return{name:p.name,status:p.status,isDefault:!!p.is_default,driver:p.driver,paperSizes:capabilities.paperSizes??[],customPaperSizes:capabilities.customPaperSizes??[],paperSources:capabilities.paperSources??[],resolutions:capabilities.resolutions??[],supportsColour:capabilities.supportsColour??null,supportsDuplex:capabilities.supportsDuplex??null}})}})
  register('settings:get',noArgs,()=>db.getSettings());register('settings:update',settingsSchema,(values:Partial<AppSettings>)=>{db.updateSettings(values);return db.getSettings()})
  register('appearance:invoice-logo',z.string().max(1_500_000).refine(value=>value===''||/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value)),logo=>{shopInvoiceLogo=logo;return true})
  register('pricing:get',noArgs,()=>db.getPricing());register('pricing:update',priceSchema,values=>db.updatePricing(values))
  register('whatsapp:status',noArgs,()=>whatsapp.status());register('whatsapp:connect',noArgs,()=>whatsapp.reconnect());register('whatsapp:logout',noArgs,()=>whatsapp.logout())
  register('whatsapp:test-message',z.string().regex(/^\+?[1-9]\d{7,14}$/),number=>whatsapp.sendTest(number))
  register('orders:print',z.object({id:idSchema,reprint:z.boolean().default(false)}).or(idSchema),async data=>{const id=typeof data==='string'?data:data.id;const reprint=typeof data==='string'?false:data.reprint;const result=await printing.printOrder(id,reprint);const raw=db.getOrder(id);if(raw){const sent=await notifyOrderCustomer(raw,'print_submitted',`${id} has been submitted to the printer. The shop is checking the physical output and will message you when it is ready.`);if(!sent)return{...result,message:`${result.message} Customer update is pending because WhatsApp is offline or the message could not be sent.`}}return result})
  register('orders:status',z.object({id:idSchema,status:statusSchema}),async({id,status})=>{const raw=orderService.setOperatorStatus(id,status);if(status==='Ready'){const sent=await notifyOrderCustomer(raw,'order_ready',`Your ${id} print order is ready for collection. Show the order QR we sent earlier, or tell the shop your job number.`);return{message:sent?'Order marked Ready and customer notified.':'Order marked Ready. Customer notification is pending.'}}if(status==='Completed'){const sent=await notifyOrderCustomer(raw,'order_collected',`Thank you. ${id} has been marked as collected. We appreciate your order.`);return{message:sent?'Order marked Collected and customer notified.':'Order marked Collected. WhatsApp notification is pending.'}}if(status==='Cancelled'){const sent=await notifyOrderCustomer(raw,'order_cancelled',`${id} has been cancelled. Contact the shop if you need help.`);return{message:sent?'Order cancelled and customer notified.':'Order cancelled. WhatsApp notification is pending.'}}return{message:`${id} updated.`}})
  register('orders:send-pickup-ticket',idSchema,async id=>{const raw=db.getOrder(id);if(!raw)throw new Error('Order not found');if(!['Awaiting Payment','Pending Approval','Queued','Printing','Submitted to Printer','Ready','Completed'].includes(raw.status))throw new Error('The customer must confirm this order before its QR can be sent.');return deliverOrderQr(id,true)})
  register('orders:save-pickup-ticket',idSchema,async id=>{const ticket=await pickupTickets.getOrCreate(id);const result=await dialog.showSaveDialog(mainWindow!,{title:'Save pickup QR ticket',defaultPath:path.join(app.getPath('documents'),`${id}-pickup-ticket.pdf`),filters:[{name:'PDF document',extensions:['pdf']}]});if(result.canceled||!result.filePath)return null;await fs.copyFile(ticket.path,result.filePath);return{message:`Pickup ticket saved to ${result.filePath}.`}})
  register('payments:verify',z.object({id:idSchema,method:z.enum(['cash','bank_transfer']),note:z.string().max(500).default('Verified by shop owner')}),async({id,method,note})=>{const raw=db.getOrder(id);if(!raw)throw new Error('Order not found');db.verifyPayment(raw.id,method,note);if(whatsapp.status().state==='connected')await whatsapp.send(raw.customer_number,`Payment for ${id} has been verified. The order is waiting for shop approval before printing.`);return true})
  register('printers:set-default',z.string().trim().min(1).max(256),async name=>{const rows=await printing.refreshPrinters();if(!rows.some(p=>p.name===name))throw new Error('Choose a printer listed as installed on this computer');db.updateSettings({default_printer:name});return true})
  register('printers:test',noArgs,()=>printing.testPrint())
  register('conversations:list',noArgs,()=>db.conversations());register('conversations:messages',z.string().min(1).max(80),number=>db.messages(number))
  register('conversations:reply',z.object({number:z.string().min(1).max(80),body:z.string().trim().min(1).max(4000)}),async({number,body})=>{await whatsapp.send(number,body);const customer=db.findCustomer(number);if(customer)db.addMessage(customer.id,'out',body);return true})
  register('conversations:pause',z.object({number:z.string().min(1).max(80),paused:z.boolean()}),({number,paused})=>db.pauseBot(number,paused))
  register('documents:preview',idSchema,async id=>{const file=db.file(id);if(!file)throw new Error('Document not found');const absolute=path.resolve(file.stored_path);if(!absolute.startsWith(path.resolve(documentsRoot)+path.sep))throw new Error('Document path is outside the protected storage folder');const bytes=await fs.readFile(absolute);return{mime:file.mime,data:bytes.toString('base64'),name:file.display_name}})
  register('documents:delete',idSchema,async id=>{const file=db.file(id);if(!file)throw new Error('Document not found');if(!['Completed','Cancelled'].includes(file.order_status))throw new Error('Files can only be deleted after an order is completed or cancelled');const absolute=path.resolve(file.stored_path);if(!absolute.startsWith(path.resolve(documentsRoot)+path.sep))throw new Error('Document path is outside the protected storage folder');await docs.delete(absolute);db.removeFileRecord(id);return true})
  register('reports:export-pdf',noArgs,async()=>{const result=await dialog.showSaveDialog(mainWindow!,{title:'Save PrintFlow LK PDF report',defaultPath:path.join(app.getPath('documents'),`PrintFlow-LK-report-${new Date().toISOString().slice(0,10)}.pdf`),filters:[{name:'PDF report',extensions:['pdf']}]});if(result.canceled||!result.filePath)return null;const count=await writeOrdersReport(result.filePath,db.dashboard(whatsapp.status().state,printing.cachedPrinters.some(p=>p.status==='Ready')),db.listOrders());return{path:result.filePath,orders:count}})
  const phoneSchema=z.string().regex(/^\+?[1-9]\d{7,14}$/)
  register('customers:add',z.object({name:z.string().trim().min(1).max(100),number:phoneSchema.transform(number=>number.replace(/\D/g,''))}),({name,number})=>db.addCustomer(number,name))
  register('simulation:customers',noArgs,()=>simulation.customers());register('simulation:orders',noArgs,()=>simulation.orders());register('simulation:messages',phoneSchema,number=>simulation.messages(number))
  register('simulation:text',z.object({number:phoneSchema,body:z.string().trim().min(1).max(1000)}),({number,body})=>simulation.text(number,body))
  register('simulation:sample-pdf',z.object({number:phoneSchema,pages:z.number().int().min(1).max(50)}),({number,pages})=>simulation.samplePdf(number,pages))
  register('simulation:upload',z.object({number:phoneSchema,name:z.string().min(1).max(160),mime:z.enum(['application/pdf','image/jpeg','image/png']),data:z.instanceof(Uint8Array).refine(data=>data.byteLength>0&&data.byteLength<=20*1024*1024)}),({number,name,mime,data})=>simulation.upload(number,name,mime,data))
  register('simulation:output',idSchema,id=>simulation.generateOutput(id))
  register('app:quit',noArgs,()=>{quitting=true;app.quit()})
}
function createWindow(){
  mainWindow=new BrowserWindow({width:1440,height:920,minWidth:1120,minHeight:700,show:false,backgroundColor:'#f5f7fa',title:'PrintFlow LK',icon:path.join(app.getAppPath(),'resources','printflow.ico'),webPreferences:{preload:path.join(__dirname,'../preload/index.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}})
  mainWindow.webContents.session.setPermissionCheckHandler((webContents,permission,_origin,details)=>webContents===mainWindow?.webContents&&details.isMainFrame&&permission==='media'&&(details.mediaType==='video'||details.mediaType==='unknown'))
  mainWindow.webContents.session.setPermissionRequestHandler((webContents,permission,callback,details)=>{const mediaTypes='mediaTypes' in details?details.mediaTypes:undefined;callback(webContents===mainWindow?.webContents&&permission==='media'&&mediaTypes?.includes('video')===true&&!mediaTypes.includes('audio'))})
  mainWindow.once('ready-to-show',()=>mainWindow?.show())
  mainWindow.on('close',event=>{if(!quitting&&tray){event.preventDefault();mainWindow?.hide()}})
  if(process.env.ELECTRON_RENDERER_URL)void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);else void mainWindow.loadFile(path.join(__dirname,'../renderer/index.html'))
  mainWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  mainWindow.webContents.on('will-navigate',(event,url)=>{const allowed=process.env.ELECTRON_RENDERER_URL;if(allowed?url!==allowed:!url.startsWith('file://'))event.preventDefault()})
  whatsapp.on('status',status=>{mainWindow?.webContents.send('whatsapp:status-changed',status);if(status.state==='connected')void sendPendingOrderQrs()})
}
function setupTray(){
  tray=new Tray(nativeImage.createFromPath(path.join(app.getAppPath(),'resources','printflow.ico')));tray.setToolTip('PrintFlow LK — Send. Confirm. Print.')
  tray.setContextMenu(Menu.buildFromTemplate([{label:'Open PrintFlow LK',click:()=>{mainWindow?.show();mainWindow?.focus()}},{label:'Quit PrintFlow LK',click:()=>{quitting=true;app.quit()}}]));tray.on('click',()=>{mainWindow?.show();mainWindow?.focus()})
}
async function cleanExpiredDocuments(){const retention=db.getSettings().retention_days;for(const file of db.expiredFiles(retention)){const absolute=path.resolve(file.stored_path);if(absolute.startsWith(path.resolve(documentsRoot)+path.sep)){await docs.delete(absolute).catch(()=>{});db.removeFileRecord(file.id)}}for(const ticket of db.expiredPickupTickets(retention)){const absolute=path.resolve(ticket.file_path);if(absolute.startsWith(path.resolve(pickupTicketRoot)+path.sep))await fs.rm(absolute,{force:true}).catch(()=>{});db.deletePickupTicket(ticket.order_id)}}
app.whenReady().then(()=>{setupIpc();createWindow();setupTray();void printing.refreshPrinters().catch(()=>{});void cleanExpiredDocuments();void whatsapp.start()})
app.on('activate',()=>{if(!mainWindow)createWindow();else mainWindow.show()})
app.on('before-quit',event=>{if(shutdownComplete)return;event.preventDefault();if(shutdownStarted)return;shutdownStarted=true;quitting=true;void(async()=>{try{await whatsapp.shutdown()}finally{try{simulation.close()}catch{}try{db.close()}catch{}shutdownComplete=true;app.quit()}})()})
app.on('window-all-closed',()=>{if(process.platform!=='darwin'&&!tray)app.quit()})
