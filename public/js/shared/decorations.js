/**
 * Decorations, in the shape a shop actually records them.
 *
 *   Decoration   "Embroidery"                  — the method
 *     └ Subtype  "ABC1", "ABC2"                 — the kind of job done with that method
 *         └ Size "4 inch", "12 inch"            — the size bands that subtype is sold in
 *             └ one unit price each             — `price`, and optionally a one-time `setup`
 *
 * Each subtype keeps its OWN size list with a unit price and (optionally) a one-time setup fee
 * per size, because that is how a shop's price sheet reads: "ABC1 — 4 in: $2.50 each, $60 setup".
 * A custom size can be typed on any line without touching the saved list, so an employee can
 * quote a one-off today and a manager can add it to the sheet later.
 *
 * The older top-level method gates (`methods[].rules`) and the shared material library are still
 * validated and still price a preview — no shop's saved configuration is thrown away — but the
 * simple editor and the estimate dropdowns only ever read `subtypes[].sizes`.
 *
 * Everything here is shared by the browser and the server, so a picker and the price it shows
 * cannot drift apart.
 */
import { quantityBands } from './location-pricing.js'

/**
 * The decorations this shop offers out of the box. Prices are not set here: they are entered on
 * Decorations & pricing, where subtypes can also be added, renamed or switched off.
 */
export const SHOP_DECORATIONS = [
  { name: 'DTF Print', subtypes: ['With heat transfer', 'Without heat transfer'] },
  { name: 'Laser', subtypes: ['CO2', 'Fiber', 'UV laser'] },
  { name: 'UV Printing', subtypes: [] },
  { name: 'UV DTF', subtypes: [] },
  { name: 'Digital Printing', subtypes: ['Paper', 'Vinyl', 'Topboard'] },
  { name: 'Sublimation', subtypes: [] },
]
export const SHOP_DECORATION_NAMES = SHOP_DECORATIONS.map((d) => d.name)
/** What a job or line is called when nobody has picked a decoration. */
export const DEFAULT_DECORATION = SHOP_DECORATION_NAMES[0]

export const UNITS = { mm: 1, cm: 10, in: 25.4, ft: 304.8 }

/** How a unit price is read. Only these two bases are asked for in the simple editor. */
export const PRICE_BASES = { piece: 'Per piece', setup: 'One-time (setup)', flat: 'Flat, whole order' }

/**
 * How a subtype is sold. One mode per subtype, because the subtypes of one decoration are not
 * priced the same way in a real shop: DTF transfers are read off a quantity-by-size price sheet,
 * a gang sheet is sold by the sheet, and embroidery is a price for every piece.
 *
 *   item    — the default. Each size row carries a per-piece price (and optional setup).
 *   sheet   — each size row is a SHEET size; its price is charged once per sheet, so a quote
 *             asks how many sheets, not how many pieces. Same rows, same setup fee.
 *   matrix  — prices come from a linked price matrix (see lib/matrices.mjs): rows are the
 *             quantity bands, columns are the options the quote offers as "sizes", and the
 *             cell decides. The subtype stores only `matrixId`; the grid itself stays in the
 *             one place every other matrix lives, so editing it re-prices every subtype on it.
 */
export const PRICING_MODES = { item: 'Per item', sheet: 'Per sheet', matrix: 'Price matrix' }

/** The pricing mode of a subtype. Absent or unrecognised means 'item' — every subtype written
 * before modes existed is per-piece, and must keep pricing exactly as it did. */
export const pricingModeOf = (subtype) => (PRICING_MODES[subtype?.pricing] ? subtype.pricing : 'item')

export const FIELD_TYPES = {
  select: 'Dropdown', multi: 'Multiple choice', number: 'Number', checkbox: 'Checkbox', text: 'Short text', textarea: 'Instructions',
}
export const SIZE_MODES = { none: 'No size', presets: 'Presets', custom: 'Width × height', both: 'Presets or custom dimensions' }
export const AREA_UNITS = { mm: 'Per mm²', cm: 'Per cm²', in: 'Per in²', ft: 'Per ft²' }
const per = { piece: 'Per piece', batch: 'Per batch' }
export const COMPONENTS = {
  base: { label: 'Base price', bases: { ...per, color: 'Per color per piece', stitches: 'Per 1,000 stitches per piece' } },
  area: { label: 'Decoration area', bases: AREA_UNITS },
  time: { label: 'Machine time', bases: { minBatch: 'Per minute · batch', hourBatch: 'Per hour · batch', minPiece: 'Per minute · each', hourPiece: 'Per hour · each' } },
  material: { label: 'Material', bases: { ...per, ...AREA_UNITS } },
  setup: { label: 'Setup', bases: { batch: 'Once per batch', design: 'Per design' } },
  design: { label: 'Design', bases: { design: 'Per design', batch: 'Once per batch' } },
  finishing: { label: 'Finishing', bases: per },
  discount: { label: 'Quantity discount', bases: { percent: '% off subtotal' } },
  minimum: { label: 'Minimum order', bases: { batch: 'Order floor' } },
}

/* ── simple size rows ───────────────────────────────────────────────────────── */

/** A blank size row: a name and a unit price. Setup is optional and empty by default. */
export const newSizeRow = (name = '', price = 0, setup = null) => ({ name, price, setup })

/** A blank subtype: the kinds of job this decoration covers, each with its sizes. */
export const newSubtype = (id, name = '') => ({ id, name, active: true, sizes: [], pricing: 'item', matrixId: null })

/** Legacy shape, kept because stored catalogs and the advanced preview still use it. */
export const newRule = (charges = {}) => ({ subtype: '', material: '', grade: '', charges })
export const newSize = (mode = 'none', unit = 'mm') => ({ mode, unit, presets: [] })
export const newMethod = (id, name = '') => ({
  id, name, description: '', active: true, allowCustomer: true,
  subtypes: [], materials: [], fields: [], product: newSize(), size: newSize(), rules: [newRule()],
})

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
/** A money cell, or null when the box was left empty. `Number(null)` is 0 — not "no price". */
const finish = (n) => {
  if (n === null || n === undefined || (typeof n === 'string' && !n.trim())) return null
  const v = Number(n)
  return Number.isFinite(v) ? round2(v) : null
}

/**
 * Which size list applies to a pick.
 *
 * A row of `subtype.sizes` is looked up by name so a saved price always travels with the size it
 * was written for. A name the row does not have is exactly what "custom size" means: the price
 * typed on the line IS the price, and `custom` tells the document to keep that fact.
 */
export function findSize(subtype, name) {
  const wanted = String(name ?? '').trim().toLowerCase()
  if (!wanted) return null
  return (subtype?.sizes || []).find((s) => String(s.name).trim().toLowerCase() === wanted) || null
}

/**
 * Price a decoration pick: { subtype, size, customPrice, qty, setup }.
 *
 * `qty` is the number of pieces the line bills. A `setup` row is charged once for the line, not
 * per piece; everything else is per piece. The result says where the price came from, so the
 * estimate can show "ABC1 · 4 inch, $2.50/pc" and the PDF prints the same words.
 */
export function priceDecoration(method, subtypeId, size, qty, { customPrice = null, setup = null, matrix = null } = {}) {
  const pieces = Math.max(0, Math.trunc(Number(qty) || 0))
  const sub = (method?.subtypes || []).find((s) => s.id === subtypeId) || null
  const mode = pricingModeOf(sub)

  /* Price-matrix subtype: the "size" is a matrix column, the quantity picks the row, and the cell
   * is the price. Works off the matrix the caller hands in (the picker attaches it to the subtype;
   * the editor passes its loaded copy) — a stored subtype alone carries only the matrix id, and
   * guessing at a grid would price from whatever happened to be cached. */
  if (mode === 'matrix') {
    const grid = matrix || sub?.matrix || null
    if (!grid) throw Object.assign(new Error('This subtype is priced from a price matrix that is not loaded. Choose the matrix again.'), { status: 400, expose: true })
    const wanted = String(size ?? '').trim()
    const colIndex = (grid.cols || []).findIndex((c) => String(c).trim().toLowerCase() === wanted.toLowerCase())
    if (colIndex < 0) throw Object.assign(new Error(`Choose a ${grid.colLabel || 'option'} from ${grid.name}.`), { status: 400, expose: true })
    const bands = quantityBands(grid.rows || [])
    let rowIndex = -1
    if (bands) rowIndex = bands.findIndex((b) => pieces >= b.min && (b.max === null || pieces <= b.max))
    else if ((grid.rows || []).length === 1) rowIndex = 0
    if (rowIndex < 0) throw Object.assign(new Error(bands
      ? `No quantity band for ${pieces} in ${grid.name}.`
      : `${grid.name} is not priced by quantity — pick its row on the matrix itself.`), { status: 400, expose: true })
    const cell = grid.cells?.[rowIndex]?.[colIndex]
    if (cell === null || cell === undefined || !Number.isFinite(Number(cell)) || Number(cell) < 0) {
      throw Object.assign(new Error(`No price set for ${grid.rows[rowIndex]} / ${grid.cols[colIndex]} in ${grid.name}.`), { status: 400, expose: true })
    }
    const unit = round2(Number(cell))
    const setupFee = Math.max(0, finish(setup) ?? 0)
    const flat = grid.unit === 'flat'
    return {
      subtype: sub ? sub.name : '',
      size: String(grid.cols[colIndex]),
      custom: false,
      mode,
      billing: flat ? 'flat' : 'piece',
      unit,
      setup: setupFee,
      pieces,
      perPiece: flat ? (pieces ? round2(unit / pieces) : unit) : unit,
      total: round2((flat ? unit : unit * pieces) + setupFee),
      label: [sub ? sub.name : '', String(grid.cols[colIndex])].filter(Boolean).join(' · '),
      matrix: { id: grid.id ?? null, name: grid.name, row: grid.rows[rowIndex], col: grid.cols[colIndex], unit: flat ? 'flat' : 'piece' },
    }
  }

  const row = sub ? findSize(sub, size) : null
  const unit = row ? finish(row.price) : finish(customPrice)
  if (!row && (customPrice === null || customPrice === undefined || String(customPrice).trim() === '')) {
    throw Object.assign(new Error('Choose a size, or type the price for a custom size.'), { status: 400, expose: true })
  }
  if (unit === null || unit < 0) throw Object.assign(new Error('Enter a valid price for this decoration size.'), { status: 400, expose: true })
  // Setup: the saved one-time fee for this size, unless the line carries its own.
  const savedSetup = finish(row?.setup)
  const setupFee = Math.max(0, finish(setup) ?? savedSetup ?? 0)
  // `unit` is the price the sheet says, per piece for `item` and per sheet for `sheet`. `total`
  // is what the line bills: the quantity at that price plus the one-time setup, which is what a
  // shop means by "48 pieces at $2.50 plus $60 setup" — so `perPiece` stays the sheet's number
  // and never hides the fee inside it. For a sheet subtype the caller passes the SHEET count as
  // `qty`; the arithmetic is identical, only what is being counted differs.
  return {
    subtype: sub ? sub.name : '',
    size: String(size ?? '').trim(),
    custom: !row,
    mode,
    billing: mode === 'sheet' ? 'sheet' : 'piece',
    unit,
    setup: setupFee,
    pieces,
    perPiece: unit,
    total: round2(unit * pieces + setupFee),
    label: [sub ? sub.name : '', String(size ?? '').trim()].filter(Boolean).join(' · '),
  }
}

/* ── the options an estimate dropdown offers ───────────────────────────────── */

/**
 * Active decorations, in the shop's own order.
 *
 * A missing `active` means active: the picker route already sends only the ones a shop can choose
 * from, and a catalog written before this flag existed must not read as "everything is hidden".
 */
export const activeMethods = (catalog) => (catalog?.methods || []).filter((m) => m.active !== false)

/** Active subtypes of one decoration (blank when that decoration has none, which is allowed). */
export const subtypesOf = (method) => (method?.subtypes || []).filter((s) => s.active !== false)

/**
 * The size names a subtype offers, plus any a line already uses so an older saved size stays
 * visible on an existing quote instead of silently reading as custom.
 */
export function sizeOptions(method, subtypeId, keep = [], matrix = null) {
  const sub = (method?.subtypes || []).find((s) => s.id === subtypeId)
  // A price-matrix subtype has no size rows of its own: the matrix columns are the choices.
  const grid = pricingModeOf(sub) === 'matrix' ? (matrix || sub?.matrix) : null
  const saved = grid ? (grid.cols || []).map((s) => String(s)) : (sub?.sizes || []).map((s) => String(s.name))
  return [...new Set([...saved, ...keep.map((s) => String(s)).filter(Boolean)])]
}

/* ── legacy material helpers (advanced preview only) ───────────────────────── */

export function availableMaterials(method, library, subtype) {
  const links = new Map((method?.materials || []).map((link) => [link.id, link.subtypes]))
  return (library || []).filter(({ id, active }) => active && links.has(id) && (!links.get(id).length || links.get(id).includes(subtype)))
}

export function choicesFor(method, library, input) {
  const subtypes = (method?.subtypes || []).filter((s) => s.active)
  const materials = availableMaterials(method, library, input?.subtype)
  const material = materials.find((m) => m.id === input?.material)
  const fields = []
  // Only earlier, currently visible dropdowns can be parents. A hidden answer must
  // not unlock a grandchild (or leave a hidden required field blocking the form).
  for (const f of method?.fields || []) {
    if (f.subtype && f.subtype !== input?.subtype) continue
    if (f.material && f.material !== material?.id) continue
    if (f.depends && (!fields.some((p) => p.id === f.depends) || input?.answers?.[f.depends] !== f.equals)) continue
    fields.push(f)
  }
  return { subtypes, materials, material, fields }
}

/** Client-side convenience, not validation. Posted combinations are checked again by the server. */
export function cleanSelection(method, library, input) {
  if (!(method?.subtypes || []).some((s) => s.active && s.id === input.subtype)) input.subtype = ''
  const { material, fields } = choicesFor(method, library, input)
  if (!material) input.material = ''
  if (!material?.grades.includes(input.grade)) input.grade = ''
  if (!method?.allowCustomer) input.customerSupplied = false
  const answers = {}
  for (const f of fields) {
    const value = input.answers?.[f.id]
    if (value == null || (f.type === 'select' && !f.options.includes(value))) continue
    if (f.type === 'multi') answers[f.id] = (Array.isArray(value) ? value : []).filter((v) => f.options.includes(v))
    else answers[f.id] = value
  }
  input.answers = answers
  return input
}

/** One winner per component, not one winner per rule. A missing property inherits;
 * null explicitly switches it off. A grade always belongs to a material. */
export const specificity = (r) => (r.subtype ? 1 : 0) + (r.material ? 2 : 0) + (r.grade ? 4 : 0)
export function effectiveCharges(method, input) {
  const charges = {}, origins = {}
  const matches = (method?.rules || []).filter((r) => (!r.subtype || r.subtype === input?.subtype)
    && (!r.material || r.material === input?.material) && (!r.grade || r.grade === input?.grade))
  for (const rule of matches.sort((a, b) => specificity(a) - specificity(b))) {
    for (const [key, value] of Object.entries(rule.charges)) {
      charges[key] = value
      origins[key] = rule
    }
  }
  return { charges, origins }
}

export function scopeName(rule, method, materials) {
  return [rule?.subtype && ((method?.subtypes || []).find((s) => s.id === rule.subtype)?.name || 'Missing subtype'),
    rule?.material && ((materials || []).find((m) => m.id === rule.material)?.name || 'Missing material'), rule?.grade]
    .filter(Boolean).join(' / ') || 'Method default'
}

export function pricingInputs(charges, service) {
  const { base, material, setup, design, time } = charges || {}
  const book = base?.source === 'book' ? service : null
  return {
    area: charges?.area?.source === 'rate' || book?.axis === 'area',
    productArea: material?.source === 'rate' && Object.hasOwn(AREA_UNITS, material.basis),
    colors: book?.axis === 'colors' || base?.basis === 'color' || (book?.setup?.fee > 0 && book.setup.per === 'color'),
    stitches: book?.axis === 'stitches' || base?.basis === 'stitches',
    designs: setup?.basis === 'design' || design?.basis === 'design' || (setup === undefined && book?.setup?.fee > 0 && book.setup.per === 'design'),
    time: time?.source === 'rate' ? (time.basis.endsWith('Piece') ? 'each' : 'batch') : null,
  }
}
