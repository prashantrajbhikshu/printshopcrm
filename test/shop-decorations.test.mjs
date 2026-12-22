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
