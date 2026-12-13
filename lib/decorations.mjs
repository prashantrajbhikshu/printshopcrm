import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { all, get, run, tx, logActivity, getSettings, getUpcharges } from './db.mjs'
import { getMatrix } from './matrices.mjs'
import { resolveBook, AXIS_LABEL } from './pricebook.mjs'
import { newMethod } from '../public/js/shared/decorations.js'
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

// Stock and custom services appear once, without copying their rates or writing rows on read.
// The legacy service key stays intact even when the shop renames its decoration.
function defaults(book) {
  return Object.entries(book.services).map(([key, service]) => {
    const id = 'book_' + createHash('sha256').update(key).digest('hex').slice(0, 24)
    const method = newMethod(id, key)
    method.rules[0].charges.base = { source: 'book', service: key }
    if (service.axis === 'area') method.size = { mode: 'custom', unit: 'in', presets: [] }
    return method
  })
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
      const sizes = (s.sizes || [])
        .filter((r) => r && typeof r === 'object')
        .map((r) => ({
          name: String(r.name ?? '').trim().slice(0, 40),
          price: Number.isFinite(Number(r.price)) && Number(r.price) >= 0 ? Math.round(Number(r.price) * 100) / 100 : 0,
          setup: r.setup === null || r.setup === undefined || r.setup === '' ? null
            : (Number.isFinite(Number(r.setup)) && Number(r.setup) >= 0 ? Math.round(Number(r.setup) * 100) / 100 : null),
        }))
        .filter((r) => r.name)
      return { ...s, sizes }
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
 * The simple picker's data: active decorations, their active subtypes with a real size list, and
 * a unit price per size. Read-only and cheap — it never runs the calculator, so opening an
 * estimate cannot fail because one old method's saved rule no longer validates.
 */
export function decorationPicker() {
  const { methods } = catalog(sources().book)
  return methods.filter(m => m.active).map(m => ({
    id: m.id,
    name: m.name,
    subtypes: m.subtypes.filter(s => s.active).map(s => ({
      id: s.id,
      name: s.name,
      active: true,
      sizes: s.sizes.length ? s.sizes : starterSizes(m),
    })),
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
    validateCatalog(input, refs)
    const { methods, materials } = input
    const order = methods.map(m => m.id)
    // The catalog is append-only on purpose: a method's id is referenced by saved quotes, jobs and
    // rules, so dropping the row would orphan them. Name the method(s) so the person can see what
    // went wrong instead of hunting through a list of eleven.
    const missing = current.methods.filter(m => !order.includes(m.id))
    if (missing.length) {
      refuse(`${missing.map(m => `"${m.name}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing from the save. `
        + 'Decorations are hidden with "Remove decoration" (which switches them off) rather than deleted — '
        + 'reload and switch it off there instead.', 409)
    }
    const originals = new Map(defaults(refs.book).map(m => [m.id, m]))
    const changed = methods.filter(m => !isDeepStrictEqual(originals.get(m.id), m))
    const config = JSON.stringify({ methods: changed, materials, order })
    if (Buffer.byteLength(config) > 512 * 1024) refuse('The decoration configuration exceeds 512 KB. Reduce the number of options.')
    const revision = current.revision + 1
    run(`INSERT INTO decoration_catalog(id,revision,config) VALUES(1,?,?)
         ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,config=excluded.config`, revision, config)
    logActivity('note', `Decoration catalog saved · ${methods.length} methods, ${materials.length} materials · revision ${revision}`)
    return { revision }
  })
}

export function registerDecorationRoutes(app, { wrap, requireRole }) {
  app.get('/api/decorations', requireRole('manager'), wrap((_req, res) => {
    const { book } = sources()
    const services = Object.entries(book.services).map(([name, s]) => ({ name, axis: s.axis, axisLabel: AXIS_LABEL[s.axis], setup: s.setup }))
    const matrices = all('SELECT id,name,unit,grid_rows,grid_cols FROM price_matrices ORDER BY lower(name),id')
      .map(m => ({ id: m.id, name: m.name, unit: m.unit, rows: JSON.parse(m.grid_rows), cols: JSON.parse(m.grid_cols) }))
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
