import { EventEmitter } from 'node:events'
import path from 'node:path'
import fs from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { Client, LocalAuth, Message, MessageMedia, Poll, PollVote } from 'whatsapp-web.js'
import QRCode from 'qrcode'
import puppeteer from 'puppeteer'
import type { ConnectionState } from '../../types/models'
import type { PrintFlowDatabase } from '../database/database'
import type { ChatbotService } from '../chatbot/chatbot'

export interface WhatsAppStatus {state:ConnectionState;qrDataUrl:string|null;number:string|null;message:string|null}
export class WhatsAppService extends EventEmitter {
  private client:Client|null=null; private starting=false; private reconnectTimer:NodeJS.Timeout|null=null; private reconnectPending=false; private attempts=0;private incomingQueues=new Map<string,Promise<void>>()
  private current:WhatsAppStatus={state:'disconnected',qrDataUrl:null,number:null,message:null}
  constructor(private authPath:string,private db:PrintFlowDatabase,private bot:ChatbotService,private resourcesPath:string,private ticketRoot:string){super()}
  status(){return {...this.current}}
  private set(state:ConnectionState,fields:Partial<WhatsAppStatus>={}){this.current={...this.current,...fields,state};this.emit('status',this.status())}
  async start(){if(this.starting||this.current.state==='connected')return;this.starting=true;this.set('connecting',{qrDataUrl:null,message:'Starting WhatsApp Web'})
    try{
      const browserSource=await puppeteer.executablePath();const browserBundled=path.join(this.resourcesPath,'browser',path.basename(path.dirname(browserSource)),path.basename(browserSource));const installed=[browserBundled,browserSource,path.join(process.env.ProgramFiles??'C:\\Program Files','Google','Chrome','Application','chrome.exe'),path.join(process.env['ProgramFiles(x86)']??'C:\\Program Files (x86)','Google','Chrome','Application','chrome.exe'),path.join(process.env.ProgramFiles??'C:\\Program Files','Microsoft','Edge','Application','msedge.exe'),path.join(process.env['ProgramFiles(x86)']??'C:\\Program Files (x86)','Microsoft','Edge','Application','msedge.exe'),path.join(process.env.LOCALAPPDATA??'','Microsoft','Edge','Application','msedge.exe')];let executablePath='';for(const candidate of installed)if(await this.fileExists(candidate)){executablePath=candidate;break}if(!executablePath)throw new Error('No Chromium browser runtime found. Install Chrome or Microsoft Edge, then reconnect WhatsApp.')
      const client=new Client({authStrategy:new LocalAuth({clientId:'printflow-lk',dataPath:this.authPath}),puppeteer:{headless:true,executablePath,args:['--disable-dev-shm-usage']},qrMaxRetries:0,authTimeoutMs:120000})
      this.client=client
      client.on('qr',async(qr:string)=>{try{this.set('qr',{qrDataUrl:await QRCode.toDataURL(qr,{width:320,margin:2}),message:'Scan with WhatsApp → Linked Devices → Link a Device'})}catch{this.set('qr',{message:'QR code could not be prepared. Please reconnect.'})}})
      client.on('authenticated',()=>this.set('connecting',{qrDataUrl:null,message:'Authentication received; loading WhatsApp Web'}))
      client.on('ready',()=>{this.attempts=0;this.clearReconnect();this.set('connected',{qrDataUrl:null,number:client.info?.wid?.user??null,message:'WhatsApp is connected'})})
      client.on('auth_failure',(message:string)=>{this.set('auth_failure',{qrDataUrl:null,message:'Authentication failed. Log out and scan a new QR code.'});this.scheduleReconnect()})
      client.on('disconnected',(reason:string)=>{this.set('disconnected',{qrDataUrl:null,message:`WhatsApp disconnected: ${String(reason).slice(0,120)}`});this.scheduleReconnect()})
      client.on('message',msg=>this.enqueueMessage(msg))
      client.on('vote_update',vote=>this.enqueuePollVote(vote))
      await client.initialize()
    }catch(error){const detail=error instanceof Error?error.message:String(error);const detached=/navigating frame was detached|detached frame/i.test(detail);this.set('disconnected',{qrDataUrl:null,message:detached?'WhatsApp Web closed its page during startup. PrintFlow will retry shortly.':`Could not start WhatsApp: ${detail.slice(0,150)}`});this.scheduleReconnect()}
    finally{this.starting=false;if(this.reconnectPending){this.reconnectPending=false;this.scheduleReconnect()}}
  }
  private async fileExists(file:string){const fs=await import('node:fs/promises');try{await fs.access(file);return true}catch{return false}}
  private enqueueMessage(msg:Message){const key=msg.from;const previous=this.incomingQueues.get(key)??Promise.resolve();const current=previous.catch(()=>{}).then(()=>this.handleMessage(msg)).finally(()=>{if(this.incomingQueues.get(key)===current)this.incomingQueues.delete(key)});this.incomingQueues.set(key,current)}
  private enqueuePollVote(vote:PollVote){const parent=vote.parentMessage;const chat=parent?.to;const voter=vote.voter;if(!parent?.fromMe||!chat||!voter||chat.endsWith('@g.us')||chat.endsWith('@broadcast')||chat.endsWith('@newsletter'))return;const customer=this.db.findCustomerByJid(chat);const voterCustomer=this.db.findCustomerByJid(voter);if(!customer||voterCustomer?.id!==customer.id)return;const selected=vote.selectedOptions?.[0]?.name;const messageId=parent.id?._serialized;if(!selected||!messageId)return;const previous=this.incomingQueues.get(chat)??Promise.resolve();const current=previous.catch(()=>{}).then(async()=>{await this.bot.poll(customer.number,messageId,selected);this.clearMessageError()}).catch(()=>{this.emit('error-log','A customer poll choice could not be processed.');this.set(this.current.state,{message:'A customer selection could not be processed. Check the WhatsApp connection and order settings.'})}).finally(()=>{if(this.incomingQueues.get(chat)===current)this.incomingQueues.delete(chat)});this.incomingQueues.set(chat,current)}
  private clearReconnect(){if(this.reconnectTimer)clearTimeout(this.reconnectTimer);this.reconnectTimer=null;this.reconnectPending=false}
  private scheduleReconnect(){if(this.reconnectTimer)return;if(this.starting){this.reconnectPending=true;return}const delay=Math.min(60000,5000*2**Math.min(this.attempts++,3));this.reconnectTimer=setTimeout(()=>{this.reconnectTimer=null;void this.reinitialize()},delay)}
  private async reinitialize(){try{await this.client?.destroy()}catch{}this.client=null;await this.start()}
  async reconnect(){this.clearReconnect();try{await this.client?.destroy()}catch{}this.client=null;this.set('connecting',{qrDataUrl:null,message:'Reconnecting to WhatsApp'});await this.start()}
  async shutdown(){this.clearReconnect();const client=this.client;this.client=null;if(client)try{await client.destroy()}catch{}}
  async logout(){this.clearReconnect();const c=this.client;this.client=null;try{if(c){await c.logout();await c.destroy()}}finally{this.set('disconnected',{qrDataUrl:null,number:null,message:'Logged out. Scan a new QR code to connect.'})}}
  private recipientJid(number:string){const explicitJid=/(?:@c\.us|@lid)$/.test(number)?number:null;return explicitJid??this.db.whatsappJid(number)??`${number.replace(/\D/g,'')}@c.us`}
  async send(number:string,body:string){if(!this.client||this.current.state!=='connected')throw new Error('WhatsApp is not connected');const sent=await this.client.sendMessage(this.recipientJid(number),body);if(!sent)throw new Error('WhatsApp could not resolve the customer chat. Reconnect WhatsApp and try again.');return sent.id?._serialized}
  async sendJpeg(number:string,orderCode:string,data:Buffer,caption:string){if(!this.client||this.current.state!=='connected')throw new Error('WhatsApp is not connected');if(!/^PF-\d{4,}$/.test(orderCode)||data.length<1||data.length>5*1024*1024)throw new Error('Order bill image is invalid or too large');const media=new MessageMedia('image/jpeg',data.toString('base64'),`${orderCode}-bill.jpg`);const sent=await this.client.sendMessage(this.recipientJid(number),media,{caption});if(!sent)throw new Error('WhatsApp did not send the order bill image')}
  async sendPoll(number:string,question:string,options:string[]){if(!this.client||this.current.state!=='connected')throw new Error('WhatsApp is not connected');if(options.length<2||options.length>12)throw new Error('WhatsApp polls need between 2 and 12 choices.');const sent=await this.client.sendMessage(this.recipientJid(number),new Poll(question,options,{allowMultipleAnswers:false,messageSecret:Array.from(randomBytes(32))}));if(!sent)throw new Error('WhatsApp could not send the order-choice poll.');return sent.id?._serialized}
  async deleteSentMessage(number:string,messageId:string){if(!this.client||this.current.state!=='connected')return;const message=await this.client.getMessageById(messageId);if(!message||!message.fromMe)throw new Error('The prompt is not an outgoing PrintFlow message.');const recipient=this.recipientJid(number);if(message.to&&message.to!==recipient)throw new Error('The prompt belongs to a different WhatsApp chat.');await message.delete(true)}
  async sendPickupTicket(number:string,filePath:string,caption:string){
    if(!this.client||this.current.state!=='connected')throw new Error('WhatsApp is not connected')
    const absolute=path.resolve(filePath);const root=path.resolve(this.ticketRoot)
    if(!absolute.startsWith(root+path.sep)||path.extname(absolute).toLowerCase()!=='.pdf')throw new Error('Pickup ticket is outside protected ticket storage')
    const stat=await fs.stat(absolute);if(!stat.isFile()||stat.size<1||stat.size>5*1024*1024)throw new Error('Pickup ticket PDF is invalid or too large')
    const media=MessageMedia.fromFilePath(absolute)
    const sent=await this.client.sendMessage(this.recipientJid(number),media,{caption,sendMediaAsDocument:true})
    if(!sent)throw new Error('WhatsApp did not send the pickup ticket')
  }
  async sendOrderQr(number:string,orderCode:string,caption:string){if(!this.client||this.current.state!=='connected')throw new Error('WhatsApp is not connected');if(!/^PF-\d{4,}$/.test(orderCode))throw new Error('Invalid order reference');const png=await QRCode.toBuffer(orderCode,{type:'png',width:800,margin:4,errorCorrectionLevel:'H'});const media=new MessageMedia('image/png',png.toString('base64'),`${orderCode}.png`);const sent=await this.client.sendMessage(this.recipientJid(number),media,{caption});if(!sent)throw new Error('WhatsApp did not send the order QR code')}
  async sendTest(number:string){await this.send(number,'PrintFlow LK test message. Your WhatsApp connection is working.');}
  private async handleMessage(msg:Message){
    try{
      if(msg.fromMe||msg.isStatus||msg.from==='status@broadcast'||msg.from.endsWith('@g.us')||msg.from.endsWith('@broadcast')||msg.from.endsWith('@newsletter'))return
      const number=msg.from.replace(/@c\.us$|@lid$/,'');if(!number)return
      const known=this.db.findCustomer(number);const state=known?this.db.session(known.id):null;let name='Customer'
      try{const contact=await msg.getContact();name=contact.pushname||contact.name||'Customer'}catch{}
      if(msg.hasMedia){const media=await msg.downloadMedia();if(!media?.data)return;const mime=media.mimetype.toLowerCase();if(!['application/pdf','image/jpeg','image/jpg','image/png'].includes(mime)){if(known&&state?.state!=='idle'){this.db.setWhatsAppJid(known.id,msg.from);await this.bot.text(number,'HELP',name)}return}
        const customerId=known?.id??this.db.ensureCustomer(number,name);this.db.setWhatsAppJid(customerId,msg.from)
        const relevantId=msg.id?._serialized??`${number}-${Date.now()}`;if(!this.db.saveMessage(relevantId,customerId,'in',`[document: ${media.filename||'attachment'}]`))return
        const bytes=Buffer.from(media.data,'base64');await this.bot.document(number,media.filename||`document.${mime==='application/pdf'?'pdf':mime==='image/png'?'png':'jpg'}`,bytes,mime,name);this.clearMessageError();return
      }
      const body=(msg.body??'').trim();if(!body)return
      const keyword=this.db.getSettings().trigger_keyword.trim().toLowerCase();const active=!!(state&&state.state!=='idle');const intended=!!(keyword&&body.toLowerCase().includes(keyword))||active||/\b(print|printing|photocopy|copies|copy|a4|a3|bw|colour|color)\b|ප්‍රින්ට්|මුද්‍රණ|කොපි/i.test(body)||/^(start|menu|help|human|status|cancel|stop)$/i.test(body)
      if(!intended)return
      const id=msg.id?._serialized??`${number}-${Date.now()}`;const customerId=known?.id??this.db.ensureCustomer(number,name);this.db.setWhatsAppJid(customerId,msg.from);if(!this.db.saveMessage(id,customerId,'in',body))return
      await this.bot.text(number,body,name);this.clearMessageError()
    }catch(error){this.emit('error-log','Incoming WhatsApp message could not be processed or replied to.');this.set(this.current.state,{message:'A customer message could not be replied to. Check automatic replies and the WhatsApp connection.'})}
  }
  private clearMessageError(){if(this.current.message!=='WhatsApp is connected')this.set(this.current.state,{message:'WhatsApp is connected'})}
}
