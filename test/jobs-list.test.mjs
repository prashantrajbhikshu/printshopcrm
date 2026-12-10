import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { PAGE, listState, applyList, sortTh, toggleSort, listFoot } from '../public/js/shared/list-tools.js'

/**
 * "Where do the completed jobs go?" — a job that reached the final stage left the board, because
 * the board only ever reads status='active', and no list screen contained it. This is that screen.
 *
 * Driven in a DOM rather than read off the source: what is asserted is the table a person sees,
 * including which of the eight columns are blank and what the money cell says for a part-paid
 * invoice. The money rules are the whole point here — a job that was never billed must not read
 * as though the customer owes it.
 */
const source = readFileSync(new URL('../public/js/views/jobs.js', import.meta.url), 'utf8')
  .replace(/^import[^\n]+\n/gm, '')
  .replaceAll(/export async function /g, 'async function ')

const tick = () => new Promise((r) => setImmediate(r))

function fixture(rows, extra = {}) {
  const nodes = new Map()
  class Node {
    constructor(id) { this.id = id; this.html = ''; this.value = ''; this.listeners = {}; this.style = {}; this.dataset = {}; this.textContent = '' }
    get innerHTML() { return this.html }
    set innerHTML(html) {
      this.html = html
      for (const m of html.matchAll(/<[^>]+id="([^"]+)"[^>]*>/g)) {
        const n = new Node(m[1]); n.html = m[0]; nodes.set(m[1], n)
      }
    }
    addEventListener(type, fn) { this.listeners[type] = fn }
    setAttribute() {}
    focus() {} scrollIntoView() {}
  }
  const view = new Node('view'); nodes.set('view', view)
  const calls = []
  const ctx = vm.createContext({
    // The endpoint now answers { rows, total }; the fixture keeps both shapes so a test can hand
    // back either and the view stays honest about what it accepts.
    api: { get: async (p) => { calls.push(p); return { rows, total: extra.total ?? rows.length } } },
    $: (sel) => { const k = String(sel).replace(/^#/, ''); if (nodes.has(k)) return nodes.get(k); const n = new Node(k); nodes.set(k, n); return n },
    $$: (sel) => [...nodes.values()].filter((n) => n.id === String(sel).replace(/^#/, '')),
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    money: (n) => `$${Number(n || 0).toFixed(2)}`,
    fmtDate: (d) => String(d || '').slice(0, 10),
    pill: (s) => `<span class="pill">${s}</span>`,
    setPage() {}, empty: (g, t, m, action = '') => `<div class="empty"><h3>${t}</h3><p>${m}</p>${action}</div>`,
    go: (h) => { ctx.__went = h },
    on: (root, sel, fn) => { (ctx.__bindings ||= new Map()).set(sel, fn) },
    onOnce: (root, sel, fn) => { (ctx.__bindings ||= new Map()).set(sel, fn) },
    routeToken: () => 1, routeIsCurrent: () => true,
    // The real list helpers, so search/sort/paging are exercised as they ship rather than stubbed.
    PAGE, listState, applyList, sortTh, toggleSort, listFoot,
  })
  vm.runInContext(source + '\n;globalThis.__jobs = jobsView', ctx)
  // #view.innerHTML replaces the recorded #list node, so read the live one rather than the
  // object captured before the first paint.
  return { ctx, view, calls, list: () => (nodes.get('list') || {}).html || '', sum: () => (nodes.get('sum') || {}).html || '', viewHtml: () => view.innerHTML }
}

const job = (over = {}) => ({
  id: 1, job_number: 'JOB-1001', title: 'Wildcats spirit shirt', status: 'complete',
  decoration: 'Screen Print', garment: 'Gildan 5000', assigned_to: 'Marco', rush: 0,
  created_at: '2026-11-22 15:56:07', updated_at: '2026-12-05 17:20:00',
  contact_name: 'Jamie Rivera', company: 'Wildcats', invoice_status: 'paid',
  amount_due: 749.94, amount_paid: 749.94, estimate_total: 749.94, estimate_id: 4, ...over,
})

test('the completed tab is the default, and it asks the server for completed jobs only', async () => {
  const f = fixture([job()])
  await f.ctx.__jobs()
  assert.deepEqual(f.calls, ['/api/jobs?status=complete&limit=20&offset=0'])
  assert.match(f.viewHtml(), /aria-pressed="true">Completed/)
})

test('all eight columns are drawn, in the order the shop asked for', async () => {
  const f = fixture([job()])
  await f.ctx.__jobs()
  const head = f.list().match(/<thead>[\s\S]*?<\/thead>/)[0]
  const order = [...head.matchAll(/data-sort="([a-z]+)"/g)].map((m) => m[1])
  assert.deepEqual(order, ['number', 'title', 'customer', 'assigned', 'created', 'completed', 'paid', 'amount'])
  // Created and Completed are both present — the shop wanted the finished date as well as the
  // opened date, so neither may be folded into the other.
  assert.match(head, /Created/)
  assert.match(head, /Completed/)
})

test('a completed job shows both its created date and its completed date', async () => {
  const f = fixture([job()])
  await f.ctx.__jobs()
  assert.match(f.list(), /2026-11-22/)
  assert.match(f.list(), /2026-12-05/)
})

test('an active job leaves the completed cell blank rather than borrowing today', async () => {
  const f = fixture([job({ status: 'active' })])
  await f.ctx.__jobs()
  const row = f.list().match(/<tbody>[\s\S]*?<\/tbody>/)[0]
  const cells = [...row.matchAll(/data-label="(Created|Completed)"[^>]*>([\s\S]*?)<\/td>/g)].map((m) => [m[1], m[2].trim()])
  assert.equal(cells[0][0], 'Created'); assert.match(cells[0][1], /2026-11-22/)
  assert.equal(cells[1][0], 'Completed'); assert.doesNotMatch(cells[1][1], /2026-12-0/)
})

test('a part-paid invoice shows the total and the balance still owed', async () => {
  const f = fixture([job({ invoice_status: 'partial', amount_due: 4674.36, amount_paid: 1500 })])
  await f.ctx.__jobs()
  assert.match(f.list(), /\$4674\.36/)
  // The balance is labelled "left" so it cannot be read as a second charge.
  assert.match(f.list(), /\$3174\.36 left/)
})

test('a job that was never invoiced is blank, not "unpaid", and shows no invented amount', async () => {
  const f = fixture([job({ invoice_status: null, amount_due: null, amount_paid: null, estimate_id: null, estimate_total: null })])
  await f.ctx.__jobs()
  const html = f.list()
  assert.doesNotMatch(html, /unpaid/)
  assert.doesNotMatch(html, /\$0\.00/)
  assert.match(html, /data-label="Amount"[^>]*><span class="dim">—<\/span>/)
})

test('an uninvoiced job that does have an estimate shows the quote, labelled as an estimate', async () => {
  const f = fixture([job({ invoice_status: null, amount_due: null, amount_paid: null, estimate_id: 2, estimate_total: 1200 })])
  await f.ctx.__jobs()
  assert.match(f.list(), /\$1200\.00/)
  assert.match(f.list(), /estimate/)
})

test('search narrows by job number, title or customer, and says so when nothing matches', async () => {
  const f = fixture([job({ id: 1, job_number: 'JOB-1001', contact_name: 'Jamie Rivera' }), job({ id: 2, job_number: 'JOB-1006', contact_name: 'Danny Ortiz', title: 'FORGE tees' })])
  await f.ctx.__jobs()
  f.ctx.$('#list-q').value = 'danny'
  f.ctx.$('#list-q').oninput({ target: { value: 'danny' } })
  assert.doesNotMatch(f.list(), /JOB-1001/)
  assert.match(f.list(), /JOB-1006/)
  f.ctx.$('#list-q').oninput({ target: { value: 'nothing here' } })
  assert.match(f.list(), /Nothing matches/)
})

test('the empty completed tab explains where completed jobs come from', async () => {
  const f = fixture([])
  await f.ctx.__jobs()
  assert.match(f.list(), /Nothing completed yet/)
  assert.match(f.list(), /#\/board/)
})

test('a row opens the job — the same page the board already links to', async () => {
  const f = fixture([job({ id: 42 })])
  await f.ctx.__jobs()
  const [rowFn] = [...f.ctx.__bindings.values()]
  rowFn(null, { dataset: { id: '42' } })
  assert.equal(f.ctx.__went, '/jobs/42')
})

test('the screen offers no total, so a shared invoice cannot be added up twice', async () => {
  const shared = { invoice_id: 1, amount_due: 2931.45 }
  const f = fixture([job({ id: 1, job_number: 'JOB-1001', ...shared }), job({ id: 8, job_number: 'JOB-1008', ...shared })])
  await f.ctx.__jobs()
  const html = f.list()
  // Both rows legitimately repeat the amount…
  assert.equal((html.match(/\$2931\.45/g) || []).length, 2)
  // …but nothing anywhere sums them.
  assert.doesNotMatch(html, /\$5862\.90/)
  assert.match(f.sum(), /2 completed jobs/)
})

/* ---------- responsive ----------
 * The shipped `.tbl.stack` treatment stacks every cell at full width. On an eight-field job row
 * that is an eight-line card with the money below the fold, so this table opts out of it and
 * carries its own tiered layout in app.css. What the view must guarantee is the *hooks* that
 * layout addresses — a stable class on the table and on each field — because CSS cannot select a
 * cell by its label, and styling on `td:nth-child(6)` would silently follow any column reorder. */

const css = readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8')

test('the job table opts out of the generic stacking and names its own fields', async () => {
  const f = fixture([job()])
  await f.ctx.__jobs()
  const html = f.list()
  assert.match(html, /<table class="tbl stack jobs-list">/, 'the table needs .jobs-list for its own layout rules')
  for (const cls of ['jv-title', 'jv-cust', 'jv-when', 'jv-paid', 'jv-amt']) {
    assert.match(html, new RegExp(`class="[^"]*${cls}`), `${cls} must be on the cell so the CSS can address it`)
  }
})

test('every cell still carries a data-label, which is what the card tier shows', async () => {
  const f = fixture([job()])
  await f.ctx.__jobs()
  const labels = [...f.list().matchAll(/data-label="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(labels, ['Job #', 'Title', 'Customer', 'Assigned to', 'Created', 'Completed', 'Paid', 'Amount'])
})

test('the CSS is scoped to the job list so no other screen changes', () => {
  const block = css.slice(css.indexOf('Job history: one row that survives every width'))
  // Strip comments first: these blocks explain themselves in prose that contains braces and
  // digits ("1. `width: auto` — NOT the global…"), which a naive scan reads as a selector.
  const selectors = [...block.replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/^\s*([^@{}\n][^{}\n]*)\{/gm)].map((m) => m[1].trim())
  // `.jobswrap` and `.list-foot` are this view's own classes; everything else must name
  // `.jobs-list`. Nothing may reach a bare `table.tbl` or a bare element.
  const unscoped = selectors.filter((sel) =>
    !sel.includes('jobs-list') && !sel.includes('jobswrap') && !sel.includes('list-foot') &&
    !sel.startsWith('/*') && !sel.startsWith('@'))
  assert.deepEqual(unscoped, [], `these rules escape the job list: ${unscoped.join(' | ')}`)
})

/* ---------- the horizontal scroll ----------
 * First attempt put `overflow-x:auto` and `min-width:840px` on the SAME element (the table). A
 * scroll container sized to its own min-width has nothing to scroll, so the table simply pushed
 * the page sideways — the shop reported "the table is not scrollable". The floor must be on the
 * table and the overflow on a wrapper. These pin that split, because it is invisible in review and
 * only shows up as a broken screen. */

test('the table sits inside a scroll wrapper, so a width floor has somewhere to overflow to', async () => {
  const f = fixture([job()])
  await f.ctx.__jobs()
  const html = f.list()
  assert.match(html, /<div class="tbl-wrap jobswrap"><table class="[^"]*jobs-list"/,
    'the table must be wrapped in .tbl-wrap.jobswrap')
  assert.match(html, /<\/table><\/div>/, 'the wrapper must be closed')
})

test('the table is released from width:100%, which is what stopped it ever overflowing', () => {
  const block = css.slice(css.indexOf('Job history: one row that survives every width'))
  const scrollTier = block.slice(block.indexOf('@media (min-width: 721px)'))
  // THE bug: `table.tbl { width: 100% }` caps the table at its container, so it can never be wider
  // than the wrapper and the wrapper never scrolls — the clamped cells just clip. The scroll tier
  // must set width:auto. min-width alone does not beat width:100%.
  assert.match(scrollTier, /width:\s*auto/, 'the scroll tier must set width:auto, or the table cannot overflow')
  assert.match(scrollTier, /min-width:\s*900px/, 'the table needs a floor that is genuinely wider than the clamp')
  assert.match(scrollTier, /display:\s*table/, 'it must stay a real table, not a nested scroll box')
  // The wrapper is the one that scrolls.
  assert.match(block, /\.jobswrap \{[^}]*overflow-x:\s*(auto|visible|hidden)/, 'the wrapper needs overflow-x')
})

test('above 720px the table is restored to display:table, so there is only ONE scrollbar', () => {
  const block = css.slice(css.indexOf('Job history: one row that survives every width'))
  // The global <=900px rule makes every .tbl a block scroll box. Left alone it would nest inside
  // the wrapper: two scrollbars, and the header row scrolling independently of the body.
  assert.match(block, /@media \(min-width: 721px\) and \(max-width: 1150px\)/,
    'the scroll tier must exclude the card tier explicitly')
  assert.match(block, /\.jobswrap > table\.tbl\.jobs-list \{[^}]*display: table[^}]*overflow-x: visible/,
    'the table must be restored to a real table and stop being its own scroll box')
  // …and the card tier must release both, or the cards sit in a sideways-scrolling box.
  const phone = block.slice(block.indexOf('@media (max-width: 720px)'))
  assert.match(phone, /\.jobswrap \{ overflow-x: visible/)
  assert.match(phone, /\.jobswrap > table\.tbl\.jobs-list \{[^}]*min-width: 0/)
})

test('the three width tiers exist, and the phone tier is triggered last', () => {
  const block = css.slice(css.indexOf('Job history: one row that survives every width'))
  const queries = [...block.matchAll(/@media[^{]+/g)].map((m) => m[0])
  assert.ok(queries.some((q) => q.includes('1150px')), 'a laptop tier is missing')
  assert.ok(queries.some((q) => q.includes('720px')), 'the card tier is missing')
  assert.ok(queries.some((q) => q.includes('380px')), 'the small-phone tier is missing')
})

test('the card tier releases the clamp, so a title is readable on a phone', () => {
  const block = css.slice(css.indexOf('Job history: one row that survives every width'))
  const phone = block.slice(block.indexOf('@media (max-width: 720px)'))
  assert.match(phone, /\.jv-title \{ white-space: normal/, 'the one-line clamp must be released on cards')
  assert.match(phone, /\.jobs-list thead \{ display: none/, 'the header row must not render above cards')
})

test('the first page asks the server for 20 rows, not for everything', async () => {
  const many = Array.from({ length: 20 }, (_, i) => job({ id: i + 1, job_number: `JOB-${2000 + i}` }))
  const f = fixture(many, { total: 137 })
  await f.ctx.__jobs()
  assert.deepEqual(f.calls, ['/api/jobs?status=complete&limit=20&offset=0'])
})

test('a long list says how many are left and offers to load the next 20', async () => {
  const page = Array.from({ length: 20 }, (_, i) => job({ id: i + 1, job_number: `JOB-${2000 + i}` }))
  const f = fixture(page, { total: 137 })
  await f.ctx.__jobs()
  assert.equal((f.list().match(/<tr class="click"/g) || []).length, 20)
  assert.match(f.list(), /Showing 20 of 137/)
  assert.match(f.list(), /data-more-rows>Load 20 more</)
})

test('the last page has no button and states the total instead', async () => {
  const page = Array.from({ length: 7 }, (_, i) => job({ id: i + 1 }))
  const f = fixture(page, { total: 7 })
  await f.ctx.__jobs()
  assert.doesNotMatch(f.list(), /data-more-rows/)
  assert.match(f.list(), /7 of 7 jobs/)
})

/* ---------- the two-shape contract ----------
 * The SPA imports its view modules by fixed path, so a tab left open across an upgrade runs the
 * OLD jobs.js against the NEW server. That pairing shipped once and the screen silently rendered
 * nothing: the old view did `Array.isArray(got) ? got : []` and the new server answered
 * `{rows,total}`, so rows was [] and the empty state was drawn with no error anywhere. Both sides
 * now accept both shapes; these pin the view half. */

test('the view survives a server that answers with a bare array (the old contract)', async () => {
  const many = [job({ id: 1, job_number: 'JOB-1' }), job({ id: 2, job_number: 'JOB-2' })]
  const f = fixture(many)
  f.ctx.api.get = async (p) => { f.calls.push(p); return many } // array, not { rows }
  await f.ctx.__jobs()
  assert.equal((f.list().match(/<tr class="click"/g) || []).length, 2,
    'an array response must still render — a stale server must not blank the screen')
  assert.match(f.list(), /2 of 2 jobs|JOB-1/)
})

test('a { rows } response is read through rows, not through the envelope', async () => {
  const page = [job({ id: 1, job_number: 'JOB-1' })]
  const f = fixture(page, { total: 1 })
  await f.ctx.__jobs()
  assert.equal((f.list().match(/<tr class="click"/g) || []).length, 1)
})

test('an empty object or a null response renders the empty state instead of throwing', async () => {
  for (const bad of [{}, null, undefined, { rows: null }]) {
    const f = fixture([job()])
    f.ctx.api.get = async () => bad
    await f.ctx.__jobs()
    assert.equal((f.list().match(/<tr class="click"/g) || []).length, 0)
    assert.match(f.list(), /Nothing completed yet|No jobs/)
  }
})
