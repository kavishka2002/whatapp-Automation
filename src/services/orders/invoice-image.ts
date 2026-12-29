import sharp from 'sharp'

export interface InvoiceImageInput {
  shopName:string
  customerName:string
  orderCode:string
  total:string
  items:Array<{name:string;detail:string}>
  note?:string
  logoDataUrl?:string
}

const xml=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]!))
const clean=(value:string,max:number)=>[...value.replace(/[\r\n\t]+/g,' ').trim()].slice(0,max).join('')
const wrap=(value:string,max:number)=>{
  const words=clean(value,240).split(/\s+/).filter(Boolean),lines:string[]=[];let line=''
  for(const word of words){if(word.length>max){if(line){lines.push(line);line=''}for(let i=0;i<word.length;i+=max)lines.push(word.slice(i,i+max));continue}const next=line?`${line} ${word}`:word;if(next.length>max){lines.push(line);line=word}else line=next}
  if(line)lines.push(line)
  return lines.slice(0,3)
}

export async function createInvoiceJpeg(input:InvoiceImageInput):Promise<Buffer>{
  const shop=clean(input.shopName,64)||'Print shop',customer=clean(input.customerName,64)||'Customer',code=clean(input.orderCode,24),total=clean(input.total,40)
  const items=input.items.slice(0,5),extraCount=Math.max(0,input.items.length-items.length)
  const noteLines=input.note?wrap(input.note,78).slice(0,2):[]
  const rowEnd=610+items.length*132,noteY=rowEnd+(extraCount?44:16),totalY=rowEnd+(extraCount?48:16)+(noteLines.length?82:0)+24,footerY=totalY+190,height=footerY+92
  const itemMarkup=items.map((item,index)=>{
    const y=610+index*132,name=xml(clean(item.name,72)),details=wrap(item.detail,58)
    const detailMarkup=details.slice(0,2).map((line,lineIndex)=>`<text x="116" y="${y+76+lineIndex*23}" class="detail">${xml(line)}</text>`).join('')
    return `<rect x="82" y="${y}" width="916" height="116" rx="20" fill="${index%2?'#ffffff':'#f6f9f8'}"/><circle cx="116" cy="${y+34}" r="7" fill="#21a67a"/><text x="142" y="${y+43}" class="item">${name}</text>${detailMarkup}`
  }).join('')
  const overflow=extraCount?`<text x="116" y="${610+items.length*132+4}" class="detail">+ ${extraCount} more file(s)</text>`:''
  const noteMarkup=noteLines.map((line,index)=>`<text x="112" y="${noteY+index*24}" class="note">${xml(line)}</text>`).join('')
  const initial=xml([...shop].filter(char=>/[\p{L}\p{N}]/u.test(char)).slice(0,2).join('').toUpperCase()||'PF')
  const date=new Intl.DateTimeFormat('en-LK',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Colombo'}).format(new Date())
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}" viewBox="0 0 1080 ${height}">
  <defs><linearGradient id="brand" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#0d765d"/><stop offset="1" stop-color="#17456c"/></linearGradient><filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="12" stdDeviation="18" flood-color="#17362b" flood-opacity=".12"/></filter></defs>
  <rect width="1080" height="1540" fill="#edf3f1"/><rect x="38" y="34" width="1004" height="1472" rx="34" fill="#fff" filter="url(#shadow)"/>
  <path d="M72 34h936a34 34 0 0 1 34 34v254H38V68a34 34 0 0 1 34-34Z" fill="url(#brand)"/>
  <rect x="82" y="91" width="126" height="126" rx="28" fill="#fff" fill-opacity=".96"/><text x="145" y="170" text-anchor="middle" class="initial">${initial}</text>
  <text x="240" y="126" class="shop">${xml(shop)}</text><text x="240" y="169" class="sub">PRINT SHOP · CUSTOMER ORDER</text>
  <rect x="240" y="190" width="216" height="48" rx="24" fill="#ffffff" fill-opacity=".15"/><text x="264" y="222" class="code">${xml(code)}</text>
  <text x="938" y="220" text-anchor="end" class="date">${xml(date)}</text>
  <text x="84" y="354" class="eyebrow">ORDER FOR</text><text x="84" y="405" class="customer">${xml(customer)}</text>
  <rect x="790" y="328" width="208" height="91" rx="18" fill="#eef8f4"/><text x="814" y="362" class="eyebrow">ORDER STATUS</text><text x="814" y="397" class="status">Awaiting confirmation</text>
  <text x="84" y="500" class="section">Your print details</text><text x="996" y="500" text-anchor="end" class="eyebrow">${input.items.length} FILE(S)</text>
  ${itemMarkup}${overflow}
  ${noteLines.length?`<rect x="82" y="${noteY-25}" width="916" height="72" rx="18" fill="#f8faf9"/>${noteMarkup}`:''}
  <rect x="82" y="${totalY}" width="916" height="142" rx="24" fill="#eff8f4"/><text x="116" y="${totalY+54}" class="eyebrow">TOTAL TO PAY</text><text x="116" y="${totalY+105}" class="total">${xml(total)}</text>
  <text x="82" y="${footerY}" class="footer">Please review the details and confirm your order in WhatsApp.</text><text x="82" y="${footerY+36}" class="footnote">${xml(date)} Â· Thank you for choosing ${xml(shop)}</text>
  <style>.initial{font:700 43px Arial,sans-serif;fill:#0d765d}.shop{font:700 34px Arial,sans-serif;fill:#fff}.sub{font:600 15px Arial,sans-serif;letter-spacing:2px;fill:#d7f0e8}.code{font:700 19px Arial,sans-serif;fill:#fff}.date{font:600 16px Arial,sans-serif;fill:#e1f1ec}.eyebrow{font:700 13px Arial,sans-serif;letter-spacing:1.8px;fill:#719084}.customer{font:700 31px Arial,sans-serif;fill:#17372d}.status{font:700 16px Arial,sans-serif;fill:#137252}.section{font:700 25px Arial,sans-serif;fill:#17372d}.item{font:700 20px Arial,sans-serif;fill:#233b33}.detail{font:400 16px Arial,sans-serif;fill:#62766d}.total{font:700 38px Arial,sans-serif;fill:#0c7658}.footer{font:600 17px Arial,sans-serif;fill:#315145}.footnote{font:400 13px Arial,sans-serif;fill:#788b82}.note{font:400 13px Arial,sans-serif;fill:#788b82}</style>
  </svg>`
  let image=sharp(Buffer.from(svg)).jpeg({quality:91,mozjpeg:true})
  const logoMatch=input.logoDataUrl?.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/)
  if(logoMatch){
    try{const logo=await sharp(Buffer.from(logoMatch[1],'base64')).resize(94,94,{fit:'contain',background:{r:255,g:255,b:255,alpha:0}}).png().toBuffer();image=image.composite([{input:logo,left:98,top:107}])}catch{}
  }
  return image.toBuffer()
}
