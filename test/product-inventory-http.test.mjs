import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'

const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ0YAAAAASUVORK5CYII=', 'base64')

test('product pricing snapshots and local stock survive the estimate/job lifecycle', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-product-inventory-'))
  const port = await freePort(), base = `http://127.0.0.1:${port}`
  const app = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '', PSC_SECRET: 'product-inventory-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = '', fixtureDb
  app.stdout.on('data', (d) => { log += d }); app.stderr.on('data', (d) => { log += d })
  const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const form = body instanceof FormData
    const r = await fetch(base + path, { method, headers: form ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }) })
    const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch {}
    return { status: r.status, json, text, headers: r.headers }
  }
  try {
    for (let i = 0; ; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch {}
      if (i > 150) throw new Error('server did not start:\n' + log)
      await new Promise((r) => setTimeout(r, 100))
    }
    let r = await call('/api/garments', { brand: 'Fixture', style: 'P1', name: 'Catalog tee', cost: 4, selling_price: 12, type: 'tee', stock: 25 })
    assert.equal(r.status, 200, r.text)
    const product = r.json.garment
    assert.equal(product.stock, 25, 'initial stock is not applied twice')
    assert.equal(product.selling_price, 12)
    r = await call(`/api/garments/${product.id}`, { stock_add: 5 }, 'PUT')
    assert.equal(r.json.garment.stock, 30)
    const catalog = await call('/api/products')
    assert.equal(catalog.json.removable[product.id], undefined, 'stock history does not offer a deletion the server must refuse')

    const upload = new FormData(); upload.append('file', new Blob([png], { type: 'image/png' }), 'pixel.png')
    r = await call(`/api/garments/${product.id}/picture`, upload)
    assert.equal(r.status, 200, r.text)
    assert.ok(r.json.garment.mockup_picture)
    Object.assign(product, r.json.garment)
    const picture = await fetch(base + r.json.garment.mockup_picture_url)
    assert.equal(picture.status, 200)
    assert.deepEqual(Buffer.from(await picture.arrayBuffer()), png)

    const contact = (await call('/api/contacts', { name: 'Product Customer' })).json
    r = await call('/api/estimates', { contact_id: contact.id, tax_rate: 0, items: [
      { product_id: product.id, description: 'Fixture P1 Catalog tee', sizes: { S: 2, M: 3 }, unit_price: 0, decoration_price: 1.5, decoration_flat: 4 },
    ] })
    assert.equal(r.status, 200, r.text)
    const estimate = r.json
    assert.equal(estimate.items[0].unit_price, 12)
    assert.equal(estimate.items[0].product_price, 12)
    assert.equal(estimate.items[0].product_cost, 4)
    assert.equal(estimate.items[0].product_snapshot.mockup_picture, product.mockup_picture)
    assert.equal(estimate.subtotal, 71.5, 'product + per-piece decoration + flat decoration')
    r = await call('/api/estimates', { contact_id: contact.id, tax_rate: 0, items: estimate.items })
    assert.equal(r.status, 200, r.text)
    const applyEstimate = r.json
    assert.notEqual(applyEstimate.items[0].product_line_key, estimate.items[0].product_line_key, 'a new document cannot reuse a client line key')

    // A later catalog edit must not reprice or re-cost the existing document.
    await call(`/api/garments/${product.id}`, { selling_price: 99, cost: 88 }, 'PUT')
    r = await call(`/api/estimates/${estimate.id}`, { items: estimate.items, notes: 'snapshot check', tax_rate: 0 }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.items[0].unit_price, 12)
    assert.equal(r.json.items[0].product_price, 12)
    assert.equal(r.json.items[0].product_cost, 4)
    assert.equal(r.json.subtotal, 71.5)

    const currentEstimate = r.json
    r = await call(`/api/estimates/${applyEstimate.id}`, { items: [{ ...applyEstimate.items[0], apply_product_price: true }], tax_rate: 0 }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.items[0].unit_price, 99, 'explicit apply uses the current catalog price')
    assert.equal(r.json.items[0].product_cost, 4, 'price-only apply preserves historical cost')
    assert.equal(r.json.items[0].product_snapshot.name, estimate.items[0].product_snapshot.name)

    r = await call(`/api/estimates/${estimate.id}/convert`, { commercial_revision: currentEstimate.commercial_revision })
    assert.equal(r.status, 200, r.text)
    const jobId = r.json.job_id
    let job = (await call(`/api/jobs/${jobId}`)).json
    assert.equal(job.lines[0].product_id, product.id)
    assert.equal(job.lines[0].product_price, 12)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 30, 'conversion does not deduct stock')

    r = await call(`/api/jobs/${jobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 25)
    const retries = await Promise.all(Array.from({ length: 6 }, () => call(`/api/jobs/${jobId}/stage`, { stage: 'complete' }, 'PATCH')))
    assert.ok(retries.every((reply) => reply.status === 200), retries.map((reply) => reply.text).join('\n'))
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 25, 'concurrent repeat completion is idempotent')

    // Change the completed order from five to seven pieces: only the difference is deducted.
    job = (await call(`/api/jobs/${jobId}`)).json
    const changed = [{ ...job.lines[0], sizes: { S: 2, M: 5 } }]
    r = await call(`/api/jobs/${jobId}`, { line_sizes: changed }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 23)
    r = await call(`/api/jobs/${jobId}/stage`, { stage: 'production' }, 'PATCH')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 30, 'reopening returns the active allocation')
    await call(`/api/jobs/${jobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 23)

    // The floor-scan and public-v1 writers use the same allocation latch and reopening rule.
    r = await call('/api/scan', { job_id: jobId, to_stage: 'production' })
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 30)
    r = await call('/api/scan', { job_id: jobId, to_stage: 'complete' })
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 23)
    r = await call(`/api/v1/jobs/${jobId}/stage`, { stage: 'production' })
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 30)
    r = await call(`/api/v1/jobs/${jobId}/stage`, { stage: 'complete' })
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 23)

    const history = (await call(`/api/garments/${product.id}/stock`)).json
    assert.ok(history.movements.some((m) => m.reason === 'initial_stock' && m.delta === 25))
    assert.ok(history.movements.some((m) => m.reason === 'stock_received' && m.delta === 5))
    assert.ok(history.movements.some((m) => m.reason === 'job_complete' && m.delta === -5))
    assert.ok(history.movements.some((m) => m.reason === 'job_quantity_change' && m.delta === -2))
    assert.ok(history.movements.some((m) => m.reason === 'job_reopened' && m.delta === 7))
    const limitedHistory = await call(`/api/garments/${product.id}/stock?limit=2.9`)
    assert.equal(limitedHistory.status, 200, limitedHistory.text)
    assert.equal(limitedHistory.json.movements.length, 2, 'a fractional query limit is normalized instead of causing a SQLite 500')

    // A product booked directly on the order board uses the same saved per-size lines and pricing.
    r = await call('/api/garments', { brand: 'Board', style: 'B1', name: 'Board tee', cost: 3, selling_price: 10, type: 'tee', stock: 9 })
    const boardProduct = r.json.garment
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Direct board product', garment: 'Board B1 Board tee', line_sizes: [
      { product_id: boardProduct.id, description: 'Board B1 Board tee', sizes: { S: 1, M: 2 }, unit_price: 0, decoration_price: 2, decoration_flat: 3 },
    ] })
    assert.equal(r.status, 200, r.text)
    const directJobId = r.json.id
    assert.equal(r.json.lines[0].product_price, 10)
    assert.equal(r.json.pricing.total, 39, '3 × (10 product + 2 decoration) + 3 flat')
    assert.equal((await call(`/api/garments/${boardProduct.id}`)).json.garment.stock, 9)
    await call(`/api/jobs/${directJobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${boardProduct.id}`)).json.garment.stock, 6)
    await call(`/api/jobs/${directJobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${boardProduct.id}`)).json.garment.stock, 6)
    await call(`/api/jobs/${directJobId}/stage`, { stage: 'production' }, 'PATCH')
    assert.equal((await call(`/api/garments/${boardProduct.id}`)).json.garment.stock, 9)

    r = await call('/api/garments', { brand: 'Short', style: 'S1', name: 'Short tee', cost: 2, selling_price: 8, type: 'tee', stock: 1 })
    const shortProduct = r.json.garment
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Negative stock warning', stage: 'complete', line_sizes: [
      { product_id: shortProduct.id, description: 'Short S1 Short tee', sizes: { M: 2 }, unit_price: 0 },
    ] })
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${shortProduct.id}`)).json.garment.stock, -1)
    assert.equal(r.json.stock_warnings.length, 1)
    assert.match(r.json.stock_warnings[0], /Short S1 Short tee: stock is now -1/)

    // Legacy jobs with line_sizes=[] inherit the estimate. Editing that estimate while complete
    // reconciles only the quantity delta, in the same transaction as the estimate write.
    r = await call('/api/garments', { brand: 'Legacy', style: 'L1', name: 'Inherited tee', cost: 2, selling_price: 8, type: 'tee', stock: 20 })
    const inheritedProduct = r.json.garment
    r = await call('/api/estimates', { contact_id: contact.id, tax_rate: 0, items: [
      { product_id: inheritedProduct.id, description: 'Legacy L1 Inherited tee', sizes: { M: 5 }, unit_price: 0, decoration_price: 1 },
    ] })
    const inheritedEstimate = r.json
    r = await call('/api/jobs', { contact_id: contact.id, estimate_id: inheritedEstimate.id, title: 'Legacy inherited job' })
    assert.equal(r.status, 200, r.text)
    const inheritedJobId = r.json.id
    assert.equal(r.json.lines[0].product_id, inheritedProduct.id)
    await call(`/api/jobs/${inheritedJobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${inheritedProduct.id}`)).json.garment.stock, 15)
    r = await call(`/api/estimates/${inheritedEstimate.id}`, { items: [{ ...inheritedEstimate.items[0], sizes: { M: 7 } }], tax_rate: 0 }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${inheritedProduct.id}`)).json.garment.stock, 13, 'the inherited two-piece increase is deducted once')
    r = await call(`/api/estimates/${inheritedEstimate.id}`, { items: r.json.items, tax_rate: 0 }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${inheritedProduct.id}`)).json.garment.stock, 13)
    await call(`/api/jobs/${inheritedJobId}/stage`, { stage: 'production' }, 'PATCH')
    assert.equal((await call(`/api/garments/${inheritedProduct.id}`)).json.garment.stock, 20)
    await call(`/api/jobs/${inheritedJobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${inheritedProduct.id}`)).json.garment.stock, 13)

    // Creating directly into Complete and then approving its first proof are both stock writers.
    // The create deducts once; approval reopens a task-less job and returns that allocation once.
    r = await call('/api/garments', { brand: 'Proof', style: 'P2', name: 'Proof tee', cost: 2, selling_price: 9, type: 'tee', stock: 5 })
    const proofProduct = r.json.garment
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Completed before proof', stage: 'complete', line_sizes: [
      { product_id: proofProduct.id, description: 'Proof P2 Proof tee', sizes: { M: 2 }, unit_price: 0 },
    ] })
    assert.equal(r.status, 200, r.text)
    const proofJobId = r.json.id
    assert.equal((await call(`/api/garments/${proofProduct.id}`)).json.garment.stock, 3, 'direct completed creation deducts once')
    const proofUpload = new FormData()
    proofUpload.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'], { type: 'image/svg+xml' }), 'proof.svg')
    r = await call(`/api/jobs/${proofJobId}/art`, proofUpload)
    assert.equal(r.status, 200, r.text)
    const proofId = r.json.id
    r = await call(`/api/art/${proofId}/decide`, { decision: 'approved', by: 'Fixture customer' })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.stock_warnings, [])
    assert.equal((await call(`/api/jobs/${proofJobId}`)).json.stage, 'prepress')
    assert.equal((await call(`/api/garments/${proofProduct.id}`)).json.garment.stock, 5, 'proof approval returns the reopened job allocation')
    r = await call(`/api/art/${proofId}/decide`, { decision: 'approved', by: 'Fixture customer' })
    assert.equal(r.status, 409)
    assert.equal((await call(`/api/garments/${proofProduct.id}`)).json.garment.stock, 5, 'a repeated decision cannot return stock twice')

    // Proof sending is also a stage writer. Simulate a legacy row whose stage was moved without
    // releasing its allocation; the new -> art_approval path must repair that allocation once.
    r = await call(`/api/contacts/${contact.id}`, { email: 'product-customer@example.test' }, 'PUT')
    assert.equal(r.status, 200, r.text)
    await call(`/api/jobs/${proofJobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${proofProduct.id}`)).json.garment.stock, 3)
    fixtureDb = new DatabaseSync(join(dir, 'printshop.db'))
    fixtureDb.exec('PRAGMA busy_timeout=5000')
    fixtureDb.prepare("UPDATE jobs SET stage='prepress',status='active' WHERE id=?").run(proofJobId)
    assert.equal(fixtureDb.prepare('SELECT active FROM job_stock_allocations WHERE job_id=? AND garment_id=?').get(proofJobId, proofProduct.id).active, 1)
    const replacementUpload = new FormData()
    replacementUpload.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'], { type: 'image/svg+xml' }), 'replacement.svg')
    r = await call(`/api/jobs/${proofJobId}/art`, replacementUpload)
    assert.equal(r.status, 200, r.text)
    const replacementProofId = r.json.id
    fixtureDb.exec(`CREATE TRIGGER fail_proof_send_stock BEFORE INSERT ON product_stock_movements WHEN NEW.job_id=${proofJobId} BEGIN SELECT RAISE(ABORT, 'fixture proof stock failure'); END`)
    r = await call(`/api/art/${replacementProofId}/send`, {})
    assert.equal(r.status, 500, r.text)
    assert.equal(fixtureDb.prepare('SELECT status FROM art_versions WHERE id=?').get(replacementProofId).status, 'draft', 'a stock failure rolls back the proof status too')
    assert.equal(fixtureDb.prepare('SELECT stage FROM jobs WHERE id=?').get(proofJobId).stage, 'prepress')
    assert.equal((await call(`/api/garments/${proofProduct.id}`)).json.garment.stock, 3)
    fixtureDb.exec('DROP TRIGGER fail_proof_send_stock')
    r = await call(`/api/art/${replacementProofId}/send`, {})
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.json.stock_warnings, [])
    assert.equal((await call(`/api/jobs/${proofJobId}`)).json.stage, 'art_approval')
    assert.equal((await call(`/api/garments/${proofProduct.id}`)).json.garment.stock, 5, 'proof sending releases a legacy active allocation')
    fixtureDb.close(); fixtureDb = null

    // The combined-quantities refusal feeds the board's multi-garment split dialog. Its lines must
    // carry the snapshots and keys back into that dialog; saving a changed grid then reconciles only
    // the difference without repricing from a catalog row that has since changed.
    r = await call('/api/garments', { brand: 'Split', style: 'A', name: 'Split tee', cost: 3, selling_price: 11, type: 'tee', stock: 10 })
    const splitA = r.json.garment
    r = await call('/api/garments', { brand: 'Split', style: 'B', name: 'Split hoodie', cost: 6, selling_price: 20, type: 'hoodie', stock: 20 })
    const splitB = r.json.garment
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Two catalog garments', line_sizes: [
      { product_id: splitA.id, description: 'Split A Split tee', sizes: { SM: 2 }, unit_price: 0, decoration_price: 1 },
      { product_id: splitB.id, description: 'Split B Split hoodie', sizes: { M: 1 }, unit_price: 0 },
    ] })
    assert.equal(r.status, 200, r.text)
    const splitJobId = r.json.id
    const splitKeys = r.json.lines.map((line) => line.product_line_key)
    await call(`/api/jobs/${splitJobId}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal((await call(`/api/garments/${splitA.id}`)).json.garment.stock, 8)
    assert.equal((await call(`/api/garments/${splitB.id}`)).json.garment.stock, 19)
    await call(`/api/garments/${splitA.id}`, { selling_price: 99, cost: 88 }, 'PUT')
    r = await call(`/api/jobs/${splitJobId}`, { quantities: '3 SM / 1 M' }, 'PUT')
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.code, 'multi_garment_quantities')
    assert.equal(r.json.lines[0].product_id, splitA.id)
    assert.equal(r.json.lines[0].product_line_key, splitKeys[0])
    assert.equal(r.json.lines[0].product_snapshot.cost, 3)
    assert.equal(r.json.lines[0].decoration_price, 1)
    const splitLines = r.json.lines.map((line, index) => index === 0 ? { ...line, sizes: { SM: 3 } } : line)
    r = await call(`/api/jobs/${splitJobId}`, { line_sizes: splitLines }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.lines[0].unit_price, 11, 'split editing retains the saved product rate')
    assert.equal(r.json.lines[0].product_cost, 3, 'split editing retains the saved product cost')
    assert.equal(r.json.lines[0].product_line_key, splitKeys[0])
    assert.equal((await call(`/api/garments/${splitA.id}`)).json.garment.stock, 7, 'only the extra split piece is deducted')
    assert.equal((await call(`/api/garments/${splitB.id}`)).json.garment.stock, 19, 'the unchanged garment is not deducted again')
  } finally {
    fixtureDb?.close()
    app.kill('SIGTERM')
    await new Promise((r) => { app.once('exit', r); setTimeout(r, 4000) })
    rmSync(dir, { recursive: true, force: true })
  }
})
