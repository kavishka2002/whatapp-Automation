import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrintFlowDatabase } from '../src/services/database/database'
import { OrderService } from '../src/services/orders/orders'

let root = ''
let db: PrintFlowDatabase | null = null
afterEach(() => { db?.close(); db = null; if (root) fs.rmSync(root, { recursive: true, force: true }); root = '' })

describe('owner order settings', () => {
  it('saves booklet settings and returns a confirmed order to customer confirmation', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-settings-'))
    db = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
    const customerId = db.ensureCustomer('94770000004', 'Booklet customer')
    const orderId = db.createOrder(customerId, { id: 'pdf-1', name: 'book.pdf', path: path.join(root, 'book.pdf'), mime: 'application/pdf', bytes: 100, pages: 5 })
    const code = db.rawOrder(orderId).order_code
    db.updateOrder(orderId, { status: 'Pending Approval' })

    const result = new OrderService(db).updatePrintSettings(code, {
      copies: 2, paperSize: 'A4', colour: 'bw', sides: 'single', selectedPages: '1-5',
      orientation: 'portrait', scale: 'fit', layoutMode: 'booklet', photosPerSheet: 1,
    })

    expect(result.needsReconfirmation).toBe(true)
    expect(db.rawOrder(orderId)).toMatchObject({ status: 'Awaiting Confirmation', sides: 'duplex', orientation: 'landscape', layout_mode: 'booklet', selected_pages: '1,2,3,4,5' })
    expect(db.listOrders()[0].layoutMode).toBe('booklet')
  })

  it('prices photo grids by output A4 sheets and stores the selected photos per sheet', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-settings-'))
    db = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
    const customerId = db.ensureCustomer('94770000005', 'Photo customer')
    const orderId = db.createOrder(customerId, { id: 'image-1', name: 'photo.png', path: path.join(root, 'photo.png'), mime: 'image/png', bytes: 100, pages: 1 })
    const code = db.rawOrder(orderId).order_code
    db.updatePricing({ a4_bw: 1000, minimum_cents: 0 })

    new OrderService(db).updatePrintSettings(code, {
      copies: 2, paperSize: 'A4', colour: 'bw', sides: 'single', selectedPages: 'all',
      orientation: 'portrait', scale: 'fit', layoutMode: 'photo_grid', photosPerSheet: 4,
    })

    expect(db.rawOrder(orderId)).toMatchObject({ layout_mode: 'photo_grid', photos_per_sheet: 4, total_cents: 2000 })
  })

  it('persists and prices independent print settings for each PDF in the same order', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-per-file-'))
    db = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
    const customerId = db.ensureCustomer('94770000006', 'Multi PDF customer')
    const orderId = db.createOrder(customerId, { id: 'pdf-1', name: 'lecture-one.pdf', path: path.join(root, 'one.pdf'), mime: 'application/pdf', bytes: 100, pages: 4 })
    db.addFileToOrder(orderId, { id: 'pdf-2', name: 'lecture-two.pdf', path: path.join(root, 'two.pdf'), mime: 'application/pdf', bytes: 100, pages: 4 })
    const code = db.rawOrder(orderId).order_code
    db.updateOrder(orderId, { status: 'Pending Approval' })
    db.updatePricing({ a4_bw: 1000, a3_bw: 2000, minimum_cents: 0, duplex_factor: 1 })
    const files = db.filesForCode(code)
    const first = { ...files[0].settings, selectedPages: '1-2', pageMode: 'selected' as const, paperSize: 'A4', copies: 1 }
    const second = { ...files[1].settings, selectedPages: '2,4', pageMode: 'selected' as const, paperSize: 'A3', copies: 3, sides: 'duplex' as const, duplexFlip: 'short' as const }

    new OrderService(db).updatePrintSettings(code, { files: [
      { fileId: files[0].id, settings: first },
      { fileId: files[1].id, settings: second },
    ] })

    expect(db.filesForCode(code).map(file => file.settings)).toMatchObject([
      { selectedPages: '1,2', pageMode: 'selected', paperSize: 'A4', copies: 1, sides: 'single' },
      { selectedPages: '2,4', pageMode: 'selected', paperSize: 'A3', copies: 3, sides: 'duplex', duplexFlip: 'short' },
    ])
    expect(db.rawOrder(orderId)).toMatchObject({ status: 'Awaiting Confirmation', total_cents: 14000 })
    expect(db.listOrders()[0].files).toHaveLength(2)
  })

  it('prices identical photo sheet profiles across files as one shared A4 layout', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-photo-batch-'))
    db = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
    const customerId = db.ensureCustomer('94770000007', 'Photo batch')
    const orderId = db.createOrder(customerId, { id: 'image-1', name: 'photo-1.png', path: path.join(root, 'photo-1.png'), mime: 'image/png', bytes: 100, pages: 1 })
    for (let index = 2; index <= 5; index++) db.addFileToOrder(orderId, { id: `image-${index}`, name: `photo-${index}.png`, path: path.join(root, `photo-${index}.png`), mime: 'image/png', bytes: 100, pages: 1 })
    const code = db.rawOrder(orderId).order_code
    const files = db.filesForCode(code)
    const shared = { ...files[0].settings, layoutMode: 'photo_grid' as const, pagesPerSheet: 4, paperSize: 'A4', pageMode: 'all' as const, selectedPages: 'all' }
    new OrderService(db).updatePrintSettings(code, { files: files.map(file => ({ fileId: file.id, settings: { ...shared } })) })

    expect(db.rawOrder(orderId).total_cents).toBe(2000)
    expect(db.filesForCode(code).every(file => file.settings.layoutMode === 'photo_grid')).toBe(true)
  })

  it('batches photo files when only their selected-page mode differs', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'printfLow-photo-selection-'))
    db = new PrintFlowDatabase(path.join(root, 'shop.sqlite3'))
    const customerId = db.ensureCustomer('94770000008', 'Photo selection batch')
    const orderId = db.createOrder(customerId, { id: 'image-1', name: 'photo-1.png', path: path.join(root, 'photo-1.png'), mime: 'image/png', bytes: 100, pages: 1 })
    for (let index = 2; index <= 4; index++) db.addFileToOrder(orderId, { id: `image-${index}`, name: `photo-${index}.png`, path: path.join(root, `photo-${index}.png`), mime: 'image/png', bytes: 100, pages: 1 })
    const code = db.rawOrder(orderId).order_code
    db.updatePricing({ a4_bw: 1000, minimum_cents: 0 })
    const files = db.filesForCode(code)
    const shared = { ...files[0].settings, layoutMode: 'photo_grid' as const, pagesPerSheet: 4, paperSize: 'A4', pageMode: 'all' as const, selectedPages: 'all' }
    new OrderService(db).updatePrintSettings(code, { files: files.map((file, index) => ({ fileId: file.id, settings: index < 2 ? { ...shared, pageMode: 'current' as const, currentPage: 1, selectedPages: '1' } : { ...shared } })) })

    expect(db.rawOrder(orderId).total_cents).toBe(1000)
  })
})
