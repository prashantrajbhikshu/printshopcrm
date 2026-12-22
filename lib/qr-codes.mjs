/**
 * The shop's own QR codes: bank and wallet payment codes, Wi-Fi, a link for sending files.
 *
 * A code is either an uploaded picture (banks and wallets issue theirs as one) or text the app draws
 * itself. Pictures arrive as JPEG because a PDF embeds JPEG bytes as they are; the browser converts
 * whatever was picked. They live in the shop database, so a backup carries them.
 */
import { all, get, run, now } from './db.mjs'
import { qrSvg } from './qr.mjs'

export const QR_KINDS = ['payment', 'wifi', 'link', 'other']
export const INVOICE_QR_MAX = 3
const MAX_CODES = 20
const MAX_IMAGE = 400 * 1024

/** Width and height of an RGB or greyscale JPEG, or null for anything else. */
export function jpegSize(buf) {
  if (!buf || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xff) return null
    const marker = buf[i + 1], length = buf.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xc2) {
      const height = buf.readUInt16BE(i + 5), width = buf.readUInt16BE(i + 7), channels = buf[i + 9]
      return width && height && width <= 2000 && height <= 2000 && (channels === 1 || channels === 3) ? { width, height, channels } : null
    }
    i += 2 + length
  }
  return null
}

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max + 1) : '')
const refuse = (res, error) => { res.status(400).json({ error }) }

const src = (row) => row.image
  ? `data:image/jpeg;base64,${Buffer.from(row.image).toString('base64')}`
  : `data:image/svg+xml;base64,${Buffer.from(qrSvg(row.content, { size: 512, label: row.label })).toString('base64')}`

export const listQrCodes = () => all('SELECT * FROM qr_codes ORDER BY id')
  .map((r) => ({ id: r.id, kind: r.kind, label: r.label, details: r.details, on_invoice: !!r.on_invoice, src: src(r) }))

/** The payment codes chosen for invoices, with what the PDF writer needs to draw them. */
export const invoiceQrCodes = () => all("SELECT * FROM qr_codes WHERE on_invoice = 1 AND kind = 'payment' ORDER BY id LIMIT ?", INVOICE_QR_MAX)
  .map((r) => {
    const jpeg = r.image ? Buffer.from(r.image) : null
    return { label: r.label, details: r.details, src: src(r), ...(jpeg ? { jpeg, ...jpegSize(jpeg) } : { content: r.content }) }
  })

const invoiceFull = (id = 0) => get('SELECT COUNT(*) AS n FROM qr_codes WHERE on_invoice = 1 AND id != ?', id).n >= INVOICE_QR_MAX
const FULL = `Only ${INVOICE_QR_MAX} QR codes fit on an invoice. Take one off first.`

export function registerQrCodeRoutes(app, { wrap, requireRole }) {
  app.get('/api/qr-codes', wrap((_req, res) => res.json({ codes: listQrCodes() })))

  app.post('/api/qr-codes', requireRole('manager'), wrap((req, res) => {
    const body = req.body || {}
    const label = text(body.label, 60), details = text(body.details, 200), content = text(body.content, 1000)
    if (!label || label.length > 60) return refuse(res, 'Give the code a name of up to 60 characters.')
    if (details.length > 200) return refuse(res, 'Keep the details under 200 characters.')
    if (!QR_KINDS.includes(body.kind)) return refuse(res, 'Choose what the code is for.')
    if (content.length > 1000) return refuse(res, 'That text is too long for a QR code.')
    let image = null
    if (body.image) {
      const match = typeof body.image === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/.exec(body.image)
      image = match ? Buffer.from(match[1], 'base64') : null
      if (!image || image.length > MAX_IMAGE || !jpegSize(image)) return refuse(res, 'That picture could not be read. Try a PNG or JPG of the QR code.')
    }
    if (!image === !content) return refuse(res, 'Add either a picture of the code or the text it should hold.')
    const onInvoice = body.kind === 'payment' && body.on_invoice === true ? 1 : 0
    if (onInvoice && invoiceFull()) return refuse(res, FULL)
    if (get('SELECT COUNT(*) AS n FROM qr_codes').n >= MAX_CODES) return refuse(res, `You can keep up to ${MAX_CODES} QR codes.`)
    const out = run('INSERT INTO qr_codes (kind, label, details, content, image, on_invoice, created_at) VALUES (?,?,?,?,?,?,?)',
      body.kind, label, details, image ? null : content, image, onInvoice, now())
    res.json({ id: Number(out.lastInsertRowid) })
  }))

  // Only the invoice switch changes in place; a different picture or name is a new code.
  app.put('/api/qr-codes/:id', requireRole('manager'), wrap((req, res) => {
    const row = get('SELECT id, kind FROM qr_codes WHERE id = ?', +req.params.id)
    if (!row) return res.status(404).json({ error: 'QR code not found' })
    const on = req.body?.on_invoice === true
    if (on && row.kind !== 'payment') return refuse(res, 'Only payment codes go on invoices.')
    if (on && invoiceFull(row.id)) return refuse(res, FULL)
    run('UPDATE qr_codes SET on_invoice = ? WHERE id = ?', on ? 1 : 0, row.id)
    res.json({ ok: true })
  }))

  app.delete('/api/qr-codes/:id', requireRole('manager'), wrap((req, res) => {
    run('DELETE FROM qr_codes WHERE id = ?', +req.params.id)
    res.json({ ok: true })
  }))
}
