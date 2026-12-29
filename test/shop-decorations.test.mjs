import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.PSC_DB = join(mkdtempSync(join(tmpdir(), 'psc-shop-deco-')), 'printshop.db')
const { decorationPicker } = await import('../lib/decorations.mjs')

test('a new shop is offered its own decorations and subtypes, and not the old stock ones', () => {
  assert.deepEqual(decorationPicker().map((d) => [d.name, d.subtypes.map((s) => s.name)]), [
    ['DTF Print', ['With heat transfer', 'Without heat transfer']],
    ['Laser', ['CO2', 'Fiber', 'UV laser']],
    ['UV Printing', []],
    ['UV DTF', []],
    ['Digital Printing', ['Paper', 'Vinyl', 'Topboard']],
    ['Sublimation', []],
  ])
})

test('a price-matrix subtype carries its linked grid in the picker; a missing one reads as no matrix', async () => {
  const { createMatrix } = await import('../lib/matrices.mjs')
  const { getDb } = await import('../lib/db.mjs')
  const mx = createMatrix({ name: 'DTF Transfers', unit: 'piece', rows: ['1–11', '12+'], cols: ['4 inch', '12 inch'], cells: [[3.25, 6], [2.75, 5]] })
  const method = {
    id: 'dtfmethod', name: 'DTF Print', description: '', active: true, allowCustomer: true,
    subtypes: [
      { id: 'press', name: 'With heat transfer', active: true, sizes: [], pricing: 'matrix', matrixId: mx.id },
      { id: 'gang', name: 'Without heat transfer', active: true, sizes: [{ name: '22 x 24 sheet', price: 18, setup: null }], pricing: 'sheet', matrixId: null },
    ],
    materials: [], fields: [],
    product: { mode: 'none', unit: 'mm', presets: [] }, size: { mode: 'none', unit: 'mm', presets: [] },
    rules: [{ subtype: '', material: '', grade: '', charges: {} }],
  }
  getDb().prepare(`INSERT INTO decoration_catalog(id,revision,config) VALUES(1,1,?)
    ON CONFLICT(id) DO UPDATE SET revision=1, config=excluded.config`)
    .run(JSON.stringify({ methods: [method], materials: [], order: ['dtfmethod'] }))

  const picked = decorationPicker().find((d) => d.id === 'dtfmethod')
  const [press, gang] = picked.subtypes
  assert.equal(press.pricing, 'matrix')
  assert.deepEqual(press.sizes, [], 'a matrix subtype offers no size rows of its own')
  assert.equal(press.matrix.name, 'DTF Transfers')
  assert.deepEqual(press.matrix.cols, ['4 inch', '12 inch'])
  assert.deepEqual(press.matrix.cells, [[3.25, 6], [2.75, 5]], 'cells ride along so a quote screen can price without a second fetch')
  assert.equal(gang.pricing, 'sheet')
  assert.deepEqual(gang.sizes, [{ name: '22 x 24 sheet', price: 18, setup: null }])

  // The linked matrix is deleted: the subtype must read as unpriced-by-matrix, never crash the picker.
  const { deleteMatrix } = await import('../lib/matrices.mjs')
  deleteMatrix(mx.id)
  const orphaned = decorationPicker().find((d) => d.id === 'dtfmethod').subtypes[0]
  assert.equal(orphaned.pricing, 'matrix')
  assert.equal(orphaned.matrix, null)
})
