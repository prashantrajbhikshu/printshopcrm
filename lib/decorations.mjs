import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { all, get, run, tx, logActivity, getSettings, getUpcharges } from './db.mjs'
import { getMatrix } from './matrices.mjs'
import { resolveBook, AXIS_LABEL, STOCK_SERVICES } from './pricebook.mjs'
import { newMethod, newSubtype, SHOP_DECORATIONS, SHOP_DECORATION_NAMES, pricingModeOf } from '../public/js/shared/decorations.js'
import { testPrice, validateCatalog } from './decoration-pricing.mjs'

const refuse = (message, status = 400) => { throw Object.assign(new Error(message), { status, expose: true }) }
const read = () => {
  const row = get('SELECT revision, config FROM decoration_catalog WHERE id=1')
  return row ? { revision: row.revision, ...JSON.parse(row.config) } : { revision: 0, methods: [], materials: [], order: [] }
}

// Never keep a price book or matrix cache across requests: those IDs belong to one shop only.
function sources() {
  const cache = new Map()
  return {
    book: resolveBook(getSettings().price_book),
    upcharges: getUpcharges(),
    matrix(id) {
      if (!cache.has(id)) cache.set(id, getMatrix(id))
      return cache.get(id)
    },
  }
}

// The shop's own decorations come first. A price-book service of the same name (Laser, UV DTF) keeps
// its link to the book; the other stock services start switched off and can be switched back on.
// Services the shop added to the price book itself stay on. Nothing is written on read.
function defaults(book) {
  const fromBook = (key) => {
    const id = 'book_' + createHash('sha256').update(key).digest('hex').slice(0, 24)
    const method = newMethod(id, key)
    method.rules[0].charges.base = { source: 'book', service: key }
    if (book.services[key].axis === 'area') method.size = { mode: 'custom', unit: 'in', presets: [] }
    return method
  }
  const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_')
  const shop = SHOP_DECORATIONS.map(({ name, subtypes }) => {
    const method = book.services[name] ? fromBook(name) : newMethod(`shop_${slug(name)}`, name)
    method.subtypes = subtypes.map((s) => newSubtype(`${method.id}_${slug(s)}`, s))
    return method
  })
  const rest = Object.keys(book.services).filter((key) => !SHOP_DECORATION_NAMES.includes(key))
    .map((key) => Object.assign(fromBook(key), STOCK_SERVICES[key] ? { active: false } : {}))
  return [...shop, ...rest]
}

/**
 * Give every subtype its `sizes` list, every size row a number `price` and a blank-or-number
 * `setup`, and a legacy subtype with none yet a starting row named from the method's own presets
 * (or "Standard"). This lives on the READ path so an existing shop's saved catalog is normalised
 * in memory, not rewritten underneath it: a saved subtype always round-trips unchanged.
 */
function normalize(method) {
  return {
    ...method,
    subtypes: (method.subtypes || []).map((s) => {
      // Pricing mode and its matrix link are normalised here, on the read path, like the size
      // rows: a catalog written before modes existed reads as plain per-item, and a stale or
      // mistyped link reads as "no matrix" instead of crashing a picker halfway through a quote.
      const pricing = pricingModeOf(s)
      const matrixId = Number.isSafeInteger(Number(s.matrixId)) && Number(s.matrixId) > 0 ? Number(s.matrixId) : null
      const sizes = (s.sizes || [])
        .filter((r) => r && typeof r === 'object')
        .map((r) => ({
          name: String(r.name ?? '').trim().slice(0, 40),
          price: Number.isFinite(Number(r.price)) && Number(r.price) >= 0 ? Math.round(Number(r.price) * 100) / 100 : 0,
          setup: r.setup === null || r.setup === undefined || r.setup === '' ? null
            : (Number.isFinite(Number(r.setup)) && Number(r.setup) >= 0 ? Math.round(Number(r.setup) * 100) / 100 : null),
        }))
        .filter((r) => r.name)
      return { ...s, sizes, pricing, matrixId }
    }),
  }
}

// What a method's first size row is called when the shop has not named one. Prefer the method's
// own size presets ("4 inch", "12 inch"); otherwise one honest generic band.
const starterSizes = (method) => {
  const names = (method.size?.presets || []).map((p) => String(p.name || '').trim()).filter(Boolean)
  return (names.length ? names : ['Standard']).map((name) => ({ name: name.slice(0, 40), price: 0, setup: null }))
}

function catalog(book) {
  const { revision, materials, methods, order } = read()
  const byId = new Map(methods.map(m => [m.id, m]))
  const names = new Set(methods.map(m => m.name.trim().toLowerCase()))
  for (const m of defaults(book)) {
    if (!byId.has(m.id) && !names.has(m.name.trim().toLowerCase())) byId.set(m.id, m)
  }
  const ids = new Set([...order, ...byId.keys()])
  return {
    revision, materials,
    methods: [...ids].map(id => byId.get(id)).filter(Boolean).map(normalize),
  }
}

/**
 * Which decoration names this shop actually offers, for every screen that lists them.
 *
 * There are two lists in this product and they are not the same thing: the decoration sheet (what
 * the shop maintains, hideable) and the price book's services (what the calculator knows how to
 * price). Hiding a decoration on the sheet only ever changed the sheet, so "Remove decoration" on
 * UV DTF left it on the guided quote, the price calculator and — before that was fixed — the job
 * form. The shop said remove and three screens kept offering it.
 *
 * The rule is one-directional and deliberately simple:
 *   - A decoration the shop has switched OFF is off everywhere, including the price book.
 *   - A price-book service with no matching sheet decoration is still offered (it is work the
 *     calculator prices; the sheet has simply never named it), so nothing disappears for a shop
 *     that has never touched Decorations & pricing.
 * Names are compared case-insensitively, the way the catalog already matches a built-in by name.
 */
export function offeredDecorations(book) {
  const { methods } = catalog(book)
  const off = new Set(methods.filter((m) => m.active === false).map((m) => m.name.trim().toLowerCase()))
  return { hidden: off, names: (n) => !off.has(String(n || '').trim().toLowerCase()) }
}

/**
 * The simple picker's data: active decorations, their active subtypes with a real size list, and
 * a unit price per size. Read-only and cheap — it never runs the calculator, so opening an
 * estimate cannot fail because one old method's saved rule no longer validates.
 */
export function decorationPicker() {
  const { methods } = catalog(sources().book)
  // A price-matrix subtype carries the whole grid it is linked to, resolved here on the server:
  // the picker only ever sends a matrix id, and a quote screen that cannot read a cell cannot
  // price. The matrix is a staff-readable sheet already (GET /api/matrices/:id), so attaching it
  // to this staff picker exposes nothing new. A deleted matrix resolves to null, which the
  // pickers read as "this subtype needs its matrix chosen again" rather than a silent $0.
  const matrixCache = new Map()
  const linkedMatrix = (id) => {
    if (!matrixCache.has(id)) {
      const m = getMatrix(id)
      matrixCache.set(id, m ? { id: m.id, name: m.name, unit: m.unit, rowLabel: m.rowLabel, colLabel: m.colLabel, rows: m.rows, cols: m.cols, cells: m.cells } : null)
    }
    return matrixCache.get(id)
  }
  return methods.filter(m => m.active).map(m => ({
    id: m.id,
    name: m.name,
    subtypes: m.subtypes.filter(s => s.active).map(s => {
      const pricing = pricingModeOf(s)
      const base = { id: s.id, name: s.name, active: true, pricing, matrixId: s.matrixId ?? null }
      if (pricing === 'matrix') return { ...base, sizes: [], matrix: s.matrixId ? linkedMatrix(s.matrixId) : null }
      return { ...base, sizes: s.sizes.length ? s.sizes : starterSizes(m) }
    }),
  }))
}

export function linkedDecoration(kind, value) {
  return read().methods.find(m => m.rules.some(r => Object.values(r.charges).some(c =>
    c?.source === kind && (kind === 'matrix' ? c.id : c.service) === value)))?.name
}

function save(input) {
  return tx(() => {
    const refs = sources()
    const current = catalog(refs.book)
    if (input?.revision !== current.revision) refuse('The decoration catalog changed. Reload before saving.', 409)
    // The catalog is append-only: a method's id is referenced by saved quotes, jobs and rules, so a
    // method that vanishes from the payload must not vanish from the shop.
    //
    // This used to REFUSE the whole save. That turned any client holding an incomplete list into a
    // permanently unsavable sheet: the shop edited a price, Save answered "Screen Print is missing",
    // and every retry re-sent the same short list — the reload it suggested threw away the edit
    // that caused it. Seven failed saves in a row on a real sheet, none of them the shop's fault.
    //
    // So put them back instead of refusing. An absent method is re-attached exactly as it was
    // stored (its subtypes, sizes and rules are untouched), which is the same outcome as the shop
    // never having removed it — and the save goes through, keeping the edit that was actually made.
    const { materials } = input
    const sent = Array.isArray(input.methods) ? input.methods : []
    const sentIds = new Set(sent.map(m => m.id))
    // Everything the client sent, in the order it sent it (that order is the shelf order the shop
    // arranged), plus anything it left out re-attached at the end.
    const restored = []
    const methods = [...sent]
    for (const m of current.methods) {
      if (sentIds.has(m.id)) continue
      restored.push(m.name)
      methods.push(m)   // the stored method, verbatim
    }
    // Validate what will actually be written, not the payload that arrived.
    validateCatalog({ ...input, methods }, refs)
    const order = methods.map(m => m.id)
    const originals = new Map(defaults(refs.book).map(m => [m.id, m]))
    const changed = methods.filter(m => !isDeepStrictEqual(originals.get(m.id), m))
    const config = JSON.stringify({ methods: changed, materials, order })
    if (Buffer.byteLength(config) > 512 * 1024) refuse('The decoration configuration exceeds 512 KB. Reduce the number of options.')
    const revision = current.revision + 1
    run(`INSERT INTO decoration_catalog(id,revision,config) VALUES(1,?,?)
         ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,config=excluded.config`, revision, config)
    logActivity('note', `Decoration catalog saved · ${methods.length} methods, ${materials.length} materials · revision ${revision}`)
    if (restored.length) logActivity('note', `Decoration catalog save kept ${restored.join(', ')} — they were missing from the save and were re-added rather than dropped`)
    // `kept` lets the sheet say what it did, instead of the shop finding out by counting cards.
    return { revision, kept: restored }
  })
}

export function registerDecorationRoutes(app, { wrap, requireRole }) {
  app.get('/api/decorations', requireRole('manager'), wrap((_req, res) => {
    const { book } = sources()
    const services = Object.entries(book.services).map(([name, s]) => ({ name, axis: s.axis, axisLabel: AXIS_LABEL[s.axis], setup: s.setup }))
    const matrices = all('SELECT id,name,unit,grid_rows,grid_cols,is_default,decoration FROM price_matrices ORDER BY lower(name),id')
      .map(m => ({ id: m.id, name: m.name, unit: m.unit, rows: JSON.parse(m.grid_rows), cols: JSON.parse(m.grid_cols), isDefault: !!m.is_default, decoration: m.decoration || '' }))
    res.set('Cache-Control', 'private, no-store').json({ ...catalog(book), services, matrices })
  }))
  app.put('/api/decorations', requireRole('manager'), wrap((req, res) => res.json(save(req.body))))
  /**
   * The dropdown data every estimate, job and quote screen needs: what decorations exist, their
   * subtypes, and each subtype's sizes with a unit price. Staff can read it — picking a
   * decoration is not pricing configuration — while the save above stays manager-only.
   */
  app.get('/api/decorations/picker', wrap((_req, res) => {
    res.set('Cache-Control', 'private, no-store').json({ decorations: decorationPicker() })
  }))
  app.post('/api/decorations/preview', requireRole('manager'), wrap((req, res) => {
    const { method, materials, input } = req.body || {}
    res.json(testPrice(method, materials, input, sources()))
  }))
}
