/**
 * Routes for live distributor stock on a quote line and for the shop's own blank/product catalog.
 * Distributor availability remains advisory; garments.stock is the shop's local on-hand quantity.
 */
import { get, run, now, tx, getSettings } from './db.mjs'
import { lineStock } from './stock.mjs'
import { listGarments, supplierStatus, isStockCatalogSku } from './suppliers.mjs'
import { changeProductStock, productView, productViews, stockMovementsForProduct } from './product-inventory.mjs'
import { productDisplayName, replaceProductVendors, setProductCover, deleteProductMedia } from './product-catalog.mjs'

const TYPES = ['tee', 'hoodie', 'crew', 'polo', 'hat', 'tank', 'jacket', 'bag', 'apron', 'other']
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const refuse = (res, error, code, status = 400) => res.status(status).json({ error, code })
const has = (src, key) => Object.hasOwn(src, key) && src[key] !== undefined
const money = (value, label, code, { nullable = false, max = 10000000 } = {}) => {
  if (nullable && (value == null || value === '')) return { value: null }
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > max) return { error: `${label} must be an amount from 0 to ${max}.`, code }
  return { value: Math.round(n * 100) / 100 }
}
const whole = (value, label, code, { signed = false } = {}) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isSafeInteger(n) || Math.abs(n) > 10000000 || (!signed && n < 0)) return { error: `${label} must be a whole number ${signed ? 'between -10,000,000 and 10,000,000' : 'from 0 to 10,000,000'}.`, code }
  return { value: n }
}

/** Validate a blank from a request body. Brand and style are optional identity hints, not keys. */
export function garmentInput(b, { partial = false } = {}) {
  const src = b && typeof b === 'object' && !Array.isArray(b) ? b : {}
  const out = {}
  const hasField = (k) => has(src, k)
  if (!partial || hasField('brand')) out.brand = clean(src.brand, 60)
  if (!partial || hasField('style')) out.style = clean(src.style, 40)
  if (!partial || hasField('name')) {
    out.name = clean(src.name, 120) || [out.brand, out.style].filter(Boolean).join(' ')
    if (!partial && !out.name) return { error: 'Add a product name, or a brand/style to identify it.', code: 'garment_name_required' }
  }
  if (!partial || hasField('cost') || hasField('fallback_cost')) {
    // Vendor-priced products may omit the old single cost. Zero is only a fallback; the preferred
    // vendor supplies the effective price. Legacy callers still must provide a cost. Accept the
    // explicit fallback alias when a client rounds-trips the additive catalog representation.
    const costValue = hasField('fallback_cost') ? src.fallback_cost : src.cost
    if (!partial && (costValue == null || costValue === '') && hasField('vendors')) out.cost = 0
    else {
      const parsed = money(costValue, 'Cost', 'garment_cost_invalid', { max: 10000 })
      if (parsed.error) return parsed
      out.cost = parsed.value
    }
  }
  if (hasField('selling_price')) {
    const parsed = money(src.selling_price, 'Selling price', 'garment_selling_price_invalid', { nullable: true })
    if (parsed.error) return parsed
    out.selling_price = parsed.value
  }
  // Type is a writable classification, not a fixed enum. Normalize the legacy known values for
  // compatibility, but preserve a shop's own wording and capitalization.
  if (!partial || hasField('type')) {
    const value = clean(src.type, 60), known = value.toLowerCase()
    out.type = value ? (TYPES.includes(known) ? known : value) : 'other'
  }
  if (hasField('sku')) { const s = clean(src.sku, 40); if (s && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)) return { error: 'A SKU can be letters, numbers, dots and dashes.', code: 'garment_sku_invalid' }; if (s) out.sku = s }
  return { value: out }
}

/** Validate the complete vendor list; undefined means an edit did not touch vendor pricing. */
export function vendorInput(b) {
  const src = b && typeof b === 'object' && !Array.isArray(b) ? b : {}
  if (!has(src, 'vendors')) return { value: undefined }
  let raw = src.vendors
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { return { error: 'Vendor pricing must be a list.', code: 'vendor_list_invalid' } }
  }
  if (raw == null) raw = []
  if (!Array.isArray(raw) || raw.length > 50) return { error: 'Vendor pricing must be a list of up to 50 vendors.', code: 'vendor_list_invalid' }
  const rows = []
  for (const [index, row] of raw.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { error: 'Each vendor must be an object.', code: 'vendor_row_invalid' }
    const vendor_name = clean(row.vendor_name ?? row.vendor ?? row.source ?? row.name, 120)
    if (!vendor_name) return { error: `Add a name for vendor ${index + 1}.`, code: 'vendor_name_required' }
    const parsed = money(row.cost_price ?? row.purchase_price ?? row.price ?? row.cost, 'Vendor cost', 'vendor_cost_invalid', { max: 10000 })
    if (parsed.error) return parsed
    const preferredValue = row.is_preferred ?? row.preferred
    const preferred = preferredValue === true || preferredValue === 1 || preferredValue === 'true' || preferredValue === '1'
    const id = row.id == null || row.id === '' ? null : Number(row.id)
    if (id != null && (!Number.isSafeInteger(id) || id <= 0)) return { error: 'Vendor IDs must be positive whole numbers.', code: 'vendor_row_invalid' }
    if (id != null && rows.some((v) => v.id === id)) return { error: 'Each vendor row can appear only once.', code: 'vendor_row_invalid' }
    rows.push({ id, vendor_name, vendor_sku: clean(row.vendor_sku ?? row.sku, 100), cost_price: parsed.value, is_preferred: preferred })
  }
  // Also accept a separate selector for API clients; the browser sends is_preferred on each row.
  const selector = src.preferred_vendor_id ?? src.preferred_vendor_index ?? (src.preferred_vendor && typeof src.preferred_vendor === 'object' ? src.preferred_vendor.id : src.preferred_vendor)
  if (selector != null && selector !== '') {
    const at = rows.findIndex((v, i) => String(v.id ?? i) === String(selector) || String(i) === String(selector) || (typeof selector === 'string' && v.vendor_name.toLowerCase() === selector.trim().toLowerCase()))
    if (at < 0) return { error: 'Choose a preferred vendor from the list.', code: 'preferred_vendor_invalid' }
    rows.forEach((v, i) => { v.is_preferred = i === at })
  }
  if (rows.length && rows.filter((v) => v.is_preferred).length !== 1)
    return { error: 'Choose exactly one preferred vendor.', code: 'preferred_vendor_required' }
  return { value: rows }
}

/** Generate a stable legacy-shaped SKU, adding a suffix only when the catalog already uses it. */
export function generateProductSku(g) {
  const identity = g.brand && g.style ? `${g.brand}-${g.style}` : [g.brand, g.style, g.name].filter((v) => String(v || '').trim()).join('-') || 'product'
  const slug = identity.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'PRODUCT'
  const base = `SHOP-${slug}`
  let candidate = base, suffix = 2
  while (get('SELECT 1 AS x FROM garments WHERE sku=?', candidate)) candidate = `${base.slice(0, 36)}-${suffix++}`
  return candidate
}

/** Read the three intentional stock write shapes; omitted means no stock change. */
function stockInput(body, { creating = false } = {}) {
  const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const absolute = has(src, 'stock') ? src.stock : creating && has(src, 'new_product_stock') ? src.new_product_stock : undefined
  const receiving = has(src, 'stock_add') ? src.stock_add : !creating && has(src, 'new_product_stock') ? src.new_product_stock : undefined
  const adjustment = has(src, 'stock_adjustment') ? src.stock_adjustment : undefined
  if ([absolute, receiving, adjustment].filter((v) => v !== undefined).length > 1) return { error: 'Use only one of stock, stock_add, or stock_adjustment.', code: 'invalid_stock' }
  if (absolute !== undefined) {
    const parsed = whole(absolute, 'Current stock', 'invalid_stock')
    return parsed.error ? parsed : { mode: 'absolute', value: parsed.value }
  }
  if (receiving !== undefined) {
    const parsed = whole(receiving, 'New product stock', 'invalid_stock')
    return parsed.error ? parsed : { mode: 'delta', value: parsed.value, reason: creating ? 'initial_stock' : 'stock_received' }
  }
  if (adjustment !== undefined) {
    const parsed = whole(adjustment, 'Stock adjustment', 'invalid_stock', { signed: true })
    return parsed.error ? parsed : { mode: 'delta', value: parsed.value, reason: 'adjustment' }
  }
  return { mode: 'none', value: 0 }
}

const view = (g) => productView(g)

export function registerStockRoutes(app, { wrap, requireRole, mediaUpload = null, inspectImage = null, dropUpload = () => {} }) {
  app.get('/api/stock', wrap(async (req, res) => {
    const garment = String(req.query.garment ?? '').slice(0, 200)
    const color = String(req.query.color ?? '').slice(0, 60)
    const refresh = String(req.query.refresh ?? '') === '1'
    let out
    try { out = await lineStock(garment, getSettings(), { color, refresh }) }
    catch (e) { console.error('stock:', e?.message); out = { state: 'error', message: 'Stock could not be checked just now. The quote is unaffected.' } }
    res.json(out)
  }))

  app.post('/api/garments', requireRole('manager'), wrap((req, res) => {
    const v = garmentInput(req.body)
    if (v.error) return refuse(res, v.error, v.code)
    const stock = stockInput(req.body, { creating: true })
    if (stock.error) return refuse(res, stock.error, stock.code)
    const vendors = vendorInput(req.body)
    if (vendors.error) return refuse(res, vendors.error, vendors.code)
    const g = v.value
    const sku = g.sku || generateProductSku(g)
    if (get('SELECT 1 AS x FROM garments WHERE sku = ?', sku)) return refuse(res, `${sku} is already in your catalog. Edit that blank instead.`, 'garment_exists', 409)
    const duplicate = g.brand && g.style
      ? get("SELECT 1 AS x FROM garments WHERE supplier = 'shop' AND lower(coalesce(brand,'')) = lower(?) AND lower(coalesce(style,'')) = lower(?)", g.brand, g.style)
      : get("SELECT 1 AS x FROM garments WHERE supplier = 'shop' AND lower(coalesce(brand,'')) = lower(?) AND lower(coalesce(style,'')) = lower(?) AND lower(coalesce(name,'')) = lower(?)", g.brand || '', g.style || '', g.name || '')
    if (duplicate) return refuse(res, `${productDisplayName(g)} is already in your catalog. Edit that blank instead.`, 'garment_exists', 409)
    const initial = stock.mode === 'absolute' ? stock.value : stock.mode === 'delta' ? stock.value : 0
    const result = tx(() => {
      const id = Number(run(`INSERT INTO garments
        (sku,brand,style,name,cost,selling_price,type,supplier,stock,updated_at)
        VALUES (?,?,?,?,?,?,?,'shop',?,?)`, sku, g.brand, g.style, productDisplayName(g), g.cost, g.selling_price ?? null, g.type, 0, now()).lastInsertRowid)
      if (vendors.value !== undefined) replaceProductVendors(id, vendors.value)
      if (initial) changeProductStock(id, initial, { reason: 'initial_stock', actor: req.member?.name || 'catalog' })
      return id
    })
    res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', result)) })
  }))

  app.put('/api/garments/:id', requireRole('manager'), wrap((req, res) => {
    const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
    if (!cur) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
    const v = garmentInput(req.body, { partial: true })
    if (v.error) return refuse(res, v.error, v.code)
    const stock = stockInput(req.body)
    if (stock.error) return refuse(res, stock.error, stock.code)
    const vendors = vendorInput(req.body)
    if (vendors.error) return refuse(res, vendors.error, vendors.code)
    const g = { ...cur, ...v.value }
    // The SKU is the row's identity; the boot-time seed is keyed on it.
    g.name = clean(g.name, 120) || [g.brand, g.style].filter(Boolean).join(' ') || cur.name || cur.sku
    tx(() => {
      run(`UPDATE garments SET brand=?,style=?,name=?,cost=?,selling_price=?,type=?,supplier='shop',updated_at=? WHERE id=?`,
        g.brand, g.style, g.name, g.cost, g.selling_price ?? null, g.type, now(), cur.id)
      if (vendors.value !== undefined) replaceProductVendors(cur.id, vendors.value)
      if (stock.mode === 'absolute') {
        const delta = stock.value - (Number(cur.stock) || 0)
        if (delta) changeProductStock(cur.id, delta, { reason: 'adjustment', actor: req.member?.name || 'catalog' })
      } else if (stock.mode === 'delta' && stock.value) changeProductStock(cur.id, stock.value, { reason: stock.reason, actor: req.member?.name || 'catalog' })
    })
    res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', cur.id)) })
  }))

  app.get('/api/garments/:id/stock', wrap((req, res) => {
    const g = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
    if (!g) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
    res.json({ garment: view(g), movements: stockMovementsForProduct(g.id, req.query.limit) })
  }))

  // Stock-count correction/receipt only. This is the one product write staff may use: it reads the
  // stock fields and ignores every other product option, so a staff request cannot change a name,
  // cost, selling price, vendor, or image even if one is sent along.
  app.put('/api/garments/:id/stock', wrap((req, res) => {
    const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
    if (!cur) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
    const stock = stockInput(req.body)
    if (stock.error) return refuse(res, stock.error, stock.code)
    if (stock.mode === 'none') return refuse(res, 'Enter the new stock count.', 'invalid_stock')
    const delta = stock.mode === 'absolute' ? stock.value - (Number(cur.stock) || 0) : stock.value
    if (delta) changeProductStock(cur.id, delta, {
      reason: stock.mode === 'delta' ? stock.reason : 'adjustment',
      actor: req.member?.name || (req.role === 'staff' ? 'staff' : 'catalog'),
    })
    res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', cur.id)) })
  }))

  app.delete('/api/garments/:id', requireRole('manager'), wrap((req, res) => {
    const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
    if (!cur) return res.json({ ok: true })
    if (isStockCatalogSku(cur.sku)) return refuse(res, 'Built-in catalog styles can be corrected but not removed. Edit the cost instead.', 'garment_stock_row', 409)
    if (get('SELECT 1 AS x FROM job_stock_allocations WHERE garment_id=? LIMIT 1', cur.id) || get('SELECT 1 AS x FROM product_stock_movements WHERE garment_id=? LIMIT 1', cur.id))
      return refuse(res, 'This product has stock history or is allocated to a job. Keep it so the inventory audit and old order snapshots remain intact.', 'garment_in_use', 409)
    // Unapproved damage reports keep the product's name but let go of its id, which SQLite may reissue.
    run('UPDATE waste_entries SET garment_id = NULL WHERE garment_id = ?', cur.id)
    run('DELETE FROM garments WHERE id = ?', cur.id)
    res.json({ ok: true })
  }))

  // Catalog pictures are a gallery. The old singular endpoints remain as compatibility wrappers;
  // every image is inspected before any row is committed and rejected staging files are removed.
  if (mediaUpload && inspectImage) {
    const filesOf = (req) => Array.isArray(req.files) ? req.files : (req.file ? [req.file] : [])
    const dropFiles = (req) => { for (const file of filesOf(req)) dropUpload({ file }) }
    const cleanUpload = (parser) => (req, res, next) => parser(req, res, (error) => { if (error) dropFiles(req); next(error) })
    const uploadPictures = async (req, res, cur, preferNewCover = false) => {
      const files = filesOf(req)
      if (!files.length) { dropFiles(req); return refuse(res, 'Choose a PNG, JPG, or WebP product picture.', 'product_picture_required') }
      try {
        const images = []
        for (const file of files) images.push(await inspectImage(file, 10 * 1024 * 1024))
        tx(() => {
          for (const image of images) {
            run(`INSERT INTO product_media (garment_id,filename,original_name,mime,size,sha256,created_at)
              VALUES (?,?,?,?,?,?,?)`, cur.id, image.filename, image.original_name, image.mime, image.size, image.sha256, now())
          }
          const cover = get('SELECT 1 AS x FROM product_media WHERE garment_id=? AND filename=? AND deleted_at IS NULL', cur.id, cur.mockup_picture)
          if (preferNewCover || !cover) setProductCover(cur.id, images[0].filename)
        })
        return res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', cur.id)) })
      } catch (e) {
        dropFiles(req)
        return refuse(res, e.message || 'Choose a valid still PNG, JPG, or WebP image.', e.code || 'invalid_product_picture', e.status || 400)
      }
    }
    app.post('/api/garments/:id/pictures', requireRole('manager'), cleanUpload(mediaUpload.array('files', 12)), wrap(async (req, res) => {
      const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
      if (!cur) { dropFiles(req); return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404) }
      return uploadPictures(req, res, cur)
    }))
    // Legacy single-picture upload adds to the gallery and retains its old cover-replacement behavior.
    app.post('/api/garments/:id/picture', requireRole('manager'), cleanUpload(mediaUpload.single('file')), wrap(async (req, res) => {
      const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
      if (!cur) { dropFiles(req); return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404) }
      return uploadPictures(req, res, cur, true)
    }))
    app.post('/api/garments/:id/pictures/:mediaId/cover', requireRole('manager'), wrap((req, res) => {
      const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
      if (!cur) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
      const media = get('SELECT * FROM product_media WHERE garment_id=? AND id=? AND deleted_at IS NULL', cur.id, +req.params.mediaId)
      if (!media || !setProductCover(cur.id, media.filename)) return refuse(res, 'That gallery image is no longer available.', 'product_picture_not_found', 404)
      res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', cur.id)) })
    }))
    app.delete('/api/garments/:id/pictures/:mediaId', requireRole('manager'), wrap((req, res) => {
      const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
      if (!cur) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
      if (!deleteProductMedia(cur.id, +req.params.mediaId)) return refuse(res, 'That gallery image is no longer available.', 'product_picture_not_found', 404)
      res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', cur.id)) })
    }))
    app.delete('/api/garments/:id/picture', requireRole('manager'), wrap((req, res) => {
      const cur = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
      if (!cur) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
      const media = cur.mockup_picture ? get('SELECT * FROM product_media WHERE garment_id=? AND filename=? AND deleted_at IS NULL', cur.id, cur.mockup_picture) : null
      if (media) deleteProductMedia(cur.id, media.id)
      else setProductCover(cur.id, null)
      res.json({ garment: view(get('SELECT * FROM garments WHERE id = ?', cur.id)) })
    }))
  }

  app.get('/api/garments/catalog', wrap((_req, res) => res.json({
    garments: productViews(listGarments()).map((g) => ({ ...g, basis: g.supplier === 'shop' ? 'yours' : 'catalog', removable: !isStockCatalogSku(g.sku) })),
    suppliers: supplierStatus(getSettings()), types: TYPES,
  })))

  app.get('/api/garments/:id', wrap((req, res) => {
    const g = get('SELECT * FROM garments WHERE id = ?', +req.params.id)
    if (!g) return refuse(res, 'That blank is no longer in the catalog.', 'garment_not_found', 404)
    res.json({ garment: view(g) })
  }))
}
