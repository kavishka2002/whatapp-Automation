import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { PDFDocument, rgb, type PDFEmbeddedPage, type PDFPage } from 'pdf-lib'
import sharp from 'sharp'
import type { FilePrintSettings } from '../../types/models'

const MIME_EXT: Record<string, string> = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
}
const PAPER_POINTS: Record<string, [number, number]> = {
  A3: [841.89, 1190.55], A4: [595.28, 841.89], A5: [419.53, 595.28], A6: [297.64, 419.53],
  B4: [708.66, 1000.63], B5: [498.90, 708.66], Letter: [612, 792], Legal: [612, 1008], Executive: [522, 756],
}
const PHOTO_GRID_OPTIONS: Record<number, Array<[number, number]>> = {
  1: [[1, 1]], 2: [[1, 2], [2, 1]], 3: [[1, 3], [3, 1]],
  4: [[2, 2]], 6: [[2, 3], [3, 2]], 9: [[3, 3]],
}
const PHOTO_SAFE_MARGIN_MM = 8

export interface StoredDocument { id: string; name: string; path: string; mime: string; bytes: number; pages: number }

export class DocumentService {
  constructor(private readonly root: string, private readonly maxBytes: () => number) {}

  private async ensureRoot() { await fs.mkdir(this.root, { recursive: true }) }

  async acceptMedia(input: { data: Buffer; name: string; mime: string }): Promise<StoredDocument> {
    await this.ensureRoot()
    const mime = input.mime.toLowerCase().split(';')[0].trim()
    const ext = MIME_EXT[mime]
    if (!ext) throw new Error('Only PDF, JPG, JPEG and PNG files are supported. Please resend as a PDF or image.')
    if (input.data.length === 0 || input.data.length > this.maxBytes()) throw new Error(`File is empty or exceeds the ${Math.floor(this.maxBytes() / 1024 / 1024)} MB limit.`)
    this.verifyMagic(input.data, mime)
    const id = crypto.randomUUID()
    const target = path.join(this.root, `${id}.${ext}`)
    await fs.writeFile(target, input.data, { flag: 'wx', mode: 0o600 })
    try {
      const pages = mime === 'application/pdf' ? await this.pageCount(input.data) : 1
      return { id, name: path.basename(input.name || `document.${ext}`).slice(0, 160), path: target, mime, bytes: input.data.length, pages }
    } catch (error) {
      await fs.rm(target, { force: true })
      throw new Error(`Unable to read this document. It may be damaged or password protected. ${String((error as Error).message).slice(0, 120)}`)
    }
  }

  private verifyMagic(data: Buffer, mime: string) {
    const ok = mime === 'application/pdf'
      ? data.subarray(0, 1024).includes(Buffer.from('%PDF-'))
      : mime === 'image/png'
        ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    if (!ok) throw new Error('The file contents do not match the reported file type. Please resend the file.')
  }

  async pageCount(bytes: Buffer): Promise<number> {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, verbosity: 0 })
    try {
      const document = await task.promise
      const count = document.numPages
      await document.destroy()
      return count
    } catch (error) {
      await task.destroy().catch(() => {})
      throw error
    }
  }

  async imageToPdf(input: Buffer, paper: string, orientation: 'portrait' | 'landscape' | 'auto', fit = true): Promise<Buffer> {
    let [width, height] = this.paperPoints(paper)
    if(orientation==='auto'){const metadata=await sharp(input).rotate().metadata();orientation=(metadata.width??1)>(metadata.height??1)?'landscape':'portrait'}
    if (orientation === 'landscape') [width, height] = [height, width]
    const png = await sharp(input).rotate().png().toBuffer()
    const document = await PDFDocument.create()
    const page = document.addPage([width, height])
    const image = await document.embedPng(png)
    const factor = fit ? Math.min(width / image.width, height / image.height) : 1
    const drawWidth = image.width * factor
    const drawHeight = image.height * factor
    page.drawImage(image, { x: (width - drawWidth) / 2, y: (height - drawHeight) / 2, width: drawWidth, height: drawHeight })
    return Buffer.from(await document.save())
  }

  async extractPages(inputPath: string, pages: number[], outPath: string) {
    const source = await PDFDocument.load(await fs.readFile(inputPath), { ignoreEncryption: false })
    const output = await PDFDocument.create()
    const copied = await output.copyPages(source, pages.map(page => page - 1))
    for (const page of copied) output.addPage(page)
    await fs.writeFile(outPath, await output.save(), { mode: 0o600 })
  }

  async compose(
    files: Array<{ stored_path: string; mime: string; page_count: number }>,
    selectedPages: 'all' | number[],
    outPath: string,
    paper: string,
    orientation: 'portrait' | 'landscape' | 'auto',
    scale: 'fit' | 'actual' | 'shrink' | 'custom',
    layoutMode: 'normal' | 'booklet' | 'photo_grid' | 'nup' = 'normal',
    photosPerSheet = 1,
    advanced?: Partial<FilePrintSettings>,
  ) {
    if (!files.length) throw new Error('No document files were supplied to the print composer.')
    if (layoutMode === 'photo_grid') return this.composePhotoGrid(files, selectedPages, outPath, photosPerSheet, orientation, advanced)

    const merged = await PDFDocument.create()
    for (const file of files) {
      let bytes: Buffer
      if (file.mime.startsWith('image/')) {
        bytes = await this.imageToPdf(await fs.readFile(file.stored_path), paper, orientation, scale === 'fit')
      } else bytes = await fs.readFile(file.stored_path)
      const source = await PDFDocument.load(bytes, { ignoreEncryption: false })
      const pages = await merged.copyPages(source, source.getPageIndices())
      for (const page of pages) merged.addPage(page)
    }
    let indices = selectedPages === 'all' ? merged.getPageIndices() : selectedPages.map(page => page - 1)
    if (indices.some(index => index < 0 || index >= merged.getPageCount())) throw new Error('Selected pages are outside the combined document page count.')
    if (advanced?.reverseOrder) indices = indices.reverse()
    const selected = await merged.copyPages(merged, indices)
    for(const page of selected)if(!page.node.Contents())page.drawRectangle({x:-1,y:-1,width:0.1,height:0.1,opacity:0})
    const output = await PDFDocument.create()
    if (layoutMode === 'booklet') {
      for (const sourcePage of selected) {
        if (!sourcePage.node.Contents()) sourcePage.drawRectangle({ x: -1, y: -1, width: 0.1, height: 0.1, opacity: 0 })
      }
      const [baseWidth, baseHeight] = this.paperPoints(paper, advanced)
      const sheetWidth = Math.max(baseWidth, baseHeight)
      const sheetHeight = Math.min(baseWidth, baseHeight)
      const total = Math.ceil(selected.length / 4) * 4
      const embed: Array<PDFEmbeddedPage | null> = []
      for (const sourcePage of selected) {
        try {
          const embeddedPage = (await output.embedPages([sourcePage]))[0]
          await embeddedPage.embed()
          embed.push(embeddedPage)
        }
        catch (error) {
          if (String((error as Error).message).includes('missing Contents')) embed.push(null)
          else throw error
        }
      }
      for (let sheet = 0; sheet < total / 4; sheet++) {
        const front = [total - 1 - (sheet * 2), sheet * 2]
        const back = [sheet * 2 + 1, total - 2 - (sheet * 2)]
        if (advanced?.bookletBinding === 'right') { front.reverse(); back.reverse() }
        const sides = advanced?.bookletSide ?? 'both'
        if (sides !== 'back') this.drawBookletSide(output, [sheetWidth, sheetHeight], embed, front, advanced, sheet)
        if (sides !== 'front') this.drawBookletSide(output, [sheetWidth, sheetHeight], embed, back, advanced, sheet)
      }
    } else await this.drawPagesOnSheets(output, selected, paper, orientation, scale, layoutMode, advanced)
    await fs.writeFile(outPath, await output.save(), { mode: 0o600 })
    if (layoutMode === 'booklet') { const sides=advanced?.bookletSide??'both';return Math.ceil(selected.length / 4) * (sides==='both'?2:1) }
    const perSheet=layoutMode==='nup'?Math.max(1,(advanced?.nupRows??1)*(advanced?.nupColumns??1)):1
    return Math.ceil(selected.length/perSheet)
  }

  private paperPoints(paper:string,advanced?:Partial<FilePrintSettings>):[number,number] { if(paper==='Custom'&&advanced?.customWidthMm&&advanced.customHeightMm)return[advanced.customWidthMm*2.83465,advanced.customHeightMm*2.83465];return PAPER_POINTS[paper]??PAPER_POINTS.A4 }

  private async drawPagesOnSheets(output:PDFDocument,pages:PDFPage[],paper:string,orientation:'portrait'|'landscape'|'auto',scale:'fit'|'actual'|'shrink'|'custom',layoutMode:'normal'|'booklet'|'photo_grid'|'nup',advanced?:Partial<FilePrintSettings>) {
    const rows=layoutMode==='nup'?Math.max(1,Math.min(4,advanced?.nupRows??1)):1
    const columns=layoutMode==='nup'?Math.max(1,Math.min(4,advanced?.nupColumns??1)):1
    const perSheet=rows*columns
    const gap=(advanced?.pageSpacing??0)*2.83465
    for(let start=0;start<pages.length;start+=perSheet){
      const autoLandscape=orientation==='auto'&&pages[start].getWidth()>pages[start].getHeight()
      let [sheetWidth,sheetHeight]=this.paperPoints(paper,advanced)
      const landscape=orientation==='landscape'||autoLandscape
      if(landscape&&sheetHeight>sheetWidth)[sheetWidth,sheetHeight]=[sheetHeight,sheetWidth]
      if(orientation==='portrait'&&sheetWidth>sheetHeight)[sheetWidth,sheetHeight]=[sheetHeight,sheetWidth]
      const canvas=output.addPage([sheetWidth,sheetHeight])
      const margin=advanced?.margins??{top:0,right:0,bottom:0,left:0}
      const mTop=margin.top*2.83465,mRight=margin.right*2.83465,mBottom=margin.bottom*2.83465,mLeft=margin.left*2.83465
      const usableW=sheetWidth-mLeft-mRight-gap*(columns-1),usableH=sheetHeight-mTop-mBottom-gap*(rows-1)
      if(usableW<=0||usableH<=0)throw new Error('Margins and page spacing leave no printable area.')
      const slotW=usableW/columns,slotH=usableH/rows
      for(let index=start;index<Math.min(start+perSheet,pages.length);index++){
        const row=advanced?.pageOrder==='vertical'?(index-start)%rows:Math.floor((index-start)/columns)
        const column=advanced?.pageOrder==='vertical'?Math.floor((index-start)/rows):(index-start)%columns
        const page=pages[index]
        let embedded:PDFEmbeddedPage|undefined
        try{embedded=(await output.embedPages([page]))[0];await embedded.embed()}catch(error){if(!String((error as Error).message).includes('missing Contents'))throw error;embedded=undefined}
        const x0=mLeft+column*(slotW+gap),y0=sheetHeight-mTop-(row+1)*slotH-row*gap
        if(!embedded){if(advanced?.pageBorders)canvas.drawRectangle({x:x0,y:y0,width:slotW,height:slotH,borderWidth:0.5,borderColor:rgb(0.55,0.55,0.55)});continue}
        const fit=Math.min((slotW-8)/embedded.width,(slotH-8)/embedded.height)
        const factor=scale==='actual'?1:scale==='custom'?(advanced?.scalePercent??100)/100:scale==='shrink'?Math.min(1,fit):fit
        const width=embedded.width*factor,height=embedded.height*factor
        if(width>slotW||height>slotH)throw new Error('Actual or custom scale exceeds the sheet area. Reduce scale or increase the paper size/margins.')
        const alignX=advanced?.horizontalAlign==='left'?x0:advanced?.horizontalAlign==='right'?x0+slotW-width:x0+(slotW-width)/2
        const alignY=advanced?.verticalAlign==='bottom'?y0:advanced?.verticalAlign==='top'?y0+slotH-height:y0+(slotH-height)/2
        const x=alignX,y=alignY
        canvas.drawPage(embedded,{x,y,width,height})
        if(advanced?.pageBorders)canvas.drawRectangle({x:x0,y:y0,width:slotW,height:slotH,borderWidth:0.5,borderColor:rgb(0.55,0.55,0.55)})
      }
    }
  }

  private drawBookletSide(output: PDFDocument, dimensions: [number, number], pages: Array<PDFEmbeddedPage | null>, indexes: number[], advanced?:Partial<FilePrintSettings>, sheetIndex=0) {
    const [sheetWidth, sheetHeight] = dimensions
    const page = output.addPage([sheetWidth, sheetHeight])
    const mm=2.83465,margin=advanced?.margins??{top:0,right:0,bottom:0,left:0}
    const mTop=margin.top*mm,mRight=margin.right*mm,mBottom=margin.bottom*mm,mLeft=margin.left*mm
    const gutter = (advanced?.bindingMargin??12)*mm
    const slotWidth = (sheetWidth - mLeft - mRight - gutter) / 2
    const usableHeight=sheetHeight-mTop-mBottom
    if(slotWidth<=8||usableHeight<=8)throw new Error('Booklet margins and binding gutter leave no printable area.')
    for (let slot = 0; slot < 2; slot++) {
      const image = pages[indexes[slot]]
      const x0=mLeft+slot*(slotWidth+gutter),y0=mBottom
      if (!image) { if(advanced?.pageBorders)page.drawRectangle({x:x0,y:y0,width:slotWidth,height:usableHeight,borderWidth:.5,borderColor:rgb(.55,.55,.55)});continue }
      const maxWidth = slotWidth - 8
      const maxHeight = usableHeight - 8
      const factor = Math.min(maxWidth / image.width, maxHeight / image.height)
      const width = image.width * factor
      const height = image.height * factor
      const creep=(advanced?.bookletCreep??0)*2.83465*sheetIndex*(slot===0?-1:1)
      const x = (advanced?.horizontalAlign==='left'?x0:advanced?.horizontalAlign==='right'?x0+slotWidth-width:x0+(slotWidth-width)/2)+creep
      const y = advanced?.verticalAlign==='bottom'?y0:advanced?.verticalAlign==='top'?y0+usableHeight-height:y0+(usableHeight-height)/2
      page.drawPage(image, { x, y, width, height })
      if(advanced?.pageBorders)page.drawRectangle({x:x0,y:y0,width:slotWidth,height:usableHeight,borderWidth:.5,borderColor:rgb(.55,.55,.55)})
    }
  }

  private async composePhotoGrid(
    files: Array<{ stored_path: string; mime: string; page_count: number }>,
    selectedPages: 'all' | number[],
    outPath: string,
    photosPerSheet: number,
    orientation:'portrait'|'landscape'|'auto'='portrait',
    advanced?:Partial<FilePrintSettings>,
  ) {
    if (!files.every(file => file.mime.startsWith('image/'))) throw new Error('Photo grid printing supports image-only orders. Remove PDFs or choose standard pages.')
    const gridOptions = PHOTO_GRID_OPTIONS[photosPerSheet]
    if (!gridOptions) throw new Error('Choose 1, 2, 3, 4, 6, or 9 photos per A4 sheet.')
    const photos = files.map(file => file.stored_path)
    const indices = selectedPages === 'all' ? photos.map((_, index) => index) : selectedPages.map(page => page - 1)
    if (indices.some(index => index < 0 || index >= photos.length)) throw new Error('Selected photos are outside this order.')

    const output = await PDFDocument.create()
    const safeMargin = (side: 'top'|'right'|'bottom'|'left') => Math.max(PHOTO_SAFE_MARGIN_MM, advanced?.margins?.[side] ?? 0) * 2.83465
    const margin={top:safeMargin('top'),right:safeMargin('right'),bottom:safeMargin('bottom'),left:safeMargin('left')}
    const gapMm=advanced?.pageSpacing===undefined||advanced.pageSpacing===8?4:Math.max(1,Math.min(8,advanced.pageSpacing))
    const gap=gapMm*2.83465
    const imageDimensions = await Promise.all(indices.map(async index => {
      const metadata = await sharp(photos[index]).rotate().metadata()
      return { width: metadata.width ?? 1, height: metadata.height ?? 1 }
    }))
    const pageOrientations = orientation === 'auto' ? ['portrait','landscape'] as const : [orientation]
    let chosen: { columns:number; rows:number; sheetOrientation:'portrait'|'landscape'; pageWidth:number; pageHeight:number; score:number } | null = null
    for (const sheetOrientation of pageOrientations) {
      let [pageWidth,pageHeight]=PAPER_POINTS.A4
      if(sheetOrientation==='landscape')[pageWidth,pageHeight]=[pageHeight,pageWidth]
      for (const [columns,rows] of gridOptions) {
        const cellWidth = (pageWidth - margin.left - margin.right - gap * (columns - 1)) / columns
        const cellHeight = (pageHeight - margin.top - margin.bottom - gap * (rows - 1)) / rows
        if(cellWidth<=8||cellHeight<=8)continue
        const score = imageDimensions.reduce((sum,image)=>{
          const factor=Math.min((cellWidth-8)/image.width,(cellHeight-8)/image.height)
          return sum + image.width*factor*image.height*factor
        },0)
        if(!chosen||score>chosen.score)chosen={columns,rows,sheetOrientation,pageWidth,pageHeight,score}
      }
    }
    if(!chosen)throw new Error('Photo margins and spacing leave no printable area.')
    const {columns,rows,sheetOrientation,pageWidth,pageHeight}=chosen
    const cellWidth = (pageWidth - margin.left - margin.right - gap * (columns - 1)) / columns
    const cellHeight = (pageHeight - margin.top - margin.bottom - gap * (rows - 1)) / rows
    let page = output.addPage([pageWidth, pageHeight])
    for (let index = 0; index < indices.length; index++) {
      const position = index % photosPerSheet
      if (index > 0 && position === 0) page = output.addPage([pageWidth, pageHeight])
      const row = advanced?.pageOrder==='vertical'?position%rows:Math.floor(position/columns)
      const column = advanced?.pageOrder==='vertical'?Math.floor(position/rows):position%columns
      const png = await sharp(await fs.readFile(photos[indices[index]])).rotate().png().toBuffer()
      const image = await output.embedPng(png)
      const factor = Math.min((cellWidth-8) / image.width, (cellHeight-8) / image.height)
      const width = image.width * factor
      const height = image.height * factor
      const x0=margin.left+column*(cellWidth+gap),y0=pageHeight-margin.top-(row+1)*cellHeight-row*gap
      const x = advanced?.horizontalAlign==='left'?x0:advanced?.horizontalAlign==='right'?x0+cellWidth-width:x0+(cellWidth-width)/2
      const y = advanced?.verticalAlign==='bottom'?y0:advanced?.verticalAlign==='top'?y0+cellHeight-height:y0+(cellHeight-height)/2
      page.drawImage(image, { x, y, width, height })
      if(advanced?.pageBorders)page.drawRectangle({x:x0,y:y0,width:cellWidth,height:cellHeight,borderWidth:.5,borderColor:rgb(.55,.55,.55)})
    }
    await fs.writeFile(outPath, await output.save(), { mode: 0o600 })
    return Math.ceil(indices.length / photosPerSheet)
  }

  async read(filePath: string) { return fs.readFile(filePath) }
  async delete(filePath: string) { await fs.rm(filePath, { force: true }) }
}
