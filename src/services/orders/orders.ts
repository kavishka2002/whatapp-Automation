import type { FilePrintSettings, OrderLayoutMode, OrderStatus } from '../../types/models'
import type { PrintFlowDatabase } from '../database/database'
import { calculateOrderPrice, parsePageRanges } from '../pricing/pricing'
import { photoPrintGroups } from './photo-plan'

export interface EditableOrderSettings {
  copies:number; paperSize:string; colour:'bw'|'colour'; sides:'single'|'duplex'; selectedPages:string
  orientation:'portrait'|'landscape'; scale:'fit'|'actual'; layoutMode:OrderLayoutMode; photosPerSheet:number
}
export interface EditableFileSettings { files:Array<{fileId:string;settings:FilePrintSettings}> }

export class OrderService {
  constructor(private db:PrintFlowDatabase){}
  setOperatorStatus(code:string,status:OrderStatus){const order=this.db.getOrder(code);if(!order)throw new Error('Order not found');
    if(status==='Ready'&&order.status!=='Submitted to Printer')throw new Error('Mark Ready only after the submitted print is physically checked')
    if(status==='Completed'&&order.status!=='Ready')throw new Error('Mark the order Ready before marking it Collected')
    if(status==='Queued'&&order.status!=='Pending Approval'&&order.status!=='Failed')throw new Error('Only an approved or failed order can be queued')
    this.db.updateOrder(order.id,{status,completed_at:status==='Completed'?new Date().toISOString():undefined});return order
  }
  updatePrintSettings(code:string,settings:EditableOrderSettings|EditableFileSettings){
    const order=this.db.getOrder(code);if(!order)throw new Error('Order not found')
    if(!['Awaiting Settings','Awaiting Confirmation','Awaiting Payment','Pending Approval','Queued'].includes(order.status))throw new Error(`Settings cannot be changed while this order is ${order.status}`)
    const files=this.db.filesForCode(code)
    if('files' in settings){
      if(settings.files.length!==files.length)throw new Error('Choose settings for every file in this order.')
      const byId=new Map(settings.files.map(item=>[item.fileId,item.settings]))
      if(byId.size!==files.length||files.some(file=>!byId.has(file.id)))throw new Error('The selected file list changed. Refresh the order and try again.')
      let total=0
      const pricing=this.db.getPricing()
      const linePricing={...pricing,minimum_cents:0}
      const normalized:Array<{fileId:string;settings:FilePrintSettings}> = []
      for(const file of files){
        const value=byId.get(file.id)!
        if(!Number.isInteger(value.copies)||value.copies<1||value.copies>1000)throw new Error(`${file.display_name}: copies must be between 1 and 1000.`)
        if(value.pageMode==='current'&&(!Number.isInteger(value.currentPage)||value.currentPage<1||value.currentPage>file.page_count))throw new Error(`${file.display_name}: current page must be between 1 and ${file.page_count}.`)
        if(value.scale==='custom'&&(!Number.isFinite(value.scalePercent)||value.scalePercent<10||value.scalePercent>400))throw new Error(`${file.display_name}: custom scale must be between 10% and 400%.`)
        if(value.layoutMode==='photo_grid'&&!file.mime.startsWith('image/'))throw new Error(`${file.display_name}: photo layout requires an image.`)
        if(value.layoutMode==='photo_grid'&&value.paperSize!=='A4')throw new Error(`${file.display_name}: photo sheets use A4 paper.`)
        if(value.layoutMode==='photo_grid'&&![1,2,3,4,6,9].includes(value.pagesPerSheet))throw new Error(`${file.display_name}: choose 1, 2, 3, 4, 6 or 9 photos per sheet.`)
        if(value.layoutMode==='booklet'&&value.sides==='single')throw new Error(`${file.display_name}: booklet printing requires both sides or a selected booklet side.`)
        if(value.layoutMode==='nup'&&(value.pagesPerSheet<1||value.pagesPerSheet>16||value.nupRows*value.nupColumns!==value.pagesPerSheet))throw new Error(`${file.display_name}: choose a valid pages-per-sheet grid.`)
        const pageSelection=value.pageMode==='all'?'all':value.pageMode==='none'?[]:value.pageMode==='current'?(value.currentPage<=file.page_count?[value.currentPage]:[]):value.pageMode==='odd'?Array.from({length:file.page_count},(_,i)=>i+1).filter(page=>page%2===1):value.pageMode==='even'?Array.from({length:file.page_count},(_,i)=>i+1).filter(page=>page%2===0):value.selectedPages.trim().toLowerCase()==='all'?'all':parsePageRanges(value.selectedPages,file.page_count)
        const selectedCount=pageSelection==='all'?file.page_count:pageSelection.length
        if(value.pageMode==='selected'&&selectedCount===0)throw new Error(`${file.display_name}: select at least one page.`)
        const billablePages=value.layoutMode==='photo_grid'?0:value.layoutMode==='nup'?Math.ceil(selectedCount/value.pagesPerSheet):value.layoutMode==='booklet'?Math.ceil(selectedCount/4)*(value.bookletSide==='both'?2:1):selectedCount
        const pricePaper=value.paperSize==='Custom'?'A4':value.paperSize
        if(billablePages>0)total+=calculateOrderPrice(billablePages,{paperSize:pricePaper,colour:value.colour==='colour'?'colour':'bw',copies:value.copies,sides:value.sides==='single'?'single':'duplex',selectedPages:'all'},linePricing)
        normalized.push({fileId:file.id,settings:{...value,selectedPages:pageSelection==='all'?'all':pageSelection.length?pageSelection.join(','):'1'}})
      }
      const photoGroups=photoPrintGroups(normalized.map(item=>{const file=files.find(candidate=>candidate.id===item.fileId)!;return{mime:file.mime,pageCount:file.page_count,displayName:file.display_name,settings:item.settings}}))
      for(const group of photoGroups)total+=calculateOrderPrice(group.printSides,{paperSize:'A4',colour:group.files[0].settings.colour==='colour'?'colour':'bw',copies:group.copies,sides:group.sides==='single'?'single':'duplex',selectedPages:'all'},linePricing)
      total=Math.max(total,pricing.minimum_cents)
      const first=byId.get(files[0].id)!
      const needsReconfirmation=true
      this.db.saveOrderFileSettings(order.id,normalized,{copies:first.copies,paper_size:first.paperSize==='Custom'?'A4':first.paperSize,colour:first.colour==='colour'?'colour':'bw',sides:first.sides==='single'?'single':'duplex',selected_pages:first.pageMode==='all'?'all':first.selectedPages,orientation:first.orientation==='auto'?'portrait':first.orientation,scale:first.scale==='actual'?'actual':'fit',layout_mode:first.layoutMode,photos_per_sheet:first.pagesPerSheet,total_cents:total,price_snapshot:pricing,status:'Awaiting Confirmation',confirmed_at:null,payment_status:'unpaid'})
      return {needsReconfirmation,customerId:order.customer_id,orderId:order.id,orderCode:code}
    }
    // Compatibility for existing internal callers: apply one profile to every file.
    if(!Number.isInteger(settings.copies)||settings.copies<1||settings.copies>1000)throw new Error('Copies must be between 1 and 1000')
    if(![1,2,3,4,6,9].includes(settings.photosPerSheet))throw new Error('Photos per sheet must be 1, 2, 3, 4, 6, or 9')
    const imageOnly=files.length>0&&files.every(file=>file.mime.startsWith('image/'))
    if(settings.layoutMode==='photo_grid'&&!imageOnly)throw new Error('Photo-per-sheet layout is available for orders containing images only. Use standard pages or booklet for PDF orders.')
    if(settings.layoutMode==='photo_grid'&&settings.paperSize!=='A4')throw new Error('Photo-grid layout is printed on A4 paper. Choose A4 for this layout.')
    const selected=settings.selectedPages.trim().toLowerCase()==='all'?'all':parsePageRanges(settings.selectedPages,order.page_count)
    const selectedCount=selected==='all'?order.page_count:selected.length
    const billablePages=settings.layoutMode==='photo_grid'?Math.ceil(selectedCount/settings.photosPerSheet):selectedCount
    const sides=settings.layoutMode==='booklet'?'duplex':settings.sides
    const orientation=settings.layoutMode==='booklet'?'landscape':settings.orientation
    const total=calculateOrderPrice(billablePages,{paperSize:settings.paperSize,colour:settings.colour,copies:settings.copies,sides,selectedPages:'all'},this.db.getPricing())
    const needsReconfirmation=true
    this.db.updateOrder(order.id,{
      copies:settings.copies,paper_size:settings.paperSize,colour:settings.colour,sides,selected_pages:selected==='all'?'all':selected.join(','),
      orientation,scale:settings.scale,layout_mode:settings.layoutMode,photos_per_sheet:settings.photosPerSheet,total_cents:total,
      price_snapshot:this.db.getPricing(),status:needsReconfirmation?'Awaiting Confirmation':order.status,
      confirmed_at:needsReconfirmation?null:order.confirmed_at,payment_status:needsReconfirmation?'unpaid':order.payment_status,
    })
    let offset=0
    const normalized=files.map(file=>{const local=selected==='all'?'all':selected.filter(page=>page>offset&&page<=offset+file.page_count).map(page=>page-offset);const profile:FilePrintSettings={...file.settings,copies:settings.copies,paperSize:settings.paperSize,colour:settings.colour,sides,duplexFlip:settings.orientation==='landscape'?'short':'long',selectedPages:local==='all'?'all':local.length?local.join(','):'1',pageMode:local==='all'?'all':local.length?'selected':'none',orientation,scale:settings.scale,layoutMode:settings.layoutMode,pagesPerSheet:settings.layoutMode==='photo_grid'?settings.photosPerSheet:1};offset+=file.page_count;return{fileId:file.id,settings:profile}})
    this.db.saveOrderFileSettings(order.id,normalized,{})
    return {needsReconfirmation,customerId:order.customer_id,orderId:order.id,orderCode:code}
  }
}
