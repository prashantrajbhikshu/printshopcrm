import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { listState, applyList, sortTh, toggleSort, listFoot } from '../public/js/shared/list-tools.js'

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

function fixture(rows) {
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
    api: { get: async (p) => { calls.push(p); return rows } },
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
    listState, applyList, sortTh, toggleSort, listFoot,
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
  assert.deepEqual(f.calls, ['/api/jobs?status=complete'])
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
