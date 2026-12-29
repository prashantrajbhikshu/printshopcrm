import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveBook, quoteService } from '../lib/pricebook.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'psc-decorations-'))
process.env.PSC_DB = join(tmp, 'shop.db')
const { newMethod, newRule, choicesFor, cleanSelection } = await import('../public/js/shared/decorations.js')
const { validateCatalog, testPrice } = await import('../lib/decoration-pricing.mjs')
const { getDb } = await import('../lib/db.mjs')
after(() => { getDb().close(); rmSync(tmp, { recursive: true, force: true }) })

const rate = (rate, basis = 'piece') => ({ source: 'rate', rate, basis })
const stock = { book: resolveBook('{}'), matrix: () => null }
const materials = [
  { id: 'sheet', name: 'Board', active: true, gradeLabel: 'Thickness', grades: ['2 mm', '3 mm'] },
  { id: 'silk', name: 'Silk', active: true, gradeLabel: 'GSM', grades: [] },
]
function example() {
  const m = newMethod('foil', 'Foil stamping')
  m.subtypes = [{ id: 'hot', name: 'Hot', active: true }, { id: 'cold', name: 'Cold', active: true }]
  m.materials = [{ id: 'sheet', subtypes: ['hot'] }, { id: 'silk', subtypes: ['cold'] }]
  m.size.mode = 'custom'
  m.rules = [
    newRule({ base: rate(20), time: rate(25, 'minBatch'), material: rate(30), setup: rate(150, 'design'), minimum: rate(500, 'batch') }),
    { ...newRule({ area: rate(0.3, 'cm') }), subtype: 'hot' },
    { ...newRule({ area: rate(0.4, 'cm') }), material: 'sheet' },
    { ...newRule({ area: rate(0.5, 'cm') }), subtype: 'hot', material: 'sheet', grade: '3 mm' },
  ]
  return m
}
const sample = { subtype: 'hot', material: 'sheet', grade: '3 mm', qty: 10, minutes: 12, designs: 1, size: { width: 100, height: 50, unit: 'mm' } }
const calculate = (method, input = {}, sources = stock) => testPrice(method, materials, { ...sample, ...input }, sources)

test('a combination price inherits individual components, converts units and never bills supplied materials', () => {
  const m = example()
  const result = calculate(m)
  assert.deepEqual(result.lines.map(l => l.amount), [200, 250, 300, 300, 150])
  assert.equal(result.total, 1200)
  assert.equal(result.perPiece, 120)
  assert.equal(calculate(m, { customerSupplied: true }).total, 900)
  assert.equal(calculate(m, { grade: '2 mm' }).total, 1150)
  assert.equal(calculate(m, { size: { width: 10, height: 5, unit: 'cm' } }).total, 1200)
  assert.equal(calculate(m, { qty: 1, minutes: 1 }).total, 500)
  assert.equal(calculate(m, { designs: 2 }).total, 1350)
  // Off is not the same as inheriting a rate. Neither is an explicit zero.
  m.rules[3].charges.time = null
  m.rules[3].charges.material = rate(0)
  assert.equal(calculate(m).total, 600)
})

test('size presets and custom dimensions are independently selected and normalized', () => {
  const m = newMethod('label', 'Labels')
  m.size = { mode: 'presets', unit: 'cm', presets: [{ name: 'Small', width: 2, height: 3 }] }
  m.rules = [newRule({ area: rate(2, 'cm') })]
  const input = { subtype: '', material: '', grade: '', qty: 2 }
  assert.equal(calculate(m, { ...input, size: { preset: 'Small' } }).total, 24)
  assert.throws(() => calculate(m, { ...input, size: { width: 2, height: 3, unit: 'cm' } }), /preset/i)
  m.size.mode = 'both'
  assert.equal(calculate(m, { ...input, size: { width: 20, height: 30, unit: 'mm' } }).total, 24)
})

test('time per piece, area of product vs design, discounts, presets and garment sizes use the right quantity', () => {
  const m = example()
  m.size = { mode: 'both', unit: 'in', presets: [{ name: 'Small', width: 6, height: 12 }] }
  m.product.mode = 'custom'
  m.rules = [newRule({ area: rate(10, 'ft'), time: rate(60, 'hourPiece'), material: rate(2, 'in'), discount: { ...rate(10, 'percent'), from: 10 } })]
  const data = { size: { preset: 'Small' }, product: { width: 2.54, height: 5.08, unit: 'cm' }, minutes: 3 }
  assert.equal(calculate(m, data).total, 108) // (5 + 3 + 4) x 10, less 10%
  assert.equal(calculate(m, { ...data, qty: 9 }).total, 108)
  m.product.mode = 'apparel'
  m.rules = [newRule({ base: rate(5) })]
  assert.equal(calculate(m, { ...data, grid: { S: 2, '2XL': 3 } }).total, 31)
  assert.equal(calculate(m, { ...data, grid: { S: 2, '2XL': 3 }, customerSupplied: true }).total, 25)
  assert.throws(() => calculate(m, { ...data, grid: { S: -2 } }), /size|quantity/i)
})

test('switching subtype discards stale material, grade and conditional answers; the server rejects mismatched combinations', () => {
  const m = example()
  m.fields = [
    { id: 'color', name: 'Foil color', type: 'select', options: ['Gold', 'Silver'], subtype: 'hot', required: true },
    { id: 'finish', name: 'Finish', type: 'text', required: true, depends: 'color', equals: 'Gold' },
  ]
  const input = { ...sample, answers: { color: 'Gold', finish: 'Matte' } }
  assert.equal(choicesFor(m, materials, input).fields.length, 2)
  assert.equal(calculate(m, input).total, 1200)
  assert.throws(() => calculate(m), /foil color/i)
  assert.throws(() => calculate(m, { answers: { color: 'Gold' } }), /finish/i)
  assert.throws(() => calculate(m, { answers: { color: 'Brass' } }), /foil color/i)
  input.subtype = 'cold'
  assert.throws(() => calculate(m, input), /material/i)
  cleanSelection(m, materials, input)
  assert.deepEqual(choicesFor(m, materials, input).materials.map(x => x.id), ['silk'])
  assert.ok(!input.material && !input.grade)
  assert.deepEqual(input.answers, {})
  m.subtypes[1].active = false
  assert.throws(() => calculate(m, { subtype: 'cold', material: 'silk', grade: '' }), /subtype/i)
  m.active = false
  assert.throws(() => calculate(m), /disabled/i)
})

test('price book references use real bands, explicit cells and setup, without double charging a setup override', () => {
  const book = resolveBook({ matrices: { 'Screen Print': { '24|2': 9 } } })
  const sources = { ...stock, book }
  const m = newMethod('film', 'Two-color transfer')
  m.rules = [newRule({ base: { source: 'book', service: 'Screen Print' } })]
  const input = { qty: 24, colors: 2 }
  assert.equal(testPrice(m, [], input, sources).total, quoteService({ book, service: 'Screen Print', qty: 24, units: 2 }).subtotal)
  m.rules[0].charges.setup = rate(50, 'batch')
  assert.equal(testPrice(m, [], input, sources).total, 266)
  m.rules[0].charges.setup = null
  assert.equal(testPrice(m, [], input, sources).total, 216)
  m.rules[0].charges.base.service = 'Unknown'
  assert.throws(() => testPrice(m, [], input, sources), /price book/i)
  const flat = resolveBook(JSON.stringify({ services: { 'Color setup': { axis: 'flat', base: 10, setup: { fee: 3, label: 'Screen', per: 'color' } } } }))
  const colorMethod = newMethod('color-run', 'Color run')
  colorMethod.rules = [newRule({ base: { source: 'book', service: 'Color setup' } })]
  const colorSources = { ...stock, book: flat }
  assert.throws(() => testPrice(colorMethod, [], { qty: 2 }, colorSources), /ink colors/i)
  assert.equal(testPrice(colorMethod, [], { qty: 2, colors: 4 }, colorSources).total,
    quoteService({ book: flat, service: 'Color setup', qty: 2, units: 4 }).subtotal)
})

test('linked matrices respect quantity gaps, blanks, explicit zero and flat fees rather than silently using another cell', () => {
  const sheet = { id: 91, name: 'Specials', unit: 'piece', rows: ['1–9', '12+'], cols: ['A', 'B'], cells: [[0, 3], [12, null]] }
  const sources = { ...stock, matrix: id => id === 91 ? sheet : null }
  const m = newMethod('pack', 'Packing')
  const binding = { source: 'matrix', id: 91, column: 'A', unit: 'piece' }
  m.rules = [newRule({ base: binding })]
  const preview = qty => testPrice(m, [], { qty }, sources)
  assert.equal(preview(12).total, 144)
  assert.equal(preview(2).total, 0)
  assert.throws(() => preview(10), /band|row/i)
  binding.column = 'B'
  assert.throws(() => preview(12), /price/i)
  sheet.unit = 'flat'
  assert.throws(() => preview(2), /unit/i)
  binding.unit = 'flat'
  assert.equal(preview(2).total, 3)
  binding.id = 80
  assert.throws(() => preview(2), /matrix/i)
})

test('malformed profiles, duplicate scopes, wrong units and invalid numeric inputs fail closed', () => {
  const valid = m => validateCatalog({ methods: [m], materials }, stock)
  assert.doesNotThrow(() => valid(example()))
  for (const mutate of [
    m => { m.rules[0].charges.time.rate = -2 }, m => { m.rules[0].charges.minimum.rate = null },
    m => { m.rules[0].charges.base.rate = '7' }, m => { m.rules[0].charges.time.basis = 'invalid' },
    m => { m.materials[0].id = 'foreign' }, m => { m.rules.push(m.rules[1]) },
    m => { m.subtypes[0].name = ' COLD ' }, m => { m.rules[3].grade = 'absent' },
    m => { m.rules[3].subtype = 'cold' }, m => { m.rules[0].charges.bad = rate(23) },
  ]) {
    const m = example(); mutate(m)
    assert.throws(() => valid(m), e => e.status === 400)
  }
  for (const input of [{ qty: 0 }, { qty: 0.2 }, { minutes: Infinity }, { size: { width: 1, height: 2, unit: 'acres' } }, { grade: '5 mm' }]) {
    assert.throws(() => calculate(example(), input), e => e.status === 400)
  }
})

test('a subtype carries its own sizes, each with a unit price and an optional one-time setup', async () => {
  const { priceDecoration, findSize, sizeOptions, newSubtype, newSizeRow } = await import('../public/js/shared/decorations.js')
  const m = newMethod('emb', 'Embroidery')
  m.subtypes = [newSubtype('abc1', 'ABC1'), newSubtype('abc2', 'ABC2')]
  m.subtypes[0].sizes = [newSizeRow('4 inch', 2.5, 60), newSizeRow('12 inch', 4, 60)]
  m.subtypes[1].sizes = [newSizeRow('Standard', 6, null)]
  // The two subtypes price independently — that is the point of the level.
  assert.equal(priceDecoration(m, 'abc1', '4 inch', 48).total, 180)   // 48 × 2.50 + 60
  assert.equal(priceDecoration(m, 'abc1', '12 inch', 10).total, 100)  // 10 × 4.00 + 60
  assert.equal(priceDecoration(m, 'abc2', 'Standard', 10).total, 60)  // no setup fee
  // perPiece is the sheet's number and never swallows the one-time fee.
  const r = priceDecoration(m, 'abc1', '4 inch', 48)
  assert.equal(r.perPiece, 2.5)
  assert.equal(r.label, 'ABC1 · 4 inch')
  // A name the subtype does not have IS a custom size — priced from the line, and flagged.
  const custom = priceDecoration(m, 'abc1', '7.5 inch', 48, { customPrice: 3.25 })
  assert.equal(custom.custom, true)
  assert.equal(custom.unit, 3.25)
  assert.equal(custom.total, 156)
  assert.equal(findSize(m.subtypes[0], '4 INCH').price, 2.5, 'size names match case- and space-insensitively')
  assert.equal(findSize(m.subtypes[0], '7.5 inch'), null)
  // An empty box is "no price", not a free decoration.
  assert.throws(() => priceDecoration(m, 'abc1', '7.5 inch', 48), e => e.status === 400)
  // A saved size always prices from the sheet; a blank custom price cannot override it.
  assert.equal(priceDecoration(m, 'abc1', '4 inch', 48, { customPrice: '' }).unit, 2.5)
  // The picker offers the saved sizes plus whatever the line already uses.
  assert.deepEqual(sizeOptions(m, 'abc1', ['7.5 inch']), ['4 inch', '12 inch', '7.5 inch'])
})

test('size rows are validated: a real price, an optional fee, unique names', () => {
  const valid = m => validateCatalog({ methods: [m], materials: [] }, stock)
  const withSizes = (sizes) => {
    const m = newMethod('emb', 'Embroidery')
    m.subtypes = [{ id: 'abc1', name: 'ABC1', active: true, sizes }]
    return m
  }
  assert.doesNotThrow(() => valid(withSizes([{ name: '4 inch', price: 2.5, setup: 60 }, { name: '12 inch', price: 4, setup: null }])))
  // A subtype with no sizes yet is legal — a shop adds the level before it prices it.
  assert.doesNotThrow(() => valid(withSizes([])))
  for (const bad of [
    [{ name: '', price: 1, setup: null }],                 // unnamed size
    [{ name: '4 inch', price: '2.50', setup: null }],      // a string price multiplies into NaN
    [{ name: '4 inch', price: -1, setup: null }],          // negative money
    [{ name: '4 inch', price: 1, setup: -5 }],             // negative setup
    [{ name: '4 inch', price: 1, setup: 'x' }],            // a non-number fee
    [{ name: '4 inch', price: 1, setup: null }, { name: ' 4 INCH ', price: 2, setup: null }], // duplicates
  ]) assert.throws(() => valid(withSizes(bad)), e => e.status === 400, JSON.stringify(bad))
})

test('a subtype can be sold per sheet or from a price matrix instead of per piece', async () => {
  const { priceDecoration, sizeOptions, pricingModeOf, newSubtype } = await import('../public/js/shared/decorations.js')
  assert.equal(newSubtype('x', 'X').pricing, 'item', 'new subtypes start per item')
  assert.equal(pricingModeOf({}), 'item', 'a subtype written before modes existed is per piece')
  assert.equal(pricingModeOf({ pricing: 'bogus' }), 'item')

  const m = newMethod('dtf', 'DTF Print')
  m.subtypes = [
    { id: 'gang', name: 'Gang sheet', active: true, pricing: 'sheet', matrixId: null,
      sizes: [{ name: '22 x 24 sheet', price: 18, setup: 25 }, { name: '12 x 18 sheet', price: 9, setup: null }] },
    { id: 'press', name: 'With heat transfer', active: true, pricing: 'matrix', matrixId: 7, sizes: [] },
  ]
  // Per sheet: the quantity IS the sheet count, and a saved setup still rides along once.
  const sheet = priceDecoration(m, 'gang', '22 x 24 sheet', 3)
  assert.equal(sheet.billing, 'sheet')
  assert.equal(sheet.unit, 18)
  assert.equal(sheet.total, 79) // 3 × 18 + 25 setup
  assert.equal(priceDecoration(m, 'gang', '12 x 18 sheet', 2).total, 18)
  assert.deepEqual(sizeOptions(m, 'gang'), ['22 x 24 sheet', '12 x 18 sheet'])

  // Price matrix: the column is the "size", the quantity picks the band, the cell is the price.
  const grid = { id: 7, name: 'DTF Transfers', unit: 'piece', rows: ['1–11', '12+'], cols: ['4 inch', '12 inch'], cells: [[3.25, 6], [2.75, null]] }
  m.subtypes[1].matrix = grid
  assert.deepEqual(sizeOptions(m, 'press'), ['4 inch', '12 inch'], 'matrix columns replace the size rows')
  const low = priceDecoration(m, 'press', '12 inch', 10)
  assert.equal(low.unit, 6)
  assert.equal(low.total, 60)
  assert.deepEqual(low.matrix, { id: 7, name: 'DTF Transfers', row: '1–11', col: '12 inch', unit: 'piece' })
  assert.equal(priceDecoration(m, 'press', '4 INCH', 24).total, 66) // case-insensitive column, 12+ band
  assert.throws(() => priceDecoration(m, 'press', '12 inch', 24), /no price/i)   // blank cell refuses, never $0
  assert.throws(() => priceDecoration(m, 'press', '8 inch', 10), /choose/i)      // a column that is not in the grid
  // The same subtype priced through an explicitly passed grid (the preview's shape).
  const bare = newMethod('dtf2', 'DTF Print')
  bare.subtypes = [{ id: 'press', name: 'With heat transfer', active: true, pricing: 'matrix', matrixId: 7, sizes: [] }]
  assert.equal(priceDecoration(bare, 'press', '4 inch', 10, { matrix: grid }).total, 32.5)
  assert.throws(() => priceDecoration(bare, 'press', '4 inch', 10), /not loaded/i)

  // A flat matrix cell bills once whatever the quantity, and a quantity in no band refuses.
  const gap = { id: 8, name: 'Gapped', unit: 'piece', rows: ['1–9', '12+'], cols: ['A'], cells: [[2], [1]] }
  assert.throws(() => priceDecoration(m, 'press', 'A', 10, { matrix: gap }), /band/i)
  const flat = { ...gap, name: 'Flat sheet', unit: 'flat', rows: ['1+'], cells: [[40]] }
  const flatHit = priceDecoration(m, 'press', 'A', 500, { matrix: flat })
  assert.equal(flatHit.billing, 'flat')
  assert.equal(flatHit.total, 40)
})

test('catalog validation enforces the pricing mode and its matrix link', () => {
  const grid = { id: 7, name: 'DTF Transfers', unit: 'piece', rows: ['1–11'], cols: ['4 inch'], cells: [[3]] }
  const sources = { ...stock, matrix: (id) => (id === 7 ? grid : null) }
  const withMode = (sub) => {
    const m = newMethod('dtf', 'DTF Print')
    m.subtypes = [sub]
    return m
  }
  const valid = (m) => validateCatalog({ methods: [m], materials: [] }, sources)
  assert.doesNotThrow(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [], pricing: 'matrix', matrixId: 7 })))
  assert.doesNotThrow(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [{ name: '22 x 24', price: 18, setup: null }], pricing: 'sheet', matrixId: null })))
  assert.throws(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [], pricing: 'matrix', matrixId: null })), /choose the price matrix/i)
  assert.throws(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [], pricing: 'matrix', matrixId: 99 })), /unavailable/i)
  assert.throws(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [], pricing: 'matrix', matrixId: '7' })), /valid price matrix/i)
  assert.throws(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [], pricing: 'bogus', matrixId: null })), /priced/i)
  // A link left behind after switching back to per-item is inert, not a save-blocking error.
  assert.doesNotThrow(() => valid(withMode({ id: 'a', name: 'A', active: true, sizes: [], pricing: 'item', matrixId: 99 })))
})
