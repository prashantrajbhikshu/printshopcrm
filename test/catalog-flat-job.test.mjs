import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { jobPieces, jobLinesSummary, garmentLines } from '../public/js/shared/pricing.js'
import { buildJobPurchaseOrder } from '../lib/suppliers.mjs'
import { countExpectations } from '../lib/production.mjs'
import { unsupportedScreenPrintMethods } from '../public/js/shared/capacity-scope.js'
import { locationPricing } from '../public/js/shared/location-pricing.js'
import { packingSlip, pickTicket } from '../lib/pdf.mjs'

const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

test('flat catalog quantities use the largest decoration line and never invent sizes', () => {
  const job = { sizes: '{}', decoration_qty: 300, decorations: JSON.stringify([{ decoration: 'Embroidery', qty: 60 }]), line_sizes: JSON.stringify([{ product_id: 1, sizes: {}, qty: 300 }]) }
  assert.equal(jobPieces(job), 300)
  const legacyGrid = { ...job, sizes: JSON.stringify({ S: 200, M: 160 }) }
  assert.equal(jobPieces(legacyGrid), 360, 'a legacy grid remains authoritative')
  assert.deepEqual(countExpectations(legacyGrid), { sizes: { S: 200, M: 160 }, sizedTotal: 360, flatQty: 0, total: 360, hasFlat: false },
    'an irreconcilable grid is not added to its flat representation')
  const mismatchedLines = { sizes: JSON.stringify({ S: 2 }), line_sizes: JSON.stringify([{ product_id: 1, sizes: { S: 2, M: 3 } }, { product_id: 2, sizes: {}, qty: 4 }]) }
  assert.equal(jobPieces(mismatchedLines), 2, 'a conflicting legacy grid still wins')
  assert.deepEqual(countExpectations(mismatchedLines), { sizes: { S: 2 }, sizedTotal: 2, flatQty: 0, total: 2, hasFlat: false })
  const multipleFlat = { sizes: '{}', line_sizes: JSON.stringify([{ product_id: 1, sizes: {}, qty: 300 }, { product_id: 2, sizes: {}, qty: 60 }]) }
  assert.equal(jobPieces(multipleFlat), 300, 'flat-only representations retain the merged maximum rule, even with different IDs')
  assert.equal(jobLinesSummary(JSON.parse(multipleFlat.line_sizes), 300).pieces, 300, 'a decoration header cannot turn flat representations into extra garments')
  assert.equal(countExpectations(multipleFlat).total, 300, 'receiving uses the same flat-only total')
  const sameProduct = { sizes: '{}', decoration_qty: 300, decorations: JSON.stringify([{ qty: 60 }]),
    line_sizes: JSON.stringify([{ product_id: 1, sizes: {}, qty: 300 }, { product_id: 1, sizes: {}, qty: 60 }]) }
  assert.equal(jobPieces(sameProduct), 300, 'duplicate decorations for one product are not additional stock')
  assert.equal(jobLinesSummary(JSON.parse(sameProduct.line_sizes), 300).pieces, 300)
  assert.equal(countExpectations(sameProduct).total, 300)
  const mixedLines = [{ product_id: 1, sizes: { S: 2, M: 3 }, qty: 99 }, { product_id: 2, sizes: {}, qty: 4 }]
  const mixedJob = { sizes: JSON.stringify({ S: 2, M: 3 }), decoration_qty: 4, line_sizes: JSON.stringify(mixedLines) }
  assert.equal(jobPieces(mixedJob), 9, 'a reconciled grid adds a distinct flat product once, not the grid twice')
  assert.deepEqual(countExpectations(mixedJob), { sizes: { S: 2, M: 3 }, sizedTotal: 5, flatQty: 4, total: 9, hasFlat: true })
  const mixed = jobLinesSummary(mixedLines, 4)
  assert.deepEqual(mixed.sizes, { S: 2, M: 3 })
  assert.equal(mixed.pieces, 9)
  assert.equal(mixed.quantities, '2 S / 3 M / 4 pieces without size breakdown')
  const inherited = garmentLines([{ product_id: 1, description: 'Catalog tee', sizes: {}, qty: 12 }])
  assert.equal(inherited.length, 1)
  assert.equal(inherited[0].qty, 12)
  assert.deepEqual(inherited[0].sizes, {})
})

test('flat catalog PO keeps its quantity and discloses the missing size breakdown', () => {
  const po = buildJobPurchaseOrder({ job_number: 'JOB-FLAT' }, [{ product_id: 1, product_snapshot: { id: 1, sku: 'FLAT-1', name: 'Flat tee', cost: 3 }, description: 'Flat tee', sizes: {}, qty: 12 }], {})
  assert.equal(po.total_units, 12)
  assert.equal(po.lines[0].qty, 12)
  assert.equal(po.lines[0].size, null)
  assert.equal(po.lines[0].size_breakdown, false)
  assert.ok(po.warnings.some((warning) => /No size breakdown/.test(warning)))
  assert.ok(!JSON.stringify(po).includes('OSFA'))
})

test('flat production, location pricing and PDF output keep an honest quantity', () => {
  const line = { product_id: 1, description: 'Catalog tee', decoration: 'Screen Print', sizes: {}, qty: 300 }
  assert.deepEqual(unsupportedScreenPrintMethods([line]), [])
  assert.deepEqual(unsupportedScreenPrintMethods([{ description: 'Flat fee', qty: 1, unit_price: 100 }]), [], 'an ordinary fee is not a decoration method')
  const expectation = countExpectations({ sizes: '{}', line_sizes: JSON.stringify([line]), decoration_qty: 300, decorations: JSON.stringify([{ qty: 60 }]) })
  assert.equal(expectation.flatQty, 300)
  assert.equal(expectation.total, 300)
  assert.deepEqual(expectation.sizes, {})
  const priced = locationPricing({ sizes: {}, qty: 24, decoration_pricing: { version: 1, garment_price: 12, garment_only: true, locations: [] } })
  assert.equal(priced.qty, 24)
  const settings = { shop_name: 'Fixture shop', shop_phone: '', shop_email: '', currency: 'USD', locale: 'en-US' }
  const job = { job_number: 'JOB-FLAT', decoration: 'Screen Print', decoration_qty: 300, decorations: JSON.stringify([{ qty: 60 }]), sizes: '{}' }
  const slip = packingSlip({ job, contact: { name: 'Customer' }, settings, items: [line] }).toString('latin1')
  const ticket = pickTicket({ job, settings, sizes: {}, lines: [line] }).toString('latin1')
  assert.match(slip, /no size breakdown/)
  assert.match(ticket, /Total \\\(no size breakdown\\\)/)
  assert.ok(!slip.includes('OSFA') && !ticket.includes('OSFA'))
})

test('direct flat catalog jobs survive create, quantity-only edit, reopen and stock allocation', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-flat-catalog-'))
  const port = await freePort(), base = `http://127.0.0.1:${port}`
  const app = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '', PSC_SECRET: 'flat-catalog-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  app.stdout.on('data', (d) => { log += d }); app.stderr.on('data', (d) => { log += d })
  const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const r = await fetch(base + path, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch {}
    return { status: r.status, json, text }
  }
  try {
    for (let i = 0; ; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch {}
      if (i > 150) throw new Error('server did not start:\n' + log)
      await new Promise((r) => setTimeout(r, 100))
    }
    let r = await call('/api/garments', { brand: 'Flat', style: 'F1', name: 'Catalog tee', cost: 4, selling_price: 12, type: 'tee', stock: 100 })
    assert.equal(r.status, 200, r.text)
    const product = r.json.garment
    const contact = (await call('/api/contacts', { name: 'Flat Customer' })).json
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Flat catalog job', decoration: 'Screen Print', decoration_qty: 300,
      decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest', qty: 60 }]),
      line_sizes: [{ product_id: product.id, description: 'Flat F1 Catalog tee', sizes: {}, qty: 999, unit_price: 0, decoration_price: 1 }] })
    assert.equal(r.status, 200, r.text)
    const id = r.json.id
    assert.equal(r.json.sizes, '{}')
    assert.equal(r.json.quantities, '300 pieces')
    assert.equal(r.json.lines[0].qty, 300, 'the line is normalized to the largest decoration quantity, not the client sum or mismatch')
    assert.equal(r.json.decoration_qty, 300)
    assert.equal(r.json.lines[0].product_snapshot.sku, product.sku)
    assert.equal(r.json.pricing.total, 3900)
    assert.equal((await call('/api/board')).json.columns.reduce((sum, column) => sum + column.pieces, 0), 300)

    // The run total is the largest decoration line, but decoration_qty belongs to decoration one.
    // A larger second decoration must not rewrite that individual quantity on create or update.
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Larger second decoration', decoration: 'Screen Print', decoration_qty: 300,
      decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest', qty: 500 }]),
      line_sizes: [{ product_id: product.id, description: 'Flat F1 Catalog tee', sizes: {}, qty: 300, unit_price: 0, decoration_price: 1 }] })
    assert.equal(r.status, 200, r.text)
    const decorationJobId = r.json.id
    assert.equal(r.json.quantities, '500 pieces')
    assert.equal(r.json.lines[0].qty, 500)
    assert.equal(r.json.decoration_qty, 300)
    r = await call(`/api/jobs/${decorationJobId}`, { decoration_qty: 250,
      decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest', qty: 400 }]) }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.quantities, '400 pieces')
    assert.equal(r.json.lines[0].qty, 400)
    assert.equal(r.json.decoration_qty, 250)
    r = await call(`/api/jobs/${decorationJobId}`, { decoration_qty: 0,
      decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest', qty: 400 }]) }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.decoration_qty, 0, 'zero retains the legacy whole-run marker on update')
    assert.equal(r.json.quantities, '400 pieces')
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Legacy zero decoration', decoration: 'Screen Print', decoration_qty: 0,
      decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest', qty: 60 }]),
      line_sizes: [{ product_id: product.id, description: 'Flat F1 Catalog tee', sizes: {}, qty: 60, unit_price: 0, decoration_price: 1 }] })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.decoration_qty, 60, 'zero retains the legacy create fallback')
    assert.equal(r.json.quantities, '60 pieces')

    // A catalog change must not rewrite the saved snapshot during an ordinary edit.
    await call(`/api/garments/${product.id}`, { selling_price: 99, cost: 88 }, 'PUT')
    r = await call(`/api/jobs/${id}`, { quantities: '400 pieces' }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.quantities, '400 pieces')
    assert.equal(r.json.sizes, '{}')
    assert.equal(r.json.lines[0].qty, 400)
    assert.equal(r.json.lines[0].unit_price, 12)
    assert.equal(r.json.lines[0].product_cost, 4)

    // Structured flat edits work without resending decoration fields too; untouched extras still
    // participate in the largest-line rule and the header stays in sync with the line.
    r = await call(`/api/jobs/${id}`, { line_sizes: [{ ...r.json.lines[0], qty: 250, sizes: {} }] }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.quantities, '250 pieces')
    assert.equal(r.json.decoration_qty, 250)
    assert.equal(r.json.lines[0].qty, 250)
    assert.equal(r.json.sizes, '{}')

    r = await call(`/api/jobs/${id}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, -150)
    r = await call(`/api/jobs/${id}/stage`, { stage: 'production' }, 'PATCH')
    assert.equal(r.status, 200, r.text)
    assert.equal((await call(`/api/garments/${product.id}`)).json.garment.stock, 100)

    // A deleted catalog row must not make its saved job uneditable or erase the historical identity.
    r = await call('/api/garments', { brand: 'Flat', style: 'Deleted', name: 'Saved snapshot tee', cost: 3, selling_price: 9, type: 'tee' })
    assert.equal(r.status, 200, r.text)
    const deletedProduct = r.json.garment
    r = await call('/api/jobs', { contact_id: contact.id, title: 'Deleted snapshot job', decoration: 'Screen Print', decoration_qty: 20,
      line_sizes: [{ product_id: deletedProduct.id, description: 'Flat Deleted Saved snapshot tee', sizes: {}, qty: 20 }] })
    assert.equal(r.status, 200, r.text)
    const deletedJobId = r.json.id
    r = await call(`/api/garments/${deletedProduct.id}`, undefined, 'DELETE')
    assert.equal(r.status, 200, r.text)
    r = await call(`/api/jobs/${deletedJobId}`, { quantities: '25 pieces' }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.lines[0].product_id, deletedProduct.id)
    assert.equal(r.json.lines[0].product_snapshot.name, deletedProduct.name)
    assert.equal(r.json.lines[0].qty, 25)
    assert.equal(r.json.lines[0].description, 'Flat Deleted Saved snapshot tee')

    r = await call('/api/jobs', { contact_id: contact.id, title: 'Legacy flat refusal', line_sizes: [{ description: 'Not catalog', qty: 2 }] })
    assert.equal(r.status, 400)
    assert.equal(r.json.code, 'bad_line_sizes')
  } finally {
    app.kill('SIGTERM')
    await new Promise((resolve) => { app.once('exit', resolve); setTimeout(resolve, 4000) })
    rmSync(dir, { recursive: true, force: true })
  }
})
