import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHttpTestServer } from './helpers/http-test-server.mjs'
import { newMethod } from '../public/js/shared/decorations.js'

test('decoration setup is scoped, versioned and additive; preview writes neither prices nor orders', { timeout: 120000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'psc-methods-')), dest = join(tmp, 'demo')
  const server = await createHttpTestServer()
  let control, db
  try {
    const build = spawnSync(process.execPath, ['bin/demo.mjs', dest, String(server.port)], { encoding: 'utf8', timeout: 90000 })
    assert.equal(build.status, 0, build.stderr)
    const env = JSON.parse(readFileSync(join(dest, 'demo-env.json'), 'utf8'))
    // Arena's preview runs inside a cross-site iframe: opt into Secure/SameSite=None there while
    // keeping the default session-cookie policy unchanged for regular self-hosted installs.
    env.PSC_TRUST_PROXY = '1'
    env.PSC_COOKIE_SAMESITE = 'none'
    control = new DatabaseSync(join(dest, 'data/control.db'))
    const owner = control.prepare('SELECT * FROM members LIMIT 1').get()
    const sessions = control.prepare("INSERT INTO sessions(token,tenant_id,member_id,expires_at) VALUES(?,?,?,datetime('now','+1 hour'))")
    sessions.run('owner', owner.tenant_id, owner.id)
    for (const role of ['staff', 'manager']) {
      const m = control.prepare('INSERT INTO members(tenant_id,name,email,password_hash,role,status) VALUES(?,?,?,?,?,?)')
        .run(owner.tenant_id, role, `decoration-${role}@example.test`, owner.password_hash, role, 'active')
      sessions.run(role, owner.tenant_id, Number(m.lastInsertRowid))
    }
    db = new DatabaseSync(join(dest, 'data/tenants', readdirSync(join(dest, 'data/tenants'))[0], 'printshop.db'))
    db.exec('DROP TABLE decoration_catalog') // reopening a pre-catalog shop installs the new schema
    const other = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
      const t = await import('./lib/tenants.mjs')
      const tenant = await t.createTenant({shop_name:'Other',owner_email:'other@example.test',password:'synthetic-password'})
      t.createSession(tenant.id, t.firstOwnerId(tenant.id))`], { cwd: dest, env, encoding: 'utf8' })
    assert.equal(other.status, 0, other.stderr)
    const otherToken = control.prepare('SELECT token FROM sessions WHERE tenant_id!=? LIMIT 1').get(owner.tenant_id).token
    const start = () => server.start({ cwd: dest, env, args: ['--no-warnings', '--import', './bin/demo-network-guard.mjs', 'server.mjs'] })
    await start()
    const loginText = readFileSync(join(dest, 'LOGIN.txt'), 'utf8')
    const credentials = { email: loginText.match(/Email: (.+)/)[1], password: loginText.match(/Password: (.+)/)[1] }
    const signedIn = await fetch(server.base + '/api/auth/login', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' }, body: JSON.stringify(credentials) })
    assert.equal(signedIn.status, 200)
    const cookie = signedIn.headers.getSetCookie().find(v => v.startsWith('psc_session='))
    assert.match(cookie, /SameSite=None/)
    assert.match(cookie, /; Secure(?:;|$)/)
    const browserSession = await fetch(server.base + '/api/auth/me', { headers: {
      cookie: cookie.split(';')[0], 'sec-fetch-site': 'cross-site', 'x-forwarded-proto': 'https',
    } })
    assert.equal(browserSession.status, 200)
    assert.equal((await browserSession.json()).authed, true)
    const path = '/api/decorations', preview = path + '/preview'
    async function call(method = 'GET', url = path, body, token = 'manager', status = 200) {
      const r = await fetch(server.base + url, { method, headers: { 'content-type': 'application/json', cookie: `psc_session=${token}` }, body: JSON.stringify(body) })
      assert.equal(r.status, status, await r.clone().text())
      return r.json()
    }
    for (const [method, url] of [['GET', path], ['PUT', path], ['POST', preview]]) {
      await call(method, url, undefined, 'staff', 403)
      await call(method, url, undefined, 'no-session', 401)
    }
    await call('PUT', '/api/pricebook', { services: { 'Fold/Bind': { axis: 'flat', base: 10, minPerPiece: 2 } } })
    const { matrix } = await call('POST', '/api/matrices', { name: 'Binding', rows: ['1-9', '10+'], cols: ['Spiral', 'Staple'], cells: [[25, 6], [20, 4]] })
    const snapshot = () => JSON.stringify(['jobs', 'estimates', 'invoices', 'price_matrices', 'settings'].map(table => db.prepare('SELECT * FROM ' + table).all()))
    const before = snapshot()
    const data = await call()
    assert.equal(data.revision, 0)
    assert.ok(data.methods.some(m => m.name === 'Fold/Bind'))
    const original = data.methods.find(m => m.name === 'UV DTF')
    original.name = 'Transfers'; original.active = false
    const method = newMethod('custom', 'Book finishing')
    method.rules[0].charges.base = { source: 'matrix', id: matrix.id, unit: 'piece', column: '' }
    data.methods.unshift(method)
    data.materials = [{ id: 'paper', name: 'Text', active: true, grades: ['100', '150'], gradeLabel: 'GSM' }]
    method.materials = [{ id: 'paper', subtypes: [] }]
    const input = { qty: 15, material: 'paper', grade: '100', matrix: { base: { column: 'Spiral' } } }
    const payload = { method, materials: data.materials, input }
    assert.equal((await call('POST', preview, payload)).total, 300)
    assert.equal((await call()).revision, 0)
    await call('POST', preview, payload, otherToken, 400)
    const bad = structuredClone(data)
    bad.methods[0].materials[0].id = 'not-linked'
    await call('PUT', path, bad, 'manager', 400)
    assert.equal((await call('PUT', path, data)).revision, 1)
    await call('PUT', path, data, 'owner', 409)
    await call('DELETE', `/api/matrices/${matrix.id}`, undefined, 'manager', 409)
    assert.equal((await call('GET', path, undefined, otherToken)).methods.some(m => m.name === method.name), false)
    assert.equal(snapshot(), before)
    await server.stop(); await start()
    const reloaded = await call('GET', path, undefined, 'owner')
    assert.deepEqual(reloaded.methods, data.methods)
    assert.deepEqual(reloaded.materials, data.materials)
    assert.equal(reloaded.methods.some(m => m.name === 'UV DTF'), false)
    const charges = reloaded.methods[0].rules[0].charges
    charges.base = { source: 'book', service: 'Fold/Bind' }
    db.exec("CREATE TRIGGER abort_note BEFORE INSERT ON activities BEGIN SELECT RAISE(ABORT,'fixture rollback'); END")
    await call('PUT', path, reloaded, 'owner', 500)
    assert.deepEqual((await call()).methods, data.methods)
    db.exec('DROP TRIGGER abort_note')
    assert.equal((await call('PUT', path, reloaded, 'owner')).revision, 2)
    // A method the catalog already had cannot be deleted by leaving it out of the save: the ids are
    // referenced by saved quotes and jobs, so the server puts it back rather than refusing. It used
    // to refuse, and a client holding a short list then bricked the sheet — every retry re-sent the
    // same payload and every retry got the same 409.
    const dropped = structuredClone(await call())
    const gone = dropped.methods.find(m => m.id !== method.id)
    dropped.methods = dropped.methods.filter(m => m.id !== gone.id)
    const kept = await call('PUT', path, dropped, 'owner')
    assert.deepEqual(kept.kept, [gone.name], `the save must report that ${gone.name} was kept`)
    const stillThere = await call()
    assert.ok(stillThere.methods.some(m => m.id === gone.id), 'the omitted method is re-attached, unchanged')
    assert.deepEqual(stillThere.methods.find(m => m.id === gone.id), gone, 'and byte-for-byte as it was stored')

    // ...but switching it off is the supported way to remove a decoration, and it must survive a
    // reload with the row intact — this is what the sheet's "Remove decoration" button now does.
    const off = structuredClone(await call())
    const target = off.methods.find(m => m.id === gone.id)
    target.active = false
    await call('PUT', path, off, 'owner')
    const afterOff = await call()
    assert.equal(afterOff.methods.find(m => m.id === gone.id)?.active, false,
      'a hidden decoration stays on the sheet so it can be switched back on')
    assert.equal((await call('GET', path + '/picker')).decorations.some(m => m.id === gone.id), false,
      'a hidden decoration is not offered on estimates or jobs')
    const back = structuredClone(afterOff)
    back.methods.find(m => m.id === gone.id).active = true
    await call('PUT', path, back, 'owner')
    assert.equal((await call()).methods.find(m => m.id === gone.id)?.active, true)

    await call('DELETE', '/api/pricebook?name=Fold%2FBind', undefined, 'manager', 409)
    await call('DELETE', `/api/matrices/${matrix.id}`)
  } finally {
    await server.close(); control?.close(); db?.close(); rmSync(tmp, { recursive: true, force: true })
  }
})

test('a decoration switched off on the sheet is not offered by the price book either', { timeout: 120000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'psc-offered-')), dest = join(tmp, 'demo')
  const server = await createHttpTestServer()
  let control, db
  try {
    const build = spawnSync(process.execPath, ['bin/demo.mjs', dest, String(server.port)], { encoding: 'utf8', timeout: 90000 })
    assert.equal(build.status, 0, build.stderr)
    const env = JSON.parse(readFileSync(join(dest, 'demo-env.json'), 'utf8'))
    env.PSC_TRUST_PROXY = '1'; env.PSC_COOKIE_SAMESITE = 'none'
    control = new DatabaseSync(join(dest, 'data/control.db'))
    const owner = control.prepare('SELECT * FROM members LIMIT 1').get()
    control.prepare("INSERT INTO sessions(token,tenant_id,member_id,expires_at) VALUES(?,?,?,datetime('now','+1 hour'))")
      .run('owner', owner.tenant_id, owner.id)
    control.prepare("INSERT INTO sessions(token,tenant_id,member_id,expires_at) VALUES(?,?,?,datetime('now','+1 hour'))")
      .run('manager', owner.tenant_id, owner.id)
    db = new DatabaseSync(join(dest, 'data/tenants', readdirSync(join(dest, 'data/tenants'))[0], 'printshop.db'))
    await server.start({ cwd: dest, env, args: ['--no-warnings', '--import', './bin/demo-network-guard.mjs', 'server.mjs'] })
    const call = async (method, url, body, status = 200) => {
      const r = await fetch(server.base + url, { method, headers: { 'content-type': 'application/json', cookie: 'psc_session=manager' }, body: JSON.stringify(body) })
      assert.equal(r.status, status, await r.clone().text())
      return r.json()
    }
    const bookNames = async () => (await call('GET', '/api/pricebook')).services.map(s => s.name)
    // The wizard and the calculator both read this list, so a decoration hidden on the sheet used
    // to stay on them: the shop removed it and was still asked to quote it.
    const uvBefore = await bookNames()
    const sheet = await call('GET', '/api/decorations')
    const uv = sheet.methods.find(m => m.name === 'UV DTF')
    uv.active = false
    await call('PUT', '/api/decorations', sheet)
    const uvAfter = await bookNames()
    assert.ok(uvBefore.includes('UV DTF'), 'UV DTF starts offered')
    assert.ok(!uvAfter.includes('UV DTF'), 'hiding it on the sheet removes it from the price book list')
    assert.ok(uvAfter.includes('Screen Print'), 'and leaves the rest alone')
    // …and the picker agrees, so every surface tells the same story.
    const picked = await call('GET', '/api/decorations/picker')
    assert.ok(!picked.decorations.some(m => m.name === 'UV DTF'))
    // Switching it back on brings it back, so nothing is lost.
    const again = await call('GET', '/api/decorations')
    again.methods.find(m => m.name === 'UV DTF').active = true
    await call('PUT', '/api/decorations', again)
    assert.ok((await bookNames()).includes('UV DTF'))
  } finally {
    await server.close(); control?.close(); db?.close(); rmSync(tmp, { recursive: true, force: true })
  }
})
