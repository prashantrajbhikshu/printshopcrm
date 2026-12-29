import { api, store, session, $, $$, el, esc, icon, money, fmtDate, relTime, pill, setPage, empty, toast, toastStockResult, stockResultNotice, undoable, go, on, modal, closeModal, confirmModal, promptModal, formData, dueClass, dueLabel, daysOut, initials, onceClick, routeToken, routeIsCurrent, shopSymbol, quickDates } from '../core.js'
import { SIZES, sizeSummary, sizeKeys, sizeTotal, lineAmount, lineQty, jobPieces } from '../shared/pricing.js'
import { contactForm } from './contacts.js'
import { mountArtProduction } from '../art-production.js'
import { reportDamage, mountJobDamage } from '../shared/waste-form.js'
import { SHOP_DECORATION_NAMES, DEFAULT_DECORATION } from '../shared/decorations.js'

// Theme tokens, not dark-palette hex: the light theme redefines every one of these.
const STAGE_COLOR = { new: 'var(--txt-3)', art_approval: 'var(--amber)', prepress: 'var(--violet)', production: 'var(--blue)', qc: 'var(--accent)', shipping: 'var(--accent)', complete: 'var(--line-2)' }
const DECORATIONS = SHOP_DECORATION_NAMES

/**
 * The decoration options for a job, INCLUDING whatever this job already says.
 *
 * jobs.decoration is not limited to the eight above. Convert writes the matrix NAME when a line
 * was priced off one of the shop's own sheets — estimates.js deliberately blanks the line's
 * decoration there, because "a line priced off the shop's own sheet says what it is in the matrix
 * headings" — so a mug job carries "Mug Printing". The select listed only the eight, so the
 * browser fell back to the first option and the field silently read "Screen Print"; formData()
 * always sends it, and PUT /api/jobs/:id takes it. Changing only the due date rewrote the
 * decoration, and the work ticket, the pick ticket, the packing slip and Floor Mode then all told
 * the floor to screen print a job that is not screen printed. No warning, no undo, and the true
 * value was left on no screen anywhere.
 *
 * misc.js already ships this shape for a custom AI model: carry the stored value as its own
 * selected option rather than pretending the list is exhaustive.
 */
const decoOptions = (cur) => {
  const list = cur && !DECORATIONS.includes(cur) ? [cur, ...DECORATIONS] : DECORATIONS
  return list.map((d) => `<option ${d === (cur || DEFAULT_DECORATION) ? 'selected' : ''}>${esc(d)}</option>`).join('')
}

/**
 * The same dropdown, drawn from the shop's own decoration sheet — Decorations & pricing is where
 * those names live now.
 *
 * A decoration the shop has switched off must NOT come back through the built-in list. This used
 * to union the shop's names with the eight built-ins, so "Remove decoration" on UV DTF hid it on
 * the pricing sheet and it reappeared on the very next job form. Hidden is hidden: a name from the
 * sheet is offered only when it is active, and the built-ins are only offered to a shop that has
 * not set up a sheet at all — the first-minute case decoOptions() covers.
 *
 * The value already on this job is never dropped (decoOptions' rule): an existing job keeps saying
 * what it was made as, even if the shop has since hidden or renamed it.
 */
export const decoOptionsFor = (cur, decorations = []) => {
  const sheet = (decorations || []).filter((d) => d && String(d.name || '').trim())
  const active = sheet.filter((d) => d.active !== false).map((d) => String(d.name).trim())
  const base = [...new Set(sheet.length ? active : DECORATIONS)]
  const list = cur && !base.includes(cur) ? [cur, ...base] : base
  if (!list.length) return '<option value="">No decorations set up</option>'
  return list.map((d) => `<option ${d === (cur || (sheet.length ? '' : DEFAULT_DECORATION)) ? 'selected' : ''}>${esc(d)}</option>`).join('')
}

/**
 * The Subtype dropdown that follows the chosen decoration, and the size dropdown that follows the
 * subtype. A decoration with no subtypes (or a name that is not in the shop's list) simply does
 * not show them — this is the same three-level pick the estimate editor offers, without making the
 * job form depend on a sheet being maintained.
 *
 * Nothing is priced here. The subtype and size chosen are recorded on the job in `notes`-free
 * fields (see the form's submit path) so the work ticket can print them.
 */
export function subtypeOptions(decorations, methodName, current = '') {
  const d = (decorations || []).find((x) => x.name === methodName)
  // A subtype the shop switched off is not offered — only the one this job already carries.
  const subs = (d?.subtypes || []).filter((s) => s.active !== false)
  const keep = String(current || '').trim()
  if (!subs.length && !keep) return ''
  const names = subs.map((s) => s.name)
  const list = keep && !names.includes(keep) ? [keep, ...names] : names
  return `<option value="">${list.length ? 'No subtype' : ''}</option>${list.map((n) => `<option ${n === keep ? 'selected' : ''}>${esc(n)}</option>`).join('')}`
}

export function sizesFor(decorations, methodName, subtypeName) {
  const d = (decorations || []).find((x) => x.name === methodName)
  const s = (d?.subtypes || []).find((x) => x.name === subtypeName && x.active !== false)
  // A price-matrix subtype has no size rows: its matrix columns are the choices a job offers.
  if (s?.pricing === 'matrix') return (s.matrix?.cols || []).map(String)
  return (s?.sizes || []).map((r) => r.name)
}

/** The saved per-piece rate for the selected decoration → subtype → size. */
export function decorationPriceFor(decorations, methodName, subtypeName, sizeName) {
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
  const method = (decorations || []).find((d) => same(d.name, methodName))
  const subtype = method?.subtypes?.find((s) => same(s.name, subtypeName) && s.active !== false)
  const size = subtype?.sizes?.find((s) => same(s.name, sizeName))
  const price = Number(size?.price)
  return size?.price != null && Number.isFinite(price) && price >= 0 ? price : null
}

/* ---------- more than one decoration on a job ------------------------------------------------
 *
 * A real job is often "front print + left chest + a back tag", and the job form could record only
 * one of them. These helpers hold the extra lines in the same shape as the single one — a
 * decoration, its subtype and its size — so the record reads the same however many there are.
 *
 * Storage: `decoration`/`decoration_subtype`/`decoration_size` keep the FIRST line, exactly as
 * before, because the work ticket, the QR label and the production auto-match all read those
 * columns. Line 2 onwards lives in the job's `decorations` JSON column. A single-decoration job
 * therefore stores the identical row it always did, and an older build that has never heard of the
 * column still shows the first decoration correctly.
 */
// The column is SQLite TEXT, so it arrives as JSON; a caller passing an array works too.
const asList = (v) => {
  if (Array.isArray(v)) return v
  if (typeof v === 'string' && v.trim()) { try { const p = JSON.parse(v); return Array.isArray(p) ? p : [] } catch { return [] } }
  return []
}

/**
 * Every decoration line on a job: the legacy triple first, then the extras.
 *
 * Each line carries its own `qty` — the pieces that get THIS decoration. A 300-piece run can have
 * 300 front prints, 60 left chests and 40 back tags, and a single job-wide number cannot say that:
 * the floor prints the wrong count and the price is computed against the wrong pieces. `qty` is
 * blank when the shop has not said, and a job stored before quantities existed reads as the job's
 * own piece count so an old job still describes itself correctly.
 */
export function decorationLines(row = {}) {
  const qtyOf = (v, fallback) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
  }
  // A job stored before per-decoration counts: the pieces are the job's, so that is the honest
  // answer for its single decoration rather than an empty box the shop has to fill in again.
  const jobPieces = Number(row.pieces) || Number(row.total_pieces) || 0
  const legacy = qtyOf(row.decoration_qty, 0) || (jobPieces > 0 ? jobPieces : '')
  const first = {
    decoration: String(row.decoration || '').trim(),
    subtype: String(row.decoration_subtype || '').trim(),
    size: String(row.decoration_size || '').trim(),
    qty: legacy,
  }
  // Older readers pass only the array; keep the first line if it is already in it.
  const extras = asList(row.decorations).map((d) => ({
    decoration: String(d?.decoration || '').trim(), subtype: String(d?.subtype || '').trim(), size: String(d?.size || '').trim(),
    qty: qtyOf(d?.qty, 0) || '',
  })).filter((d) => d.decoration)
  const same = (d) => d.decoration === first.decoration && d.subtype === first.subtype && d.size === first.size && d.qty === first.qty
  const rest = extras.filter((d) => !same(d))
  return first.decoration ? [first, ...rest.filter((_, i) => i < 7)] : rest.filter((_, i) => i < 8)
}

/** The `decorations` payload for the lines after the first ('' when there are none). */
export function extraDecorations(lines) {
  const list = asList(lines).slice(1)
    .map((d) => ({
      decoration: String(d?.decoration || '').trim(), subtype: String(d?.subtype || '').trim(), size: String(d?.size || '').trim(),
      qty: Number(d?.qty) > 0 ? Math.round(Number(d.qty)) : 0,
    }))
    .filter((d) => d.decoration)
    // Eight decorations to a job: line 1 plus these seven. Capped here as well as on the server so
    // the form and the API agree on what "too many" means.
    .slice(0, 7)
  return list.length ? JSON.stringify(list) : ''
}

/**
 * What the job actually is, as the floor reads it back: every decoration, its subtype, and how
 * many pieces get it. Empty when the job has named no decoration at all.
 */
export function decorationSummary(row = {}) {
  return decorationLines(row)
    .filter((l) => l.decoration)
    .map((l) => ({
      decoration: l.decoration,
      subtype: l.subtype || '',
      size: l.size || '',
      label: [l.decoration, l.subtype].filter(Boolean).join(' · '),
      qty: Number(l.qty) > 0 ? Math.round(Number(l.qty)) : 0,
    }))
}

/** One extra decoration line's three selects and its piece count. `i` is its index in the list. */
export function extraDecoRow(decorations, line = {}, i = 1) {
  const qty = Number(line.qty) > 0 ? Math.round(Number(line.qty)) : ''
  return `<div class="job-deco-row" data-deco-row="${i}">
    <div class="field"><label for="job-deco-${i}">Decoration ${i + 1}</label>
      <select class="input" id="job-deco-${i}" data-deco-method="${i}">${decoOptionsFor(line.decoration, decorations)}</select></div>
    <div class="field"><label for="job-sub-${i}">Subtype ${i + 1}</label>
      <select class="input" id="job-sub-${i}" data-deco-sub="${i}">${subtypeOptions(decorations, line.decoration, line.subtype)}</select></div>
    <div class="field"><label for="job-size-${i}">Size ${i + 1}</label>
      <select class="input" id="job-size-${i}" data-deco-size="${i}">${sizeFieldOptions(decorations, line.decoration, line.subtype, line.size)}</select></div>
    <div class="field"><label for="job-qty-${i}">Quantity ${i + 1}</label>
      <input class="input" id="job-qty-${i}" data-deco-qty="${i}" type="number" min="0" step="1" inputmode="numeric"
             value="${qty}" placeholder="e.g. 60"></div>
    <button type="button" class="btn ghost sm" data-deco-drop="${i}" aria-label="Remove decoration ${i + 1}">Remove</button>
  </div>`
}

/** The size `<option>`s for a job, keeping a size already on the job even if the sheet changed. */
export function sizeFieldOptions(decorations, methodName, subtypeName, current = '') {
  const keep = String(current || '').trim()
  const names = sizesFor(decorations, methodName, subtypeName)
  const list = keep && !names.includes(keep) ? [keep, ...names] : names
  if (!list.length && !keep) return '<option value="">No sizes set up</option>'
  return [keep ? '' : `<option value="">${list.length ? 'No size' : ''}</option>`,
    ...list.map((n) => `<option value="${esc(n)}" ${n === keep ? 'selected' : ''}>${esc(n)}</option>`)].join('')
}

/* "My jobs | Everyone". Remembered on this device, not in the shop's settings: a person on the
 * floor wants their own work every time they open the board, and the owner wants everyone's — one
 * shared default would be wrong for one of them, and a per-device one is right for both. Saved as
 * a string so the absence of the key (a first visit) is distinguishable from "chose Everyone". */
const MINE_KEY = 'psc-board-mine'
const boardState = {
  filter: 'all',
  assignee: 'all',
  mine: store.get(MINE_KEY) === '1',
}

export async function boardView() {
  setPage('Job Board', `<a class="btn ghost" href="#/calendar">Calendar</a><button class="btn primary" id="new-job">+ New job</button>`)
  // The Job Board is the shared screen. A realtime 'board' event re-runs this whole function
  // (app.js handleRealtime), and so does every filter chip and the assignee select — and the
  // render below is `#view`.innerHTML, which destroys whatever had focus. A keyboard user tabbing
  // across job cards, or sitting on the assignee select they just used, was thrown back to the top
  // of the document every time anyone anywhere in the shop moved a card.
  // The identifiers to come back to are already in the markup: an id, a job's data-id, or a
  // filter chip's data-f.
  const a = document.activeElement
  const keep = a && $('#view')?.contains(a)
    ? (a.id ? `#${a.id}` : a.dataset?.id ? `.jcard[data-id="${a.dataset.id}"]` : a.dataset?.f ? `[data-f="${a.dataset.f}"]` : null)
    : null
  // runRouter() paints the loading skeleton on entry; a realtime re-run keeps #board on screen.
  const nav = routeToken()
  // `me` is resolved against the signed-in member on the server: jobs.assigned_to is free text, and
  // the person's name and sign-in email are both spellings a shop uses for the same employee.
  const assignee = boardState.mine ? 'me' : boardState.assignee
  const d = await api.get(`/api/board?filter=${boardState.filter}&assignee=${encodeURIComponent(assignee)}`)
    // The picker was left on somebody who has since left the shop, or a stored value survived a
    // rename. The server refuses rather than showing a plausible empty board, so fall back to
    // everyone once — and forget the pick, or every later render repeats the refusal.
    .catch((err) => {
      if (err?.data?.code !== 'unknown_assignee') throw err
      boardState.assignee = 'all'
      return api.get(`/api/board?filter=${boardState.filter}&assignee=all`)
    })
  // The user left while this was in flight (a realtime repaint, then a sidebar click): painting
  // now would put the board over the screen they went to and throw on #new-job.
  if (!routeIsCurrent(nav)) return

  const chip = (k, label, n) => `<button type="button" data-f="${k}" class="${boardState.filter === k ? 'on' : ''}" aria-pressed="${boardState.filter === k}">${label}${n != null ? ` <span>${n}</span>` : ''}</button>`
  /* Who this screen is for. A shop with staff logins gets "My jobs | Everyone": the first is the
   * offered only when the shop has more than one person on it, and the screen opens on "Everyone"
   * unless this person has work of their own — an owner with no jobs of their own staring at an
   * empty board would think it was broken. Until the first assignment is made, the hint stands where
   * the toggle will be: a shop that has never used the field needs to know it exists. */
  const someone = !!d.me
  const myCount = d.mine || 0
  const jobsOnBoard = d.columns.reduce((t, c) => t + c.jobs.length, 0)
  // Not "this person has none" — the whole shop has none, so the field has never been used. That is
  // the shop that needs to be told the field exists, and it is the same hint whether the board is
  // empty because the shop is new or full because nobody has claimed anything.
  const nothingAssigned = (d.unassigned || 0) === jobsOnBoard
  // Only a shop with more than one person: in a one-person shop "My jobs" and "Everyone" are the
  // same board, and a toggle that does nothing is worse than no toggle.
  const showMine = someone && (d.staffed || 0) > 1
  const mine = showMine && boardState.mine
  const who = d.me ? String(d.me.name || '').split(' ')[0] : ''
  // Which cards are mine. Matched the way the server matches it, so the highlight and the filter
  // can never disagree about whether a card belongs to this person.
  const myKey = d.me ? [d.me.name, d.me.email].filter(Boolean).map((v) => String(v).trim().toLowerCase()) : []
  // The server already folds one person's spellings into one name and leaves the signed-in person
  // out of the list (they are the "My jobs" tab), so this is just what is left to look at.
  const otherPeople = d.assignees || []

  $('#view').innerHTML = `<div class="boardbar">
      ${showMine ? `<div class="tabs mine" id="bmine" role="group" aria-label="Whose jobs">
        <button type="button" data-mine="1" class="${mine ? 'on' : ''}" aria-pressed="${mine}"${myCount ? '' : ' title="Nothing is assigned to you yet"'}>My jobs${myCount ? ` <span>${myCount}</span>` : ''}</button>
        <button type="button" data-mine="0" class="${mine ? '' : 'on'}" aria-pressed="${!mine}">Everyone</button>
      </div>` : ''}
      <div class="tabs" id="bfilter" role="group" aria-label="Filter the board">
        ${chip('all', 'All', d.counts.all)}${chip('week', 'This week')}${chip('rush', 'Rush', d.counts.rush)}
        ${chip('late', 'Late', d.counts.late)}${chip('unpaid', 'Unpaid', d.counts.unpaid)}
      </div>
      ${otherPeople.length ? `<select class="input" id="bassign" aria-label="Show jobs assigned to" style="max-width:170px"${mine ? ' disabled title="Showing only your jobs — switch to Everyone to pick someone else"' : ''}>
        <option value="all">Everyone</option>
        ${otherPeople.map((a) => `<option value="${esc(a)}"${a === boardState.assignee && !mine ? ' selected' : ''}>${esc(a)}</option>`).join('')}
      </select>` : ''}
      <div class="sp"></div>
      ${someone && nothingAssigned ? `<span class="dim" id="bassign-hint" style="font-size:12px">Nothing is assigned yet — set <strong>Assigned to</strong> when you create or edit a job, and it shows up here as yours.</span>` : ''}
      <span class="dim" style="font-size:12px">${mine
        ? `${jobsOnBoard} job${jobsOnBoard === 1 ? '' : 's'} assigned to ${esc(who)}`
        : `${d.columns.reduce((t, c) => t + c.pieces, 0)} pieces on the floor${d.unassigned ? ` · <span title="No one is assigned to these yet">${d.unassigned} unassigned</span>` : ''}`}</span>
    </div>
    <div class="board" id="board">
    ${d.columns.map((c) => `<div class="col" data-stage="${c.key}">
      <div class="col-h"><div class="bar" style="background:${STAGE_COLOR[c.key]}"></div>
        <div class="nm">${esc(c.label)}</div>
        ${c.pieces ? `<span class="pcs" title="${c.pieces} pieces in this stage">${c.pieces >= 1000 ? `${(c.pieces / 1000).toFixed(1)}k` : c.pieces} pc</span>` : ''}
        <div class="ct">${c.jobs.length}</div></div>
      <div class="col-b" data-drop="${c.key}">${c.jobs.map((j) => card(j, myKey)).join('') || '<div class="col-empty">Drop a job here</div>'}</div>
    </div>`).join('')}
  </div>`

  on($('#bfilter'), '[data-f]', (_e, t) => { boardState.filter = t.dataset.f; boardView() })
  // Remembered, because the person this is for is not the person who changes it back every time.
  on($('#bmine'), '[data-mine]', (_e, t) => {
    const next = t.dataset.mine === '1'
    // The tab you are already on is not a change. Re-fetching the board for it threw away focus and
    // rebound the drag handlers for nothing.
    if (next === boardState.mine) return
    boardState.mine = next
    store.set(MINE_KEY, next ? '1' : '0')
    boardView()
  })
  if ($('#bassign')) $('#bassign').onchange = (e) => {
    if (e.target.value === boardState.assignee && !boardState.mine) return // already what is shown
    boardState.assignee = e.target.value
    boardState.mine = false
    store.set(MINE_KEY, '0')
    boardView()
  }
  if (keep) { const back = $(keep); if (back) { back.focus?.(); back.scrollIntoView?.({ block: 'nearest' }) } }

  wireDnd()
  on($('#board'), '.jcard', (e, t) => {
    if (dragEndedAt && Date.now() - dragEndedAt < 250) return // a drag, not a click
    if (!e.target.closest('[data-nodrag]')) go(`/jobs/${t.dataset.id}`)
  })
  $('#new-job').onclick = () => jobForm(null, boardView)
  const openWith = new URLSearchParams(location.hash.split('?')[1] || '')
  if (openWith.get('new')) {
    // The customer comes from Customers → New, which sends ?contact=<id> back with the board. The
    // query is cleared before the form opens — a reload must not reopen it — so the id is handed
    // over rather than re-read off a hash that no longer has it.
    const contact = +openWith.get('contact') || 0
    history.replaceState(null, '', location.hash.split('?')[0])
    jobForm(null, boardView, { contact })
  }
}

function card(j, myNames = []) {
  const late = daysOut(j.due_date) < 0
  // Is this card the signed-in person's work? The board's whole point on a shop floor is "what do
  // I do next", and a 7-column board of 40 cards answered that with a small grey name in the
  // corner. A card that is yours is marked, whether or not the filter is on.
  const mine = myNames.length > 0 && myNames.includes(String(j.assigned_to || '').trim().toLowerCase())
  const artPill = j.art_status === 'sent' ? '<span class="pill amber">proof sent</span>'
    : j.art_status === 'approved' ? '<span class="pill green">art ok</span>'
    : j.art_status === 'rejected' ? '<span class="pill red">changes</span>'
    : j.art_count ? '<span class="pill gray">art</span>' : ''
  return `<div class="jcard ${j.rush ? 'rush' : ''}${mine ? ' mine' : ''}" data-id="${j.id}"${mine ? ' data-mine="1"' : ''}>
    ${mine ? '<div class="mineb" title="Assigned to you">YOUR JOB</div>' : ''}
    ${j.rush ? '<div class="rushb">RUSH</div>' : ''}
    <div class="jn">${esc(j.job_number)}</div>
    <div class="ti">${esc(j.title)}</div>
    <div class="cn">${esc(j.contact_name || '—')}</div>
    ${j.pieces ? `<div class="jpc"><strong>${j.pieces}</strong> pc${j.garment ? ` · ${esc(String(j.garment).split('—')[0].trim())}` : ''}</div>` : ''}
    <div class="ft">
      <span class="due ${dueClass(j.due_date)}">${late ? `${icon('alert', 'ico ico-inline')} ` : ''}${esc(dueLabel(j.due_date))}</span>
      <div class="sp"></div>
      ${artPill}
      ${j.invoice_status === 'paid' ? '<span class="pill green">paid</span>' : j.invoice_status === 'partial' ? '<span class="pill blue">part</span>' : j.invoice_status ? '<span class="pill gray">unpaid</span>' : ''}
      ${j.assigned_to ? `<span class="jassign${mine ? ' own' : ''}">${mine ? 'You' : esc(j.assigned_to)}</span>` : '<span class="jassign none">Unassigned</span>'}
    </div>
  </div>`
}

let dragEndedAt = 0

/**
 * Columns tile horizontally, so the drop target is whichever column's x-range holds
 * the pointer — no elementFromPoint (the floating ghost sits under the cursor) and no
 * requirement to be inside the column's height, so a drop below a short column still lands.
 */
function columnAt(x) {
  const cols = $$('.col')
  const hit = cols.find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x <= r.right })
  if (hit) return hit
  // Past the ends of the board: clamp to the nearest column.
  return cols.reduce((best, c) => {
    const r = c.getBoundingClientRect()
    const d = Math.min(Math.abs(x - r.left), Math.abs(x - r.right))
    return !best || d < best.d ? { c, d } : best
  }, null)?.c
}

/**
 * Pointer-event drag, not HTML5 dragstart/drop: this one also works on touch
 * (the native DnD API does not fire on phones at all) and degrades to a plain
 * click when the pointer barely moves.
 */
let st = null

function wireDnd() {
  $('#board').addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.jcard')
    if (!card || e.button !== 0) return
    // A finger scrolls; it does not drag. columnAt() picks the target column purely from clientX,
    // so a sideways swipe to scroll a 7-column board used to commit a stage change — the job moved
    // because somebody looked at it. Tapping the card opens the job, where the stage select is.
    if (e.pointerType === 'touch') return
    const r = card.getBoundingClientRect()
    st = { card, id: card.dataset.id, from: card.closest('.col'), x0: e.clientX, y0: e.clientY,
      ox: e.clientX - r.left, oy: e.clientY - r.top, w: r.width, moved: false, ghost: null, col: null }
  })

  // #board is replaced on every render, but window is not — bind the move/up pair once
  // or each revisit stacks another copy of these listeners.
  if (wireDnd.bound) return
  wireDnd.bound = true

  window.addEventListener('pointermove', (e) => {
    if (!st) return
    if (!st.moved) {
      if (Math.hypot(e.clientX - st.x0, e.clientY - st.y0) < 5) return // tolerate a shaky click
      st.moved = true
      const g = st.card.cloneNode(true)
      g.className = 'jcard ghost'
      g.style.width = `${st.w}px`
      document.body.appendChild(g)
      st.ghost = g
      st.card.classList.add('drag')
      document.body.classList.add('dragging')
    }
    e.preventDefault()
    st.ghost.style.left = `${e.clientX - st.ox}px`
    st.ghost.style.top = `${e.clientY - st.oy}px`
    const col = columnAt(e.clientX)
    st.col = col
    $$('.col').forEach((c) => c.classList.toggle('over', c === col))
  })

  window.addEventListener('pointerup', async () => {
    if (!st) return
    const s = st
    st = null
    s.ghost?.remove()
    s.card.classList.remove('drag')
    document.body.classList.remove('dragging')
    $$('.col').forEach((c) => c.classList.remove('over'))
    if (!s.moved) return
    dragEndedAt = Date.now()
    const col = s.col
    // A realtime repaint while the card was held replaced every column and card, so the nodes this
    // drag started with are detached. Comparing nodes then called a same-column drop a move (a
    // no-op PATCH) and appended a second copy of the card. The board on screen is already the
    // server's; abandon the drag. And compare stages, not elements.
    if (!s.card.isConnected || !s.from.isConnected) return
    if (!col || col.dataset.stage === s.from.dataset.stage) return
    const stage = col.dataset.stage
    const fromCol = s.from
    const fromStage = fromCol.dataset.stage
    col.querySelector('.col-b').appendChild(s.card)
    recount()
    // Commit the move to the server NOW, not on a 6-second timer. The old code deferred the write
    // behind the undo window, and that write was lost entirely if the tab closed, the laptop shut,
    // or an emailed link was clicked inside those six seconds — the board said "Moved to
    // Production" and the job was back in Prepress on the next load. Undo issues the reverse move
    // instead, so the server always holds what the operator last saw.
    let pending
    const showWarnings = (result) => {
      const notice = stockResultNotice(result)
      if (notice.isError) pending.notify(notice.text, true)
    }
    pending = undoable(`Moved to ${col.querySelector('.nm').textContent}`, {
      undo: async () => {
        const live = fromCol.isConnected && s.card.isConnected
        if (live) { fromCol.querySelector('.col-b').appendChild(s.card); recount() }
        try { const result = await api.patch(`/api/jobs/${s.id}/stage`, { stage: fromStage }); showWarnings(result); if (!live) boardView() } catch (err) { toast(err.message, true); boardView() }
      },
    })
    api.patch(`/api/jobs/${s.id}/stage`, { stage })
      .then((result) => { showWarnings(result); if (stage === 'complete') boardView() })
      .catch((err) => { toast(err.message, true); boardView() })
  })
}

/* After a drag (or its undo) the columns are edited in place, so the count AND the empty-column
 * placeholder have to follow the cards: a column that just lost its last job showed a bare dashed
 * nothing, and the column a job landed in kept "Drop a job here" above the card. */
export const recount = () => $$('.col').forEach((c) => {
  const n = c.querySelectorAll('.jcard').length
  c.querySelector('.ct').textContent = n
  const body = c.querySelector('.col-b'), hint = body?.querySelector('.col-empty')
  if (n && hint) hint.remove()
  else if (!n && body && !hint) body.insertAdjacentHTML('beforeend', '<div class="col-empty">Drop a job here</div>')
})

/* ---------- job form ---------- */

/**
 * Legacy serializer for the assignment suggestions. The form now uses a compact autocomplete but
 * jobs.assigned_to remains a string so work tickets, the TV wallboard and the board's My jobs filter
 * keep their existing contract. Retained for existing callers/tests that need the canonical list.
 */
export function assigneeOptions(members, current = '', knownNames = []) {
  const cur = String(current || '').trim()
  // Staff logins win when the shop has them; otherwise it is the names already on the board. Both
  // are merged so a shop midway through adding logins does not lose the names it has been using.
  const names = [...members.map((m) => String(m.name || '').trim()), ...knownNames.map((n) => String(n || '').trim())]
    .filter(Boolean)
    .filter((n, i, all) => all.findIndex((o) => o.toLowerCase() === n.toLowerCase()) === i)
    .sort((a, b) => a.localeCompare(b))
  const stored = cur && !names.some((n) => n.toLowerCase() === cur.toLowerCase())
  return `<option value="">Unassigned</option>`
    + (stored ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : '')
    + names.map((n) => `<option value="${esc(n)}"${n.toLowerCase() === cur.toLowerCase() ? ' selected' : ''}>${esc(n)}</option>`).join('')
    // A shop with names on the board but no logins yet cannot add a person from this list, so the
    // last answer offers to type one instead — the same free text field, one choice away.
    + (members.length ? '' : `<option value="__new">+ Someone else…</option>`)
}

/** Where an unsaved job waits while its new customer is being created. Session, not local: the
 *  draft is a one-trip hand-off, and a shop that abandons it should not find it days later. */
const JOB_DRAFT_KEY = 'psc-job-draft'

export async function jobForm(job, after, opts) {
  // Who works here, for the Assigned-to suggestions. Fetched alongside the customers so the form opens
  // in one round trip; a failure here must not stop a job being created, so it degrades to the
  // typed-name field the form had before.
  //
  // /api/products is in the SAME round trip. It used to be a third await after these two resolved —
  // a second network wait, in series, on the path to every "New job".
  const [{ contacts }, staff, { garments = [] }, { decorations = [] }] = await Promise.all([
    api.get('/api/contacts'),
    api.get('/api/staff').catch(() => ({ members: [], auth: false, me: null })),
    api.get('/api/products').catch(() => ({ garments: [] })),
    // The shop's own decorations and their subtypes, for the same dropdown the estimate editor
    // uses. A failure here leaves the eight built-ins in place, which is the old behaviour.
    api.get('/api/decorations/picker').catch(() => ({ decorations: [] })), // picker: one round trip
  ]) // const [{ contacts }, staff, { garments = [] }, { decorations = [] }] = await Promise.all(
  const members = staff?.members || []
  const knownNames = staff?.known || []
  // Suggestions combine active staff logins with assignees already used on the board. The field
  // remains free text as well, so a shop with no logins or a new name can still assign a job.
  const namesOnOffer = members.length > 0 || knownNames.length > 0
  // Staff add and edit jobs without money controls: price inputs are not rendered or used, the
  // server strips any figure from the write, and a new job is theirs by default.
  const staffView = window.__me?.can_manage === false
  const defaultAssignee = staffView && !job ? (staff?.me?.name || window.__me?.member?.name || window.__me?.name || '') : ''
  /* Coming back from Customers → New.
   *
   * A shop that had no customer on file was sent there mid-job, and the job it was writing has to
   * still be there: title, garment, quantities, due date, assignee. The draft is read once and
   * cleared immediately — a version that lingered would refill a form the shop had since abandoned
   * and, worse, overwrite a blank form on an unrelated job an hour later. */
  let draft = null
  if (!job) {
    try {
      draft = JSON.parse(session.get(JOB_DRAFT_KEY) || 'null')
      session.remove(JOB_DRAFT_KEY)
    } catch { draft = null }
  }
  // The name typed before sending the shop to Customers → New. Once a customer has been chosen it
  // has a name of its own, so this is only useful (and only kept) when nothing is chosen yet.
  const typedName = draft?.new_customer_name || ''
  // The customer just created comes back as an explicit id (see boardView), so the job reopens
  // with them already chosen rather than asking the shop to type the name it entered a moment ago.
  const pre = opts?.contact ? contacts.find((c) => c.id === +opts.contact) || null : null
  // Decoration lines 2..8, as stored. Line 1 is the three columns above, so an edit shows the
  // first decoration in the same place it has always been and the extras underneath it.
  const lines = decorationLines(job || draft || {})
  const extraLines = lines.slice(1)
  // Keep the saved size grid available to the edit/save logic, but do not render the legacy grid
  // or free-text garment field in Edit. Existing product lines can still carry their saved split
  // through if the catalog pricing controls are used.
  const storedGrid = (() => {
    const raw = job?.sizes
    if (raw && typeof raw === 'object') return raw
    try { const g = JSON.parse(String(raw || '{}')); return g && typeof g === 'object' ? g : {} } catch { return {} }
  })()
  const existingJobLines = (() => {
    if (Array.isArray(job?.lines) && job.lines.length) return job.lines
    try { const parsed = JSON.parse(String(job?.line_sizes || '[]')); if (Array.isArray(parsed) && parsed.length) return parsed } catch {}
    return job?.garment || Object.keys(storedGrid).length ? [{ description: job?.garment || '', garment: job?.garment || '', sizes: storedGrid }] : []
  })()
  const catalogProductLines = existingJobLines.filter((line) => line.product_id || line.product_snapshot)
  const initialProductLine = catalogProductLines[0] || existingJobLines[0] || {}
  const initialProductRows = catalogProductLines.length ? catalogProductLines : [{}]
  const initialJobQuantity = Math.max(Number(job?.pieces) || 0, Number(job?.total_pieces) || 0,
    ...lines.map((line) => Number(line.qty) || 0), ...existingJobLines.map((line) => lineQty(line)))
  // New jobs and flat catalog jobs use total quantities. Existing legacy jobs keep their saved data
  // untouched unless the shop explicitly adds or changes a catalog product line.
  const flatCatalogJob = !!job && !!(initialProductLine.product_id || initialProductLine.product_snapshot?.id) && sizeTotal(initialProductLine.sizes || storedGrid) === 0 && lineQty(initialProductLine) > 0
  const catalogOnly = !job || flatCatalogJob
  const initialProductName = (g) => [g?.brand, g?.style, g?.name].filter(Boolean).join(' ')
  const catalogImages = (g) => (g?.images || []).map((m) => ({ filename: m.filename, original_name: m.original_name, url: m.url || `/uploads/${encodeURIComponent(m.filename)}` }))
  const catalogSnapshot = (g) => ({ ...g, brand: g.brand || '', style: g.style || '', product_images: catalogImages(g) })
  const currentDecorationRate = () => decorationPriceFor(decorations, job?.decoration || draft?.decoration, job?.decoration_subtype || draft?.decoration_subtype || '', job?.decoration_size || draft?.decoration_size || '')
  const productPriceValue = (line) => {
    const product = garments.find((g) => Number(g.id) === Number(line.product_id || line.product_snapshot?.id))
    if (line.price_source === 'manual') return line.unit_price ?? line.decoration_pricing?.garment_price ?? product?.selling_price ?? 0
    return product?.selling_price ?? line.product_price ?? line.unit_price ?? ''
  }
  const productRowMarkup = (line = {}, index = 0) => {
    const product = garments.find((g) => Number(g.id) === Number(line.product_id || line.product_snapshot?.id))
    const savedName = line.product_snapshot?.name || line.product_name || line.description || ''
    const productName = product ? initialProductName(product) : savedName
    const q = lineQty(line) || initialJobQuantity
    const price = line.product_id ? productPriceValue(line) : ''
    const decorationRate = currentDecorationRate() ?? line.decoration_price ?? 0
    const suggestionId = `job-product-suggestions-${index}`
    return `<article class="job-product-row" data-job-product-row data-product-source="${index < catalogProductLines.length ? index : ''}" data-last-product-id="${esc(line.product_id || line.product_snapshot?.id || '')}">
      <div class="job-product-top"><div class="product-suggest-box">
        <input type="hidden" data-product-id value="${esc(line.product_id || line.product_snapshot?.id || '')}">
        <input class="input" type="search" data-product-search autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="${suggestionId}" aria-expanded="false" value="${esc(productName)}" placeholder="Search products by name, style, or SKU">
        <div class="product-suggestions" id="${suggestionId}" data-product-suggestions role="listbox" hidden></div>
      </div><button class="linkbtn job-product-remove" type="button" data-product-remove aria-label="Remove product">Remove</button></div>
      <div class="job-product-rates">
        <label>Qty<input class="input" type="number" min="1" max="1000000" step="1" inputmode="numeric" data-product-qty data-manual="${lineQty(line) > 0 && initialJobQuantity > 0 && lineQty(line) !== initialJobQuantity ? '1' : '0'}" value="${q > 0 ? esc(q) : ''}" placeholder="${initialJobQuantity || 'Job qty'}"></label>
        ${staffView ? '' : `<label>Selling price / pc<input class="input" type="number" min="0" step="0.01" data-product-price data-manual="${line.price_source === 'manual' ? '1' : '0'}" value="${esc(price)}" placeholder="Catalog price"></label>
        <label>Decoration / pc<input class="input" type="number" min="0" step="0.01" data-decoration-price data-manual="0" value="${esc(decorationRate)}" placeholder="${currentDecorationRate() ?? '0.00'}"></label>`}
      </div>
      ${staffView ? '' : `<input type="hidden" data-product-flat value="${esc(line.decoration_flat ?? 0)}">`}
      <p class="dim job-product-meta" data-product-meta>${product ? `${esc(product.sku || '')}${product.stock != null ? ` · ${Number(product.stock) || 0} on hand` : ''}` : (line.product_id ? 'Saved product snapshot' : staffView ? 'Quantity follows the job unless changed.' : 'Quantity follows the job unless changed. Prices start from the catalog and decoration selected above.')}</p>
    </article>`
  }
  const productFields = `<section class="field job-products" id="job-product-field" aria-label="Catalog products">
    <div class="job-products-heading"><div><label>Catalog product</label><p class="dim">Optional. Add one or more products; quantity starts at the job quantity${staffView ? '' : ', with editable catalog and decoration rates'}.</p></div></div>
    <div id="job-product-rows">${initialProductRows.map(productRowMarkup).join('')}</div>
    <button class="btn ghost sm" id="job-product-add" type="button">＋ Add another product</button>
  </section>`

  // The compact product editor and shipping address share one Options fold in both create and edit.
  // Saved legacy size and garment data remain hidden and are preserved unless catalog products change.
  modal({
    title: job ? `Edit ${job.job_number}` : 'New job',
    body: `<div class="field"><label for="job-customer">Customer *</label>
        <div class="cac" id="cac">
          <input class="input" id="job-customer" autocomplete="off" role="combobox" aria-autocomplete="list"
                 aria-expanded="false" aria-controls="cac-list" aria-describedby="cac-hint"
                 value="${esc(job?.contact_name || pre?.name || '')}${(job?.company || pre?.company) ? esc(` — ${job?.company || pre?.company}`) : ''}"
                 ${job ? 'disabled' : ''} placeholder="Start typing a name, company or email…">
          <input type="hidden" name="contact_id" value="${job?.contact_id ?? pre?.id ?? ''}">
          <div class="cac-list" id="cac-list" role="listbox" hidden></div>
        </div>
        ${staffView && !job ? `<div id="cac-new-form" hidden>
          <div class="grid2">
            <div class="field"><label for="cac-new-name">New customer name *</label><input class="input" id="cac-new-name" autocomplete="off" placeholder="Walk-in name" value="${esc(typedName)}"></div>
            <div class="field"><label for="cac-new-phone">Phone</label><input class="input" id="cac-new-phone" autocomplete="off" placeholder="98…"></div>
          </div>
          <div class="field"><label for="cac-new-email">Email</label><input class="input" id="cac-new-email" type="email" autocomplete="off"></div>
          <div class="row" style="gap:8px"><button type="button" class="btn sm" id="cac-new-add">Add customer</button><button type="button" class="btn ghost sm" id="cac-new-cancel">Cancel</button></div>
        </div>` : ''}
        <span id="cac-hint" class="sr-only">${job
          ? 'The customer is fixed once a job exists.'
          : staffView ? 'Type to search customers. Choose New customer to add one without leaving this job.'
            : 'Type to search customers. The last suggestion creates a new one and returns to this job.'}</span></div>
      <div class="field"><label>Job title *</label><input class="input" name="title" value="${esc(job?.title || draft?.title || '')}" placeholder="200 tees — 2 color front"></div>
      <div class="field"><label for="job-deco">Decoration</label>
        <select class="input" name="decoration" id="job-deco">
          ${decoOptionsFor(job?.decoration || draft?.decoration, decorations)}</select></div>
      <div class="grid3" id="job-shape">
        <div class="field"><label for="job-subtype">Subtype</label>
          <select class="input" id="job-subtype" name="decoration_subtype">
            ${subtypeOptions(decorations, job?.decoration || draft?.decoration, job?.decoration_subtype || '')}
          </select></div>
        <div class="field"><label for="job-size">Decoration size</label>
          <select class="input" id="job-size" name="decoration_size">
            ${sizeFieldOptions(decorations, job?.decoration || draft?.decoration, job?.decoration_subtype || '', job?.decoration_size || '')}
          </select></div>
        <div class="field"><label for="job-deco-qty">Quantity</label>
          <input class="input" id="job-deco-qty" name="decoration_qty" type="number" min="0" step="1" inputmode="numeric"
                 value="${Number(lines[0]?.qty) > 0 ? Math.round(Number(lines[0].qty)) : ''}" placeholder="e.g. 300" aria-label="Quantity — pieces getting this decoration"></div>
      </div>
      <div class="field" id="job-more-decorations">
        <span class="lbl">More decorations on this job</span>
        <div id="job-deco-extra">${extraLines.map((l, n) => extraDecoRow(decorations, l, n + 1)).join('')}</div>
        <div class="row" style="gap:8px;margin-top:8px">
          <button type="button" class="btn ghost sm" id="job-deco-add">＋ Add decoration</button>
        </div>
        <input type="hidden" name="decorations" id="job-decos-json" value="${esc(extraDecorations([lines[0], ...extraLines]))}">
      </div>
      <div class="grid2">
        <div class="field"><label for="job-due">Due date</label><input class="input" id="job-due" name="due_date" type="date" value="${esc(job?.due_date || draft?.due_date || '')}">${quickDates('job-due', job?.due_date || draft?.due_date || '')}</div>
        <div class="field"><label for="job-assigned">Assigned to <span class="dim" style="font-weight:400">(optional)</span></label>
          <div class="product-suggest-box"><input class="input" id="job-assigned" name="assigned_to" maxlength="80" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="job-assigned-suggestions" aria-expanded="false" aria-describedby="job-assigned-hint" value="${esc(job?.assigned_to || draft?.assigned_to || defaultAssignee)}" placeholder="Type an employee name">
            <div class="staff-suggestions" id="job-assigned-suggestions" role="listbox" hidden></div></div>
          <span id="job-assigned-hint" class="dim" style="font-size:11px;margin-top:3px">${staffView && !job ? 'This job is assigned to you by default — change it if someone else is doing it.' : namesOnOffer ? 'Choose a team name from suggestions. Assigned work is highlighted on their board and in “My jobs”.' : 'Add staff logins in Settings to see team suggestions; a typed name can still be assigned.'}</span>
        </div>
      </div>
      <div class="field"><label>Notes</label><textarea class="input" name="notes" placeholder="Ink colors, placement, packing…">${esc(job?.notes || '')}</textarea></div>
      <label class="row" style="gap:7px;cursor:pointer;margin-bottom:var(--sp-5)"><input type="checkbox" name="rush" ${job?.rush ? 'checked' : ''}> <span style="font-size:13px">Rush job</span></label>
      <details class="job-more" id="job-more">
        <summary class="fold-sum job-more-sum">Options (Our Product / Shipping address)<span class="job-more-what" id="job-more-what"></span></summary>
        <div class="job-more-body">
          ${productFields}
          <div class="field" style="margin-bottom:0"><label for="job-shipping-address">Shipping address</label><textarea class="input" id="job-shipping-address" name="shipping_address" rows="4" maxlength="600">${esc(job?.shipping_address || '')}</textarea></div>
        </div>
      </details>`,
    footer: `<button class="btn ghost" data-close>Cancel</button><button class="btn" id="save">${job ? 'Save' : 'Create job'}</button>`,
    onMount: (bg) => {
      // "+ Someone else…" is not a value — it turns the field back into the free text it has always
      // been for one name, and that typed name is what gets saved.
      // The saved grid is read only for preserving a legacy product line during an edit; there are
      // no size or free-text garment controls here. Shipping address and product pricing stay under
      // Options for shops that need them.
      const sizesRead = () => {
        const fields = $$('[data-job-size]', bg)
        // The legacy grid is intentionally gone from Edit. If an existing catalog line is touched,
        // carry its saved size split through unchanged rather than replacing it with an empty grid.
        if (!fields.length) return job && !catalogOnly ? (initialProductLine.sizes || storedGrid) : {}
        return Object.fromEntries(fields
          .map((inp) => [String(inp.dataset.jobSize).toUpperCase(), Math.trunc(Number(inp.value) || 0)])
          .filter(([, n]) => n > 0))
      }
      const sizesTotal = () => sizeTotal(sizesRead())
      const sizeText = () => sizeSummary(sizesRead())
      // Several decorations can apply to the same shirts. Their piece count is the largest line,
      // never the sum; this is also the flat qty saved for a catalog-only job.
      const pieceCount = () => catalogOnly ? currentJobQuantity() : sizesTotal()
      /* The product rows are editable per garment, but each starts from the job run and the
       * catalog/decoration prices. Empty legacy rows are left alone until a product is chosen. */
      const productRowsBox = $('#job-product-rows', bg)
      const productRows = () => $$('[data-job-product-row]', productRowsBox || bg)
      const currentJobQuantity = () => {
        const quantities = [$('#job-deco-qty', bg), ...$$('[data-deco-qty]', bg)]
          .map((input) => Math.round(Number(input?.value) || 0)).filter((n) => n > 0)
        return quantities.length ? Math.max(...quantities) : initialJobQuantity
      }
      const decorationRateNow = () => decorationPriceFor(decorations,
        $('#job-deco', bg)?.value, $('#job-subtype', bg)?.value, $('#job-size', bg)?.value)
      const updateProductDecorationRates = (resetManual = false) => {
        const rate = decorationRateNow()
        for (const row of productRows()) {
          const input = row.querySelector('[data-decoration-price]')
          if (!input) continue
          if (resetManual) input.dataset.manual = '0'
          if (input.dataset.manual !== '1') input.value = rate == null ? '' : String(rate)
        }
      }
      const syncProductQuantities = () => {
        const qty = currentJobQuantity()
        for (const row of productRows()) {
          const input = row.querySelector('[data-product-qty]')
          if (input && input.dataset.manual !== '1') input.value = qty > 0 ? String(qty) : ''
        }
      }
      let productRowSequence = productRows().length
      const wireProductRow = (row) => {
        const idInput = row.querySelector('[data-product-id]')
        const search = row.querySelector('[data-product-search]')
        const suggestions = row.querySelector('[data-product-suggestions]')
        const qty = row.querySelector('[data-product-qty]')
        const price = row.querySelector('[data-product-price]')
        const decoration = row.querySelector('[data-decoration-price]')
        const meta = row.querySelector('[data-product-meta]')
        const sourceIndex = row.dataset.productSource
        const prior = sourceIndex === '' ? {} : (catalogProductLines[Number(sourceIndex)] || {})
        const selected = () => garments.find((g) => Number(g.id) === Number(idInput?.value)) || null
        const paintMeta = () => {
          const g = selected()
          if (meta) meta.textContent = g ? `${g.sku || ''}${g.stock != null ? ` · ${Number(g.stock) || 0} on hand` : ''}` : ''
        }
        const render = (query = '') => {
          if (!search || !suggestions) return
          const q = query.trim().toLowerCase()
          const matches = garments.filter((g) => !q || [initialProductName(g), g.sku, g.style].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 8)
          suggestions.innerHTML = matches.map((g) => `<button type="button" class="product-suggestion" role="option" aria-selected="false" data-product-choice="${Number(g.id)}"><strong>${esc(initialProductName(g))}</strong><span>${g.sku ? `SKU ${esc(g.sku)}` : ''}${staffView ? '' : `${g.sku ? ' · ' : ''}${g.selling_price == null ? 'Selling price not set' : `${money(g.selling_price)} / pc`}`}</span></button>`).join('')
          suggestions.hidden = !matches.length
          search.setAttribute('aria-expanded', String(matches.length > 0))
          suggestions.querySelectorAll('[data-product-choice]').forEach((button) => {
            button.onclick = () => {
              const g = garments.find((item) => Number(item.id) === Number(button.dataset.productChoice))
              if (!g) return
              if (row.dataset.lastProductId && row.dataset.lastProductId !== String(g.id)) {
                if (price) price.dataset.manual = '0'
                if (decoration) decoration.dataset.manual = '0'
              }
              row.dataset.lastProductId = String(g.id)
              idInput.value = String(g.id)
              search.value = initialProductName(g)
              suggestions.hidden = true
              search.setAttribute('aria-expanded', 'false')
              if (price && price.dataset.manual !== '1') {
                price.value = g.selling_price == null ? '' : String(g.selling_price)
                price.dataset.manual = '0'
              }
              if (qty && qty.dataset.manual !== '1') qty.value = currentJobQuantity() > 0 ? String(currentJobQuantity()) : ''
              const rate = decorationRateNow()
              if (decoration && decoration.dataset.manual !== '1' && rate != null) decoration.value = String(rate)
              paintMeta()
            }
          })
        }
        search?.addEventListener('focus', () => render(search.value))
        search?.addEventListener('blur', () => setTimeout(() => {
          if (!suggestions?.contains(document.activeElement)) { suggestions.hidden = true; search.setAttribute('aria-expanded', 'false') }
        }, 120))
        search?.addEventListener('input', () => {
          idInput.value = ''
          if (price && price.dataset.manual !== '1') price.value = ''
          render(search.value)
          paintMeta()
        })
        search?.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') { suggestions.hidden = true; search.setAttribute('aria-expanded', 'false') }
          if (e.key === 'Enter' && !suggestions.hidden) { const first = $('.product-suggestion', suggestions); if (first) { e.preventDefault(); first.click() } }
        })
        price?.addEventListener('input', () => { price.dataset.manual = '1' })
        decoration?.addEventListener('input', () => { decoration.dataset.manual = '1' })
        qty?.addEventListener('input', () => { qty.dataset.manual = '1' })
        paintMeta()
      }
      productRows().forEach(wireProductRow)
      $('#job-product-add', bg)?.addEventListener('click', () => {
        if (productRows().length >= 50) return toast('A job can carry up to 50 product lines.', true)
        const index = productRowSequence++
        productRowsBox.insertAdjacentHTML('beforeend', productRowMarkup({}, index))
        const row = productRowsBox.lastElementChild
        wireProductRow(row)
        const qty = row.querySelector('[data-product-qty]')
        if (qty && currentJobQuantity() > 0) qty.value = String(currentJobQuantity())
        const decoration = row.querySelector('[data-decoration-price]')
        const rate = decorationRateNow()
        if (decoration && rate != null) decoration.value = String(rate)
        row.querySelector('[data-product-search]')?.focus()
      })
      on(productRowsBox, '[data-product-remove]', (_e, target) => {
        const row = target.closest('[data-job-product-row]')
        if (!row) return
        // Keep one blank row as the quick-add affordance; removing a saved row is an explicit edit.
        if (productRows().length === 1) {
          row.querySelector('[data-product-id]').value = ''
          row.querySelector('[data-product-search]').value = ''
          row.querySelector('[data-product-qty]').value = currentJobQuantity() > 0 ? String(currentJobQuantity()) : ''
          row.querySelector('[data-product-qty]').dataset.manual = '0'
          const priceInput = row.querySelector('[data-product-price]')
          if (priceInput) { priceInput.value = ''; priceInput.dataset.manual = '0' }
          const decorationInput = row.querySelector('[data-decoration-price]')
          if (decorationInput) decorationInput.value = decorationRateNow() ?? ''
          row.dataset.productSource = ''
          row.dataset.lastProductId = ''
          row.querySelector('[data-product-meta]').textContent = 'Quantity follows the job unless changed.'
        } else row.remove()
      })
      const productDecorationChanged = () => updateProductDecorationRates(true)
      $('#job-deco-qty', bg)?.addEventListener('input', syncProductQuantities)
      $$('[data-deco-qty]', bg).forEach((input) => input.addEventListener('input', syncProductQuantities))

      const assigneeSearch = $('#job-assigned', bg), assigneeSuggestions = $('#job-assigned-suggestions', bg)
      const assigneeNames = [...new Map([...members.map((m) => m.name), ...knownNames].filter(Boolean).map((name) => [String(name).trim().toLowerCase(), String(name).trim()])).values()]
      const renderAssigneeSuggestions = (query = '') => {
        if (!assigneeSearch || !assigneeSuggestions) return
        const q = query.trim().toLowerCase()
        const matches = assigneeNames.filter((name) => !q || name.toLowerCase().includes(q)).slice(0, 10)
        assigneeSuggestions.innerHTML = matches.map((name) => `<button type="button" class="staff-suggestion" role="option" aria-selected="false" data-staff-name="${esc(name)}">${esc(name)}</button>`).join('')
        assigneeSuggestions.hidden = !matches.length
        assigneeSearch.setAttribute('aria-expanded', String(matches.length > 0))
        assigneeSuggestions.querySelectorAll('[data-staff-name]').forEach((button) => {
          button.onclick = () => {
            assigneeSearch.value = button.dataset.staffName
            assigneeSuggestions.hidden = true
            assigneeSearch.setAttribute('aria-expanded', 'false')
          }
        })
      }
      assigneeSearch?.addEventListener('focus', () => renderAssigneeSuggestions(assigneeSearch.value))
      assigneeSearch?.addEventListener('blur', () => setTimeout(() => {
        if (!assigneeSuggestions?.contains(document.activeElement)) { assigneeSuggestions.hidden = true; assigneeSearch.setAttribute('aria-expanded', 'false') }
      }, 120))
      assigneeSearch?.addEventListener('input', () => renderAssigneeSuggestions(assigneeSearch.value))
      assigneeSearch?.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { assigneeSuggestions.hidden = true; assigneeSearch.setAttribute('aria-expanded', 'false') }
        if (e.key === 'Enter' && !assigneeSuggestions.hidden) { const first = $('.staff-suggestion', assigneeSuggestions); if (first) { e.preventDefault(); first.click() } }
      })
      /* Decoration → subtype → size, the same three levels the estimate editor offers. The size
       * list belongs to the subtype, so it is rebuilt when either one above it changes; nothing is
       * priced from here, it is what the work ticket prints and what a reorder repeats. */
      const decoPick = $('#job-deco', bg), subPick = $('#job-subtype', bg), sizePick = $('#job-size', bg)
      if (decoPick && subPick && sizePick) {
        const syncSubs = () => {
          const subs = subtypeOptions(decorations, decoPick.value, '')
          subPick.innerHTML = subs || '<option value="">No subtypes</option>'
          subPick.disabled = !subs
          syncSizes()
        }
        const syncSizes = () => {
          sizePick.innerHTML = sizeFieldOptions(decorations, decoPick.value, subPick.value, '')
          sizePick.disabled = !sizesFor(decorations, decoPick.value, subPick.value).length
        }
        decoPick.addEventListener('change', () => { syncSubs(); productDecorationChanged() })
        subPick.addEventListener('change', () => { syncSizes(); productDecorationChanged() })
        sizePick.addEventListener('change', productDecorationChanged)
      }

      /* Decoration lines 2..8. Each row is the same three dependent lists as line 1, and the
       * hidden `decorations` field is rebuilt from the rows on every change so the save posts what
       * the form shows. Rebuilding from state (not from the DOM at submit time) keeps the JSON in
       * step with rows added or removed in this session. */
      const extraBox = $('#job-deco-extra', bg), jsonField = $('#job-decos-json', bg)
      const rowCount = () => $$('[data-deco-row]', bg).length
      const syncJson = () => {
        if (!jsonField) return
        const first = {
          decoration: decoPick?.value || '',
          subtype: subPick?.value || '',
          size: sizePick?.value || '',
          qty: $('#job-deco-qty', bg)?.value || '',
        }
        const extras = $$('[data-deco-row]', bg).map((row) => ({
          decoration: $('[data-deco-method]', row)?.value || '',
          subtype: $('[data-deco-sub]', row)?.value || '',
          size: $('[data-deco-size]', row)?.value || '',
          qty: $('[data-deco-qty]', row)?.value || '',
        }))
        jsonField.value = extraDecorations([first, ...extras])
      }
      const wireRow = (row) => {
        const m = $('[data-deco-method]', row), s = $('[data-deco-sub]', row), z = $('[data-deco-size]', row)
        if (!m || !s || !z) return
        const syncS = () => {
          const subs = subtypeOptions(decorations, m.value, '')
          s.innerHTML = subs || '<option value="">No subtypes</option>'
          s.disabled = !subs
          syncZ(); syncJson()
        }
        const syncZ = () => {
          z.innerHTML = sizeFieldOptions(decorations, m.value, s.value, '')
          z.disabled = !sizesFor(decorations, m.value, s.value).length
          syncJson()
        }
        m.addEventListener('change', syncS)
        s.addEventListener('change', syncZ)
        z.addEventListener('change', syncJson)
        $('[data-deco-qty]', row)?.addEventListener('input', syncJson)
      }
      $$('[data-deco-row]', bg).forEach(wireRow)
      decoPick?.addEventListener('change', syncJson)
      subPick?.addEventListener('change', syncJson)
      sizePick?.addEventListener('change', syncJson)
      // The first decoration's own piece count feeds the same payload as the extra rows.
      $('#job-deco-qty', bg)?.addEventListener('input', syncJson)
      // Eight is the cap the server enforces; the button goes quiet rather than letting a save fail.
      const syncAdd = () => { const add = $('#job-deco-add', bg); if (add) add.disabled = rowCount() >= 7 }
      $('#job-deco-add', bg)?.addEventListener('click', () => {
        if (rowCount() >= 7) return toast('A job can carry eight decorations', true)
        const i = rowCount() + 1
        extraBox.insertAdjacentHTML('beforeend', extraDecoRow(decorations, {}, i))
        wireRow(extraBox.lastElementChild)
        syncAdd(); syncJson()
        $('[data-deco-method]', extraBox.lastElementChild)?.focus()
      })
      on(extraBox, '[data-deco-drop]', (_e, t) => {
        t.closest('[data-deco-row]')?.remove()
        // Renumber the labels so line 3 does not stay "Decoration 5" after a removal.
        $$('[data-deco-row]', bg).forEach((row, n) => {
          const i = n + 1
          row.dataset.decoRow = String(i)
          const lab = $('label', row)
          if (lab) lab.textContent = `Decoration ${i + 1}`
          for (const [sel, attr] of [['[data-deco-method]', 'decoMethod'], ['[data-deco-sub]', 'decoSub'], ['[data-deco-size]', 'decoSize']]) {
            const el = $(sel, row)
            if (el) { el.dataset[attr] = String(i); el.id = el.id.replace(/^(job-(?:deco|sub|size)-)\d+$/, `$1${i}`) }
          }
        })
        syncAdd(); syncJson()
      })
      syncJson()
      syncAdd()

      /* Customer, typed rather than scrolled.
       *
       * A shop's customer list is long and the person booking the job already knows the name, so a
       * <select> of everyone was the wrong shape: forty entries to hunt through, no way to search,
       * and the only "add" affordance appeared when the book was completely empty — meaning a
       * walk-in could not be created from the second customer onwards. Typing now filters, and the
       * last row always offers to create whoever is missing and continue.
       *
       * The dropdown is a plain div rather than <datalist>: a datalist cannot carry an "Add new"
       * action or say WHY a new customer is needed, and mobile browsers render it so differently
       * that the row would appear to do nothing on a phone. */
      const box = $('#job-customer', bg)
      const list = $('#cac-list', bg)
      const hidden = $('[name="contact_id"]', bg)
      let matches = [], active = -1
      // The text a customer's row is printed as, so accepting a suggestion puts back exactly what
      // is shown — picking and re-typing must not disagree about capitalisation or dashes.
      const labelOf = (c) => `${c.name}${c.company ? ` — ${c.company}` : ''}`
      const chosen = () => contacts.find((c) => String(c.id) === String(hidden.value))
      const closeList = () => { list.hidden = true; list.innerHTML = ''; box.setAttribute('aria-expanded', 'false'); active = -1 }

      /** Everyone not offered yet — asked of the server, so a customer added in another tab (or by
       *  another person on the counter) is in the list without a reload. */
      const searchCustomers = async (q) => {
        try {
          const r = await api.get(`/api/contacts?q=${encodeURIComponent(q)}`)
          return r.contacts || []
        } catch { return contacts }   // the list loaded with the form is still a usable answer
      }

      const createRow = () => `<button type="button" class="cac-new" role="option" data-cac-new aria-selected="false">
          ${box.value.trim() ? `＋ New customer “${esc(box.value.trim())}”` : '＋ New customer'}
        </button>`

      const draw = () => {
        const q = box.value.trim()
        // Three is enough: the shop is typing a name they already know, and a long list pushes the
        // fields they are trying to reach off a phone screen.
        list.innerHTML = matches.slice(0, 3).map((c, i) => `<button type="button" class="cac-row${i === active ? ' on' : ''}"
            role="option" data-cac-id="${c.id}" aria-selected="${i === active}">${esc(labelOf(c))}</button>`).join('') + createRow()
        list.hidden = false
        box.setAttribute('aria-expanded', 'true')
      }

      const accept = (i) => {
        const c = matches[i]
        if (!c) return
        hidden.value = c.id
        box.value = labelOf(c)
        // Shipping prefills from the customer, as the old <select> did.
        const ship = $('#job-shipping-address', bg)
        if (ship) ship.value = c.shipping_address || c.billing_address || ''
        closeList()
      }

      let seq = 0
      box?.addEventListener('input', async () => {
        // Typing after choosing someone means the choice no longer stands: leaving the id behind
        // would file the job against a customer whose name is no longer on screen.
        hidden.value = ''
        const q = box.value.trim()
        const mine = ++seq
        matches = await searchCustomers(q)
        if (mine !== seq) return          // a slower earlier keystroke must not repaint the list
        active = -1
        draw()
      })

      box?.addEventListener('keydown', (e) => {
        const open = !list.hidden && list.childElementCount > 0
        if (e.key === 'ArrowDown' && open) { e.preventDefault(); active = Math.min(active + 1, matches.slice(0, 3).length - 1); draw(); return }
        if (e.key === 'ArrowUp' && open) { e.preventDefault(); active = Math.max(active - 1, -1); draw(); return }
        if (e.key === 'Escape' && open) { e.preventDefault(); closeList(); return }
        if (e.key === 'Enter' && open) {
          // Enter inside the dropdown picks a customer instead of submitting the whole job form —
          // which, with no customer chosen yet, is the "pick a customer" refusal it looks nothing
          // like from the outside.
          const row = list.querySelector('[aria-selected="true"]') || list.querySelector('.cac-row')
          if (row && matches.length) { e.preventDefault(); accept(active >= 0 ? active : 0) }
        }
      })

      // Clicking outside closes the list; mousedown rather than click, so it is gone before the
      // click lands on whatever the shop actually meant to press.
      bg.addEventListener('mousedown', (e) => { if (!e.target.closest('#cac')) closeList() })

      on(list, '[data-cac-id]', (_e, t) => {
        const id = Number(t.dataset.cacId)
        accept(matches.findIndex((c) => c.id === id))
      })
      on(list, '[data-cac-new]', () => {
        // Staff cannot open the Customers screen, so a walk-in is added right here in the form.
        if (staffView) {
          list.hidden = true
          const form = $('#cac-new-form', bg)
          const name = $('#cac-new-name', bg)
          if (name && !name.value) name.value = box.value.trim()
          if (form) { form.hidden = false; name?.focus() }
          closeList()
          return
        }
        // The job is not saved yet, so "new customer" has to remember what was typed into it —
        // title, garment, quantities, due date — and put it all back once the customer exists.
        // The customer form closes this modal, so the draft has to survive that.
        //
        // `new_customer_name` is the box's own text. formData() collects only [name]d fields and
        // this box is deliberately unnamed (it is not something the job save posts), so without it
        // the one thing the shop actually typed would be the one thing not carried across — and
        // the customer form would open on an empty name box asking the question again.
        session.set(JOB_DRAFT_KEY, JSON.stringify({ ...formData(bg), new_customer_name: box.value.trim() }))
        go('/contacts?new=1&after=job')
      })
      // The staff walk-in form: add the customer and pick them, without leaving the job form.
      const newForm = $('#cac-new-form', bg)
      if (newForm) {
        $('#cac-new-cancel', bg).onclick = () => { newForm.hidden = true; box.focus() }
        $('#cac-new-add', bg).onclick = async () => {
          const name = $('#cac-new-name', bg).value.trim()
          if (!name) { toast('Give the customer a name', true); $('#cac-new-name', bg).focus(); return }
          const btn = $('#cac-new-add', bg); btn.disabled = true
          try {
            const c = await api.post('/api/contacts', { name, email: $('#cac-new-email', bg).value.trim(), phone: $('#cac-new-phone', bg).value.trim() })
            contacts.push(c)
            hidden.value = c.id
            box.value = labelOf(c)
            const ship = $('#job-shipping-address', bg)
            if (ship) ship.value = c.shipping_address || c.billing_address || ''
            newForm.hidden = true
            closeList()
            toast(`Customer ${name} added`)
          } catch (e) { toast(e.message, true) }
          btn.disabled = false
        }
      }
      onceClick($('#save', bg), job ? 'Saving…' : 'Creating…', async () => {
        const d = formData(bg)
        if (!d.title?.trim()) return toast('Job title is required', true)
        if (!String(d.assigned_to || '').trim()) delete d.assigned_to
        else d.assigned_to = String(d.assigned_to).trim()
        if (!job && !d.contact_id) return toast(contacts.length ? 'Choose a customer for this job first' : 'Add a customer first', true)
        if (job) d.contact_id = job.contact_id
        /* What the job is made of, in the one text field POST and PUT parse into a real size grid.
         *
         * A grid the shop filled in wins: "24 S / 36 M" is the per-size data the work ticket
         * prints, the packing slip lists and Capacity books press time from, and it is the same
         * shape an estimate conversion writes. Failing that, the decoration quantities give the
         * total — the LARGEST line, because two decorations on one shirt are 300 shirts, not 360.
         *
         * An edit that touches neither keeps whatever `quantities` the job already had: blanking it
         * would erase a count this form never showed, and PUT re-derives from that text. */
        const sizeTxt = sizeText()
        const lineQtys = decorationLines({
          decoration: d.decoration, decoration_subtype: d.decoration_subtype, decoration_qty: d.decoration_qty,
          decorations: d.decorations,
        }).map((l) => Number(l.qty) || 0).filter((n) => n > 0)
        const selectedRows = []
        for (const row of productRows()) {
          const id = row.querySelector('[data-product-id]')?.value || ''
          const search = row.querySelector('[data-product-search]')?.value.trim() || ''
          if (!id) {
            if (search) return toast('Choose a catalog product from the suggestions.', true)
            continue
          }
          const source = row.dataset.productSource
          const prior = source === '' ? {} : (catalogProductLines[Number(source)] || {})
          const g = garments.find((item) => Number(item.id) === Number(id)) || null
          if (!g && !prior.product_snapshot) return toast('That catalog product is no longer available. Refresh and choose another.', true)
          const qtyInput = row.querySelector('[data-product-qty]')
          const qty = Math.trunc(Number(qtyInput?.value) || 0)
          if (qty <= 0) return toast('Enter a quantity for each catalog product.', true)
          const priceInput = row.querySelector('[data-product-price]')
          const manualPrice = priceInput?.dataset.manual === '1'
          const priceRaw = String(priceInput?.value ?? '').trim()
          const sellingPrice = priceRaw === '' ? (g?.selling_price ?? prior.product_price ?? prior.unit_price) : Number(priceRaw)
          // Staff never see or set a price: the server prices the line from the catalog, so a
          // missing figure is not an error here — and the fields are dropped from the line below.
          if (!staffView && (sellingPrice == null || !Number.isFinite(Number(sellingPrice)) || Number(sellingPrice) < 0))
            return toast('Set a catalog selling price or enter a manual price for each product.', true)
          const decorationInput = row.querySelector('[data-decoration-price]')
          const decorationRaw = String(decorationInput?.value ?? '').trim()
          const decorationRate = decorationRaw === '' ? (decorationRateNow() ?? 0) : Number(decorationRaw)
          if (!staffView && (!Number.isFinite(decorationRate) || decorationRate < 0)) return toast('Enter a valid decoration price.', true)
          const priorSizes = prior.sizes && typeof prior.sizes === 'object' ? prior.sizes : {}
          const keepSizedSplit = sizeTotal(priorSizes) > 0 && lineQty(prior) === qty
          const description = g ? initialProductName(g) : (prior.description || prior.garment || prior.product_snapshot?.name || 'Saved catalog product')
          const line = { ...prior, product_id: Number(id), description, garment: description, sizes: keepSizedSplit ? priorSizes : {},
            ...(keepSizedSplit ? {} : { qty }), unit_price: Number(sellingPrice),
            decoration_price: decorationRate,
            decoration_flat: Number(row.querySelector('[data-product-flat]')?.value) || 0,
            price_source: manualPrice ? 'manual' : 'product' }
          if (keepSizedSplit) delete line.qty
          // The selected top-level decoration pricing is the default for every garment line. A
          // manual rate stays editable, while estimate-only location panels are replaced by this
          // job's explicit per-piece decoration rate when this product line is edited.
          delete line.decoration_pricing
          delete line.apply_product_price
          delete line.refresh_product_price
          if (g) Object.assign(line, { product_id: g.id, product_snapshot: catalogSnapshot(g), product_sku: g.sku,
            product_name: g.name, product_cost: g.cost, product_vendor_id: g.preferred_vendor?.id ?? null,
            product_vendor_name: g.preferred_vendor?.vendor_name || null, product_vendor_sku: g.preferred_vendor?.vendor_sku || null,
            product_images: catalogImages(g), product_price: g.selling_price, mockup_picture: g.mockup_picture,
            ...(!manualPrice && g.selling_price != null ? { apply_product_price: true } : {}) })
          // Staff do not use the price controls. The server removes any remaining money fields,
          // prices new lines from the catalog and keeps saved prices on existing lines.
          if (staffView) for (const f of ['unit_price', 'decoration_price', 'decoration_flat', 'price_source', 'apply_product_price', 'refresh_product_price', 'product_price', 'product_cost']) delete line[f]
          selectedRows.push(line)
        }
        const savedCatalogExists = catalogProductLines.length > 0
        const preservedLegacyLines = savedCatalogExists
          ? existingJobLines.filter((line) => !line.product_id && !line.product_snapshot)
          : []
        if (selectedRows.length && catalogOnly && pieceCount() <= 0)
          return toast('Enter the job quantity before saving.', true)
        if (savedCatalogExists && !selectedRows.length && !preservedLegacyLines.length)
          return toast('Keep at least one catalog product on the job.', true)
        if (selectedRows.length) d.line_sizes = [...preservedLegacyLines, ...selectedRows]
        else if (savedCatalogExists && preservedLegacyLines.length) d.line_sizes = preservedLegacyLines
        if (job && !catalogOnly) {
          // The legacy size grid is not editable here. Leaving quantities out tells PUT to retain
          // the saved counts instead of flattening or clearing them from decoration totals.
          delete d.quantities
        } else if (sizeTxt) d.quantities = sizeTxt
        else if (selectedRows.length) d.quantities = `${pieceCount()} pieces`
        else if (lineQtys.length) d.quantities = `${Math.max(...lineQtys)} pieces`
        else delete d.quantities
        try {
          const saved = job ? await api.put(`/api/jobs/${job.id}`, d) : await api.post('/api/jobs', d)
          closeModal()
          toastStockResult(saved, job ? 'Job saved' : `Job ${saved.job_number} created`)
          after?.(saved)
        } catch (e) {
          // "24 S / 60 M" cannot be re-split across two styles, and guessing would put the wrong
          // count against the wrong garment on a real purchase order — so the server refuses, and
          // hands back the per-garment split instead. Its advice ("edit it on the estimate") does
          // not work once the estimate is invoiced, which is the ordinary case, so this is the
          // screen that actually does it rather than a sentence that sends the shop nowhere.
          if (e.data?.code === 'multi_garment_quantities') return splitForm(job, e.data.lines || [], d, after)
          toast(e.message, true)
        }
      })
    },
  })
}

/**
 * Correct the size split per garment, on the job.
 *
 * The only route into an order that is already invoiced and part-paid: the estimate refuses
 * (invoiced), the invoice edits nothing but a due date, and voiding refuses to walk over recorded
 * cash. This edits what actually gets printed and bought.
 */
export function sizeSplitLine(line, style, sizes) {
  // Only style text and the grid change in the split editor. Keeping the rest of the saved line is
  // what preserves catalog snapshots, distributor SKUs, decoration rates and stock line identity.
  return { ...line, description: style, garment: style, sizes }
}

function splitForm(job, lines, rest, after) {
  // Every size any garment on the job uses, so a shop can move pieces BETWEEN sizes, plus the
  // standard run of sizes so it can add one that was not quoted.
  // Union of every size actually on a line (sizeKeys keeps ones SIZES has never heard of) plus
  // the everyday columns, so a 6XL or a tall never vanishes from the grid it is counted in.
  const onLines = [...new Set(lines.flatMap((l) => sizeKeys(l.sizes)))]
  const cols = [...SIZES.filter((s) => onLines.includes(s) || ['S', 'M', 'L', 'XL', '2XL'].includes(s)),
    ...onLines.filter((s) => !SIZES.includes(s))]
  // The garment is an INPUT, not a caption. This is the only screen that can post a corrected
  // line, and on a two-garment job it is the only place the exact style can be named — which is
  // what the purchase order spends money on. A quote line says "Tee" because it was written for a
  // customer to read; the distributor needs "Gildan 5000".
  const rowOf = (l, i) => `<tr><td style="padding:4px 8px"><input class="input" data-garment="${i}"
        value="${esc(l.garment || l.description || '')}" placeholder="Gildan 5000 Heavy Cotton"
        style="width:190px;padding:5px;font-size:12.5px"></td>
      ${cols.map((sz) => `<td style="padding:4px"><input class="input" data-line="${i}" data-size="${esc(sz)}" type="number" min="0" step="1"
        style="width:64px;padding:5px;text-align:center" value="${Number(l.sizes?.[sz]) > 0 ? Number(l.sizes[sz]) : ''}"></td>`).join('')}</tr>`
  modal({
    title: `Size split — ${job?.job_number || 'job'}`,
    body: `<div class="dim" style="font-size:12.5px;margin-bottom:9px">
        This order covers ${lines.length} garments, so one combined grid cannot say which pieces belong to which style.
        Set each garment's own counts — this is what the purchase order buys and what the work ticket prints.</div>
      <div style="overflow:auto"><table style="width:100%;border-collapse:collapse">
        <thead><tr><th style="text-align:left;padding:6px 8px;font-size:11.5px" class="dim">Garment</th>
          ${cols.map((sz) => `<th class="dim" style="padding:6px 4px;font-size:11.5px">${esc(sz)}</th>`).join('')}</tr></thead>
        <tbody>${lines.map(rowOf).join('')}</tbody></table></div>
      <div class="dim" style="font-size:12px;margin-top:9px" id="split-total"></div>`,
    footer: `<button class="btn ghost" data-close>Cancel</button><button class="btn" id="split-save">Save split</button>`,
    onMount: (bg) => {
      const read = () => lines.map((l, i) => {
        const style = $(`[data-garment="${i}"]`, bg)?.value?.trim() || l.garment || l.description || ''
        return sizeSplitLine(l, style, Object.fromEntries($$(`[data-line="${i}"]`, bg)
          .map((inp) => [inp.dataset.size, Math.trunc(Number(inp.value) || 0)])
          .filter(([, n]) => n > 0)))
      })
      const total = () => read().reduce((t, l) => t + Object.values(l.sizes).reduce((a, n) => a + n, 0), 0)
      const paint = () => { $('#split-total', bg).textContent = `${total()} pieces across ${lines.length} garments` }
      $$('input[data-line]', bg).forEach((inp) => inp.addEventListener('input', paint))
      paint()
      $('#split-save', bg).onclick = async () => {
        const line_sizes = read()
        if (!total()) return toast('Every garment came to zero pieces — a job has to make something', true)
        try {
          // `rest` carries the rest of the job form (title, due date, notes) so the edit that
          // provoked this is not lost; `quantities` is dropped because the split replaces it.
          const { quantities, ...keep } = rest || {}
          const saved = await api.put(`/api/jobs/${job.id}`, { ...keep, line_sizes })
          closeModal()
          toastStockResult(saved, 'Size split saved')
          after?.(saved)
        } catch (e) { toast(e.message, true) }
      }
    },
  })
}

/* ---------- job detail ---------- */

/**
 * What a shop can say about a proof version, in the order the work happens.
 *
 * The three middle values are the customer's answer: draft (not asked yet), sent (asked, waiting),
 * approved, rejected. `superseded` is not a choice — it is what a replaced version already is, and
 * the server refuses to decide one, so it is only ever shown as the current value for an older
 * version. `decided` mirrors the /decide guard so the select cannot offer a change the server will
 * refuse: once a version is approved or rejected, that IS the record of what the customer said, and
 * changing it would re-fire art.approved (and the "proof approved → email them" automation with it).
 */
const ART_STATUSES = [
  ['draft', 'Not sent'],
  ['sent', 'Sent — waiting'],
  ['approved', 'Approved'],
  ['rejected', 'Changes requested'],
  ['superseded', 'Replaced'],
]
const ART_DECIDED = ['approved', 'rejected']

const artStatusOptions = (current, locked) => ART_STATUSES.map(([k, l]) => {
  // A decided version keeps its own value selectable so the control still displays it, but every
  // other choice is disabled — the select reads as a record, not a menu.
  const other = locked && ART_DECIDED.includes(current) && k !== current
  // No stray spaces around the attributes: a select's markup is read by the gate and by tests, and
  // `<option value="x" selected >` is hard to match on.
  return `<option value="${k}"${k === current ? ' selected' : ''}${other ? ' disabled' : ''}>${esc(l)}</option>`
}).join('')

export async function jobDetailView(id) {
  const canManagePay = window.__me?.can_manage !== false
  const nav = routeToken()
  /* Profit and margin are the owner's numbers. Asking for them at all when the caller cannot have
   * them would put a 403 in the console on every job page a press operator opens; the server would
   * refuse the request, not the panel. So the fetch itself is conditional, and the panel inherits
   * `roi === null`. */
  const [j, roi] = await Promise.all([
    api.get(`/api/jobs/${id}`),
    canManagePay ? api.get(`/api/roi/${id}`).catch(() => null) : null,
  ])
  if (!routeIsCurrent(nav)) return
  const STAGES = [['new', 'New'], ['art_approval', 'Art Approval'], ['prepress', 'Prepress'], ['production', 'Production'], ['qc', 'QC'], ['shipping', 'Shipping'], ['complete', 'Complete']]
  const grid = (() => { try { return JSON.parse(j.sizes || '{}') } catch { return {} } })()
  const sizes = sizeKeys(grid).map((s) => [s, grid[s]])
  const gridTotal = sizes.reduce((s, [, n]) => s + Number(n || 0), 0)
  // A flat catalog job has no grid to total. Use the same decoration/line rule as the board and
  // capacity rather than displaying zero or adding several decorations together.
  const total = jobPieces({ ...j, sizes: grid, line_sizes: j.line_sizes || JSON.stringify(j.lines || []) })
  const flatLines = (Array.isArray(j.lines) ? j.lines : []).filter((line) => line && sizeTotal(line.sizes || {}) === 0 && lineQty(line) > 0)
  const noSizeBreakdown = total > 0 && sizes.length === 0 && flatLines.length > 0
  /* Quantity, however this job happens to express it.
   *
   * The piece count existed on this page only as the heading of the size breakdown, and that block
   * is gated on `sizes` — the parsed size grid. Only garment work has one. A 20-piece vinyl job, or
   * a wide-format job quoted as "2 in / 12 in / 4 in", leaves `sizes` as '{}' and keeps its number
   * in the free-text `quantities` field, so those jobs showed no quantity anywhere on the one page
   * you open to check it. Five of the twelve jobs in a working shop looked like that.
   *
   * Order matters: the grid is the better answer when it exists, because it is real per-size data
   * rather than a typed string. `quantities` is the fallback, not a second figure. */
  const qtyText = String(j.quantities || '').trim()
  const quantity = total > 0 ? `${total} pieces${gridTotal > 0 && flatLines.length ? ' · some lines have no size breakdown' : ''}` : (qtyText || null)
  // Every decoration on the job, with its subtype and its own piece count. A job that runs 300
  // fronts and 60 left chests has to say so on the one page the shop opens to check it.
  const decoSummary = decorationSummary({
    decoration: j.decoration, decoration_subtype: j.decoration_subtype, decoration_size: j.decoration_size,
    decoration_qty: j.decoration_qty, decorations: j.decorations, pieces: total || gridTotal,
  })
  // Screens/inks recorded on jobs that were separated before that tool was removed. Read-only:
  // the data still feeds capacity and costing, so it stays visible rather than silently vanishing.
  const sep = (() => { try { return j.separation ? JSON.parse(j.separation) : null } catch { return null } })()

  // Explain the due date rather than just showing it. A projected date that's later than
  // what the customer was promised is the single most useful thing on this page.
  const sc = j.schedule || {}
  const slip = sc.slip || 0
  const sched = !sc.gated ? `<div class="schednote"><span class="dim">Fixed due date — not gated on art approval.</span></div>`
    : sc.projected ? `<div class="schednote ${slip > 0 ? 'risk' : ''}">
        <div><strong>${j.turnaround_days} working days from art approval</strong></div>
        <div class="dim">Proof isn't approved yet. Approve today and it lands <strong style="color:var(--amber)">${fmtDate(sc.due)}</strong>${slip > 0
          ? ` — <span style="color:var(--red)">${slip} working day${slip === 1 ? '' : 's'} past the promised ${fmtDate(j.due_date)}</span>` : ''}.</div>
      </div>`
    : !sc.approvedOn
      // A job moved past art approval with no proof on it: there is no approval and no date, and
      // this used to read "Art approved —" beside "0 versions".
      ? `<div class="schednote"><div><strong>No approved proof on this job</strong></div>
        <div class="dim">${j.art?.length ? 'The proof has not been approved yet.' : 'No proof has been uploaded.'} ${sc.due ? `Due ${fmtDate(sc.due)}.` : ''}</div></div>`
      : `<div class="schednote ok"><div><strong>Art approved ${fmtDate(sc.approvedOn)}</strong></div>
        <div class="dim">${j.turnaround_days} working days from approval → due ${fmtDate(sc.due)}.</div></div>`

  setPage(j.title, `<a class="btn ghost" href="#/production/jobs/${id}">Production tasks</a>${window.__me?.can_manage===false?'':`<a class="btn ghost" href="#/costing/jobs/${id}">Job margin</a>`}<button class="btn ghost" id="report-damage">Report damage</button><button class="btn ghost job-edit" id="edit">Edit</button><button class="btn" id="upload-btn">+ Upload art</button>`,
    `<a href="#/board">Board</a> /`)

  $('#view').innerHTML = `<div class="cols">
    <div class="stack">
      <div class="card"><div class="card-b">
        <div class="row" style="margin-bottom:14px">
          <div><div class="mono">${esc(j.job_number)}</div>
            <div style="font-size:19px;font-weight:700;letter-spacing:-.3px;margin:2px 0 4px">${esc(j.title)}</div>
            <a class="muted" href="#/contacts/${j.contact_id}" style="font-size:13px">${esc(j.contact_name || '')}${j.company ? ` · ${esc(j.company)}` : ''} →</a></div>
          <div class="sp"></div>
          ${j.rush ? '<span class="pill red">RUSH</span>' : ''}
        </div>
        ${/* Stage and the finish button are the same decision asked two ways — step it along, or end
              it — so they share a row: the select at 70% of it, the button at 25%, the gap between
              them making up the rest. A complete job puts its state and the Reopen there instead.
              The select still goes through PATCH /api/jobs/:id/stage like everything else, so the
              status flip, ship date, timeline row and job.stage automation stay in one place. */ ''}
        <div class="stage-row">
          <div class="field" style="margin:0;min-width:0"><label for="stage">Stage</label>
            <select class="input" id="stage">${STAGES.map(([k, l]) => `<option value="${k}" ${j.stage === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          ${j.stage === 'complete'
            ? `<div class="stage-row-done">
                <span class="bar-done">${icon('check', 'ico ico-inline')} Complete${
                  j.ship_date ? `<span class="bar-done-date"> · ${esc(fmtDate(j.ship_date))}</span>` : ''}</span>
                <button class="btn ghost" type="button" id="job-reopen">Reopen</button></div>`
            : `<button class="btn" type="button" id="job-complete">Mark as complete</button>`}
        </div>
        ${sched}
      </div></div>

      <div class="card"><div class="card-h"><h3>Art & Proofs</h3><div class="spacer"></div>
        <span class="dim" style="font-size:12px">${j.art.length} version${j.art.length === 1 ? '' : 's'}</span><a class="btn ghost sm" href="#/jobs/${id}/mockup">Create mockup</a></div>
        <div class="card-b" id="art-list">
          <div class="drop" id="drop">${canManagePay ? 'Drop a new customer proof here or click to upload — PNG, JPG, WebP, SVG or PDF. A new version requires a new approval. Keep machine files in Prepared production files.' : 'Drop a proof here or click to upload (PNG, JPG, WebP, SVG or PDF)'}</div>
          <input type="file" id="file" hidden accept="image/png,image/jpeg,image/webp,image/svg+xml,application/pdf">
          ${j.art.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;margin-top:14px">
            ${j.art.map((a) => `<div class="card" style="background:var(--panel-2)">
              ${(a.mime || '').startsWith('image/') ? `<img class="art-thumb" src="${esc(a.url || `/uploads/${a.filename}`)}" alt="v${a.version}">`
                : `<div class="art-thumb" style="display:grid;place-items:center;font-size:26px">◈</div>`}
              <div style="padding:10px">
                <div class="row"><strong style="font-size:12.5px">v${a.version}</strong><div class="sp"></div>${a.id===j.art[0]?.id
                  /* The status used to be a read-only pill. Most of this shop's artwork arrives already
                     approved — a mockup on WhatsApp, a "yes, print it" by voice — so the proof never
                     needed to be sent, and the only way to record the approval was a button gated on
                     `status === 'sent'`. The workaround was to email the customer asking for approval
                     they had just given. So the status itself is the control: pick "Approved" and the
                     shop records what the customer said. Every option still goes through /decide, which
                     is the route that moves the job to prepress, restarts the turnaround clock, fires
                     art.approved and logs who did it. 'sent' says "I emailed them" and is the only one
                     that needs a customer address, so it stays the send route. */
                  ? `<label class="sr-only" for="art-status-${a.id}">Status of proof v${a.version}</label>
                     <select class="input" id="art-status-${a.id}" style="width:auto;padding:2px 6px;font-size:12px"
                             data-art-status="${a.id}" data-v="${a.version}" data-now="${esc(a.status)}"
                             title="What the customer has said about this version">${artStatusOptions(a.status, true)}</select>`
                  : pill(a.status)}${a.id!==j.art[0]?.id?'<span class="tag">Superseded</span>':''}</div>
                <div class="dim" style="font-size:11px;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.original_name || '')}</div>
                ${a.notes ? `<div class="muted" style="font-size:11.5px;margin-top:5px;font-style:italic">"${esc(a.notes)}"</div>` : ''}
                <div class="wrap-row" style="margin-top:8px">
                  ${/* A rejected proof was a dead end. The customer clicks "Request changes", and
                        the action row collapsed to Open + Delete: Send was gated on 'draft' and the
                        proof link on 'sent'. Uploading a corrected v2 is the normal path and works
                        — but if the customer rings back to say v1 is fine after all, or the
                        rejection was a mis-click on their phone, there was nothing on any screen
                        that could put it back in front of them. The server has always allowed both;
                        only these two conditions stopped it. */''}
                  ${a.id===j.art[0]?.id && (a.status === 'draft' || a.status === 'rejected') ? `<button class="btn sm" data-send="${a.id}">${a.status === 'rejected' ? 'Send it again' : 'Send for approval'}</button>` : ''}
                  ${a.status !== 'draft' ? `<a class="btn ghost sm" href="${esc(a.share_url)}" target="_blank">Proof link</a>` : ''}
                  <a class="btn ghost sm" href="${esc(a.url || `/uploads/${a.filename}`)}" target="_blank">Open</a>
                  <button class="btn ghost sm" data-delart="${a.id}" data-v="${a.version}" data-st="${a.status}">Delete</button>
                </div>
              </div></div>`).join('')}</div>` : ''}
        </div>
      </div>

      <details id="job-advanced"${store.get('psc-job-advanced') === '1' ? ' open' : ''}>
        <summary class="fold-sum fold-bar">Advanced: production files &amp; technical review</summary>
        <div style="margin-top:var(--sp-5)">
      <section id="art-production" class="card" aria-label="Production files and review"><div class="card-h"><h3>Production files & review</h3></div><div class="card-b" role="status">Loading file review…</div></section>
        </div>
      </details>

      <div class="card"><div class="card-h"><h3>Job Details</h3><div class="spacer"></div>
        <button class="btn ghost sm" id="print-ticket">Work ticket</button></div><div class="card-b">
        <div class="grid2" style="gap:14px">
          ${[['Quantity', quantity], ['Decoration', decoSummary.map((d) => d.label).join(', ') || j.decoration], ['Garment', j.garment], ['Due date', fmtDate(j.due_date)], ['Assigned to', j.assigned_to || '—']]
            .map(([k, v]) => `<div><div class="dim" style="font-size:10px;text-transform:uppercase;letter-spacing:.6px">${k}</div><div>${esc(v || '—')}</div></div>`).join('')}
        </div>
        ${decoSummary.length ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
          <div class="dim" style="font-size:10px;text-transform:uppercase;letter-spacing:.6px;margin-bottom:7px">Decorations on this job</div>
          <table class="tbl stack" style="margin:0">
            <thead><tr><th>Decoration</th><th>Subtype</th><th>Size</th><th class="num">Pieces</th></tr></thead>
            <tbody>${decoSummary.map((d) => `<tr>
              <td data-label="Decoration">${esc(d.decoration)}</td>
              <td data-label="Subtype">${esc(d.subtype || '—')}</td>
              <td data-label="Size">${esc(d.size || '—')}</td>
              <td class="num" data-label="Pieces">${d.qty || `<span class="dim">all ${total || '—'}</span>`}</td>
            </tr>`).join('')}</tbody>
          </table>
        </div>` : ''}
        ${noSizeBreakdown ? `<div class="dim" style="margin-top:12px;font-size:12px">No size breakdown was recorded for this catalog quantity; the total is kept as a flat quantity.</div>` : ''}
        ${sizes.length ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
          <div class="dim" style="font-size:10px;text-transform:uppercase;letter-spacing:.6px;margin-bottom:7px">Size breakdown — ${gridTotal} pieces</div>
          <div class="sizebar">${sizes.map(([s, n]) => `<div class="sizebox"><span>${esc(s)}</span><strong>${n}</strong></div>`).join('')}
            <div class="sizebox tot"><span>TOTAL</span><strong>${gridTotal}</strong></div></div>
          ${flatLines.length ? '<div class="dim" style="font-size:12px;margin-top:7px">Some catalog lines have no size breakdown; their quantities are not invented as sizes.</div>' : ''}
        </div>` : ''}
        ${sep ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
          <div class="dim" style="font-size:10px;text-transform:uppercase;letter-spacing:.6px;margin-bottom:7px">Screens &amp; inks — ${sep.screens} screen${sep.screens === 1 ? '' : 's'} · ${esc(sep.mode === 'process' ? 'sim process' : 'spot color')}</div>
          <div class="wrap-row">${(sep.inks || []).map((ink) => `<span class="inkchip"><span class="sw" style="background:${esc(ink.hex)}"></span>${esc(ink.name)}</span>`).join('')}
            ${sep.dark ? '<span class="inkchip"><span class="sw" style="background:#f5f5f5"></span>underbase</span>' : ''}</div>
        </div>` : ''}
        ${j.notes ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
          <div class="dim" style="font-size:10px;text-transform:uppercase;letter-spacing:.6px;margin-bottom:4px">Notes</div>
          <div class="muted" style="font-size:13px;white-space:pre-wrap">${esc(j.notes)}</div></div>` : ''}
      </div></div>
    </div>

    <div class="stack">
      ${j.pricing?.lines?.length ? `<div class="card" id="product-pricing-card"><div class="card-h"><h3>Product pricing</h3><div class="spacer"></div><span class="pill">saved on this job</span></div><div class="card-b">
        <p class="dim" style="font-size:12px">Product/garment charges and decoration are snapshotted here. Later catalog edits do not change this job.</p>
        ${j.pricing.lines.map((line) => `<div class="row" style="gap:9px;align-items:center;border-top:1px solid var(--line);padding:8px 0">
          ${(line.product_snapshot?.mockup_picture || line.mockup_picture) ? `<img src="/uploads/${encodeURIComponent(line.product_snapshot?.mockup_picture || line.mockup_picture)}" alt="Product mockup" style="width:44px;height:44px;object-fit:contain">` : ''}
          <div style="flex:1"><strong>${esc(line.product_snapshot?.name || line.product_name || line.description || line.garment || 'Product')}</strong><div class="dim" style="font-size:12px">${line.quantity || 0} pcs · product ${money(line.decoration_pricing?.garment_price ?? line.unit_price ?? line.product_price ?? 0)}/pc${line.decoration_pricing ? ' + decoration locations' : ` + decoration ${money(line.decoration_price || 0)}/pc${line.decoration_flat ? ` + ${money(line.decoration_flat)} flat` : ''}`}</div></div>
          <strong>${money(line.amount)}</strong></div>`).join('')}
        <div class="row" style="justify-content:space-between;border-top:1px solid var(--line);padding-top:9px"><span>Estimated before tax</span><strong>${money(j.pricing.total)}</strong></div>
      </div></div>` : ''}

      ${j.invoice_number || (j.money_editable && j.contact_id) ? (() => {
        /* Money, as the counter asks it.
         *
         * The invoice screen could already record a payment, but the job page — the screen a shop
         * actually has open while the customer is in front of them — showed a balance and offered
         * no way to settle it. "Paid fully, partly or not at all" is one question with three
         * answers, so it is one control.
         *
         * Managers and owners only, decided by the server (`money_editable`), not by the client
         * guessing a role. Staff keep the card's state — paid, part, unpaid — because the floor
         * needs to know what can leave the building; they lose the amounts, the per-payment history
         * and every button. */
        const editable = j.money_editable === true
        const due = Number(j.amount_due) || 0
        const paid = Number(j.amount_paid) || 0
        const bal = Math.round((due - paid) * 100) / 100
        // Derived, never stored: the invoice's own amount_paid is the single source of truth, which
        // is what stops this card disagreeing with the invoice it links to.
        /* Staff do not receive the amounts, so they cannot derive the state — and deriving it from
         * zeroes read every part-paid invoice as 'unpaid', which is a worse answer than no answer:
         * the floor would release goods that have not been paid for. The server sends
         * `invoice_status`, an effective status with no money in it, and that is what they get. */
        const state = editable
          ? (paid <= 0.005 ? 'unpaid' : bal <= 0.005 ? 'paid' : 'partial')
          : (['paid', 'partial', 'unpaid', 'overdue', 'void'].includes(j.invoice_status) ? j.invoice_status : 'unpaid')
        const pays = j.payments || []

        // No invoice yet: unbilled work. This is the only way a job booked straight onto the board
        // can be billed at all — the estimate-conversion route has nothing to convert.
        if (!j.invoice_number) {
          return `<div class="card" id="money-card"><div class="card-h"><h3>Money</h3></div><div class="card-b">
            <p class="dim" style="font-size:12.5px;line-height:1.55;margin-bottom:11px">Not invoiced. This job was booked without an estimate, so there is nothing to convert — raise the invoice here.</p>
            <button class="btn sm" type="button" data-make-invoice style="width:100%">Create invoice</button>
          </div></div>`
        }

        if (!editable) {
          return `<div class="card" id="money-card"><div class="card-h"><h3>Money</h3></div><div class="card-b">
            <div class="row" style="justify-content:space-between;margin-bottom:7px">
              <a href="#/invoices/${j.invoice_id}" class="mono" style="color:var(--accent)">${esc(j.invoice_number)} →</a>${pill(state === 'partial' ? 'partial' : state)}</div>
            <p class="dim" style="font-size:12px;margin:0">Amounts are visible to a manager or the owner.</p>
          </div></div>`
        }

        return `<div class="card" id="money-card"><div class="card-h"><h3>Money</h3><div class="spacer"></div>
          <a href="#/invoices/${j.invoice_id}" class="dim" style="font-size:12px">invoice</a></div><div class="card-b">
        <div class="row" style="justify-content:space-between;margin-bottom:7px">
          <a href="#/invoices/${j.invoice_id}" class="mono" style="color:var(--accent)">${esc(j.invoice_number)} →</a>${pill(state === 'partial' ? 'partial' : state)}</div>
        <div class="row" style="justify-content:space-between"><span class="dim" style="font-size:12.5px">Total</span>
          <span class="row" style="gap:8px;align-items:baseline"><strong>${money(due)}</strong>
            <button class="btn ghost sm" type="button" data-edit-total title="Change the invoice total" aria-label="Change the invoice total">edit</button></span></div>
        <div class="row" style="justify-content:space-between"><span class="dim" style="font-size:12.5px">Paid</span><strong>${money(paid)}</strong></div>
        <div class="row" style="justify-content:space-between"><span class="dim" style="font-size:12.5px">Balance</span>
          <strong style="color:${bal > 0 ? 'var(--amber)' : 'var(--accent)'}">${money(bal)}</strong></div>
        <div class="row" style="gap:7px;margin-top:11px;flex-wrap:wrap">
          <button class="btn sm" type="button" data-pay-set="paid"${state === 'paid' ? ' disabled' : ''}>Paid in full</button>
          <button class="btn ghost sm" type="button" data-pay-set="partial">Part payment</button>
          <button class="btn ghost sm" type="button" data-pay-set="unpaid"${state === 'unpaid' ? ' disabled' : ''}>Not paid</button>
        </div>
        ${pays.length ? `<div style="margin-top:13px;border-top:1px solid var(--line);padding-top:10px">
          <div class="dim" style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;font-weight:700;margin-bottom:6px">Payments</div>
          ${pays.map((p) => `<div class="row" style="justify-content:space-between;align-items:baseline;gap:8px;padding:3px 0">
            <span style="font-size:12px">${money(p.amount)} <span class="dim">${esc(p.method || '')}${p.note ? ` · ${esc(String(p.note).slice(0, 40))}` : ''}</span></span>
            <span class="row" style="gap:6px;align-items:baseline">
              <span class="dim" style="font-size:11px">${fmtDate(p.paid_at || p.created_at)}</span>
              ${canManagePay ? `<button class="btn ghost sm" type="button" data-pay-del="${p.id}" title="Remove this payment" aria-label="Remove payment of ${money(p.amount)}">✕</button>` : ''}
            </span></div>`).join('')}
        </div>` : ''}
        ${j.estimate_number ? `<a href="#/estimates/${j.estimate_id}" class="dim" style="font-size:12px;display:block;margin-top:9px">From ${esc(j.estimate_number)} →</a>` : ''}
      </div></div>`
      })() : ''}

      ${canManagePay && roi && roi.revenue ? (() => {
        const vc = { good: 'var(--accent)', warn: 'var(--amber)', bad: 'var(--red)' }[roi.verdict.level] || 'var(--txt-2)'
        const row = (k, v, sub) => `<div class="row" style="justify-content:space-between;margin-bottom:6px"><span class="dim" style="font-size:12.5px">${k}${sub ? ` <span style="opacity:.6">${sub}</span>` : ''}</span><span>${v}</span></div>`
        return `<div class="card"><div class="card-h"><h3>Profitability</h3><div class="spacer"></div>
          <span class="pill" style="background:${vc}22;color:${vc}">${esc(roi.verdict.label)}</span></div>
          <div class="card-b">
            <div class="row" style="align-items:baseline;gap:10px;margin-bottom:12px">
              <div style="font-size:26px;font-weight:800;letter-spacing:-.5px;color:${vc}">${money(roi.profit)}</div>
              <div class="dim" style="font-size:13px">profit · <strong style="color:${vc}">${roi.margin}%</strong> margin</div>
            </div>
            ${row('Revenue', money(roi.revenue))}
            ${row('Blanks', '−' + money(roi.breakdown.garment), ({ live: 'live distributor cost', yours: 'your price', catalog: 'catalog estimate', approximate: 'approximate — blank not in your catalog', default: 'estimated — blank not in your catalog' })[roi.blank_basis] || (roi.blank_matched ? 'catalog estimate' : 'estimated'))}
            ${row('Labor', '−' + money(roi.breakdown.labor), 'real press time')}
            ${roi.breakdown.screens ? row('Screens', '−' + money(roi.breakdown.screens)) : ''}
            <div style="border-top:1px solid var(--line);margin:8px 0 8px"></div>
            ${row('<strong>Profit</strong>', `<strong style="color:${vc}">${money(roi.profit)}</strong>`)}
            ${roi.value_per_hour ? `<div class="dim" style="font-size:11.5px;margin-top:8px">Earns <strong style="color:var(--txt-2)">${money(roi.value_per_hour)}/productive hour</strong> on the press.</div>` : ''}
            <a class="btn ghost sm" href="#/roi" style="margin-top:12px;width:100%">See all jobs →</a>
          </div></div>`
      })() : ''}

      ${/* Buying is a manager's job, so the server refuses staff this order too. Staff see what
            has arrived in Blanks & Receiving below, and count it on Production tasks. */ ''}
      ${canManagePay ? `<div class="card"><div class="card-h"><h3>Blank garments</h3></div>
        <div class="card-b">
          <div class="stack" style="gap:8px">
            <button class="btn ghost sm" id="po-order" style="width:100%">Review purchase order</button>
            <a class="dim" href="/api/jobs/${id}/po?download=1" style="font-size:12px;text-align:center">Download the order as a data file (JSON)</a>
          </div>
        </div></div>` : ''}

      <div class="card" id="po-recv-card" style="display:none"><div class="card-h"><h3>Blanks &amp; Receiving</h3></div>
        <div class="card-b" id="po-recv-body"></div></div>

      <div id="job-damage"></div>

      <div class="card"><div class="card-h"><h3>History</h3></div><div class="card-b">
        ${j.activities.length ? `<div class="tl">${j.activities.map((a) => `<div class="tl-i ${a.type === 'stage' ? 'gray' : ''}">
          <div class="tx">${esc(a.description)}</div><div class="dt">${relTime(a.created_at)}</div></div>`).join('')}</div>`
          : '<div class="dim">No history yet.</div>'}
      </div></div>

      <div class="card"><div class="card-b"><button class="btn danger sm" id="del" style="width:100%">Delete job</button></div></div>
    </div>
  </div>`

  /* ---------- Money: record, correct, remove ----------
   * "Paid fully, partly or not at all" is one question, so these three buttons share one dialog
   * rather than three separate flows. The dialog always posts to the invoice routes that already
   * exist — the over-payment guard, the duplicate-payment question, the void refusal and the
   * QuickBooks/automation side effects all live there, and re-implementing any of them here would
   * be a second source of truth for money. */
  const due = () => Math.round(((Number(j.amount_due) || 0) - (Number(j.amount_paid) || 0)) * 100) / 100
  const payDialog = (mode) => {
    const bal = due()
    const prefill = mode === 'paid' ? Math.max(0, bal) : mode === 'partial' ? '' : 0
    modal({
      title: mode === 'partial' ? 'Record a part payment' : mode === 'unpaid' ? 'Mark as not paid' : 'Record full payment',
      body: mode === 'unpaid'
        ? `<p class="muted" style="line-height:1.6;font-size:13px">Use this when money recorded against ${esc(j.invoice_number)} was entered by mistake — the customer has not actually paid.</p>
           <p class="muted" style="font-size:12.5px">${money(Number(j.amount_paid) || 0)} is currently recorded as paid. Removing it clears the balance back to ${money(Number(j.amount_due) || 0)}.</p>
           ${(j.payments || []).length ? `<div class="card-b dim" style="font-size:12px;padding:0;margin-top:8px">${(j.payments || []).map((p) => `<div>${money(p.amount)} · ${esc(p.method || 'other')} · ${fmtDate(p.paid_at || p.created_at)}</div>`).join('')}</div>` : '<p class="muted" style="font-size:12.5px">No payments are recorded, so the invoice already reads as unpaid.</p>'}`
        : `<div class="field"><label for="pay-amount">Amount (${esc(shopSymbol())})</label>
             <input class="input" id="pay-amount" name="amount" type="number" inputmode="decimal" step="0.01" value="${prefill === '' ? '' : prefill.toFixed(2)}"></div>
           <div class="field"><label>Method</label><select class="input" name="method">
             ${[['card', 'Card'], ['check', 'Check'], ['cash', 'Cash'], ['qr', 'QR'], ['ach', 'Bank transfer (ACH)'], ['other', 'Other']].map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
           <div class="field"><label>Note</label><input class="input" name="note" placeholder="Check #1042, deposit, etc."></div>
           <p class="muted" style="font-size:12.5px">Balance due is ${money(bal)}. A smaller amount is fine; the job then shows as partly paid.</p>
           <p id="pay-dup" role="alert" hidden style="font-size:12px;color:var(--amber);margin-top:8px"></p>`,
      footer: `<button class="btn ghost" data-close>Cancel</button>${mode === 'unpaid'
        ? (canManagePay && (j.payments || []).length ? `<button class="btn danger" id="go">Remove the payments</button>` : '<button class="btn" disabled>Nothing to remove</button>')
        : '<button class="btn" id="go">Record payment</button>'}`,
      onMount: (bg) => {
        const go = $('#go', bg)
        if (!go) return
        // Same in-flight guard as the invoice screen: this dialog can post a partial payment, which
        // the server's over-payment check does not catch if it is doubled.
        let confirmDuplicate = false
        go.onclick = async () => {
          go.disabled = true; go.textContent = mode === 'unpaid' ? 'Removing…' : 'Recording…'
          try {
            if (mode === 'unpaid') {
              for (const p of (j.payments || [])) await api.del(`/api/payments/${p.id}`)
              closeModal(); toast('Payments removed'); jobDetailView(id); return
            }
            await api.post(`/api/invoices/${j.invoice_id}/payments`, { ...formData(bg), ...(confirmDuplicate ? { confirm: true } : {}) })
            closeModal(); toast('Payment recorded'); jobDetailView(id)
          } catch (e) {
            go.disabled = false
            go.textContent = mode === 'unpaid' ? 'Remove the payments' : 'Record payment'
            if (e.data?.code === 'duplicate_payment' && !confirmDuplicate) {
              confirmDuplicate = true
              const d = $('#pay-dup', bg); if (d) { d.textContent = `${e.message} Press again to record it anyway.`; d.hidden = false }
              go.textContent = 'Record it anyway'
              return
            }
            toast(e.message, true)
          }
        }
      },
    })
  }
  /* Change the invoice total. Sent through PUT /api/invoices/:id, which already owns the amount
   * and refuses to drop below what has been paid — that refusal is shown rather than pre-empted, so
   * the shop learns the rule instead of finding the button mysteriously failing. */
  const totalBtn = $('#money-card [data-edit-total]')
  if (totalBtn) totalBtn.onclick = () => {
    const current = (Number(j.amount_due) || 0).toFixed(2)
    modal({
      title: 'Change the invoice total',
      body: `<div class="field"><label for="tot">Total (${esc(shopSymbol())})</label>
          <input class="input" id="tot" type="number" inputmode="decimal" step="0.01" value="${current}"></div>
        <p class="muted" style="font-size:12.5px">This changes what ${esc(j.invoice_number)} asks for. ${(Number(j.amount_paid) || 0) > 0
          ? `${money(j.amount_paid)} has already been paid, so the total cannot go below that.`
          : 'No payment has been recorded yet.'}</p>`,
      footer: '<button class="btn ghost" data-close>Cancel</button><button class="btn" id="go">Save total</button>',
      onMount: (bg) => {
        const go = $('#go', bg)
        go.onclick = async () => {
          const raw = $('#tot', bg).value
          if (String(raw).trim() === '') { toast('Enter a total', true); return }
          go.disabled = true; go.textContent = 'Saving…'
          try {
            await api.req('PUT', `/api/invoices/${j.invoice_id}`, { amount_due: raw })
            closeModal(); toast('Total updated'); jobDetailView(id)
          } catch (e) { go.disabled = false; go.textContent = 'Save total'; toast(e.message, true) }
        }
      },
    })
  }

  /* Raise an invoice for a job that never had an estimate. The only route to a bill used to be
   * converting an estimate, which left work booked straight onto the board unbillable. */
  const invBtn = $('#money-card [data-make-invoice]')
  if (invBtn) invBtn.onclick = () => modal({
    title: 'Create an invoice',
    body: `<div class="field"><label for="inv-amt">Amount (${esc(shopSymbol())})</label>
        <input class="input" id="inv-amt" type="number" inputmode="decimal" step="0.01" value="${j.pricing?.total > 0 ? esc(j.pricing.total) : ''}" placeholder="0.00"></div>
      <div class="field"><label for="inv-due">Payment due (optional)</label>
        <input class="input" id="inv-due" type="date">${quickDates('inv-due')}</div>
      <p class="muted" style="font-size:12.5px">No estimate is created behind it — the invoice stands on its own.${j.pricing?.total > 0 ? ' The saved product + decoration total is prefilled; you can adjust it.' : ''} Leave the date blank to use the customer's usual terms.</p>`,
    footer: '<button class="btn ghost" data-close>Cancel</button><button class="btn" id="go">Create invoice</button>',
    onMount: (bg) => {
      const go = $('#go', bg)
      go.onclick = async () => {
        const amt = $('#inv-amt', bg).value
        if (String(amt).trim() === '') { toast('Enter an amount', true); return }
        go.disabled = true; go.textContent = 'Creating…'
        try {
          const r = await api.post(`/api/jobs/${id}/invoice`, { amount: amt, due_date: $('#inv-due', bg).value || undefined })
          closeModal()
          toast(r?.relinked ? 'Linked the existing invoice' : `Created ${r?.invoice_number || 'the invoice'}`)
          jobDetailView(id)
        } catch (e) { go.disabled = false; go.textContent = 'Create invoice'; toast(e.message, true) }
      }
    },
  })

  $$('#money-card [data-pay-set]').forEach((b) => { b.onclick = () => payDialog(b.dataset.paySet) })
  $$('#money-card [data-pay-del]').forEach((b) => {
    b.onclick = async () => {
      const r = await api.del(`/api/payments/${b.dataset.payDel}`).catch((e) => { toast(e.message, true); return null })
      if (r) { toast('Payment removed'); jobDetailView(id) }
    }
  })

  mountArtProduction($('#art-production'), id, j)
  // Remembered per browser: a shop that works from these files keeps them open; most never open them.
  $('#job-advanced')?.addEventListener('toggle', (ev) => store.set('psc-job-advanced', ev.target.open ? '1' : '0'))
  $('#po-order')?.addEventListener('click', () => openPO(id, j.job_number))
  const damageSaved = () => { if (location.hash.startsWith(`#/jobs/${id}`)) jobDetailView(id) }
  $('#report-damage').onclick = () => reportDamage({ jobId: id, onSaved: damageSaved })
  mountJobDamage($('#job-damage'), id, damageSaved)
  loadReceiving(id)
  $('#print-ticket').onclick = () => window.open(j.ticket_url || `/p/ticket/${id}`, '_blank')
  // Two moves a shop regrets: onto the press with nothing the customer signed off, and closed out
  // with money still owed. Both are allowed — a phone approval or a net-30 account is ordinary —
  // but neither should happen by a slip of the dropdown. Asked once, and "anyway" is one click.
  const stageGuard = (stage) => {
    const order = STAGES.map(([k]) => k), was = order.indexOf(j.stage), to = order.indexOf(stage)
    const approved = (j.art || []).some((a) => a.status === 'approved') || !!sc.approvedOn
    const owed = j.invoice_id ? Math.round(((Number(j.amount_due) || 0) - (Number(j.amount_paid) || 0)) * 100) / 100 : 0
    if (to >= order.indexOf('production') && was < order.indexOf('production') && !approved)
      return ['No approved proof yet', (j.art || []).length
        ? 'The customer has not approved the proof on this job. If they approved on WhatsApp, by phone or by replying to the email, set the proof status to Approved first so it is on record. Move it to the press anyway?'
        : 'Nothing has been uploaded for the customer to approve. Move it to the press anyway?', 'Move it anyway']
    if (stage === 'complete' && j.stage !== 'complete' && owed > 0)
      return ['This job is not paid yet', `${money(owed)} is still owed on its invoice. Mark the job complete anyway? The invoice stays open either way.`, 'Mark complete']
    return null
  }
  // The select has ALREADY moved before this runs, so a failure here is worse than a silent
  // no-op: the screen shows a stage the server never took, for the rest of the session. The
  // re-render is outside the catch on purpose — it is what puts the select back to the truth.
  $('#stage').onchange = (e) => {
    const stage = e.target.value
    const move = async () => {
      try { const result = await api.patch(`/api/jobs/${id}/stage`, { stage }); toastStockResult(result, 'Stage updated') }
      catch (err) { toast(err.message, true) }
      jobDetailView(id)
    }
    const ask = stageGuard(stage)
    if (!ask) return move()
    e.target.value = j.stage // nothing has moved until they answer
    confirmModal(ask[0], ask[1], move, ask[2])
  }
  /* Mark as complete / Reopen, from the page bar.
   *
   * One press, straight through — no confirmation and no pre-flight fetch. Both go through the
   * same PATCH /api/jobs/:id/stage the Stage select uses, so the status flip, the ship-date stamp,
   * the timeline row and the job.stage automation stay in the one place that owns them. The
   * server's guards are unchanged and still decide: a job with pending production tasks or no
   * technical release is refused there, and that refusal is shown as the server worded it. */
  const completeBtn = $('#job-complete')
  if (completeBtn) completeBtn.onclick = async () => {
    completeBtn.disabled = true
    completeBtn.textContent = 'Completing…'
    try {
      const result = await api.patch(`/api/jobs/${id}/stage`, { stage: 'complete' })
      toastStockResult(result, `${j.job_number} marked complete`)
      jobDetailView(id)
    } catch (err) {
      // Never leave a dead "Completing…": say what the guard said and put the button back.
      toast(err.message, true)
      completeBtn.disabled = false
      completeBtn.textContent = 'Mark as complete'
    }
  }
  const reopen = $('#job-reopen')
  if (reopen) reopen.onclick = async () => {
    reopen.disabled = true
    reopen.textContent = 'Reopening…'
    try {
      const result = await api.patch(`/api/jobs/${id}/stage`, { stage: 'production' })
      toastStockResult(result, `${j.job_number} reopened`)
      jobDetailView(id)
    } catch (err) {
      toast(err.message, true)
      reopen.disabled = false
      reopen.textContent = 'Reopen'
    }
  }
  $('#edit').onclick = () => jobForm(j, () => jobDetailView(id))

  const doUpload = async (file) => {
    if (!file) return
    const fd = new FormData()
    fd.append('file', file)
    try {
      await api.post(`/api/jobs/${id}/art`, fd)
      toast(`Uploaded ${file.name}`)
      jobDetailView(id)
    } catch (e) { toast(e.message, true) }
  }
  $('#file').onchange = (e) => doUpload(e.target.files[0])
  $('#upload-btn').onclick = () => $('#file').click()
  const drop = $('#drop')
  drop.onclick = () => $('#file').click()
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over') }
  drop.ondragleave = () => drop.classList.remove('over')
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); doUpload(e.dataTransfer.files[0]) }

  // #art-list is rebuilt on every render; #view is not, so binding there stacked one
  // listener per render and sent the customer a duplicate proof email for each.
  on($('#art-list'), '[data-send]', async (_e, t) => {
    t.disabled = true
    try {
      // Claims delivery only when the server says it delivered. With email off in Settings — or
      // simply not connected — this records that the proof went out and hands over the link.
      const r = await api.post(`/api/art/${t.dataset.send}/send`)
      toastStockResult(r, r?.delivered ? 'Proof emailed to the customer' : 'Marked sent — nothing emailed. Copy the approval link to send it yourself')
      jobDetailView(id)
    } catch (e) { toast(e.message, true); t.disabled = false }
  })
  /* The status control. A shop receives most approvals outside the product — a WhatsApp "yes",
   * a phone call, a reply to the email — and before this the only way to write that down was a
   * button that appeared solely on a proof already marked sent, so the honest response was to
   * email the customer for approval they had just given. Choosing a status here records what was
   * actually said, and every value still goes through the route that carries the consequences.
   *
   * Both actions are keyed on the change, not the control: a select fires change on the same value
   * if the shop merely opens it, and re-deciding is refused by the server anyway — but a no-op that
   * still costs a request and a full repaint is worse than one that never happens. */
  on($('#art-list'), '[data-art-status]', async (_e, t) => {
    const now = t.dataset.now
    const want = t.value
    // Opening the list and closing it on the same value is not a decision. Put it back and stop.
    if (want === now) return
    const v = t.dataset.v
    // NOT `id` — that is the job this page is showing, and shadowing it here would repaint the
    // wrong job (or a 404) after every decision.
    const artId = t.dataset.artStatus
    const restore = () => { t.value = now }
    if (want === 'sent') {
      // "I emailed them": the send route stamps sent_at, queues the mail and moves an
      // approval-gated job to art_approval — the reason it is not just a status write. It also
      // refuses a customer with no email address, because a proof nobody was written to is a job
      // that waits forever; that refusal arrives as the route's own message.
      t.disabled = true
      try {
        const r = await api.post(`/api/art/${artId}/send`)
        toastStockResult(r, r?.delivered ? 'Proof emailed to the customer' : 'Marked sent — nothing emailed. Copy the approval link to send it yourself')
        jobDetailView(id)
      } catch (err) { restore(); t.disabled = false; toast(err.message, true) }
      return
    }
    if (want === 'rejected') {
      // A rejection carries a reason, and the proof page shows it back to the customer as what
      // they asked for. promptModal resolves null on every way out, including Cancel — so an
      // abandoned dialog leaves the proof alone rather than recording a rejection with no note.
      restore()
      const note = await promptModal({
        title: `Record changes requested on v${v}?`,
        label: 'What did the customer ask for?',
        placeholder: 'Back print in the wrong colour…',
        okLabel: 'Record',
        hint: 'This goes on the proof and the job timeline. The job stays where it is and waits for a corrected version.',
      })
      if (note == null) return
      try {
        await api.post(`/api/art/${artId}/decide`, { decision: 'rejected', notes: note, by: window.__me?.name || 'recorded by the shop' })
        toast('Changes requested — recorded')
        jobDetailView(id)
      } catch (err) { toast(err.message, true) }
      return
    }
    if (want === 'approved') {
      restore()
      return confirmModal(`Record approval of v${v}?`,
        'Use this when the customer approved on WhatsApp, by phone or by replying to the email. The job releases to prepress, the turnover starts from now, and the approval is logged against you.',
        async () => {
          try {
            const result = await api.post(`/api/art/${artId}/decide`, { decision: 'approved', by: window.__me?.name || 'recorded by the shop' })
            toastStockResult(result, 'Approval recorded')
            jobDetailView(id)
          } catch (err) { toast(err.message, true) }
        }, 'Record approval')
    }
    // superseded is what a replaced version already is. Nothing to write.
    restore()
    toast('That version was replaced by a newer one — set the status on the current version.', true)
  }, 'change')
  // Taking a proof back off the job. Until this existed there was no way to remove artwork
  // uploaded to the wrong job — the proof page and the raw file both kept serving it to anyone
  // holding the emailed link, and the only route that deleted art refused job art by construction.
  on($('#art-list'), '[data-delart]', (_e, t) => {
    const approved = t.dataset.st === 'approved'
    confirmModal(`Delete proof v${t.dataset.v}?`, approved
      ? 'This version was APPROVED by the customer. Deleting it revokes the link they were sent and removes the file; the approval stays in the job\'s activity log.'
      : 'The link the customer was sent stops working and the file is removed. This cannot be undone.',
      async () => {
        try {
          await api.del(`/api/jobs/${id}/art/${t.dataset.delart}`)
          toast('Proof deleted — the customer\'s link no longer works')
          jobDetailView(id)
        } catch (e) { toast(e.message, true) }
      })
  })
  $('#del').onclick = () => confirmModal('Delete job?', `${j.job_number} and its art versions will be removed.`, async () => {
    await api.del(`/api/jobs/${id}`)
    toast('Job deleted')
    go('/board')
  })
}

/**
 * Review a PO and record an order already confirmed by the supplier. The current catalog
 * does not provide exact orderable size/color identifiers, so this screen never orders goods.
 */
async function openPO(id, jobNumber) {
  let po
  try { po = await api.get(`/api/jobs/${id}/po`) } catch (e) { return toast(e.message, true) }
  const rows = (po.lines || []).map((l) => `<tr>
    <td>${esc(l.sku || l.style || '—')}</td><td>${esc(l.color || '—')}</td><td>${esc(l.size_breakdown === false || l.size == null || l.size === '' ? 'No size breakdown' : l.size)}</td>
    <td class="num">${l.qty}</td><td class="num muted">${l.unit_cost != null ? money(l.unit_cost) : '—'}</td></tr>`).join('')
  const recorded = ['confirmed_manual','confirmed_supplier'].includes(po.placement_state)
  const confirmation = po.purchase_order?.manual_confirmation
  const uncertain = ['unknown','unverified_legacy','submitting'].includes(po.placement_state)
  const warn = (po.warnings || []).length
    ? `<div class="card-b" style="border:1px solid rgba(247,185,85,.4);border-radius:8px;background:rgba(247,185,85,.08);font-size:12px;margin-bottom:12px">⚠ ${po.warnings.map(esc).join('<br>⚠ ')}</div>` : ''
  modal({
    title: `Purchase order — ${esc(jobNumber || po.job || '')}`,
    wide: true,
    body: `${warn}
      <p class="dim" style="font-size:12.5px;margin-bottom:10px">${recorded
        ? `Supplier confirmation recorded${confirmation ? ` by ${esc(confirmation.recorded_by)} — ${esc(confirmation.supplier)}, reference ${esc(confirmation.reference)}` : ` — ${esc(po.purchase_order.order_id)}`}. Nothing new will be ordered.`
        : uncertain ? 'Placement has not been verified in this software. Check the supplier order history first so you do not order the same garments twice. Record the existing supplier confirmation below.'
        : esc(po.submission_note)}</p>
      ${po.purchase_order ? '<p class="dim" style="font-size:12px">These are the quantities on the saved PO. Later edits to the job do not change this record.</p>' : ''}
      <table class="tbl"><thead><tr><th>SKU / Style</th><th>Color</th><th>Size</th><th class="num">Qty</th><th class="num">Cost</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="dim">No orderable lines on this job.</td></tr>'}</tbody></table>
      <div class="row" style="justify-content:space-between;margin-top:12px;font-size:13px">
        <span class="dim">${po.total_units} units${po.color ? ` · ${esc(po.color)}` : ''}</span>
        <strong>${po.est_cost ? money(po.est_cost) + ' est.' : ''}</strong></div>
      ${recorded ? '' : `<div class="grid2" style="margin-top:16px"><div class="field"><label for="po-supplier">Supplier</label><input class="input" id="po-supplier" maxlength="100" value="${esc(po.supplier || '')}" placeholder="Supplier name"></div><div class="field"><label for="po-reference">Supplier order / confirmation reference</label><input class="input" id="po-reference" maxlength="120" placeholder="From the supplier confirmation"></div></div><label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="po-confirmed" style="width:auto"><span>I checked the supplier confirmation and it matches these garments, colors, sizes and quantities.</span></label><p class="dim" style="font-size:12px;margin-top:8px">Recording this acknowledgement does not place an order or receive any garments.</p>`}
      <div id="po-note" class="dim" role="status" style="font-size:12px;margin-top:10px"></div>`,
    footer: `<button class="btn ghost" data-close>Close</button><a class="btn ghost" href="/api/jobs/${id}/po?download=1">Download PO</a>${recorded || !po.lines?.length ? '' : '<button class="btn" id="po-confirm">Record supplier confirmation</button>'}`,
    onMount: (bg) => {
      const btn = $('#po-confirm', bg); if (!btn) return
      btn.onclick = async () => {
        if (!$('#po-confirmed',bg).checked) { $('#po-note',bg).textContent='Check the supplier confirmation and acknowledge the quantities first.'; return }
        btn.disabled = true; btn.textContent = 'Recording…'
        try {
          await api.post(`/api/jobs/${id}/po/manual`, {confirmed:true,supplier:$('#po-supplier',bg).value,reference:$('#po-reference',bg).value,review_key:po.review_key})
          toast('Supplier confirmation recorded'); closeModal(); jobDetailView(id)
        } catch (e) { $('#po-note',bg).textContent=e.message; toast(e.message,true); btn.disabled=false; btn.textContent='Record supplier confirmation' }
      }
    },
  })
}


/* ---------- blanks receiving ---------- */

async function loadReceiving(jobId) {
  const card = document.getElementById('po-recv-card'); if (!card) return
  let data
  try { data = await api.get(`/api/jobs/${jobId}/purchase-orders`) } catch { return }
  const pos = data.purchase_orders || []
  if (!pos.length) { card.style.display = 'none'; return }
  card.style.display = ''
  renderReceiving(jobId, pos)
}

function poStatusPill(po) {
  if (po.placement_state === 'unverified_legacy') return '<span class="pill amber">Placement unverified</span>'
  if (po.placement_state === 'unknown' || po.placement_state === 'submitting') return '<span class="pill amber">Check supplier outcome</span>'
  if (po.status === 'manual_required' || po.status === 'draft') return '<span class="pill amber">Awaiting supplier confirmation</span>'
  const map = { received: 'green', partial: 'amber', submitted: '', placed_manually: '', draft: '' }
  const label = po.status === 'placed_manually' ? 'placed by hand' : po.status
  return `<span class="pill ${map[po.status] || ''}">${esc(label)}</span>`
}

function renderReceiving(jobId, pos) {
  const body = document.getElementById('po-recv-body'); if (!body) return
  // The three buttons here are manager-only on the server; staff count deliveries on Production tasks.
  const staff = window.__me?.can_manage === false
  body.innerHTML = pos.map((po) => {
    const shortLines = po.lines.filter((l) => l.short > 0)
    return `<div class="po-recv" data-po="${po.id}" style="border:1px solid var(--line);border-radius:8px;padding:11px;margin-bottom:10px">
      <div class="row" style="justify-content:space-between;align-items:center">
        <div><strong style="font-size:12.5px">${esc(po.po_number || 'PO')}</strong> ${poStatusPill(po)}</div>
        <div class="dim" style="font-size:12px">${po.received}/${po.ordered} received${po.short > 0 ? ` · <span style="color:var(--amber)">${po.short} short</span>` : ''}</div>
      </div>
      ${shortLines.length ? `<div class="dim" style="font-size:11.5px;margin-top:5px">Short: ${shortLines.map((l) => `${l.short} ${esc(l.size)}`).join(', ')}</div>` : ''}
      ${staff
        ? po.status === 'closed' || po.fully_received ? ''
          : `<a class="btn ghost sm" href="#/production/jobs/${jobId}?receiving=1" style="margin-top:9px">Open receiving</a>`
        : po.status === 'closed'
        // 'closed' was the one state on this card with no button on it, and Short-close sits nine
        // pixels from Receive — so the mis-click is routine, and so is the distributor who ships
        // the "cancelled" balance a week later. Reopening puts the order back in the state it was
        // in before, which is what /receive would have done on its own; the shop just had nothing
        // that reached it.
        ? `<div class="dim" style="font-size:11.5px;margin-top:7px">${icon('check', 'ico ico-inline')} Short-closed — ${po.short} never arrived</div>
           <button class="btn ghost sm" data-reopenpo="${po.id}" style="margin-top:7px">Reopen order</button>`
        : po.fully_received
          // "✓ Fully received" used to be the whole branch, and it was a one-way door. The dialog
          // pre-fills the full outstanding count, so one click books the lot — and then there was
          // no button here to reopen it, short-close 409s `po_fully_received`, re-submit answers
          // already:true, and there is no DELETE. Correcting it is what the server has always
          // supported; this is the control that reaches it.
          ? `<div class="dim" style="font-size:11.5px;margin-top:7px">${icon('check', 'ico ico-inline')} Fully received</div>
             <button class="btn ghost sm" data-recv="${po.id}" style="margin-top:7px">Correct receipt</button>`
          // Short-close is the way out when the distributor cancels the balance. Without it the
          // only way to clear the job was to record blanks as received that never arrived.
          : `<button class="btn ghost sm" data-recv="${po.id}" style="margin-top:9px">Receive blanks</button>
             <button class="btn ghost sm" data-closepo="${po.id}" style="margin-top:9px">Short-close</button>`}
    </div>`
  }).join('')
  body.querySelectorAll('[data-recv]').forEach((b) => {
    b.addEventListener('click', () => { const po = pos.find((x) => String(x.id) === b.dataset.recv); if (po) openReceive(jobId, po) })
  })
  body.querySelectorAll('[data-reopenpo]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (b.disabled) return
      b.disabled = true
      try {
        await api.post(`/api/purchase-orders/${b.dataset.reopenpo}/reopen`, {})
        toast('Order reopened — you can receive the balance or short-close it again')
        jobDetailView(jobId)
      } catch (e) { b.disabled = false; toast(e.message, true) }
    })
  })
  body.querySelectorAll('[data-closepo]').forEach((b) => {
    b.addEventListener('click', () => confirmModal('Short-close this order?',
      'The outstanding pieces are recorded as never arriving. The order stays on the job so the shortage is still visible, and the job can then be closed or deleted.',
      async () => {
        try {
          await api.post(`/api/purchase-orders/${b.dataset.closepo}/close`, {})
          toast('Order short-closed')
          jobDetailView(jobId)
        } catch (e) { toast(e.message, true) }
      }))
  })
}

/** Per-size receiving grid: enter how many of each size actually arrived. */
function openReceive(jobId, po) {
  const rows = po.lines.map((l) => `<tr>
    <td>${esc([l.style, l.color].filter(Boolean).join(' ') || l.sku || '—')}</td>
    <td>${esc(l.size)}</td>
    <td class="num">${l.qty_ordered}</td>
    <td class="num">${l.qty_received}</td>
    <td class="num" style="color:${l.short > 0 ? 'var(--amber)' : 'var(--txt-3)'}">${l.short}</td>
    <td><input class="input" type="number" min="-${l.qty_received}" max="${l.short}" value="${l.short}" data-line="${l.id}" aria-label="Received, ${esc([l.style, l.color].filter(Boolean).join(' ') || l.sku || 'line')} size ${esc(l.size)}" style="width:70px;text-align:right"></td>
  </tr>`).join('')
  modal({
    title: po.fully_received ? `Correct receipt — ${esc(po.po_number || '')}` : `Receive blanks — ${esc(po.po_number || '')}`,
    wide: true,
    body: `<p class="dim" style="font-size:12.5px;margin-bottom:10px">Enter how many of each size actually arrived. Defaults to the outstanding count; lower it when a box comes up short. <strong>To undo a receipt entered by mistake, enter a negative number</strong> — −40 takes 40 back off what is recorded as received.</p>
      <table class="tbl"><thead><tr><th>Blank</th><th>Size</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Short</th><th>Receiving now</th></tr></thead>
        <tbody>${rows}</tbody></table>
      <div id="recv-note" class="dim" style="font-size:12px;margin-top:10px"></div>`,
    footer: `<button class="btn ghost" data-close>Cancel</button><button class="btn" id="recv-save">Receive</button>`,
    onMount: (bg) => {
      const save = $('#recv-save', bg)
      save.onclick = async () => {
        // The PO-submit handler a hundred lines up locks its button for exactly this reason and
        // this one did not, so a double-click sent the delivery twice — and receiving is additive,
        // so the second one quietly closed out a real shortage.
        if (save.disabled) return
        const receipts = [...bg.querySelectorAll('input[data-line]')]
          .map((i) => ({ line_id: Number(i.dataset.line), qty: Number(i.value) || 0 }))
          // `> 0` dropped every correction on the way out, so a negative typed into the box above
          // left as an empty receipts array and the shop got "Enter at least one quantity."
          .filter((r) => r.qty !== 0)
        if (!receipts.length) { $('#recv-note', bg).textContent = 'Enter at least one quantity, or a negative number to take back a receipt.'; return }
        const post = async (confirm) => {
          const updated = await api.post(`/api/purchase-orders/${po.id}/receive`, confirm ? { receipts, confirm: true } : { receipts })
          toast(updated.fully_received ? 'All blanks received' : `Received — ${updated.received}/${updated.ordered}${updated.short ? `, ${updated.short} still short` : ''}`)
          closeModal(); loadReceiving(jobId)
        }
        save.disabled = true
        const label = save.textContent
        save.textContent = 'Receiving…'
        try {
          await post(false)
        } catch (e) {
          // The server refuses an identical receipt inside two minutes rather than silently
          // doubling it. That is a question, not a wall — ask it, and record it if the shop means
          // it. Read the code off the parsed body, the same way the duplicate-payment dialog does.
          if (e.data?.code === 'duplicate_receipt') {
            save.disabled = false; save.textContent = label
            confirmModal('Record this delivery again?', e.message,
              async () => { try { await post(true) } catch (e2) { toast(e2.message, true) } })
            return
          }
          $('#recv-note', bg).textContent = e.message
        } finally {
          if (save.isConnected) { save.disabled = false; save.textContent = label }
        }
      }
    },
  })
}
