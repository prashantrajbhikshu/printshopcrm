import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/#/board', pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
for (const key of ['navigator', 'localStorage', 'sessionStorage', 'location', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'File', 'FormData', 'Blob', 'getComputedStyle', 'MutationObserver'])
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
globalThis.addEventListener = dom.window.addEventListener.bind(dom.window)
globalThis.removeEventListener = dom.window.removeEventListener.bind(dom.window)
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)

const { api } = await import('../public/js/core.js')
const { jobDetailView } = await import('../public/js/views/board.js')
const { productionView, productionJobView } = await import('../public/js/views/production.js')
const { purchasingView } = await import('../public/js/views/purchasing.js')
const { calendarView } = await import('../public/js/views/calendar.js')
const { jobsView } = await import('../public/js/views/jobs.js')
const { artProductionContent } = await import('../public/js/art-production.js')

const staff = { role: 'staff', can_manage: false }, owner = { role: 'owner', can_manage: true }
const settle = () => new Promise((r) => setTimeout(r, 15))
async function show(me, hash, view, replies) {
  document.body.innerHTML = '<h1 id="page-title"></h1><div id="crumb"></div><div id="page-actions"></div><main id="view"></main><div id="modal-root"></div>'
  window.__me = me
  location.hash = hash
  api.get = async (path) => {
    const hit = Object.entries(replies).find(([start]) => path.startsWith(start))
    if (!hit) throw new Error('Not in this fixture: ' + path)
    return hit[1](me)
  }
  await view(); await settle()
  return document.querySelector('#view')
}

const job = { id: 1, job_number: 'JOB-1', title: 'Tees', stage: 'production', status: 'active', contact_id: 1, contact_name: 'Acme', sizes: '{}', decoration: 'DTF Print', art: [], activities: [] }
const order = (over) => ({ id: 9, po_number: 'PO-9', status: 'partial', ordered: 10, received: 4, short: 6, fully_received: false, lines: [{ id: 1, size: 'M', style: 'Tee', qty_ordered: 10, qty_received: 4, short: 6 }], ...over })
const jobReplies = (...orders) => ({ '/api/jobs/1/purchase-orders': () => ({ purchase_orders: orders }), '/api/waste/jobs/1': () => ({ rows: [], loss_amount: 0 }), '/api/jobs/1': () => job })
const openJob = (me, ...orders) => show(me, '#/jobs/1', () => jobDetailView('1'), jobReplies(...orders))

test('the purchase order and its data file are on a manager’s job page and not on a staff one', async () => {
  const theirs = await openJob(owner)
  assert.ok(theirs.querySelector('#po-order'))
  assert.match(theirs.innerHTML, /\/api\/jobs\/1\/po\?download=1/)
  const mine = await openJob(staff)
  assert.equal(mine.querySelector('#po-order'), null)
  assert.doesNotMatch(mine.textContent, /purchase order|JSON|Blank garments/i)
  assert.doesNotMatch(mine.innerHTML, /\/api\/jobs\/1\/po\b/)
  assert.match(mine.textContent, /Drop a proof here or click to upload/, 'art can still be uploaded')
  assert.doesNotMatch(mine.textContent, /requires a new approval/)
})

test('staff see what has arrived and a way to count it, never a button the server refuses', async () => {
  const theirs = await openJob(owner, order())
  assert.ok(theirs.querySelector('[data-recv]') && theirs.querySelector('[data-closepo]'))
  const mine = await openJob(staff, order(), order({ id: 10, status: 'closed' }), order({ id: 11, status: 'received', short: 0, received: 10, fully_received: true }))
  const card = mine.querySelector('#po-recv-body')
  assert.equal(card.querySelectorAll('button').length, 0)
  assert.match(card.textContent, /4\/10 received · 6 short/)
  const links = [...card.querySelectorAll('a')]
  assert.deepEqual(links.map((a) => a.getAttribute('href')), ['#/production/jobs/1?receiving=1'], 'only the open order needs counting')
})

const sheet = (me) => ({
  manager: me.can_manage, job: { id: 1, job_number: 'JOB-1', title: 'Tees', decoration: 'DTF Print', due_date: '', shipping_address: '' }, revision: 1, tasks: [], members: [], pos: [], art: [], events: [],
  counts: {}, count_expectations: { sizes: { M: 10 }, flatQty: 0, total: 10, hasFlat: false }, timing: { enabled: false, turnaround_days: 5, day_basis: 'business' },
  shipping: { records: [], scopes: [{ scope: 'job:1', title: 'JOB-1', can_record: true }] },
})
const purchasing = () => ({ rows: [{ ...order(), job_id: 1, job_number: 'JOB-1', title: 'Tees', job_status: 'active', supplier: 'Fixture', outstanding: 6, placement_confirmed: false, placement_state: 'unverified_legacy' }, { ...order({ id: 10, status: 'closed' }), outstanding: 6, placement_confirmed: true }],
  summary: { needs_attention: 1, outstanding_units: 6, needs_confirmation: 1, short_closed: 1 }, suppliers: [], q: '', supplier: '', state: 'all', total: 2, page: 1, pages: 1, page_size: 25 })
const queue = (me) => ({ manager: me.can_manage, departments: [], department: '', groups: [{ decoration: 'DTF Print', subtypes: [{ subtype: '', jobs: [{ job_id: 1, job_number: 'JOB-1', title: 'Tees', stage: 'new', qty: 10 }] }] }], rows: [], members: [], job_count: 1, ready: 0, waiting: 0, pages: 1 })

const screens = [
  { name: 'work sheet', hash: '#/production/jobs/1', view: () => productionJobView('1'), replies: { '/api/production/jobs/1/labels': (me) => ({ labels: [], can_buy: false, setup: { connected: false, ship_from_ready: false, manager: me.can_manage } }), '/api/production/jobs/1': sheet },
    help: [/Changing production shifts/, /Timeline · off/, /Shortages stay open/, /Customer-supplied or manually purchased/, /EasyPost/, /Recording tracking does not/, /Add each parcel/],
    needed: [/Enter the total received so far, not just today’s delivery/, /No shipping address saved\. Check with the job owner/, /Ask a manager to set this up/, /No shipment recorded\./] },
  { name: 'department queue', hash: '#/production', view: productionView, replies: { '/api/production': queue }, help: [/more than one decoration appears/], needed: [/1 job/, /JOB-1/] },
  { name: 'task list', hash: '#/production?view=tasks', view: productionView, replies: { '/api/production': queue }, help: [/Open a job to see counts/, /Add a workflow/], needed: [/0 ready · 0 waiting/, /No open tasks in this queue\./] },
  { name: 'purchasing', hash: '#/purchasing', view: purchasingView, replies: { '/api/purchasing': purchasing }, help: [/Every purchase order recorded/, /Totals for this search/, /undated jobs last/, /do not confirm an order was placed/, /closed, not received/],
    needed: [/2 purchase orders in this view\./, /Placement unverified/, /Closed short/, /4 \/ 10 received/, /Open receiving/] },
  { name: 'calendar', hash: '#/calendar', view: calendarView, replies: { '/api/calendar': () => ({ events: [], departments: [], unscheduled: [{ job_id: 1, job_number: 'JOB-1', title: 'Tees' }], unscheduled_count: 1, event_count: 0 }), '/api/production/calendar': () => ({ events: [], departments: [], unscheduled: [{ job_id: 1, job_number: 'JOB-1', title: 'Tees' }], unscheduled_count: 1, event_count: 0 }) },
    help: [/Timing never blocks/, /no customer due date or active timeline/], needed: [/Unscheduled jobs · 1/, /JOB-1/] },
  { name: 'job history', hash: '#/jobs', view: jobsView, replies: { '/api/jobs': () => ({ jobs: [], rows: [], total: 0 }) }, help: [/Jobs move here when/], needed: [/Nothing completed yet/] },
]
for (const s of screens) test(`${s.name}: managers keep the explanations, staff get only what they need`, async () => {
  const theirs = (await show(owner, s.hash, s.view, s.replies)).textContent
  for (const line of s.help) assert.match(theirs, line)
  const mine = (await show(staff, s.hash, s.view, s.replies)).textContent
  for (const line of s.help) assert.doesNotMatch(mine, line)
  for (const line of s.needed) assert.match(mine, line)
})

test('a timeline that is on still tells staff the date and warns when it is after the due date', async () => {
  const late = (me) => { const d = sheet(me); d.job.due_date = '2026-12-20'; d.timing = { enabled: true, planned_production_date: '2026-12-28', turnaround_days: 5, day_basis: 'business' }; return d }
  const mine = (await show(staff, '#/production/jobs/1', () => productionJobView('1'), { ...screens[0].replies, '/api/production/jobs/1': late })).textContent
  assert.match(mine, /Production: /)
  assert.match(mine, /planned after the customer due date/)
  assert.doesNotMatch(mine, /Changing production shifts/)
})

test('file review keeps its status and blocking reasons for staff without the explanation', () => {
  const draft = { files: {}, source: [], production: [] }, data = { blocking_reasons: ['No approved proof.'], allowed_upload_types: [] }
  const mine = artProductionContent(data, draft, false, 1)
  assert.doesNotMatch(mine, /Customer approval records the appearance/)
  assert.match(mine, /Not released/); assert.match(mine, /No approved proof\./)
  assert.match(artProductionContent(data, draft, true, 1), /Customer approval records the appearance/)
})
