import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHttpTestServer } from './helpers/http-test-server.mjs'

/**
 * Email is an OPTION, not a requirement.
 *
 * A shop that does not write to customers still has to be able to say what it did: quote them,
 * invoice them, chase them. The one switch is Settings → Customer documents → "Sending customer
 * documents", stored as `send_email` ('email' | 'log'). With 'log' every Send does its real job —
 * the status moves, the timeline records it, the message is rendered into the Outbox — and NOTHING
 * is emailed, so a customer with no address on file is not a reason to refuse.
 *
 * The tests below pin both halves. A send with no address must succeed with the switch off, and it
 * must still refuse with a code the screens can act on with the switch on — because the second is
 * the honesty rule: the app must never report a delivery it did not make, and a shop that has email
 * on expects Send to email.
 */
test('sending customer documents without email: marks sent, never mails, never demands an address', { timeout: 180000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'psc-email-optional-')), dest = join(tmp, 'demo'), server = await createHttpTestServer()
  let db
  try {
    const built = spawnSync(process.execPath, ['bin/demo.mjs', dest, String(server.port)], { cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 90000 })
    assert.equal(built.status, 0, built.stderr)
    const env = JSON.parse(readFileSync(join(dest, 'demo-env.json'), 'utf8'))
    db = new DatabaseSync(join(dest, 'data/tenants', readdirSync(join(dest, 'data/tenants'))[0], 'printshop.db'))
    db.exec('PRAGMA busy_timeout=5000')
    // Nothing may go out behind the test's back: this shop has no SMTP anyway, but an automation
    // firing mid-run would move rows the assertions read.
    db.exec('UPDATE automations SET enabled=0')
    await server.start({ cwd: dest, env, args: ['--no-warnings', '--import', './bin/demo-network-guard.mjs', 'server.mjs'] })
    const login = await fetch(server.base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dylan@example.test', password: readFileSync(join(dest, 'LOGIN.txt'), 'utf8').match(/Password: (.+)/)[1] }),
    })
    assert.equal(login.status, 200)
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    const req = async (method, path, body) => {
      const r = await fetch(server.base + path, {
        method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      let json = {}
      try { json = await r.json() } catch { /* 204 and HTML errors */ }
      return { status: r.status, json }
    }

    /* ---------- the switch ---------- */
    const settings = await req('GET', '/api/settings')
    // GET /api/settings answers {settings, members, role}; the save below answers the settings.
    assert.equal(settings.json.settings.send_email, 'email', 'email is the default: nothing changes for a shop that uses it')
    assert.equal((await req('PUT', '/api/settings', { send_email: 'sometimes' })).status, 400, 'a value that means nothing is refused, not coerced')
    const saved = await req('PUT', '/api/settings', { send_email: 'log' })
    assert.equal(saved.status, 200, JSON.stringify(saved.json))
    assert.equal(saved.json.send_email, 'log')
    const notify = await req('GET', '/api/notify/status')
    assert.equal(notify.json.send_email, 'log', 'the screens read this to say what Send will do before it is pressed')

    // A customer with NO email address at all — a walk-in who pays at the counter.
    const made = await req('POST', '/api/contacts', { name: 'No Mail Counter Customer' })
    const contactId = made.json.id
    assert.ok(contactId)
    const estimate = await req('POST', '/api/estimates', { contact_id: contactId, items: [{ description: '48 tees', unit_price: 11 }] })
    assert.equal(estimate.status, 200, JSON.stringify(estimate.json))
    const estimateId = estimate.json.id
    const detail = await req('GET', `/api/estimates/${estimateId}`)

    /* ---------- sending the quote ---------- */
    const sent = await req('POST', `/api/estimates/${estimateId}/send`, { recipient_revision: detail.json.recipient_revision })
    assert.equal(sent.status, 200, `a quote must send with no address on file: ${JSON.stringify(sent.json)}`)
    assert.equal(sent.json.delivered, false, 'and it must not claim a delivery')
    assert.equal(sent.json.send_email, 'log')
    assert.ok(sent.json.share_url, 'the shop gets the one link it needs to text or print')
    assert.equal(sent.json.estimate.status, 'sent', 'the status is the real outcome of the press')
    assert.ok(db.prepare('SELECT sent_at FROM estimates WHERE id=?').get(estimateId).sent_at, 'and it is stamped')
    const row = db.prepare('SELECT via,to_email,delivered FROM email_log WHERE estimate_id=? ORDER BY id DESC').get(estimateId)
    assert.ok(row, 'the message is still rendered and recorded — the shop keeps a record of what it said')
    assert.equal(row.via, 'recorded', 'recorded, never draft: this is a send the shop made, not one waiting for a person')
    assert.equal(row.to_email, '', 'no address was invented for it')
    assert.equal(row.delivered, 0)
    const note = db.prepare('SELECT description FROM activities WHERE contact_id=? ORDER BY id DESC LIMIT 1').get(contactId)
    assert.match(note.description, /marked sent/i)
    assert.doesNotMatch(note.description, /queued to/i, 'the timeline must not read like a delivery')
    // It does not sit in the Outbox asking to be sent a second time.
    const outbox = await req('GET', '/api/outbox')
    assert.equal((outbox.json.rows || []).filter((r) => r.id === row.id).length, 0, 'a logged send is done, not a pending draft')

    /* ---------- the invoice, its reminders and the pay link ---------- */
    const inv = await req('POST', `/api/estimates/${estimateId}/convert`, { due_date: '2020-01-01' })
    assert.equal(inv.status, 200, JSON.stringify(inv.json))
    const invoiceId = inv.json.invoice_id
    const invDetail = await req('GET', `/api/invoices/${invoiceId}`)
    for (const [what, path] of [
      ['invoice', `/api/invoices/${invoiceId}/send`],
      ['payment reminder', `/api/invoices/${invoiceId}/nudge`],
      ['quote follow-up', `/api/estimates/${estimateId}/nudge`],
      ['payment link', `/api/invoices/${invoiceId}/request-payment`],
    ]) {
      const out = await req('POST', path, { recipient_revision: invDetail.json.recipient_revision })
      assert.equal(out.status, 200, `${what}: ${JSON.stringify(out.json)}`)
      assert.notEqual(out.json.code, 'no_email', `${what} must not answer no_email with email switched off`)
    }
    const pay = await req('POST', `/api/invoices/${invoiceId}/request-payment`, { recipient_revision: invDetail.json.recipient_revision })
    assert.equal(pay.json.delivered, false)
    assert.ok(pay.json.link, 'the pay link is the whole point of the button on this kind of shop')
    for (const r of db.prepare('SELECT via,delivered FROM email_log WHERE invoice_id=?').all(invoiceId)) {
      assert.equal(r.delivered, 0, 'nothing in the log was delivered')
      assert.equal(r.via, 'recorded')
    }
    // A reorder nudge is the same kind of touch and used to be the hardest refusal of the lot.
    const reorder = await req('POST', `/api/reorders/${contactId}/nudge`)
    assert.equal(reorder.status, 200, JSON.stringify(reorder.json))
    assert.equal(reorder.json.delivered, false)

    /* ---------- automation: recorded, not skipped ---------- */
    // A quote that has gone quiet with nothing invoiced against it — the population the timed
    // trigger reads. Aged by hand so the rule's threshold is met without waiting three days.
    const quiet = await req('POST', '/api/estimates', { contact_id: contactId, items: [{ description: '12 caps', unit_price: 9 }] })
    const quietDetail = await req('GET', `/api/estimates/${quiet.json.id}`)
    assert.equal((await req('POST', `/api/estimates/${quiet.json.id}/send`, { recipient_revision: quietDetail.json.recipient_revision })).status, 200)
    db.prepare("UPDATE estimates SET status='sent', created_at=datetime('now','-10 day'), sent_at=datetime('now','-10 day') WHERE id=?").run(quiet.json.id)
    const auto = await req('POST', '/api/automations', {
      name: 'Log-only quiet quote chase', trigger: 'estimate.stale', params: { days: 3 }, conditions: [],
      actions: [{ key: 'email.customer', config: { subject: 'Still good on {{estimate_number}}?', body: 'Hi {{first_name}}' } }],
    })
    assert.equal(auto.status, 200, JSON.stringify(auto.json))
    // The tick runs every timed rule on demand — the same code path the background sweep uses.
    const tick = await req('POST', '/api/automations/tick')
    assert.equal(tick.status, 200, JSON.stringify(tick.json))
    const autoRun = db.prepare('SELECT trigger,status,detail FROM automation_runs WHERE automation_id=? ORDER BY id DESC LIMIT 1').get(auto.json.id)
    assert.ok(autoRun, 'the rule must leave a run behind, and the run must say what it did')
    assert.doesNotMatch(String(autoRun.detail || ''), /no email/i,
      'a shop that does not email must not have its rules skipped for want of an address')

    /* ---------- the switch back on: an address is required again ---------- */
    await req('PUT', '/api/settings', { send_email: 'email' })
    const quote2 = await req('POST', '/api/estimates', { contact_id: contactId, items: [{ description: '24 hoodies', unit_price: 30 }] })
    const detail2 = await req('GET', `/api/estimates/${quote2.json.id}`)
    const refused = await req('POST', `/api/estimates/${quote2.json.id}/send`, { recipient_revision: detail2.json.recipient_revision })
    assert.equal(refused.status, 400, 'with email on, Send really would email — so a missing address is a refusal')
    assert.equal(refused.json.code, 'no_email')
    assert.match(refused.json.error, /Log only/, 'and the message names the setting that makes it optional')
    assert.equal(db.prepare('SELECT status FROM estimates WHERE id=?').get(quote2.json.id).status, 'draft',
      'a refused send must not leave the quote marked sent')

    /* ---------- the recipient revision check stands in both modes ---------- */
    await req('PUT', '/api/settings', { send_email: 'log' })
    const stale = await req('POST', `/api/estimates/${quote2.json.id}/send`, { recipient_revision: 99 })
    assert.equal(stale.status, 409, 'which recipient was reviewed still matters when the send is only logged')
    assert.equal(stale.json.code, 'recipient_changed')
  } finally {
    // close(), not stop(): stop() leaves the gateway listening on its port, and a listening
    // handle keeps the test process alive after every assertion in it has finished.
    await server.close()
    try { db?.close() } catch { /* already closed */ }
    rmSync(tmp, { recursive: true, force: true })
  }
})
