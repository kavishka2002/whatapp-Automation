import fs from 'node:fs/promises'
import path from 'node:path'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { DashboardData, OrderRecord } from '../../types/models'

export async function writeOrdersReport(destination:string,dashboard:DashboardData,orders:OrderRecord[]) {
  const doc=await PDFDocument.create();const font=await doc.embedFont(StandardFonts.Helvetica);const bold=await doc.embedFont(StandardFonts.HelveticaBold);let page=doc.addPage([595.28,841.89]);let y=790
  const title=(text:string,size=11)=>{page.drawText(text,{x:42,y,size,font:bold,color:rgb(.08,.25,.2)});y-=size+8}
  const line=(text:string,size=8,color=rgb(.3,.36,.42))=>{page.drawText(text.slice(0,100),{x:42,y,size,font,color});y-=13}
  title('PrintFlow LK — Orders report',18);line(`Generated: ${new Date().toLocaleString('en-LK',{timeZone:'Asia/Colombo'})}`,8);y-=10
  title('Today');line(`Orders: ${dashboard.todayOrders}    Pending: ${dashboard.pendingOrders}    Printing: ${dashboard.printingOrders}`,9);line(`Verified income: Rs ${(dashboard.todayIncomeCents/100).toFixed(2)}    Failed: ${dashboard.failedOrders}`,9);y-=12
  title('Order history');line('Order ID | Customer | File | Pages | Copies | Total (Rs) | Status',8,rgb(.08,.25,.2));
  for(const o of orders){if(y<55){page=doc.addPage([595.28,841.89]);y=790;line('Order history — continued',8,rgb(.08,.25,.2))}const customer=o.customerName.length>18?o.customerName.slice(0,17)+'…':o.customerName;const file=o.fileName.length>22?o.fileName.slice(0,21)+'…':o.fileName;line(`${o.id} | ${customer} | ${file} | ${o.pageCount} | ${o.copies} | ${(o.totalCents/100).toFixed(2)} | ${o.status}`,7.3)}
  const bytes=await doc.save();await fs.mkdir(path.dirname(destination),{recursive:true});await fs.writeFile(destination,bytes);return orders.length
}
