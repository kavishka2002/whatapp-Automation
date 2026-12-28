import fs from 'node:fs/promises'
import path from 'node:path'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'
import type { PrintFlowDatabase } from '../database/database'

export class PickupTicketService {
  private readonly root: string
  constructor(private readonly db: PrintFlowDatabase, root: string) {
    this.root = path.resolve(root)
  }

  async getOrCreate(orderCode: string): Promise<{ path: string; orderCode: string }> {
    if (!/^PF-\d{4,}$/.test(orderCode)) throw new Error('Invalid order reference')
    const order = this.db.getOrder(orderCode)
    if (!order) throw new Error('Order not found')
    if (!['Awaiting Payment', 'Pending Approval', 'Queued', 'Printing', 'Submitted to Printer', 'Ready', 'Completed'].includes(order.status)) throw new Error('An order QR ticket is available after the customer confirms the order')

    const saved = this.db.pickupTicket(order.id)
    if (saved) {
      const existing = path.resolve(saved.file_path)
      if (existing.startsWith(this.root + path.sep) && path.basename(existing) === `${orderCode}-order-qr.pdf`) {
        try { await fs.access(existing); return { path: existing, orderCode } } catch { /* recreate a missing ticket below */ }
      }
    }

    await fs.mkdir(this.root, { recursive: true })
    const output = path.join(this.root, `${orderCode}-order-qr.pdf`)
    const pdf = await PDFDocument.create()
    const page = pdf.addPage([420, 595])
    const regular = await pdf.embedFont(StandardFonts.Helvetica)
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
    const green = rgb(0.02, 0.48, 0.35)
    page.drawRectangle({ x: 0, y: 505, width: 420, height: 90, color: rgb(0.07, 0.14, 0.22) })
    page.drawText('PRINTFLOW LK', { x: 28, y: 557, size: 11, font: bold, color: rgb(0.44, 0.9, 0.73) })
    page.drawText('PRINT JOB QR', { x: 28, y: 528, size: 23, font: bold, color: rgb(1, 1, 1) })
    page.drawText(orderCode, { x: 28, y: 464, size: 28, font: bold, color: green })
    page.drawText('Shop can scan this QR or enter the job number', { x: 28, y: 438, size: 11, font: regular, color: rgb(0.3, 0.36, 0.42) })

    const qrBytes = await QRCode.toBuffer(orderCode, { type: 'png', width: 640, margin: 4, errorCorrectionLevel: 'H' })
    const qr = await pdf.embedPng(qrBytes)
    page.drawImage(qr, { x: 28, y: 245, width: 160, height: 160 })

    page.drawText(`Customer: ${String(order.customer_name || 'Customer').slice(0, 42)}`, { x: 215, y: 380, size: 11, font: regular, color: rgb(0.13, 0.18, 0.23) })
    page.drawText(`Total: Rs. ${(Number(order.total_cents || 0) / 100).toFixed(2)}`, { x: 215, y: 356, size: 12, font: bold, color: green })
    page.drawText('Files:', { x: 215, y: 325, size: 11, font: bold, color: rgb(0.13, 0.18, 0.23) })
    const files = this.db.filesForCode(orderCode)
    files.slice(0, 5).forEach((file, index) => {
      page.drawText(`- ${file.display_name.slice(0, 28)}`, { x: 215, y: 303 - index * 19, size: 9, font: regular, color: rgb(0.3, 0.36, 0.42) })
    })
    if (files.length > 5) page.drawText(`and ${files.length - 5} more file(s)`, { x: 215, y: 303 - 5 * 19, size: 9, font: regular, color: rgb(0.3, 0.36, 0.42) })

    const shop = String(this.db.getSettings().shop_name || 'PrintFlow LK').slice(0, 55)
    page.drawLine({ start: { x: 28, y: 205 }, end: { x: 392, y: 205 }, thickness: 1, color: rgb(0.86, 0.89, 0.91) })
    page.drawText(shop, { x: 28, y: 179, size: 12, font: bold, color: rgb(0.07, 0.14, 0.22) })
    page.drawText(`Issued: ${new Date().toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })}`, { x: 28, y: 157, size: 9, font: regular, color: rgb(0.38, 0.43, 0.48) })
    page.drawText('Job reference only. This ticket is not proof of payment.', { x: 28, y: 65, size: 9, font: regular, color: rgb(0.38, 0.43, 0.48) })
    page.drawText(orderCode, { x: 28, y: 39, size: 10, font: bold, color: green })

    await fs.writeFile(output, await pdf.save(), { mode: 0o600 })
    this.db.savePickupTicket(order.id, output)
    return { path: output, orderCode }
  }
}
