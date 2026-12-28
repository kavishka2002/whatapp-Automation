# PrintFlow LK

**Send. Confirm. Print.**

PrintFlow LK is a local Windows desktop application for print shops. It keeps order records, customer conversation state, WhatsApp Web authentication, and received print documents on the shop computer. It does not use a cloud server or Meta Cloud API.

## Development setup

Requirements:

- Windows 10/11 x64
- Node.js 22 or newer and npm
- A Windows printer installed in Settings
- PrintFlow includes the signed portable SumatraPDF 3.6.1 helper; no separate install is needed
- Internet access for WhatsApp Web and the first dependency/browser install

Commands:

```powershell
npm install
npm run desktop
npm run dev
npm run test
npm run build
npm run dist
```

`npm install` runs Electron's installer to fetch the matching desktop runtime. `better-sqlite3` uses its Windows Node-API prebuild, so Electron Builder's native rebuild step is disabled. The install script stages the Puppeteer Chrome runtime under `resources/browser` when it is already cached. The runtime is large. Keep that generated directory out of source control. If Chrome is not cached, WhatsApp uses installed Chrome or Microsoft Edge. The printer adapter finds SumatraPDF in the packaged resources, the source checkout's `resources/printing` folder, standard Program Files locations, or the path configured under **Printers → Settings**.

The Windows installer is written to `release/PrintFlow-LK-Setup-*.exe`. The installer preserves the per-user application data directory during normal updates.

## First launch

1. Create a local 4–12 digit owner PIN.
2. Open **Printers**, choose the installed printer, and send a test page.
3. Open **WhatsApp** and scan the Linked Devices QR code with the shop phone.
4. Set shop prices under **Pricing**.
5. Leave **Automatic printing** off until the shop has tested the flow and explicitly enables it.

The default data directory is Electron’s per-user `userData` folder. It contains the SQLite database, WhatsApp LocalAuth files, and uniquely named customer documents. Customer file deletion and automatic retention apply to completed and cancelled orders; pending jobs are retained.

## WhatsApp and privacy

PrintFlow uses `whatsapp-web.js` with Puppeteer and LocalAuth. This is an **unofficial WhatsApp Web integration**. WhatsApp Web changes can break compatibility, and WhatsApp may restrict accounts using unofficial clients. Use the account for relevant customer service only. PrintFlow ignores groups, status messages, broadcasts, and its own outgoing messages; it does not import unrelated chat history.

The PIN is stored as a salted scrypt hash. The WhatsApp session is kept in the current Windows user profile and is never sent to the renderer. Keep the shop Windows account protected. This version does not encrypt LocalAuth files independently of Windows account access.

## Customer order flow

On a customer's first print-service contact, PrintFlow sends a single-choice WhatsApp poll to choose Sinhala or English. Customers can send multiple PDF, JPG, JPEG, or PNG files into one order and reply `DONE` when the batch is complete. They choose one shared print profile or separate settings per file. Layout, colour, paper size, page selection, sides, orientation, and scaling are single-choice polls; copies and custom page ranges are typed replies. Customers can change a poll selection later. If they change an earlier setting during the order, PrintFlow reopens that setting and collects the later settings again before recalculating the summary. Every file's selected profile is saved separately. The customer must confirm the final summary before printing. Selected page ranges are checked against each file (or the shortest file when shared settings are selected), and shop prices are snapshotted per file at confirmation. PrintFlow validates file signatures and size, counts PDF pages with PDF.js, and stores each file with a generated local filename.

An owner can open **Edit** from an eligible order and select each received file separately. Each PDF or image stores its own printer, copies, paper, colour, duplex edge, page selection, orientation, scaling, N-up grid, margins, and layout. The dialog updates a PDF preview as settings change and can save the composed result as a PDF. Photo files can be explicitly assigned one shared photo-sheet profile so several images fit on the same A4 sheets. Booklets are imposed in page order and padded with blank pages to a multiple of four. Saved print presets are kept in SQLite. Editing an order recalculates its price and sends a per-file summary that must be confirmed again.

Manual mode is the default. An owner can print confirmed work from Incoming orders or Print queue. Automatic mode sends a confirmed, payment-eligible order to the selected printer. Payment screenshots do not verify payments; an owner must verify cash received or the bank credit from Payments.

After the customer confirms the order, PrintFlow sends an order QR image on WhatsApp. The QR contains only the job number (for example, `PF-0001`) and is not proof of payment. The shop can scan it with the built-in camera, use a USB QR scanner, or enter the job number in the lookup field at the top of the app to open that order. The Orders screen can resend the QR or save a printable QR ticket PDF. When the owner marks the output **Ready**, PrintFlow sends a separate ready-for-collection message; it does not claim physical completion before the owner checks the output. If WhatsApp is offline when the QR is sent, PrintFlow retries pending QR delivery after it reconnects.

## Windows PDF printing

The adapter composes a separate output PDF for each distinct file profile and groups only identical photo-sheet profiles. It invokes the bundled SumatraPDF with an argument array (no shell command), including the named printer, paper, copies, colour/monochrome, collate, tray, and simplex or duplex flip edge. Windows printer discovery reports paper names, trays, DPI values, colour, and duplex capability when the driver exposes them. PrintFlow disables duplex, colour, and custom-paper choices when Windows reports that the selected printer cannot do them. Booklet page pairing, blank insertion, N-up layout, page ranges, margins, alignment, scaling, and photo sheets are composed into the output PDF before submission.

The current adapter cannot set manual duplex reinsertion, a distinct grayscale mode, borderless mode, paper type, physical print quality/DPI, toner/ink saving, brightness/contrast/sharpness, poster tiling, booklet cover stock, crop/fold marks, or signature size. These controls are identified as unavailable; they are not sent as fake print settings. Custom paper is available only when the selected Windows driver reports a custom form. SumatraPDF exits when a command-line print submission finishes; the app records **Submitted to Printer**, not physical completion. An owner checks the paper and marks the order Ready before the customer gets a ready message. Restart recovery never retries a job with an uncertain outcome. If one file was submitted and a later file fails, PrintFlow marks the order as submitted with a partial-submission message so the operator checks all printers before acting. SumatraPDF is distributed as a separate helper under GPL-3.0; see `resources/printing/THIRD-PARTY-NOTICES.md`.

Printer capabilities depend on the information exposed by the Windows driver. The print dialog and device can still override settings; test the exact printer and paper combination before enabling automatic mode.

## Verification boundaries

`npm test` covers page range and pricing behavior, SQLite persistence and message deduplication, single-choice poll changes, independent per-file settings and pricing, booklet composition, shared photo sheets, N-up composition, order QR tickets and lookup codes, and isolated order simulation. `npm run build` checks Electron/Vite bundling and TypeScript. Live WhatsApp poll events, QR image delivery, camera access, and a specific Windows printer still need testing on the target shop computer with its linked account and hardware.

The initial release focuses on PDF/image intake, WhatsApp order collection, local database, queue management, CSV/PDF report export, printer test submission, operator verification, and a separate development simulator. Office document conversion, online payment gateways, advanced printer routing, and malware-scanner integration are not included yet.
