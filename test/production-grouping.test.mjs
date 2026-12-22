import test from 'node:test'
import assert from 'node:assert/strict'

test('active jobs group by decoration and sub-type, with or without tasks', async () => {
  process.env.PSC_DB = ':memory:'
  const { run, getDb } = await import('../lib/db.mjs')
  const { initSuppliers } = await import('../lib/suppliers.mjs')
  initSuppliers(getDb())
  const p = await import('../lib/production.mjs')
  const add = (id, decoration, subtype, extra = '', status = 'active') =>
    run(
      "INSERT INTO jobs(id,contact_id,job_number,title,decoration,decoration_subtype,decorations,stage,status) VALUES(?,901,?,?,?,?,?,'production',?)",
      id, `G-${id}`, `Job ${id}`, decoration, subtype, extra, status
    )
  run("INSERT INTO contacts(id,name) VALUES(901,'Grouping shop')")
  add(901, 'Zz Print', 'Plastisol', JSON.stringify([{ decoration: 'Zz Stitch', subtype: 'Cap', qty: 12 }]))
  add(902, 'zz print', '')
  add(903, 'Zz Print', 'Discharge', '', 'complete')
  const mine = p.productionByDecoration().groups.filter((g) => g.decoration.toLowerCase().startsWith('zz'))
  assert.deepEqual(
    mine.map((g) => [g.decoration, g.subtypes.map((s) => [s.subtype, s.jobs.map((j) => j.job_id)])]),
    [
      ['Zz Print', [['Plastisol', [901]], ['', [902]]]],
      ['Zz Stitch', [['Cap', [901]]]]
    ]
  )
  assert.equal(mine[1].subtypes[0].jobs[0].qty, 12)
  assert.equal(mine[0].subtypes[0].jobs[0].task, null)
  assert.equal(p.productionByDecoration({ department: 'Nowhere' }).job_count, 0)
})

