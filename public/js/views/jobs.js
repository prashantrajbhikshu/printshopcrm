import { api, $, $$, esc, money, fmtDate, pill, setPage, empty, go, on, onOnce, routeToken, routeIsCurrent } from '../core.js'
import { listState, applyList, sortTh, toggleSort } from '../shared/list-tools.js'

/* The board only ever shows `status='active'`, so a job that reached the final stage left the
 * screen and there was no list anywhere that still contained it. This is that list: everything
 * the shop has ever opened, with the finished work one tab away.
 *
 * The money columns come from the invoice joined onto the job, because `jobs` carries no money of
 * its own. A job with no invoice and no estimate shows blank rather than $0.00 — the shop has not
 * billed it, which is not the same as billing it nothing. One invoice can also cover several jobs;
 * the amount is repeated in each row on purpose, and the screen deliberately offers no total, so
 * that repetition cannot be read as a sum. */

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'complete', label: 'Completed' },
]

let tab = 'complete'

/* Twenty at a time, fetched in pages from the server rather than all at once and cut on the client.
 * A shop a year in has thousands of completed jobs; sending every one so the browser can show
 * twenty is a 400-row payload. `total` comes back from /api/jobs so the button can say how many
 * are left without counting anything here. */
const PAGE_SIZE = 20

/**
 * The second line of the Title cell: what the job was decorated and printed on.
 *
 * Every decoration the job carries, not just the first — "Screen Print · Front print (300),
 * Embroidery · Left chest logo (60) · Gildan 5000". A job that runs two decorations was listed as
 * if it ran one, so the list could not be used to see what work was actually on the floor.
 * `decorations` is the JSON column; a job without it (or stored before it existed) reads exactly
 * as it always did.
 */
const decorationText = (j) => {
  const lines = []
  if (j?.decoration) lines.push({ decoration: String(j.decoration), subtype: String(j.decoration_subtype || ''), qty: Number(j.decoration_qty) > 0 ? Number(j.decoration_qty) : 0 })
  let extra = []
  try { extra = typeof j?.decorations === 'string' ? JSON.parse(j.decorations || '[]') : (j?.decorations || []) } catch { extra = [] }
  for (const d of Array.isArray(extra) ? extra : []) {
    if (!d?.decoration) continue
    // The first line may also be repeated inside the JSON by a stale writer; show it once.
    if (lines.some((l) => l.decoration === d.decoration && l.subtype === String(d.subtype || ''))) continue
    lines.push({ decoration: String(d.decoration), subtype: String(d.subtype || ''), qty: Number(d.qty) > 0 ? Number(d.qty) : 0 })
  }
  return lines.map((l) => `${l.decoration}${l.subtype ? ` · ${l.subtype}` : ''}${l.qty ? ` (${l.qty})` : ''}`).join(', ')
}
const sub = (j) => [decorationText(j), j.garment].filter(Boolean).join(' · ')

/* Responsive strategy, in one place.
 *
 * A job row is genuinely wide — eight fields, two of them free text a shop can make arbitrarily
 * long ("Bella+Canvas 8800 — Heather Orange"). The table is therefore allowed to stay a table while
 * there is room, and the two prose columns clamp instead of stretching it. Below that it becomes a
 * list of cards in which every field keeps its own label, and the fields that are only
 * supporting detail on a phone (when it was created, the garment and decoration) drop to a
 * footnote line instead of each taking a row of their own.
 *
 * The classes here are read by app.css under `.jobs-list`, so the generic `.tbl.stack` mobile
 * treatment the other screens use is switched off for this table — it stacks every cell at full
 * width, which turns one job into an eight-line card and buries the money. */
const CLAMP = 'jv-clamp'

/**
 * Whether this viewer may see money on the list.
 *
 * The server already blanks amount_due/amount_paid/estimate_total below manager, so this is not the
 * security boundary — it stops the table rendering an Amount column full of empty dashes, which
 * reads as broken rather than as restricted. The column is dropped, not blanked, for the same
 * reason the invoice card hides its buttons instead of disabling them into a puzzle.
 *
 * `can_manage` is absent on a no-auth install, where everyone is effectively the owner, so the
 * default has to be "yes" rather than "no".
 *
 * Guarded rather than dereferenced: `window` is a browser global and this module is also loaded
 * into a bare vm context by the test harness, where the identifier does not exist at all and a
 * bare `window.__me` is a ReferenceError, not `undefined`.
 */
const showsMoney = () => (typeof window === 'undefined' ? true : window.__me?.can_manage !== false)

/** Amount, and for a part-paid invoice the balance still owed beside it. */
function moneyCell(j) {
  const due = j.amount_due
  const paid = Number(j.amount_paid) || 0
  if (due == null) {
    // Not invoiced yet: an approved-for-work estimate total is still the useful number, but it is
    // a quote, not a bill, so it is labelled as one instead of pretending to be the invoice.
    if (j.estimate_total != null) return `<span class="dim">${money(j.estimate_total)}</span><div class="dim" style="font-size:11px">estimate</div>`
    return '<span class="dim">—</span>'
  }
  const left = due - paid
  if (paid <= 0 || left <= 0.005) return money(due)
  return `${money(due)}<div style="font-size:11px;color:var(--amber);font-weight:600">${money(left)} left</div>`
}

function paidCell(j) {
  if (j.invoice_status == null) {
    return j.estimate_id ? '<span class="pill gray">not invoiced</span>' : '<span class="dim">—</span>'
  }
  return pill(j.invoice_status)
}

export async function jobsView() {
  setPage('Job history', '<a class="btn" href="#/board">Open the board</a>')
  const ls = listState('updated', 'desc')
  let rows = []
  let total = 0

  const cols = {
    number: (j) => j.job_number,
    title: (j) => j.title || '',
    customer: (j) => j.contact_name || '',
    assigned: (j) => j.assigned_to || '',
    created: (j) => j.created_at || '',
    completed: (j) => (j.status === 'complete' ? j.updated_at || '' : ''),
    paid: (j) => j.invoice_status || (j.estimate_id ? 'not invoiced' : ''),
    amount: (j) => Number(j.amount_due ?? j.estimate_total) || 0,
  }
  const text = (j) => `${j.job_number || ''} ${j.title || ''} ${j.contact_name || ''} ${j.company || ''} ${j.assigned_to || ''}`

  /** "Showing 20 of 137 · Load 20 more". Nothing is drawn when everything already fits. */
  const foot = () => {
    const shown = rows.length
    if (!total) return ''
    if (shown >= total) return `<div class="dim list-foot">${shown} of ${total} ${total === 1 ? 'job' : 'jobs'}</div>`
    const next = Math.min(PAGE_SIZE, total - shown)
    return `<div class="list-foot">
      <span class="dim">Showing ${shown} of ${total}</span>
      <button type="button" class="btn ghost" data-more-rows>Load ${next} more</button>
    </div>`
  }

  const paint = () => {
    const r = applyList(rows, ls, cols, text)
    const noun = tab === 'complete' ? 'completed job' : 'job'
    // The default order is "most recently touched first", which is the useful one on the completed
    // tab (the job finished last sits at the top) but reads as nonsense under the Created column.
    // So the sort key has no column of its own; the headings simply override it once clicked.
    $('#sum').innerHTML = total ? `<span class="dim">${total} ${noun}${total === 1 ? '' : 's'}</span>` : ''
    $('#list').innerHTML = !rows.length
      ? (tab === 'complete'
        ? empty('board', 'Nothing completed yet', showsMoney() ? 'Jobs move here when their stage is set to complete. The board keeps everything still in progress.' : '', '<a class="btn" href="#/board">Go to the board</a>')
        : empty('board', 'No jobs', showsMoney() ? 'Create one from the board, or import a job list.' : '', '<a class="btn" href="#/board">Go to the board</a>'))
      : !r.matched
        ? empty('board', 'Nothing matches', `No job matches “${esc(ls.q)}”. Try a job number, a title or a customer.`)
        : `<div class="tbl-wrap jobswrap"><table class="tbl stack jobs-list">
        <thead><tr>
          ${sortTh('Job #', 'number', ls)}${sortTh('Title', 'title', ls)}${sortTh('Customer', 'customer', ls)}
          ${sortTh('Assigned to', 'assigned', ls)}${sortTh('Created', 'created', ls, 'num')}
          ${sortTh('Completed', 'completed', ls, 'num')}${sortTh('Paid', 'paid', ls)}
          ${showsMoney() ? sortTh('Amount', 'amount', ls, 'num') : ''}
        </tr></thead>
        <tbody>${r.rows.map((j) => {
          const done = j.status === 'complete'
          return `<tr class="click" data-id="${j.id}">
            <td class="mono" data-label="Job #" style="color:var(--txt)">${esc(j.job_number)}${j.rush ? ' <span class="pill amber">rush</span>' : ''}</td>
            <td data-label="Title"><div class="jv-title jv-clamp" title="${esc(j.title || '')}">${esc(j.title || '—')}</div><div class="jv-sub jv-clamp" title="${esc(sub(j))}">${esc(sub(j))}</div></td>
            <td data-label="Customer"><div class="jv-cust jv-clamp" title="${esc(j.contact_name || '')}">${esc(j.contact_name || '—')}</div><div class="jv-sub jv-clamp">${esc(j.company || '')}</div></td>
            <td data-label="Assigned to">${esc(j.assigned_to || '—')}</td>
            <td class="num jv-when" data-label="Created"><span class="dim">${fmtDate(j.created_at)}</span></td>
            <td class="num jv-when" data-label="Completed">${done ? fmtDate(j.updated_at) : '<span class="dim">—</span>'}</td>
            <td class="jv-paid" data-label="Paid">${paidCell(j)}</td>
            ${showsMoney() ? `<td class="num jv-amt" data-label="Amount">${moneyCell(j)}</td>` : ''}
          </tr>`
        }).join('')}</tbody></table></div>${foot()}`
  }

  // A late answer must never paint another screen: the tab can be clicked faster than the query.
  const nav = routeToken()
  let seq = 0
  // One fetch per page. `append` keeps what is already on screen and adds the next slice.
  const fetchPage = async (append) => {
    const mine = ++seq
    const offset = append ? rows.length : 0
    const got = await api.get(`/api/jobs?status=${tab}&limit=${PAGE_SIZE}&offset=${offset}`)
    if (mine !== seq || !routeIsCurrent(nav)) return
    /* Accept BOTH shapes. This module is imported by fixed path, so a tab left open across an
     * upgrade can pair a new view with an old server (or the reverse), and the old server answers
     * with a bare array. Reading only `got.rows` against an array yields undefined, and the screen
     * then renders empty with no error — which is exactly the "job history shows nothing" report
     * this comment exists to stop. */
    const page = Array.isArray(got) ? got : (Array.isArray(got?.rows) ? got.rows : [])
    total = Array.isArray(got) ? page.length : Number(got?.total) || 0
    rows = append ? rows.concat(page) : page
    ls.shown = rows.length // the page is already the right size; applyList only searches and sorts
    paint()
  }
  const render = () => fetchPage(false)

  $('#view').innerHTML = `<div class="searchbar">
      <div class="tabs" id="tabs" role="group" aria-label="Filter jobs by status">${TABS.map((t) => `<button type="button" data-s="${t.key}" class="${tab === t.key ? 'on' : ''}" aria-pressed="${tab === t.key}">${t.label}</button>`).join('')}</div>
      <input class="input" id="list-q" type="search" placeholder="Search jobs or customers" aria-label="Search jobs" autocomplete="off">
      <div class="sp"></div><div id="sum" style="align-self:center"></div>
    </div><div class="card" id="list"></div>`

  onOnce($('#list'), '[data-id]', (_e, t) => go(`/jobs/${t.dataset.id}`))
  onOnce($('#list'), '[data-sort]', (e, t) => {
    e.stopPropagation()
    toggleSort(ls, t.dataset.sort, ['created', 'completed', 'amount'].includes(t.dataset.sort) ? 'desc' : 'asc')
    paint()
  })
  // onOnce binds one handler for the life of #list, so it must read the CURRENT rows — hence the
  // fetch rather than a client-side slice.
  onOnce($('#list'), '[data-more-rows]', async (e, t) => {
    t.disabled = true
    await fetchPage(true)
  })
  $('#list-q').oninput = (e) => { ls.q = e.target.value; paint() }
  on($('#tabs'), '[data-s]', (_e, t) => {
    tab = t.dataset.s
    $$('#tabs button').forEach((b) => { const on = b.dataset.s === tab; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) })
    rows = []; total = 0
    render()
  })
  await render()
}
