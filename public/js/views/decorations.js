import { api, $, esc, money, setPage, toast, onOnce, confirmModal, guardLeave, shopSymbol, announce } from '../core.js'
import { newMethod, newSubtype, newSizeRow } from '../shared/decorations.js'

/**
 * Decorations & pricing — one screen, one idea.
 *
 *   Decoration → subtype → sizes, each with a unit price (and an optional one-time setup fee).
 *
 * "Embroidery" is a decoration. "ABC1" and "ABC2" are its subtypes. ABC1 is sold in 4-inch and
 * 12-inch sizes at $2.50 and $4.00 a piece. That is the whole model, and the screen is a list of
 * those three things with an input on every line — no tabs, no material classification, no rule
 * trees. Everything here is record keeping, so Save is the only commit point and an unsaved change
 * is never lost silently.
 *
 * The stored catalog is the same `decoration_catalog` row every earlier screen wrote, so an
 * existing shop's methods and their (formerly legacy) rules are still there and still validate;
 * this screen simply adds and edits the `subtypes[].sizes` half of it.
 */

let state = null, dirty = false, busy = false
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = '' } })
const $view = () => $('#view')
const val = (v) => esc(v ?? '')
const uid = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v) * 100) / 100 : 0)
/** A list most shops never leave: subtypes are the kinds of job, sizes are how it is sold. */
const NO_SUBTYPES = 'Add a subtype — the kinds of job this decoration covers, such as ABC1 or ABC2.'
const NO_SIZES = 'Add a size and its unit price.'

export async function decorationsView() {
  setPage('Decorations & pricing')
  try {
    state = await api.get('/api/decorations')
    // Which decoration is open is a convenience, not state the server owns: first one by default.
    if (!state.methods.some((m) => m.id === state.open)) state.open = null
    dirty = false
    render()
    bind()
  } catch (e) {
    $view().innerHTML = `<div class="card"><div class="card-b"><h2>Could not load decorations</h2><p class="dim">${val(e.message)}</p><button class="btn sm" id="dc-reload">Try again</button></div></div>`
    bind()
  }
}

/* ── rendering ────────────────────────────────────────────────────────────── */

const sizeRow = (subId, row, i) => `<div class="dc-size-row">
  <div class="field"><label>Size</label>
    <input class="input" data-size-field="name" data-sub="${val(subId)}" data-i="${i}" value="${val(row.name)}" placeholder="4 inch" maxlength="40" aria-label="Size ${i + 1} name"></div>
  <div class="field"><label>Unit price (${val(shopSymbol())})</label>
    <input class="input" type="number" min="0" step="0.01" inputmode="decimal" data-size-field="price" data-sub="${val(subId)}" data-i="${i}" value="${row.price === 0 ? '' : val(row.price)}" placeholder="0.00" aria-label="Size ${i + 1} unit price"></div>
  <div class="field"><label>Setup, once (${val(shopSymbol())}) <span class="dim dc-optional">optional</span></label>
    <input class="input" type="number" min="0" step="0.01" inputmode="decimal" data-size-field="setup" data-sub="${val(subId)}" data-i="${i}" value="${row.setup == null ? '' : val(row.setup)}" placeholder="—" aria-label="Size ${i + 1} one-time setup fee"></div>
  <button type="button" class="btn ghost sm dc-icon-btn" data-size-remove="${val(subId)}:${i}" aria-label="Remove size ${i + 1}" title="Remove this size">&times;</button>
</div>`

const subtypeCard = (m, s, n) => `<div class="dc-subtype" data-subcard="${val(s.id)}">
  <div class="dc-subtype-head">
    <div class="field"><label>Subtype ${n + 1}</label>
      <input class="input" data-sub-field="name" data-sub="${val(s.id)}" value="${val(s.name)}" placeholder="ABC1" maxlength="60" aria-label="Subtype name"></div>
    <label class="dc-check"><input type="checkbox" data-sub-field="active" data-sub="${val(s.id)}" ${s.active ? 'checked' : ''}> Available</label>
    <button type="button" class="btn ghost sm" data-sub-remove="${val(s.id)}">Remove subtype</button>
  </div>
  <div class="dc-sizes">
    ${s.sizes.length ? s.sizes.map((row, i) => sizeRow(s.id, row, i)).join('') : `<p class="dim dc-hint">${NO_SIZES}</p>`}
  </div>
  <button type="button" class="btn ghost sm" data-size-add="${val(s.id)}">＋ Add a size</button>
</div>`

/** One decoration: its name, then its subtypes, each with its sizes. */
function methodCard(m) {
  const open = state.open === m.id
  const subCount = m.subtypes.length
  const sizeCount = m.subtypes.reduce((n, s) => n + s.sizes.length, 0)
  return `<section class="card dc-method-card${open ? ' open' : ''}">
    <button type="button" class="dc-method-head" data-open="${val(m.id)}" aria-expanded="${open}">
      <span class="dc-method-title">${val(m.name || 'Untitled decoration')}</span>
      <span class="dim">${subCount} subtype${subCount === 1 ? '' : 's'}${sizeCount ? ` · ${sizeCount} size${sizeCount === 1 ? '' : 's'}` : ''}${m.active ? '' : ' · hidden from quotes'}</span>
      <span class="dc-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
    </button>
    ${open ? `<div class="card-b dc-method-body">
      <div class="grid2">
        <div class="field"><label>Decoration name</label>
          <input class="input" data-method-field="name" data-method="${val(m.id)}" value="${val(m.name)}" maxlength="60" placeholder="Embroidery"></div>
        <div class="field"><span class="lbl">Show when quoting</span>
          <label class="dc-check dc-check--top"><input type="checkbox" data-method-field="active" data-method="${val(m.id)}" ${m.active ? 'checked' : ''}> Customers can pick this on an estimate</label></div>
      </div>
      <div class="dc-subtype-list">
        ${m.subtypes.map((s, n) => subtypeCard(m, s, n)).join('') || `<p class="dim dc-hint">${NO_SUBTYPES}</p>`}
      </div>
      <div class="dc-add-row">
        <button type="button" class="btn ghost sm" data-sub-add="${val(m.id)}">＋ Add a subtype</button>
        <div class="spacer"></div>
        ${m.active
          ? `<button type="button" class="btn ghost sm dc-danger" data-method-remove="${val(m.id)}">Remove decoration</button>`
          : `<button type="button" class="btn sm" data-method-restore="${val(m.id)}">Put back on the sheet</button>`}
      </div>
    </div>` : ''}
  </section>`
}

function render() {
  if (!state) return
  $view().innerHTML = `<div class="stack dc-page">
    <div class="card">
      <div class="card-h">
        <div><h2 style="margin:0">Decorations &amp; pricing</h2>
          <p class="dim" style="margin:5px 0 0">Each decoration has subtypes, and each subtype is sold in sizes with a unit price. Estimates and jobs read this list directly.</p></div>
        <div class="spacer"></div>
        <button class="btn sm" id="dc-save" ${dirty && !busy ? '' : 'disabled'}>${busy ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}</button>
      </div>
    </div>
    <div class="dc-method-list">${state.methods.map(methodCard).join('') || '<div class="card"><div class="card-b"><p class="dim">No decorations yet. Add the first one below.</p></div></div>'}</div>
    <div class="card"><div class="card-b dc-add-row">
      <div class="field" style="flex:1;margin:0"><label>New decoration</label>
        <input class="input" id="dc-new-method" placeholder="Embroidery, screen print, DTF…" maxlength="60"></div>
      <button class="btn sm" id="dc-add-method" type="button">＋ Add decoration</button>
    </div></div>
  </div>`
}

const mark = () => { dirty = true; const b = $('#dc-save'); if (b) { b.disabled = false; b.textContent = 'Save changes' } }

/* ── edits ────────────────────────────────────────────────────────────────── */

const methodById = (id) => state?.methods.find((m) => m.id === id)
const subtypeById = (id) => {
  for (const m of state?.methods || []) { const s = m.subtypes.find((x) => x.id === id); if (s) return s }
  return null
}

function editMethod(id, field, value) {
  const m = methodById(id); if (!m) return
  m[field] = value
}
function editSubtype(id, field, value) {
  const s = subtypeById(id); if (!s) return
  s[field] = value
}
function editSize(subId, i, field, value) {
  const s = subtypeById(subId); const row = s?.sizes[i]; if (!row) return
  if (field === 'name') row.name = value
  else if (field === 'price') row.price = num(value)
  else row.setup = String(value).trim() === '' ? null : num(value)
}

function addSize(subId) {
  const s = subtypeById(subId); if (!s) return
  s.sizes.push(newSizeRow('', 0, null))
  mark(); render()
  const rows = $view().querySelectorAll(`[data-subcard="${CSS.escape(subId)}"] [data-size-field="name"]`)
  rows[rows.length - 1]?.focus()
}
function addSubtype(methodId) {
  const m = methodById(methodId); if (!m) return
  const s = newSubtype(uid('sub'), '')
  m.subtypes.push(s)
  state.open = m.id
  mark(); render()
  $view().querySelector(`[data-sub-field="name"][data-sub="${CSS.escape(s.id)}"]`)?.focus()
}

/* ── binding ──────────────────────────────────────────────────────────────── */

function bind() {
  const root = $view(); if (!root) return
  onOnce(root, '#dc-reload', () => decorationsView())

  // Opening a decoration is a redraw, so the button that was pressed is gone — hand focus back to
  // the one that took its place, or a keyboard user lands on <body> past the whole page.
  onOnce(root, '[data-open]', (e, el) => {
    const id = el.dataset.open
    // Read BEFORE render() replaces the DOM: after it, the pressed button is detached and
    // activeElement is already <body>, which is the harmless-looking ordering bug this guard exists
    // to catch on four other screens.
    const wasKeyboard = document.activeElement === el || e?.detail === 0
    state.open = state.open === id ? null : id
    render()
    if (wasKeyboard || el === document.activeElement) $view().querySelector(`[data-open="${CSS.escape(id)}"]`)?.focus?.()
  })

  // Text and number edits patch the model in place. A redraw on every keystroke would blur the
  // field being typed in, so only the Save button changes underneath.
  onOnce(root, '[data-method-field]', (_e, el) => {
    editMethod(el.dataset.method, el.dataset.methodField, el.type === 'checkbox' ? el.checked : el.value)
    mark()
  }, 'input')
  onOnce(root, '[data-method-field]', (_e, el) => {
    editMethod(el.dataset.method, el.dataset.methodField, el.type === 'checkbox' ? el.checked : el.value)
    mark()
    if (el.type === 'checkbox') render()
  }, 'change')
  onOnce(root, '[data-sub-field]', (_e, el) => {
    editSubtype(el.dataset.sub, el.dataset.subField, el.type === 'checkbox' ? el.checked : el.value)
    mark()
  }, 'input')
  onOnce(root, '[data-sub-field]', (_e, el) => {
    editSubtype(el.dataset.sub, el.dataset.subField, el.type === 'checkbox' ? el.checked : el.value)
    mark()
    if (el.type === 'checkbox') render()
  }, 'change')
  onOnce(root, '[data-size-field]', (_e, el) => {
    editSize(el.dataset.sub, Number(el.dataset.i), el.dataset.sizeField, el.value)
    mark()
  }, 'input')

  onOnce(root, '[data-size-add]', (_e, el) => addSize(el.dataset.sizeAdd))
  onOnce(root, '[data-sub-add]', (_e, el) => addSubtype(el.dataset.subAdd))
  onOnce(root, '[data-size-remove]', (_e, el) => {
    const [subId, i] = el.dataset.sizeRemove.split(':')
    const s = subtypeById(subId); if (!s) return
    s.sizes.splice(Number(i), 1)
    mark(); render()
  })
  onOnce(root, '[data-sub-remove]', (_e, el) => {
    const s = subtypeById(el.dataset.subRemove); if (!s) return
    confirmModal(`Remove subtype "${s.name || 'this subtype'}"?`,
      `Its sizes and prices are removed from ${s.sizes.length ? `${s.sizes.length} size${s.sizes.length === 1 ? '' : 's'}` : 'the sheet'} on save. Quotes and jobs already written keep their prices.`,
      () => {
        for (const m of state.methods) m.subtypes = m.subtypes.filter((x) => x.id !== el.dataset.subRemove)
        mark(); render()
      }, 'Remove')
  })
  onOnce(root, '#dc-add-method', () => addMethod())
  onOnce(root, '#dc-new-method', (e) => { if (e.key === 'Enter') addMethod() }, 'keydown')
  onOnce(root, '[data-method-remove]', (_e, el) => {
    const m = methodById(el.dataset.methodRemove); if (!m) return
    // Turn it OFF; never splice it out. The catalog is append-only — the server refuses a save
    // whose method list is missing one it already had ("reload the catalog and disable unwanted
    // methods instead of deleting them"), so a delete leaves the sheet permanently unsavable and
    // every later edit reports that error. `active: false` is the same thing the shop asked for:
    // the picker route filters on it, so it vanishes from every estimate and job dropdown, while
    // existing quotes keep their prices and wording because the row is still there.
    confirmModal(`Remove "${m.name || 'this decoration'}"?`,
      'It stops appearing in the estimate and job dropdowns on save. Existing quotes and jobs keep their prices and wording, and you can switch it back on from this list at any time.',
      () => {
        m.active = false
        if (state.open === m.id) state.open = null
        mark(); render()
      }, 'Remove')
  })
  // Switch a removed decoration back on: the row never left, so this needs no server round trip.
  onOnce(root, '[data-method-restore]', (_e, el) => {
    const m = methodById(el.dataset.methodRestore); if (!m) return
    m.active = true
    mark(); render()
    toast(`${m.name || 'Decoration'} is back on the sheet — save to use it in estimates`)
  })

  onOnce(root, '#dc-save', async () => {
    if (busy || !dirty) return
    const blank = state.methods.find((m) => !String(m.name || '').trim())
    if (blank) {
      state.open = blank.id; render()
      return toast('Give every decoration a name before saving.', true)
    }
    for (const m of state.methods) {
      const nameless = m.subtypes.find((s) => !String(s.name || '').trim())
      if (nameless) {
        state.open = m.id; render()
        $view().querySelector(`[data-sub-field="name"][data-sub="${CSS.escape(nameless.id)}"]`)?.focus()
        return toast(`Name the subtype under ${m.name} before saving.`, true)
      }
      for (const s of m.subtypes) {
        if (s.sizes.some((r) => String(r.name).trim()) && s.sizes.some((r) => !String(r.name || '').trim())) {
          state.open = m.id; render()
          return toast(`Every size of ${m.name} · ${s.name} needs a name, or remove the blank row.`, true)
        }
      }
      // Rows with neither a name nor a price are leftovers from a mis-click, not data.
      for (const s of m.subtypes) s.sizes = s.sizes.filter((r) => String(r.name || '').trim())
    }
    busy = true; render()
    try {
      const r = await api.put('/api/decorations', { revision: state.revision, methods: state.methods, materials: state.materials || [] })
      state.revision = r.revision
      dirty = false
      // The server keeps any decoration this page did not know about (an older load, another tab,
      // a delete that only ever happened on screen). Say so — otherwise the shop saves, sees the
      // card reappear, and has no idea which of the two is right.
      const kept = Array.isArray(r.kept) ? r.kept.filter(Boolean) : []
      if (kept.length) {
        toast(`Saved — ${kept.join(', ')} ${kept.length === 1 ? 'was' : 'were'} kept on your sheet.`)
        announce(`Decorations saved. ${kept.join(', ')} kept on the sheet.`)
      } else {
        toast('Decorations saved — estimates use these now')
        announce('Decorations and prices saved.')
      }
    } catch (e) {
      toast(e.message, true)
      announce(`Decorations were not saved. ${e.message}`, true)
    } finally {
      busy = false; render()
    }
  })

  guardLeave((to) => {
    if (!dirty) return true
    confirmModal('Discard decoration changes?', 'You have unsaved decoration or price changes. Leaving now discards them.', () => {
      dirty = false
      if (to) location.hash = to; else location.hash = '#/pricing'
    }, 'Discard changes')
    return false
  })
}

function addMethod() {
  const input = $('#dc-new-method')
  const name = String(input?.value || '').trim()
  if (!name) { input?.focus(); return toast('Name the decoration, for example Embroidery.', true) }
  const m = newMethod(uid('custom'), name)
  m.subtypes = [newSubtype(uid('sub'), '')]
  state.methods.push(m)
  state.open = m.id
  mark(); render()
  $view().querySelector(`[data-sub-field="name"][data-sub="${CSS.escape(m.subtypes[0].id)}"]`)?.focus()
}
