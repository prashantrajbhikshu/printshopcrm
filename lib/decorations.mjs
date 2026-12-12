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

function catalog(book) {
  const { revision, materials, methods, order } = read()
  const byId = new Map(methods.map(m => [m.id, m]))
  const names = new Set(methods.map(m => m.name.trim().toLowerCase()))
  for (const m of defaults(book)) {
    if (!byId.has(m.id) && !names.has(m.name.trim().toLowerCase())) byId.set(m.id, m)
  }
  const ids = new Set([...order, ...byId.keys()])
  return { revision, materials, methods: [...ids].map(id => byId.get(id)).filter(Boolean) }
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
    if (current.methods.some(m => !order.includes(m.id))) refuse('A method is missing. Reload the catalog and disable unwanted methods instead of deleting them.', 409)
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
  app.post('/api/decorations/preview', requireRole('manager'), wrap((req, res) => {
    const { method, materials, input } = req.body || {}
    res.json(testPrice(method, materials, input, sources()))
  }))
}
