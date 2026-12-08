import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

/**
 * "On the jobs page the employee's own task should be highlighted, with an option to see only
 * their tasks or all of them. And when creating a job, a dropdown of employee names."
 *
 * Driven in a DOM, not read off the source: the board renders real cards and the form renders a
 * real <select>, so what is asserted here is what a person sees.
 */
const source = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  .replace(/^import[^\n]+\n/gm, '')
  .replaceAll(/export async function /g, 'async function ')
  .replaceAll(/export function /g, 'function ')
  .replaceAll(/export const /g, 'const ')

const tick = () => new Promise((r) => setImmediate(r))

/** A tiny DOM: enough for innerHTML scanning, $ lookups, and the event bindings the board uses. */
function fixture({ d: board, staff }) {
  const nodes = new Map()
  class Node {
    constructor(id) { this.id = id; this.html = ''; this.value = ''; this.hidden = false; this.listeners = {}; this.bound = {}; this.choices = [] }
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
      if (path === '/api/contacts') return { contacts: [{ id: 1, name: 'Acme Tees' }] }
      if (path === '/api/products') return { garments: [] }
      return {}
    },
    post: async () => ({ id: 9, job_number: 'JOB-1009' }),
    put: async () => ({}),
  }
  // on() is called with a root the markup already replaced, so handlers live on the root that the
  // next $() lookup returns; keep the last binding per selector for the test to fire.
  const bindings = new Map()
  const ctx = vm.createContext({
    api,
    store: { get: () => null, set: (k, v) => { saved[k] = v } },
    // Everything outside #view (the page header's "+ New job", #board itself) still has to accept a
    // listener; it just has nothing to assert about, so it gets a stand-in node.
    $: (sel) => { const k = String(sel).replace(/^#/, ''); if (nodes.has(k)) return nodes.get(k); const n = new Node(k); nodes.set(k, n); return n },
    $$: () => [],
    el: () => { throw new Error('not used') },
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    icon: () => '', money: String, fmtDate: String, relTime: String, pill: String, setPage() {}, empty: () => '',
    toast() {}, undoable() {}, go() {}, on: (root, sel, fn) => { bindings.set(sel, fn) },
    modal(opts) { ctx.__lastModal = opts }, closeModal() {}, confirmModal() {}, formData: () => ({}),
    dueClass: () => '', dueLabel: (v) => String(v ?? ''), daysOut: () => 4, initials: (n) => String(n || '').slice(0, 2),
    onceClick: (node, _l, fn) => { if (node) node.listeners.click = fn }, routeToken: () => 1, routeIsCurrent: () => true,
    SIZES: [], sizeSummary: () => '', sizeKeys: () => [], contactForm() {}, mountArtProduction() {},
    window: { addEventListener() {}, __me: { shop_name: 'Test shop' } },
    document: { activeElement: null, body: new Node('body') },
    location: { hash: '#/board' }, URLSearchParams, setTimeout, clearTimeout,
  })
  vm.runInContext(source + '\n;globalThis.__board = boardView; globalThis.__form = jobForm; globalThis.__options = assigneeOptions', ctx)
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

test('the job form offers the shop\'s employees in a dropdown, not a blank text box', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 1, name: 'Marco' }, { id: 2, name: 'Priya Shah' }], known: [] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  assert.match(mounted.body, /<select class="input" id="job-assigned" name="assigned_to">/)
  assert.match(mounted.body, /<option value="Marco">Marco<\/option>/)
  assert.match(mounted.body, /<option value="Priya Shah">Priya Shah<\/option>/)
  assert.match(mounted.body, /<option value="">Unassigned<\/option>/)
  // A typed name that predates logins is carried as the selected option rather than dropped.
  const carried = f.ctx.__options([{ id: 1, name: 'Marco' }], 'Press 1', [])
  assert.match(carried, /<option value="Press 1" selected>Press 1<\/option>/)
})

test('a shop with no logins and no assignments keeps the plain text field it always had', async () => {
  const f = fixture({ d: board({ me: null, staffed: 0, mine: 0 }), staff: { members: [], known: [] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  // A <select> holding one option and a "Someone else…" escape is worse than the input this has
  // always been, and a one-person shop has nobody to pick.
  assert.doesNotMatch(mounted.body, /<select class="input" id="job-assigned"/)
  assert.match(mounted.body, /<input class="input" id="job-assigned" name="assigned_to"/)
  assert.match(mounted.body, /Add your team in Settings/)
})

test('a shop without logins still picks from the names already on the board', async () => {
  const f = fixture({ d: board(), staff: { members: [], known: ['Marco', 'Priya'] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form(null, () => {})
  assert.match(mounted.body, /id="job-assigned"/)
  assert.match(mounted.body, /<option value="Marco">Marco<\/option>/)
  // …and can add one that is not there yet.
  assert.match(mounted.body, /<option value="__new">\+ Someone else…<\/option>/)
  assert.match(mounted.body, /id="job-assigned-new"/)
})

test('editing a job keeps its current assignee selected', async () => {
  const f = fixture({ d: board(), staff: { members: [{ id: 1, name: 'Marco' }, { id: 2, name: 'Priya Shah' }], known: [] } })
  let mounted = null
  f.ctx.modal = (opts) => { mounted = opts }
  await f.ctx.__form({ id: 5, job_number: 'JOB-5', title: 'Hats', contact_id: 1, assigned_to: 'Priya Shah' }, () => {})
  const select = mounted.body.match(/<select class="input" id="job-assigned"[\s\S]*?<\/select>/)[0]
  assert.match(select, /<option value="Priya Shah" selected>Priya Shah<\/option>/)
  assert.doesNotMatch(select, /<option value="Marco" selected>/)
})
