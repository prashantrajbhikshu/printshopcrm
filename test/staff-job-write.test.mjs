import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('staff may add and edit jobs, but never a figure', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-staff-job-write-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '1', PSC_SECRET: 'staff-job-write-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: 'ignore'
  })
  const call = async (cookie, path, body, method = body ? 'POST' : 'GET') => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body && JSON.stringify(body) })
    const text = await r.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: r.status, json, text, cookie: (r.headers.get('set-cookie') || '').split(';')[0] }
  }
  try {
    for (let i = 0; i < 200; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 100))
    }
    const owner = (await call('', '/api/auth/signup', { shop_name: 'Fixture', owner_name: 'Owner', email: 'owner@example.test', password: 'fixture-pass-1' })).cookie
    await call(owner, '/api/members', { name: 'Floor', email: 'floor@example.test', password: 'fixture-pass-2', role: 'staff' })
    const staff = (await call('', '/api/auth/login', { email: 'floor@example.test', password: 'fixture-pass-2' })).cookie
    const contact = (await call(owner, '/api/contacts', { name: 'Customer' })).json
    const product = (await call(owner, '/api/garments', { brand: 'Flat', style: 'F1', name: 'Catalog tee', cost: 4, selling_price: 12, type: 'tee', stock: 100 })).json.garment
    assert.ok(product?.id, 'the catalog product exists')

    // A staff member adds a job. The figures they send are dropped and the line is priced from
    // the catalog; a quote cannot be linked; the job is theirs by default.
    let r = await call(staff, '/api/jobs', { contact_id: contact.id, title: 'Staff job', decoration_qty: 10,
      line_sizes: [{ product_id: product.id, description: 'Flat F1 Catalog tee', sizes: {}, qty: 10, unit_price: 999, decoration_price: 555, price_source: 'manual' }],
      estimate_id: 99999 })
    assert.equal(r.status, 200, r.text)
    const staffJob = r.json
    assert.equal(staffJob.assigned_to, 'Floor', 'a job staff add is assigned to them by default')
    assert.equal(staffJob.estimate_id, null, 'staff cannot link a quote to a job')
    assert.doesNotMatch(r.text, /unit_price/, 'the staff response carries no price')
    const ownerView = (await call(owner, `/api/jobs/${staffJob.id}`)).json
    assert.equal(ownerView.lines[0].unit_price, 12, 'the line is priced from the catalog, not from what staff sent')
    assert.equal(ownerView.lines[0].decoration_price, 0)
    assert.equal(ownerView.pricing.total, 120)

    // Staff may name someone else, and may add a walk-in customer from the job form.
    r = await call(staff, '/api/jobs', { contact_id: contact.id, title: 'For someone else', assigned_to: 'Owner' })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.assigned_to, 'Owner')
    r = await call(staff, '/api/contacts', { name: 'Walk-in', phone: '9812345678', payment_term: 'net_30', tax_exempt: true, amount_due: 999 })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.name, 'Walk-in')
    assert.doesNotMatch(r.text, /payment_term|tax_exempt|amount_due/, 'the walk-in response carries no financial settings')
    const walkInId = r.json.id
    const walkInOwnerView = (await call(owner, `/api/contacts/${walkInId}`)).json.contact
    assert.equal(walkInOwnerView.payment_term, 'net_15', 'staff cannot choose the customer’s payment terms')
    assert.equal(walkInOwnerView.tax_exempt, 0, 'staff cannot change tax settings')
    r = await call(staff, '/api/jobs', { contact_id: walkInId, title: 'Walk-in job' })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.contact_id, walkInId)

    // The pickers staff need for the job form carry no purchase money. The Products screen shows
    // staff stock + selling price only — costs and vendor pricing stay manager-only.
    r = await call(staff, '/api/contacts')
    assert.equal(r.status, 200, r.text)
    assert.doesNotMatch(r.text, /lifetime_value|"balance"|payment_term|tax_exempt|billing_mode/, 'the customer list shows no money or financial settings')
    r = await call(staff, '/api/products')
    assert.equal(r.status, 200, r.text)
    assert.match(r.text, /"selling_price":12/, 'staff see the selling price on the Products screen')
    assert.doesNotMatch(r.text, /"cost"|cost_price|fallback_cost|cost_source/, 'the product list shows no purchase cost')
    r = await call(staff, '/api/decorations/picker')
    assert.equal(r.status, 200, r.text)
    assert.doesNotMatch(r.text, /"(?:price|setup)"\s*:/, 'the decoration picker shows no unit or setup charge')

    // A manager still sets prices, and still gets the old refusals.
    r = await call(owner, '/api/jobs', { contact_id: contact.id, title: 'Manager job', decoration_qty: 10,
      line_sizes: [{ product_id: product.id, description: 'Flat F1 Catalog tee', sizes: {}, qty: 10, unit_price: 999,
        decoration_price: 7, decoration_flat: 3, size_upcharges: { XL: 2 }, price_source: 'manual' }] })
    assert.equal(r.status, 200, r.text)
    const managerJob = r.json
    assert.equal(managerJob.lines[0].unit_price, 999, 'a manager still sets the price')
    assert.equal((await call(owner, '/api/jobs', { title: 'x', contact_id: contact.id, estimate_id: 99999 })).status, 404)

    // Staff edit the job: title, notes and quantities change, the saved price does not, and a
    // figure sent with the edit is ignored.
    r = await call(staff, `/api/jobs/${managerJob.id}`, { title: 'Edited by staff', notes: 'Counted twice',
      line_sizes: [{ product_id: product.id, description: 'Flat F1 Catalog tee', sizes: {}, qty: 5, unit_price: 777,
        decoration_price: 333, decoration_flat: 222, total: 1, amount: 1, size_upcharges: { XL: 500 },
        product_snapshot: { id: product.id, name: 'Forged snapshot', selling_price: 1, cost: 1 } }] }, 'PUT')
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.title, 'Edited by staff')
    assert.equal(r.json.notes, 'Counted twice')
    const edited = (await call(owner, `/api/jobs/${managerJob.id}`)).json
    assert.equal(edited.lines[0].qty, 5, 'the quantity changed')
    assert.equal(edited.lines[0].unit_price, 999, 'the saved price survived the staff edit')
    assert.equal(edited.lines[0].decoration_price, 7, 'the saved decoration rate survived too')
    assert.equal(edited.lines[0].decoration_flat, 3, 'the saved flat charge survived too')
    assert.deepEqual(edited.lines[0].size_upcharges, { XL: 2 }, 'staff cannot replace saved size charges')
    assert.notEqual(edited.lines[0].product_snapshot.name, 'Forged snapshot', 'the saved catalog snapshot is retained')
    assert.equal(edited.lines[0].product_snapshot.selling_price, 12)
    assert.equal(edited.lines[0].total, undefined)
    assert.equal(edited.lines[0].amount, undefined)

    // Staff cannot delete a job, and cannot reach a single customer's record.
    assert.equal((await call(staff, `/api/jobs/${managerJob.id}`, null, 'DELETE')).status, 403)
    assert.equal((await call(staff, `/api/contacts/${contact.id}`)).status, 403)
  } finally {
    child.kill('SIGKILL')
    await once(child, 'exit').catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})
