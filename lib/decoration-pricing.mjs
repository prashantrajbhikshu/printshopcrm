import { quoteService } from './pricebook.mjs'
import { lookupPrice } from './matrices.mjs'
import { quantityBands } from '../public/js/shared/location-pricing.js'
import { SIZES, sizeTotal, roundMoney, moneyDigits, upchargeFor } from '../public/js/shared/pricing.js'
import { choicesFor, effectiveCharges, pricingInputs, scopeName, COMPONENTS, FIELD_TYPES, SIZE_MODES, UNITS, PRICING_MODES } from '../public/js/shared/decorations.js'

const requireValue = (ok, message) => {
  if (!ok) throw Object.assign(new Error(message), { status: 400, expose: true })
}
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const bool = v => typeof v === 'boolean'
const label = (s, max = 60) => typeof s === 'string' && !!s.trim() && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)
const id = s => typeof s === 'string' && /^[\w-]{1,64}$/.test(s) && !(s in Object.prototype)
const number = (v, max = 1e7) => Number.isFinite(v) && v >= 0 && v <= max
const list = (v, max) => Array.isArray(v) && v.length <= max
const unique = values => new Set(values.map(s => s.trim().toLowerCase())).size === values.length
const keys = (obj, allowed) => record(obj) && Object.keys(obj).every(k => allowed.includes(k))
const named = (rows, what, max) => {
  requireValue(list(rows, max) && rows.every(r => record(r) && id(r.id) && label(r.name)), `Give each ${what} a name (up to 60 characters). Limit: ${max}.`)
  requireValue(unique(rows.map(r => r.id)) && unique(rows.map(r => r.name)), `Each ${what} needs a unique name and ID.`)
  return new Map(rows.map(r => [r.id, r]))
}
const options = a => list(a, 60) && a.every(s => label(s)) && unique(a)

function checkSize(size, product) {
  requireValue(keys(size, ['mode', 'unit', 'presets']) && (Object.hasOwn(SIZE_MODES, size.mode) || (product && size.mode === 'apparel'))
    && Object.hasOwn(UNITS, size.unit) && list(size.presets, 60), 'Choose a valid size mode and unit.')
  const category = product ? 'product' : 'decoration'
  if (['presets', 'both'].includes(size.mode)) requireValue(size.presets.length, `Add a ${category} size preset.`)
  for (const p of size.presets) {
    requireValue(keys(p, ['name', 'width', 'height']) && label(p.name), `Name each ${category} size preset.`)
    requireValue((p.width == null && p.height == null) || (number(p.width) && p.width > 0 && number(p.height) && p.height > 0),
      `Enter both dimensions for ${p.name}, or leave both blank.`)
  }
  requireValue(unique(size.presets.map(p => p.name)), `Use different names for each ${category} size.`)
}

function checkCharge(key, c, sources) {
  requireValue(Object.hasOwn(COMPONENTS, key), 'Unknown pricing component.')
  if (c === null) return
  const { label: title, bases } = COMPONENTS[key]
  requireValue(record(c), `Choose a valid source for ${title}.`)
  if (c.source === 'book') {
    requireValue(key === 'base' && keys(c, ['source', 'service']) && typeof c.service === 'string' && Object.hasOwn(sources.book.services, c.service),
      'Select an existing price book service for the base price.')
  } else if (c.source === 'matrix') {
    requireValue(!['discount', 'minimum'].includes(key) && keys(c, ['source', 'id', 'unit', 'column']) && Number.isSafeInteger(c.id) && c.id > 0, `Choose a price matrix for ${title}.`)
    const m = sources.matrix(c.id)
    requireValue(m, `The ${title} matrix is unavailable. Choose a matrix in this shop.`)
    requireValue(m.unit === c.unit, `${m.name} changed pricing units. Select the matrix again.`)
    requireValue(c.column === '' || m.cols.includes(c.column), `Choose a valid column for ${m.name}.`)
  } else {
    const pct = key === 'discount'
    requireValue(keys(c, pct ? ['source', 'rate', 'basis', 'from'] : ['source', 'rate', 'basis']) && c.source === 'rate'
      && typeof c.basis === 'string' && Object.hasOwn(bases, c.basis) && number(c.rate, pct ? 100 : 1e7), `Check the rate and unit for ${title}.`)
    if (pct) requireValue(Number.isInteger(c.from) && c.from > 0 && c.from <= 1e6, 'Set a positive quantity for the discount.')
  }
}

/** A bounded, typed document. No expressions, executable conditions or client-supplied matrix cells. */
export function validateCatalog(catalog, sources) {
  requireValue(record(catalog), 'Provide a decoration catalog.')
  const { methods, materials } = catalog
  const library = named(materials, 'material', 200)
  for (const m of materials) {
    requireValue(keys(m, ['id', 'name', 'active', 'gradeLabel', 'grades']) && bool(m.active) && label(m.gradeLabel, 40) && options(m.grades),
      `Check ${m.name}: name the grading field and use unique options, such as 3 mm or 150 GSM.`)
  }
  named(methods, 'decoration', 150)
  for (const m of methods) {
    requireValue(keys(m, ['id', 'name', 'active', 'description', 'allowCustomer', 'subtypes', 'materials', 'product', 'size', 'fields', 'rules'])
      && bool(m.active) && bool(m.allowCustomer) && typeof m.description === 'string' && m.description.length <= 500, `Check the general settings for ${m.name}.`)
    const subtypes = named(m.subtypes, 'subtype', 60)
    for (const s of m.subtypes) {
      requireValue(keys(s, ['id', 'name', 'active', 'sizes', 'pricing', 'matrixId']) && bool(s.active), 'Choose a valid subtype status.')
      // How the subtype is sold: per item and per sheet share the size rows (the price is read
      // per piece or per sheet); a price-matrix subtype instead links a matrix in THIS shop and
      // its columns become the choices. Absent means per item — every catalog written before
      // modes existed stays valid. A matrix link left behind under another mode is ignored, so
      // switching a subtype back to per-item and on again does not need the link re-picked.
      requireValue(s.pricing === undefined || Object.hasOwn(PRICING_MODES, s.pricing), `Choose how ${s.name} is priced: per item, per sheet, or a price matrix.`)
      requireValue(s.matrixId === undefined || s.matrixId === null || (Number.isSafeInteger(s.matrixId) && s.matrixId > 0), `Choose a valid price matrix for ${s.name}.`)
      if (s.pricing === 'matrix') {
        requireValue(s.matrixId != null, `Choose the price matrix ${s.name} is priced from.`)
        requireValue(sources.matrix(s.matrixId), `The price matrix for ${s.name} is unavailable. Choose a matrix in this shop.`)
      }
      // The simple editor's size rows: a name and its unit price, with an optional one-time fee.
      // Absent is fine (a subtype with no sizes yet is legal), but whatever IS there must be a
      // real number — a string price would multiply into NaN and store a $0 line.
      requireValue(s.sizes === undefined || list(s.sizes, 60), `Give ${s.name} a list of sizes, up to 60.`)
      for (const row of s.sizes || []) {
        requireValue(keys(row, ['name', 'price', 'setup']) && label(row.name, 40), `Name each size of ${s.name}, up to 40 characters.`)
        requireValue(number(row.price), `Enter a unit price for ${s.name} · ${row.name}.`)
        requireValue(row.setup === null || row.setup === undefined || number(row.setup), `Enter a valid setup fee for ${s.name} · ${row.name}, or leave it blank.`)
      }
      if ((s.sizes || []).length) requireValue(unique(s.sizes.map((r) => r.name)), `Use different size names for ${s.name}.`)
    }
    const links = new Map()
    requireValue(list(m.materials, 200), 'Choose materials from the library.')
    for (const link of m.materials) {
      requireValue(keys(link, ['id', 'subtypes']) && library.has(link.id) && !links.has(link.id) && list(link.subtypes, 60)
        && link.subtypes.every(s => subtypes.has(s)) && unique(link.subtypes), 'Check the material assignments and their allowed subtypes.')
      links.set(link.id, link.subtypes)
    }
    const checkScope = (s, what) => {
      requireValue(!s.subtype ? s.subtype === '' || s.subtype === undefined : subtypes.has(s.subtype), `Choose a valid subtype for ${what}.`)
      requireValue(!s.material ? s.material === '' || s.material === undefined : links.has(s.material), `Choose a linked material for ${what}.`)
      if (s.subtype && s.material) {
        const allowed = links.get(s.material)
        requireValue(!allowed.length || allowed.includes(s.subtype), `The subtype and material for ${what} do not match.`)
      }
    }
    checkSize(m.size, false)
    checkSize(m.product, true)
    named(m.fields, 'custom field', 40)
    const dropdowns = new Map()
    for (const f of m.fields) {
      requireValue(keys(f, ['id', 'name', 'type', 'options', 'required', 'subtype', 'material', 'depends', 'equals'])
        && typeof f.type === 'string' && Object.hasOwn(FIELD_TYPES, f.type) && bool(f.required), `Check the field type for ${f.name}.`)
      checkScope(f, f.name)
      if (f.depends) requireValue(dropdowns.get(f.depends)?.includes(f.equals), `Choose a value from an earlier dropdown for ${f.name}.`)
      if (['select', 'multi'].includes(f.type)) {
        requireValue(options(f.options) && f.options.length, `Enter unique options for ${f.name}.`)
        if (f.type === 'select') dropdowns.set(f.id, f.options)
      } else requireValue(f.options === undefined || (list(f.options, 0)), `Remove choices from ${f.name}.`)
    }
    requireValue(list(m.rules, 150) && m.rules.length, 'Provide one default rule and up to 149 overrides.')
    const seen = new Set()
    for (const [i, r] of m.rules.entries()) {
      requireValue(keys(r, ['subtype', 'material', 'grade', 'charges']) && record(r.charges), 'Provide a valid pricing rule.')
      const title = i ? `override ${i}` : 'the default rule'
      checkScope(r, title)
      requireValue(r.grade === '' || library.get(r.material)?.grades.includes(r.grade), `Choose a valid thickness or grade for ${title}.`)
      requireValue(i === 0 ? !r.subtype && !r.material : !!(r.subtype || r.material), `Choose a price scope for ${title}.`)
      const key = JSON.stringify([r.subtype || '', r.material || '', r.grade])
      requireValue(!seen.has(key), 'Two pricing rules target the same options. Combine their charges into one rule.')
      seen.add(key)
      for (const [k, c] of Object.entries(r.charges)) checkCharge(k, c, sources)
    }
  }
}

function checkChoices(method, materials, input) {
  requireValue(method.active, 'This decoration is disabled. Enable it to test a price.')
  const choices = choicesFor(method, materials, input)
  if (method.subtypes.length || input.subtype) requireValue(choices.subtypes.some(s => s.id === input.subtype), 'Choose an active subtype.')
  if (method.materials.length || input.material) requireValue(choices.material, 'Choose an available material for this subtype.')
  if (choices.material?.grades.length || input.grade) requireValue(choices.material?.grades.includes(input.grade), `Choose a valid ${choices.material?.gradeLabel || 'material grade'}.`)
  if (input.customerSupplied !== undefined) requireValue(bool(input.customerSupplied) && (!input.customerSupplied || method.allowCustomer), 'Check the material source.')
  const answers = input.answers ?? {}
  requireValue(keys(answers, choices.fields.map(f => f.id)), 'A selected custom option no longer applies.')
  for (const f of choices.fields) {
    const value = answers[f.id]
    if (!f.required && (value == null || value === '')) continue
    let ok
    switch (f.type) {
      case 'select': ok = f.options.includes(value); break
      case 'multi': ok = list(value, 60) && (!f.required || value.length) && value.every(x => f.options.includes(x)) && unique(value); break
      case 'number': ok = number(value); break
      case 'checkbox': ok = bool(value) && (!f.required || value); break
      default: ok = typeof value === 'string' && !!value.trim() && value.length <= (f.type === 'textarea' ? 2000 : 200)
    }
    requireValue(ok, `Enter a valid value for ${f.name}.`)
  }
}

function dimensions(config, input, needed, title) {
  if (config.mode === 'none' && !needed) return null
  const chosen = input?.preset
  const preset = config.presets.find(p => p.name === chosen)
  if (chosen || config.mode === 'presets') requireValue(preset && ['presets', 'both'].includes(config.mode), `Select a ${title} preset.`)
  if (preset && !needed && preset.width == null) return null
  const { width, height } = preset || input || {}
  const unit = preset ? config.unit : input?.unit
  requireValue(number(width) && width > 0 && number(height) && height > 0 && typeof unit === 'string' && Object.hasOwn(UNITS, unit),
    `Enter positive ${title} dimensions and a unit.`)
  return { width, height, unit }
}

// Always convert both lengths before pricing. A 1-inch square is 645.16 mm², not 25.4.
function area(size, target) {
  const ratio = UNITS[size.unit] / UNITS[target]
  return Number((size.width * size.height * ratio * ratio).toPrecision(14))
}
const count = (v, name) => {
  requireValue(Number.isInteger(v) && v > 0 && v <= 1e6, `Enter a positive whole number for ${name}.`)
  return v
}

function matrixPrice(matrix, charge, choice, qty) {
  const bands = quantityBands(matrix.rows)
  const row = bands ? bands.findIndex(b => qty >= b.min && (b.max === null || qty <= b.max))
    : matrix.rows.length === 1 ? 0 : matrix.rows.indexOf(choice?.row)
  requireValue(row >= 0, bands ? `No quantity band for ${qty} in ${matrix.name}.` : `Choose a row in ${matrix.name}.`)
  const col = charge.column || choice?.column || (matrix.cols.length === 1 ? matrix.cols[0] : '')
  requireValue(matrix.cols.includes(col), `Choose a column in ${matrix.name}.`)
  const found = lookupPrice(matrix, { row, col, qty })
  requireValue(found, `No price for ${matrix.rows[row]} / ${col} in ${matrix.name}.`)
  return { amount: found.amount, detail: `${matrix.name} · ${found.row} / ${col} · ${matrix.unit === 'piece' ? `${qty} pieces` : 'flat'}` }
}

/** Preview is deliberately read-only. Price book rates, currency and matrix cells always
 * come from the authorized shop. The client supplies only its draft rules and sample inputs. */
export function testPrice(method, materials, input, sources) {
  validateCatalog({ methods: [method], materials }, sources)
  requireValue(record(input), 'Provide sample inputs.')
  checkChoices(method, materials, input)
  const { charges, origins } = effectiveCharges(method, input)
  const service = charges.base?.source === 'book' ? sources.book.services[charges.base.service] : null
  const needs = pricingInputs(charges, service)
  const garment = method.product.mode === 'apparel'
  if (garment) requireValue(keys(input.grid, SIZES) && Object.values(input.grid).every(v => Number.isInteger(v) && v >= 0), 'Check the size quantities.')
  const qty = count(garment ? sizeTotal(input.grid) : input.qty, 'quantity')
  const supplied = input.customerSupplied === true
  const size = dimensions(method.size, input.size, needs.area, 'decoration')
  const product = dimensions(method.product, input.product, needs.productArea && !supplied, 'product')
  if (needs.time) requireValue(number(input.minutes) && input.minutes > 0, 'Enter the estimated machine time in minutes.')
  if (needs.colors) count(input.colors, 'ink colors')
  if (needs.stitches) count(input.stitches, 'stitches')
  const designs = needs.designs ? count(input.designs ?? 1, 'designs') : 1
  const digits = moneyDigits(), round = n => roundMoney(n, digits)
  const lines = []
  let total = 0, bookSetup = null
  const add = (key, amount, detail, label = COMPONENTS[key].label) => {
    requireValue(Number.isFinite(amount) && Math.abs(amount) <= 1e12 && Math.abs(amount + total) <= 1e12, 'The sample total is too large. Check the rates and dimensions.')
    const source = scopeName(origins[key] || origins.base, method, materials)
    lines.push({ key, label, detail, source, amount: round(amount) })
    total = round(total + round(amount))
  }
  if (garment && !supplied) {
    const upcharge = Object.entries(input.grid).reduce((sum, [size, n]) => sum + n * upchargeFor(size, sources.upcharges), 0)
    if (upcharge) add('base', upcharge, 'Existing per-size garment upcharges', 'Extended-size garment upcharges')
  }
  for (const [key, { bases }] of Object.entries(COMPONENTS)) {
    const c = charges[key]
    if (key === 'setup' && c === undefined && bookSetup) {
      const n = service.setup.per === 'color' ? bookSetup.qty : designs
      add(key, n * bookSetup.unitPrice, `${n} × ${bookSetup.unitPrice}`, bookSetup.label)
    }
    if (!c || (key === 'material' && supplied)) continue
    if (c.source === 'book') {
      const units = { colors: input.colors, stitches: input.stitches, area: size && area(size, 'in'), flat: service.setup?.per === 'color' ? input.colors : 1 }[service.axis]
      const priced = quoteService({ book: sources.book, service: c.service, qty, units })
      add(key, priced.perPiece * qty, `${c.service} · ${qty} × ${priced.perPiece}${priced.fromMatrix ? ' · grid' : ''}`)
      bookSetup = priced.setup
    } else if (c.source === 'matrix') {
      const hit = matrixPrice(sources.matrix(c.id), c, input.matrix?.[key], qty)
      add(key, hit.amount, hit.detail)
    } else if (key === 'discount') {
      if (qty >= c.from) add(key, -total * c.rate / 100, `${c.rate}% at ${c.from}+ pieces`)
    } else if (key === 'minimum') {
      if (round(c.rate) > total) add(key, c.rate - total, `Raised to ${c.rate}`, 'Minimum adjustment')
    } else {
      let units
      if (key === 'time') units = input.minutes * (needs.time === 'each' ? qty : 1) / (c.basis.startsWith('hour') ? 60 : 1)
      else if (Object.hasOwn(UNITS, c.basis)) units = area(key === 'material' ? product : size, c.basis) * qty
      else units = { piece: qty, batch: 1, design: designs, color: input.colors * qty, stitches: input.stitches / 1000 * qty }[c.basis]
      add(key, units * c.rate, `${Number(units.toPrecision(9))} × ${c.rate} · ${bases[c.basis]}`)
    }
  }
  requireValue(lines.some(l => !['discount', 'minimum'].includes(l.key)), 'Set a price for this combination before using it.')
  return { qty, lines, total, perPiece: round(total / qty), materialExcluded: supplied && !!charges.material }
}
