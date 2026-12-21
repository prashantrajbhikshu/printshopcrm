import { api, $, esc, setPage, toast, go, localDay, quickDates } from '../core.js'
import { customerPicker } from '../shared/customer-picker.js'

/**
 * Start a job — for work that never needed a quote: the walk-in, the reorder agreed on the phone,
 * the shop's own merch. The Job Board's "+ New job" form asks for everything at once; this asks who
 * it's for, then what it is and when it's due, and drops the job straight onto the board.
 */
export async function doJobView() {
  setPage('Start a job', '', '<a href="#/">Home</a> /')
  // Who works here. Not awaited: this is an intake form on a phone on the shop floor, and the first
  // step ("who is it for") does not depend on the staff list at all. So the form paints first and
  // the optional assignee select appears when the answer does — a slow or failed read costs the
  // optional step, never the form.
  //
  // The select starts on unassigned, even for the person filling it in. Starting on "yourself"
  // reads as a suggestion and is easy to skip past, and whoever takes the order on the phone is
  // usually not whoever runs the press — their board would fill with other people's work, and the
  // "your job" mark on that board would say a job is theirs when it is not.
  const staffLater = api.get('/api/staff').catch(() => ({ members: [] }))
  const productsLater = api.get('/api/products').catch(() => ({ garments: [] }))
  $('#view').innerHTML = `<div class="guide">
    <ol class="guide-steps" aria-label="Steps"><li class="on" aria-current="step" id="dj-s1"><span class="gs-n">1</span>Who is it for?</li><li id="dj-s2"><span class="gs-n">2</span>What and when?</li></ol>
    <section class="guide-card" style="max-width:760px" id="dj-body"></section>
  </div>`
  const body = $('#dj-body')
  const ask = async (c) => {
    // The picker does not need the staff list, but the optional assignee select does — so it is
    // awaited HERE, behind "who is it for", where the customer has already been chosen and the
    // wait is invisible. On a fast network it has long since resolved.
    const [staff, productData] = await Promise.all([staffLater, productsLater])
    const members = staff?.members || []
    const me = staff?.me || null
    const products = productData?.garments || []
    const productName = (g) => [g?.brand, g?.style, g?.name].filter(Boolean).join(' ')
    let selectedProductId = null
    $('#dj-s1').className = 'done'; $('#dj-s1').removeAttribute('aria-current'); $('#dj-s1 .gs-n').textContent = '✓'
    $('#dj-s2').className = 'on'; $('#dj-s2').setAttribute('aria-current', 'step')
    const due = new Date(); due.setDate(due.getDate() + 14)
    body.innerHTML = `<form id="dj-form" novalidate>
      <div class="guide-who">For <strong>${esc(c.name)}</strong> <button type="button" class="linkbtn" id="dj-change">Change</button></div>
      <h2 class="guide-q">What is it?</h2>
      <div class="field"><label for="dj-title" class="sr-only">Job name</label><input class="input" id="dj-title" autocomplete="off" placeholder="24 staff tees, front logo"></div>
      <div class="field"><label for="dj-product-search">Catalog product *</label>
        <div class="product-suggest-box"><input class="input" id="dj-product-search" type="search" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="dj-product-suggestions" aria-expanded="false" placeholder="Type a product name, style, or SKU" ${products.length ? '' : 'disabled'}>
          <div class="product-suggestions" id="dj-product-suggestions" role="listbox" hidden></div></div>
        ${products.length ? '<div class="dim" style="font-size:12px;margin-top:4px">Choose a suggestion to attach the catalog product to this job.</div>' : '<div class="dim" style="font-size:12px;margin-top:4px">Add a catalog product in Products before starting this job.</div>'}
      </div>
      <div class="grid2">
        <div class="field"><label for="dj-qty">Quantity *</label><input class="input" id="dj-qty" type="number" min="1" step="1" inputmode="numeric" required placeholder="e.g. 24"></div>
        <div class="field"><label for="dj-due">Due date</label><input class="input" id="dj-due" type="date" value="${localDay(due)}">${quickDates('dj-due', localDay(due))}</div>
      </div>
      ${members.length ? `<div class="field"><label for="dj-assigned-search">Who is doing it? <span class="dim" style="font-weight:400">(optional)</span></label>
        <div class="product-suggest-box"><input type="hidden" id="dj-assigned" value="">
          <input class="input" id="dj-assigned-search" type="search" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="dj-staff-suggestions" aria-expanded="false" placeholder="Search team members">
          <div class="staff-suggestions" id="dj-staff-suggestions" role="listbox" hidden></div></div>
        <div class="dim" style="font-size:11px;margin-top:3px">Choose a name to assign it; leave blank for unassigned. Assigned work appears on their board and in “My jobs”.</div></div>` : ''}
      <div class="field"><label for="dj-notes">Notes for the shop (optional)</label><textarea class="input" id="dj-notes" rows="3" placeholder="Ink colors, where it prints…"></textarea></div>
      <button class="btn primary big" type="submit" id="dj-go">Put it on the board →</button>
    </form>`
    $('#dj-change').onclick = () => doJobView()
    const staffSearch = $('#dj-assigned-search'), staffValue = $('#dj-assigned'), staffSuggestions = $('#dj-staff-suggestions')
    if (staffSearch && staffSuggestions) {
      const renderStaffSuggestions = (query = '') => {
        const q = query.trim().toLowerCase()
        const matches = members.filter((m) => !q || String(m.name || '').toLowerCase().includes(q)).slice(0, 8)
        staffSuggestions.innerHTML = matches.map((m) => `<button type="button" class="staff-suggestion" role="option" aria-selected="false" data-staff-name="${esc(m.name)}">${esc(m.name)}${me && m.id === me.id ? ' · you' : ''}</button>`).join('')
        staffSuggestions.hidden = !matches.length
        staffSearch.setAttribute('aria-expanded', String(matches.length > 0))
        staffSuggestions.querySelectorAll('[data-staff-name]').forEach((button) => {
          button.onclick = () => {
            const member = members.find((m) => m.name === button.dataset.staffName)
            if (!member) return
            staffValue.value = member.name
            staffSearch.value = `${member.name}${me && member.id === me.id ? ' · you' : ''}`
            staffSuggestions.hidden = true
            staffSearch.setAttribute('aria-expanded', 'false')
          }
        })
      }
      staffSearch.onfocus = () => renderStaffSuggestions(staffSearch.value.replace(/ · you$/, ''))
      staffSearch.onblur = () => setTimeout(() => {
        if (!staffSuggestions.contains(document.activeElement)) { staffSuggestions.hidden = true; staffSearch.setAttribute('aria-expanded', 'false') }
      }, 120)
      staffSearch.oninput = () => { staffValue.value = ''; renderStaffSuggestions(staffSearch.value) }
      staffSearch.onkeydown = (e) => {
        if (e.key === 'Escape') { staffSuggestions.hidden = true; staffSearch.setAttribute('aria-expanded', 'false') }
        if (e.key === 'Enter' && !staffSuggestions.hidden) { const first = $('.staff-suggestion', staffSuggestions); if (first) { e.preventDefault(); first.click() } }
      }
    }
    const productSearch = $('#dj-product-search'), productSuggestions = $('#dj-product-suggestions')
    const renderProductSuggestions = (query = '') => {
      const q = query.trim().toLowerCase()
      const matches = products.filter((g) => !q || [productName(g), g.sku, g.style].some((v) => String(v || '').toLowerCase().includes(q))).slice(0, 8)
      productSuggestions.innerHTML = matches.map((g) => `<button type="button" class="product-suggestion" role="option" aria-selected="false" data-product-id="${Number(g.id)}"><strong>${esc(productName(g))}</strong><span>${g.sku ? `SKU ${esc(g.sku)}` : 'Catalog product'}</span></button>`).join('')
      productSuggestions.hidden = !matches.length
      productSearch.setAttribute('aria-expanded', String(matches.length > 0))
      productSuggestions.querySelectorAll('[data-product-id]').forEach((button) => {
        button.onclick = () => {
          const product = products.find((g) => Number(g.id) === Number(button.dataset.productId))
          if (!product) return
          selectedProductId = Number(product.id)
          productSearch.value = productName(product)
          productSuggestions.hidden = true
          productSearch.setAttribute('aria-expanded', 'false')
        }
      })
    }
    productSearch.onfocus = () => renderProductSuggestions(productSearch.value)
    productSearch.onblur = () => setTimeout(() => {
      if (!productSuggestions.contains(document.activeElement)) { productSuggestions.hidden = true; productSearch.setAttribute('aria-expanded', 'false') }
    }, 120)
    productSearch.oninput = () => { selectedProductId = null; renderProductSuggestions(productSearch.value) }
    productSearch.onkeydown = (e) => {
      if (e.key === 'Escape') { productSuggestions.hidden = true; productSearch.setAttribute('aria-expanded', 'false') }
      if (e.key === 'Enter' && !productSuggestions.hidden) { const first = $('.product-suggestion', productSuggestions); if (first) { e.preventDefault(); first.click() } }
    }
    $('#dj-title').focus()
    $('#dj-form').addEventListener('submit', async (e) => {
      e.preventDefault()
      const title = $('#dj-title').value.trim()
      if (!title) { toast('Give the job a short name', true); $('#dj-title').focus(); return }
      const product = products.find((g) => Number(g.id) === Number(selectedProductId))
      if (!product) { toast('Choose a catalog product suggestion', true); $('#dj-product-search').focus(); return }
      const qty = Number($('#dj-qty').value)
      if (!Number.isSafeInteger(qty) || qty <= 0) { toast('Enter a whole-number quantity greater than zero', true); $('#dj-qty').focus(); return }
      const btn = $('#dj-go'); btn.disabled = true; btn.textContent = 'Starting…'
      const description = productName(product)
      try {
        const job = await api.post('/api/jobs', { contact_id: c.id, title, due_date: $('#dj-due').value || null, notes: $('#dj-notes').value.trim(), assigned_to: $('#dj-assigned')?.value || '',
          decoration_qty: qty, quantities: `${qty} pieces`, line_sizes: [{ product_id: product.id, description, garment: description, sizes: {}, qty }] })
        toast(`${job.job_number} is on the board`)
        go(`/jobs/${job.id}`)
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Put it on the board →' }
    })
  }
  body.innerHTML = '<h2 class="guide-q">Who is this job for?</h2><p class="guide-hint">Start typing their name. New customer? Add them right here.</p><div id="dj-picker"></div>'
  await customerPicker($('#dj-picker'), ask)
}
