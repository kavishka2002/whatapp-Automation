import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { PrintFlowDatabase } from '../src/services/database/database'
import { DocumentService } from '../src/services/documents/documents'
import { ChatbotService } from '../src/services/chatbot/chatbot'

let root = ''
let db: PrintFlowDatabase | null = null
afterEach(() => { db?.close(); db = null; if (root) fs.rmSync(root, { recursive: true, force: true }); root = '' })

function makePdf(pages: number) {
  return (async () => { const pdf = await PDFDocument.create(); for (let i = 0; i < pages; i++) pdf.addPage([300, 400]); return Buffer.from(await pdf.save()) })()
}

function setup(requirePayment = false) {
  const database = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
  db = database
  const docs = new DocumentService(path.join(root, 'documents'), () => 20 * 1024 * 1024)
  const sent: Array<{ id: string; body: string }> = []
  const polls: Array<{ id: string; question: string; options: string[] }> = []
  const orderQrs: string[] = []
  let counter = 0
  if (requirePayment) database.updateSettings({ require_payment: true })
  const bot = new ChatbotService(
    database,
    docs,
    async (_number, body) => { const id = `message-${++counter}`; sent.push({ id, body }); return id },
    async () => {},
    async () => {},
    async (_number, question, options) => { const id = `poll-${++counter}`; polls.push({ id, question, options }); return id },
    async code => { orderQrs.push(code) },
  )
  return { bot, database, sent, polls, orderQrs }
}

async function choose(bot: ChatbotService, number: string, poll: { id: string; options: string[] }, label: string) {
  expect(poll.options).toContain(label)
  await bot.poll(number, poll.id, label)
}

describe('single-choice WhatsApp polls', () => {
  it('uses tap-to-reply polls and accepts a changed earlier print choice', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-poll-change-'))
    const { bot, database, polls } = setup()
    const number = '94770000101'
    await bot.document(number, 'assignment.pdf', await makePdf(3), 'application/pdf')
    expect(polls[0]).toMatchObject({ question: 'භාෂාව / Language තෝරන්න', options: ['සිංහල', 'English'] })
    await choose(bot, number, polls[0], 'English')
    await bot.text(number, 'DONE')
    await choose(bot, number, polls[1], 'Same settings for all files')
    await choose(bot, number, polls[2], 'Standard pages')
    await choose(bot, number, polls[3], 'Black & white')
    await choose(bot, number, polls[4], 'A4')

    const customer = database.findCustomer(number)!
    expect(database.session(customer.id).state).toBe('copies')
    await choose(bot, number, polls[3], 'Colour')

    expect(database.session(customer.id).state).toBe('paper')
    expect(JSON.parse(database.session(customer.id).payload_json)).toMatchObject({ colour: 'colour' })
    expect(polls.at(-1)?.question).toBe('Choose paper size')
  })

  it('sends the job QR after final confirmation', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-poll-qr-'))
    const { bot, database, polls, orderQrs } = setup()
    const number = '94770000102'
    await bot.document(number, 'one.pdf', await makePdf(2), 'application/pdf')
    await choose(bot, number, polls[0], 'සිංහල')
    await bot.text(number, 'DONE')
    await choose(bot, number, polls[1], 'සියලු files එකම settings')
    await choose(bot, number, polls[2], 'සාමාන්‍ය පිටු')
    await choose(bot, number, polls[3], 'කළු සහ සුදු')
    await choose(bot, number, polls[4], 'A4')
    await bot.text(number, '2')
    await choose(bot, number, polls[5], 'සියලු පිටු (2)')
    await choose(bot, number, polls[6], 'එක් පැත්ත')
    await choose(bot, number, polls[7], 'Portrait')
    await choose(bot, number, polls[8], 'කඩදාසියට ගැළපෙන්න')
    await choose(bot, number, polls[9], 'Order එක තහවුරු කරන්න')
    expect(orderQrs).toEqual(['PF-0001'])
    expect(database.getOrder('PF-0001').status).toBe('Pending Approval')

    await choose(bot, number, polls[3], 'වර්ණ')
    const customer = database.findCustomer(number)!
    expect(database.session(customer.id).state).toBe('paper')
    expect(database.getOrder('PF-0001').status).toBe('Awaiting Settings')
    expect(JSON.parse(database.session(customer.id).payload_json)).toMatchObject({ colour: 'colour' })
  })

  it('still sends the job QR when printing waits for payment verification', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-poll-payment-'))
    const { bot, database, polls, orderQrs } = setup(true)
    const number = '94770000103'
    await bot.document(number, 'payment.pdf', await makePdf(1), 'application/pdf')
    await choose(bot, number, polls[0], 'English')
    await bot.text(number, 'DONE')
    await choose(bot, number, polls[1], 'Same settings for all files')
    await choose(bot, number, polls[2], 'Standard pages')
    await choose(bot, number, polls[3], 'Black & white')
    await choose(bot, number, polls[4], 'A4')
    await bot.text(number, '1')
    await choose(bot, number, polls[5], 'All pages (1)')
    await choose(bot, number, polls[6], 'Single side')
    await choose(bot, number, polls[7], 'Portrait')
    await choose(bot, number, polls[8], 'Fit to paper')
    await choose(bot, number, polls[9], 'Confirm order')
    expect(orderQrs).toEqual(['PF-0001'])
    expect(database.getOrder('PF-0001').status).toBe('Awaiting Payment')
  })
})
