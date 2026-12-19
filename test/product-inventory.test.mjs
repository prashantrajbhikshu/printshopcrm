import test from 'node:test'
import assert from 'node:assert/strict'

process.env.PSC_DB = ':memory:'
const db = await import('../lib/db.mjs')
const { initSuppliers } = await import('../lib/suppliers.mjs')
const inventory = await import('../lib/product-inventory.mjs')
const { lineAmount } = await import('../public/js/shared/pricing.js')
initSuppliers(db.getDb())

let productSeq = 0
function product({ cost = 4, price = 12, stock = 20, name = 'Catalog tee' } = {}) {
  const n = ++productSeq
  const id = Number(db.run(`INSERT INTO garments (sku,brand,style,name,cost,selling_price,type,supplier,stock,updated_at)
    VALUES (?,?,?,?,?,?,'tee','shop',?,?)`, `TEST-${n}`, 'Fixture', `P${n}`, name, cost, price, stock, db.now()).lastInsertRowid)
  return db.get('SELECT * FROM garments WHERE id=?', id)
}

test('product snapshots are stable until a deliberate price or full refresh', () => {
  const g = product()
  const selected = inventory.priceProductLines([{ product_id: g.id, description: 'Fixture tee', sizes: { S: 2, M: 3 }, unit_price: 0, decoration_price: 1.5, decoration_flat: 4 }])
  assert.equal(selected[0].unit_price, 12)
  assert.equal(selected[0].product_cost, 4)
  assert.equal(selected[0].product_snapshot.selling_price, 12)
  assert.ok(selected[0].product_line_key)
  const key = selected[0].product_line_key

  db.run('UPDATE garments SET cost=88,selling_price=99,name=? WHERE id=?', 'New catalog name', g.id)
  const stable = inventory.priceProductLines(selected, selected)
  assert.equal(stable[0].unit_price, 12, 'a re-save does not use today’s price')
  assert.equal(stable[0].product_cost, 4, 'a re-save does not use today’s cost')
  assert.equal(stable[0].product_snapshot.name, 'Catalog tee')
  assert.equal(stable[0].product_line_key, key)

  const applied = inventory.priceProductLines([{ ...stable[0], apply_product_price: true }], stable)
  assert.equal(applied[0].unit_price, 99, 'the explicit action uses the current catalog price')
  assert.equal(applied[0].product_snapshot.selling_price, 99)
  assert.equal(applied[0].product_snapshot.cost, 4, 'price-only apply retains historical cost')
  assert.equal(applied[0].product_snapshot.name, 'Catalog tee')
  assert.equal(applied[0].product_line_key, key)

  const manual = inventory.priceProductLines([{ ...stable[0], unit_price: 17, price_source: 'manual' }], stable)
  assert.equal(manual[0].unit_price, 17)
  assert.equal(manual[0].product_snapshot.selling_price, 12)
  const refreshed = inventory.priceProductLines([{ ...stable[0], refresh_product_price: true }], stable)
  assert.equal(refreshed[0].unit_price, 99)
  assert.equal(refreshed[0].product_cost, 88)
  assert.equal(refreshed[0].product_snapshot.name, 'New catalog name')

  const manualNew = inventory.priceProductLines([{ product_id: g.id, sizes: { M: 1 }, unit_price: 20 }])
  assert.equal(manualNew[0].unit_price, 20, 'selecting a product never overwrites an existing manual rate')
  assert.equal(manualNew[0].price_source, 'manual')
  assert.notEqual(manualNew[0].product_line_key, key, 'a new association cannot reuse a client/old line key')
})

test('garment, decoration-location and setup charges keep their own saved rates', () => {
  const g = product({ price: 12 })
  const locations = [
    { location: 'Front', method: 'Screen Print', unit: 'piece', price: 2 },
    { location: 'Screen setup', method: 'Screen Print', unit: 'flat', price: 25 },
  ]
  const panel = (garmentPrice) => ({ version: 1, customer_supplied: false, garment_price: garmentPrice, notes: '', locations })
  const manual = inventory.priceProductLines([{ product_id: g.id, sizes: { M: 5 }, decoration_pricing: panel(10) }])
  assert.equal(manual[0].decoration_pricing.garment_price, 10, 'an existing garment rate is not overwritten')
  assert.equal(lineAmount(manual[0], {}), 85, '5 × (10 garment + 2 decoration) + 25 setup')

  const filled = inventory.priceProductLines([{ product_id: g.id, sizes: { M: 5 }, decoration_pricing: panel(0) }])
  assert.equal(filled[0].decoration_pricing.garment_price, 12, 'only the unpriced garment component is filled')
  assert.deepEqual(filled[0].decoration_pricing.locations, locations)
  assert.equal(lineAmount(filled[0], {}), 95, '5 × (12 garment + 2 decoration) + 25 setup')

  const supplied = inventory.priceProductLines([{ product_id: g.id, sizes: { M: 5 }, decoration_pricing: { ...panel(0), customer_supplied: true } }])
  assert.equal(supplied[0].decoration_pricing.garment_price, 0, 'product selection preserves the explicit customer-supplied zero rate')
  assert.equal(supplied[0].price_source, 'manual')
  assert.equal(lineAmount(supplied[0], {}), 35, 'decoration remains separate: 5 × 2 + 25 setup')
  assert.throws(() => inventory.priceProductLines([{ product_id: g.id, sizes: { M: 1 }, unit_price: -2, price_source: 'manual' }]), /Product price/)
  assert.throws(() => inventory.priceProductLines([{ product_id: g.id, sizes: { M: 1 }, unit_price: 'not-money', price_source: 'manual' }]), /Product price/)
})

test('a saved snapshot survives catalog deletion but a new selection or refresh does not invent one', () => {
  const g = product({ name: 'Historical tee' })
  const saved = inventory.priceProductLines([{ product_id: g.id, sizes: { M: 2 }, unit_price: 0 }])
  db.run('DELETE FROM garments WHERE id=?', g.id)
  const retained = inventory.priceProductLines(saved, saved)
  assert.equal(retained[0].product_snapshot.name, 'Historical tee')
  assert.equal(retained[0].unit_price, 12)
  assert.throws(() => inventory.priceProductLines([{ product_id: g.id, sizes: { M: 2 }, unit_price: 0 }]), /no longer exists/)
  assert.throws(() => inventory.priceProductLines([{ ...saved[0], apply_product_price: true }], saved), /no longer exists/)
})

test('legacy cover fields survive singular and bulk catalog projections', () => {
  const g = product({ name: 'Legacy picture tee' })
  db.run('UPDATE garments SET mockup_picture=?,mockup_picture_name=? WHERE id=?', 'legacy picture.png', 'legacy.png', g.id)
  const current = db.get('SELECT * FROM garments WHERE id=?', g.id)
  const singular = inventory.productView(current)
  assert.equal(singular.mockup_picture, 'legacy picture.png')
  assert.equal(singular.mockup_picture_url, '/uploads/legacy%20picture.png')
  assert.equal(singular.images.length, 1)
  const bulk = inventory.productViews([current])[0]
  assert.equal(bulk.mockup_picture, 'legacy picture.png')
  assert.equal(bulk.images.length, 1)
  const snapshot = inventory.productSnapshot(current)
  assert.equal(snapshot.mockup_picture, 'legacy picture.png')
  assert.equal(snapshot.product_images.length, 1)
})

test('stock reconciliation is per-size, idempotent, reversible and atomic', () => {
  const g = product({ stock: 10 })
  db.run("INSERT INTO contacts(id,name,created_at,updated_at) VALUES(1,'Stock fixture',?,?)", db.now(), db.now())
  const makeJob = (lines) => Number(db.run(`INSERT INTO jobs(contact_id,job_number,title,stage,status,sizes,line_sizes,created_at,updated_at)
    VALUES(1,?,'Stock job','complete','complete','{}',?,?,?)`, `JOB-T${productSeq}-${Math.random()}`, JSON.stringify(lines), db.now(), db.now()).lastInsertRowid)
  const jobId = makeJob([{ product_id: g.id, sizes: { S: 2, M: 3 } }])
  inventory.syncJobStock(jobId, { complete: true })
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', g.id).stock, 5)
  inventory.syncJobStock(jobId, { complete: true })
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', g.id).stock, 5, 'repeat completion adds no movement')

  db.run('UPDATE jobs SET line_sizes=? WHERE id=?', JSON.stringify([{ product_id: g.id, sizes: { S: 2, M: 5 } }]), jobId)
  inventory.syncJobStock(jobId, { complete: true })
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', g.id).stock, 3, 'only the two-piece increase is deducted')
  inventory.syncJobStock(jobId, { complete: false })
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', g.id).stock, 10, 'reopening returns the active seven')
  inventory.syncJobStock(jobId, { complete: true })
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', g.id).stock, 3)

  const atomicProduct = product({ stock: 8 })
  const atomicJob = makeJob([{ product_id: atomicProduct.id, sizes: { M: 2 } }, { product_id: 999999, sizes: { M: 1 } }])
  assert.throws(() => inventory.syncJobStock(atomicJob, { complete: true }), /no longer exists/)
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', atomicProduct.id).stock, 8, 'a later failure rolls back earlier deductions')
  assert.equal(db.get('SELECT COUNT(*) AS n FROM job_stock_allocations WHERE job_id=?', atomicJob).n, 0)
})

test('stock writes reject fractions and history limits are safe SQLite integers', () => {
  const g = product({ stock: 10 })
  assert.throws(() => inventory.changeProductStock(g.id, 1.5), /whole number/)
  assert.equal(db.get('SELECT stock FROM garments WHERE id=?', g.id).stock, 10, 'a rejected fraction writes nothing')
  inventory.changeProductStock(g.id, 2)
  inventory.changeProductStock(g.id, 3)
  assert.equal(inventory.stockMovementsForProduct(g.id, 0.9).length, 1)
  assert.equal(inventory.stockMovementsForProduct(g.id, 1.9).length, 1)
  assert.equal(inventory.stockMovementsForProduct(g.id, '2.9').length, 2)
})
