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
  return row ? { revision: row.revision, hidden: [], ...JSON.parse(row.config) } : { revision: 0, methods: [], materials: [], order: [], hidden: [] }
}

// Never keep a price book or matrix cache across requests: those IDs belong to one shop only.
function sources() {
  const cache = new Map()
  return {
    book: resolveBook(getSettings().price_book),
    upcharges: getUpcharges(),
    machines: all('SELECT id,name,method,hourly_cost,output_hour,setup_minutes,hours_week,active,revision FROM costing_machines ORDER BY active DESC,lower(name),id'),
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
  const { revision, materials, methods, order, hidden = [] } = read()
  const omitted = new Set(hidden)
  const byId = new Map(methods.map(m => [m.id, m]))
  const names = new Set(methods.map(m => m.name.trim().toLowerCase()))
  for (const m of defaults(book)) {
    if (!omitted.has(m.id) && !byId.has(m.id) && !names.has(m.name.trim().toLowerCase())) byId.set(m.id, m)
  }
  const ids = new Set([...order, ...byId.keys()])
  return { revision, materials, methods: [...ids].map(id => byId.get(id)).filter(Boolean) }
}

export function resolveDecorationSelection(mainId, subtypeId = '') {
  if (!mainId) {
    if (subtypeId) refuse('Choose a decoration type before choosing a subtype.')
    return { decoration_id:null, decoration:'', decoration_subtype_id:null, decoration_subtype:'' }
  }
  const {book}=sources(), method=catalog(book).methods.find(m=>m.id===String(mainId))
  if (!method || !method.active) refuse('That decoration type is no longer available. Refresh and choose an active type.',409)
  const subtype=subtypeId ? method.subtypes.find(s=>s.id===String(subtypeId)&&s.active) : null
  if (subtypeId && !subtype) refuse('That subtype is not available for the selected decoration type.',409)
  return {decoration_id:method.id,decoration:method.name,decoration_subtype_id:subtype?.id||null,decoration_subtype:subtype?.name||''}
}

export function linkedDecoration(kind, value) {
  const book = sources().book
  return catalog(book).methods.find(m => m.rules.some(r => Object.values(r.charges).some(c =>
    c?.source === kind && (kind === 'matrix' ? c.id : c.service) === value)))?.name
}

// The caller explicitly chose cascade deletion: remove selections from saved estimate lines
// (which invoices render from), job headers and per-garment production snapshots. Prices and
// quantities are untouched; deletion only removes the obsolete decoration metadata.
function cascadeReferences(method, subtype = null) {
  const rows = all('SELECT id,items FROM estimates')
  for (const row of rows) {
    let items
    try { items = JSON.parse(row.items || '[]') } catch { continue }
    if (!Array.isArray(items)) continue
    let changed = false
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const matchesMethod = item.decoration_id === method.id || (!item.decoration_id && item.decoration === method.name)
      if (!matchesMethod) continue
      if (!subtype) {
        for (const key of ['decoration_id','decoration','decoration_subtype_id','decoration_subtype']) {
          if (Object.hasOwn(item,key)) { delete item[key]; changed = true }
        }
      } else if (item.decoration_subtype_id === subtype.id || (!item.decoration_subtype_id && item.decoration_subtype === subtype.name)) {
        for (const key of ['decoration_subtype_id','decoration_subtype']) {
          if (Object.hasOwn(item,key)) { delete item[key]; changed = true }
        }
      }
    }
    if (changed) run('UPDATE estimates SET items=? WHERE id=?', JSON.stringify(items), row.id)
  }
  if (!subtype) {
    run("UPDATE jobs SET decoration='',decoration_id=NULL,decoration_subtype_id=NULL,decoration_subtype=NULL WHERE decoration_id=? OR (decoration_id IS NULL AND decoration=?)", method.id, method.name)
  } else {
    run('UPDATE jobs SET decoration_subtype_id=NULL,decoration_subtype=NULL WHERE (decoration_id=? AND decoration_subtype_id=?) OR (decoration=? AND decoration_subtype=?)', method.id, subtype.id, method.name, subtype.name)
  }
}

function save(input) {
  return tx(() => {
    const refs = sources()
    const current = catalog(refs.book)
    if (input?.revision !== current.revision) refuse('The decoration catalog changed. Reload before saving.', 409)
    validateCatalog(input, refs)
    const { methods, materials } = input
    const order = methods.map(m => m.id)
    const nextById = new Map(methods.map(m => [m.id,m]))
    for (const old of current.methods) {
      const next = nextById.get(old.id)
      if (!next) cascadeReferences(old)
      else {
        const nextSubs = new Set(next.subtypes.map(s => s.id))
        for (const subtype of old.subtypes) if (!nextSubs.has(subtype.id)) cascadeReferences(old,subtype)
      }
    }
    const originals = new Map(defaults(refs.book).map(m => [m.id, m]))
    const hidden = new Set(read().hidden || [])
    const stockIds = new Set(originals.keys())
    for (const old of current.methods) if (!nextById.has(old.id) && stockIds.has(old.id)) hidden.add(old.id)
    const changed = methods.filter(m => !isDeepStrictEqual(originals.get(m.id), m))
    const config = JSON.stringify({ methods: changed, materials, order, hidden: [...hidden] })
    if (Buffer.byteLength(config) > 512 * 1024) refuse('The decoration configuration exceeds 512 KB. Reduce the number of options.')
    const revision = current.revision + 1
    run(`INSERT INTO decoration_catalog(id,revision,config) VALUES(1,?,?)
         ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,config=excluded.config`, revision, config)
    logActivity('note', `Decoration catalog saved · ${methods.length} methods, ${materials.length} materials · revision ${revision}`)
    return { revision }
  })
}

export function registerDecorationRoutes(app, { wrap, requireRole }) {
  // The picker receives labels only; machine rates, costing rules and manager notes stay private.
  app.get('/api/decorations/options', wrap((_req,res) => {
    const {book} = sources()
    const methods = catalog(book).methods.filter(m=>m.active).map(m=>({
      id:m.id,name:m.name,subtypes:m.subtypes.filter(s=>s.active).map(s=>({id:s.id,name:s.name})),
    }))
    res.set('Cache-Control','private, no-store').json({methods})
  }))
  app.get('/api/decorations', requireRole('manager'), wrap((_req, res) => {
    const { book } = sources()
    const services = Object.entries(book.services).map(([name, s]) => ({ name, axis: s.axis, axisLabel: AXIS_LABEL[s.axis], setup: s.setup }))
    const matrices = all('SELECT id,name,unit,grid_rows,grid_cols FROM price_matrices ORDER BY lower(name),id')
      .map(m => ({ id: m.id, name: m.name, unit: m.unit, rows: JSON.parse(m.grid_rows), cols: JSON.parse(m.grid_cols) }))
    res.set('Cache-Control', 'private, no-store').json({ ...catalog(book), services, matrices, machines: sources().machines })
  }))
  app.put('/api/decorations', requireRole('manager'), wrap((req, res) => res.json(save(req.body))))
  app.post('/api/decorations/preview', requireRole('manager'), wrap((req, res) => {
    const { method, materials, input } = req.body || {}
    res.json(testPrice(method, materials, input, sources()))
  }))
}
