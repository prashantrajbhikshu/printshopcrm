import crypto from 'node:crypto'
import { all, get, run, tx, now } from './db.mjs'
import { garmentLines, lineAmount, lineQty, sizeTotal } from '../public/js/shared/pricing.js'
import { catalogProduct, catalogProducts, productDisplayName } from './product-catalog.mjs'

const parse = (value, fallback) => {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try { const parsed = JSON.parse(value); return parsed == null ? fallback : parsed } catch { return fallback }
}
const refusal = (message, code) => Object.assign(new Error(message), { status: 400, expose: true, code, lineRefusal: true })
const idOf = (line) => {
  const raw = line?.product_id ?? line?.product_snapshot?.id
  if (raw == null || raw === '') return null
  const id = Number(raw)
  if (!Number.isSafeInteger(id) || id <= 0) throw refusal('Choose a valid catalog product.', 'invalid_product')
  return id
}
const finiteMoney = (value, fallback = null) => {
  if (value == null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 && n <= 10000000 ? Math.round(n * 100) / 100 : fallback
}
const requiredMoney = (value, label) => {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0 || n > 10000000) throw refusal(`${label} must be an amount from 0 to 10,000,000.`, 'invalid_product_price')
  return Math.round(n * 100) / 100
}
const optionalMoney = (value, label) => value == null || value === '' ? 0 : requiredMoney(value, label)
const text = (value, max = 160) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

/** The catalog projection copied onto an order line; legacy cover aliases remain supported. */
const withStock = (g) => ({ ...g, stock: Math.trunc(Number(g.stock) || 0) })
export function productView(g) {
  return g ? withStock(catalogProduct(g)) : g
}
export function productViews(rows) {
  return catalogProducts(rows).map(withStock)
}

function snapshotImages(g) {
  const images = Array.isArray(g?.images) ? g.images : []
  return images.filter((m) => m && !m.deleted_at && text(m.filename, 180)).map((m) => ({
    filename: text(m.filename, 180),
    original_name: text(m.original_name, 180),
    url: `/uploads/${encodeURIComponent(text(m.filename, 180))}`,
  }))
}

export function productSnapshot(g) {
  if (!g) return null
  const current = catalogProduct(g)
  const images = snapshotImages(current)
  const preferred = current.preferred_vendor || null
  return {
    id: Number(g.id),
    sku: text(g.sku, 60),
    brand: text(g.brand, 80),
    style: text(g.style, 60),
    name: text(productDisplayName(current), 160),
    cost: finiteMoney(current.cost, 0),
    fallback_cost: finiteMoney(current.fallback_cost, finiteMoney(g.cost, 0)),
    cost_source: current.cost_source === 'preferred_vendor' ? 'preferred_vendor' : 'fallback',
    preferred_vendor_id: preferred?.id == null ? null : Number(preferred.id),
    preferred_vendor_name: text(preferred?.vendor_name, 120) || null,
    preferred_vendor_sku: text(preferred?.vendor_sku, 100) || null,
    selling_price: finiteMoney(g.selling_price, null),
    mockup_picture: text(current.mockup_picture, 180) || null,
    mockup_picture_name: text(current.mockup_picture_name, 180) || null,
    product_images: images,
  }
}

/** A previous snapshot is data from the order, never a fresh catalog lookup. */
function previousSnapshot(line, current) {
  const p = line?.product_snapshot
  if (!p || typeof p !== 'object' || Array.isArray(p) || Number(p.id) !== Number(current.id)) return productSnapshot(current)
  return {
    id: Number(current.id),
    sku: text(p.sku ?? current.sku, 60),
    brand: text(p.brand ?? current.brand, 80),
    style: text(p.style ?? current.style, 60),
    name: text(p.name ?? current.name, 160),
    cost: finiteMoney(p.cost, finiteMoney(current.cost, 0)),
    fallback_cost: finiteMoney(p.fallback_cost, finiteMoney(p.cost, finiteMoney(current.cost, 0))),
    cost_source: p.cost_source === 'preferred_vendor' || p.cost_source === 'fallback' ? p.cost_source : 'fallback',
    preferred_vendor_id: p.preferred_vendor_id == null ? null : Number(p.preferred_vendor_id),
    preferred_vendor_name: text(p.preferred_vendor_name, 120) || null,
    preferred_vendor_sku: text(p.preferred_vendor_sku, 100) || null,
    selling_price: finiteMoney(p.selling_price, null),
    mockup_picture: text(p.mockup_picture, 180) || null,
    mockup_picture_name: text(p.mockup_picture_name, 180) || null,
    // An old snapshot did not have a gallery. Do not silently attach today's gallery to it.
    product_images: Array.isArray(p.product_images) ? p.product_images.filter((m) => m && text(m.filename, 180)).map((m) => ({
      filename: text(m.filename, 180), original_name: text(m.original_name, 180), url: `/uploads/${encodeURIComponent(text(m.filename, 180))}`,
    })) : (p.mockup_picture ? [{ filename: text(p.mockup_picture, 180), original_name: text(p.mockup_picture_name, 180), url: `/uploads/${encodeURIComponent(text(p.mockup_picture, 180))}` }] : []),
  }
}

function stamp(line, snapshot, source, key) {
  line.product_id = snapshot.id
  line.product_line_key = key
  line.product_snapshot = snapshot
  // Flat aliases make the saved line easy to consume from integrations and pick tickets.
  line.product_sku = snapshot.sku
  line.product_name = snapshot.name
  line.product_cost = snapshot.cost
  line.product_price = snapshot.selling_price
  line.product_vendor_id = snapshot.preferred_vendor_id
  line.product_vendor_name = snapshot.preferred_vendor_name
  line.product_vendor_sku = snapshot.preferred_vendor_sku
  line.product_images = snapshot.product_images
  line.mockup_picture = snapshot.mockup_picture
  line.price_source = source
  return line
}

function clearProduct(line) {
  for (const key of ['product_id', 'product_line_key', 'product_snapshot', 'product_sku', 'product_name', 'product_cost', 'product_price', 'product_vendor_id', 'product_vendor_name', 'product_vendor_sku', 'product_images', 'mockup_picture', 'price_source', 'apply_product_price', 'refresh_product_price']) delete line[key]
  // A product-only garment panel cannot remain as an empty location-pricing object after the
  // product is removed. Turn it back into an ordinary manually priced line.
  if (line.decoration_pricing && (!Array.isArray(line.decoration_pricing.locations) || !line.decoration_pricing.locations.length)) {
    line.unit_price = finiteMoney(line.decoration_pricing.garment_price, line.unit_price ?? 0)
    delete line.decoration_pricing
  } else if (line.decoration_pricing) delete line.decoration_pricing.garment_only
  return line
}

function previousFor(line, index, previous, used) {
  const id = idOf(line)
  const key = text(line.product_line_key, 100)
  if (key) {
    const found = previous.findIndex((p, i) => !used.has(i) && text(p?.product_line_key, 100) === key && idOf(p) === id)
    if (found >= 0) return found
  }
  if (previous[index] && !used.has(index) && idOf(previous[index]) === id) return index
  // A line moved by the editor can still retain its snapshot. Match the same product and
  // description before falling back to a new selection; never silently reprice it from today's catalog.
  const description = text(line.description || line.garment, 300)
  const found = previous.findIndex((p, i) => !used.has(i) && idOf(p) === id && text(p?.description || p?.garment, 300) === description)
  return found >= 0 ? found : -1
}

/**
 * Resolve product IDs and freeze catalog facts/prices on estimate or job lines.
 *
 * New associations use the current catalog selling price only when the line does not already
 * carry a manual rate. Existing associations reuse their saved snapshot and product component;
 * decoration locations and explicitly manual rates remain editable. `apply_product_price` is an
 * explicit override for the UI's "Use catalog price" action: it updates only the saved selling
 * price from today's catalog. `refresh_product_price` additionally refreshes every snapshot field.
 */
export function priceProductLines(items, previousItems = []) {
  if (!Array.isArray(items)) return items
  const previous = Array.isArray(previousItems) ? previousItems : []
  const used = new Set()
  return items.map((original, index) => {
    const line = original && typeof original === 'object' && !Array.isArray(original) ? { ...original } : original
    if (!line || typeof line !== 'object' || Array.isArray(line)) return line
    const id = idOf(line)
    if (id == null) return clearProduct(line)
    const priorIndex = previousFor(line, index, previous, used)
    const prior = priorIndex >= 0 ? previous[priorIndex] : null
    if (priorIndex >= 0) used.add(priorIndex)
    const same = !!prior && idOf(prior) === id
    const applyCatalogPrice = line.apply_product_price === true
    const refreshCatalogPrice = line.refresh_product_price === true
    const current = get('SELECT * FROM garments WHERE id = ?', id)
    // A deleted catalog row does not erase an order's own history. Only a new association or an
    // explicit refresh needs the live row; completion still refuses to deduct a missing product.
    if (!current && (!same || applyCatalogPrice || refreshCatalogPrice))
      throw refusal('That catalog product no longer exists. Choose another product.', 'product_not_found')
    const historical = prior?.product_snapshot || {
      id: prior?.product_id, sku: prior?.product_sku, name: prior?.product_name,
      cost: prior?.product_cost, selling_price: prior?.product_price, mockup_picture: prior?.mockup_picture,
      preferred_vendor_id: prior?.product_vendor_id, preferred_vendor_name: prior?.product_vendor_name,
      preferred_vendor_sku: prior?.product_vendor_sku, product_images: prior?.product_images,
    }
    const retained = same && !refreshCatalogPrice ? previousSnapshot(prior, current || historical) : productSnapshot(current)
    // Applying a price is deliberate and uses today's selling price, but does not silently replace
    // the historical cost, SKU, name or picture. A full refresh is a separate explicit request.
    const snapshot = applyCatalogPrice && same && !refreshCatalogPrice
      ? { ...retained, selling_price: finiteMoney(current.selling_price, null) }
      : retained
    // Client-supplied keys cannot collide or make a different product inherit an old line's price.
    const key = same ? (text(prior.product_line_key, 100) || crypto.randomUUID()) : crypto.randomUUID()
    const incomingSource = line.price_source === 'manual' || line.price_source === 'product' ? line.price_source : null
    const plainRate = finiteMoney(line.unit_price, 0) || 0
    const garmentRate = finiteMoney(line.decoration_pricing?.garment_price, 0) || 0
    const hadManualRate = !line.decoration_pricing ? plainRate > 0 : garmentRate > 0
    let source = incomingSource || (same ? (prior.price_source === 'manual' ? 'manual' : 'product') : (hadManualRate ? 'manual' : 'product'))
    if (applyCatalogPrice || refreshCatalogPrice) source = 'product'
    // Customer-supplied is an explicit zero garment charge, not an unpriced line waiting for the
    // catalog rate. Selecting a product for its snapshot/stock/photo must not silently change it.
    if (line.decoration_pricing?.customer_supplied === true && !applyCatalogPrice && !refreshCatalogPrice) source = 'manual'
    const catalogPrice = snapshot.selling_price
    if ((applyCatalogPrice || refreshCatalogPrice) && catalogPrice == null)
      throw refusal('This catalog product has no selling price. Set one in Products or enter a manual rate.', 'product_price_missing')
    // A catalog row without a selling price remains selectable for stock/mockups, but cannot
    // invent a $0 sale. Keep the line manual and expose the missing price to the editor.
    if (source === 'product' && catalogPrice == null) source = 'manual'
    stamp(line, snapshot, source, key)
    line.product_price_missing = source === 'manual' && catalogPrice == null ? true : undefined
    if (line.product_price_missing === undefined) delete line.product_price_missing
    delete line.apply_product_price
    delete line.refresh_product_price

    const wantsLocations = line.decoration_pricing && typeof line.decoration_pricing === 'object' && !Array.isArray(line.decoration_pricing)
    if (wantsLocations) {
      const oldPanel = same && prior.decoration_pricing && typeof prior.decoration_pricing === 'object' ? prior.decoration_pricing : null
      const panel = { ...line.decoration_pricing }
      const oldPrice = finiteMoney(oldPanel?.garment_price, finiteMoney(prior?.unit_price, catalogPrice ?? 0))
      const incomingPrice = panel.garment_price === undefined ? null : requiredMoney(panel.garment_price, 'Garment price')
      let garmentPrice
      if (source === 'manual') garmentPrice = incomingPrice ?? oldPrice ?? 0
      else if (applyCatalogPrice || refreshCatalogPrice || !same) garmentPrice = catalogPrice ?? 0
      else garmentPrice = oldPrice ?? catalogPrice ?? 0
      panel.garment_price = requiredMoney(garmentPrice, 'Garment price')
      panel.customer_supplied = panel.customer_supplied === true
      panel.locations = Array.isArray(panel.locations) ? panel.locations : (Array.isArray(oldPanel?.locations) ? oldPanel.locations : [])
      panel.notes = text(panel.notes ?? oldPanel?.notes ?? line.detail, 2000)
      // Empty locations are valid only for a product-only garment panel. Adding a location uses
      // the existing decoration engine and its saved matrix prices.
      panel.garment_only = panel.locations.length === 0
      line.decoration_pricing = panel
      delete line.decoration_price
      delete line.decoration_flat
    } else {
      const oldPrice = finiteMoney(prior?.decoration_pricing?.garment_price, finiteMoney(prior?.unit_price, catalogPrice ?? 0))
      let productPrice
      if (source === 'manual') productPrice = line.unit_price === undefined ? (oldPrice ?? 0) : requiredMoney(line.unit_price, 'Product price')
      else if (!same || applyCatalogPrice || refreshCatalogPrice) productPrice = catalogPrice ?? 0
      else productPrice = oldPrice ?? catalogPrice ?? 0
      line.unit_price = requiredMoney(productPrice ?? 0, 'Product price')
      line.decoration_price = optionalMoney(line.decoration_price, 'Decoration price per piece')
      line.decoration_flat = optionalMoney(line.decoration_flat, 'Flat decoration charge')
    }
    return line
  })
}

/** Parse the production lines from any job shape, including pre-line_sizes history. */
export function productLinesForJob(job) {
  const stored = parse(job?.line_sizes, [])
  if (Array.isArray(stored) && stored.length) return stored
  if (job?.estimate_id) {
    const estimate = get('SELECT items FROM estimates WHERE id = ?', job.estimate_id)
    const lines = garmentLines(parse(estimate?.items, []))
    if (lines.length) return lines
  }
  return [{ description: job?.garment || '', garment: job?.garment || '', sizes: parse(job?.sizes, {}) }]
}

/** Current ordered quantity by catalog product, without consulting live distributor stock. */
export function requiredProductStock(job) {
  const required = new Map()
  for (const line of productLinesForJob(job)) {
    let id
    try { id = idOf(line) } catch { continue }
    if (!id) continue
    const qty = line?.sizes && sizeTotal(line.sizes) > 0 ? sizeTotal(line.sizes) : Math.max(0, Math.trunc(lineQty(line) || 0))
    if (qty > 0) required.set(id, (required.get(id) || 0) + qty)
  }
  return required
}

function moveStock(garmentId, delta, { reason, reference = null, jobId = null, actor = null }) {
  const g = get('SELECT id, stock, brand, style, name FROM garments WHERE id = ?', garmentId)
  if (!g) throw refusal('That catalog product no longer exists.', 'product_not_found')
  const before = Math.trunc(Number(g.stock) || 0)
  const after = before + Math.trunc(delta)
  if (!Number.isSafeInteger(after)) throw refusal('That stock quantity is too large.', 'invalid_stock')
  run('UPDATE garments SET stock = ?, updated_at = ? WHERE id = ?', after, now(), garmentId)
  const id = Number(run(`INSERT INTO product_stock_movements
    (garment_id,delta,quantity_before,quantity_after,reason,reference,job_id,actor,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`, garmentId, Math.trunc(delta), before, after, reason, reference, jobId, actor, now()).lastInsertRowid)
  return { id, garment_id: garmentId, delta: Math.trunc(delta), quantity_before: before, quantity_after: after, reason, reference, job_id: jobId }
}

/** Receive, correct, or initially record shop-owned stock, with an audit row in the same transaction. */
export function changeProductStock(garmentId, delta, options = {}) {
  const amount = Number(delta)
  if (!Number.isFinite(amount) || !Number.isSafeInteger(amount) || Math.abs(amount) > 10000000) throw refusal('Stock change must be a whole number within 10,000,000.', 'invalid_stock')
  if (!amount) return { movements: [], garment: get('SELECT * FROM garments WHERE id = ?', garmentId) }
  return tx(() => {
    const movement = moveStock(Number(garmentId), amount, { reason: options.reason || 'adjustment', reference: options.reference || null, actor: options.actor || null })
    return { movements: [movement], garment: get('SELECT * FROM garments WHERE id = ?', garmentId) }
  })
}

/**
 * Reconcile a job's product allocation with on-hand stock. Call inside the stage-write transaction.
 * Completing deducts the current ordered quantities; re-saving/reopening/completing again applies
 * only the difference. Reopening returns the active allocation, so a accidental drag back does not
 * leave stock permanently consumed. Creation paths call it only when the new job starts Complete;
 * ordinary estimate conversion and active job creation leave stock untouched.
 */
export function syncJobStock(jobId, { complete, actor = null } = {}) {
  return tx(() => {
    const job = get('SELECT * FROM jobs WHERE id = ?', Number(jobId))
    if (!job) throw refusal('Job not found.', 'job_not_found')
    const completing = complete === undefined ? job.stage === 'complete' : complete === true
    const required = completing ? requiredProductStock(job) : new Map()
    // Core-only CLI/unit databases can legitimately have jobs but no supplier catalog. Normal
    // server/tenant boot always runs initSuppliers() before any route. Do not make those legacy
    // writers fail merely because there are no catalog products to allocate; a product-selected
    // line still refuses loudly rather than silently skipping its inventory deduction.
    if (!get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='job_stock_allocations'")) {
      if (required.size) throw refusal('Product inventory is not initialized. Restart the shop so its catalog migration runs.', 'inventory_schema_missing')
      return { movements: [], warnings: [] }
    }
    const existing = all('SELECT * FROM job_stock_allocations WHERE job_id = ?', job.id)
    const byProduct = new Map(existing.map((row) => [Number(row.garment_id), row]))
    const ids = new Set([...byProduct.keys(), ...required.keys()])
    const movements = []
    for (const garmentId of ids) {
      const prior = byProduct.get(garmentId)
      const priorQty = prior?.active ? Math.max(0, Math.trunc(Number(prior.quantity) || 0)) : 0
      const desired = completing ? Math.max(0, Math.trunc(required.get(garmentId) || 0)) : 0
      const difference = desired - priorQty
      const active = completing && desired > 0 ? 1 : 0
      if (!difference && Number(prior?.active || 0) === active && Number(prior?.quantity || 0) === desired) continue
      if (difference) {
        const reason = !completing ? 'job_reopened' : priorQty > 0 ? 'job_quantity_change' : 'job_complete'
        // A positive desired difference consumes stock; a negative difference returns it.
        movements.push(moveStock(garmentId, -difference, { reason, reference: job.job_number, jobId: job.id, actor }))
      }
      const stamp = now()
      if (prior) run('UPDATE job_stock_allocations SET quantity=?,active=?,updated_at=? WHERE job_id=? AND garment_id=?', desired, active, stamp, job.id, garmentId)
      else run('INSERT INTO job_stock_allocations (job_id,garment_id,quantity,active,created_at,updated_at) VALUES (?,?,?,?,?,?)', job.id, garmentId, desired, active, stamp, stamp)
    }
    return {
      movements,
      warnings: movements.filter((m) => m.quantity_after < 0).map((m) => {
        const g = get('SELECT brand,style,name FROM garments WHERE id=?', m.garment_id)
        return `${[g?.brand, g?.style, g?.name].filter(Boolean).join(' ') || `Product ${m.garment_id}`}: stock is now ${m.quantity_after}. Receive or correct stock.`
      }),
    }
  })
}

/** Price a job from its saved lines, without changing invoice/estimate revenue precedence. */
export function jobPricing(job) {
  const lines = productLinesForJob(job).filter((line) => line && (line.product_id || line.product_snapshot || line.unit_price != null || line.decoration_pricing))
  const priced = lines.map((line) => {
    let amount = 0
    try { amount = lineAmount(line, line.size_upcharges || {}) } catch { amount = 0 }
    return { ...line, quantity: lineQty(line), amount }
  })
  const total = Math.round(priced.reduce((sum, line) => sum + line.amount, 0) * 100) / 100
  return { lines: priced, total, currency: 'order' }
}

export function stockMovementsForProduct(garmentId, limit = 30) {
  const requested = Number(limit)
  // Zero/omitted means the default; a positive fraction below one still clamps to one row.
  const n = Number.isNaN(requested) || requested === 0
    ? 30
    : Math.min(100, Math.max(1, Math.trunc(requested)))
  return all(`SELECT m.*, j.job_number FROM product_stock_movements m
    LEFT JOIN jobs j ON j.id=m.job_id WHERE m.garment_id=? ORDER BY m.id DESC LIMIT ?`, Number(garmentId), n)
}
