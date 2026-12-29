import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { staffMayUse, redactForStaff, sanitizeStaffJobWrite } from '../lib/staff-access.mjs'

test('staff redaction removes prices, including those inside JSON columns', () => {
  const out = redactForStaff('/api/jobs/1', {
    title: 'Mugs', quantity: 12, total: 12, pricing: { total: 900 }, amount_due: 900, payments: [{ amount: 1 }],
    line_sizes: JSON.stringify([{ description: 'Mug', qty: 12, unit_price: 75 }]),
    lines: [{ description: 'Mug', unit_price: 75, unit_cost: 30, size_upcharges: { XL: 2 } }],
    activities: [{ type: 'stage', message: 'Moved' }, { type: 'payment', message: 'Paid 900' }]
  })
  assert.deepEqual(out, {
    title: 'Mugs', quantity: 12, total: 12, amount_due: null, payments: [],
    line_sizes: JSON.stringify([{ description: 'Mug', qty: 12 }]),
    lines: [{ description: 'Mug' }],
    activities: [{ type: 'stage', message: 'Moved' }]
  })
  assert.equal(staffMayUse('GET', '/api/some-new-report'), false)
})

test('staff job writes keep each saved line price and strip nested figures from new lines', () => {
  const previous = [
    { product_id: 7, description: 'First', unit_price: 10, decoration_price: 1, product_snapshot: { id: 7, name: 'First', selling_price: 10, cost: 4 } },
    { product_id: 7, description: 'Second', unit_price: 20, decoration_price: 2, product_snapshot: { id: 7, name: 'Second', selling_price: 20, cost: 5 } },
  ]
  const edited = sanitizeStaffJobWrite({ line_sizes: [
    { product_id: 7, description: 'First', qty: 2, unit_price: 999 },
    { product_id: 7, description: 'Second', qty: 3, unit_price: 999 },
  ] }, previous)
  assert.deepEqual(edited.line_sizes.map((l) => l.unit_price), [10, 20], 'two lines for one product keep their own prices')
  assert.deepEqual(edited.line_sizes.map((l) => l.decoration_price), [1, 2])
  assert.equal(edited.line_sizes[1].product_snapshot.name, 'Second')

  const created = sanitizeStaffJobWrite({ line_sizes: [{ product_id: 8, qty: 2, total: 500,
    product_snapshot: { id: 8, name: 'New product', selling_price: 1, cost: 1 },
    decoration_pricing: { garment_price: 999 }, apply_product_price: true }] })
  assert.deepEqual(created.line_sizes[0], { product_id: 8, qty: 2, product_snapshot: { id: 8, name: 'New product' } })
})

test('a signed-in employee gets job work and no money', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-staff-access-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '1', PSC_SECRET: 'staff-access-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: 'ignore'
  })
  try {
    for (let i = 0; i < 200; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 100))
    }
    const call = async (cookie, path, body, method = body ? 'POST' : 'GET') => {
      const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body && JSON.stringify(body) })
      const text = await r.text()
      let json = null
      try { json = JSON.parse(text) } catch { /* not JSON */ }
      return { status: r.status, json, text, cookie: (r.headers.get('set-cookie') || '').split(';')[0] }
    }
    const owner = (await call('', '/api/auth/signup', { shop_name: 'Fixture', owner_name: 'Owner', email: 'owner@example.test', password: 'fixture-pass-1' })).cookie
    await call(owner, '/api/members', { name: 'Floor', email: 'floor@example.test', password: 'fixture-pass-2', role: 'staff' })
    const contact = (await call(owner, '/api/contacts', { name: 'Customer' })).json
    const estimate = (await call(owner, '/api/estimates', { contact_id: contact.id, items: [{ description: 'Mug print', qty: 12, unit_price: 987.65 }] })).json
    const converted = await call(owner, `/api/estimates/${estimate.id}/convert`, {})
    assert.equal(converted.status, 200, converted.text)
    const job = { id: converted.json.job_id ?? converted.json.job?.id }
    assert.ok(job.id, converted.text)
    const staff = (await call('', '/api/auth/login', { email: 'floor@example.test', password: 'fixture-pass-2' })).cookie

    for (const path of ['/api/estimates', `/api/estimates/${estimate.id}`, `/api/estimates/${estimate.id}/pdf`, `/api/contacts/${contact.id}`, '/api/pipeline', '/api/search?q=Mug', '/api/activities', '/api/pricebook', '/api/matrices', '/api/dashboard', '/api/orders', '/api/v1/estimates'])
      assert.equal((await call(staff, path)).status, 403, path)
    // The purchase order and its JSON download are for managers; staff only count what arrives.
    for (const path of [`/api/jobs/${job.id}/po`, `/api/jobs/${job.id}/po?download=1`]) {
      assert.equal((await call(staff, path)).status, 403, path)
      assert.equal((await call(owner, path)).status, 200, `the owner still gets ${path}`)
    }
    assert.equal((await call(staff, `/api/jobs/${job.id}/purchase-orders`)).status, 200)
    // Staff may add and edit a job, but never a figure: the write routes strip every money field.
    assert.equal((await call(staff, `/api/jobs/${job.id}`, { notes: 'x' }, 'PUT')).status, 200)
    assert.equal((await call(staff, '/api/jobs', { title: 'x', contact_id: contact.id })).status, 200)
    // Deleting a job stays manager-only.
    assert.equal((await call(staff, `/api/jobs/${job.id}`, null, 'DELETE')).status, 403)

    for (const path of ['/api/board', '/api/jobs', `/api/jobs/${job.id}`, '/api/today', '/api/settings', '/api/tv', `/api/production/jobs/${job.id}`, '/api/production?group=decoration', '/api/chrome/badges', '/api/contacts', '/api/products', '/api/decorations/picker']) {
      const r = await call(staff, path)
      assert.equal(r.status, 200, `${path}: ${r.text}`)
      assert.doesNotMatch(r.text, /987\.65|11,?851|unit_price|default_garment_cost|shop_hourly_rate/, path)
    }
    // Staff Products access: selling price + stock visible, purchase cost and vendor pricing hidden.
    const probe = (await call(owner, '/api/garments', { brand: 'Probe', style: 'P1', name: 'Probe Tee', cost: 4.25, selling_price: 6.5, type: 'tee', stock: 40 })).json.garment
    assert.ok(probe?.id, 'owner created the probe product')
    let r = await call(staff, '/api/products')
    assert.equal(r.status, 200)
    assert.match(r.text, /"selling_price":6\.5|"stock":40/, 'staff see selling price and stock count')
    assert.doesNotMatch(r.text, /4\.25|"cost"|cost_price|fallback_cost|cost_source/, 'no purchase cost reaches staff')
    // Staff can correct the stock count through the stock-only endpoint…
    r = await call(staff, `/api/garments/${probe.id}/stock`, { stock: 33 }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.garment.stock, 33)
    assert.equal(r.json.garment.selling_price, 6.5)
    assert.equal(r.json.garment.cost, undefined, 'the stock response carries no cost either')
    // …but smuggled product options are ignored: only the count changes.
    r = await call(staff, `/api/garments/${probe.id}/stock`, { stock: 34, selling_price: 999, cost: 3, name: 'Hacked' }, 'PUT')
    assert.equal(r.status, 200, r.text)
    const after = (await call(owner, `/api/garments/${probe.id}`)).json.garment
    assert.equal(after.stock, 34)
    assert.equal(after.selling_price, 6.5, 'staff cannot change the selling price')
    assert.equal(after.cost, 4.25, 'staff cannot change the cost')
    assert.equal(after.name, 'Probe Tee', 'staff cannot rename the product')
    // Full product edits stay manager-only, and DTF/Gang Sheet settings ride along for staff tools.
    assert.equal((await call(staff, `/api/garments/${probe.id}`, { stock: 5 }, 'PUT')).status, 403)
    r = await call(staff, '/api/settings')
    assert.equal(r.status, 200)
    assert.match(r.text, /dtf_price_per_inch/, 'staff DTF tools read the shop rate')
    const full = (await call(owner, `/api/jobs/${job.id}`)).json
    assert.ok(full.amount_due > 11000, 'the owner still sees money')
    const ticket = await call(staff, (await call(staff, `/api/jobs/${job.id}`)).json.ticket_url)
    assert.equal(ticket.status, 200)
    assert.doesNotMatch(ticket.text, /987\.65|11,?851/, 'work ticket')
    assert.equal((await call(staff, `/api/jobs/${job.id}/stage`, { stage: 'prepress' }, 'PATCH')).status, 200)
  } finally {
    child.kill('SIGKILL')
    await once(child, 'exit').catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})
