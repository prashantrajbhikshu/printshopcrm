import { api, $, $$, esc, money, fmtDate, setPage, toast, on, modal, closeModal, confirmModal, formData } from '../core.js'

/* Products / blank catalog — shop-owned products, their source vendors and purchase prices,
 * local stock, and a reusable image gallery. Brand/style are useful lookup hints, but a custom
 * product does not have to pretend it has either one. */
const productLabel = (g) => g?.name || [g?.brand, g?.style].filter((v) => String(v || '').trim()).join(' ') || g?.sku || 'Untitled product'
const imageUrl = (m) => m?.url || (m?.filename ? `/uploads/${encodeURIComponent(m.filename)}` : '')

let vendorRowSeq = 0
function vendorRow(v = {}) {
  const rowId = ++vendorRowSeq
  const preferred = v.is_preferred === true || v.is_preferred === 1
  return `<div class="gf-vendor-row" data-vendor-id="${v.id == null ? '' : esc(v.id)}" style="border:1px solid var(--line);border-radius:8px;padding:10px;margin-bottom:8px">
    <div class="grid2">
      <div class="field"><label for="gf-vendor-name-${rowId}">Vendor / source</label><input class="input" id="gf-vendor-name-${rowId}" data-vendor-name maxlength="120" value="${esc(v.vendor_name || '')}" placeholder="e.g. S&S Activewear"></div>
      <div class="field"><label for="gf-vendor-sku-${rowId}">Vendor SKU (optional)</label><input class="input" id="gf-vendor-sku-${rowId}" data-vendor-sku maxlength="100" value="${esc(v.vendor_sku || '')}" placeholder="Vendor's item number"></div>
    </div>
    <div class="row" style="gap:10px;align-items:end;flex-wrap:wrap">
      <div class="field" style="min-width:150px;flex:1"><label for="gf-vendor-cost-${rowId}">Purchase cost / piece</label><input class="input" id="gf-vendor-cost-${rowId}" data-vendor-cost type="number" min="0" step="0.01" inputmode="decimal" value="${v.cost_price == null ? '' : esc(v.cost_price)}" placeholder="0.00"></div>
      <label class="row" for="gf-vendor-preferred-${rowId}" style="gap:6px;align-items:center;padding-bottom:9px"><input id="gf-vendor-preferred-${rowId}" type="radio" name="gf-preferred" data-vendor-preferred ${preferred ? 'checked' : ''}> Preferred</label>
      <button class="btn ghost sm" type="button" data-vendor-remove>Remove</button>
    </div>
  </div>`
}

function galleryRows(g) {
  const images = Array.isArray(g?.images) ? g.images : (g?.mockup_picture ? [{ filename: g.mockup_picture, original_name: g.mockup_picture_name, url: g.mockup_picture_url }] : [])
  if (!images.length) return '<p class="dim" style="font-size:12px">No images saved yet. Upload one or more below.</p>'
  return `<div class="grid2">${images.map((m, i) => `<div class="gf-gallery-item" style="border:1px solid var(--line);border-radius:8px;padding:8px">
    <img src="${esc(imageUrl(m))}" alt="${esc(m.original_name || productLabel(g))}" style="width:100%;height:120px;object-fit:contain;background:var(--bg);border-radius:5px">
    <div class="dim" style="font-size:11px;overflow-wrap:anywhere">${esc(m.original_name || m.filename || `Image ${i + 1}`)}</div>
    <div class="row" style="gap:5px;flex-wrap:wrap;margin-top:6px">
      ${m.filename === g.mockup_picture ? '<span class="pill green">Cover</span>' : (m.id != null ? `<button class="btn ghost sm" type="button" data-cover="${m.id}">Make cover</button>` : '')}
      ${m.id != null ? `<button class="btn ghost sm" type="button" data-image-delete="${m.id}">Delete</button>` : ''}
    </div>
  </div>`).join('')}</div>`
}

export async function productsView() {
  setPage('Products')
  const data = await api.get('/api/products')
  const sup = data.suppliers || {}
  const canManage = window.__me?.can_manage !== false
  const staffLimited = window.__me?.role === 'staff' && !canManage
  const mine = data.garments.filter((g) => g.supplier === 'shop').length
  const connected = sup.connected
    ? `<span class="pill green">${sup.count} distributor${sup.count === 1 ? '' : 's'} live</span>`
    : '<span class="pill">catalog only</span>'
  const grouped = data.byBrand && Object.keys(data.byBrand).length ? data.byBrand : data.garments.reduce((out, g) => { const key = g.brand || 'Unbranded / other'; (out[key] ||= []).push(g); return out }, {})
  const brands = Object.keys(grouped).sort()

  $('#view').innerHTML = `<div class="stack products-page" style="max-width:1100px">
    ${staffLimited ? '' : `<div class="card">
      <div class="card-h"><h3>Style lookup</h3><div class="spacer"></div>${connected}</div>
      <div class="card-b">
        <p class="dim" style="font-size:12.5px;line-height:1.6;margin-bottom:12px">Type a style number (<code>G500</code>, <code>3001C</code>, <code>PC61</code>), a product name, or a brand. Connect S&amp;S Activewear in Settings for live cost + inventory across S&amp;S and AlphaBroder; otherwise the built-in ${data.count}-style catalog answers instantly.</p>
        <div class="row product-lookup-controls" style="gap:8px">
          <input class="input" id="lookup" placeholder="e.g. G500 or bella hoodie" style="flex:1" autofocus>
          <button class="btn" id="go">Look up</button>
        </div>
        <div id="results" style="margin-top:14px"></div>
      </div>
    </div>`}

    <div class="card">
      <div class="card-h"><h3>Product &amp; blank catalog</h3><div class="spacer"></div><span class="pill">${data.count} styles${mine ? ` · ${mine} yours` : ''}</span>${canManage ? '<button class="btn sm secondary" id="g-add" type="button">Add a product</button>' : ''}</div>
      <div class="card-b">
        ${staffLimited
          ? '<p class="dim" style="font-size:12.5px;line-height:1.6;margin-bottom:12px"><strong>On hand</strong> is the current stock count — type the correct count and save it here. <strong>Selling price</strong> is the product component used on new estimates and jobs. Costs, vendors and other product settings are managed by owners and managers.</p>'
          : '<p class="dim" style="font-size:12.5px;line-height:1.6;margin-bottom:12px"><strong>Current stock</strong> is what your shop has on hand; distributor stock above is separate and advisory. <strong>Selling price</strong> is the product/garment component on a new estimate or job—decoration is added separately. The preferred vendor supplies the cost on new orders; the fallback cost remains available for older rows. Cost, vendor and gallery details are snapshotted on the order, so later catalog edits do not reprice old work.</p>'}
        ${brands.length ? brands.map((b) => `<div class="brandblock">
          <div class="brandname">${esc(b)}</div>
          <div class="tbl-wrap"><table class="tbl stack products-table"><thead><tr><th>Product</th><th class="num">On hand</th>${staffLimited ? '' : '<th class="num">Cost</th>'}<th class="num">Selling</th>${staffLimited ? '' : '<th>Source / basis</th>'}${canManage && !staffLimited ? '<th></th>' : ''}</tr></thead><tbody>
            ${grouped[b].map((g) => `<tr>
              <td class="product-identity" data-label="Product"><div class="product-identity-row"><div class="product-thumb">${g.mockup_picture_url || g.images?.[0] ? `<img src="${esc(g.mockup_picture_url || imageUrl(g.images[0]))}" alt="${esc(productLabel(g))} mockup" style="width:44px;height:44px;object-fit:contain;border-radius:6px;background:var(--bg)">` : '<span class="dim">—</span>'}</div><div class="product-identity-copy"><span class="tag">${esc(g.style || g.sku || 'Custom')}</span><br><strong>${esc(productLabel(g))}</strong> <span class="dim" style="font-size:12px">${esc(g.type || '')}</span>${g.images?.length ? `<br><span class="dim" style="font-size:11px">${g.images.length} image${g.images.length === 1 ? '' : 's'}</span>` : ''}</div></div></td>
              ${staffLimited ? `<td class="num product-stock" data-label="On hand"><input class="input product-stock-input" type="number" step="1" min="0" inputmode="numeric" aria-label="On hand for ${esc(productLabel(g))}" value="${Number(g.stock) || 0}" data-stock-input="${g.id}"><button class="btn sm ghost product-stock-save" type="button" data-stock-save="${g.id}" aria-label="Save stock for ${esc(productLabel(g))}">Save</button></td>` : `<td class="num product-stock" data-label="On hand" style="font-weight:600">${Number(g.stock) || 0}${canManage ? `<br><button class="linkbtn" type="button" data-stock="${g.id}">History</button>` : ''}</td>`}
              ${staffLimited ? '' : `<td class="num product-cost" data-label="Cost">${money(g.cost)}${g.preferred_vendor ? `<br><span class="dim" style="font-size:11px">${esc(g.preferred_vendor.vendor_name)}</span>` : '<br><span class="dim" style="font-size:11px">Fallback</span>'}</td>`}
              <td class="num product-selling" data-label="Selling" style="font-weight:600">${g.selling_price == null ? '<span class="dim">Not set</span>' : money(g.selling_price)}</td>
              ${staffLimited ? '' : `<td class="product-source" data-label="Source / basis"><span class="pill ${g.supplier === 'shop' ? 'green' : ''}">${g.supplier === 'shop' ? 'Your price' : 'Catalog estimate'}</span></td>`}
              ${canManage && !staffLimited ? `<td class="num product-actions" data-label="Actions"><button class="btn sm ghost" type="button" data-edit="${g.id}" aria-label="Edit ${esc(productLabel(g))}">Edit</button></td>` : ''}
            </tr>`).join('')}
          </tbody></table></div>
        </div>`).join('') : '<p class="dim">No products yet. Add the first product your shop buys.</p>'}
      </div>
    </div>
  </div>`

  if (staffLimited) {
    const names = new Map(data.garments.map((g) => [String(g.id), productLabel(g)]))
    $$('[data-stock-save]').forEach((button) => {
      button.onclick = async () => {
        const id = button.dataset.stockSave
        const input = $(`[data-stock-input="${id}"]`)
        const raw = String(input?.value ?? '').trim()
        const n = Number(raw)
        if (!raw || !Number.isInteger(n) || n < 0 || n > 10000000) return toast('Enter a whole-number stock count.', true)
        button.disabled = true
        try {
          await api.put(`/api/garments/${id}/stock`, { stock: n })
          toast(`Stock saved for ${names.get(String(id)) || 'product'}.`)
          await productsView()
        } catch (e) {
          button.disabled = false
          toast(e.message, true)
          await productsView()
        }
      }
    })
    return
  }

  const runLookup = async () => {
    const style = $('#lookup').value.trim()
    if (!style) return
    $('#results').innerHTML = '<div class="dim" style="font-size:12.5px">Searching…</div>'
    try {
      const r = await api.get(`/api/suppliers/lookup?style=${encodeURIComponent(style)}`)
      const rows = r.products || []
      if (!rows.length) { $('#results').innerHTML = `<div class="dim" style="font-size:12.5px">No match for “${esc(style)}”. Try the mill style number.</div>`; return }
      $('#results').innerHTML = `<div class="row" style="margin-bottom:8px"><span class="pill ${r.live ? 'green' : ''}">${esc(r.source)}${r.live ? ' · live' : ''}</span>${r.errors ? `<span class="dim" style="font-size:11px;margin-left:8px">${esc(r.errors.join('; '))}</span>` : ''}</div>
        <div class="tbl-wrap"><table class="tbl stack lookup-table"><thead><tr><th>SKU/Style</th><th>Name</th><th>${r.live ? 'Color · Size' : 'Type'}</th><th class="num">Cost</th>${r.live ? '<th class="num">Stock</th>' : ''}</tr></thead>
        <tbody>${rows.map((p) => `<tr>
          <td data-label="SKU/Style"><span class="tag">${esc(p.sku || p.style || '')}</span></td>
          <td data-label="Name">${esc(p.name || p.styleName || '')}${p.brand ? ` <span class="dim">${esc(p.brand)}</span>` : ''}</td>
          <td class="dim" data-label="${r.live ? 'Color · Size' : 'Type'}" style="font-size:12px">${r.live ? `${esc(p.color || '')} ${esc(p.size || '')}` : esc(p.type || '')}</td>
          <td class="num" data-label="Cost" style="font-weight:600">${p.cost != null ? money(p.cost) : '—'}</td>
          ${r.live ? `<td class="num ${(+p.stock || 0) > 0 ? '' : 'dim'}" data-label="Stock">${p.stock != null ? p.stock : '—'}</td>` : ''}
        </tr>`).join('')}</tbody></table></div>`
    } catch (e) { $('#results').innerHTML = `<div class="dim" style="font-size:12.5px;color:var(--red)">Lookup failed: ${esc(e.message)}</div>` }
  }
  const byId = new Map(data.garments.map((g) => [g.id, g]))
  const blankForm = (g) => modal({
    title: g ? `Edit ${productLabel(g)}` : 'Add a product',
    wide: true,
    body: `<div class="product-form"><div class="grid2">
        <div class="field"><label for="gf-brand">Brand (optional)</label><input class="input" id="gf-brand" name="brand" maxlength="60" value="${esc(g?.brand || '')}" placeholder="Carhartt"></div>
        <div class="field"><label for="gf-style">Style number (optional)</label><input class="input" id="gf-style" name="style" maxlength="40" value="${esc(g?.style || '')}" placeholder="K87"></div>
      </div>
      <div class="field"><label for="gf-name">Name</label><input class="input" id="gf-name" name="name" maxlength="120" value="${esc(g?.name || '')}" placeholder="Workwear pocket tee" required></div>
      <div class="grid2">
        <div class="field"><label for="gf-cost">Fallback cost / piece</label><input class="input" id="gf-cost" name="cost" type="number" min="0" step="0.01" inputmode="decimal" value="${g ? esc(g.fallback_cost ?? g.cost) : ''}" placeholder="0.00"><span class="dim" style="font-size:12px">Used when no preferred vendor is recorded. A preferred vendor cost overrides this on new orders.</span></div>
        <div class="field"><label for="gf-selling">Selling price / piece (product only)</label><input class="input" id="gf-selling" name="selling_price" type="number" min="0" step="0.01" inputmode="decimal" value="${g?.selling_price == null ? '' : esc(g.selling_price)}" placeholder="0.00"><span class="dim" style="font-size:12px">Decoration/printing is added separately on the order.</span></div>
      </div>
      <div class="grid2">
        <div class="field"><label for="gf-type">Type</label><input class="input" id="gf-type" name="type" maxlength="60" value="${esc(g?.type || '')}" placeholder="tee, hoodie, workwear…"><span class="dim" style="font-size:12px">Write any classification; it is not limited to a dropdown.</span></div>
        <div class="field">${g ? `<label for="gf-stock-add">Add stock / receiving</label><input class="input" id="gf-stock-add" name="stock_add" type="number" min="0" step="1" inputmode="numeric" placeholder="0"><span class="dim" style="font-size:12px">Current stock: <strong>${Number(g.stock) || 0}</strong>. <span id="gf-stock-preview"></span></span>` : `<label for="gf-stock">Initial stock / new product stock</label><input class="input" id="gf-stock" name="stock" type="number" min="0" step="1" inputmode="numeric" value="0"><span class="dim" style="font-size:12px">You can receive more later; every change is kept in stock history.</span>`}</div>
      </div>
      <fieldset class="field"><legend>Vendors &amp; purchase prices</legend><p class="dim" style="font-size:12px">Record each source and what it charges. Choose exactly one preferred vendor for new order cost snapshots.</p>
        <div id="gf-vendors">${(g?.vendors?.length ? g.vendors : [{}]).map(vendorRow).join('')}</div>
        <button class="btn ghost sm" id="gf-vendor-add" type="button">Add another vendor</button>
      </fieldset>
      <div class="field"><label for="gf-picture">Product image gallery (multiple)</label>
        <div id="gf-gallery" style="margin-bottom:8px">${galleryRows(g)}</div>
        <input class="input" id="gf-picture" type="file" multiple="multiple" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" aria-describedby="gf-picture-help">
        <div id="gf-picture-pending" style="margin-top:8px"></div>
        <span class="dim" id="gf-picture-help" style="font-size:12px">Choose several at once (Ctrl/Cmd-click or Shift-click in the file dialog), or click the picker again to add one at a time. Selected images stay listed below until you save. Still PNG, JPG or WebP, up to 10 MiB each and 12 per save. The cover is used by existing quote/mockup flows. Deleted images remain available to historical order snapshots.</span>
        ${g?.mockup_picture_url ? '<br><button class="btn ghost sm" id="gf-picture-remove" type="button" style="margin-top:7px">Remove current cover</button>' : ''}
      </div>
      <p class="dim" style="font-size:12.5px;line-height:1.5">Cost feeds job profit. Selling price fills the garment component when this product is picked on an unpriced estimate/job line. Existing manual rates are preserved unless you explicitly apply the catalog price.</p>
      <p class="dim" id="gf-err" role="alert" style="color:var(--red);font-size:12.5px;min-height:1em"></p></div>`,
    footer: `${g && data.removable?.[g.id] ? '<button class="btn danger ghost" id="gf-del" type="button">Take out of catalog</button><div class="spacer"></div>' : ''}<button class="btn ghost" data-close type="button">Cancel</button><button class="btn" id="gf-save" type="button">${g ? 'Save product' : 'Add product'}</button>`,
    onMount: (bg) => {
      bg.querySelector('.modal').classList.add('product-modal')
      const save = $('#gf-save', bg)
      let savedProduct = null
      const stockField = $('#gf-stock-add', bg) || $('#gf-stock', bg)
      const stockError = 'Stock must be a whole number from 0 to 10,000,000.'
      const validateStock = () => {
        if (!stockField) return true
        const raw = stockField.value.trim()
        const n = Number(raw)
        const valid = !raw || (Number.isSafeInteger(n) && n >= 0 && n <= 10000000)
        stockField.setCustomValidity(valid ? '' : stockError)
        const preview = $('#gf-stock-preview', bg)
        if (preview) preview.textContent = !valid ? stockError : (raw && n ? `New total: ${Number(g.stock) + n}` : '')
        return valid
      }
      stockField?.addEventListener('input', validateStock)

      // Some desktop/embedded file dialogs return only one file even when `multiple` is present.
      // Keep selections across change events so those users can still build a gallery before saving.
      // The input is cleared after each choice; the pending list, rather than the native input's
      // transient FileList, is the durable selection until the upload succeeds.
      const pictureInput = $('#gf-picture', bg)
      const pendingBox = $('#gf-picture-pending', bg)
      let pendingFiles = []
      const sameFile = (a, b) => a === b || (a?.name === b?.name && a?.size === b?.size && a?.lastModified === b?.lastModified)
      const mergeFiles = (...groups) => {
        const merged = []
        for (const group of groups) for (const file of group || []) {
          if (file && !merged.some((existing) => sameFile(existing, file))) merged.push(file)
        }
        return merged
      }
      const drawPendingFiles = () => {
        pendingBox.innerHTML = pendingFiles.length ? `<p class="dim" style="font-size:12px;margin-bottom:5px">${pendingFiles.length} image${pendingFiles.length === 1 ? '' : 's'} selected for upload</p><div class="stack">${pendingFiles.map((file, index) => `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><span class="gf-pending-name" style="font-size:12px;overflow-wrap:anywhere;flex:1;min-width:0">${esc(file.name || 'Selected image')}</span><button class="btn ghost sm" type="button" data-picture-remove="${index}">Remove</button></div>`).join('')}</div>` : ''
      }
      pictureInput.addEventListener('change', () => {
        const chosen = [...(pictureInput.files || [])]
        // Clearing the native value lets choosing the same file again fire another change event.
        try { pictureInput.value = '' } catch { /* older embedded browsers may not allow this */ }
        if (!chosen.length) return
        pendingFiles = mergeFiles(pendingFiles, chosen)
        drawPendingFiles()
        const error = $('#gf-err', bg)
        if (pendingFiles.length > 12) error.textContent = 'Upload up to 12 images per save. Remove a selected image before saving.'
        else if (error.textContent.startsWith('Upload up to 12 images per save.')) error.textContent = ''
      })
      pendingBox.addEventListener('click', (event) => {
        const button = event.target.closest('[data-picture-remove]')
        if (!button || save.disabled) return
        pendingFiles.splice(Number(button.dataset.pictureRemove), 1)
        drawPendingFiles()
      })

      const vendorBox = $('#gf-vendors', bg)
      const vendorRows = () => [...vendorBox.querySelectorAll('.gf-vendor-row')]
      const ensurePreferred = () => {
        const rows = vendorRows()
        if (rows.length && !rows.some((r) => r.querySelector('[data-vendor-preferred]').checked)) rows[0].querySelector('[data-vendor-preferred]').checked = true
      }
      ensurePreferred()
      $('#gf-vendor-add', bg).onclick = () => { vendorBox.insertAdjacentHTML('beforeend', vendorRow({}, vendorRows().length)); ensurePreferred() }
      vendorBox.addEventListener('click', (e) => {
        const button = e.target.closest('[data-vendor-remove]')
        if (!button) return
        button.closest('.gf-vendor-row')?.remove(); ensurePreferred()
      })
      vendorBox.addEventListener('change', (e) => { if (e.target.matches('[data-vendor-preferred]') && e.target.checked) for (const r of vendorRows()) if (r !== e.target.closest('.gf-vendor-row')) r.querySelector('[data-vendor-preferred]').checked = false })
      const collectVendors = () => {
        const rows = vendorRows().map((row) => {
          const name = row.querySelector('[data-vendor-name]').value.trim()
          const sku = row.querySelector('[data-vendor-sku]').value.trim()
          const rawCost = row.querySelector('[data-vendor-cost]').value.trim()
          if (!name && !sku && !rawCost) return null
          if (!name || rawCost === '') throw new Error('Each vendor needs a name and purchase cost.')
          const id = row.dataset.vendorId
          return { ...(id ? { id: Number(id) } : {}), vendor_name: name, vendor_sku: sku, cost_price: Number(rawCost), is_preferred: row.querySelector('[data-vendor-preferred]').checked }
        }).filter(Boolean)
        if (!rows.length) return g?.vendors?.length ? [] : undefined
        if (!rows.some((v) => v.is_preferred)) rows[0].is_preferred = true
        return rows
      }
      const refreshGallery = async (method, path, message) => {
        try { await api.req(method, path); closeModal(); toast(message); productsView() }
        catch (e) { $('#gf-err', bg).textContent = e.message }
      }
      for (const b of $$('[data-cover]', bg)) b.onclick = () => refreshGallery('POST', `/api/garments/${g.id}/pictures/${b.dataset.cover}/cover`, 'Cover image updated.')
      for (const b of $$('[data-image-delete]', bg)) b.onclick = () => confirmModal('Delete this gallery image?', 'It will disappear from the active gallery, but older order snapshots retain their saved image link.', () => refreshGallery('DELETE', `/api/garments/${g.id}/pictures/${b.dataset.imageDelete}`, 'Image removed from the gallery.'), 'Delete image')
      save.onclick = async () => {
        if (save.disabled) return
        if (!validateStock()) { $('#gf-err', bg).textContent = stockError; return }
        // Include the native FileList as well for older callers/tests that set files directly;
        // mergeFiles prevents a change event plus a retry from uploading the same file twice.
        const f = formData(bg), files = mergeFiles(pendingFiles, [...(pictureInput.files || [])])
        let vendors
        try { vendors = collectVendors() } catch (e) { $('#gf-err', bg).textContent = e.message; return }
        if (vendors !== undefined) f.vendors = JSON.stringify(vendors)
        delete f['gf-preferred']
        if (!savedProduct && (f.cost == null || f.cost === '') && vendors === undefined) { $('#gf-err', bg).textContent = 'Enter a fallback cost or add a vendor purchase cost.'; return }
        if (files.length > 12) { $('#gf-err', bg).textContent = 'Upload up to 12 images per save. Remove a selected image before saving.'; return }
        if (f.stock_add === null || f.stock_add === '') delete f.stock_add
        save.disabled = true
        pictureInput.disabled = true
        try {
          // Product/vendor/stock commit first. A picture failure retries only the upload, never a
          // duplicate product or a second stock receipt.
          if (!savedProduct) savedProduct = g ? await api.put(`/api/garments/${g.id}`, f) : await api.post('/api/garments', f)
          if (files.length) {
            const upload = new FormData()
            const path = files.length === 1 ? `/api/garments/${savedProduct.garment.id}/picture` : `/api/garments/${savedProduct.garment.id}/pictures`
            if (files.length === 1) upload.append('file', files[0])
            else for (const file of files) upload.append('files', file)
            await api.req('POST', path, upload)
          }
          closeModal(); toast(g ? 'Product, vendors, pricing and stock saved.' : 'Product added to your catalog.'); productsView()
        } catch (e) {
          $('#gf-err', bg).textContent = savedProduct ? `Product and stock are saved, but the picture was not: ${e.message} Retry will upload only the picture files.` : e.message
          save.disabled = false
          pictureInput.disabled = false
        }
      }
      const removePicture = $('#gf-picture-remove', bg)
      if (removePicture) removePicture.onclick = async () => {
        removePicture.disabled = true
        try { await api.req('DELETE', `/api/garments/${g.id}/picture`); toast('Cover removed; older order snapshots keep their copy.'); closeModal(); productsView() }
        catch (e) { $('#gf-err', bg).textContent = e.message; removePicture.disabled = false }
      }
      const del = $('#gf-del', bg)
      if (del) del.onclick = () => confirmModal(`Take ${productLabel(g)} out of your catalog?`, 'Products with stock history or job allocations are retained for audit. Older order snapshots keep their saved product details.', async () => {
        try { await api.req('DELETE', `/api/garments/${g.id}`); toast('Taken out of your catalog'); productsView() } catch (e) { toast(e.message, true) }
      }, 'Take it out')
    },
  })
  if ($('#g-add')) $('#g-add').onclick = () => blankForm(null)
  for (const b of $$('[data-edit]')) b.onclick = () => blankForm(byId.get(+b.dataset.edit))
  for (const b of $$('[data-stock]')) b.onclick = async () => {
    const g = byId.get(+b.dataset.stock)
    try {
      const r = await api.get(`/api/garments/${g.id}/stock`)
      modal({ title: `Stock history — ${productLabel(g)}`, wide: true,
        body: `<p class="dim">Current on hand: <strong>${Number(r.garment.stock) || 0}</strong>. Positive movements are receipts/returns; negative movements are job completion deductions or corrections.</p>
          <div class="tbl-wrap"><table class="tbl stack stock-history-table"><thead><tr><th>When</th><th>Reason</th><th>Reference</th><th class="num">Change</th><th class="num">Before</th><th class="num">After</th><th>By</th></tr></thead><tbody>
          ${r.movements.length ? r.movements.map((m) => `<tr><td data-label="When">${esc(fmtDate(m.created_at))}</td><td data-label="Reason">${esc(String(m.reason).replaceAll('_', ' '))}</td><td data-label="Reference">${esc(m.job_number || m.reference || '—')}</td><td class="num" data-label="Change">${m.delta > 0 ? '+' : ''}${m.delta}</td><td class="num" data-label="Before">${m.quantity_before}</td><td class="num" data-label="After">${m.quantity_after}</td><td data-label="By">${esc(m.actor || '—')}</td></tr>`).join('') : '<tr><td colspan="7" class="dim">No stock movements recorded yet.</td></tr>'}
          </tbody></table></div>`, footer: '<button class="btn ghost" data-close type="button">Close</button>',
        onMount: (bg) => bg.querySelector('.modal').classList.add('product-modal') })
    } catch (e) { toast(e.message, true) }
  }

  $('#go').onclick = runLookup
  $('#lookup').addEventListener('keydown', (e) => { if (e.key === 'Enter') runLookup() })
}
