import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/#/board', pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
for (const key of ['navigator', 'localStorage', 'sessionStorage', 'location', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'File', 'FormData', 'Blob', 'getComputedStyle', 'MutationObserver'])
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
globalThis.addEventListener = dom.window.addEventListener.bind(dom.window)
globalThis.removeEventListener = dom.window.removeEventListener.bind(dom.window)
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)

const { api, closeModal } = await import('../public/js/core.js')
const { jobDetailView, jobForm } = await import('../public/js/views/board.js')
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
  assert.ok(document.querySelector('#page-actions #edit.job-edit'), 'the job Edit button is available to staff')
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

test('staff can see New job and Edit while delete and administration stay hidden', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8')
  document.head.appendChild(style)
  document.body.className = 'role-staff'
  document.body.innerHTML = '<button id="new-job">New job</button><button id="edit" class="job-edit">Edit job</button><button id="del">Delete</button><button id="new-trigger">Admin</button>'
  assert.notEqual(getComputedStyle(document.querySelector('#new-job')).display, 'none')
  assert.notEqual(getComputedStyle(document.querySelector('#edit')).display, 'none')
  assert.equal(getComputedStyle(document.querySelector('#del')).display, 'none')
  assert.equal(getComputedStyle(document.querySelector('#new-trigger')).display, 'none')
  document.querySelector('#edit').className = ''
  assert.equal(getComputedStyle(document.querySelector('#edit')).display, 'none', 'other screens keep their Edit button hidden')
  style.remove()
  document.body.className = ''
  document.body.innerHTML = ''
})

const formProducts = [{ id: 7, brand: 'Shop', style: 'T7', name: 'Everyday Tee', sku: 'T7', stock: 20, selling_price: 14.5, cost: 4 }]
const formDecorations = [{ name: 'Screen Print', active: true, subtypes: [{ name: 'Front', active: true, sizes: [{ name: 'Full', price: 2.75, setup: 50 }] }] }]
async function openJobForm(job = null) {
  closeModal()
  document.body.innerHTML = '<div id="modal-root"></div><div id="announce" aria-live="polite"></div>'
  document.body.className = 'role-staff'
  window.__me = { ...staff, member: { name: 'Sita', email: 'sita@example.test', role: 'staff' } }
  location.hash = '#/board'
  api.get = async (path) => {
    if (path === '/api/contacts' || path.startsWith('/api/contacts?')) return { contacts: [{ id: 1, name: 'Acme', shipping_address: '1 Main St' }] }
    if (path === '/api/staff') return { members: [{ id: 2, name: 'Sita' }], known: [], me: { id: 2, name: 'Sita', email: 'sita@example.test' } }
    if (path === '/api/products') return { garments: formProducts }
    if (path === '/api/decorations/picker') return { decorations: formDecorations }
    throw new Error('Not in this fixture: ' + path)
  }
  await jobForm(job, () => {})
  await settle()
  return document.querySelector('#modal-root')
}

test('staff create a job and a walk-in customer without any money controls', async () => {
  const root = await openJobForm()
  assert.equal(root.querySelector('#job-assigned').value, 'Sita', 'the creator is the default assignee')
  assert.match(root.querySelector('#job-assigned-hint').textContent, /assigned to you by default/)
  assert.equal(root.querySelector('[data-product-price]'), null)
  assert.equal(root.querySelector('[data-decoration-price]'), null)
  assert.equal(root.querySelector('[data-product-flat]'), null)
  assert.doesNotMatch(root.textContent, /Selling price|Decoration \/ pc|14\.5|2\.75|1234\.5/)
  assert.ok(root.querySelector('[name="title"]') && root.querySelector('[name="notes"]') && root.querySelector('#job-deco-qty'), 'the work details remain')

  const posts = []
  api.post = async (path, body) => {
    posts.push({ path, body })
    if (path === '/api/contacts') return { id: 2, ...body }
    if (path === '/api/jobs') return { id: 9, job_number: 'JOB-9', ...body }
    throw new Error('Unexpected POST ' + path)
  }
  const customer = root.querySelector('#job-customer')
  customer.value = 'Walk-in'
  customer.dispatchEvent(new window.Event('input', { bubbles: true }))
  await settle()
  root.querySelector('[data-cac-new]').click()
  assert.equal(root.querySelector('#cac-new-form').hidden, false)
  assert.equal(root.querySelector('#cac-new-name').value, 'Walk-in', 'the typed name is carried into the inline form')
  root.querySelector('#cac-new-phone').value = '9812345678'
  root.querySelector('#cac-new-email').value = 'walk@example.test'
  await root.querySelector('#cac-new-add').onclick()
  assert.equal(root.querySelector('[name="contact_id"]').value, '2')
  assert.equal(customer.value, 'Walk-in')
  assert.equal(root.querySelector('#cac-new-form').hidden, true)

  root.querySelector('[name="title"]').value = 'Staff job'
  root.querySelector('#job-deco-qty').value = '10'
  await root.querySelector('#save').onclick()
  const created = posts.find((p) => p.path === '/api/jobs')
  assert.ok(created, 'the job save reached the server')
  assert.equal(created.body.assigned_to, 'Sita')
  assert.equal(created.body.contact_id, '2')
  assert.equal(created.body.quantities, '10 pieces')
  for (const key of ['unit_price', 'decoration_price', 'decoration_flat', 'product_price', 'product_cost', 'amount', 'amount_due', 'amount_paid', 'pricing'])
    assert.equal(Object.hasOwn(created.body, key), false, key + ' is not sent')
})

test('staff edit work details and choose products while saved figures stay out of the form', async () => {
  const root = await openJobForm({ id: 1, job_number: 'JOB-1', contact_id: 1, contact_name: 'Acme', title: 'Tees', assigned_to: 'Marco',
    decoration: 'Screen Print', decoration_subtype: 'Front', decoration_size: 'Full', decoration_qty: 10, pieces: 10,
    lines: [{ product_id: 7, product_name: 'Everyday Tee', description: 'Shop T7 Everyday Tee', sizes: {}, qty: 10,
      unit_price: 987.65, decoration_price: 45.67, decoration_flat: 1234.5, price_source: 'manual' }] })
  assert.equal(root.querySelector('#job-assigned').value, 'Marco', 'editing keeps the current assignee')
  assert.equal(root.querySelector('#job-customer').disabled, true)
  assert.equal(root.querySelector('#cac-new-form'), null)
  assert.equal(root.querySelector('[data-product-price]'), null)
  assert.equal(root.querySelector('[data-decoration-price]'), null)
  assert.equal(root.querySelector('[data-product-flat]'), null)
  assert.doesNotMatch(root.textContent, /987\.65|45\.67|1234\.5|Selling price|Decoration \/ pc/)

  const search = root.querySelector('[data-product-search]')
  search.dispatchEvent(new window.Event('focus'))
  const suggestion = root.querySelector('[data-product-choice]')
  assert.ok(suggestion)
  assert.match(suggestion.textContent, /SKU T7/)
  assert.doesNotMatch(suggestion.textContent, /14\.5|Selling price/)
  suggestion.onclick()
  assert.equal(root.querySelector('[data-product-id]').value, '7', 'product selection does not need the absent price inputs')

  const puts = []
  api.put = async (path, body) => { puts.push({ path, body }); return { id: 1, job_number: 'JOB-1', ...body } }
  root.querySelector('[name="title"]').value = 'Edited by Sita'
  root.querySelector('[name="notes"]').value = 'Counted twice'
  await root.querySelector('#save').onclick()
  assert.equal(puts.length, 1)
  assert.equal(puts[0].path, '/api/jobs/1')
  assert.equal(puts[0].body.title, 'Edited by Sita')
  assert.equal(puts[0].body.notes, 'Counted twice')
  const line = puts[0].body.line_sizes[0]
  for (const key of ['unit_price', 'decoration_price', 'decoration_flat', 'product_price', 'product_cost', 'price_source'])
    assert.equal(Object.hasOwn(line, key), false, key + ' is not sent by the staff form')
})
