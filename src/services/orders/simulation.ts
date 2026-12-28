import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { PrintFlowDatabase } from '../database/database'
import { DocumentService } from '../documents/documents'
import { ChatbotService } from '../chatbot/chatbot'
import { parsePageRanges } from '../pricing/pricing'

export class SimulationService {
  private db:PrintFlowDatabase;private docs:DocumentService;private bot:ChatbotService;private outputRoot:string
  constructor(private root:string){this.db=new PrintFlowDatabase(path.join(root,'simulation.sqlite3'));this.docs=new DocumentService(path.join(root,'documents'),()=>this.db.getSettings().max_file_mb*1024*1024);this.outputRoot=path.join(root,'output');this.db.updateSettings({shop_name:'PrintFlow LK · Simulation',auto_replies:true,auto_printing:false,pause_all_printing:false,require_payment:false});this.bot=new ChatbotService(this.db,this.docs,async()=>{},async()=>{})}
  async text(number:string,body:string){const id=this.db.ensureCustomer(number,`Sim customer ${number.slice(-4)}`);this.db.saveMessage(`sim-${crypto.randomUUID()}`,id,'in',body);await this.bot.text(number,body,`Sim customer ${number.slice(-4)}`);return this.messages(number)}
  async upload(number:string,name:string,mime:string,data:Uint8Array){const id=this.db.ensureCustomer(number,`Sim customer ${number.slice(-4)}`);this.db.saveMessage(`sim-${crypto.randomUUID()}`,id,'in',`[document: ${path.basename(name)}]`);await this.bot.document(number,path.basename(name),Buffer.from(data),mime,`Sim customer ${number.slice(-4)}`);return this.messages(number)}
  async samplePdf(number:string,pages:number){if(!Number.isInteger(pages)||pages<1||pages>50)throw new Error('Sample PDF page count must be between 1 and 50');const document=await PDFDocument.create();const font=await document.embedFont(StandardFonts.Helvetica);for(let i=1;i<=pages;i++){const page=document.addPage([595.28,841.89]);page.drawText(`PrintFlow LK simulation sample — page ${i}`,{x:45,y:760,size:15,font,color:rgb(.05,.35,.25)});page.drawText('This file is simulation data. It will never be sent to a physical printer.',{x:45,y:725,size:10,font,color:rgb(.3,.35,.4)})}return this.upload(number,'simulation-sample.pdf','application/pdf',await document.save())}
  messages(number:string){return this.db.messages(number)}
  customers(){return this.db.conversations()}
  orders(){return this.db.listOrders()}
  async generateOutput(code:string){const order=this.db.getOrder(code);if(!order)throw new Error('Simulation order not found');if(!['Pending Approval','Queued','Failed'].includes(order.status))throw new Error(`Simulation order status ${order.status} is not eligible to generate output`);if(this.db.getSettings().require_payment&&order.payment_status!=='verified')throw new Error('Simulation payment must be verified first');const files=this.db.filesForCode(code);if(!files.length)throw new Error('Simulation order has no files');const pages=order.selected_pages==='all'?'all':parsePageRanges(order.selected_pages,order.page_count);await fs.mkdir(this.outputRoot,{recursive:true});const output=path.join(this.outputRoot,`${code}-simulation-output.pdf`);const count=await this.docs.compose(files,pages,output,order.paper_size,order.orientation,order.scale,order.layout_mode??'normal',order.photos_per_sheet??1);const jobId=this.db.createPrintJob(order.id,'Simulation PDF output');this.db.setJob(jobId,'Printing');this.db.setJob(jobId,'Completed');this.db.updateOrder(order.id,{status:'Completed',completed_at:new Date().toISOString(),printer_name:'Simulation PDF output'});return{path:output,pages:count}}
  close(){this.db.close()}
}
