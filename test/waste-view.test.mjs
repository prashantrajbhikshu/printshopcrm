import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/#/waste', pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
for (const key of ['navigator', 'localStorage', 'sessionStorage', 'location', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'File', 'FormData', 'Blob', 'getComputedStyle', 'MutationObserver'])
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
globalThis.addEventListener = dom.window.addEventListener.bind(dom.window)
globalThis.removeEventListener = dom.window.removeEventListener.bind(dom.window)
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)

const { api } = await import('../public/js/core.js')
const { reportDamage, openWasteEntry, mountJobDamage } = await import('../public/js/shared/waste-form.js')
const { wasteView } = await import('../public/js/views/waste.js')

const tick = () => new Promise((r) => setTimeout(r, 5))
const $ = (sel) => document.querySelector(sel)
const set = (sel, value, type = 'change') => { const n = $(sel); n.value = String(value); n.dispatchEvent(new window.Event(type, { bubbles: true })) }
function screen(hash = '#/waste') {
  document.body.innerHTML = '<h1 id="page-title"></h1><div id="crumb"></div><div id="page-actions"></div><main id="view"></main><div id="modal-root"></div>'
  location.hash = hash
}
const options = (over = {}) => ({
  reasons: [], can_manage: false, me: { id: 7, name: 'Sita' }, members: [],
  decorations: [{ name: 'DTF Print', subtypes: ['With heat transfer', 'Without heat transfer'] }, { name: 'UV Printing', subtypes: [] }],
  machines: [{ id: 3, name: 'Heat press 1' }], products: [{ id: 11, name: 'Black tee', sku: 'BT' }, { id: 12, name: 'Mug', sku: '' }],
  job: { id: 42, job_number: 'JOB-42', title: 'Team shirts', garment: 'Tee', decorations: [{ decoration: 'DTF Print', subtype: 'With heat transfer' }], product_ids: [11], machine_ids: [3], customer_supplied: false },
  ...over,
})

test('staff report on a job: the job fills itself in, the sub type follows the decoration, and no money is shown', async () => {
  screen('#/jobs/42')
  const sent = []
  api.get = async (path) => { assert.equal(path, '/api/waste/options?job=42'); return options() }
  api.post = async (path, body) => { sent.push([path, body]); return { entry: {} } }
  let saved = 0
  await reportDamage({ jobId: 42, onSaved: () => { saved += 1 } })
  assert.match($('.wst-job').textContent, /JOB-42/)
  assert.equal($('#wst-decoration').value, 'DTF Print')
  assert.equal($('#wst-subtype').value, 'With heat transfer')
  assert.equal($('#wst-product').value, 'id:11')
  assert.equal($('#wst-machine').value, '3')
  assert.equal($('.wst-money'), null)
  assert.doesNotMatch($('.modal').textContent, /lost|cost/i)

  set('#wst-decoration', 'UV Printing')
  assert.equal($('#wst-subtype').disabled, true, 'a decoration without sub types offers none')
  set('#wst-decoration', 'DTF Print')
  assert.deepEqual([...$('#wst-subtype').options].map((o) => o.textContent), ['No sub type', 'With heat transfer', 'Without heat transfer'])
  assert.equal($('#wst-subtype').value, 'With heat transfer', 'the job’s sub type comes back with its decoration')

  $('#wst-save').click(); await tick()
  assert.equal(sent.length, 0)
  assert.match($('#wst-error').textContent, /how many single pieces/)
  set('#wst-qty', '2 dozen', 'input')
  $('#wst-save').click(); await tick()
  assert.equal(sent.length, 0, 'a number that is not the count of pieces is not sent')
  set('#wst-qty', '5 pcs', 'input')
  assert.equal($('#wst-qty-help').textContent, 'Counts as 5 pieces')
  $('#wst-save').click(); await tick()
  assert.match($('#wst-error').textContent, /Choose a reason/)
  set('#wst-reason', 'misprint')
  $('#wst-save').click(); $('#wst-save')?.click(); await tick()
  assert.equal(sent.length, 1, 'two presses send one report')
  const [path, body] = sent[0]
  assert.equal(path, '/api/waste')
  assert.equal(body.job_id, 42); assert.equal(body.quantity, '5 pcs', 'the quantity is sent as the text that was typed'); assert.equal(body.machine_id, 3); assert.equal(body.garment_id, 11)
  assert.ok(body.request_key)
  assert.ok(!('unit_product_cost' in body) && !('member_id' in body))
  assert.equal(saved, 1)
  assert.equal($('.modal'), null)
})

test('a job with nothing saved answers no machine, no sub type and no product', async () => {
  screen('#/jobs/42')
  const sent = []
  api.get = async () => options({ job: { id: 42, job_number: 'JOB-42', title: 'Signs', garment: '', decorations: [{ decoration: 'UV Printing', subtype: '' }], product_ids: [], machine_ids: [], customer_supplied: false } })
  api.post = async (path, body) => { sent.push(body); return { entry: {} } }
  await reportDamage({ jobId: 42 })
  const shown = (id) => $(id).selectedOptions[0].textContent
  assert.equal(shown('#wst-machine'), 'No machine')
  assert.equal(shown('#wst-subtype'), 'No sub type')
  assert.equal(shown('#wst-product'), 'No product')
  set('#wst-qty', '2', 'input'); set('#wst-reason', 'damaged')
  $('#wst-save').click(); await tick()
  assert.deepEqual([sent[0].machine_id, sent[0].machine_name, sent[0].decoration, sent[0].decoration_subtype, sent[0].garment_id, sent[0].product_name], [null, '', 'UV Printing', '', null, ''])
})

test('a job with two machines and two products asks which, instead of guessing', async () => {
  screen('#/jobs/42')
  const sent = [], job = options().job
  api.get = async () => options({ machines: [{ id: 3, name: 'Heat press 1' }, { id: 4, name: 'Heat press 2' }], job: { ...job, machine_ids: [3, 4], product_ids: [11, 12], decorations: [...job.decorations, { decoration: 'DTF Print', subtype: 'Without heat transfer' }] } })
  api.post = async (path, body) => { sent.push(body); return { entry: {} } }
  await reportDamage({ jobId: 42 })
  assert.equal($('#wst-decoration').value, 'DTF Print', 'both lines are the same decoration')
  set('#wst-qty', '1', 'input'); set('#wst-reason', 'damaged')
  for (const [id, value, words] of [['#wst-subtype', 'With heat transfer', /more than one sub type/], ['#wst-machine', 4, /more than one machine/], ['#wst-product', 'id:12', /more than one product/]]) {
    $('#wst-save').click(); await tick()
    assert.match($('#wst-error').textContent, words)
    set(id, value)
  }
  $('#wst-save').click(); await tick()
  assert.deepEqual([sent[0].machine_id, sent[0].garment_id, sent[0].decoration_subtype], [4, 12, 'With heat transfer'])
})

test('in the tab, typing a job number fills what the manager has not chosen', async () => {
  screen()
  const manager = { can_manage: true, members: [{ id: 1, name: 'Asha' }], me: { id: 1, name: 'Asha' } }
  api.get = async (path) => path.startsWith('/api/scan/') ? { id: 42 } : path.startsWith('/api/waste/costs') ? { costs } : options({ ...manager, ...(path.includes('job=') ? {} : { job: null }) })
  await reportDamage(); await tick()
  assert.equal($('#wst-machine').value, 'none:'); assert.equal($('#wst-product').value, 'none:')
  set('#wst-product', 'id:12')
  set('#wst-job', 'JOB-42'); await tick(); await tick()
  assert.equal($('#wst-machine').value, '3')
  assert.equal($('#wst-subtype').value, 'With heat transfer')
  assert.equal($('#wst-product').value, 'id:12', 'the manager’s own choice stays')
})

test('blanks the customer supplied are not ticked to leave stock', async () => {
  screen('#/jobs/42')
  const supplied = (yes) => options({ can_manage: true, members: [{ id: 7, name: 'Sita' }], job: { ...options().job, customer_supplied: yes } })
  for (const yes of [true, false]) {
    api.get = async (path) => path.startsWith('/api/waste/costs') ? { costs } : supplied(yes)
    await reportDamage({ jobId: 42 }); await tick()
    assert.equal($('#wst-stock').checked, !yes)
    set('#wst-product', 'id:12')
    assert.equal($('#wst-stock').checked, !yes, 'choosing another product keeps to the same rule')
    screen('#/jobs/42')
  }
})

test('a failed send keeps the form and everything typed in it', async () => {
  screen('#/jobs/42')
  api.get = async () => options()
  api.post = async () => { throw new Error('No connection') }
  await reportDamage({ jobId: 42 })
  set('#wst-qty', 4, 'input'); set('#wst-reason', 'damaged'); set('#wst-note', 'Torn sleeve', 'input')
  $('#wst-save').click(); await tick()
  assert.equal($('#wst-error').textContent, 'No connection')
  assert.equal($('#wst-note').value, 'Torn sleeve')
  assert.equal($('#wst-save').disabled, false)
})

const pending = { id: 9, status: 'pending', occurred_at: '2026-01-05 06:30:00', job_id: 42, job_number: 'JOB-42', machine_id: 3, machine_name: 'Heat press 1', decoration: 'DTF Print', decoration_subtype: 'With heat transfer', garment_id: 11, product_name: 'Black tee', quantity: '5', pieces: 5, reason: 'misprint', member_id: 7, member_name: 'Sita', note: '', photo_url: null, reported_by: 'Sita', revision: 1, stock_quantity: 0, decision_note: '', estimated_loss: 2037.5, estimate_complete: false }
const costs = { unit_product_cost: { unit: 400, source: 'catalog' }, unit_material_cost: { unit: null, source: 'not_set' }, unit_machine_cost: { unit: 5, source: 'machine_rate', per_hour: 60 }, unit_labor_cost: { unit: 2.5, source: 'staff_rate', per_hour: 60 } }

test('a manager checks a report: costs are filled in, a typed figure is kept, and approving sends both', async () => {
  screen()
  const sent = []
  api.get = async (path) => path === '/api/waste/9' ? { entry: pending, costs, events: [] }
    : path.startsWith('/api/waste/options') ? options({ can_manage: true, members: [{ id: 1, name: 'Asha' }, { id: 7, name: 'Sita' }] }) : { costs }
  api.put = async (path, body) => { sent.push([path, body]); return { entry: {} } }
  await openWasteEntry(9); await tick()
  assert.equal($('#wst-unit_product_cost').value, '400')
  assert.equal($('#wst-unit_material_cost').value, '', 'an unknown cost is left empty, not zero')
  set('#wst-unit_material_cost', 40, 'input')
  assert.match($('#wst-total').textContent, /2,237\.50/)
  set('#wst-machine', 'none:'); await tick()
  assert.equal($('#wst-unit_material_cost').value, '40', 'choosing again does not overwrite a typed figure')
  $('#wst-approve').click(); await tick()
  const [path, body] = sent[0]
  assert.equal(path, '/api/waste/9')
  assert.equal(body.approve, true); assert.equal(body.revision, 1); assert.equal(body.take_stock, true); assert.equal(body.machine_id, null); assert.equal(body.machine_name, ''); assert.equal(body.unit_material_cost, 40)
})

test('the tab shows what waits, the totals and the list, and escapes what people typed', async () => {
  screen()
  const row = { ...pending, id: 4, status: 'approved', loss_amount: 1200, machine_name: '<img src=x onerror=alert(1)>' }
  const group = (name) => [{ name, entries: 1, pieces: 5, loss_amount: 1200 }]
  api.get = async () => ({ today: '2026-01-20', from: '2026-01-01', to: '2026-01-20', filters: { status: '', reason: '', q: '' }, summary: { entries: 1, pieces: 5, loss_amount: 1200 }, pending: { total: 1, rows: [pending] },
    by_month: Array.from({ length: 12 }, (_, i) => ({ month: `2025-${String(i + 1).padStart(2, '0')}`, pieces: 0, loss_amount: 0 })), by_machine: group(row.machine_name), by_reason: group('Misprint'), by_product: group('Black tee'), by_decoration: group('DTF Print'), rows: [row], page: 1, pages: 1, total: 1 })
  await wasteView()
  assert.equal($('#view img'), null)
  assert.match($('.wst-pending').textContent, /At least .*2,037\.50/, 'an incomplete estimate says so')
  assert.match($('.kpis').textContent, /1,200/)
  assert.equal($('.rpt-chip.on').textContent, 'This month')
  assert.equal(document.querySelectorAll('.wst-tbl tbody tr').length, 1)
  assert.ok($('#waste-add'))
})

test('the job page draws nothing without damage, and leaves money out for staff', async () => {
  screen('#/jobs/42')
  const host = $('#view')
  api.get = async () => ({ rows: [] })
  await mountJobDamage(host, 42)
  assert.equal(host.innerHTML, '')
  api.get = async () => ({ rows: [pending] })
  await mountJobDamage(host, 42)
  assert.match(host.textContent, /Damage you reported/)
  assert.equal(host.querySelector('button'), null)
  assert.doesNotMatch(host.textContent, /lost/)
})
