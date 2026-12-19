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

test('optional identity, preferred vendor costs and gallery snapshots stay atomic and historical', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-product-catalog-'))
  const port = await freePort(), base = `http://127.0.0.1:${port}`
  const app = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '', PSC_SECRET: 'product-catalog-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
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

    let r = await call('/api/garments', { name: 'Custom blank', brand: '', style: '', cost: 9, selling_price: 20, type: 'Work Wear', stock: 4, vendors: [
      { vendor_name: 'Vendor A', vendor_sku: 'A-1', cost_price: 5, is_preferred: false },
      { vendor_name: 'Vendor B', vendor_sku: 'B-1', cost_price: 6.25, is_preferred: true },
    ] })
    assert.equal(r.status, 200, r.text)
    const product = r.json.garment
    assert.equal(product.brand, ''); assert.equal(product.style, '')
    assert.equal(product.type, 'Work Wear', 'type is writable text')
    assert.match(product.sku, /^SHOP-CUSTOM-BLANK/)
    assert.equal(product.fallback_cost, 9)
    assert.equal(product.cost, 6.25, 'the preferred vendor is the effective catalog cost')
    assert.equal(product.preferred_vendor.vendor_name, 'Vendor B')
    assert.equal(product.vendors.length, 2)
    assert.equal(product.stock, 4)

    // A different written name with the same slug gets a unique suffix rather than a blank-key collision.
    r = await call('/api/garments', { name: 'Custom-blank', cost: 2, type: 'custom', stock: 0 })
    assert.equal(r.status, 200, r.text)
    assert.notEqual(r.json.garment.sku, product.sku)
    assert.match(r.json.garment.sku, /-2$/)
    r = await call('/api/garments', { brand: '', style: '', cost: 1 })
    assert.equal(r.status, 400); assert.equal(r.json.code, 'garment_name_required')
    r = await call('/api/garments', { name: 'No preferred vendor', cost: 1, vendors: [{ vendor_name: 'A', cost_price: 2 }] })
    assert.equal(r.status, 400); assert.equal(r.json.code, 'preferred_vendor_required')

    const upload = new FormData()
    upload.append('files', new Blob([png], { type: 'image/png' }), 'front.png')
    upload.append('files', new Blob([png], { type: 'image/png' }), 'back.png')
    r = await call(`/api/garments/${product.id}/pictures`, upload)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.garment.images.length, 2)
    const firstImage = r.json.garment.images[0], secondImage = r.json.garment.images[1]
    assert.equal(r.json.garment.mockup_picture, firstImage.filename)
    r = await call(`/api/garments/${product.id}/pictures/${secondImage.id}/cover`, {})
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.garment.mockup_picture, secondImage.filename)

    const contact = (await call('/api/contacts', { name: 'Catalog Customer' })).json
    r = await call('/api/estimates', { contact_id: contact.id, tax_rate: 0, items: [{ product_id: product.id, description: 'Custom blank', sizes: { M: 2 }, unit_price: 0 }] })
    assert.equal(r.status, 200, r.text)
    const estimate = r.json
    assert.equal(estimate.items[0].product_cost, 6.25)
    assert.equal(estimate.items[0].product_vendor_name, 'Vendor B')
    assert.equal(estimate.items[0].product_snapshot.product_images.length, 2)
    assert.equal(estimate.items[0].product_snapshot.mockup_picture, secondImage.filename)

    // Change every current catalog fact. The old document must retain its own vendor and images.
    r = await call(`/api/garments/${product.id}`, { cost: 80, vendors: [{ vendor_name: 'Vendor C', cost_price: 7.5, is_preferred: true }] }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.garment.cost, 7.5); assert.equal(r.json.garment.fallback_cost, 80)
    r = await call(`/api/garments/${product.id}/pictures/${secondImage.id}`, undefined, 'DELETE')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.garment.images.length, 1)
    assert.equal(r.json.garment.mockup_picture, firstImage.filename, 'deleting the cover selects a remaining image')
    const historicalBytes = await fetch(base + secondImage.url)
    assert.equal(historicalBytes.status, 200, 'soft deletion retains the historical upload')
    r = await call(`/api/estimates/${estimate.id}`, { items: estimate.items, tax_rate: 0 }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.items[0].product_cost, 6.25)
    assert.equal(r.json.items[0].product_vendor_name, 'Vendor B')
    assert.equal(r.json.items[0].product_snapshot.product_images.length, 2)
    assert.equal(r.json.items[0].product_snapshot.mockup_picture, secondImage.filename)

    // Conversion carries the same saved facts onto the production job; it is not a new association.
    const historicalEstimate = r.json
    r = await call(`/api/estimates/${estimate.id}/convert`, { commercial_revision: historicalEstimate.commercial_revision })
    assert.equal(r.status, 200, r.text)
    const converted = await call(`/api/jobs/${r.json.job_id}`)
    assert.equal(converted.status, 200, converted.text)
    assert.equal(converted.json.lines[0].product_cost, 6.25)
    assert.equal(converted.json.lines[0].product_vendor_name, 'Vendor B')
    assert.equal(converted.json.lines[0].product_images.length, 2)
    assert.equal(converted.json.lines[0].product_snapshot.mockup_picture, secondImage.filename)

    // A new document sees the current preferred vendor and active gallery, not the old snapshot.
    r = await call('/api/estimates', { contact_id: contact.id, tax_rate: 0, items: [{ product_id: product.id, description: 'Custom blank new', sizes: { M: 1 }, unit_price: 0 }] })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.items[0].product_cost, 7.5)
    assert.equal(r.json.items[0].product_vendor_name, 'Vendor C')
    assert.equal(r.json.items[0].product_snapshot.product_images.length, 1)

    // Force the vendor insert to fail during a combined product/vendor/stock edit. None of the
    // three writes may survive, including the stock ledger entry.
    fixtureDb = new DatabaseSync(join(dir, 'printshop.db'))
    fixtureDb.exec('PRAGMA busy_timeout=5000')
    const before = (await call(`/api/garments/${product.id}`)).json.garment
    fixtureDb.exec("CREATE TRIGGER fail_product_vendor BEFORE INSERT ON product_vendors BEGIN SELECT RAISE(ABORT, 'fixture vendor failure'); END")
    r = await call(`/api/garments/${product.id}`, { stock_add: 4, vendors: [{ vendor_name: 'Vendor D', cost_price: 1, is_preferred: true }] }, 'PUT')
    assert.equal(r.status, 500, r.text)
    const after = (await call(`/api/garments/${product.id}`)).json.garment
    assert.equal(after.stock, before.stock)
    assert.equal(after.fallback_cost, before.fallback_cost)
    assert.equal(after.preferred_vendor.vendor_name, 'Vendor C')
    assert.equal(fixtureDb.prepare('SELECT count(*) AS n FROM product_stock_movements WHERE garment_id=?').get(product.id).n, 1)
    fixtureDb.exec('DROP TRIGGER fail_product_vendor')
    fixtureDb.close(); fixtureDb = null
  } finally {
    fixtureDb?.close()
    app.kill('SIGTERM')
    await new Promise((r) => { app.once('exit', r); setTimeout(r, 4000) })
    rmSync(dir, { recursive: true, force: true })
  }
})
