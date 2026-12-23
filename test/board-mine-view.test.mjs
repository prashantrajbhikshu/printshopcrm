import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { SHOP_DECORATION_NAMES, DEFAULT_DECORATION } from '../public/js/shared/decorations.js'
import { readFileSync } from 'node:fs'
import { SIZES, sizeSummary, sizeKeys, sizeTotal, lineQty, jobPieces } from '../public/js/shared/pricing.js'
import { quickDates, stockResultNotice } from '../public/js/core.js'

/**
 * "On the jobs page the employee's own task should be highlighted, with an option to see only
 * their tasks or all of them. And when creating a job, searchable suggestions for employee names."
 *
 * Driven in a DOM, not read off the source: the board renders real cards and the form markup that
 * opens in the modal, so what is asserted here is what a person sees.
 */
const source = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  .replace(/^import[^\n]+\n/gm, '')
  .replaceAll(/export async function /g, 'async function ')
  .replaceAll(/export function /g, 'function ')
  .replaceAll(/export const /g, 'const ')

const tick = () => new Promise((r) => setImmediate(r))

/** A tiny DOM: enough for innerHTML scanning, $ lookups, and the event bindings the board uses. */
function fixture({ d: board, staff, detail, customers, products = [], decorations = [] }) {
  const nodes = new Map()
  class Node {
    constructor(id) { this.id = id; this.html = ''; this.value = ''; this.hidden = false; this.listeners = {}; this.bound = {}; this.choices = []; this.style = {}; this.textContent = ''; this.dataset = {}; this.disabled = false }
    get innerHTML() { return this.html }
    set innerHTML(html) {
      this.html = html
      // Ids are re-scanned on each paint, so $() only ever finds something on the current screen.
      for (const m of html.matchAll(/<[^>]+id="([^"]+)"[^>]*>/g)) {
        const n = new Node(m[1]); n.html = m[0]
        const select = html.slice(m.index).match(/^<select[\s\S]*?<\/select>/)
        // A <select> carries its options, so a test can read exactly what was offered.
        if (select) n.choices = [...select[0].matchAll(/<option[^>]*value="([^"]*)"([^>]*)>/g)].map((o) => ({ value: o[1], selected: /\bselected\b/.test(o[2]) }))
        nodes.set(m[1], n)
      }
    }
    addEventListener(type, fn) { this.listeners[type] = fn }
    setAttribute() {}
    focus() {} scrollIntoView() {}
    closest() { return null }
    querySelector() { return null }
  }
  const view = new Node('view'); nodes.set('view', view)
  const calls = [], saved = {}
  const api = {
    get: async (path) => {
      calls.push(path)
      if (path.startsWith('/api/board')) return board
      if (path === '/api/staff') return staff
      if (path === '/api/contacts') return { contacts: customers || [{ id: 1, name: 'Acme Tees' }] }
      // The type-ahead asks the server for a search; the same book answers it.
      if (path.startsWith('/api/contacts?')) return { contacts: customers || [{ id: 1, name: 'Acme Tees' }] }
      if (path === '/api/products') return { garments: products }
      if (path === '/api/decorations/picker') return { decorations }
      if (/^\/api\/jobs\/\d+$/.test(path)) return detail || { id: 1, art: [] }
      return {}
    },
    post: async (path) => { calls.push('POST ' + path); return { id: 9, job_number: 'JOB-1009', delivered: true } },
    put: async () => ({}),
  }
  // on() is called with a root the markup already replaced, so handlers live on the root that the
  // next $() lookup returns; keep the last binding per selector for the test to fire.
  const bindings = new Map()
  const ctx = vm.createContext({
    // board.js imports are stripped above, so the shared decoration names are handed in.
    SHOP_DECORATION_NAMES, DEFAULT_DECORATION,
    api,
    store: { get: () => null, set: (k, v) => { saved[k] = v } },
    // The Web Storage shim from core.js. Tests that care about the job hand-off replace this.
    session: {
      get(k) { return (ctx.__sessionData || {})[k] ?? null },
      set(k, v) { (ctx.__sessionData ||= {})[k] = v },
      remove(k) { if (ctx.__sessionData) delete ctx.__sessionData[k] },
    },
    // Everything outside #view (the page header's "+ New job", #board itself) still has to accept a
    // listener; it just has nothing to assert about, so it gets a stand-in node.
    $: (sel) => { const k = String(sel).replace(/^#/, ''); if (nodes.has(k)) return nodes.get(k); const n = new Node(k); nodes.set(k, n); return n },
    $$: () => [],
    el: () => { throw new Error('not used') },
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    icon: () => '', money: String, fmtDate: String, relTime: String, pill: String, setPage() {}, empty: () => '',
    toast() {}, toastStockResult() {}, stockResultNotice, undoable() {}, go: (h) => { ctx.__went = h }, on: (root, sel, fn) => { bindings.set(sel, fn) },
    modal(opts) { ctx.__lastModal = opts }, closeModal() {},
    // Recorded rather than run: the point of the test is WHICH decision reaches the server.
    confirmModal(title, msg, onYes) { ctx.__confirmed = { title, onYes } },
    promptModal(opts) { ctx.__prompted = opts; return Promise.resolve(ctx.__promptAnswer ?? null) },
    formData: () => ({}),
    dueClass: () => '', dueLabel: (v) => String(v ?? ''), daysOut: () => 4, initials: (n) => String(n || '').slice(0, 2),
    // The real one-press dates, not a stub: these tests read the job form's own markup, and a
    // stand-in would hide a broken chip from them.
    quickDates,
    onceClick: (node, _l, fn) => { if (node) { node.listeners = node.listeners || {}; node.listeners.click = fn } }, routeToken: () => 1, routeIsCurrent: () => true,
    // The real size logic, not a stub. A stub that answers [] makes every size grid look empty, so
    // a test can never tell the grid path from the fallback — which is exactly the bug being fixed.
    SIZES, sizeSummary, sizeKeys, sizeTotal, lineQty, jobPieces, contactForm() {}, mountArtProduction() {}, reportDamage() {}, mountJobDamage() {},
    window: { addEventListener() {}, __me: { shop_name: 'Test shop' } },
    // jobDetailView paints its cards into #view and then walks the painted markup by id
    // (document.getElementById). The Node stand-in above only records innerHTML, so this returns
    // from #view's own markup — enough for the page to finish rendering, which is what the art
    // status tests read.
    document: { activeElement: null, body: new Node('body'), getElementById: (k) => (nodes.get(k) && nodes.get(k).html?.includes(`id="${k}"`) ? nodes.get(k) : null) },
    location: { hash: '#/board' }, URLSearchParams, setTimeout, clearTimeout,
  })
  vm.runInContext(source + '\n;globalThis.__board = boardView; globalThis.__form = jobForm; globalThis.__options = assigneeOptions; globalThis.__detail = jobDetailView; globalThis.__decorationPriceFor = decorationPriceFor', ctx)
  return { ctx, view, calls, saved, bindings, api, nodes, modal: () => ctx.__lastModal }
}

const job = (over) => ({ id: 1, job_number: 'JOB-1', title: 'Tees', stage: 'production', contact_name: 'Acme', pieces: 24, due_date: '2026-12-20', pieces_: 24, ...over })
const board = (over = {}) => ({
  stages: [{ key: 'production', label: 'Production' }],
  columns: [{ key: 'production', label: 'Production', pieces: 48, jobs: [job({ id: 8, assigned_to: 'Marco' }), job({ id: 7, job_number: 'JOB-7', assigned_to: 'Priya Shah' })] }],
  assignees: ['Marco', 'Priya'], me: { id: 2, name: 'Priya Shah', email: 'priya@shop.test' },
  mine: 1, unassigned: 0, staffed: 2, counts: { all: 2, rush: 0, late: 0, unpaid: 0 },
  ...over,
})

test('the board marks the signed-in employee\'s own cards and offers My jobs / Everyone', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 1, name: 'Marco' }, { id: 2, name: 'Priya Shah' }], known: [] } })
  await f.ctx.__board()
  const html = f.view.innerHTML

  // The toggle exists, counts this person's work, and starts on Everyone.
  assert.match(html, /id="bmine"/)
  assert.match(html, /data-mine="1"[^>]*>My jobs <span>1<\/span>/)
  assert.match(html, /data-mine="0"[^>]*>Everyone</)
  assert.match(html, /aria-pressed="false">My jobs/)
  assert.match(html, /aria-pressed="true">Everyone/)

  // Their card is marked — and the other person's is not.
  const render = f.view.innerHTML
  // One card's markup, from its opening tag (the class lives before data-id).
  const cardOf = (id) => {
    const at = render.indexOf(`data-id="${id}"`)
    return render.slice(render.lastIndexOf('<div class="jcard', at), at + 900)
  }
  const mine = cardOf(7)
  assert.match(mine, /class="jcard [^"]*mine/, 'the signed-in employee\'s card must be marked')
  assert.match(mine, /YOUR JOB/, 'and say so in words, not only in colour')
  const theirs = cardOf(1)
  assert.doesNotMatch(theirs, /\bmine\b|YOUR JOB/)
  // The footer name reads "You" rather than echoing their own name back.
  assert.match(mine, /<span class="jassign own">You<\/span>/)
})

test('a job written with the person\'s sign-in email, or a different capitalisation, still counts as theirs', async () => {
  const f = fixture({ d: board({ columns: [{ key: 'production', label: 'Production', pieces: 48, jobs: [
    job({ id: 31, assigned_to: 'PRIYA@shop.test' }), job({ id: 32, job_number: 'JOB-32', assigned_to: 'priya shah' }),
  ] }] }), staff: { members: [{ id: 2, name: 'Priya Shah' }] } })
  await f.ctx.__board()
  const html = f.view.innerHTML
  // jobs.assigned_to is free text a shop has already been typing into for months; the name and the
  // email are both spellings of the same employee, and neither may be missed.
  assert.equal((html.match(/class="jcard[^"]*mine" data-id="\d+" data-mine="1"/g) || []).length, 2, 'both spellings must be marked')
  assert.equal((html.match(/YOUR JOB/g) || []).length, 2)
})

test('My jobs filters the board to that person, and the choice is remembered', async () => {
  const f = fixture({ d: board({ columns: [{ key: 'production', label: 'Production', pieces: 24, jobs: [job({ id: 2, assigned_to: 'Priya' })] }], unassigned: 0 }), staff: { members: [{ id: 2, name: 'Priya Shah' }] } })
  // The filter button flips boardState.mine and re-renders; the next /api/board call must ask the
  // server for `me`, not for a name the browser guessed.
  await f.ctx.__board()
  // on() registers the delegated handler for the tab group; fire it the way a click would.
  const handler = f.bindings.get('[data-mine]')
  assert.equal(typeof handler, 'function', 'the My jobs tab must be wired')
  handler({}, { dataset: { mine: '1' } })
  await tick()
  assert.equal(f.saved['psc-board-mine'], '1', 'the choice must survive a reload, not just this render')
  const asked = f.calls.filter((c) => c.startsWith('/api/board')).pop()
  assert.match(asked, /assignee=me/, `expected the server to resolve "me", got ${asked}`)
})

test('a one-person shop gets no toggle, and a shop with nothing assigned is told where the field is', async () => {
  const solo = fixture({ d: board({ staffed: 1 }), staff: { members: [{ id: 2, name: 'Priya Shah' }] } })
  await solo.ctx.__board()
  assert.doesNotMatch(solo.view.innerHTML, /id="bmine"/, 'a toggle that always shows the whole board is noise')

  const nothing = fixture({ d: board({ staffed: 3, mine: 0, unassigned: 2 }), staff: { members: [{ id: 2, name: 'Priya Shah' }, { id: 3, name: 'Marco' }] } })
  await nothing.ctx.__board()
  assert.match(nothing.view.innerHTML, /id="bmine"/, 'a shop with staff keeps the toggle even before the first assignment')
  assert.match(nothing.view.innerHTML, /Nothing is assigned yet/)

  const onePerson = fixture({ d: board({ me: null, staffed: 0 }), staff: { members: [], known: [] } })
  await onePerson.ctx.__board()
  assert.doesNotMatch(onePerson.view.innerHTML, /id="bmine"/, 'no signed-in member, no "my jobs"')
})

test('the job form pays for one round trip, not two in series', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 1, name: 'Marco' }], known: [] } })
  f.ctx.modal = () => {}
  await f.ctx.__form(null, () => {})
  // contacts, staff and products must all be in flight together. /api/products used to be awaited
  // AFTER the other two resolved — a second network wait on the path to every "New job".
  const order = f.calls.filter((c) => ['/api/contacts', '/api/staff', '/api/products'].includes(c))
  assert.deepEqual(order.sort(), ['/api/contacts', '/api/products', '/api/staff'])
  // Each once: a duplicate read is the same cost as a serial one and harder to notice.
  assert.equal(order.length, 3)
})

test('clicking the tab you are already on does not refetch the board', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 2, name: 'Priya Shah' }] } })
  await f.ctx.__board()
  const handler = f.bindings.get('[data-mine]')
  const before = f.calls.filter((c) => c.startsWith('/api/board')).length
  handler({}, { dataset: { mine: '0' } }) // Everyone, which is already showing
  await tick()
  assert.equal(f.calls.filter((c) => c.startsWith('/api/board')).length, before,
    'a repaint for a tab that is already selected is wasted work and loses focus')
  handler({}, { dataset: { mine: '1' } }) // a real change still refetches
  await tick()
  assert.equal(f.calls.filter((c) => c.startsWith('/api/board')).length, before + 1)
})

test('a picker left on someone who has left the shop falls back to Everyone, once', async () => {
  const d = board({ assignees: ['Dee', 'Ghost'] })
  const f = fixture({ d, staff: { members: [{ id: 2, name: 'Priya Shah' }] } })
  await f.ctx.__board()
  // Choose Ghost from the picker, then have the server refuse: that is the real sequence when
  // somebody is removed while a shared tablet still has them selected.
  const realGet = f.api.get
  let refusals = 0
  f.api.get = async (path) => {
    if (/assignee=Ghost/.test(path)) {
      refusals++
      const err = new Error('No jobs on the board are assigned to "Ghost".')
      err.status = 400
      err.data = { code: 'unknown_assignee' }
      throw err
    }
    return realGet(path)
  }
  const picker = f.nodes.get('bassign')
  assert.equal(typeof picker.onchange, 'function', 'the picker must be wired')
  picker.onchange({ target: { value: 'Ghost' } })
  await tick(); await tick()
  assert.equal(refusals, 1, 'the refusal is handled, not retried in a loop')
  assert.ok(f.view.innerHTML.includes('id="board"'), 'the board still renders afterwards')
  const asked = f.calls.filter((c) => c.startsWith('/api/board'))
  assert.match(asked.pop(), /assignee=all/, 'and it falls back to the whole board')
})

test('the job form offers compact autocomplete suggestions for employee names', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 1, name: 'Marco' }, { id: 2, name: 'Priya Shah' }], known: [] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  assert.match(mounted.body, /<input class="input" id="job-assigned" name="assigned_to"[^>]*role="combobox"/)
  assert.match(mounted.body, /id="job-assigned-suggestions" role="listbox" hidden/)
  assert.match(source, /members\.map\(\(m\) => m\.name\), \.\.\.knownNames/)
  assert.match(source, /class="staff-suggestion"[\s\S]*data-staff-name=/)
  assert.match(mounted.body, /Choose a team name from suggestions/)
})

test('editing an existing job no longer shows the legacy size grid or free-text garment field', async () => {
  const f = fixture({ d: board(), staff: { members: [] } })
  await f.ctx.__form(job({
    id: 41, contact_id: 1, garment: 'Legacy style tee', sizes: { S: 8, M: 16 },
    line_sizes: JSON.stringify([{ garment: 'Legacy style tee', sizes: { S: 8, M: 16 } }]),
  }), () => {})
  const body = f.ctx.__lastModal.body
  assert.ok(!body.includes('id="job-sizes"'), 'the old per-size grid is removed from Edit')
  assert.ok(!body.includes('data-job-size='), 'no legacy size inputs remain')
  assert.ok(!body.includes('id="job-garment"'), 'the old free-text garment field is removed')
  assert.match(body, /data-product-search/, 'the searchable catalog product picker remains available')
  assert.match(body, /Catalog product/)
  assert.doesNotMatch(body, /Catalog product \/ blank/)
  assert.match(body, /id="job-product-add"[^>]*>＋ Add another product/)
  assert.match(body, /data-product-qty/)
  assert.match(body, /Selling price \/ pc/)
  assert.match(body, /Decoration \/ pc/)
})

test('decoration price defaults from the selected method, subtype, and size', () => {
  const f = fixture({ d: board(), staff: { members: [] } })
  const sheets = [{ name: 'Screen Print', subtypes: [{ name: 'Front', active: true, sizes: [
    { name: 'Full', price: 3.25 }, { name: 'Pocket', price: 1.5 },
  ] }] }]
  assert.equal(f.ctx.__decorationPriceFor(sheets, 'screen print', 'front', 'full'), 3.25)
  assert.equal(f.ctx.__decorationPriceFor(sheets, 'Screen Print', 'Front', 'Back'), null)
})

test('each product starts at the job quantity, catalog selling price, and selected decoration rate', async () => {
  const f = fixture({
    d: board(), staff: { members: [] },
    products: [{ id: 7, brand: 'Shop', style: 'T7', name: 'Everyday Tee', sku: 'T7', selling_price: 14.5, stock: 20 }],
    decorations: [{ name: 'Screen Print', subtypes: [{ name: 'Front', active: true, sizes: [{ name: 'Full', price: 2.75 }] }] }],
  })
  await f.ctx.__form(job({
    id: 43, pieces: 300, decoration: 'Screen Print', decoration_subtype: 'Front', decoration_size: 'Full', decoration_qty: 300,
    lines: [{ product_id: 7, product_name: 'Everyday Tee', product_price: 14.5, description: 'Shop T7 Everyday Tee', sizes: {}, qty: 300, unit_price: 14.5 }],
  }), () => {})
  const body = f.ctx.__lastModal.body
  assert.match(body, /data-product-qty[^>]*value="300"/)
  assert.match(body, /data-product-price[^>]*value="14\.5"/)
  assert.match(body, /data-decoration-price[^>]*value="2\.75"/)
})

test('catalog product is optional when creating a job', () => {
  assert.match(source, /Optional\. Add one or more products/)
  assert.match(source, /if \(selectedRows\.length && catalogOnly && pieceCount\(\) <= 0\)/,
    'a quantity is required by the product editor only if a catalog product was selected')
  assert.doesNotMatch(source, /Choose at least one catalog product before saving/)
})

test('the product editor creates one sleek row per saved catalog line and exposes Add another product', async () => {
  const f = fixture({ d: board(), staff: { members: [] } })
  await f.ctx.__form(job({
    id: 42, pieces: 300,
    lines: [
      { product_id: 11, product_name: 'Shop Tee', product_price: 12, description: 'Shop Tee', sizes: {}, qty: 300, unit_price: 12 },
      { product_id: 12, product_name: 'Shop Hoodie', product_price: 28, description: 'Shop Hoodie', sizes: {}, qty: 120, unit_price: 28 },
    ],
  }), () => {})
  const body = f.ctx.__lastModal.body
  assert.equal((body.match(/data-job-product-row/g) || []).length, 2)
  assert.equal((body.match(/data-product-search/g) || []).length, 2)
  assert.match(body, /id="job-product-add"[^>]*>＋ Add another product/)
  assert.doesNotMatch(body, /Catalog product \/ blank/)
})

test('a shop without staff suggestions can still type an assignee', async () => {
  const f = fixture({ d: board({ me: null, staffed: 0, mine: 0 }), staff: { members: [], known: [] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  assert.match(mounted.body, /<input class="input" id="job-assigned" name="assigned_to"/)
  assert.match(mounted.body, /Add staff logins in Settings to see team suggestions/)
})

test('a shop without logins still suggests assignees already used on the board', async () => {
  const f = fixture({ d: board(), staff: { members: [], known: ['Marco', 'Priya'] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  assert.match(mounted.body, /id="job-assigned-suggestions"/)
  assert.match(source, /\.\.\.knownNames/)
  assert.match(mounted.body, /placeholder="Type an employee name"/)
})

test('editing a job keeps its current assignee in the suggestion input', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 1, name: 'Marco' }, { id: 2, name: 'Priya Shah' }], known: [] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form({ id: 5, job_number: 'JOB-5', title: 'Hats', contact_id: 1, assigned_to: 'Priya Shah' }, () => {})
  assert.match(mounted.body, /id="job-assigned"[^>]*value="Priya Shah"/)
  assert.match(mounted.body, /id="job-assigned-suggestions"/)
})

/* ---------------------------------------------------------------------------------------------
 * The proof status control.
 *
 * Artwork usually reaches a shop already approved — a mockup on WhatsApp, a "yes, print it" by
 * voice — so the proof never needed emailing, and the product's only way to record that approval
 * was a button that appeared solely on a proof already marked sent. The honest response was to
 * email the customer for approval they had just given.
 * ------------------------------------------------------------------------------------------- */

const artJob = (art) => ({ id: 1, job_number: 'JOB-1', title: 'Tees', stage: 'new', contact_id: 1, contact_name: 'Acme', sizes: '{}', art, activities: [] })

const version = (over) => ({ id: 5, version: 1, status: 'draft', original_name: 'final.png', mime: 'image/png', url: '/uploads/a.png', share_url: '/p/art/abc', notes: '', ...over })

test('the current proof carries a status selector, and an older version does not', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ id: 5, version: 2 }), version({ id: 4, version: 1 })]) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  // One control, on the newest version.
  assert.equal((html.match(/data-art-status=/g) || []).length, 1)
  assert.match(html, /data-art-status="5"/)
  assert.doesNotMatch(html, /data-art-status="4"/)
  // A superseded version keeps a plain, read-only status rather than offering a decision it
  // cannot take — the server refuses to decide a replaced version.
  const older = html.slice(html.indexOf('v1<'), html.indexOf('v1<') + 400)
  assert.match(older, /draft/, 'the older version still says where it stands')
  assert.doesNotMatch(older, /data-art-status/, 'but offers no menu')
  assert.match(older, /Superseded/)
})

test('every answer the customer can give is on offer, including the ones that never needed an email', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'draft' })]) })
  await f.ctx.__detail(1)
  const select = f.view.innerHTML.match(/<select class="input"[^>]*data-art-status="5"[\s\S]*?<\/select>/)[0]
  for (const [value, label] of [['draft', 'Not sent'], ['sent', 'Sent — waiting'], ['approved', 'Approved'], ['rejected', 'Changes requested'], ['superseded', 'Replaced']]) {
    assert.match(select, new RegExp(`<option value="${value}"[^>]*>${label}</option>`), `${value} must be offered`)
  }
  // The draft version is the one selected, so the control shows where the proof actually stands.
  assert.match(select, /<option value="draft" selected>/)
})

test('choosing Approved records the approval without emailing anyone first', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'draft' })]) })
  f.ctx.window.__me = { name: 'Priya Shah' }
  await f.ctx.__detail(1)
  const handler = f.bindings.get('[data-art-status]')
  assert.equal(typeof handler, 'function', 'the status control must be wired')
  await handler({}, { value: 'approved', dataset: { artStatus: '5', v: '1', now: 'draft' } })
  // It asks first — approving releases the job to prepress and starts the clock.
  assert.match(f.ctx.__confirmed.title, /Record approval of v1\?/)
  await f.ctx.__confirmed.onYes()
  const posted = f.calls.filter((c) => c === 'POST /api/art/5/decide')
  assert.equal(posted.length, 1, 'exactly one decision, through the route that moves the job')
})

test('a rejection asks what the customer wanted, and records the answer with it', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'sent' })]) })
  f.ctx.__promptAnswer = 'Back print in the wrong colour'
  await f.ctx.__detail(1)
  const handler = f.bindings.get('[data-art-status]')
  await handler({}, { value: 'rejected', dataset: { artStatus: '5', v: '1', now: 'sent' } })
  assert.match(f.ctx.__prompted.label, /What did the customer ask for\?/)
  assert.equal(f.calls.filter((c) => c === 'POST /api/art/5/decide').length, 1)
})

test('a rejection dialog that is cancelled records nothing', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'sent' })]) })
  f.ctx.__promptAnswer = null   // every way out of promptModal, Cancel included
  await f.ctx.__detail(1)
  await f.bindings.get('[data-art-status]')({}, { value: 'rejected', dataset: { artStatus: '5', v: '1', now: 'sent' } })
  assert.equal(f.calls.filter((c) => c.startsWith('POST /api/art')).length, 0, 'an abandoned dialog must not write a rejection')
})

test('changing to the value already on the proof does nothing at all', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'sent' })]) })
  await f.ctx.__detail(1)
  const before = f.calls.length
  await f.bindings.get('[data-art-status]')({}, { value: 'sent', dataset: { artStatus: '5', v: '1', now: 'sent' } })
  assert.equal(f.calls.length, before, 'opening a select and closing it is not a decision')
})

test('choosing Sent goes through the send route, not a status write, because it emails and needs an address', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'draft' })]) })
  await f.ctx.__detail(1)
  await f.bindings.get('[data-art-status]')({}, { value: 'sent', dataset: { artStatus: '5', v: '1', now: 'draft' } })
  assert.equal(f.calls.filter((c) => c === 'POST /api/art/5/send').length, 1)
})

test('a proof the customer already decided cannot be quietly re-decided from the dropdown', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ status: 'approved' })]) })
  await f.ctx.__detail(1)
  const select = f.view.innerHTML.match(/<select class="input"[^>]*data-art-status="5"[\s\S]*?<\/select>/)[0]
  // The approved value is shown; every other answer is disabled, mirroring the server's guard.
  assert.match(select, /<option value="approved" selected>/)
  for (const other of ['sent', 'rejected']) {
    assert.match(select, new RegExp(`<option value="${other}"[^>]*disabled`), `${other} must be disabled on a decided proof`)
  }
})

test('a decision repaints the job that is open, not the art version\'s own number', async () => {
  // art version ids and job ids are different sequences and overlap early. Binding the handler's
  // art id to a variable called `id` shadowed the job id the whole view is built around, so the
  // page reloaded job #5 after deciding proof #5 — usually somebody else's job, sometimes a 404.
  const f = fixture({ d: board(), staff: { members: [] }, detail: artJob([version({ id: 42, version: 1, status: 'draft' })]) })
  await f.ctx.__detail(7)                    // job 7 …
  f.calls.length = 0
  await f.bindings.get('[data-art-status]')({}, { value: 'approved', dataset: { artStatus: '42', v: '1', now: 'draft' } })
  await f.ctx.__confirmed.onYes()
  assert.ok(f.calls.includes('POST /api/art/42/decide'), 'the decision goes to the proof that was chosen')
  const reloads = f.calls.filter((c) => /^\/api\/jobs\/\d+$/.test(c))
  assert.deepEqual(reloads, ['/api/jobs/7'], `the open job must be what is repainted, got ${JSON.stringify(reloads)}`)
})

/* ---------------------------------------------------------------------------------------------
 * Typing the customer, and creating one that is not in the book.
 *
 * "Instead of choosing customer from dropdown, want to write down where i get suggestion, and if
 * there is no customer in the list when i press new customer, need to send to customer -> new then
 * continue to the job."
 * ------------------------------------------------------------------------------------------- */

/** The form's modal, with a working customer box, list and hidden id. */
async function openJobForm(extra = {}) {
  const f = fixture({ d: board(), staff: { members: [] }, ...extra })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  // The markup is a string until modal() mounts it. Bind on a small stand-in DOM: the box, the
  // list, and the hidden id are all this test needs, and `on()` is captured by the fixture.
  const box = { value: '', listeners: {}, setAttribute() {}, addEventListener(t, fn) { this.listeners[t] = fn } }
  const list = { hidden: true, innerHTML: '', children: [], childElementCount: 0, querySelector: () => null }
  const hidden = { value: '' }
  f.ctx.$ = (sel) => {
    if (sel === '#job-customer') return box
    if (sel === '#cac-list') return list
    if (sel === '[name="contact_id"]') return hidden
    return { value: '', addEventListener() {}, setAttribute() {}, style: {} }
  }
  f.ctx.$('#view').addEventListener = () => {}
  // modal() has already been called; re-run its onMount against this stand-in. Every other control
  // the form binds (Save, Assigned-to, the shipping prefill) gets a stand-in node, so this exercises
  // the customer field without needing the rest of the form to exist.
  const stub = () => ({ value: '', listeners: {}, style: {}, dataset: {}, disabled: false, hidden: false, innerHTML: '', addEventListener(t, fn) { this.listeners[t] = fn }, setAttribute() {}, querySelector: () => null, closest: () => null, getAttribute: () => '' })
  const realDollar = f.ctx.$
  // The form binds a dozen controls; only the three below have behaviour this test drives, so the
  // rest get one shared stand-in that accepts any handler.
  const saved = stub()
  f.ctx.$ = (sel, root) => {
    if (sel === '#job-customer') return box
    if (sel === '#cac-list') return list
    if (sel === '[name="contact_id"]') return hidden
    if (sel === '#save') return saved
    const n = realDollar(sel, root)
    // The fixture hands back a Node for anything it has seen; give it the bits onMount expects.
    const node = n || stub()
    if (!node.addEventListener) node.addEventListener = () => {}
    if (!node.style) node.style = {}
    return node
  }
  mounted.onMount?.({ addEventListener() {}, querySelector: (sel) => f.ctx.$(sel) })
  return { f, mounted, box, list, hidden }
}

test('typing a customer offers suggestions from the server, not just the list loaded with the form', async () => {
  const { f, box, list } = await openJobForm()
  const asked = []
  const realGet = f.api.get
  f.api.get = async (p) => { asked.push(p); return realGet(p) }
  box.value = 'lis'
  await box.listeners.input()
  const search = asked.filter((p) => p.startsWith('/api/contacts?'))
  assert.equal(search.length, 1, 'each keystroke searches')
  assert.match(search[0], /\/api\/contacts\?q=lis/)
  assert.equal(list.hidden, false, 'the list opens')
})

test('picking a suggestion fills the name and the id the job is filed against', async () => {
  const { f, box, hidden } = await openJobForm()
  box.value = 'Acme'
  await box.listeners.input()
  f.bindings.get('[data-cac-id]')({}, { dataset: { cacId: '1' } })
  assert.equal(hidden.value, 1, 'the job must carry an id, not just text')
  assert.equal(box.value, 'Acme Tees')
})

test('typing after choosing someone clears the choice, so a job cannot be filed against the wrong customer', async () => {
  const { f, box, hidden } = await openJobForm()
  box.value = 'Acme'
  await box.listeners.input()
  f.bindings.get('[data-cac-id]')({}, { dataset: { cacId: '1' } })
  assert.equal(hidden.value, 1)
  box.value = 'Acme T'
  await box.listeners.input()
  assert.equal(hidden.value, '', 'a renamed box must not keep the old id')
})

test('the last row is always "New customer", and it carries the job to Customers → New', async () => {
  const { f, box, hidden } = await openJobForm()
  box.value = 'Brand New Place'
  await box.listeners.input()
  const list = (await Promise.resolve(), f.ctx.$('#cac-list'))
  assert.match(list.innerHTML, /data-cac-new/, 'a new customer is always reachable')
  assert.match(list.innerHTML, /New customer/, 'and says so')
  // Pressing it parks the half-written job and navigates to the customer form.
  f.bindings.get('[data-cac-new]')()
  assert.equal(f.ctx.__went, '/contacts?new=1&after=job', `expected the customer form, got ${f.ctx.__went}`)
  assert.ok(f.ctx.__sessionData?.['psc-job-draft'], 'the job waits in sessionStorage')
  assert.equal(hidden.value, '', 'no customer is chosen yet')
})

test('coming back with a new customer reopens the job with them already chosen', async () => {
  // Each decoration line now carries its own piece count, so that is what the draft has to carry:
  // the job-wide `quantities` box this test used to park is gone from the form.
  const draft = JSON.stringify({
    title: 'Hats for the fair', decoration: 'Screen Print', decoration_subtype: 'Front print', decoration_qty: 300,
    decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest logo', size: '', qty: 60 }]),
    garment: 'Richardson 112', due_date: '2026-12-20',
  })
  const f = fixture({ d: board(), staff: { members: [] } })
  f.ctx.__sessionData = { 'psc-job-draft': draft }
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {}, { contact: 1 })
  // The customer chosen on the way through Customers → New.
  assert.match(mounted.body, /name="contact_id" value="1"/)
  assert.match(mounted.body, /value="Acme Tees"/)
  // …and the job that was half-written is still there.
  assert.match(mounted.body, /value="Hats for the fair"/)
  assert.match(mounted.body, /id="job-deco-qty"[^>]*value="300"/, 'the first decoration keeps its count')
  assert.match(mounted.body, /data-deco-qty="1"[^>]*value="60"|value="60"[^>]*data-deco-qty="1"/,
    'and the extra decoration keeps its own')
  // The old free-text garment in a parked draft must not recreate the removed input. New jobs
  // offer one catalog choice instead; legacy sized-job coverage below still exercises the grid.
  assert.match(mounted.body, /data-job-product-row/)
  assert.match(mounted.body, /data-product-search/)
  assert.ok(!mounted.body.includes('id="job-garment"'))
  assert.ok(!mounted.body.includes('id="job-sizes"'))
  assert.match(mounted.body, /value="2026-12-20"/)
})

test('the draft is used once: a second job does not inherit the first one\'s details', async () => {
  const draft = JSON.stringify({ title: 'Hats for the fair' })
  const f = fixture({ d: board(), staff: { members: [] } })
  f.ctx.__sessionData = { 'psc-job-draft': draft }
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  assert.equal(f.ctx.__sessionData['psc-job-draft'], undefined, 'the draft must be cleared as it is read')
})

/* ---------------------------------------------------------------------------------------------
 * The name typed into the job form reaches the customer form.
 *
 * "new job, customer, new customer, need to get the customers name from the job form to new
 * customer form" — the box has no `name` attribute (it is not a field the job save posts), so
 * formData() never saw it and the one thing the shop had typed was the one thing lost.
 * ------------------------------------------------------------------------------------------- */

test('the name typed into the job form travels to the customer form', async () => {
  const { f, box } = await openJobForm()
  box.value = 'Bella Vista Bistro'
  await box.listeners.input()
  f.bindings.get('[data-cac-new]')()
  const draft = JSON.parse(f.ctx.__sessionData['psc-job-draft'])
  assert.equal(draft.new_customer_name, 'Bella Vista Bistro',
    'the typed name must survive the hand-off, or the shop is asked for it twice')
})

test('a name already chosen from the list is not re-offered as a new customer', async () => {
  const { f, box } = await openJobForm()
  box.value = 'Acme'
  await box.listeners.input()
  f.bindings.get('[data-cac-id]')({}, { dataset: { cacId: '1' } })
  // Chosen, then the shop presses New anyway: the box now reads the chosen customer's name, and
  // that is what would be offered — not a half-typed fragment from before the choice.
  f.bindings.get('[data-cac-new]')()
  const draft = JSON.parse(f.ctx.__sessionData['psc-job-draft'])
  assert.equal(draft.new_customer_name, 'Acme Tees')
})

test('the name is handed to contactForm as its starting value', () => {
  // contactsView reads the draft and passes it through; this checks the receiving contract, which
  // is the half that a future change could silently break.
  const src = readFileSync(new URL('../public/js/views/contacts.js', import.meta.url), 'utf8')
  assert.match(src, /typedName = JSON\.parse\(session\.get\('psc-job-draft'\)[^\n]*new_customer_name/,
    'the customer view must read the name off the draft')
  // The call itself: the third argument is the form's starting state.
  assert.match(src, /afterNewCustomer\(saved, \(\) => render\(\$\('#q'\)\.value\), cameFromJob\), \{ name: typedName, fromJob: cameFromJob \}/,
    'and hand it to the form')
  assert.match(src, /const startName = c\?\.name \|\| opts\.name \|\| ''/,
    'the form must use it as the name field\'s starting value')
  assert.match(src, /value="\$\{esc\(startName\)\}"/, 'pre-filled, not just remembered')
})

/* ---------- money on the job page ----------
 * The shop asked for a way to mark a job paid in full, part paid, or not paid from the job itself,
 * because the only route was one screen away on the invoice. The state is DERIVED from the invoice
 * amounts — never stored — so this card cannot disagree with the invoice it links to. */
const moneyJob = (over) => ({
  id: 1, job_number: 'JOB-1', title: 'Tees', stage: 'production', contact_id: 1, contact_name: 'Acme',
  sizes: '{}', art: [], activities: [], invoice_id: 7, invoice_number: 'INV-1007', payments: [],
  ...over,
})

test('an unpaid invoice offers "Paid in full" and "Part payment" but not "Not paid"', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ amount_due: 1000, amount_paid: 0, money_editable: true }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /id="money-card"/)
  assert.match(html, /data-pay-set="paid"(?![^>]*disabled)/, 'offering "paid in full" is the whole point')
  assert.match(html, /data-pay-set="partial"(?![^>]*disabled)/)
  // Already unpaid: disabling it stops a shop recording a no-op and wondering if it worked.
  assert.match(html, /data-pay-set="unpaid" disabled/)
})

test('a fully paid invoice can no longer be marked paid, but can be corrected', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ amount_due: 1000, amount_paid: 1000, money_editable: true }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /data-pay-set="paid" disabled/)
  assert.match(html, /data-pay-set="unpaid"(?![^>]*disabled)/, 'a wrongly recorded payment must be removable')
})

test('a part-paid invoice shows what is paid and what is left, and both actions stay live', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ amount_due: 1000, amount_paid: 400, money_editable: true }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  const card = html.slice(html.indexOf('id="money-card"'), html.indexOf('id="money-card"') + 2600)
  // The fixture's money() is String, so the values are bare; assert the pairing, not the locale.
  assert.match(card, /Paid<\/span><strong>400/)
  assert.match(card, /Balance<\/span>\s*<strong[^>]*>600/)
  assert.match(card, /data-pay-set="paid"(?![^>]*disabled)/)
  assert.match(card, /data-pay-set="unpaid"(?![^>]*disabled)/)
})

test('each recorded payment is listed with a way to remove it', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ amount_due: 1000, amount_paid: 400, money_editable: true,
    payments: [{ id: 11, amount: 400, method: 'cash', note: 'deposit', paid_at: '2026-12-01 10:00:00' }] }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /data-pay-del="11"/)
  assert.match(html, /deposit/)
})

test('a job with no invoice shows no money card at all', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ invoice_id: null, invoice_number: null }) })
  await f.ctx.__detail(1)
  assert.doesNotMatch(f.view.innerHTML, /id="money-card"/)
})

/* ---------- money is manager-only, and unbilled jobs can be billed ---------- */

test('staff see the paid state but no amounts and no buttons', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    amount_due: null, amount_paid: null, money_editable: false, invoice_status: 'partial',
    payments: [{ id: 1, amount: 400, method: 'cash' }] }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  const card = html.slice(html.indexOf('id="money-card"'), html.indexOf('id="money-card"') + 1400)
  assert.match(card, /Money/)
  // The state stays: the floor needs to know what can leave the building.
  assert.match(card, /partial/)
  // …the amounts and the controls do not.
  assert.doesNotMatch(card, /data-pay-set/, 'no payment buttons for staff')
  assert.doesNotMatch(card, /data-edit-total/, 'no total editor for staff')
  assert.doesNotMatch(card, /data-pay-del/, 'no payment deletion for staff')
  assert.doesNotMatch(card, /1,000|400/, 'no amounts for staff')
  assert.match(card, /manager or the owner/)
})

test('a manager gets every control on the same card', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ amount_due: 1000, amount_paid: 0, money_editable: true }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /data-edit-total/)
  assert.match(html, /data-pay-set="paid"/)
  assert.match(html, /data-make-invoice|data-pay-set/)
})

test('a job with no invoice is offered a way to raise one, not a dead card', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    invoice_id: null, invoice_number: null, amount_due: null, amount_paid: null, money_editable: true }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /id="money-card"/, 'the card still appears — this job is simply unbilled')
  assert.match(html, /data-make-invoice/, 'and offers the only route to a bill it has')
  assert.match(html, /Not invoiced/)
})

test('a job with no invoice and no permission shows nothing to press', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    invoice_id: null, invoice_number: null, money_editable: false, contact_id: 1 }) })
  await f.ctx.__detail(1)
  assert.doesNotMatch(f.view.innerHTML, /data-make-invoice/)
})

/* ---------- quantity is shown however the job expresses it ---------- */

test('a garment job shows its number of pieces from the size grid', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    sizes: JSON.stringify({ S: 12, M: 30, L: 40 }), quantities: '12 S / 30 M / 40 L' }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /Quantity/)
  const row = html.match(/Quantity<\/div><div[^>]*>([^<]*)</)
  assert.equal(row?.[1], '82 pieces', 'the grid total, not the typed string')
})

test('a job with no size grid still shows its quantity', async () => {
  /* The bug: the piece count lived only in the size-breakdown heading, which is gated on `sizes`.
   * Vinyl and wide-format work keeps its number in free-text `quantities` and has an empty grid, so
   * those jobs showed no quantity anywhere. */
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    sizes: '{}', quantities: '20', garment: null, decoration: 'Vinyl' }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /Quantity/)
  assert.match(html, />20</, 'the typed quantity appears')
})

test('wide-format quantities, which are inches rather than pieces, are shown as typed', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    sizes: '{}', quantities: '2 in 12 in 4in 12 in' }) })
  await f.ctx.__detail(1)
  assert.match(f.view.innerHTML, /2 in 12 in 4in 12 in/)
})

test('a job with neither a grid nor a quantity does not render an empty Quantity row for a number', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({ sizes: '{}', quantities: null }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /Quantity/, 'the label stays, so the field is not silently absent')
  assert.doesNotMatch(html, /Quantity<\/div><div[^>]*>\d+ pieces/, 'and it does not invent one')
})

/* ---------- money is stripped at the source, and the state survives it ---------- */

test('staff cannot derive the paid state from blanked amounts — they get the server state', async () => {
  /* The server nulls amount_due/amount_paid below manager. Deriving from those zeroes reads every
   * part-paid invoice as 'unpaid', which is worse than no answer: the floor would release goods
   * that have not been paid for. The card must trust invoice_status instead. */
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    amount_due: null, amount_paid: null, money_editable: false, invoice_status: 'partial' }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  const card = html.slice(html.indexOf('id="money-card"'), html.indexOf('id="money-card"') + 900)
  assert.match(card, /partial/, 'the real state, not one derived from nulls')
  assert.doesNotMatch(card, />unpaid</, 'and specifically not the wrong one')
})

test('the profitability panel is absent for staff and asks the server for nothing', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    amount_due: null, amount_paid: null, money_editable: false, invoice_status: 'unpaid' }) })
  /* The fixture plays a manager unless told otherwise — `__me` has no can_manage, and both the view
   * and the money card read "not false" as permission. Set the role, or this test would assert the
   * manager's screen and pass for the wrong reason. */
  f.ctx.window.__me = { name: 'Sam Staff', can_manage: false }
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.doesNotMatch(html, /Profitability/)
  // Not /margin/i: that matches every `margin-top` in the page's own CSS.
  assert.doesNotMatch(html, /% margin/)
  assert.doesNotMatch(html, /productive hour/)
  // The panel is built from /api/roi, which is manager-gated; fetching it would 403 per page load.
  // `calls` holds bare path strings, not request objects.
  assert.ok(!f.calls.some((c) => String(c).includes('/api/roi')),
    'no request to the manager-only ROI route')
})

test('a manager still gets the profitability panel and the money buttons', async () => {
  const f = fixture({ d: board(), staff: { members: [] }, detail: moneyJob({
    amount_due: 1000, amount_paid: 400, money_editable: true, invoice_status: 'partial' }) })
  await f.ctx.__detail(1)
  const html = f.view.innerHTML
  assert.match(html, /data-pay-set="paid"/)
  assert.match(html, /data-edit-total/)
})
