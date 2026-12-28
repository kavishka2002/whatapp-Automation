import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
import { DocumentService } from '../src/services/documents/documents'

let root = ''
afterEach(async () => { if (root) await fs.rm(root, { recursive: true, force: true }); root = '' })

describe('print layout composition', () => {
  it('imposes a multi-page PDF into landscape booklet sides and pads to a multiple of four', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'printfLow-booklet-'))
    const docs = new DocumentService(path.join(root, 'documents'), () => 20 * 1024 * 1024)
    const source = await PDFDocument.create()
    for (let page = 0; page < 5; page++) source.addPage([300, 400])
    const sourcePath = path.join(root, 'source.pdf')
    const outputPath = path.join(root, 'booklet.pdf')
    await fs.writeFile(sourcePath, await source.save())

    const sides = await docs.compose([{ stored_path: sourcePath, mime: 'application/pdf', page_count: 5 }], 'all', outputPath, 'A4', 'landscape', 'fit', 'booklet')
    const result = await PDFDocument.load(await fs.readFile(outputPath))
    expect(sides).toBe(4)
    expect(result.getPageCount()).toBe(4)
    expect(result.getPage(0).getWidth()).toBeGreaterThan(result.getPage(0).getHeight())
  })

  it('places photos onto selected A4 sheets using the chosen photo count', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'printfLow-photo-grid-'))
    const docs = new DocumentService(path.join(root, 'documents'), () => 20 * 1024 * 1024)
    const files: Array<{ stored_path: string; mime: string; page_count: number }> = []
    for (let index = 0; index < 5; index++) {
      const filePath = path.join(root, `photo-${index}.png`)
      const png = await sharp({ create: { width: 120 + index, height: 80, channels: 3, background: { r: 50 * index, g: 120, b: 180 } } }).png().toBuffer()
      await fs.writeFile(filePath, png)
      files.push({ stored_path: filePath, mime: 'image/png', page_count: 1 })
    }
    const outputPath = path.join(root, 'photo-grid.pdf')

    const sheets = await docs.compose(files, 'all', outputPath, 'A4', 'portrait', 'fit', 'photo_grid', 4)
    const result = await PDFDocument.load(await fs.readFile(outputPath))
    expect(sheets).toBe(2)
    expect(result.getPageCount()).toBe(2)
    expect(result.getPage(0).getWidth()).toBeLessThan(result.getPage(0).getHeight())
  })


  it('lays multiple PDF pages onto each configured sheet', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'printfLow-nup-'))
    const docs = new DocumentService(path.join(root, 'documents'), () => 20 * 1024 * 1024)
    const source = await PDFDocument.create()
    for (let page = 0; page < 5; page++) source.addPage([300, 400])
    const sourcePath = path.join(root, 'source.pdf')
    const outputPath = path.join(root, 'nup.pdf')
    await fs.writeFile(sourcePath, await source.save())
    const sheets = await docs.compose([{ stored_path: sourcePath, mime: 'application/pdf', page_count: 5 }], 'all', outputPath, 'A4', 'portrait', 'fit', 'nup', 4, {
      pagesPerSheet: 4, nupRows: 2, nupColumns: 2, pageOrder: 'horizontal', pageSpacing: 5, pageBorders: true,
      margins: { top: 5, right: 5, bottom: 5, left: 5 },
    })
    const result = await PDFDocument.load(await fs.readFile(outputPath))
    expect(sheets).toBe(2)
    expect(result.getPageCount()).toBe(2)
    expect(result.getPage(0).getWidth()).toBeLessThan(result.getPage(0).getHeight())
  })
})
