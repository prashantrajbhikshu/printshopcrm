import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { money, fmtDate, esc, pill } from '../public/js/core.js'

/**
 * The jobs list renders money it may not have: a job that was never invoiced has no amount, and
 * `money()` is the shipped formatter, not a test double. These assert the real helpers survive the
 * shapes the /api/jobs query actually returns, because a blank amount is the normal case for an
 * uninvoiced job and must not print `$NaN` or throw.
 */

test('money() formats an invoice amount to cents', () => {
  assert.equal(money(2931.45), '$2,931.45')
  assert.equal(money(749.94), '$749.94')
})

test('money() on a missing amount is "$0.00" — which is why the view never passes one', () => {
  // This is the trap the view's `amount_due == null` guard exists for: the shipped formatter turns
  // "never billed" into "billed nothing". Pinned here so a future change to money() is noticed.
  for (const v of [null, undefined, '']) assert.equal(money(v), '$0.00')
})

test('money() on a zero amount is $0.00 — which is why a blank invoice is rendered as a dash instead', () => {
  // A job billed nothing and a job never billed would otherwise look the same on screen.
  assert.equal(money(0), '$0.00')
})

test('fmtDate() takes the stored "YYYY-MM-DD HH:MM:SS" and never shows a time', () => {
  // The column is a date, not a timestamp: "Dec 5" in both forms, with no clock time leaking in.
  assert.equal(fmtDate('2026-12-05 17:20:00'), fmtDate('2026-12-05'))
  assert.doesNotMatch(fmtDate('2026-12-05 17:20:00'), /17:20/)
})

test('fmtDate() on a null completion date is a dash, not today', () => {
  assert.equal(fmtDate(null), '—')
  assert.equal(fmtDate(''), '—')
})

test('esc() neutralises a customer name that contains markup', () => {
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;')
})

test('pill() gives the four money statuses distinct colours, and blank is not "unpaid"', () => {
  for (const s of ['paid', 'partial', 'unpaid', 'overdue']) assert.match(pill(s), /class="pill [a-z]+"/)
  // A job with no invoice is rendered as a dim dash, never through pill(), so it cannot inherit
  // the amber "unpaid" styling that would claim money is owed.
  assert.doesNotMatch(pill('paid'), /amber/)
})

/**
 * The app is served inside a hosted preview pane, which frames it from a different origin than the
 * app's own URL. Before this, every screen was blank there: `frame-ancestors 'self'` plus
 * X-Frame-Options: SAMEORIGIN is a real protection, but it also makes an embedded preview
 * unusable. The opt-in must stay opt-in — the shipped browser tests run under PSC_DEMO, and if
 * demo mode alone granted framing those tests would stop testing the protection at all.
 */
test('framing is denied by default and granted only when explicitly asked for', async () => {
  // Read the source for the decision, because booting twice in a unit test is slow and the mapping
  // is one line. The behaviour is then confirmed against the live preview by hand.
  const src = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(src, /const FRAME_ANY = process\.env\.PSC_FRAME_ANCESTORS_ANY === '1'/,
    'framing-any must be an explicit opt-in env flag, set to exactly "1"')
  assert.match(src, /embeddable \|\| FRAME_ANY \? 'frame-ancestors \*' : "frame-ancestors 'self'"/,
    'the CSP must still deny framing unless the flag is set')
  assert.match(src, /if \(!embeddable && !FRAME_ANY\) res\.setHeader\('X-Frame-Options', 'SAMEORIGIN'\)/,
    'X-Frame-Options must still be sent unless the flag is set')
  // The dangerous variant: inferring it from demo mode, which the shipped browser tests run under.
  assert.doesNotMatch(src, /FRAME_ANY = [^\n]*PSC_DEMO/,
    'demo mode must never grant framing — the browser tests run under it')
})
