export type ConnectionState = 'disconnected' | 'connecting' | 'qr' | 'connected' | 'auth_failure'
export type OrderStatus = 'Draft' | 'Awaiting Settings' | 'Awaiting Confirmation' | 'Awaiting Payment' | 'Pending Approval' | 'Queued' | 'Printing' | 'Submitted to Printer' | 'Ready' | 'Completed' | 'Failed' | 'Cancelled'
export type PaymentStatus = 'unpaid' | 'cash_on_collection' | 'pending_verification' | 'verified'
export type OrderLayoutMode = 'normal' | 'booklet' | 'photo_grid' | 'nup'
export type PrintColourMode = 'bw' | 'colour' | 'grayscale'
export type PrintSideMode = 'single' | 'duplex' | 'manual-duplex'
export type PrintScaleMode = 'fit' | 'actual' | 'shrink' | 'custom'
export interface FilePrintSettings {
  printerName: string
  paperSource: number
  copies: number
  paperSize: string
  colour: PrintColourMode
  sides: PrintSideMode
  duplexFlip: 'long' | 'short'
  collate: boolean
  reverseOrder: boolean
  selectedPages: string
  pageMode: 'all' | 'current' | 'selected' | 'odd' | 'even' | 'none'
  currentPage: number
  orientation: 'portrait' | 'landscape' | 'auto'
  scale: PrintScaleMode
  scalePercent: number
  layoutMode: 'normal' | 'booklet' | 'photo_grid' | 'nup'
  pagesPerSheet: number
  nupRows: number
  nupColumns: number
  pageOrder: 'horizontal' | 'vertical'
  pageSpacing: number
  pageBorders: boolean
  horizontalAlign: 'left' | 'center' | 'right'
  verticalAlign: 'top' | 'center' | 'bottom'
  bookletBinding: 'left' | 'right'
  bookletSide: 'both' | 'front' | 'back'
  bindingMargin: number
  bookletCreep: number
  customWidthMm: number
  customHeightMm: number
  margins: { top: number; right: number; bottom: number; left: number }
}
export interface OrderFileRecord {
  id: string; displayName: string; storedPath: string; mime: string; byteSize: number; pageCount: number; settings: FilePrintSettings
}
export interface OrderRecord {
  id: string; customerName: string; customerNumber: string; fileName: string; fileId: string|null; fileCount: number; pageCount: number; imageOnly:boolean
  selectedPages: string; copies: number; colour: 'bw' | 'colour'; paperSize: string; sides: 'single' | 'duplex'
  orientation: 'portrait' | 'landscape'; scale: 'fit' | 'actual'; layoutMode: OrderLayoutMode; photosPerSheet: number; totalCents: number; status: OrderStatus
  paymentStatus: PaymentStatus; printerName: string | null; createdAt: string; botState: string | null
  files: OrderFileRecord[]
}
export interface PrinterRecord { name: string; status: string; isDefault: boolean; driver: string; paperSizes:string[]; customPaperSizes:Array<{name:string;widthMm:number;heightMm:number}>; paperSources:Array<{name:string;kind:number}>; supportsColour:boolean|null; supportsDuplex:boolean|null; resolutions:number[] }
export interface DashboardData { todayOrders: number; pendingOrders: number; printingOrders: number; completedOrders: number; failedOrders: number; todayIncomeCents: number; totalIncomeCents: number; whatsapp: ConnectionState; printerReady: boolean; autoPrinting: boolean; recentOrders: OrderRecord[] }
export interface PriceTable { a4_bw: number; a4_colour: number; a3_bw: number; a3_colour: number; a5_bw: number; a5_colour: number; legal_bw: number; legal_colour: number; letter_bw:number; letter_colour:number; duplex_factor: number; minimum_cents: number }
export interface AppSettings { shop_name: string; default_language: 'en'|'si'; auto_replies: boolean; trigger_keyword: string; auto_printing: boolean; pause_all_printing: boolean; require_payment: boolean; max_file_mb: number; max_pages: number; max_files_per_order:number; max_copies: number; retention_days: number; session_expiry_minutes:number; default_printer: string; print_engine_path: string }
export interface ConversationRecord { customerNumber: string; customerName: string; lastMessage: string; state: string; botPaused: boolean; updatedAt: string }
export interface PrintFlowApi {
  dashboard(): Promise<DashboardData>; orders(status?: string): Promise<OrderRecord[]>; printers(): Promise<PrinterRecord[]>; settings(): Promise<AppSettings>; pricing(): Promise<PriceTable>
  whatsappStatus(): Promise<{ state: ConnectionState; qrDataUrl: string|null; number: string|null; message: string|null }>
  connectWhatsApp(): Promise<void>; logoutWhatsApp(): Promise<void>; sendTestMessage(number: string): Promise<void>
  printOrder(id: string): Promise<{ message: string; jobId: string }>; reprintOrder(id: string): Promise<{ message: string; jobId: string }>; lookupOrder(input:string):Promise<OrderRecord>; setOrderStatus(id: string, status: OrderStatus): Promise<{message:string}>; sendPickupTicket(id:string):Promise<{message:string}>; savePickupTicket(id:string):Promise<{message:string}|null>; verifyPayment(id:string,method:'cash'|'bank_transfer',note?:string):Promise<void>
  updateSettings(values: Partial<AppSettings>): Promise<void>; updatePricing(values: Partial<PriceTable>): Promise<void>; updateOrderSettings(id:string,values:{files:Array<{fileId:string;settings:FilePrintSettings}>}):Promise<void>; previewFileSettings(orderId:string,fileId:string,settings:FilePrintSettings,fileIds?:string[]):Promise<{mime:string;data:string;name:string}>; savePrintPdf(orderId:string,fileId:string,settings:FilePrintSettings,fileIds?:string[]):Promise<{path:string}|null>; printPresets():Promise<Record<string,FilePrintSettings>>; savePrintPreset(name:string,settings:FilePrintSettings):Promise<void>; setPrinter(name: string): Promise<void>; testPrint(): Promise<{ok:boolean;message:string}>
  conversations(): Promise<ConversationRecord[]>; addCustomer(customer:{name:string;number:string}):Promise<{customerNumber:string;customerName:string}>; setShopLogo(logoDataUrl:string):Promise<boolean>; conversationMessages(number: string): Promise<Array<{direction:'in'|'out'; body:string; at:string}>>; reply(number: string, body: string): Promise<void>; pauseBot(number: string, paused: boolean): Promise<void>
  deleteFile(fileId:string):Promise<void>
  exportPdfReport():Promise<{path:string;orders:number}|null>
  simulationCustomers():Promise<ConversationRecord[]>; simulationOrders():Promise<OrderRecord[]>; simulationMessages(number:string):Promise<Array<{direction:'in'|'out';body:string;at:string}>>; simulationText(number:string,body:string):Promise<void>; simulationSamplePdf(number:string,pages:number):Promise<void>; simulationUpload(number:string,name:string,mime:string,data:Uint8Array):Promise<void>; simulationOutput(orderId:string):Promise<{path:string;pages:number}>
  preview(fileId: string): Promise<{mime: string; data: string; name: string}>; previewOrder(id:string):Promise<{mime:string;data:string;name:string}>; onWhatsAppStatus(callback: (status: { state: ConnectionState; qrDataUrl: string|null; number: string|null; message: string|null }) => void): () => void
  securityStatus():Promise<{configured:boolean;unlocked:boolean}>; setupPin(pin:string):Promise<void>; unlock(pin:string):Promise<void>; lock():Promise<void>
}
declare global { interface Window { printflow: PrintFlowApi } }
