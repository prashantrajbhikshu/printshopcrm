import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

/**
 * The employee's own jobs over HTTP: /api/staff feeds the "Assigned to" dropdown, and
 * /api/board?assignee=me is what the My jobs toggle asks for.
 *
 * jobs.assigned_to is free TEXT and always has been, so identity is the person's NAME or their
 * SIGN-IN EMAIL, compared without case. A shop that has been typing "marco@shop.test" into the
 * field for a year must not have to retype its board.
 */
const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })

test('staff list and "my jobs" over HTTP: free-text assignment, both spellings, no escalation', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-staff-http-'))
  const port = await freePort(), base = `http://127.0.0.1:${port}`
  const app = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '1', PSC_SECRET: 'staff-http-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''; app.stdout.on('data', (d) => { log += d }); app.stderr.on('data', (d) => { log += d })
  try {
    for (let i = 0; ; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch { /* not up yet */ }
      if (i > 150) throw new Error('server did not start:\n' + log)
      await new Promise((r) => setTimeout(r, 100))
    }
    const session = async (path, body) => {
      const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`)
      return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    }
    const call = async (cookie, path, body, method = body === undefined ? 'GET' : 'POST') => {
      const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      let json = null; try { json = await r.json() } catch { /* not JSON */ }
      return { status: r.status, json }
    }
    const jobs = (b) => b.columns.flatMap((c) => c.jobs)

    const owner = await session('/api/auth/signup', { shop_name: 'Staff Shop', owner_name: 'Ollie Owner', owner_email: 'ollie@example.test', password: 'fixture-pass-1' })
    // Signed out, the staff list is not something to hand out: it names every employee in the shop.
    // And "my jobs" is refused rather than guessed.
    let r = await call('', '/api/staff')
    assert.equal(r.status, 401)
    r = await call('', '/api/board?assignee=me')
    assert.equal(r.status, 401, 'the gate answers before the route does')

    const contact = await call(owner, '/api/contacts', { name: 'Acme Tees', email: 'acme@example.test' })
    assert.equal(contact.status, 200, JSON.stringify(contact.json))
    const cid = contact.json.id

    const marcoId = (await call(owner, '/api/members', { name: 'Marco Rossi', email: 'marco@example.test', password: 'fixture-pass-2', role: 'staff' })).json.id
    await call(owner, '/api/members', { name: 'Priya Shah', email: 'priya@example.test', password: 'fixture-pass-3', role: 'staff' })

    // The dropdown's source. Staff only — no emails, no roles, nothing a manager screen would need.
    r = await call(owner, '/api/staff')
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.members.map((m) => m.name).sort(), ['Marco Rossi', 'Ollie Owner', 'Priya Shah'])
    assert.deepEqual(Object.keys(r.json.members[0]).sort(), ['id', 'name'], 'the picker needs a name, not a personnel file')
    assert.deepEqual(r.json.known, [], 'nothing has been assigned yet')
    assert.equal(r.json.me.email, 'ollie@example.test')

    // Two jobs for Marco, written two different ways. A third for someone else.
    const mk = async (title, assigned_to) => {
      const j = await call(owner, '/api/jobs', { title, contact_id: cid, assigned_to })
      assert.equal(j.status, 200, JSON.stringify(j.json))
      return j.json.id
    }
    const byName = await mk('Aprons', 'Marco Rossi')
    const byEmail = await mk('Hats', 'marco@example.test')
    const byOther = await mk('Banners', 'Priya Shah')
    // A name that is nobody's login is still accepted — the field is free text and a temp is real.
    const byTemp = await mk('Shorts', 'Agency Temp')

    // The owner's perspective: everyone's board, with every spelling offered as a filter.
    r = await call(owner, '/api/board')
    assert.equal(r.status, 200)
    assert.equal(jobs(r.json).length, 4)
    // One person, one entry: Marco's two spellings must not become two half-boards in the picker.
    assert.deepEqual(r.json.assignees.sort(), ['Agency Temp', 'Marco Rossi', 'Priya Shah'])
    assert.equal(r.json.staffed, 3)
    assert.equal(r.json.mine, 0, 'the owner has assigned nothing to themselves')
    assert.equal(r.json.unassigned, 0)
    r = await call(owner, '/api/board?assignee=Marco%20Rossi')
    assert.deepEqual(jobs(r.json).map((j) => j.id).sort(), [byName, byEmail].sort(), 'picking a name shows both spellings of that person')
    // A name that was only ever typed as an email still resolves to the same person.
    r = await call(owner, '/api/board?assignee=marco@example.test')
    assert.deepEqual(jobs(r.json).map((j) => j.id).sort(), [byName, byEmail].sort(), 'and so does the email they typed it as')

    // Marco's own board: the toggle's request.
    const marco = await session('/api/auth/login', { email: 'marco@example.test', password: 'fixture-pass-2' })
    r = await call(marco, '/api/board?assignee=me')
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.deepEqual(r.json.me, { id: marcoId, name: 'Marco Rossi', email: 'marco@example.test' })
    assert.equal(r.json.mine, 2)
    assert.equal(r.json.staffed, 3)
    assert.deepEqual(jobs(r.json).map((j) => j.id).sort(), [byName, byEmail].sort())
    assert.equal(r.json.counts.all, 2, 'the counts describe the filtered board, not the whole shop')

    // Everyone is still one request away, and it says which of them are Marco's.
    r = await call(marco, '/api/board')
    assert.equal(jobs(r.json).length, 4)
    assert.equal(r.json.mine, 2, 'the highlight works whether or not the filter is on')

    // Nor is this an escalation: a staff member cannot read the member admin screen, but can still
    // find out who to hand a job to.
    assert.equal((await call(marco, '/api/members')).status, 403)
    assert.equal((await call(marco, '/api/staff')).status, 200)

    // A member with a capitalised, padded spelling of their own email still recognises their work:
    // the shop typed it by hand, and the comparison is the server's, not the browser's.
    await call(owner, `/api/jobs/${byTemp}`, { assigned_to: '  MARCO@EXAMPLE.TEST ' }, 'PUT')
    r = await call(marco, '/api/board?assignee=me')
    assert.deepEqual(jobs(r.json).map((j) => j.id).sort(), [byName, byEmail, byTemp].sort(), 'case and padding must not hide someone\'s own work')

    // A picker left on somebody who has since left the shop, or a stale bookmark: refuse plainly
    // rather than answering a plausible empty board. The screen falls back to Everyone.
    r = await call(owner, '/api/board?assignee=Nobody%20Here')
    assert.equal(r.status, 400)
    assert.equal(r.json.code, 'unknown_assignee')
    assert.match(r.json.error, /Nobody Here/)
    // …and a name the screen COULD have offered is answered normally. "This person has nothing for
    // you today" is a real answer; "nobody here is called that" is the refusal above.
    r = await call(owner, '/api/board?assignee=Priya%20Shah')
    assert.equal(r.status, 200)
    assert.deepEqual(jobs(r.json).map((j) => j.id), [byOther])
    // A staff member the board does not show today is still a real person, so filtering by them is
    // an empty board, not a refusal — the picker is built from assignments, the staff list is not.
    r = await call(owner, '/api/board?assignee=Ollie%20Owner')
    assert.equal(r.status, 200)
    assert.equal(jobs(r.json).length, 0)

    // The picker's names come from jobs that are still on a board: a name that only appears on
    // finished work is not offered for new work, and the dropdown does not grow with closed jobs.
    const done = await mk('Completed run', 'Ghost')
    assert.equal((await call(owner, '/api/board')).status, 200)
    assert.ok((await call(owner, '/api/staff')).json.known.includes('Ghost'), 'it is on an active job, so it is offered')
    // Completing a job is a stage change, not a status field on the edit form.
    const fin = await call(owner, `/api/jobs/${done}/stage`, { stage: 'complete' }, 'PATCH')
    assert.equal(fin.status, 200, JSON.stringify(fin.json))
    const after = (await call(owner, '/api/staff')).json
    assert.equal(after.known.includes('Ghost'), false, 'a name that only appears on finished jobs is not offered')
    assert.ok(after.members.some((m) => m.name === 'Marco Rossi'), 'the staff list itself is unaffected')

    // Someone with no work of their own gets a board that is empty but not broken — the client needs
    // mine:0 to say "nothing yet" instead of an error.
    const priya = await session('/api/auth/login', { email: 'priya@example.test', password: 'fixture-pass-3' })
    r = await call(priya, '/api/board?assignee=me')
    assert.equal(r.status, 200)
    assert.equal(r.json.mine, 1)
  } finally {
    app.kill('SIGTERM')
    rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * A shop that has never turned logins on: there is no list of people, only the names already typed
 * into Assigned to. The field must stay usable, so those names ARE the options — and "my jobs" is
 * answered with a clear "there is no you here", not an empty board that looks broken.
 */
test('without logins: the names already on the board are the picker, and "me" says who is missing', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-staff-solo-'))
  const port = await freePort(), base = `http://127.0.0.1:${port}`
  const app = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '', PSC_SECRET: 'staff-solo-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''; app.stdout.on('data', (d) => { log += d }); app.stderr.on('data', (d) => { log += d })
  try {
    for (let i = 0; ; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch { /* not up yet */ }
      if (i > 150) throw new Error('server did not start:\n' + log)
      await new Promise((r) => setTimeout(r, 100))
    }
    const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
      const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      let json = null; try { json = await r.json() } catch { /* not JSON */ }
      return { status: r.status, json }
    }
    let r = await call('/api/staff')
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.members, [])
    assert.deepEqual(r.json.known, [])
    assert.equal(r.json.auth, false)
    assert.equal(r.json.me, null)

    const cid = (await call('/api/contacts', { name: 'Solo Customer' })).json.id
    await call('/api/jobs', { title: 'One', contact_id: cid, assigned_to: 'Marco' })
    await call('/api/jobs', { title: 'Two', contact_id: cid, assigned_to: 'Dee' })
    await call('/api/jobs', { title: 'Three', contact_id: cid, assigned_to: 'Marco' })
    await call('/api/jobs', { title: 'Four', contact_id: cid })

    r = await call('/api/staff')
    assert.deepEqual(r.json.known, ['Dee', 'Marco'], 'distinct, sorted, and only names actually used')
    r = await call('/api/board')
    assert.equal(r.json.unassigned, 1)
    assert.equal(r.json.staffed, 0, 'no logins means no one is "signed in"')
    assert.equal(r.json.me, null)

    r = await call('/api/board?assignee=me')
    assert.equal(r.status, 400)
    assert.equal(r.json.code, 'no_member', 'the toggle must never be sent by a browser that has no member, but the API says so plainly if it is')
    assert.match(r.json.error, /sign in/i)
  } finally {
    app.kill('SIGTERM')
    rmSync(dir, { recursive: true, force: true })
  }
})
