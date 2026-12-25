import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString()
const uploads = () => new Set(readdirSync(join(ROOT, 'public/uploads')))

test('damage: staff report it on a job, a manager approves it, and only then is it a loss', { timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-waste-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '1', PSC_SECRET: 'waste-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: 'ignore',
  })
  const before = uploads()
  try {
    for (let i = 0; i < 200; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 100))
    }
    const call = async (cookie, path, body, method = body ? 'POST' : 'GET') => {
      const form = body instanceof FormData
      const r = await fetch(base + path, { method, headers: { Cookie: cookie, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : body && JSON.stringify(body) })
      const text = await r.text()
      let json = null
      try { json = JSON.parse(text) } catch { /* not JSON */ }
      return { status: r.status, json, text, type: r.headers.get('content-type'), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }
    }
    const ok = async (...args) => { const r = await call(...args); assert.ok(r.status < 300, `${args[1]}: ${r.status} ${r.text}`); return r.json }

    const owner = (await call('', '/api/auth/signup', { shop_name: 'Fixture', owner_name: 'Asha', email: 'owner@example.test', password: 'fixture-pass-1' })).cookie
    for (const [name, email] of [['Sita', 'sita@example.test'], ['Hari', 'hari@example.test']]) await ok(owner, '/api/members', { name, email, password: 'fixture-pass-2', role: 'staff' })
    const login = async (email) => (await call('', '/api/auth/login', { email, password: 'fixture-pass-2' })).cookie
    const sita = await login('sita@example.test'), hari = await login('hari@example.test')

    const config = await ok(owner, '/api/costing/config')
    const sitaId = config.members.find((m) => m.name === 'Sita').id
    await ok(owner, '/api/costing/config', { settings: { hours_day: 8, days_week: 5, productive_pct: 75, overhead_month: 0 }, employees: [{ member_id: sitaId, hourly_cost: 150 }] }, 'PUT')
    const machine = await ok(owner, '/api/costing/machines', { name: 'Heat press 1', method: 'DTF', hourly_cost: 300, output_hour: 60, setup_minutes: 10, hours_week: 40 })
    const shirt = (await ok(owner, '/api/garments', { name: 'Black tee', cost: 400, stock: 100 })).garment
    const contact = await ok(owner, '/api/contacts', { name: 'Customer' })
    const job = await ok(owner, '/api/jobs', { title: 'Team shirts', garment: 'black tee', contact_id: contact.id, decoration: 'DTF Print', decoration_subtype: 'With heat transfer', sizes: { M: 20 } })
    const stock = async () => (await ok(owner, `/api/garments/${shirt.id}/stock`)).garment.stock
    assert.equal(await stock(), 100)

    const report = { job_id: job.id, machine_id: machine.id, garment_id: shirt.id, decoration: 'DTF Print', decoration_subtype: 'With heat transfer', quantity: 5, reason: 'misprint', occurred_at: ago(30), note: 'Ink smudged' }
    let first

    await t.test('the staff form gets names to choose from and no costs', async () => {
      const r = await call(sita, `/api/waste/options?job=${job.id}`)
      assert.equal(r.status, 200, r.text)
      assert.deepEqual(r.json.job.decorations, [{ decoration: 'DTF Print', subtype: 'With heat transfer' }])
      assert.deepEqual(r.json.job.product_ids, [shirt.id], 'a garment typed by name finds its product')
      assert.deepEqual(r.json.machines, [{ id: machine.id, name: 'Heat press 1' }])
      assert.ok(r.json.products.some((p) => p.id === shirt.id && p.name === 'Black tee'))
      assert.ok(r.json.decorations.some((d) => d.subtypes.length), 'the decoration sheet supplies the sub types')
      assert.equal(r.json.can_manage, false)
      assert.deepEqual(r.json.members, [])
      assert.doesNotMatch(r.text, /cost|price|hourly|"stock"/)
    })

    await t.test('a staff report waits: no loss, no stock moved, no money returned, whatever they send', async () => {
      const r = await call(sita, '/api/waste', { ...report, request_key: 'k1', status: 'approved', approve: true, member_id: 1, unit_product_cost: 9999, take_stock: true })
      assert.equal(r.status, 201, r.text)
      first = r.json.entry
      assert.equal(first.status, 'pending')
      assert.equal(first.member_name, 'Sita', 'the person reporting is the person on the entry')
      assert.equal(first.job_number, job.job_number)
      assert.doesNotMatch(r.text, /9999|loss|unit_|stock/)
      assert.equal(await stock(), 100)
      const tab = await ok(owner, '/api/waste')
      assert.deepEqual(tab.summary, { entries: 0, pieces: 0, loss_amount: 0 })
      assert.equal(tab.pending.total, 1)
    })

    await t.test('a send repeated after a dropped answer does not add a second report', async () => {
      const again = await call(sita, '/api/waste', { ...report, request_key: 'k1' })
      assert.equal(again.status, 200)
      assert.equal(again.json.entry.id, first.id)
      assert.equal((await ok(owner, '/api/waste')).pending.total, 1)
    })

    await t.test('staff are refused the list, the totals, the costs and every decision', async () => {
      for (const [path, method] of [['/api/waste'], ['/api/waste/export.csv'], ['/api/waste/costs'], [`/api/waste/${first.id}`], [`/api/waste/${first.id}`, 'PUT'], [`/api/waste/${first.id}/reject`, 'POST'], [`/api/waste/${first.id}/void`, 'POST']])
        assert.equal((await call(sita, path, method ? { revision: 1, reason: 'x' } : undefined, method)).status, 403, `${method || 'GET'} ${path}`)
      assert.equal((await ok(sita, '/api/chrome/badges')).waste_pending, undefined)
      assert.equal((await ok(owner, '/api/chrome/badges')).waste_pending, 1)
    })

    await t.test('on a job, staff see their own reports and not a colleague’s', async () => {
      const mine = await call(sita, `/api/waste/jobs/${job.id}`)
      assert.deepEqual(mine.json.rows.map((x) => x.id), [first.id])
      assert.doesNotMatch(mine.text, /loss|unit_|cost/)
      assert.deepEqual((await ok(hari, `/api/waste/jobs/${job.id}`)).rows, [])
      const history = (await ok(sita, `/api/jobs/${job.id}`)).activities.map((a) => a.description).join('\n')
      assert.match(history, /Damage reported: 5 pieces — Misprint on Heat press 1/)
    })

    await t.test('staff must report from a job; damage without one is a manager’s to add', async () => {
      const r = await call(sita, '/api/waste', { ...report, job_id: null })
      assert.equal(r.status, 400)
      assert.equal(r.json.code, 'job_required')
    })

    await t.test('the form refuses what cannot be true', async () => {
      for (const [change, message] of [...[0, 2.5, null, '', 'five', '-3', '5-6', '24x36', '2 dozen', '1000001'].map((quantity) => [{ quantity }, /whole number/]), [{ reason: 'bored' }, /reason/], [{ occurred_at: ago(-120) }, /future/], [{ occurred_at: 'yesterday' }, /date and time/], [{ machine_id: 999 }, /machine/], [{ garment_id: 99999 }, /product/], [{ job_id: 99999 }, /not found/]]) {
        const r = await call(sita, '/api/waste', { ...report, ...change })
        assert.ok(r.status >= 400 && r.status < 500, JSON.stringify(change))
        assert.match(r.json.error, message)
      }
    })

    await t.test('the suggested cost is what a piece cost the shop, and says what is missing', async () => {
      const { costs, entry } = await ok(owner, `/api/waste/${first.id}`)
      assert.equal(costs.unit_product_cost.unit, 400)
      assert.equal(costs.unit_machine_cost.unit, 5, '300 an hour over 60 pieces')
      assert.equal(costs.unit_labor_cost.unit, 2.5, 'Sita’s 150 an hour over 60 pieces')
      assert.deepEqual(costs.unit_material_cost, { unit: null, source: 'not_set' })
      assert.equal(entry.estimate_complete, false)
      assert.equal(entry.estimated_loss, 2037.5)
    })

    await t.test('approving fixes the loss and takes the blanks out of stock once', async () => {
      const body = { ...report, member_id: sitaId, approve: true, take_stock: true, unit_product_cost: 400, unit_material_cost: 40, unit_machine_cost: 5, unit_labor_cost: 2.5 }
      const out = await ok(owner, `/api/waste/${first.id}`, { ...body, revision: 1 }, 'PUT')
      assert.equal(out.entry.status, 'approved')
      assert.equal(out.entry.loss_amount, 2237.5)
      assert.equal(await stock(), 95)
      const stale = await call(owner, `/api/waste/${first.id}`, { ...body, revision: 1 }, 'PUT')
      assert.equal(stale.status, 409, 'a second manager with the old form is told, not obeyed')
      assert.equal(await stock(), 95)

      const tab = await ok(owner, '/api/waste')
      assert.deepEqual(tab.summary, { entries: 1, pieces: 5, loss_amount: 2237.5 })
      assert.deepEqual(tab.by_machine, [{ name: 'Heat press 1', entries: 1, pieces: 5, loss_amount: 2237.5 }])
      assert.equal(tab.by_reason[0].name, 'Misprint')
      assert.equal(tab.by_product[0].name, 'Black tee')
      assert.equal(tab.by_decoration[0].name, 'DTF Print · With heat transfer')
      assert.equal(tab.by_month.length, 12)
      assert.equal(tab.by_month.at(-1).loss_amount, 2237.5)
      const next = await ok(owner, `/api/waste/costs?decoration=dtf%20print&subtype=With%20heat%20transfer`)
      assert.deepEqual(next.costs.unit_material_cost, { unit: 40, source: 'last_approved' }, 'the ink cost is remembered for the same decoration')
      assert.doesNotMatch((await call(sita, `/api/jobs/${job.id}`)).text, /2237|2,237/)
    })

    await t.test('correcting the quantity moves only the difference, and voiding returns the stock', async () => {
      let entry = (await ok(owner, `/api/waste/${first.id}`)).entry
      const edit = { ...report, quantity: 8, member_id: sitaId, take_stock: true, unit_product_cost: 400, unit_material_cost: 40, unit_machine_cost: 5, unit_labor_cost: 2.5 }
      entry = (await ok(owner, `/api/waste/${first.id}`, { ...edit, revision: entry.revision }, 'PUT')).entry
      assert.equal(entry.loss_amount, 3580)
      assert.equal(await stock(), 92)
      assert.equal((await call(owner, `/api/waste/${first.id}/void`, { revision: entry.revision, reason: '  ' })).status, 400, 'a void needs its reason')
      const { entry: gone, events } = await ok(owner, `/api/waste/${first.id}/void`, { revision: entry.revision, reason: 'Counted twice' })
      assert.equal(gone.status, 'void')
      assert.equal(await stock(), 100)
      assert.deepEqual((await ok(owner, '/api/waste')).summary, { entries: 0, pieces: 0, loss_amount: 0 })
      assert.deepEqual(events.map((e) => e.action), ['voided', 'recosted', 'edited', 'approved', 'reported'])
      assert.equal((await call(owner, `/api/waste/${first.id}`, { ...edit, revision: gone.revision }, 'PUT')).status, 409)
    })

    await t.test('a rejected report never counts, and a manager’s own entry without a job counts at once', async () => {
      const second = (await ok(hari, '/api/waste', { ...report, reason: 'supplier_defect', quantity: '2 pcs' })).entry
      assert.equal(second.quantity, '2 pcs', 'the quantity is kept as typed'); assert.equal(second.pieces, 2)
      assert.equal((await ok(owner, `/api/waste/${second.id}/reject`, { revision: 1, reason: 'Same as another report' })).entry.status, 'rejected')
      assert.equal(await stock(), 100)
      const own = await ok(owner, '/api/waste', { occurred_at: ago(5), quantity: 3, reason: 'damaged', garment_id: shirt.id, take_stock: false, unit_product_cost: 400 })
      assert.equal(own.entry.status, 'approved')
      assert.equal(await stock(), 100, 'stock stays when the manager says so')
      const tab = await ok(owner, '/api/waste')
      assert.equal(tab.summary.loss_amount, 1200)
      assert.equal(tab.by_machine[0].name, 'No machine')
      assert.equal(tab.total, 3, 'every entry stays in the list')
      assert.equal((await ok(owner, '/api/waste?status=rejected')).rows[0].id, second.id)
      assert.equal((await ok(owner, '/api/waste?q=100%25')).total, 0, 'a percent sign is text, not a wildcard')
      assert.equal((await ok(owner, '/api/waste?status=rejected')).summary.loss_amount, 1200, 'filtering the list does not change the totals')
    })

    await t.test('a photo is kept with its report and served to the shop; anything else is refused and removed', async () => {
      const send = (bytes, name, type, entry = report) => { const f = new FormData(); f.append('entry', JSON.stringify(entry)); f.append('photo', new Blob([bytes], { type }), name); return f }
      const start = uploads().size
      const bad = await call(sita, '/api/waste', send(Buffer.from('<svg onload=alert(1)>'), 'x.png', 'image/png'))
      assert.equal(bad.status, 400)
      assert.match(bad.json.error, /PNG, JPG or WebP/)
      assert.equal((await call(sita, '/api/waste', send(PNG, 'ok.png', 'image/png', { ...report, quantity: 0 }))).status, 400)
      assert.equal(uploads().size, start, 'refused uploads leave no file behind')
      const good = await ok(sita, '/api/waste', send(PNG, 'ok.png', 'image/png'))
      const photo = await call(owner, good.entry.photo_url)
      assert.equal(photo.status, 200)
      assert.match(photo.type, /image\/png/)
      assert.equal((await fetch(base + good.entry.photo_url)).status, 404, 'not to the public')
    })

    await t.test('the form is told the machine the job ran on, even one retired since, and who supplied the blanks', async () => {
      const mug = await ok(owner, '/api/jobs', { title: 'Mugs', contact_id: contact.id, decoration: 'UV Printing' })
      const onJob = async () => (await ok(sita, `/api/waste/options?job=${mug.id}`)).job
      assert.deepEqual(await onJob(), { id: mug.id, job_number: mug.job_number, title: 'Mugs', garment: '', decorations: [{ decoration: 'UV Printing', subtype: '' }], product_ids: [], machine_ids: [], customer_supplied: false })
      const old = await ok(owner, '/api/costing/machines', { name: 'Old press', method: 'UV', hourly_cost: 100, output_hour: 10, setup_minutes: 0, hours_week: 40 })
      const revision = async () => (await ok(owner, `/api/costing/jobs/${mug.id}`)).revision
      const operation = { member_id: sitaId, units: 10, planned_minutes: null, actual_minutes: null, good_units: null, note: '' }
      await ok(owner, `/api/costing/jobs/${mug.id}/operations`, { ...operation, machine_id: old.id, revision: await revision() })
      assert.deepEqual((await onJob()).machine_ids, [old.id])
      await ok(owner, `/api/costing/machines/${old.id}`, { name: 'Old press', method: 'UV', hourly_cost: 100, output_hour: 10, setup_minutes: 0, hours_week: 40, active: false, revision: old.revision }, 'PUT')
      const after = await ok(sita, `/api/waste/options?job=${mug.id}`)
      assert.deepEqual(after.job.machine_ids, [old.id])
      assert.ok(after.machines.some((m) => m.id === old.id))
      assert.ok(!(await ok(sita, `/api/waste/options?job=${job.id}`)).machines.some((m) => m.id === old.id), 'other jobs are not offered a retired machine')
      const sent = await ok(sita, '/api/waste', { job_id: mug.id, machine_id: old.id, quantity: '1', reason: 'damaged', occurred_at: ago(5) })
      assert.equal(sent.entry.machine_name, 'Old press')
      const refused = await call(sita, '/api/waste', { ...report, machine_id: old.id })
      assert.equal(refused.status, 400, refused.text)
      await ok(owner, `/api/costing/jobs/${mug.id}`, { customer_supplied: true, material_cost: null, consumable_cost: null, other_cost: 0, revision: await revision() }, 'PUT')
      assert.equal((await onJob()).customer_supplied, true)
    })

    await t.test('the CSV carries the same rows and defuses formulas', async () => {
      await ok(owner, '/api/waste', { occurred_at: ago(5), quantity: 1, reason: 'damaged', note: '=1+1', unit_product_cost: 10 })
      const csv = await call(owner, '/api/waste/export.csv')
      assert.match(csv.type, /text\/csv/)
      assert.match(csv.text, /'=1\+1/)
      assert.match(csv.text, /Black tee,3,3,Damaged/)
    })

    await t.test('deleting the job keeps the damage record and its job number', async () => {
      const r = await call(owner, `/api/jobs/${job.id}`, undefined, 'DELETE')
      assert.equal(r.status, 200, r.text)
      const { entry } = await ok(owner, `/api/waste/${first.id}`)
      assert.equal(entry.job_id, null)
      assert.equal(entry.job_number, job.job_number)
    })
  } finally {
    child.kill('SIGKILL')
    await once(child, 'exit').catch(() => {})
    rmSync(dir, { recursive: true, force: true })
    for (const f of uploads()) if (!before.has(f)) rmSync(join(ROOT, 'public/uploads', f), { force: true })
  }
})

test('Waste & Damage is a manager tool, and staff reach the report from the job, the work sheet and Floor Mode', () => {
  const read = (p) => readFileSync(join(ROOT, p), 'utf8')
  const app = read('public/js/app.js')
  assert.match(app.slice(app.indexOf('const TOOLS = [')), /href: '\/waste'[^}]*manage: true/)
  const staff = app.slice(app.indexOf('const STAFF_NAV = ['), app.indexOf('const isStaff'))
  assert.doesNotMatch(staff, /waste/)
  assert.match(read('public/index.html'), /\/css\/waste\.css\?v=__ASSET_V__/)
  for (const view of ['board', 'production', 'scan']) assert.match(read(`public/js/views/${view}.js`), /reportDamage\(\{ jobId/, view)
})
