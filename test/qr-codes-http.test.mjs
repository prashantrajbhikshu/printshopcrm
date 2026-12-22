import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jpegSize } from '../lib/qr-codes.mjs'

// A 16x16 grey square.
const JPEG = '/9j/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAQABABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiiv/9k='

test('the JPEG check rejects anything else', () => {
  assert.equal(jpegSize(Buffer.from('<svg onload=alert(1)>')), null)
  assert.deepEqual(jpegSize(Buffer.from(JPEG, 'base64')), { width: 16, height: 16, channels: 1 })
})

test('shop QR codes: managed by owners, shown to staff, printed on unpaid invoices', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psc-qr-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--no-warnings', 'server.mjs'], {
    env: { ...process.env, PSC_DB: join(dir, 'printshop.db'), PSC_AUTH: '1', PSC_SECRET: 'qr-codes-fixture', PORT: String(port), PSC_TICK_MS: '3600000', PSC_PUBLIC_URL: base },
    stdio: 'ignore'
  })
  try {
    for (let i = 0; i < 200; i++) {
      try { if ((await fetch(base + '/health')).ok) break } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 100))
    }
    const call = async (cookie, path, body, method = body ? 'POST' : 'GET') => {
      const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body && JSON.stringify(body) })
      const bytes = Buffer.from(await r.arrayBuffer())
      let json = null
      try { json = JSON.parse(bytes) } catch { /* not JSON */ }
      return { status: r.status, json, text: bytes.toString('latin1'), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }
    }
    const owner = (await call('', '/api/auth/signup', { shop_name: 'Fixture', owner_name: 'Owner', email: 'owner@example.test', password: 'fixture-pass-1' })).cookie
    await call(owner, '/api/members', { name: 'Floor', email: 'floor@example.test', password: 'fixture-pass-2', role: 'staff' })
    const staff = (await call('', '/api/auth/login', { email: 'floor@example.test', password: 'fixture-pass-2' })).cookie

    const image = 'data:image/jpeg;base64,' + JPEG
    const bank = await call(owner, '/api/qr-codes', { kind: 'payment', label: 'Test Bank', details: 'A/C 123', image, on_invoice: true })
    assert.equal(bank.status, 200, bank.text)
    assert.equal((await call(owner, '/api/qr-codes', { kind: 'wifi', label: 'Shop WiFi', content: 'WIFI:T:WPA;S:x;P:y;;', on_invoice: true })).status, 200)
    for (const bad of [{ image: 'data:image/jpeg;base64,aGVsbG8=' }, {}, { image, content: 'both' }])
      assert.equal((await call(owner, '/api/qr-codes', { kind: 'other', label: 'bad', ...bad })).status, 400)

    const listed = await call(staff, '/api/qr-codes')
    assert.deepEqual(listed.json.codes.map((c) => [c.label, c.on_invoice]), [['Test Bank', true], ['Shop WiFi', false]])
    assert.equal((await call(staff, '/api/qr-codes', { kind: 'link', label: 'x', content: 'x' })).status, 403)
    assert.equal((await call(staff, `/api/qr-codes/${bank.json.id}`, undefined, 'DELETE')).status, 403)

    const contact = (await call(owner, '/api/contacts', { name: 'Customer' })).json
    const estimate = (await call(owner, '/api/estimates', { contact_id: contact.id, items: [{ description: 'Mug print', qty: 12, unit_price: 100 }] })).json
    await call(owner, `/api/estimates/${estimate.id}/convert`, {})
    const invoice = (await call(owner, '/api/invoices')).json
    const id = (invoice.invoices || invoice.rows || invoice)[0].id
    const pdf = await call(owner, `/api/invoices/${id}/pdf`)
    assert.match(pdf.text, /\/Filter \/DCTDecode/)
    assert.match(pdf.text, /\/Im1 Do/)
    assert.match(pdf.text, /\(Test Bank\)/)
    assert.doesNotMatch(pdf.text, /Shop WiFi|Scan to pay/)
    if (process.env.QR_PDF_OUT) writeFileSync(process.env.QR_PDF_OUT, Buffer.from(pdf.text, 'latin1'))

    const link = (await call(owner, `/api/invoices/${id}`)).json
    const page = await call('', link.pay_link)
    assert.equal(page.status, 200)
    assert.match(page.text, /QR code: Test Bank/)

    const paid = await call(owner, `/api/invoices/${id}/payments`, { amount: link.amount_due, method: 'qr' })
    assert.equal(paid.status, 200, paid.text)
    assert.doesNotMatch((await call(owner, `/api/invoices/${id}/pdf`)).text, /DCTDecode/)
  } finally {
    child.kill('SIGKILL')
    await once(child, 'exit').catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})
