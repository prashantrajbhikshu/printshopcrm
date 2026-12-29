import { api, $, esc, money, setPage, toast, go, on, copyText, guardLeave, confirmModal } from '../core.js'
import { customerPicker } from '../shared/customer-picker.js'
import { sizesFor } from './board.js'

/**
 * Make an estimate — the guided way.
 *
 * The estimate editor is a spreadsheet: a blank row, a Rate box that starts at $0.00, and the
 * shop's own pricing hidden behind "Price calculator" and "From a price matrix". This guided path
 * uses the shop's decoration → subtype → size sheet, one total quantity, an optional catalog
 * product, and separate print directions/customer notes. Pricing is previewed through
 * POST /api/quick-price; the estimate it creates remains editable in the full editor.
 */

// What a decoration method is called on the button, when the shop's price book uses trade names.
const FRIENDLY = { 'Screen Print': 'Screen print', 'DTF Transfer': 'DTF transfer', 'UV DTF': 'UV DTF' }

let state = null
let priceTimer = null
let priceSeq = 0

const blankOrder = () => ({
  garment: '', product_id: null, sizes: {}, total_pieces: 0, decoration: '',
  subtype: '', size: '', sheets: 1, include_setup: false, print_instructions: '', notes: '',
  // The legacy price book needs a placement for its service calculation. Placement details are
  // captured in the print instructions below rather than an obsolete garment-color/size grid.
  locations: [{ name: 'Front', colors: 1 }],
})

export async function doEstimateView() {
  clearTimeout(priceTimer)
  state = { step: 1, contact: null, order: blankOrder(), services: [], decorations: [], products: [], subtypeSizes: [], priced: null, created: null }
  setPage('Make an estimate', '', '<a href="#/">Home</a> /')
  // Leaving with a half-built order loses it, and nothing was saved yet — ask once.
  guardLeave((to) => {
    const typed = state && state.step === 2 && !state.created && (state.order.garment || state.order.product_id || piecesOf(state.order) || state.order.subtype || state.order.size || state.order.print_instructions || state.order.notes)
    if (!typed) return true
    confirmModal('Leave this estimate?', 'Nothing has been saved yet. Leaving now throws away what you picked.', () => { state.step = 0; go(to) }, 'Leave')
    return false
  })
  // Read the shop's dynamic decoration sheet, product catalog and legacy price book together.
  // A failure in any optional source should not prevent a quote from being drafted.
  const [pb, picker, catalog] = await Promise.all([
    api.get('/api/pricebook').catch(() => null),
    api.get('/api/decorations/picker').catch(() => null),
    api.get('/api/products').catch(() => ({ garments: [] })),
  ])
  state.decorations = picker?.decorations || []
  state.products = catalog?.garments || []
  // Prefer the shop's active decoration sheet; the price book is a compatibility fallback for
  // shops that have not configured the newer decoration picker yet.
  state.services = state.decorations.filter((d) => d.active !== false).map((d) => ({ name: d.name, axis: pb?.services?.find((s) => s.name === d.name)?.axis || 'colors' }))
  if (!state.services.length) state.services = (pb?.services || []).map((s) => ({ name: s.name, axis: s.axis }))
  if (!state.services.length) state.services = [{ name: 'Screen Print', axis: 'colors' }]
  if (!state.order.decoration || !state.services.some((s) => s.name === state.order.decoration)) state.order.decoration = state.services[0].name
  const params = new URLSearchParams(location.hash.split('?')[1] || '')
  const preset = +params.get('contact')
  if (preset) {
    const { contacts } = await api.get('/api/contacts')
    const c = contacts.find((x) => x.id === preset)
    if (c) { state.contact = c; state.step = 2 }
  }
  draw()
}

const piecesOf = (o) => Math.max(Object.values(o.sizes).reduce((a, n) => a + (Number(n) || 0), 0), Number(o.total_pieces) || 0)
const sizesUnknown = (o) => !Object.values(o.sizes).some((n) => Number(n) > 0) && Number(o.total_pieces) > 0
const flatQuantity = (it) => {
  if (!it.sizes) return it
  const { sizes, ...rest } = it
  const qty = Object.values(sizes).reduce((a, n) => a + (Number(n) || 0), 0)
  return { ...rest, qty }
}
const productName = (g) => [g?.brand, g?.style, g?.name].filter(Boolean).join(' ')

function stepper() {
  const steps = ['Who is it for?', 'What do they want?', 'Send it']
  return `<ol class="guide-steps" aria-label="Steps">${steps.map((s, i) => {
    const n = i + 1, cls = n < state.step ? 'done' : n === state.step ? 'on' : ''
    return `<li class="${cls}"${n === state.step ? ' aria-current="step"' : ''}><span class="gs-n">${n < state.step ? '✓' : n}</span>${s}</li>`
  }).join('')}</ol>`
}

function draw() {
  // The editor escape hatch belongs to the questions, not to the estimate that already exists.
  setPage('Make an estimate', state.step === 3 ? '' : '<a class="btn ghost" href="#/estimates/new">Use the full editor</a>', '<a href="#/">Home</a> /')
  $('#view').innerHTML = `<div class="guide">${stepper()}<div id="g-body"></div></div>`
  if (state.step === 1) return drawWho()
  if (state.step === 2) return drawWhat()
  return drawSend()
}

/* ---------- 1. who ---------- */
function drawWho() {
  $('#g-body').innerHTML = `<section class="guide-card">
    <h2 class="guide-q">Who is this estimate for?</h2>
    <p class="guide-hint">Start typing their name. New customer? Add them right here.</p>
    <div id="g-picker"></div>
  </section>`
  customerPicker($('#g-picker'), (c) => { state.contact = c; state.step = 2; draw() })
}

/* ---------- 2. what ---------- */
function drawWhat() {
  const o = state.order
  const c = state.contact
  const deco = o.decoration
  $('#g-body').innerHTML = `<div class="guide-split">
    <section class="guide-card">
      <div class="guide-who">For <strong>${esc(c.name)}</strong>${c.company ? ` · ${esc(c.company)}` : ''} <button type="button" class="linkbtn" id="g-change">Change</button></div>

      <details class="guide-paste" id="g-paste">
        <summary>Got an email or text from them? Paste it and we’ll fill this in.</summary>
        <label class="sr-only" for="g-paste-text">Their message</label>
        <textarea class="input" id="g-paste-text" rows="5" placeholder="e.g. Need 48 embroidered caps, ABC1 3-inch logo on the front, please match last year's thread colors"></textarea>
        <button type="button" class="btn secondary" id="g-paste-go">Fill it in for me</button>
      </details>

      <h2 class="guide-q">What are they getting?</h2>
      <div class="field"><label for="g-product-search">Your product (optional)</label>
        <div class="product-suggest-box"><input class="input" id="g-product-search" type="search" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="g-product-suggestions" aria-expanded="false" value="${o.product_id ? esc(productName(state.products.find((g) => Number(g.id) === Number(o.product_id)))) : ''}" placeholder="Type to search your product catalog">
          <div class="product-suggestions" id="g-product-suggestions" role="listbox" hidden></div></div>
        <p class="guide-hint">Start typing to pick a saved product and use its selling price. Or leave this blank and describe a custom/customer-supplied item.</p></div>
      <div class="grid2">
        <div class="field"><label for="g-garment">Item description</label><input class="input" id="g-garment" value="${esc(o.garment)}" placeholder="e.g. customer-supplied hoodie" autocomplete="off" ${o.product_id ? 'disabled' : ''}></div>
        <div class="field"><label for="g-total">Quantity</label><input class="input" id="g-total" type="number" min="1" step="1" inputmode="numeric" value="${o.total_pieces || ''}" placeholder="e.g. 48"></div>
      </div>

      <h2 class="guide-q">Decoration</h2>
      <div class="field"><label for="g-deco">Decoration</label>
        <select class="input" id="g-deco">${state.services.map((s) => `<option value="${esc(s.name)}" ${s.name === deco ? 'selected' : ''}>${esc(FRIENDLY[s.name] || s.name)}</option>`).join('')}</select></div>
      <div class="grid2" id="g-shape">
        <div class="field"><label for="g-subtype">Subtype</label>
          <select class="input" id="g-subtype" aria-label="Decoration subtype"></select></div>
        <div class="field"><label for="g-size" id="g-size-label">Decoration size</label>
          <select class="input" id="g-size" aria-label="Decoration size"></select></div>
      </div>
      <div class="field" id="g-sheets-wrap" hidden><label for="g-sheets">Sheets</label>
        <input class="input" id="g-sheets" type="number" min="1" step="1" inputmode="numeric" value="1">
        <p class="guide-hint">This subtype is priced per sheet. Tell us how many sheets the job needs — pieces are on the garment above.</p></div>
      <label class="guide-check"><input type="checkbox" id="g-include-setup"${o.include_setup ? ' checked' : ''}> Include setup / design fee <span class="dim">(optional)</span></label>
      <div class="field"><label for="g-instructions">Print instructions</label>
        <textarea class="input" id="g-instructions" rows="3" maxlength="4000" placeholder="Placement, artwork, colors, thread, finish, or any special production direction">${esc(o.print_instructions)}</textarea></div>
      <div class="field"><label for="g-notes">Estimate notes <span class="dim" style="font-weight:400">customer-visible</span></label>
        <textarea class="input" id="g-notes" rows="2" maxlength="4000" placeholder="Turnaround, approvals, or other notes for the customer">${esc(o.notes)}</textarea></div>
    </section>

    <div class="price-dock" id="g-dock" hidden><span class="price-dock-v" id="g-dock-v"></span><button type="button" class="btn primary" id="g-dock-go">Create →</button></div>
    <aside class="guide-card price-card" aria-live="polite">
      <h2 class="guide-q">Price</h2>
      <div id="g-price"></div>
      <button type="button" class="btn primary big" id="g-create" disabled>Create estimate →</button>
      <p class="guide-hint center">You can change anything after.</p>
    </aside>
  </div>`

  $('#g-change').onclick = () => { state.step = 1; draw() }
  const productSearch = $('#g-product-search'), suggestions = $('#g-product-suggestions')
  const renderProductSuggestions = (query = '') => {
    const q = query.trim().toLowerCase()
    const matches = state.products.filter((g) => !q || [productName(g), g.sku, g.style].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 8)
    suggestions.innerHTML = matches.map((g) => `<button type="button" class="product-suggestion" role="option" aria-selected="false" data-product-id="${Number(g.id)}"><strong>${esc(productName(g))}</strong><span>${g.sku ? `SKU ${esc(g.sku)} · ` : ''}${g.selling_price == null ? 'Selling price not set' : `${money(g.selling_price)} / pc`}</span></button>`).join('')
    suggestions.hidden = !matches.length
    productSearch.setAttribute('aria-expanded', String(matches.length > 0))
  }
  productSearch.onfocus = () => renderProductSuggestions(productSearch.value)
  productSearch.onblur = () => setTimeout(() => {
    if (!suggestions.contains(document.activeElement)) { suggestions.hidden = true; productSearch.setAttribute('aria-expanded', 'false') }
  }, 120)
  productSearch.oninput = () => {
    if (o.product_id) { o.product_id = null; o.garment = ''; $('#g-garment').value = ''; $('#g-garment').disabled = false; reprice() }
    renderProductSuggestions(productSearch.value)
  }
  productSearch.onkeydown = (e) => {
    if (e.key === 'Escape') { suggestions.hidden = true; productSearch.setAttribute('aria-expanded', 'false') }
    if (e.key === 'Enter' && !suggestions.hidden) { const first = $('.product-suggestion', suggestions); if (first) { e.preventDefault(); first.click() } }
  }
  on(suggestions, '[data-product-id]', (_e, t) => {
    const g = state.products.find((x) => Number(x.id) === Number(t.dataset.productId))
    if (!g) return
    o.product_id = Number(g.id); o.garment = productName(g)
    drawWhat()
  })
  $('#g-garment').oninput = (e) => { o.garment = e.target.value; reprice() }
  $('#g-total').oninput = (e) => { o.total_pieces = Math.max(0, Math.floor(+e.target.value || 0)); reprice() }
  $('#g-include-setup').onchange = (e) => { o.include_setup = e.target.checked; reprice() }
  $('#g-instructions').oninput = (e) => { o.print_instructions = e.target.value }
  $('#g-notes').oninput = (e) => { o.notes = e.target.value }
  // Bound to elements this render just made: #g-body outlives every redraw, and a listener on it
  // would fire once more for each one.
  $('#g-deco').onchange = () => { o.decoration = $('#g-deco').value; o.subtype = ''; o.size = ''; drawWhat() }

  /* ── subtype, then size ───────────────────────────────────────────────────────
   * Two plain dropdowns under the method picker. The subtype is the kind of job (ABC1, ABC2) and
   * the size is how it is sold — the exact two levels maintained in Decorations & pricing. When
   * they are chosen the exact saved size price and any one-time setup fee come from that sheet;
   * shops without a saved size price can still use the legacy price book. */
  const dsel = $('#g-subtype'), ssel = $('#g-size')
  const shape = () => {
    const sizes = sizesFor(state.decorations, o.decoration, o.subtype)
    state.subtypeSizes = sizes
    const d0 = state.decorations.find((x) => x.name === o.decoration)
    const activeSub = d0?.subtypes?.find((x) => x.name === o.subtype && x.active !== false)
    // How the subtype is sold changes the third box: a matrix column, a sheet size (with a sheets
    // count), or a per-piece size. A matrix price depends on the quantity, so the option carries
    // no price suffix — the priced total on the right is where it shows.
    const mode = activeSub?.pricing === 'matrix' ? 'matrix' : activeSub?.pricing === 'sheet' ? 'sheet' : 'item'
    if (dsel) {
      const subs = (d0?.subtypes || []).filter((s) => s.active !== false)
      dsel.innerHTML = `<option value="">${subs.length ? 'Any subtype' : 'No subtypes set up'}</option>`
        + subs.map((s) => `<option ${s.name === o.subtype ? 'selected' : ''}>${esc(s.name)}</option>`).join('')
      dsel.disabled = !subs.length
    }
    if (ssel) {
      const sizeRows = activeSub?.sizes || []
      const label = $('#g-size-label')
      if (label) label.textContent = mode === 'matrix' ? (activeSub?.matrix?.colLabel || 'Option') : mode === 'sheet' ? 'Sheet size' : 'Decoration size'
      const emptyText = mode === 'matrix' && !activeSub?.matrix ? 'No price matrix linked' : sizes.length ? 'Choose a size…' : 'No sizes set up'
      ssel.innerHTML = `<option value="">${emptyText}</option>`
        + sizes.map((n) => {
          const row = sizeRows.find((r) => r.name === n)
          const price = mode === 'matrix' ? '' : row?.price == null ? ' · price not set' : mode === 'sheet' ? ` · ${money(row.price)}/sheet` : ` · ${money(row.price)}/pc`
          return `<option value="${esc(n)}" ${n === o.size ? 'selected' : ''}>${esc(n)}${price}</option>`
        }).join('')
      ssel.disabled = !sizes.length
    }
    const sheetsWrap = $('#g-sheets-wrap'), sheetsInput = $('#g-sheets')
    if (sheetsWrap) sheetsWrap.hidden = mode !== 'sheet'
    if (sheetsInput && mode === 'sheet') sheetsInput.value = String(Math.max(1, Math.floor(Number(o.sheets) || 1)))
  }
  shape()
  dsel?.addEventListener('change', () => { o.subtype = dsel.value; o.size = ''; o.sheets = 1; shape(); reprice() })
  ssel?.addEventListener('change', () => { o.size = ssel.value; reprice() })
  $('#g-sheets')?.addEventListener('input', (e) => { o.sheets = Math.max(1, Math.floor(Number(e.target.value) || 1)); reprice() })
  $('#g-paste-go').onclick = () => fillFromText($('#g-paste-text').value)
  $('#g-create').onclick = create
  $('#g-dock-go').onclick = create
  reprice(true)
}

/** Read a pasted message with the same parser Autopilot and the assistant use, then show it. */
async function fillFromText(text) {
  if (String(text || '').trim().length < 8) return toast('Paste their message first', true)
  const btn = $('#g-paste-go'); btn.disabled = true; btn.textContent = 'Reading…'
  try {
    const r = await api.post('/api/ai/intake', { text })
    const o = state.order
    if (r.garment) { o.garment = r.garment; o.product_id = null }
    const sizes = Object.values(r.sizes || {}).reduce((n, v) => n + (Number(v) || 0), 0)
    o.total_pieces = Number(r.total_pieces) > 0 ? Math.floor(Number(r.total_pieces)) : Math.floor(sizes)
    if (r.decoration && state.services.some((s) => s.name === r.decoration)) o.decoration = r.decoration
    if (r.subtype) o.subtype = String(r.subtype)
    if (r.decoration_size || r.size) o.size = String(r.decoration_size || r.size)
    if (Array.isArray(r.locations) && r.locations.length) o.print_instructions = r.locations.map((l) => `${l.name || 'Print'}${Number(l.colors) > 1 ? ` · ${l.colors} colors` : ''}`).join('; ')
    toast('Filled in from their message. Check it over.')
    drawWhat()
  } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Fill it in for me' }
}

function reprice(now = false) {
  clearTimeout(priceTimer)
  const box = $('#g-price'), createBtn = $('#g-create')
  if (!box) return
  if (!String(state.order.garment || '').trim()) {
    state.priced = null
    box.innerHTML = '<p class="price-empty">Choose a catalog product or describe the item first.</p>'
    createBtn.disabled = true
    return
  }
  if (!piecesOf(state.order)) {
    state.priced = null
    box.innerHTML = '<p class="price-empty">Enter the quantity and the price shows up here.</p>'
    createBtn.disabled = true
    return
  }
  const method = state.decorations.find((d) => d.name === state.order.decoration)
  const subtypes = (method?.subtypes || []).filter((s) => s.active !== false)
  if (subtypes.length && !state.order.subtype) {
    state.priced = null
    box.innerHTML = '<p class="price-empty">Choose a subtype to use your decoration sheet.</p>'
    createBtn.disabled = true
    return
  }
  const subtype = subtypes.find((s) => s.name === state.order.subtype)
  if (subtype?.pricing === 'matrix' && !subtype.matrix) {
    state.priced = null
    box.innerHTML = '<p class="price-empty">This subtype is priced from a price matrix that is not linked. Choose its matrix in Decorations &amp; pricing.</p>'
    createBtn.disabled = true
    return
  }
  if ((subtype?.sizes?.length || subtype?.pricing === 'matrix') && !state.order.size) {
    state.priced = null
    box.innerHTML = '<p class="price-empty">Choose a decoration size to price this line.</p>'
    createBtn.disabled = true
    return
  }
  box.classList.add('busy')
  priceTimer = setTimeout(async () => {
    const seq = ++priceSeq
    try {
      const r = await api.post('/api/quick-price', { order: { ...state.order, product_id: state.order.product_id || undefined }, contact_id: state.contact?.id })
      if (seq !== priceSeq || !$('#g-price')) return
      state.priced = r.priced
      paintPrice()
    } catch (err) {
      if (seq !== priceSeq || !$('#g-price')) return
      state.priced = null
      $('#g-price').classList.remove('busy')
      $('#g-price').innerHTML = `<p class="price-empty bad">Could not price this: ${esc(err.message)}</p>`
      $('#g-create').disabled = true
    }
  }, now ? 0 : 350)
}

const priceLineName = (item) => item.sizes
  ? `${state.order.garment} — ${state.order.decoration}${state.order.subtype ? ` · ${state.order.subtype}` : ''}${state.order.size ? ` · ${state.order.size}` : ''}`
  : item.description

function paintPrice() {
  const p = state.priced, box = $('#g-price')
  box.classList.remove('busy')
  if (!p) { box.innerHTML = '<p class="price-empty">Enter how many they want and the price shows up here.</p>'; $('#g-create').disabled = true; return }
  box.innerHTML = `<div class="price-big">${money(p.totals.total)}</div>
    <div class="price-sub">${p.pieces} piece${p.pieces === 1 ? '' : 's'} · ${money(p.per_piece)} each${p.totals.tax ? ` · incl. ${money(p.totals.tax)} tax` : ''}</div>
    <ul class="price-lines">${p.items.map((i) => {
      const qty = i.qty || Object.values(i.sizes || {}).reduce((a, n) => a + (Number(n) || 0), 0)
      return `<li><span>${esc(priceLineName(i))}</span><span>${qty} × ${money(i.unit_price)}</span></li>`
    }).join('')}</ul>
    ${p.blank?.source === 'default' ? '<p class="guide-hint">Blank cost is your shop default. Connect a supplier in Setup for live prices.</p>' : ''}`
  $('#g-create').disabled = false
  // On a phone the price card is below the whole form; the dock keeps the total in sight.
  $('#g-dock').hidden = false
  $('#g-dock-v').textContent = `${money(p.totals.total)} · ${p.pieces} pcs`
}

async function create() {
  if (!state.priced) return
  const o = state.order
  if (!String(o.garment || '').trim()) return toast('Describe the item or choose a catalog product first.', true)
  const btn = $('#g-create'); btn.disabled = true; btn.textContent = 'Creating…'
  let items = state.priced.items.map(flatQuantity)
  const main = items[0]
  // Keep the selected decoration spec and print directions on the actual customer/work line.
  if (main) {
    main.description = priceLineName(main)
    main.decoration = o.decoration || main.decoration
    main.decoration_subtype = o.subtype || ''
    main.decoration_size = o.size || ''
    main.detail = [main.detail, o.print_instructions].filter(Boolean).join(' · ')
  }
  const g = state.products.find((x) => Number(x.id) === Number(o.product_id))
  if (main && g) {
    const images = (g.images || []).map((m) => ({ filename: m.filename, original_name: m.original_name, url: m.url || `/uploads/${encodeURIComponent(m.filename)}` }))
    const vendor = g.preferred_vendor || {}
    main.product_id = Number(g.id)
    main.product_sku = g.sku || ''
    main.product_name = g.name || productName(g)
    main.product_price = g.selling_price
    main.product_cost = g.cost
    // Keep the catalog garment component separate from decoration so the estimate's server-side
    // product snapshot step can safely resolve the product without wiping its print charge.
    const combinedRate = Number(main.unit_price) || 0
    main.unit_price = Number(g.selling_price) || 0
    main.decoration_price = Math.max(0, Math.round((combinedRate - main.unit_price) * 100) / 100)
    main.decoration_flat = 0
    main.product_vendor_id = vendor.id ?? null
    main.product_vendor_name = vendor.vendor_name || null
    main.product_vendor_sku = vendor.vendor_sku || null
    main.product_images = images
    main.mockup_picture = g.mockup_picture || null
    main.price_source = 'product'
    main.product_snapshot = { id: Number(g.id), sku: g.sku, brand: g.brand || '', style: g.style || '', name: productName(g), cost: g.cost, fallback_cost: g.fallback_cost ?? g.cost, cost_source: g.cost_source || 'fallback', preferred_vendor_id: vendor.id ?? null, preferred_vendor_name: vendor.vendor_name || null, preferred_vendor_sku: vendor.vendor_sku || null, selling_price: g.selling_price, mockup_picture: g.mockup_picture || null, mockup_picture_name: g.mockup_picture_name || null, product_images: images }
  }
  try {
    const est = await api.post('/api/estimates', { contact_id: state.contact.id, items, notes: o.notes })
    state.created = est
    state.step = 3
    draw()
  } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Create estimate →' }
}

/* ---------- 3. send ---------- */
function drawSend() {
  const e = state.created
  let c = state.contact
  const first = esc(String(c.name || '').split(' ')[0] || 'them')
  $('#g-body').innerHTML = `<section class="guide-card guide-done">
    <div class="done-badge" aria-hidden="true">✓</div>
    <h2 class="guide-q">${esc(e.estimate_number)} is ready · ${money(e.total)}</h2>
    ${c.email
      ? `<p class="guide-hint" id="g-send-hint">Send it to <strong>${esc(c.email)}</strong>. They get a link to look it over and approve it.</p>`
      : `<p class="guide-hint" id="g-send-hint">${esc(c.name)} has no email on file — that is fine. You get the customer link to text, email or print yourself.</p>
         <div class="field narrow" id="g-email-field"><label for="g-email">Their email <span class="dim">(optional — only if we should send it)</span></label><input class="input" id="g-email" type="email" autocomplete="off" placeholder="name@example.com"></div>`}
    <div class="guide-actions" id="g-send-row">
      <button type="button" class="btn primary big" id="g-send">Send it to ${first} →</button>
      <a class="btn ghost big" href="#/estimates/${e.id}">Look it over first</a>
    </div>
    <div id="g-sent"></div>
  </section>`
  // Say what the button will do BEFORE it is pressed. Two reasons nothing would go out — the shop
  // chose "log only" in Settings, or it has no SMTP connected — and both used to be explained only
  // after the click. The shop's own switch is read first: a shop that never emails should not be
  // told to go and connect SMTP it does not want.
  api.get('/api/notify/status').then((n) => {
    const btn = $('#g-send')
    if (!btn || btn.disabled || (n?.shop_email && n?.send_email !== 'log')) return
    emailOff = true
    btn.textContent = 'Mark sent & copy link →'
    const hint = $('#g-send-hint')
    if (hint) hint.innerHTML = n?.send_email === 'log'
      ? 'Your shop is set to log sends and hand you the link, so this marks the estimate sent and gives you a link to text or email them yourself. <a href="#/settings">Change in Settings</a>'
      : 'Your shop email is not connected yet, so this gives you a link to text or email them yourself. <a href="#/setup">Connect email</a>'
    $('#g-email-field')?.remove()
  }).catch(() => {})
  let emailOff = false
  $('#g-send').onclick = async () => {
    const btn = $('#g-send'), label = btn.textContent
    const emailBox = $('#g-email')
    // An empty box is not an error: the address is optional, and the send below records the
    // estimate and hands back the link either way. (It used to demand one and refuse.)

    btn.disabled = true; btn.textContent = 'Sending…'
    try {
      if (emailBox) state.contact = c = await api.put(`/api/contacts/${c.id}`, { email: emailBox.value.trim() })
      const fresh = await api.get(`/api/estimates/${e.id}`)
      const r = await api.post(`/api/estimates/${e.id}/send`, { recipient_revision: fresh.recipient_revision })
      const emailed = r.delivered !== undefined ? !!r.delivered : !!(r.email_live && r.emailed_to)
      // The server answers with a path; a link someone pastes into a text has to be whole.
      const link = r.share_url ? new URL(r.share_url, location.origin).href : ''
      $('#g-send-hint')?.remove()
      $('#g-send-row').innerHTML = `<a class="btn ghost" href="#/estimates/${e.id}">Open ${esc(e.estimate_number)}</a>`
      emailBox?.closest('.field')?.remove()
      const canManage = window.__me?.can_manage !== false
      $('#g-sent').innerHTML = `<div class="sent-box">
        <p><strong>${emailed ? `Emailed to ${esc(r.emailed_to)}.` : 'Marked as sent.'}</strong> ${emailed ? '' : (emailOff ? 'Nothing was emailed — that is how your shop is set up. Copy this link and send it however you like.' : 'Your shop email is not connected yet, so nothing went out. Copy this link and send it yourself, or <a href="#/setup">connect email</a>.')}</p>
        ${emailed ? '' : `<div class="copy-row"><input class="input" readonly value="${esc(link)}" aria-label="Customer link"><button type="button" class="btn secondary" id="g-copy">Copy link</button></div>`}
        ${canManage ? '<p class="guide-hint">Want us to nudge them if they go quiet? <a href="#/auto-follow-ups">Turn on automatic follow-ups →</a></p>' : ''}
        <div class="guide-actions"><a class="btn primary" href="#/do/estimate">Make another estimate</a><a class="btn ghost" href="#/">Back to Home</a></div>
      </div>`
      $('#g-copy')?.addEventListener('click', () => copyText(link, 'Link copied'))
      if (emailOff && link) copyText(link, 'Marked sent. Link copied')
    } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = label }
  }
}

// Exposed for the headless view test.
export const _test = { piecesOf, sizesUnknown, flatQuantity, get state() { return state } }
