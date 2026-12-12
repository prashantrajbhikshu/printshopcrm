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
    const machineId = Number(db.prepare('INSERT INTO costing_machines(name,method,hourly_cost,output_hour,setup_minutes) VALUES(?,?,?,?,?)').run('Foil press','Foil',18,240,7).lastInsertRowid)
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
    method.subtypes = [{ id: 'foil-sub', name: 'Hot foil', active: true, machine_id: machineId }, { id: 'manual-sub', name: 'Manual', active: true, machine_id: null }]
    const bad = structuredClone(data)
    bad.methods[0].materials[0].id = 'not-linked'
    await call('PUT', path, bad, 'manager', 400)
    assert.equal((await call('PUT', path, data)).revision, 1)
    const options = await call('GET', '/api/decorations/options')
    assert.deepEqual(options.methods.find(m=>m.id==='custom').subtypes,[{id:'foil-sub',name:'Hot foil'},{id:'manual-sub',name:'Manual'}])
    const managerCatalog = await call()
    assert.equal(managerCatalog.machines.find(m=>m.id===machineId).output_hour,240)
    const invalidMachine = structuredClone(managerCatalog)
    invalidMachine.methods.find(m=>m.id==='custom').subtypes[0].machine_id=999999
    await call('PUT',path,invalidMachine,'manager',400)
    await call('PUT', path, data, 'owner', 409)
    await call('DELETE', `/api/matrices/${matrix.id}`, undefined, 'manager', 409)
    assert.equal((await call('GET', path, undefined, otherToken)).methods.some(m => m.name === method.name), false)
    assert.equal(snapshot(), before)
    const customer = await call('POST','/api/contacts',{name:'Decoration workflow buyer'})
    const createdJob = await call('POST','/api/jobs',{contact_id:customer.id,title:'Hot foil card',decoration_id:'custom',decoration_subtype_id:'foil-sub',quantities:'20'})
    assert.equal(createdJob.decoration,'Book finishing')
    assert.equal(createdJob.decoration_subtype,'Hot foil')
    const editedJob = await call('PUT',`/api/jobs/${createdJob.id}`,{decoration_id:'custom',decoration_subtype_id:'manual-sub',title:'Manual foil card'})
    assert.equal(editedJob.decoration_subtype,'Manual')
    const quote=await call('POST','/api/estimates',{contact_id:customer.id,items:[{description:'Card run',qty:20,unit_price:5,taxable:true,decoration_id:'custom',decoration_subtype_id:'foil-sub'}]})
    assert.equal(quote.items[0].decoration,'Book finishing')
    assert.equal(quote.items[0].decoration_subtype,'Hot foil')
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
    const historical = [{description:'Foil run',qty:20,unit_price:5,decoration:'Book finishing',decoration_id:'custom',decoration_subtype:'Hot foil',decoration_subtype_id:'foil-sub'}]
    const estimateId = Number(db.prepare('INSERT INTO estimates(estimate_number,status,items) VALUES(?,?,?)').run('DECORATION-HISTORY','sent',JSON.stringify(historical)).lastInsertRowid)
    const jobId = Number(db.prepare('INSERT INTO jobs(job_number,title,decoration,decoration_id,decoration_subtype_id,decoration_subtype) VALUES(?,?,?,?,?,?)').run('DECORATION-JOB','Foil run','Book finishing','custom','foil-sub','Hot foil').lastInsertRowid)
    const removed = structuredClone(await call('GET',path,undefined,'owner'))
    removed.methods=removed.methods.filter(m=>m.id!=='custom')
    assert.equal((await call('PUT',path,removed,'owner')).revision,3)
    const remaining=JSON.parse(db.prepare('SELECT items FROM estimates WHERE id=?').get(estimateId).items)[0]
    assert.equal(remaining.decoration_id,undefined)
    assert.equal(remaining.decoration_subtype,undefined)
    const historicalJob=db.prepare('SELECT decoration,decoration_id,decoration_subtype FROM jobs WHERE id=?').get(jobId)
    assert.equal(historicalJob.decoration,'')
    assert.equal(historicalJob.decoration_id,null)
    assert.equal(historicalJob.decoration_subtype,null)
    await call('DELETE', '/api/pricebook?name=Fold%2FBind', undefined, 'manager', 409)
    await call('DELETE', `/api/matrices/${matrix.id}`)
  } finally {
    await server.close(); control?.close(); db?.close(); rmSync(tmp, { recursive: true, force: true })
  }
})
