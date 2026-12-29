/**
 * What the `staff` role may reach, and what is taken out of what it gets.
 *
 * Owners and managers see money and administration. Employees work on jobs. Hiding a menu item
 * protects nothing, so both rules are applied by the server's session gate:
 *   1. An allowlist. A route added later is refused to staff until someone decides otherwise.
 *   2. Redaction. A job row carries prices in several columns, so they are removed on the way out.
 */
const ID = '[0-9]+'
const route = (methods, pattern) => ({ methods: methods.split(' '), re: new RegExp(`^${pattern}/?$`) })

const ALLOWED = [
  // Signing in and out, and the public endpoints a signed-in browser may also call.
  route('GET HEAD POST PUT PATCH DELETE', '/api/(auth|embed)/.*'),
  route('POST', '/api/capture'),
  // App shell. Settings is trimmed to identity and display options below.
  route('GET HEAD', '/api/(settings|chrome/badges|notify/status|today|project-support)'),
  // Jobs: read them, move them, and add or edit them. Creating and editing carry prices, so the
  // write routes strip every money field on the way in (sanitizeStaffJobWrite below) — staff never
  // set a figure, and the server prices a new line from the catalog. Deleting stays manager-only.
  route('GET HEAD', '/api/(board|jobs|tv|staff|art|capacity)'),
  route('GET HEAD', `/api/jobs/${ID}`),
  route('POST', '/api/jobs'),
  route('PUT', `/api/jobs/${ID}`),
  // The job form's customer picker: the list, and adding a walk-in. The list's money columns
  // (balance, lifetime value) are redacted below; a single customer's record stays manager-only.
  route('GET HEAD', '/api/contacts'),
  route('POST', '/api/contacts'),
  // The job form's product and decoration pickers. Prices are redacted below.
  route('GET HEAD', '/api/products'),
  // Products screen for staff: view stock + selling price (redacted below) and count stock through
  // the dedicated stock-only endpoint. Full garment edits stay manager-only on their routes.
  route('PUT', `/api/garments/${ID}/stock`),
  route('GET HEAD', '/api/decorations/picker'),
  // Building or downloading the purchase order is manager work; staff only count what arrives on it.
  route('GET HEAD', `/api/jobs/${ID}/(purchase-orders|print-package|packing-slip\\.pdf|pick-ticket\\.pdf)`),
  route('PATCH', `/api/jobs/${ID}/stage`),
  route('GET HEAD POST', '/api/scan(/[^/]+)?'),
  // Production tasks, receiving, counts and shipping. Manager-only actions are gated on the route.
  route('GET HEAD POST PUT PATCH DELETE', '/api/(production|shipping)(/.*)?'),
  route('GET HEAD POST', `/api/orders/${ID}/shipments`),
  // Codes to hold up to a customer. Changing them is manager-only on the route.
  route('GET HEAD', '/api/qr-codes'),
  // Report damage on a job and see one's own reports there. The list, totals and money are manager-only.
  route('GET HEAD', `/api/waste/(options|jobs/${ID})`),
  route('POST', '/api/waste'),
  // The receiving queue, read-only, with costs removed.
  route('GET HEAD', '/api/purchasing'),
  route('POST', `/api/purchase-orders/${ID}/receive`),
  // Artwork and proofs.
  route('GET HEAD POST DELETE', `/api/jobs/${ID}/art(-production|-assets)?(/.*)?`),
  route('POST', `/api/jobs/${ID}/mockup-compositions`),
  route('POST', `/api/art/${ID}/(send|decide)`),
  route('GET HEAD', '/api/catalog/.*')
]

export function staffMayUse(method, path) {
  if (!path.startsWith('/api/')) return true
  return ALLOWED.some((r) => r.methods.includes(method) && r.re.test(path))
}

const SETTING = /^(shop_(name|logo|email|phone|address)|brand_.*|currency|locale|timezone|send_email|default_turnaround_days|press_type|dtf_sheet_width|dtf_price_per_inch|dtf_min_charge)$/
const MONEY_KEY = /^(pricing|matrix|decoration_pricing|decoration_flat|money|subtotal|tax|balance|lifetime_value|deposit.*|margin.*|revenue.*|profit.*)$|(^|_)(price|cost|amount|upcharges?|fee|rate)s?(_cents)?$/
const FLOOR_ACTIVITY = new Set(['stage', 'job', 'production', 'art'])

function strip(value, extraMoney = null) {
  if (Array.isArray(value)) return value.map((v) => strip(v, extraMoney))
  if (typeof value === 'string') {
    // Several columns hold JSON text (line_sizes, est_items), so filtering only the outer object
    // would leave the figures inside it. Parse every JSON-looking string; ordinary text is untouched.
    if (!/^[[{]/.test(value)) return value
    try { return JSON.stringify(strip(JSON.parse(value), extraMoney)) } catch { return value }
  }
  if (!value || typeof value !== 'object' || typeof value.toJSON === 'function') return value
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    // The job card reads these as present-but-empty.
    if (key === 'amount_due' || key === 'amount_paid') out[key] = null
    else if (key === 'payments') out[key] = []
    // Timeline entries about quotes, invoices and payments quote the figure in their text.
    else if (key === 'activities' && Array.isArray(v)) out[key] = strip(v.filter((a) => FLOOR_ACTIVITY.has(a?.type)), extraMoney)
    else if (!MONEY_KEY.test(key) && !extraMoney?.test(key)) out[key] = strip(v, extraMoney)
  }
  return out
}

const PRODUCT_PRIVATE_KEY = /^(cost|fallback_cost|cost_source)$/
const staffVendor = (v) => (v && typeof v === 'object'
  ? { id: v.id ?? null, vendor_name: v.vendor_name || '', vendor_sku: v.vendor_sku || '', is_preferred: !!v.is_preferred }
  : v)

function productForStaff(value) {
  if (Array.isArray(value)) return value.map(productForStaff)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    if (PRODUCT_PRIVATE_KEY.test(key)) continue
    if (key === 'vendors') out[key] = Array.isArray(v) ? v.map(staffVendor) : []
    else if (key === 'preferred_vendor') out[key] = v ? staffVendor({ ...v, is_preferred: true }) : null
    else if (key === 'selling_price') {
      const n = Number(v)
      out[key] = v == null || v === '' || !Number.isFinite(n) ? null : Math.round(n * 100) / 100
    } else out[key] = strip(v)
  }
  return out
}

function productsBodyForStaff(body) {
  if (Array.isArray(body)) return body.map(productForStaff)
  if (!body || typeof body !== 'object') return body
  const out = { ...body }
  if (Array.isArray(body.garments)) out.garments = body.garments.map(productForStaff)
  if (body.byBrand && typeof body.byBrand === 'object') {
    out.byBrand = Object.fromEntries(Object.entries(body.byBrand)
      .map(([brand, rows]) => [brand, Array.isArray(rows) ? rows.map(productForStaff) : rows]))
  }
  if (body.garment) out.garment = productForStaff(body.garment)
  if (body.suppliers) out.suppliers = strip(body.suppliers)
  if (Array.isArray(body.movements)) out.movements = strip(body.movements)
  return out
}

export function redactForStaff(path, body) {
  // Carrier rates belong to the separately granted "staff may buy labels" permission.
  if (/^\/api\/(shipping\/|production\/jobs\/[0-9]+\/labels)/.test(path)) return body
  if (/^\/api\/settings\/?$/.test(path) && body?.settings) {
    return { ...body, settings: Object.fromEntries(Object.entries(body.settings).filter(([k]) => SETTING.test(k))) }
  }
  // A decoration size's setup is a one-time charge, not the production setup notes used elsewhere.
  if (/^\/api\/decorations\/picker\/?$/.test(path)) return strip(body, /^setup$/)
  // The job form needs a customer's identity and addresses, not their terms or tax administration.
  if (/^\/api\/contacts\/?$/.test(path)) return strip(body, /^(payment_term|tax_exempt|tax_exempt_id|billing_mode|billing_name|billing_email)$/)
  // Staff may see a product's selling price and stock count, never its purchase cost or vendor pricing.
  if (/^\/api\/products\/?$/.test(path) || /^\/api\/garments\/\d+(?:\/stock)?\/?$/.test(path)) return productsBodyForStaff(body)
  return strip(body)
}

// Write-only money names supplement the response filter. `total_pieces` is a quantity and stays;
// `total`, `line_total` and their ilk are figures and do not. Price-source flags are commands to
// the pricing engine, so staff cannot supply those either.
const WRITE_MONEY_KEY = /^(total|line_total|order_total|grand_total|estimate_total|invoice_total|price_source|payments?|payment_term|setup)$/
const writeMoneyKey = (key) => MONEY_KEY.test(key) || WRITE_MONEY_KEY.test(key)

function stripWriteMoney(value) {
  if (Array.isArray(value)) return value.map(stripWriteMoney)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !writeMoneyKey(key))
    .map(([key, v]) => [key, stripWriteMoney(v)]))
}

const lineProductId = (l) => {
  const raw = l?.product_id ?? l?.product_snapshot?.id
  if (raw == null || raw === '') return null
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}
const lineText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const sameProduct = (a, b) => {
  const id = lineProductId(a)
  return id != null && id === lineProductId(b)
}

/**
 * Make a staff job write safe: no quote or invoice may be linked, and no money field may come
 * from the caller. On an edit, the saved line's money fields and catalog snapshot are put back
 * after the incoming non-money details are cleaned. Matching mirrors priceProductLines (line key,
 * then position, then product + description), so two lines for the same product keep their own
 * prices. A new product is priced from the catalog by the server. Mutates and returns `body`.
 */
export function sanitizeStaffJobWrite(body, previous = []) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const rawLines = Array.isArray(b.line_sizes) ? b.line_sizes : null
  for (const key of Object.keys(b)) {
    if (key === 'line_sizes') continue
    if (writeMoneyKey(key)) delete b[key]
    else b[key] = stripWriteMoney(b[key])
  }
  b.estimate_id = null
  b.invoice_id = null
  if (rawLines) {
    const prior = Array.isArray(previous) ? previous : []
    const used = new Set()
    b.line_sizes = rawLines.map((line, index) => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) return line
      const out = stripWriteMoney(line)
      const key = lineText(out.product_line_key, 100)
      const description = lineText(out.description || out.garment, 300)
      let found = -1
      if (key) found = prior.findIndex((p, i) => !used.has(i) && lineText(p?.product_line_key, 100) === key && sameProduct(p, out))
      if (found < 0 && prior[index] && !used.has(index) && sameProduct(prior[index], out)) found = index
      if (found < 0) found = prior.findIndex((p, i) => !used.has(i) && sameProduct(p, out)
        && lineText(p?.description || p?.garment, 300) === description)
      const match = found >= 0 ? prior[found] : null
      if (match) {
        used.add(found)
        for (const [field, value] of Object.entries(match)) {
          // These two flags are one-shot pricing commands, never saved line details to restore.
          if (field === 'apply_product_price' || field === 'refresh_product_price') continue
          if (writeMoneyKey(field) || field === 'product_snapshot') out[field] = value
        }
      }
      delete out.apply_product_price
      delete out.refresh_product_price
      return out
    })
  }
  return b
}

/** The inline walk-in form may create identity/contact details, not financial customer settings. */
export function sanitizeStaffContactWrite(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const allowed = new Set(['name', 'email', 'phone', 'company', 'shipping_address'])
  for (const key of Object.keys(b)) if (!allowed.has(key)) delete b[key]
  return b
}
