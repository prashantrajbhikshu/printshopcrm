import { all, get, run, now, tx } from './db.mjs'

/** Catalog projections shared by HTTP, pricing snapshots, ROI and purchase orders. */
const numberCost = (value) => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0
}
const clean = (value, max = 180) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const vendorView = (v) => ({ ...v, is_preferred: !!v.is_preferred, cost_price: numberCost(v.cost_price) })
const mediaView = (m) => ({ ...m, url: `/uploads/${encodeURIComponent(m.filename)}`, mockup_picture_url: `/uploads/${encodeURIComponent(m.filename)}` })
const optionalAll = (sql, ...params) => { try { return all(sql, ...params) } catch (e) { if (/no such (?:table|column)/i.test(String(e?.message || e))) return []; throw e } }
const optionalGet = (sql, ...params) => { try { return get(sql, ...params) } catch (e) { if (/no such (?:table|column)/i.test(String(e?.message || e))) return null; throw e } }

export function productDisplayName(g) {
  return clean(g?.name, 160) || [g?.brand, g?.style].map((v) => clean(v, 80)).filter(Boolean).join(' ') || clean(g?.sku, 60) || 'Untitled product'
}

export function productVendors(garmentId) {
  if (!garmentId) return []
  return optionalAll('SELECT * FROM product_vendors WHERE garment_id=? ORDER BY is_preferred DESC,id', garmentId)
    .map(vendorView)
}

export function preferredProductVendor(garmentId) {
  if (!garmentId) return null
  const v = optionalGet('SELECT * FROM product_vendors WHERE garment_id=? AND is_preferred=1 ORDER BY id LIMIT 1', garmentId)
  return v ? vendorView(v) : null
}

/**
 * Add the effective cost without destroying the legacy fallback. In particular, do not write the
 * preferred price back to garments.cost: that column is the fallback when all vendor rows are
 * removed, and rewriting it would make a vendor edit irreversibly change the old price.
 */
export function withProductCost(g) {
  if (!g) return g
  const hasProjection = Object.hasOwn(g, 'cost_source') && Object.hasOwn(g, 'fallback_cost')
  // An explicitly supplied null is meaningful too: catalogProduct has already loaded the full
  // vendor list and must not repeat the preferred-vendor query just because none is preferred.
  const preferred = hasProjection || Object.hasOwn(g, 'preferred_vendor') ? g.preferred_vendor : preferredProductVendor(g.id)
  const fallback = numberCost(g.fallback_cost ?? g.cost)
  const cost = preferred ? numberCost(preferred.cost_price) : fallback
  return { ...g, fallback_cost: fallback, cost, cost_source: preferred ? 'preferred_vendor' : 'fallback', preferred_vendor: preferred || null }
}

/** Bulk variant for catalog/ROI sweeps: one preferred-vendor read, not one read per garment. */
export function withProductCosts(rows) {
  const list = rows || []
  if (!list.length) return []
  const needsLookup = list.some((g) => !Object.hasOwn(g, 'cost_source') || !Object.hasOwn(g, 'fallback_cost'))
  const preferred = needsLookup ? new Map(optionalAll('SELECT * FROM product_vendors WHERE is_preferred=1 ORDER BY garment_id,id')
    .map((v) => [Number(v.garment_id), vendorView(v)])) : new Map()
  return list.map((g) => {
    if (Object.hasOwn(g, 'cost_source') && Object.hasOwn(g, 'fallback_cost')) return g
    const vendor = preferred.get(Number(g.id)) || null
    return withProductCost({ ...g, fallback_cost: g.cost, cost_source: vendor ? 'preferred_vendor' : 'fallback', preferred_vendor: vendor })
  })
}

export function productMedia(garmentId, { includeDeleted = false } = {}) {
  if (!garmentId) return []
  return optionalAll(`SELECT * FROM product_media WHERE garment_id=? ${includeDeleted ? '' : 'AND deleted_at IS NULL'} ORDER BY id`, garmentId)
    .map(mediaView)
}

/** Return the complete additive catalog shape; the old cover fields remain authoritative aliases. */
export function catalogProduct(g, { includeDeleted = false } = {}) {
  if (!g) return g
  const vendors = Array.isArray(g.vendors) ? g.vendors : productVendors(g.id)
  // The full vendor read already answers the preferred-vendor question. Supplying it explicitly
  // avoids a second SQL query on every singular product/snapshot read; bulk reads are unchanged.
  const projected = withProductCost({ ...g, preferred_vendor: vendors.find((v) => v.is_preferred) || g.preferred_vendor || null })
  const images = Array.isArray(g.images) && !includeDeleted ? g.images : productMedia(g.id, { includeDeleted })
  const active = images.filter((m) => !m.deleted_at)
  // Before galleries existed, the cover lived only on garments. Keep that row visible even when
  // no product_media record was backfilled; normal soft deletion clears this pointer.
  const legacyCover = g.mockup_picture ? mediaView({ filename: g.mockup_picture, original_name: g.mockup_picture_name || g.mockup_picture }) : null
  const cover = active.find((m) => m.filename === g.mockup_picture) || active[0] || legacyCover
  const gallery = includeDeleted ? images : (active.length ? active : (legacyCover ? [legacyCover] : []))
  return {
    ...projected,
    name: productDisplayName(g),
    vendors,
    preferred_vendor: vendors.find((v) => v.is_preferred) || projected.preferred_vendor || null,
    images: gallery,
    media: gallery,
    mockup_picture: cover?.filename || null,
    mockup_picture_name: cover?.original_name || null,
    mockup_picture_url: cover?.url || null,
  }
}

/** Bulk catalog projection: one vendor read and one active-media read for the whole response. */
export function catalogProducts(rows) {
  const list = (rows || []).filter(Boolean)
  if (!list.length) return []
  const projected = withProductCosts(list)
  const ids = new Set(list.map((g) => Number(g.id)).filter((id) => Number.isSafeInteger(id) && id > 0))
  const vendors = new Map(), images = new Map()
  for (const row of optionalAll('SELECT * FROM product_vendors ORDER BY garment_id,is_preferred DESC,id')) {
    const id = Number(row.garment_id)
    if (!ids.has(id)) continue
    if (!vendors.has(id)) vendors.set(id, [])
    vendors.get(id).push(vendorView(row))
  }
  for (const row of optionalAll('SELECT * FROM product_media WHERE deleted_at IS NULL ORDER BY garment_id,id')) {
    const id = Number(row.garment_id)
    if (!ids.has(id)) continue
    if (!images.has(id)) images.set(id, [])
    images.get(id).push(mediaView(row))
  }
  return projected.map((g) => catalogProduct({ ...g, vendors: vendors.get(Number(g.id)) || [], images: images.get(Number(g.id)) || [] }))
}

/** Replace vendor rows as one unit, retaining IDs for rows the shop kept. The caller wraps this
 * in the product/stock transaction; clearing flags first avoids the partial-unique preferred index
 * rejecting a preferred-vendor switch before the old row has been updated. */
export function replaceProductVendors(garmentId, vendors) {
  const existing = all('SELECT * FROM product_vendors WHERE garment_id=? ORDER BY id', garmentId)
  const stamp = now()
  run('UPDATE product_vendors SET is_preferred=0,updated_at=? WHERE garment_id=?', stamp, garmentId)
  const retained = new Set()
  for (const v of vendors) {
    const requestedId = Number(v.id)
    const owned = Number.isSafeInteger(requestedId) && requestedId > 0
      ? existing.find((row) => Number(row.id) === requestedId)
      : null
    if (owned) {
      run(`UPDATE product_vendors SET vendor_name=?,vendor_sku=?,cost_price=?,is_preferred=?,updated_at=?
        WHERE id=? AND garment_id=?`, clean(v.vendor_name, 120), clean(v.vendor_sku, 100), numberCost(v.cost_price), v.is_preferred ? 1 : 0, stamp, owned.id, garmentId)
      retained.add(Number(owned.id))
    } else {
      const result = run(`INSERT INTO product_vendors
        (garment_id,vendor_name,vendor_sku,cost_price,is_preferred,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?)`, garmentId, clean(v.vendor_name, 120), clean(v.vendor_sku, 100), numberCost(v.cost_price), v.is_preferred ? 1 : 0, stamp, stamp)
      retained.add(Number(result.lastInsertRowid))
    }
  }
  for (const row of existing) if (!retained.has(Number(row.id))) run('DELETE FROM product_vendors WHERE id=? AND garment_id=?', row.id, garmentId)
}

export function setProductCover(garmentId, filename) {
  const media = filename ? get('SELECT * FROM product_media WHERE garment_id=? AND filename=? AND deleted_at IS NULL', garmentId, filename) : null
  if (filename && !media) return false
  run('UPDATE garments SET mockup_picture=?,mockup_picture_name=?,updated_at=? WHERE id=?', media?.filename || null, media?.original_name || null, now(), garmentId)
  return true
}

/** Soft deletion keeps the upload owned and reachable by historical order/mockup snapshots. */
export function deleteProductMedia(garmentId, mediaId) {
  return tx(() => {
    const media = get('SELECT * FROM product_media WHERE garment_id=? AND id=? AND deleted_at IS NULL', garmentId, mediaId)
    if (!media) return null
    run('UPDATE product_media SET deleted_at=? WHERE id=?', now(), media.id)
    const current = get('SELECT mockup_picture FROM garments WHERE id=?', garmentId)
    if (current?.mockup_picture === media.filename) {
      const next = get('SELECT filename FROM product_media WHERE garment_id=? AND deleted_at IS NULL ORDER BY id LIMIT 1', garmentId)
      setProductCover(garmentId, next?.filename || null)
    }
    return media
  })
}
