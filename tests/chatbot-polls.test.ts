import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
import { PrintFlowDatabase } from '../src/services/database/database'
import { DocumentService } from '../src/services/documents/documents'
import { ChatbotService } from '../src/services/chatbot/chatbot'

let root = ''
let db: PrintFlowDatabase | null = null
afterEach(() => {
  db?.close()
  db = null
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

function makePdf(pages: number) {
  return (async () => {
    const pdf = await PDFDocument.create()
    for (let index = 0; index < pages; index++) pdf.addPage([300, 400])
    return Buffer.from(await pdf.save())
  })()
}

function setup() {
  const database = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
  db = database
  const docs = new DocumentService(path.join(root, 'documents'), () => 20 * 1024 * 1024)
  const sent: Array<{ id: string; body: string }> = []
  const removed: string[] = []
  let messageNumber = 0
  const bot = new ChatbotService(
    database,
    docs,
    async (_number, body) => {
      const id = `out-${++messageNumber}`
      sent.push({ id, body })
      return id
    },
    async () => {},
    async (_number, id) => { removed.push(id) },
  )
  return { bot, docs, sent, removed, database }
}

describe('WhatsApp one-time text settings', () => {
  it('sends distinct photo and PDF receipts and identifies each file type in a mixed batch', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-file-receipts-'))
    const { bot, sent, database } = setup()
    const number = '94770000010'
    const customerId = database.ensureCustomer(number, 'Photo PDF customer')
    database.setSession(customerId, 'idle', { language: 'en' })
    const png = await sharp({ create: { width: 80, height: 80, channels: 3, background: { r: 20, g: 80, b: 140 } } }).png().toBuffer()

    await bot.document(number, 'shop-photo.png', png, 'image/png')
    await bot.document(number, 'order-form.pdf', await makePdf(2), 'application/pdf')

    expect(sent[0].body).toContain('Photo received: shop-photo.png (1 photo).')
    expect(sent[1].body).toContain('PDF received: order-form.pdf (2 pages).')
    expect(sent[1].body).toContain('Identified 1 photo(s): shop-photo.png; 1 PDF(s), 2 PDF page(s): order-form.pdf (2 pages).')
    expect(database.listOrders()[0].files.map(file => file.mime)).toEqual(['image/png', 'application/pdf'])
  })

  it('keeps previous text prompts in the WhatsApp conversation after a valid reply', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-text-language-'))
    const { bot, sent, removed, database } = setup()
    const number = '94770000009'
    await bot.document(number, 'first.pdf', await makePdf(1), 'application/pdf')

    expect(sent[0].body).toBe('භාෂාව / Language තෝරන්න\n1 - සිංහල\n2 - English')
    await bot.text(number, '2')
    expect(removed).not.toContain(sent[0].id)
    expect(database.session(database.findCustomer(number)!.id).state).toBe('collecting_files')
    await bot.text(number, 'DONE')
    const scopePrompt = sent.at(-1)!
    expect(scopePrompt.body).toContain('File settings: 1 - Same for all  2 - Set each file separately')

    await bot.text(number, '1')
    expect(removed).not.toContain(scopePrompt.id)
    expect(sent.at(-1)?.body).toBe('PDF layout: 1 - Standard  2 - Multiple pages per side  3 - Booklet')
    expect(database.session(database.findCustomer(number)!.id).state).toBe('pdf_layout')
  })

  it('collects a complete profile independently for each PDF, including a booklet profile', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-text-per-file-'))
    const { bot, database } = setup()
    const number = '94770000004'
    await bot.document(number, 'first.pdf', await makePdf(2), 'application/pdf')
    await bot.text(number, '2')
    await bot.document(number, 'second.pdf', await makePdf(3), 'application/pdf')
    await bot.text(number, 'DONE')

    for (const answer of ['2', '1', '2', '2', '2', '1', '2', '2', '1', '3', '2', '1', '1', '1', '1']) {
      await bot.text(number, answer)
    }

    const customer = database.findCustomer(number)!
    const order = database.orderForCustomer(customer.id, ['Awaiting Confirmation'])!
    const files = database.filesForCode(order.id)
    expect(files.map(file => file.display_name)).toEqual(['first.pdf', 'second.pdf'])
    expect(files[0].settings).toMatchObject({ layoutMode: 'normal', colour: 'colour', paperSize: 'A3', copies: 2, sides: 'duplex', orientation: 'landscape' })
    expect(files[1].settings).toMatchObject({ layoutMode: 'booklet', bookletBinding: 'right', colour: 'bw', paperSize: 'A4', copies: 1, sides: 'duplex', orientation: 'landscape' })
    expect(order.totalCents).toBe(22000)
    expect(database.session(customer.id).state).toBe('confirm')
    await bot.text(number, '1')
    expect(database.getOrder(order.id)?.status).toBe('Pending Approval')
  })

  it('asks how many PDF pages go on each sheet side and saves the N-up profile', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-text-nup-'))
    const { bot, database, sent } = setup()
    const number = '94770000005'
    await bot.document(number, 'lecture.pdf', await makePdf(4), 'application/pdf')
    await bot.text(number, '2')
    await bot.text(number, 'DONE')
    for (const answer of ['1', '2', '4', '2', '2', '2', '1', '2', '2', '2']) await bot.text(number, answer)

    const customer = database.findCustomer(number)!
    const order = database.orderForCustomer(customer.id, ['Awaiting Confirmation'])!
    expect(order.files[0].settings).toMatchObject({ layoutMode: 'nup', pagesPerSheet: 4, nupRows: 2, nupColumns: 2, colour: 'colour', paperSize: 'A3', copies: 2, sides: 'duplex', orientation: 'landscape', scale: 'actual' })
    expect(sent.some(message => message.body.includes('Pages per side: 2 / 4 / 6 / 8 / 9 / 16'))).toBe(true)
  })

  it('keeps Sinhala after selection and uses compact Sinhala menus', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-text-si-'))
    const { bot, sent } = setup()
    const number = '94770000006'
    await bot.document(number, 'sinhala.pdf', await makePdf(1), 'application/pdf')
    await bot.text(number, '1')
    await bot.text(number, 'DONE')
    expect(sent.at(-1)?.body).toContain('ගොනු සැකසුම්')
    await bot.text(number, '1')
    expect(sent.at(-1)?.body).toBe('PDF layout: 1 - සාමාන්‍ය  2 - පැත්තකට පිටු කිහිපයක්  3 - Booklet')
    await bot.text(number, '3')
    expect(sent.at(-1)?.body).toBe('Booklet binding: 1 - වම  2 - දකුණ')
  })

  it('maps the compact photo-grid choice numbers to the correct photos per sheet', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-text-photo-'))
    const { bot, database, sent } = setup()
    const number = '94770000002'
    const png = await sharp({ create: { width: 80, height: 80, channels: 3, background: { r: 20, g: 80, b: 140 } } }).png().toBuffer()
    await bot.document(number, 'photo.png', png, 'image/png')
    await bot.text(number, '2')
    await bot.text(number, 'DONE')
    await bot.text(number, '1')
    expect(sent.at(-1)?.body).toContain('Photos per A4 side: 1 - 1  2 - 2  3 - 4  4 - 6  5 - 9')
    await bot.text(number, '3')
    const customer = database.findCustomer(number)!
    expect(database.session(customer.id).state).toBe('colour')
    expect(JSON.parse(database.session(customer.id).payload_json)).toMatchObject({ layoutMode: 'photo_grid', photosPerSheet: 4, paperSize: 'A4' })
  })

  it('uses the selected language when the shop edits settings and requests confirmation again', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-text-reconfirm-si-'))
    const { bot, database, sent } = setup()
    const customerId = database.ensureCustomer('94770000007', 'Shop edit customer')
    const orderId = database.createOrder(customerId, { id: 'edited-pdf', name: 'edited.pdf', path: path.join(root, 'edited.pdf'), mime: 'application/pdf', bytes: 100, pages: 2 })
    const code = database.rawOrder(orderId).order_code
    database.updateOrder(orderId, { status: 'Pending Approval' })
    database.setSession(customerId, 'idle', { language: 'si' })

    await bot.requestReconfirmation(code)

    expect(sent[0].body).toContain('Shop එක ඔබගේ print settings වෙනස් කළා')
    expect(sent.at(-1)?.body).toContain('1 - Confirm  2 - Settings වෙනස් කරන්න')
  })
})
