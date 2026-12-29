import type { PrintFlowDatabase } from '../database/database'
import type { DocumentService, StoredDocument } from '../documents/documents'
import { calculateOrderPrice, money, parsePageRanges } from '../pricing/pricing'
import type { FilePrintSettings } from '../../types/models'
import { photoPrintGroups } from '../orders/photo-plan'

type Sender = (number: string, body: string) => Promise<string | void>
type Confirmed = (orderCode: string) => Promise<void>
type PromptRemover = (number: string, messageId: string) => Promise<void>
type PollSender = (number: string, question: string, options: string[]) => Promise<string | void>
type InvoiceSender = (number:string,customerId:number,invoice:{orderCode:string;customerName:string;totalCents:number;items:Array<{name:string;detail:string}>;note:string;caption:string})=>Promise<void>
type LayoutMode = 'normal' | 'booklet' | 'photo_grid' | 'nup'
type SettingsScope = 'same' | 'separate'
type CustomerLanguage = 'si' | 'en'
type PollChoice = { label: string; value: string }
type PollPrompt = { id: string; state: string; fileIndex?: number; options: PollChoice[] }
type Draft = {
  orderId: number
  layoutMode: LayoutMode
  layoutChosen: boolean
  language?: CustomerLanguage
  resumeState?: string
  settingsScope?: SettingsScope
  fileIndex?: number
  fileSettings?: Array<{ fileId: string; settings: FilePrintSettings }>
  photosPerSheet?: number
  pagesPerSheet?: number
  bookletBinding?: 'left' | 'right'
  colour?: 'bw' | 'colour'
  paperSize?: string
  copies?: number
  pages?: 'all' | 'selected' | number[]
  sides?: 'single' | 'duplex'
  orientation?: 'portrait' | 'landscape' | 'auto'
  scale?: 'fit' | 'actual'
  pollMessageId?: string
  promptMessageId?: string
  activePollId?: string
  polls?: PollPrompt[]
  pollAnswers?: Record<string, string>
}

const START_WORDS = new Set(['START', 'MENU'])
const CANCEL_WORDS = new Set(['CANCEL', 'STOP'])
const FINISH_WORDS = new Set(['DONE', 'FINISH', 'FINISHED', 'CONTINUE'])
const CONTROL_WORDS = new Set(['START', 'MENU', 'HELP', '?', 'HUMAN', 'STATUS', 'CANCEL', 'STOP', 'DONE', 'FINISH', 'FINISHED', 'CONTINUE'])
const PHOTO_CHOICES = [1, 2, 3, 4, 6, 9]

export class ChatbotService {
  constructor(
    private db: PrintFlowDatabase,
    private docs: DocumentService,
    private send: Sender,
    private onConfirmed: Confirmed,
    private removePrompt?: PromptRemover,
    private sendPoll?: PollSender,
    private sendOrderQr?: (orderCode: string) => Promise<void>,
    private sendInvoice?: InvoiceSender,
  ) {}

  private async reply(number: string, customerId: number, body: string) {
    const messageId = await this.send(number, body)
    this.db.addMessage(customerId, 'out', body)
    return messageId
  }

  private async clearPrompt(_number: string, draft: Draft) {
    // Keep the conversation history visible; only stop tracking this prompt locally.
    delete draft.promptMessageId
  }

  private sinhala(draft?: Pick<Draft, 'language'>) {
    return (draft?.language ?? this.db.getSettings().default_language) === 'si'
  }

  private async askLanguage(number: string, customerId: number, draft: Draft, resumeState: string) {
    draft.resumeState = resumeState
    await this.clearPrompt(number, draft)
    this.db.setSession(customerId, 'await_language', draft)
    const question = 'භාෂාව / Language තෝරන්න'
    const options: PollChoice[] = [{ label: 'සිංහල', value: '1' }, { label: 'English', value: '2' }]
    if (await this.sendPollQuestion(number, customerId, draft, 'await_language', question, options)) return
    const promptMessageId = await this.reply(number, customerId, `${question}\n1 - සිංහල\n2 - English`)
    this.db.setSession(customerId, 'await_language', { ...draft, activePollId: undefined, promptMessageId: typeof promptMessageId === 'string' ? promptMessageId : undefined })
  }

  private async sendPollQuestion(number: string, customerId: number, draft: Draft, state: string, question: string, options: PollChoice[]) {
    if (!this.sendPoll) return false
    try {
      const id = await this.sendPoll(number, question, options.map(option => option.label))
      if (!id) return false
      const record: PollPrompt = { id, state, fileIndex: draft.fileIndex, options }
      draft.polls = [...(draft.polls ?? []).filter(poll => poll.id !== id), record]
      draft.activePollId = id
      draft.pollAnswers ??= {}
      this.db.addMessage(customerId, 'out', `${question}\n${options.map((option, index) => `${index + 1}. ${option.label}`).join('\n')}`)
      this.db.setSession(customerId, state, draft)
      return true
    } catch {
      return false
    }
  }

  private async applyLanguage(number: string, customerId: number, draft: Draft, language: CustomerLanguage) {
    await this.clearPrompt(number, draft)
    draft.language = language
    const resumeState = draft.resumeState ?? (draft.orderId ? 'collecting_files' : 'idle')
    delete draft.resumeState
    this.db.setSession(customerId, resumeState, draft)
    if (!draft.orderId) {
      await this.reply(number, customerId, language === 'si'
        ? 'සිංහල භාෂාව තෝරා ගත්තා. Print කරන්න අවශ්‍ය PDF හෝ JPG/PNG file එක මෙතැනට එවන්න.'
        : 'English selected. Send the PDF or JPG/PNG image you want printed here.')
      return
    }
    const raw = this.db.rawOrder(draft.orderId)
    if (!raw) {
      this.db.setSession(customerId, 'idle', { language })
      await this.reply(number, customerId, language === 'si' ? 'Order එක හමු වුණේ නැහැ. Print කරන්න file එක නැවත එවන්න.' : 'I could not find that order. Please send the file again to start a new order.')
      return
    }
    if (resumeState === 'collecting_files') {
      const files = this.db.filesForCode(raw.order_code)
      await this.reply(number, customerId, `${this.attachmentBatch(files)} Send more photos or PDFs, then reply DONE when finished.`)
      return
    }
    if (resumeState === 'confirm') {
      await this.saveAndSummarize(number, customerId, draft, raw)
      return
    }
    const pageCount = raw.page_count
    await this.ask(number, customerId, resumeState, pageCount, this.db.getSettings().max_copies, draft)
  }

  private parseLanguageChoice(text: string): CustomerLanguage | null {
    const value = text.trim().toLowerCase()
    if (/^(1|si|sinhala|සිංහල)$/.test(value) || /සිංහල/.test(value)) return 'si'
    if (/^(2|en|english)$/.test(value) || /english|ඉංග්‍රීසි/.test(value)) return 'en'
    return null
  }

  private async ask(number: string, customerId: number, state: string, pageCount: number, maxCopies: number, draft: Draft) {
    await this.clearPrompt(number, draft)
    const prompt = this.prompt(state, pageCount, maxCopies, draft)
    const samePagesNote = this.sinhala(draft) ? '\nතෝරාගත් page range එක එක් එක් ගොනුවට වෙන වෙනම යොදනවා.' : '\nThe selected range will be used separately in every file.'
    const body = state === 'pages' && draft.settingsScope === 'same' ? `${prompt}${samePagesNote}` : prompt
    const poll = this.pollChoices(state, pageCount, draft)
    if (poll && await this.sendPollQuestion(number, customerId, draft, state, poll.question, poll.options)) return
    const promptMessageId = await this.reply(number, customerId, body)
    this.db.setSession(customerId, state, { ...draft, activePollId: undefined, promptMessageId: typeof promptMessageId === 'string' ? promptMessageId : undefined })
  }

  private pollChoices(state: string, pageCount: number, draft: Draft): { question: string; options: PollChoice[] } | null {
    const sinhala = this.sinhala(draft)
    const options = (labels: string[], values?: string[]): PollChoice[] => labels.map((label, index) => ({ label, value: values?.[index] ?? String(index + 1) }))
    switch (state) {
      case 'settings_scope': return { question: sinhala ? 'ගොනු සැකසුම් තෝරන්න' : 'Choose file settings', options: options(sinhala ? ['සියලු files එකම settings', 'එක් එක් file එකට වෙනම'] : ['Same settings for all files', 'Separate settings per file']) }
      case 'pdf_layout': return { question: sinhala ? 'PDF print layout තෝරන්න' : 'Choose a PDF print layout', options: options(sinhala ? ['සාමාන්‍ය පිටු', 'පැත්තකට පිටු කිහිපයක්', 'Booklet (දෙපැත්ත)'] : ['Standard pages', 'Multiple pages per side', 'Booklet (double-sided)']) }
      case 'photo_layout': {
        const recommended = this.recommendedPhotosPerSheet(draft)
        return { question: sinhala ? 'A4 පැත්තකට photos කීයක්ද?' : 'Photos per A4 side?', options: options([`Auto (best fit: ${recommended} photo${recommended === 1 ? '' : 's'})`, '1 photo', '2 photos', '3 photos', '4 photos', '6 photos', '9 photos'], ['auto', '1 photo', '2 photos', '3 photos', '4 photos', '6 photos', '9 photos']) }
      }
      case 'pages_per_sheet': return { question: sinhala ? 'එක් පැත්තකට පිටු කීයක්ද?' : 'Pages per side?', options: options(['2 pages', '4 pages', '6 pages', '8 pages', '9 pages', '16 pages'], ['2', '4', '6', '8', '9', '16']) }
      case 'booklet_binding': return { question: sinhala ? 'Booklet binding පැත්ත තෝරන්න' : 'Choose booklet binding', options: options(sinhala ? ['වම් පැත්ත', 'දකුණු පැත්ත'] : ['Left binding', 'Right binding']) }
      case 'colour': return { question: sinhala ? 'Print වර්ණය තෝරන්න' : 'Choose print colour', options: options(sinhala ? ['කළු සහ සුදු', 'වර්ණ'] : ['Black & white', 'Colour']) }
      case 'paper': return { question: sinhala ? 'කඩදාසි ප්‍රමාණය තෝරන්න' : 'Choose paper size', options: options(['A4', 'A3', 'A5', 'Legal', 'Letter']) }
      case 'pages': return { question: sinhala ? `පිටු තෝරන්න (${pageCount})` : `Choose pages (${pageCount})`, options: options(sinhala ? [`සියලු පිටු (${pageCount})`, 'තෝරාගත් පිටු'] : [`All pages (${pageCount})`, 'Selected pages']) }
      case 'sides': return { question: sinhala ? 'මුද්‍රණ පැති තෝරන්න' : 'Choose print sides', options: options(sinhala ? ['එක් පැත්ත', 'දෙපැත්ත'] : ['Single side', 'Double side']) }
      case 'orientation': return { question: sinhala ? 'පිටුවේ දිශාව තෝරන්න' : 'Choose page orientation', options: options(['Portrait', 'Landscape']) }
      case 'scale': return { question: sinhala ? 'පිටු ප්‍රමාණය තෝරන්න' : 'Choose page scaling', options: options(sinhala ? ['කඩදාසියට ගැළපෙන්න', 'සැබෑ ප්‍රමාණය (100%)'] : ['Fit to paper', 'Actual size (100%)']) }
      case 'confirm': return { question: sinhala ? 'Order එක ගැන තීරණය කරන්න' : 'Choose what to do with this order', options: options(sinhala ? ['Order එක තහවුරු කරන්න', 'Settings වෙනස් කරන්න', 'File එකක් එක් කරන්න', 'Order අවලංගු කරන්න', 'Shop එකට කතා කරන්න'] : ['Confirm order', 'Change settings', 'Add a file', 'Cancel order', 'Talk to shop']) }
      default: return null
    }
  }

  private receivedAttachment(file: Pick<StoredDocument, 'name' | 'mime' | 'pages'>) {
    return file.mime.startsWith('image/')
      ? `Photo received: ${file.name} (1 photo).`
      : `PDF received: ${file.name} (${file.pages} page${file.pages === 1 ? '' : 's'}).`
  }

  private attachmentBatch(files: Array<{ mime: string; display_name: string; page_count: number }>) {
    const photos = files.filter(file => file.mime.startsWith('image/'))
    const pdfs = files.filter(file => file.mime === 'application/pdf')
    const photoNames = photos.length ? `: ${this.fileNames(photos)}` : ''
    const pdfNames = pdfs.length ? `: ${pdfs.slice(0, 5).map(file => `${file.display_name} (${file.page_count} page${file.page_count === 1 ? '' : 's'})`).join(', ')}${pdfs.length > 5 ? `, +${pdfs.length - 5} more` : ''}` : ''
    const pdfPageCount = pdfs.reduce((sum, file) => sum + file.page_count, 0)
    return `Identified ${photos.length} photo(s)${photoNames}; ${pdfs.length} PDF(s), ${pdfPageCount} PDF page(s)${pdfNames}.`
  }

  private recommendedPhotosPerSheet(draft: Draft) {
    const raw = this.db.rawOrder(draft.orderId)
    const files = raw?.order_code ? this.db.filesForCode(raw.order_code) : []
    const photoCount = draft.settingsScope === 'separate' ? 1 : files.filter(file => file.mime.startsWith('image/')).length
    if (photoCount <= 0) return 1
    return photoCount <= 4 ? photoCount : 4
  }

  async document(number: string, name: string, media: Buffer, mime: string, customerName = 'Customer') {
    const settings = this.db.getSettings()
    if (!settings.auto_replies) return
    const customerId = this.db.ensureCustomer(number, customerName)
    if (this.db.isBotPaused(customerId)) return

    let file: StoredDocument
    try {
      file = await this.docs.acceptMedia({ data: media, name, mime })
    } catch (error) {
      await this.reply(number, customerId, `Sorry, I couldn't accept that file. ${(error as Error).message}`)
      return
    }
    if (file.pages > settings.max_pages) {
      await this.docs.delete(file.path)
      await this.reply(number, customerId, `This document has ${file.pages} pages. The shop limit is ${settings.max_pages} pages per file. Please split it or contact the shop owner.`)
      return
    }

    const existing = this.db.orderForCustomer(customerId, ['Awaiting Settings', 'Awaiting Confirmation'])
    if (existing) {
      const raw = this.db.getOrder(existing.id)
      const existingFiles = this.db.filesForCode(raw.order_code)
      if (existingFiles.length >= settings.max_files_per_order) {
        await this.docs.delete(file.path)
        await this.reply(number, customerId, `This order has reached the shop limit of ${settings.max_files_per_order} files. Reply DONE to review this batch, then send any remaining documents as a new order.`)
        return
      }
      if (raw.page_count + file.pages > settings.max_pages) {
        await this.docs.delete(file.path)
        await this.reply(number, customerId, `This order would contain ${raw.page_count + file.pages} pages. The shop limit is ${settings.max_pages} pages per order. Please start a separate order or contact the shop owner.`)
        return
      }
      this.db.addFileToOrder(raw.id, file)
      const session = this.db.session(customerId)
      this.db.updateOrder(raw.id, { status: 'Awaiting Settings' })
      const draft = this.readDraft(session.payload_json, raw.id, raw, file.mime)
      if (session.state === 'await_language' && !draft.language) return
      this.db.setSession(customerId, 'collecting_files', draft)
      const batchFiles = this.db.filesForCode(raw.order_code)
      await this.reply(number, customerId, `${this.receivedAttachment(file)} ${this.attachmentBatch(batchFiles)} Send more photos or PDFs, then reply DONE when you are finished.`)
      return
    }

    const orderId = this.db.createOrder(customerId, file)
    const layoutMode: LayoutMode = file.mime.startsWith('image/') ? 'photo_grid' : 'normal'
    const session = this.db.session(customerId)
    let previous: Partial<Draft> = {}
    try { previous = JSON.parse(session.payload_json) as Partial<Draft> } catch { /* new customer session */ }
    const draft: Draft = { orderId, layoutMode, layoutChosen: false, language: previous.language }
    if (!draft.language) {
      await this.askLanguage(number, customerId, draft, 'collecting_files')
      return
    }
    this.db.setSession(customerId, 'collecting_files', draft)
    const batchFiles = this.db.filesForCode(this.db.rawOrder(orderId)!.order_code)
    await this.reply(number, customerId, `${this.receivedAttachment(file)} ${this.attachmentBatch(batchFiles)} Send more photos or PDFs for this order. Reply DONE when finished to choose print settings.`)
  }

  private async finishFileCollection(number: string, customerId: number, draft: Draft, maxCopies: number) {
    const raw = this.db.rawOrder(draft.orderId)
    if (!raw) throw new Error('The current order could not be found.')
    const files = this.db.filesForCode(raw.order_code)
    if (!files.length) throw new Error('Send at least one PDF or image before replying DONE.')
    const imageOnly = files.every(file => file.mime.startsWith('image/'))
    draft.settingsScope = undefined
    draft.fileIndex = 0
    draft.fileSettings = []
    this.resetChoices(draft, imageOnly ? 'photo_grid' : 'normal')
    const next = 'settings_scope'
    this.db.setSession(customerId, next, draft)
    const intro = this.sinhala(draft)
      ? `Order ${raw.order_code} සඳහා files ${files.length}ක් සහ pages/photos ${raw.page_count}ක් ලැබුණා. සියලු files වලට එකම settings ද, file එකෙන් file එකට වෙනම settings ද?`
      : `Thanks. I have ${files.length} file(s) with ${raw.page_count} pages/photos in order ${raw.order_code}. Do you want the same print settings for every file, or separate settings for each file?`
    await this.reply(number, customerId, intro)
    await this.ask(number, customerId, next, raw.page_count, maxCopies, draft)
  }

  private fileNames(files: Array<{ display_name: string }>) {
    const names = files.slice(0, 8).map(file => file.display_name)
    if (files.length > names.length) names.push(`+${files.length - names.length} more`)
    return names.join(', ').slice(0, 650)
  }

  async text(number: string, body: string, customerName = 'Customer') {
    const settings = this.db.getSettings()
    if (!settings.auto_replies) return
    const clean = body.trim()
    const upper = clean.toUpperCase()
    const existingCustomer = this.db.findCustomer(number)
    const keyword = settings.trigger_keyword.trim().toUpperCase()
    const intended = (!!keyword && upper.includes(keyword)) ||
      /\b(print|printing|photocopy|copies|copy|a4|a3|bw|colour|color|booklet|photo|eka|ekak|dekak|thunak|okkoma|idan|wenakan)\b|මුද්‍රණ|ප්‍රින්ට්|කොපි|පිටපත්|කළු|සුදු|වර්ණ|දෙපැත්ත|සියල්ල/i.test(clean)
    if (!existingCustomer && !intended && !CONTROL_WORDS.has(upper)) return
    const customerId = existingCustomer?.id ?? this.db.ensureCustomer(number, customerName)
    if (upper === 'RESUME') {
      this.db.pauseBot(number, false)
      await this.reply(number, customerId, 'The automatic order assistant is active again. Send MENU for order help.')
      return
    }
    if (this.db.isBotPaused(customerId)) return

    const session = this.db.session(customerId)
    let draft: Draft
    try { draft = JSON.parse(session.payload_json) as Draft }
    catch { draft = { orderId: 0, layoutMode: 'normal', layoutChosen: false } }

    if (CANCEL_WORDS.has(upper)) {
      await this.clearPrompt(number, draft)
      if (draft.orderId) this.db.updateOrder(draft.orderId, { status: 'Cancelled' })
      this.db.setSession(customerId, 'idle', { ...draft, polls: (draft.polls ?? []).filter(poll => poll.state !== 'await_language') })
      await this.reply(number, customerId, this.sinhala(draft) ? 'Order එක අවලංගු කළා. අලුත් order එකකට PDF හෝ image එකක් එවන්න.' : 'Your current order was cancelled. Send a PDF or image when you are ready to start another order.')
      return
    }
    if (session.state === 'await_language') {
      const language = this.parseLanguageChoice(clean)
      if (!language) {
        await this.askLanguage(number, customerId, draft, draft.resumeState ?? (draft.orderId ? 'collecting_files' : 'idle'))
        return
      }
      await this.applyLanguage(number, customerId, draft, language)
      return
    }
    if (!draft.language) {
      await this.askLanguage(number, customerId, draft, session.state)
      return
    }
    if (upper === 'HELP' || upper === '?') {
      await this.reply(number, customerId, this.sinhala(draft)
        ? 'PDF/JPG/PNG එවන්න. අවසානයේ DONE එවන්න; එක් එක් ප්‍රශ්නයට අංකයක් reply කරන්න. CANCEL, STATUS, HUMAN ද භාවිතා කරන්න.'
        : 'Send PDF/JPG/PNG files. Reply DONE when finished, then reply with one number for each question. Use CANCEL, STATUS, or HUMAN when needed.')
      return
    }
    if (upper === 'HUMAN') {
      await this.clearPrompt(number, draft)
      this.db.pauseBot(number, true)
      await this.reply(number, customerId, 'The shop team can take over this conversation now. The bot is paused for your chat. Send RESUME to turn it back on.')
      return
    }
    if (upper === 'STATUS') {
      const order = this.db.orderForCustomer(customerId, ['Awaiting Settings', 'Awaiting Confirmation', 'Pending Approval', 'Awaiting Payment', 'Queued', 'Printing', 'Submitted to Printer', 'Ready'])
      await this.reply(number, customerId, order ? `${order.id}: ${order.status}. Total: ${money(order.totalCents)}.` : (this.sinhala(draft) ? 'මෙම chat එකේ active order එකක් නැහැ.' : 'There is no active order for this chat.'))
      return
    }
    if (START_WORDS.has(upper)) {
      if (!draft.orderId) {
        await this.reply(number, customerId, this.sinhala(draft) ? 'Print order එකක් පටන් ගන්න PDF/JPG/PNG එකක් එවන්න.' : 'Send a PDF, JPG or PNG first to start a print order.')
        return
      }
      const raw = this.db.rawOrder(draft.orderId)
      draft = this.readDraft(session.payload_json, raw.id, raw)
      draft.layoutChosen = false
      this.db.updateOrder(draft.orderId, { status: 'Awaiting Settings' })
      const next = this.layoutState(draft)
      this.db.setSession(customerId, next, draft)
      await this.ask(number, customerId, next, raw.page_count, settings.max_copies, draft)
      return
    }

    if (!draft.orderId) {
      if (keyword && upper.includes(keyword)) await this.reply(number, customerId, 'Hello! Send the PDF, JPG or PNG you want printed to start an order.')
      return
    }

    if (session.state === 'collecting_files') {
      if (FINISH_WORDS.has(upper)) {
        await this.finishFileCollection(number, customerId, draft, settings.max_copies)
      } else {
        await this.reply(number, customerId, 'Your file batch is open. Send any other PDFs or photos now, then reply DONE when you are finished.')
      }
      return
    }

    if (session.state === 'confirm') {
      if (/^[1-5]$/.test(upper) || upper === 'CONFIRM') await this.clearPrompt(number, draft)
      if (upper === '1' || upper === 'CONFIRM') { await this.confirm(number, customerId, draft); return }
      if (upper === '2') {
        const raw = this.db.rawOrder(draft.orderId)
        const files = this.db.filesForCode(raw.order_code)
        const imageOnly = files.length > 0 && files.every(file => file.mime.startsWith('image/'))
        draft.settingsScope = undefined
        draft.fileIndex = 0
        draft.fileSettings = []
        this.resetChoices(draft, imageOnly ? 'photo_grid' : 'normal')
        this.db.updateOrder(draft.orderId, { status: 'Awaiting Settings' })
        const next = 'settings_scope'
        this.db.setSession(customerId, next, draft)
        await this.ask(number, customerId, next, raw.page_count, settings.max_copies, draft)
        return
      }
      if (upper === '3') {
        this.db.setSession(customerId, 'add_file', draft)
        await this.reply(number, customerId, 'Send the next PDF or image as a WhatsApp document or photo.')
        return
      }
      if (upper === '4') {
        this.db.updateOrder(draft.orderId, { status: 'Cancelled' })
        this.db.setSession(customerId, 'idle', {})
        await this.reply(number, customerId, 'Your order was cancelled.')
        return
      }
      if (upper === '5') {
        this.db.pauseBot(number, true)
        await this.reply(number, customerId, 'The shop team can take over now. The bot is paused for your chat.')
        return
      }
      await this.ask(number, customerId, 'confirm', this.db.rawOrder(draft.orderId).page_count, settings.max_copies, draft)
      return
    }
    if (session.state === 'add_file') {
      await this.reply(number, customerId, 'Send the next PDF or image as an attachment. After your last file, reply DONE to review the full batch.')
      return
    }

    if (session.state === 'idle') {
      await this.reply(number, customerId, this.sinhala(draft)
        ? 'මේ order එක දැනට තහවුරු කරලා තියෙනවා. Settings වෙනස් කරන්න කලින් තෝරාගත් poll එක වෙනස් කරන්න, නැත්නම් අලුත් file එකක් එවන්න.'
        : 'This order is already confirmed. Change a previous settings poll to revise it, or send a new file to start another order.')
      return
    }

    const raw = this.db.rawOrder(draft.orderId)
    if (!raw || ['Cancelled', 'Completed', 'Ready'].includes(raw.status)) {
      this.db.setSession(customerId, 'idle', {})
      return
    }
    const files = this.db.filesForCode(raw.order_code)
    const commonPageCount = files.length ? Math.min(...files.map(file => file.page_count)) : raw.page_count
    const activeFile = files[draft.fileIndex ?? 0]
    const settingsPageCount = draft.settingsScope === 'separate' ? activeFile?.page_count ?? raw.page_count : commonPageCount
    let update: Partial<Draft>
    try {
      update = this.parseSettings(clean, session.state, draft, settingsPageCount, settings.max_copies)
    } catch (error) {
      await this.reply(number, customerId, (error as Error).message)
      await this.ask(number, customerId, session.state, settingsPageCount, settings.max_copies, draft)
      return
    }
    draft = { ...draft, ...update }
    if (session.state === 'settings_scope') {
      if (!draft.settingsScope) {
        await this.reply(number, customerId, this.sinhala(draft)
          ? 'එක් option එකක් තෝරන්න: 1 - සියලු file එකටම එකම settings, 2 - file එකින් එකට වෙනම settings.'
          : 'Choose one option: 1 for the same settings on every file, or 2 to set each file separately.')
        await this.ask(number, customerId, 'settings_scope', raw.page_count, settings.max_copies, draft)
        return
      }
      draft.fileIndex = 0
      draft.fileSettings = []
      const imageOnly = files.length > 0 && files.every(file => file.mime.startsWith('image/'))
      const first = files[0]
      const initialMode: LayoutMode = draft.settingsScope === 'same'
        ? imageOnly ? 'photo_grid' : 'normal'
        : first?.mime.startsWith('image/') ? 'photo_grid' : 'normal'
      this.resetChoices(draft, initialMode)
    }
    const next = this.nextState(draft)
    if (next) {
      this.db.setSession(customerId, next, draft)
      await this.ask(number, customerId, next, settingsPageCount, settings.max_copies, draft)
      return
    }
    try { this.finishSettings(draft, raw.page_count) }
    catch (error) {
      const retryState = draft.pages === 'selected' ? 'page_range' : 'pages'
      this.db.setSession(customerId, retryState, draft)
      await this.reply(number, customerId, `Please check the page selection: ${(error as Error).message}`)
      await this.ask(number, customerId, retryState, settingsPageCount, settings.max_copies, draft)
      return
    }
    if (draft.settingsScope === 'separate') {
      if (!activeFile) { await this.reply(number, customerId, 'I could not find the current file in this order. Reply MENU to restart the settings.'); return }
      const completed = [...(draft.fileSettings ?? []), { fileId: activeFile.id, settings: this.fileSettingsFor(activeFile, draft) }]
      const nextIndex = (draft.fileIndex ?? 0) + 1
      if (nextIndex < files.length) {
        const nextFile = files[nextIndex]
        draft.fileSettings = completed
        draft.fileIndex = nextIndex
        this.resetChoices(draft, nextFile.mime.startsWith('image/') ? 'photo_grid' : 'normal')
        const nextFileState = this.layoutState(draft)
        this.db.setSession(customerId, nextFileState, draft)
        const nextFileIntro = this.sinhala(draft)
          ? `${activeFile.display_name} settings save වුණා. දැන් file ${nextIndex + 1}/${files.length} සඳහා තෝරන්න: ${nextFile.display_name} (${nextFile.page_count} pages/photos).`
          : `Settings saved for ${activeFile.display_name}. Now choose settings for file ${nextIndex + 1} of ${files.length}: ${nextFile.display_name} (${nextFile.page_count} page(s)/photo(s)).`
        await this.reply(number, customerId, nextFileIntro)
        await this.ask(number, customerId, nextFileState, nextFile.page_count, settings.max_copies, draft)
        return
      }
      draft.fileSettings = completed
    }
    await this.saveAndSummarize(number, customerId, draft, raw)
  }

  async poll(number: string, messageId: string, selectedOption: string) {
    const customer = this.db.findCustomer(number)
    if (!customer || this.db.isBotPaused(customer.id)) return
    const session = this.db.session(customer.id)
    let draft: Draft
    try { draft = JSON.parse(session.payload_json) as Draft } catch { return }
    const prompt = draft.polls?.find(item => item.id === messageId)
    if (!prompt) return
    const choice = prompt.options.find(option => option.label === selectedOption)
    if (!choice || draft.pollAnswers?.[messageId] === choice.value) return
    draft.pollAnswers = { ...(draft.pollAnswers ?? {}), [messageId]: choice.value }
    this.db.addMessage(customer.id, 'in', `[poll choice: ${choice.label}]`)
    const isCurrent = draft.activePollId === messageId && session.state === prompt.state

    if (prompt.state === 'await_language' && !isCurrent) {
      draft.resumeState = session.state
      this.db.setSession(customer.id, 'await_language', draft)
      await this.applyLanguage(number, customer.id, draft, choice.value === '1' ? 'si' : 'en')
      return
    }

    if (!isCurrent && prompt.state === 'confirm') {
      const raw = draft.orderId ? this.db.rawOrder(draft.orderId) : null
      if (!raw || !['Awaiting Confirmation', 'Awaiting Payment', 'Pending Approval'].includes(raw.status)) return
      this.db.setSession(customer.id, 'confirm', draft)
      await this.text(number, choice.value, this.db.customerName(number))
      return
    }

    if (!isCurrent && prompt.state !== 'confirm') {
      const raw = draft.orderId ? this.db.rawOrder(draft.orderId) : null
      if (!raw || ['Cancelled', 'Completed', 'Ready', 'Printing', 'Submitted to Printer'].includes(raw.status)) return
      const files = this.db.filesForCode(raw.order_code)
      if (prompt.state === 'settings_scope') {
        const first = files[0]
        draft.settingsScope = undefined
        draft.fileIndex = 0
        draft.fileSettings = []
        this.resetChoices(draft, first?.mime.startsWith('image/') ? 'photo_grid' : 'normal')
      } else if (draft.settingsScope === 'separate') {
        const targetIndex = Math.min(prompt.fileIndex ?? 0, Math.max(0, files.length - 1))
        const target = files[targetIndex]
        if (!target) return
        if (targetIndex < (draft.fileIndex ?? 0)) {
          const saved = draft.fileSettings?.find(item => item.fileId === target.id)
          if (saved) this.restoreFileSettings(draft, saved.settings, target.page_count)
          draft.fileSettings = (draft.fileSettings ?? []).filter(item => files.findIndex(file => file.id === item.fileId) < targetIndex)
        }
        draft.fileIndex = targetIndex
        this.clearAfterPollState(draft, prompt.state)
      } else {
        this.clearAfterPollState(draft, prompt.state)
      }
      this.db.updateOrder(raw.id, { status: 'Awaiting Settings' })
      this.db.setSession(customer.id, prompt.state, draft)
      await this.reply(number, customer.id, this.sinhala(draft)
        ? 'පෙර තෝරාගැනීම වෙනස් කළා. ඒ තැනින් ඉදිරියට settings නැවත තහවුරු කරමු.'
        : 'You changed an earlier choice. Let’s confirm the settings again from that point.')
      await this.text(number, choice.value, this.db.customerName(number))
      return
    }

    this.db.setSession(customer.id, session.state, draft)
    await this.text(number, choice.value, this.db.customerName(number))
  }

  private clearAfterPollState(draft: Draft, state: string) {
    const clear = (...keys: Array<'photosPerSheet'|'pagesPerSheet'|'bookletBinding'|'colour'|'paperSize'|'copies'|'pages'|'sides'|'orientation'|'scale'>) => { for (const key of keys) delete draft[key] }
    switch (state) {
      case 'pdf_layout': this.resetChoices(draft, draft.layoutMode); break
      case 'photo_layout': draft.layoutMode = 'photo_grid'; draft.layoutChosen = false; clear('photosPerSheet','colour','paperSize','copies','pages','sides','orientation','scale'); break
      case 'pages_per_sheet': clear('pagesPerSheet','colour','paperSize','copies','pages','sides','orientation','scale'); break
      case 'booklet_binding': clear('bookletBinding','colour','paperSize','copies','pages'); break
      case 'colour': clear('colour','paperSize','copies','pages','sides','orientation','scale'); break
      case 'paper': clear('paperSize','copies','pages','sides','orientation','scale'); break
      case 'copies': clear('copies','pages','sides','orientation','scale'); break
      case 'pages': clear('pages','sides','orientation','scale'); break
      case 'sides': clear('sides','orientation','scale'); break
      case 'orientation': clear('orientation','scale'); break
      case 'scale': clear('scale'); break
    }
  }

  private restoreFileSettings(draft: Draft, settings: FilePrintSettings, pageCount: number) {
    draft.layoutMode = settings.layoutMode
    draft.layoutChosen = true
    draft.photosPerSheet = settings.layoutMode === 'photo_grid' ? settings.pagesPerSheet : undefined
    draft.pagesPerSheet = settings.layoutMode === 'nup' ? settings.pagesPerSheet : undefined
    draft.bookletBinding = settings.bookletBinding
    draft.colour = settings.colour === 'colour' ? 'colour' : 'bw'
    draft.paperSize = settings.paperSize
    draft.copies = settings.copies
    draft.sides = settings.sides === 'single' ? 'single' : 'duplex'
    draft.orientation = settings.layoutMode === 'photo_grid' ? 'auto' : settings.orientation
    draft.scale = settings.scale === 'actual' ? 'actual' : 'fit'
    if (settings.pageMode === 'all') draft.pages = 'all'
    else if (settings.pageMode === 'odd') draft.pages = Array.from({ length: pageCount }, (_, index) => index + 1).filter(page => page % 2 === 1)
    else if (settings.pageMode === 'even') draft.pages = Array.from({ length: pageCount }, (_, index) => index + 1).filter(page => page % 2 === 0)
    else if (settings.pageMode === 'current') draft.pages = settings.currentPage <= pageCount ? [settings.currentPage] : 'selected'
    else if (settings.pageMode === 'none') draft.pages = 'selected'
    else draft.pages = parsePageRanges(settings.selectedPages, pageCount)
  }

  private readDraft(payload: string, orderId: number, raw?: any, incomingMime?: string): Draft {
    let saved: Partial<Draft> = {}
    try { saved = JSON.parse(payload) as Partial<Draft> } catch { /* use stored order fields */ }
    const files = raw?.order_code ? this.db.filesForCode(raw.order_code) : []
    const allImages = files.length > 0 && files.every(file => file.mime.startsWith('image/'))
    const mode = saved.layoutMode ?? raw?.layout_mode ?? (incomingMime?.startsWith('image/') || allImages ? 'photo_grid' : 'normal')
    const useSavedOrderSettings = Boolean(raw && raw.status !== 'Awaiting Settings')
    return {
      orderId,
      layoutMode: mode,
      layoutChosen: saved.layoutChosen ?? (useSavedOrderSettings && ['normal','booklet','photo_grid','nup'].includes(raw.layout_mode)),
      language: saved.language,
      resumeState: saved.resumeState,
      settingsScope:saved.settingsScope,
      fileIndex:saved.fileIndex,
      fileSettings:saved.fileSettings,
      photosPerSheet: saved.photosPerSheet ?? (useSavedOrderSettings ? raw?.photos_per_sheet : undefined),
      pagesPerSheet:saved.pagesPerSheet,
      bookletBinding:saved.bookletBinding,
      colour: saved.colour ?? (useSavedOrderSettings ? raw?.colour : undefined),
      paperSize: saved.paperSize ?? (useSavedOrderSettings ? raw?.paper_size : undefined),
      copies: saved.copies ?? (useSavedOrderSettings ? raw?.copies : undefined),
      pages: saved.pages ?? (useSavedOrderSettings && raw?.selected_pages === 'all' ? 'all' : useSavedOrderSettings && raw?.selected_pages ? parsePageRanges(raw.selected_pages, raw.page_count) : undefined),
      sides: saved.sides ?? (useSavedOrderSettings ? raw?.sides : undefined),
      orientation:saved.orientation ?? (useSavedOrderSettings ? raw?.orientation : undefined),
      scale:saved.scale ?? (useSavedOrderSettings ? raw?.scale : undefined),
      pollMessageId: saved.pollMessageId,
      promptMessageId: saved.promptMessageId,
      activePollId: saved.activePollId,
      polls: saved.polls,
      pollAnswers: saved.pollAnswers,
    }
  }

  private layoutState(draft: Draft) { return draft.layoutMode === 'photo_grid' ? 'photo_layout' : 'pdf_layout' }

  private resetChoices(draft: Draft, layoutMode: LayoutMode) {
    draft.layoutMode = layoutMode
    draft.layoutChosen = false
    delete draft.photosPerSheet;delete draft.pagesPerSheet;delete draft.bookletBinding
    delete draft.colour;delete draft.paperSize;delete draft.copies;delete draft.pages;delete draft.sides
    delete draft.orientation;delete draft.scale
  }

  private parseSettings(text: string, state: string, draft: Draft, pageCount: number, maxCopies: number): Partial<Draft> {
    const value = text.toLowerCase().trim()
    const result: Partial<Draft> = {}
    if (state === 'settings_scope') {
      if (/^(1|same|same settings|all the same|ekama|okkoma ekama)$/.test(value) || /same settings|same for every|all same|ekama|okkoma ekama|එකම|සියල්ලටම එකම/.test(value)) result.settingsScope = 'same'
      else if (/^(2|separate|different|one by one|wenama|wen wenama)$/.test(value) || /separate|different settings|wenama|wen wenama|වෙනම|වෙන වෙනම/.test(value)) result.settingsScope = 'separate'
    } else if (state === 'pdf_layout') {
      if (/^(1|standard|normal)$/.test(value) || /standard/.test(value)) { result.layoutMode = 'normal'; result.layoutChosen = true }
      else if (/^(2|multiple|nup|pages per sheet)$/.test(value) || /multiple|pages per sheet|per side|පිටු කිහිපයක්|පිටු ගණනක්/.test(value)) { result.layoutMode = 'nup'; result.layoutChosen = true }
      else if (/^(3|booklet)$/.test(value) || /booklet|පොත් පිංච/.test(value)) { result.layoutMode = 'booklet'; result.layoutChosen = true; result.sides = 'duplex' }
    } else if (state === 'photo_layout') {
      const count = /^(auto|best|recommended)$/i.test(value)
        ? this.recommendedPhotosPerSheet(draft)
        : /\bphotos?\b|\bper\s+(?:a4\s+)?(?:side|sheet)\b/i.test(value)
          ? Number(value.match(/^(\d+)/)?.[1])
          : /^[1-5]$/.test(value) ? [1, 2, 4, 6, 9][Number(value) - 1] : Number(value)
      if (PHOTO_CHOICES.includes(count)) { result.layoutMode = 'photo_grid'; result.layoutChosen = true; result.photosPerSheet = count; result.paperSize = 'A4' }
    } else if (state === 'pages_per_sheet') {
      const count = Number(value.match(/^(\d+)/)?.[1])
      if ([2,4,6,8,9,16].includes(count)) result.pagesPerSheet = count
    } else if (state === 'booklet_binding') {
      if (/^(1|left|left binding)$/.test(value) || /left|වම්/.test(value)) result.bookletBinding = 'left'
      else if (/^(2|right|right binding)$/.test(value) || /right|දකුණු/.test(value)) result.bookletBinding = 'right'
    }

    const colour = value.match(/\b(black\s*(?:and|&)\s*white|b\s*&\s*w|bw|black|colour|color)\b|කළු\s*(?:සහ|හා)?\s*සුදු|වර්ණ|කලර්/i)
    if (colour) result.colour = /colour|color|වර්ණ|කලර්/i.test(colour[0]) ? 'colour' : 'bw'
    if (state === 'colour' && /^[12]$/.test(value)) result.colour = value === '1' ? 'bw' : 'colour'

    const size = value.match(/\b(a4|a3|a5|legal|letter)\b/i)
    if (size) result.paperSize = size[0].toUpperCase() === 'LEGAL' ? 'Legal' : size[0].toUpperCase() === 'LETTER' ? 'Letter' : size[0].toUpperCase()
    if (state === 'paper' && /^[1-5]$/.test(value)) result.paperSize = ({ '1': 'A4', '2': 'A3', '3': 'A5', '4': 'Legal', '5': 'Letter' } as Record<string, string>)[value]

    let copies: number | undefined
    const explicitCopies = value.match(/(?:\b(\d+)\s*(?:copies?|copy|කොපි|පිටපත්)\b)|(?:\b(?:copies?|copy)\s*(\d+)\b)/i)
    if (explicitCopies) copies = Number(explicitCopies[1] ?? explicitCopies[2])
    else if (state === 'copies' && /^\d+$/.test(value)) copies = Number(value)
    else {
      const words = value.match(/\b(eka|ekak|dekak|thunak|hatara|paha)\b|එකක්?|දෙකක්?|තුනක්?|හතර|පහ/i)?.[0]
      if (words) copies = ({ eka: 1, ekak: 1, dekak: 2, thunak: 3, hatara: 4, paha: 5, එක: 1, එකක්: 1, දෙක: 2, දෙකක්: 2, තුන: 3, තුනක්: 3, හතර: 4, පහ: 5 } as Record<string, number>)[words.toLowerCase()]
    }
    if (copies !== undefined) {
      if (copies < 1 || copies > maxCopies) throw new Error(`Copies must be between 1 and ${maxCopies}.`)
      result.copies = copies
    }

    if (/double\s*side|duplex|both\s*sides|දෙපැත්ත|දෙපස/i.test(value)) result.sides = 'duplex'
    else if (/single\s*side|one\s*side|එක්?\s*පැත්ත/i.test(value)) result.sides = 'single'
    if (state === 'sides' && /^[12]$/.test(value)) result.sides = value === '1' ? 'single' : 'duplex'

    if (state === 'orientation') {
      if (/^(1|portrait)$/.test(value) || /portrait|සිරස්/.test(value)) result.orientation = 'portrait'
      else if (/^(2|landscape)$/.test(value) || /landscape|තිරස්/.test(value)) result.orientation = 'landscape'
    }
    if (state === 'scale') {
      if (/^(1|fit|fit to paper)$/.test(value) || /fit|ගැළපෙන්න/.test(value)) result.scale = 'fit'
      else if (/^(2|actual|actual size|100%)$/.test(value) || /actual size|100%|සැබෑ ප්‍රමාණය/.test(value)) result.scale = 'actual'
    }

    if (/\ball\s*pages?\b|\ball\b|okkoma|සියලුම?|සියල්ල|ඔක්කොම/i.test(value)) result.pages = 'all'
    else if (state === 'pages' && /^(2|selected|specific|range)$/i.test(value)) result.pages = 'selected'
    else if (state === 'pages' && /^(1|all)$/i.test(value)) result.pages = 'all'
    else if (/[\d]+\s*(?:-|,|\b(?:to|until|idan|wenakan)\b)\s*[\d]+/i.test(value) || state === 'page_range') {
      const ranges = value.replace(/\b(?:pages?|page|from)\b/gi, '').replace(/\b(?:idan|to|until)\b/gi, '-').replace(/\bwenakan\b/gi, '').replace(/\s*-\s*/g, '-').replace(/^-|-$/g, '').trim()
      result.pages = parsePageRanges(ranges, pageCount)
    }
    if (state === 'page_range' && /^\d+$/.test(value)) result.pages = parsePageRanges(value, pageCount)
    if (state === 'pages' && /^\d+$/.test(value) && value !== '1' && value !== '2') result.pages = parsePageRanges(value, pageCount)
    return result
  }

  private nextState(draft: Draft): string | null {
    if (!draft.settingsScope) return 'settings_scope'
    if (!draft.layoutChosen) return this.layoutState(draft)
    if (draft.layoutMode === 'photo_grid' && !draft.photosPerSheet) return 'photo_layout'
    if (draft.layoutMode === 'nup' && !draft.pagesPerSheet) return 'pages_per_sheet'
    if (draft.layoutMode === 'booklet' && !draft.bookletBinding) return 'booklet_binding'
    if (!draft.colour) return 'colour'
    if (!draft.paperSize) return 'paper'
    if (!draft.copies) return 'copies'
    if (!draft.pages) return 'pages'
    if (draft.pages === 'selected') return 'page_range'
    if (!draft.sides && draft.layoutMode !== 'booklet') return 'sides'
    if (!draft.orientation && !['booklet','photo_grid'].includes(draft.layoutMode)) return 'orientation'
    if (!draft.scale && !['booklet','photo_grid'].includes(draft.layoutMode)) return 'scale'
    return null
  }

  private finishSettings(draft: Draft, totalPages: number) {
    if (!draft.layoutChosen) throw new Error('Choose a layout first.')
    if (draft.layoutMode === 'photo_grid' && !draft.photosPerSheet) throw new Error('Choose how many photos fit on each A4 page.')
    if (draft.pages === 'selected' || !draft.pages) throw new Error('Select pages first.')
    if (Array.isArray(draft.pages) && draft.pages.some(page => page > totalPages)) throw new Error(`Pages cannot exceed ${totalPages}.`)
    if (!draft.colour || !draft.paperSize || !draft.copies || (!draft.sides && draft.layoutMode !== 'booklet') || (!draft.orientation && !['booklet','photo_grid'].includes(draft.layoutMode)) || (!draft.scale && !['booklet','photo_grid'].includes(draft.layoutMode))) throw new Error('Some print settings are missing.')
  }

  private fileSettingsFor(file: { page_count: number }, draft: Draft): FilePrintSettings {
    const pagesPerSheet = draft.layoutMode === 'photo_grid' ? draft.photosPerSheet ?? 1 : draft.layoutMode === 'nup' ? draft.pagesPerSheet ?? 1 : 1
    const grids: Record<number, [number, number]> = { 1: [1,1], 2: [1,2], 4: [2,2], 6: [2,3], 8: [2,4], 9: [3,3], 16: [4,4] }
    const [nupRows, nupColumns] = grids[pagesPerSheet] ?? [1,1]
    const selectedPages = draft.pages === 'all' ? 'all' : (draft.pages as number[]).join(',')
    const orientation = draft.layoutMode === 'booklet' ? 'landscape' : draft.layoutMode === 'photo_grid' ? 'auto' : draft.orientation ?? 'portrait'
    return {
      printerName: '', paperSource: 0, copies: draft.copies!,
      paperSize: draft.layoutMode === 'photo_grid' ? 'A4' : draft.paperSize!,
      colour: draft.colour!, sides: draft.layoutMode === 'booklet' ? 'duplex' : draft.sides!,
      duplexFlip: draft.layoutMode === 'booklet' || orientation === 'landscape' ? 'short' : 'long',
      collate: true, reverseOrder: false,
      selectedPages, pageMode: draft.pages === 'all' ? 'all' : 'selected', currentPage: 1,
      orientation, scale: draft.scale ?? 'fit', scalePercent: 100,
      layoutMode: draft.layoutMode, pagesPerSheet, nupRows, nupColumns,
      pageOrder: 'horizontal', pageSpacing: 8, pageBorders: false,
      horizontalAlign: 'center', verticalAlign: 'center',
      bookletBinding: draft.bookletBinding ?? 'left', bookletSide: 'both', bindingMargin: 12, bookletCreep: 0,
      customWidthMm: 210, customHeightMm: 297, margins: { top: 0, right: 0, bottom: 0, left: 0 },
    }
  }

  private selectedPageCount(file: { page_count: number }, settings: FilePrintSettings) {
    if (settings.pageMode === 'all') return file.page_count
    if (settings.pageMode === 'odd') return Math.ceil(file.page_count / 2)
    if (settings.pageMode === 'even') return Math.floor(file.page_count / 2)
    if (settings.pageMode === 'current') return settings.currentPage <= file.page_count ? 1 : 0
    if (settings.pageMode === 'none') return 0
    return parsePageRanges(settings.selectedPages, file.page_count).length
  }

  private async saveAndSummarize(number: string, customerId: number, draft: Draft, raw: any) {
    const files = this.db.filesForCode(raw.order_code)
    let entries = draft.settingsScope === 'separate' ? [...(draft.fileSettings ?? [])] : files.map(file => ({ fileId: file.id, settings: this.fileSettingsFor(file, draft) }))
    if (entries.length !== files.length || files.some(file => !entries.some(entry => entry.fileId === file.id))) throw new Error('A print profile is missing for one of the files. Reply MENU to set the file options again.')
    const prices = this.db.getPricing()
    const linePrices = { ...prices, minimum_cents: 0 }
    let total = 0
    for (const entry of entries) {
      const file = files.find(candidate => candidate.id === entry.fileId)!
      const settings = entry.settings
      const selectedCount = this.selectedPageCount(file, settings)
      if (settings.layoutMode === 'photo_grid') {
        continue
      }
      const billable = settings.layoutMode === 'nup'
        ? Math.ceil(selectedCount / settings.pagesPerSheet)
        : settings.layoutMode === 'booklet'
          ? Math.ceil(selectedCount / 4) * (settings.bookletSide === 'both' ? 2 : 1)
          : selectedCount
      if (billable > 0) total += calculateOrderPrice(billable, { paperSize: settings.paperSize, colour: settings.colour === 'colour' ? 'colour' : 'bw', copies: settings.copies, sides: settings.sides === 'single' ? 'single' : 'duplex', selectedPages: 'all' }, linePrices)
    }
    const photoGroups = photoPrintGroups(entries.map(entry => {
      const file = files.find(candidate => candidate.id === entry.fileId)!
      return { mime: file.mime, pageCount: file.page_count, displayName: file.display_name, settings: entry.settings }
    }))
    for (const group of photoGroups) {
      if (group.printSides > 0) total += calculateOrderPrice(group.printSides, { paperSize: 'A4', colour: group.files[0].settings.colour === 'colour' ? 'colour' : 'bw', copies: group.copies, sides: group.sides === 'single' ? 'single' : 'duplex', selectedPages: 'all' }, linePrices)
    }
    total = Math.max(total, prices.minimum_cents)
    const selected = entries[0].settings
    this.db.saveOrderFileSettings(draft.orderId, entries, {
      status: 'Awaiting Confirmation',
      selected_pages: selected.pageMode === 'all' ? 'all' : selected.selectedPages,
      copies: selected.copies, colour: selected.colour === 'colour' ? 'colour' : 'bw',
      paper_size: selected.paperSize, sides: selected.sides,
      orientation: selected.orientation, scale: selected.scale,
      layout_mode: selected.layoutMode, photos_per_sheet: ['photo_grid','nup'].includes(selected.layoutMode) ? selected.pagesPerSheet : 1,
      total_cents: total, price_snapshot: prices,
    })
    this.db.setSession(customerId, 'confirm', draft)
    const code = raw.order_code ?? `PF-${String(draft.orderId).padStart(4, '0')}`
    const sinhala = this.sinhala(draft)
    const summaries = entries.map(entry => {
      const file = files.find(candidate => candidate.id === entry.fileId)!
      const settings = entry.settings
      const pageLabel = settings.pageMode === 'all' ? `${sinhala ? 'සියලු පිටු' : 'All'} (${file.page_count})` : settings.selectedPages
      const layout = settings.layoutMode === 'booklet' ? `Booklet (${settings.bookletBinding} binding)` : settings.layoutMode === 'photo_grid' ? sinhala ? `A4 පැත්තකට ${settings.pagesPerSheet} ඡායාරූප` : `${settings.pagesPerSheet} photos per A4 side` : settings.layoutMode === 'nup' ? sinhala ? `එක් පැත්තකට පිටු ${settings.pagesPerSheet}ක්` : `${settings.pagesPerSheet} pages per side` : sinhala ? 'සාමාන්‍ය පිටු' : 'Standard pages'
      const fitScale = ['booklet','photo_grid'].includes(settings.layoutMode) || settings.scale === 'fit'
      if (sinhala) return `• ${file.display_name}\n  පිටු: ${pageLabel} · පිටපත්: ${settings.copies} · කඩදාසි: ${settings.paperSize} · වර්ණය: ${settings.colour === 'bw' ? 'කළු සුදු' : 'වර්ණ'} · පැති: ${settings.sides === 'single' ? 'එක් පැත්තක්' : 'දෙපැත්තම'} · ${layout} · ${settings.orientation} · ${fitScale ? 'කඩදාසියට ගැළපෙන්න' : 'සැබෑ ප්‍රමාණය'}`
      return `• ${file.display_name}\n  Pages: ${pageLabel} · ${settings.copies} cop${settings.copies === 1 ? 'y' : 'ies'} · ${settings.paperSize} · ${settings.colour === 'bw' ? 'Black & white' : 'Colour'} · ${settings.sides === 'single' ? 'Single side' : 'Double side'} · ${layout} · ${settings.orientation} · ${fitScale ? 'Fit to paper' : 'Actual size'}`
    })
    const summary = sinhala
      ? `මුද්‍රණ ඇණවුමේ සාරාංශය\nOrder ID: ${code}\nඑක් එක් file එකේ settings:\n${summaries.join('\n')}\nමුළු මුදල: ${money(total)}\n\nසෑම file එකකම settings පරීක්ෂා කරන්න. 1 - Confirm, 2 - වෙනස් කරන්න, 3 - file එකක් එක් කරන්න, 4 - Cancel, 5 - Shop එකට කතා කරන්න.`
      : `PRINT ORDER SUMMARY\nOrder ID: ${code}\nSettings for each file:\n${summaries.join('\n')}\nTotal: ${money(total)}\n\nPlease review every file setting. Reply 1 to confirm, 2 to change settings, 3 to add a file, 4 to cancel, or 5 for the shop owner.`
    const photoSummary = photoGroups.length ? `Photo output plan:\n${photoGroups.map(group => `${group.photoCount} photo(s) at ${group.photosPerSheet} per A4 side = ${group.printSides} printed side(s) per copy; ${group.paperSheetsPerCopy} physical A4 sheet(s) per copy${group.copies > 1 ? ` x ${group.copies} copies = ${group.totalPaperSheets} sheets` : ''} (${group.sides === 'duplex' ? 'duplex' : 'single-side'}).`).join('\n')}\nTotal photo A4 sheets: ${photoGroups.reduce((sum, group) => sum + group.totalPaperSheets, 0)}` : ''
    const caption=sinhala?`ඔබගේ order bill එක මෙන්න. විස්තර පරීක්ෂා කර පහළ confirmation එක තෝරන්න.`:`Your ${code} print order bill is attached. Please review it and choose Confirm below.`
    if(this.sendInvoice){
      try{await this.sendInvoice(number,customerId,{orderCode:code,customerName:this.db.customerName(number),totalCents:total,items:entries.map((entry,index)=>{const file=files.find(candidate=>candidate.id===entry.fileId)!;return{name:file.display_name,detail:summaries[index]?.split('\n').slice(1).join(' ').trim()||summaries[index]}}),note:photoSummary,caption})}
      catch{await this.reply(number,customerId,photoSummary?`${summary}\n\n${photoSummary}`:summary)}
    }else await this.reply(number,customerId,photoSummary?`${summary}\n\n${photoSummary}`:summary)
    await this.ask(number, customerId, 'confirm', raw.page_count, this.db.getSettings().max_copies, draft)
  }

  async requestReconfirmation(code: string, sendToCustomer = true) {
    const raw = this.db.getOrder(code)
    if (!raw) throw new Error('Order not found after saving the new settings.')
    const customer = this.db.findCustomer(raw.customer_number)
    if (!customer) throw new Error('Order customer was not found.')
    const savedSession = this.db.session(customer.id)
    const draft = this.readDraft(savedSession.payload_json, raw.id, raw)
    const selected = raw.selected_pages === 'all' ? 'all' : parsePageRanges(raw.selected_pages, raw.page_count)
    const chosenDraft: Draft = {
      ...draft,
      layoutChosen: true,
      pages: selected,
      photosPerSheet: Number(raw.photos_per_sheet) || 1,
      sides: raw.sides,
    }
    this.db.setSession(customer.id, 'confirm', chosenDraft)
    if (!sendToCustomer) return
    const files = this.db.filesForCode(code)
    const sinhala = this.sinhala(chosenDraft)
    const lines = files.map(file => {
      const setting = file.settings
      const pageLabel = setting.pageMode === 'none' ? (sinhala ? 'පිටු නැහැ' : 'No pages') : setting.pageMode === 'all' ? `${sinhala ? 'සියලු පිටු' : 'All'} (${file.page_count})` : setting.pageMode === 'current' ? `${sinhala ? 'පිටුව' : 'Page'} ${setting.currentPage}` : setting.pageMode === 'odd' ? (sinhala ? 'ඔත්තේ පිටු' : 'Odd pages') : setting.pageMode === 'even' ? (sinhala ? 'ඉරට්ටේ පිටු' : 'Even pages') : setting.selectedPages
      const layout = setting.layoutMode === 'booklet' ? `${sinhala ? 'Booklet' : 'Booklet'} · ${setting.bookletBinding === 'left' ? (sinhala ? 'වම් binding' : 'left binding') : (sinhala ? 'දකුණු binding' : 'right binding')}` : setting.layoutMode === 'photo_grid' ? sinhala ? `A4 පැත්තකට ${setting.pagesPerSheet} ඡායාරූප` : `${setting.pagesPerSheet} photos per side` : setting.layoutMode === 'nup' ? sinhala ? `එක් පැත්තකට පිටු ${setting.pagesPerSheet}ක්` : `${setting.pagesPerSheet} pages per side` : sinhala ? 'සාමාන්‍ය පිටු' : 'Standard pages'
      return sinhala
        ? `• ${file.display_name}: ${pageLabel} · පිටපත් ${setting.copies} · ${setting.paperSize} · ${setting.colour === 'colour' ? 'වර්ණ' : 'කළු සුදු'} · ${setting.sides === 'duplex' ? 'දෙපැත්තම' : 'එක් පැත්තක්'} · ${layout}`
        : `• ${file.display_name}: ${pageLabel} · ${setting.copies} cop${setting.copies === 1 ? 'y' : 'ies'} · ${setting.paperSize} · ${setting.colour === 'colour' ? 'Colour' : 'B&W'} · ${setting.sides === 'duplex' ? 'Double side' : 'Single side'} · ${layout}`
    })
    const summary = sinhala
      ? `Shop එක ඔබගේ print settings වෙනස් කළා. එක් එක් PDF එකේ අලුත් settings බලලා තහවුරු කරන්න.\n\nමුද්‍රණ ඇණවුමේ සාරාංශය\nOrder ID: ${code}\n${lines.join('\n')}\nමුළු මුදල: ${money(raw.total_cents)}\n\n1 - Confirm, 2 - Settings නැවත වෙනස් කරන්න, 4 - Cancel.`
      : `The shop updated your print settings. Review the settings for every PDF and confirm again.\n\nPRINT ORDER SUMMARY\nOrder ID: ${code}\n${lines.join('\n')}\nTotal: ${money(raw.total_cents)}\n\nReply 1 to confirm, 2 to change settings, or 4 to cancel.`
    const caption=sinhala?`Order ${code} bill එක යාවත්කාලීන කළා. විස්තර පරීක්ෂා කර පහළින් නැවත confirm කරන්න.`:`The bill for ${code} has been updated. Review it and confirm again below.`
    if(this.sendInvoice){
      try{await this.sendInvoice(raw.customer_number,customer.id,{orderCode:code,customerName:this.db.customerName(raw.customer_number),totalCents:raw.total_cents,items:files.map((file,index)=>({name:file.display_name,detail:lines[index]?.split(': ').slice(1).join(': ')??''})),note:'',caption})}
      catch{await this.reply(raw.customer_number,customer.id,summary)}
    }else await this.reply(raw.customer_number,customer.id,summary)
    await this.ask(raw.customer_number, customer.id, 'confirm', raw.page_count, this.db.getSettings().max_copies, chosenDraft)
  }

  async confirm(number: string, customerId: number, draft: Draft) {
    const settings = this.db.getSettings()
    const sinhala = this.sinhala(draft)
    const raw = this.db.rawOrder(draft.orderId)
    if (!raw) return
    if (settings.require_payment) {
      this.db.updateOrder(draft.orderId, { status: 'Awaiting Payment' })
      this.db.setSession(customerId, 'idle', { language: draft.language })
      await this.reply(number, customerId, sinhala ? `Order ${raw.order_code} confirm වුණා. Print කිරීමට පෙර payment එක shop එකෙන් verify කළ යුතුයි. Shop එකේදී ගෙවන්න, නැත්නම් bank transfer receipt එක review සඳහා එවන්න.` : `Order ${raw.order_code} is confirmed. Payment must be verified before printing. Pay at the shop or send a bank transfer receipt for manual review.`)
      try { await this.sendOrderQr?.(raw.order_code) } catch { /* the shop can resend the order QR from its order list */ }
      return
    }
    this.db.updateOrder(draft.orderId, {
      status: settings.auto_printing && !settings.pause_all_printing ? 'Queued' : 'Pending Approval',
      confirmed_at: new Date().toISOString(),
    })
    this.db.setSession(customerId, 'idle', { ...draft, polls: (draft.polls ?? []).filter(poll => poll.state !== 'await_language') })
    const code = raw.order_code ?? `PF-${String(draft.orderId).padStart(4, '0')}`
    await this.reply(number, customerId, sinhala
      ? `ස්තූතියි. Order ${code} confirm වුණා. ${settings.auto_printing && !settings.pause_all_printing ? 'Print queue එකට එක් කළා.' : 'Shop එකේ approval එක බලාපොරොත්තුවෙන් තියෙනවා.'}`
      : `Thank you. Order ${code} is confirmed. ${settings.auto_printing && !settings.pause_all_printing ? 'It has been added to the print queue.' : 'It is waiting for shop approval.'}`)
    try { await this.sendOrderQr?.(code) } catch { /* the shop can resend the order QR from its order list */ }
    if (settings.auto_printing && !settings.pause_all_printing) {
      try { await this.onConfirmed(code) }
      catch {
        const current = this.db.getOrder(code)
        if (current?.status === 'Queued') this.db.updateOrder(current.id, { status: 'Pending Approval' })
        await this.reply(number, customerId, sinhala ? `${code} confirm වුණා, නමුත් printer එකට යැවීම අසාර්ථකයි. Shop එක පරීක්ෂා කරයි.` : `${code} is confirmed, but automatic printer submission failed. The shop will review it.`)
      }
    }
  }

  private prompt(state: string, pageCount: number, maxCopies: number, draft: Draft) {
    if (this.sinhala(draft)) {
      switch (state) {
        case 'settings_scope': return 'ගොනු සැකසුම්: 1 - සියල්ලටම එකම  2 - file එකින් එකට වෙනම'
        case 'pdf_layout': return 'PDF layout: 1 - සාමාන්‍ය  2 - පැත්තකට පිටු කිහිපයක්  3 - Booklet'
        case 'photo_layout': return `A4 photos: 1 - 1  2 - 2  3 - 4  4 - 6  5 - 9. Reply "3 photos" for 3 per sheet, or AUTO for best fit (${this.recommendedPhotosPerSheet(draft)}).`
        case 'pages_per_sheet': return 'එක් පැත්තකට පිටු: 2 / 4 / 6 / 8 / 9 / 16 (ගණන reply කරන්න)'
        case 'booklet_binding': return 'Booklet binding: 1 - වම  2 - දකුණ'
        case 'colour': return 'වර්ණය: 1 - කළු සුදු  2 - වර්ණ'
        case 'paper': return 'කඩදාසි: 1 - A4  2 - A3  3 - A5  4 - Legal  5 - Letter'
        case 'copies': return `පිටපත් ගණන: 1 සිට ${maxCopies} අතර අංකය reply කරන්න.`
        case 'pages': return `පිටු: 1 - සියල්ල (${pageCount})  2 - තෝරන්න`
        case 'page_range': return `පිටු range එක reply කරන්න (උදා: 1-5, 2,4,6; 1-${pageCount} අතර).`
        case 'sides': return 'පැති: 1 - එක් පැත්ත  2 - දෙපැත්ත'
        case 'orientation': return 'දිශාව: 1 - Portrait  2 - Landscape'
        case 'scale': return 'ප්‍රමාණය: 1 - කඩදාසියට ගැළපෙන්න  2 - 100%'
        case 'confirm': return '1 - Confirm  2 - Settings වෙනස් කරන්න  3 - File එකක් එක් කරන්න  4 - Cancel  5 - Shop'
      }
    }
    switch (state) {
      case 'settings_scope': return 'File settings: 1 - Same for all  2 - Set each file separately'
      case 'pdf_layout': return 'PDF layout: 1 - Standard  2 - Multiple pages per side  3 - Booklet'
      case 'photo_layout': return `Photos per A4 side: 1 - 1  2 - 2  3 - 4  4 - 6  5 - 9. Reply "3 photos" for 3 per sheet, or AUTO for best fit (${this.recommendedPhotosPerSheet(draft)}).`
      case 'pages_per_sheet': return 'Pages per side: 2 / 4 / 6 / 8 / 9 / 16 (reply with count)'
      case 'booklet_binding': return 'Booklet binding: 1 - Left  2 - Right'
      case 'colour': return 'Colour: 1 - Black & white  2 - Colour'
      case 'paper': return 'Paper: 1 - A4  2 - A3  3 - A5  4 - Legal  5 - Letter'
      case 'copies': return `Copies: reply with a number from 1 to ${maxCopies}.`
      case 'pages': return `Pages: 1 - All (${pageCount})  2 - Selected pages`
      case 'page_range': return `Page range (1-${pageCount}), e.g. 1-5, 2,4,6 or 1-3,7,9.`
      case 'sides': return 'Sides: 1 - Single  2 - Double'
      case 'orientation': return 'Orientation: 1 - Portrait  2 - Landscape'
      case 'scale': return 'Scale: 1 - Fit  2 - Actual size (100%)'
      case 'confirm': return '1 - Confirm  2 - Change settings  3 - Add file  4 - Cancel  5 - Shop owner'
      default: return 'Send MENU for order settings, CANCEL to cancel, HELP for help, or STATUS to check your current order.'
    }
  }
}
