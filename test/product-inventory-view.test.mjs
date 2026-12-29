import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/#/estimates/new', pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
for (const key of ['navigator', 'localStorage', 'sessionStorage', 'location', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'File', 'FormData', 'Blob', 'getComputedStyle'])
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
globalThis.addEventListener = dom.window.addEventListener.bind(dom.window)
globalThis.removeEventListener = dom.window.removeEventListener.bind(dom.window)
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
dom.window.HTMLElement.prototype.scrollIntoView ||= () => {}

const { api, stockResultNotice, toast, undoable } = await import('../public/js/core.js')
const { productsView } = await import('../public/js/views/products.js')
const { estimateEditor } = await import('../public/js/views/estimates.js')
const { sizeSplitLine } = await import('../public/js/views/board.js')
const { productPhotoFile } = await import('../public/js/views/mockup-composer.js')
const { scanView } = await import('../public/js/views/scan.js')
const { MOCKUP_LIMITS } = await import('../public/js/shared/raster-header.js')

function screen(hash = '#/estimates/new') {
  const liveRegions = [...document.querySelectorAll('#psc-live, #psc-live-alert')]
  document.body.innerHTML = '<header><h1 id="page-title"></h1><div id="crumb"></div><div id="page-actions"></div></header><main id="view"></main><div id="modal-root"></div>'
  liveRegions.forEach((region) => document.body.appendChild(region))
  window.__me = { can_manage: true }
  location.hash = hash
}
const input = (element, value) => {
  element.value = String(value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const change = (element, value) => {
  element.value = String(value)
  element.dispatchEvent(new window.Event('change', { bubbles: true }))
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a catalog picture retry uploads only the picture after the product and stock commit', async () => {
  screen('#/products')
  const catalog = { garments: [], byBrand: {}, count: 0, suppliers: {}, removable: {} }
  const writes = [], uploads = []
  api.get = async (path) => {
    if (path === '/api/products') return catalog
    throw new Error(`Unexpected GET ${path}`)
  }
  api.post = async (path, body) => {
    writes.push({ path, body })
    return { garment: { id: 42, ...body, stock: Number(body.stock) || 0 } }
  }
  api.req = async (method, path, body) => {
    uploads.push({ method, path, body })
    if (uploads.length === 1) throw new Error('picture connection lost')
    return { garment: { id: 42 } }
  }

  await productsView()
  document.querySelector('#g-add').click()
  input(document.querySelector('#gf-brand'), 'Fixture')
  input(document.querySelector('#gf-style'), 'P1')
  input(document.querySelector('#gf-name'), 'Catalog tee')
  input(document.querySelector('#gf-cost'), '4')
  input(document.querySelector('#gf-selling'), '12')
  input(document.querySelector('#gf-stock'), '5')
  const picture = document.querySelector('#gf-picture')
  Object.defineProperty(picture, 'files', { configurable: true, value: [new window.File(['png'], 'pixel.png', { type: 'image/png' })] })

  await document.querySelector('#gf-save').onclick()
  assert.equal(writes.length, 1)
  assert.equal(uploads.length, 1)
  assert.match(document.querySelector('#gf-err').textContent, /Product and stock are saved/)
  assert.match(document.querySelector('#gf-err').textContent, /Retry will upload only the picture/)

  await document.querySelector('#gf-save').onclick()
  await tick()
  assert.equal(writes.length, 1, 'retry must not create a duplicate product or receive stock twice')
  assert.equal(uploads.length, 2)
  assert.ok(uploads.every((upload) => upload.method === 'POST' && upload.path === '/api/garments/42/picture'))
  assert.ok(uploads.every((upload) => upload.body instanceof window.FormData && upload.body.get('file')?.name === 'pixel.png'))
})

test('the product stock form rejects fractions instead of previewing a truncated total', async () => {
  screen('#/products')
  const product = { id: 7, sku: 'FIX-P1', brand: 'Fixture', style: 'P1', name: 'Catalog tee', cost: 4, selling_price: 12, stock: 5, supplier: 'shop', vendors: [] }
  let writes = 0
  api.get = async (path) => {
    if (path === '/api/products') return { garments: [product], byBrand: { Fixture: [product] }, count: 1, suppliers: {}, removable: {} }
    throw new Error(`Unexpected GET ${path}`)
  }
  api.put = async () => { writes++; return { garment: product } }
  await productsView()
  document.querySelector('[data-edit="7"]').click()
  const stock = document.querySelector('#gf-stock-add')
  input(stock, '2.9')
  assert.match(document.querySelector('#gf-stock-preview').textContent, /whole number/)
  assert.doesNotMatch(document.querySelector('#gf-stock-preview').textContent, /New total: 7/)
  await document.querySelector('#gf-save').onclick()
  assert.equal(writes, 0, 'an invalid stock value never reaches the server')
  assert.match(document.querySelector('#gf-err').textContent, /whole number/)
  input(stock, '2')
  assert.equal(document.querySelector('#gf-stock-preview').textContent, 'New total: 7')
})

test('typing a manual product rate cancels a stale catalog apply and keeps decoration separate', async () => {
  screen('#/estimates/new')
  const product = { id: 7, sku: 'FIX-P1', brand: 'Fixture', style: 'P1', name: 'Catalog tee', cost: 4, selling_price: 12, stock: 20, supplier: 'shop' }
  let payload
  api.get = async (path) => {
    if (path === '/api/contacts') return { contacts: [{ id: 1, name: 'Product Customer' }] }
    if (path === '/api/settings') return { settings: { tax_rate: 0, size_upcharges: '{}', estimate_terms: '', target_margin_pct: 0 } }
    if (path === '/api/decorations/picker') return { decorations: [] }
    if (path === '/api/products') return { garments: [product] }
    throw new Error(`Unexpected GET ${path}`)
  }
  api.post = async (path, body) => {
    assert.equal(path, '/api/estimates')
    payload = body
    return { id: 99, estimate_number: 'EST-99' }
  }

  await estimateEditor('new')
  change(document.querySelector('#contact'), '1')
  input(document.querySelector('[data-size="M"][data-i="0"]'), '2')
  change(document.querySelector('[data-product="0"]'), String(product.id))
  assert.equal(document.querySelector('[data-f="unit_price"]').value, '12')
  document.querySelector('[data-product-apply="0"]').click()
  input(document.querySelector('[data-f="unit_price"]'), '15')
  input(document.querySelector('[data-decoration-price="0"]'), '1.5')
  input(document.querySelector('[data-decoration-flat="0"]'), '4')
  assert.equal(document.querySelector('#tot').textContent, '$37.00')

  await document.querySelector('#save').onclick()
  assert.ok(payload, 'the estimate save completed')
  const line = payload.items[0]
  assert.equal(line.product_id, product.id)
  assert.equal(line.unit_price, 15)
  assert.equal(line.price_source, 'manual')
  assert.equal(line.apply_product_price, undefined, 'manual input cancels the stale apply flag')
  assert.equal(line.refresh_product_price, undefined)
  assert.equal(line.decoration_price, 1.5)
  assert.equal(line.decoration_flat, 4)
})

test('changing a product on a customer-supplied line keeps its zero garment charge', async () => {
  screen('#/estimates/5/edit')
  const first = { id: 7, sku: 'FIX-P1', brand: 'Fixture', style: 'P1', name: 'First tee', cost: 4, selling_price: 12, stock: 20, supplier: 'shop' }
  const second = { id: 8, sku: 'FIX-P2', brand: 'Fixture', style: 'P2', name: 'Second tee', cost: 5, selling_price: 20, stock: 10, supplier: 'shop' }
  const snapshot = (g) => ({ id: g.id, sku: g.sku, brand: g.brand, style: g.style, name: g.name, cost: g.cost, selling_price: g.selling_price, mockup_picture: null, mockup_picture_name: null })
  let payload
  api.get = async (path) => {
    if (path === '/api/contacts') return { contacts: [{ id: 1, name: 'Product Customer' }] }
    if (path === '/api/settings') return { settings: { tax_rate: 0, size_upcharges: '{}', estimate_terms: '', target_margin_pct: 0 } }
    if (path === '/api/decorations/picker') return { decorations: [] }
    if (path === '/api/products') return { garments: [first, second] }
    if (path === '/api/estimates/5') return {
      id: 5, estimate_number: 'EST-5', contact_id: 1, status: 'draft', tax_rate: 0, notes: '', terms_snapshot: '', edit_revision: 0,
      items: [{ description: 'Customer-supplied tees', detail: '', sizes: { M: 2 }, unit_price: 0, product_id: first.id, product_line_key: 'saved-line', product_snapshot: snapshot(first), product_sku: first.sku, product_name: first.name, product_cost: first.cost, product_price: first.selling_price, price_source: 'manual', decoration_pricing: { version: 1, customer_supplied: true, garment_price: 0, notes: '', locations: [], garment_only: true } }],
    }
    throw new Error(`Unexpected GET ${path}`)
  }
  api.put = async (path, body) => {
    assert.equal(path, '/api/estimates/5')
    payload = body
    return { id: 5, estimate_number: 'EST-5' }
  }

  await estimateEditor('5')
  assert.equal(document.querySelector('[data-customer-supplied="0"]').checked, true)
  change(document.querySelector('[data-product="0"]'), String(second.id))
  assert.equal(document.querySelector('[data-garment-price="0"]').value, '0')
  await document.querySelector('#save').onclick()
  assert.ok(payload, 'the estimate save completed')
  const line = payload.items[0]
  assert.equal(line.product_id, second.id)
  assert.equal(line.decoration_pricing.garment_price, 0)
  assert.equal(line.decoration_pricing.customer_supplied, true)
  assert.equal(line.unit_price, 0)
  assert.equal(line.price_source, 'manual')
})

test('a deleted catalog product remains explicit as a saved snapshot in the estimate editor', async () => {
  screen('#/estimates/6/edit')
  let payload
  api.get = async (path) => {
    if (path === '/api/contacts') return { contacts: [{ id: 1, name: 'Product Customer' }] }
    if (path === '/api/settings') return { settings: { tax_rate: 0, size_upcharges: '{}', estimate_terms: '', target_margin_pct: 0 } }
    if (path === '/api/decorations/picker') return { decorations: [] }
    if (path === '/api/products') return { garments: [] }
    if (path === '/api/estimates/6') return {
      id: 6, estimate_number: 'EST-6', contact_id: 1, status: 'draft', tax_rate: 0, notes: '', terms_snapshot: '', edit_revision: 0,
      items: [{ description: 'Historical tee', detail: '', sizes: { M: 2 }, unit_price: 12, product_id: 99, product_line_key: 'historical-line', product_snapshot: { id: 99, name: 'Deleted catalog tee', cost: 4, selling_price: 12 }, product_name: 'Deleted catalog tee', product_cost: 4, product_price: 12, price_source: 'product' }],
    }
    throw new Error(`Unexpected GET ${path}`)
  }
  api.put = async (path, body) => { payload = body; return { id: 6, estimate_number: 'EST-6' } }
  await estimateEditor('6')
  const select = document.querySelector('[data-product="0"]')
  assert.equal(select.value, '99')
  assert.match(select.selectedOptions[0].textContent, /Deleted catalog tee — saved snapshot/)
  await document.querySelector('#save').onclick()
  assert.equal(payload.items[0].product_id, 99)
  assert.equal(payload.items[0].product_snapshot.name, 'Deleted catalog tee')
})

test('catalog mockup downloads validate MIME/extension and stop at the byte limit without Content-Length', async () => {
  const originalFetch = globalThis.fetch
  try {
    let requested
    const bytes = new Uint8Array([1, 2, 3])
    globalThis.fetch = async (url, options) => {
      requested = { url, options }
      let read = false
      return { ok: true, headers: new Headers({ 'Content-Type': 'image/png' }), body: { getReader: () => ({
        read: async () => read ? { done: true } : (read = true, { done: false, value: bytes }),
        cancel: async () => {}, releaseLock() {},
      }) } }
    }
    const file = await productPhotoFile('saved photo.png', 'mislabelled.jpg', undefined)
    assert.equal(requested.url, '/uploads/saved%20photo.png')
    assert.equal(requested.options.credentials, 'same-origin')
    assert.equal(file.name, 'catalog-product.png', 'a misleading original extension is not trusted')
    assert.equal(file.type, 'image/png')
    assert.equal(file.size, 3)

    let cancelled = false, released = false
    globalThis.fetch = async () => ({ ok: true, headers: new Headers({ 'Content-Type': 'image/png' }), body: {
      cancel: async () => { cancelled = true },
      getReader: () => ({
        read: async () => ({ done: false, value: { byteLength: MOCKUP_LIMITS.inputBytes + 1 } }),
        cancel: async () => { cancelled = true }, releaseLock: () => { released = true },
      }),
    } })
    await assert.rejects(productPhotoFile('huge.png', 'huge.png'), /exceeds 10 MiB/)
    assert.equal(cancelled, true, 'the response stream is cancelled')
    assert.equal(released, true, 'the reader lock is released')

    cancelled = false
    globalThis.fetch = async () => ({ ok: true, headers: new Headers({ 'Content-Type': 'text/plain' }), body: { cancel: async () => { cancelled = true } } })
    await assert.rejects(productPhotoFile('not-image.png', 'not-image.png'), /not a PNG, JPEG or WebP/)
    assert.equal(cancelled, true)
  } finally { globalThis.fetch = originalFetch }
})

test('the board size-split line preserves product, SKU, decoration and stock identity fields', () => {
  const saved = {
    description: 'Old name', garment: 'Old name', sizes: { SM: 2 },
    product_id: 7, product_line_key: 'line-key', product_snapshot: { id: 7, sku: 'FIX-P1', cost: 4, selling_price: 12 },
    product_sku: 'FIX-P1', product_cost: 4, product_price: 12, skus: { SM: 'DIST-SM' },
    unit_price: 15, price_source: 'manual', decoration_price: 1.5, decoration_flat: 4,
  }
  const changed = sizeSplitLine(saved, 'New style text', { SM: 3 })
  assert.equal(changed.description, 'New style text')
  assert.equal(changed.garment, 'New style text')
  assert.deepEqual(changed.sizes, { SM: 3 })
  for (const key of ['product_id', 'product_line_key', 'product_snapshot', 'product_sku', 'product_cost', 'product_price', 'skus', 'unit_price', 'price_source', 'decoration_price', 'decoration_flat'])
    assert.deepEqual(changed[key], saved[key], key)
  assert.deepEqual(saved.sizes, { SM: 2 }, 'the saved input line is not mutated')
})

test('stock warnings stay together in one actionable alert', () => {
  assert.deepEqual(stockResultNotice({ stock_warnings: [' First product: stock is now -1. ', '', null, 'Second product: stock is now -2.'] }, 'Job saved'), {
    text: 'Job saved First product: stock is now -1. Second product: stock is now -2.',
    isError: true,
    warnings: ['First product: stock is now -1.', 'Second product: stock is now -2.'],
  })
  assert.deepEqual(stockResultNotice({ stock_warnings: [] }, 'Job saved'), { text: 'Job saved', isError: false, warnings: [] })
  assert.deepEqual(stockResultNotice(null, 'Job saved'), { text: 'Job saved', isError: false, warnings: [] })
})

test('a late drag warning does not remove the visible Undo control', async () => {
  screen('#/jobs')
  const pending = undoable('Moved to Complete', { delay: 60000 })
  pending.notify('Fixture tee: stock is now -1. Receive or correct stock.', true)
  const toast = document.querySelector('.toast.undo')
  assert.ok(toast.classList.contains('has-note'))
  assert.match(toast.textContent, /stock is now -1/)
  assert.equal(toast.querySelector('.toast-undo').textContent, 'Undo')
  pending.flush()
  assert.equal(document.querySelector('.toast'), null)
  await tick()
})

test('an ordinary toast settles a pending Undo before replacing its control', async () => {
  screen('#/jobs')
  let commits = 0
  const pending = undoable('Moved to Complete', { commit: () => { commits++ }, delay: 60000 })
  toast('Another result')
  assert.equal(commits, 1, 'the pending action is settled exactly once')
  assert.equal(document.querySelector('.toast.undo'), null)
  assert.equal(document.querySelector('.toast').textContent, 'Another result')
  pending.flush()
  assert.equal(commits, 1, 'the late flush cannot commit twice')
  await tick()
})

test('Floor Scan displays and announces a stock warning after the stage commit', async () => {
  screen('#/scan')
  const scanned = {
    id: 9, job_number: 'JOB-9', title: 'Scanned job', contact_name: 'Fixture customer', pieces: 2,
    decoration: '', due_date: null, stage: 'production', stage_label: 'Production', minutes_in_production: 0,
    stages: [{ key: 'production', label: 'Production' }, { key: 'complete', label: 'Complete' }], scans: [],
  }
  api.get = async (path) => {
    assert.equal(path, '/api/scan/JOB-9')
    return { ...scanned, next_stage: { key: 'complete', label: 'Complete' } }
  }
  api.post = async (path, body) => {
    assert.equal(path, '/api/scan')
    assert.deepEqual(body, { job_id: 9, to_stage: 'complete' })
    return { ...scanned, stage: 'complete', stage_label: 'Complete', next_stage: null,
      stock_warnings: ['Fixture tee: stock is now -1. Receive or correct stock.'] }
  }
  await scanView()
  document.querySelector('#scan-input').value = 'JOB-9'
  document.querySelector('#scan-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  await tick(); await tick()
  document.querySelector('.scan-advance').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await tick(); await tick()
  assert.match(document.querySelector('.scan-done').textContent, /Moved to Complete/)
  assert.match(document.querySelector('.toast.err').textContent, /stock is now -1/)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.match(document.querySelector('[aria-live="assertive"]').textContent, /stock is now -1/)
})

test('the catalog form accepts optional identity, free type, preferred vendors and multiple images', async () => {
  screen('#/products')
  const catalog = { garments: [], byBrand: {}, count: 0, suppliers: {}, removable: {} }
  let written, uploaded
  api.get = async (path) => { if (path === '/api/products') return catalog; throw new Error(`Unexpected GET ${path}`) }
  api.post = async (path, body) => { written = { path, body }; return { garment: { id: 55, ...body, stock: Number(body.stock) || 0 } } }
  api.req = async (method, path, body) => { uploaded = { method, path, body }; return { garment: { id: 55 } } }
  await productsView()
  document.querySelector('#g-add').click()
  assert.ok(document.querySelector('.modal').classList.contains('product-modal'))
  assert.ok(document.querySelector('.product-form'))
  assert.match(document.querySelector('label[for="gf-brand"]').textContent, /optional/i)
  assert.match(document.querySelector('label[for="gf-style"]').textContent, /optional/i)
  assert.equal(document.querySelector('#gf-type').tagName, 'INPUT')
  input(document.querySelector('#gf-name'), 'Custom workwear')
  input(document.querySelector('#gf-type'), 'Work Wear')
  let rows = document.querySelectorAll('.gf-vendor-row')
  input(rows[0].querySelector('[data-vendor-name]'), 'Vendor A')
  input(rows[0].querySelector('[data-vendor-cost]'), '4.25')
  document.querySelector('#gf-vendor-add').click()
  rows = document.querySelectorAll('.gf-vendor-row')
  input(rows[1].querySelector('[data-vendor-name]'), 'Vendor B')
  input(rows[1].querySelector('[data-vendor-sku]'), 'B-100')
  input(rows[1].querySelector('[data-vendor-cost]'), '6.50')
  rows[1].querySelector('[data-vendor-preferred]').checked = true
  rows[1].querySelector('[data-vendor-preferred]').dispatchEvent(new window.Event('change', { bubbles: true }))
  const picture = document.querySelector('#gf-picture')
  Object.defineProperty(picture, 'files', { configurable: true, value: [new window.File(['one'], 'front.png', { type: 'image/png' }), new window.File(['two'], 'back.png', { type: 'image/png' })] })
  await document.querySelector('#gf-save').onclick()
  await tick()
  assert.equal(written.path, '/api/garments')
  assert.equal(written.body.brand, ''); assert.equal(written.body.style, '')
  assert.equal(written.body.type, 'Work Wear')
  const vendors = JSON.parse(written.body.vendors)
  assert.equal(vendors.length, 2)
  assert.equal(vendors[0].is_preferred, false); assert.equal(vendors[1].is_preferred, true)
  assert.equal(vendors[1].cost_price, 6.5)
  assert.equal(uploaded.path, '/api/garments/55/pictures')
  assert.equal(uploaded.body.getAll('files').length, 2)
})

test('the catalog gallery accumulates separate one-file picker results before saving', async () => {
  screen('#/products')
  const catalog = { garments: [], byBrand: {}, count: 0, suppliers: {}, removable: {} }
  let uploaded
  api.get = async (path) => { if (path === '/api/products') return catalog; throw new Error(`Unexpected GET ${path}`) }
  api.post = async (path, body) => ({ garment: { id: 56, ...body, stock: Number(body.stock) || 0 } })
  api.req = async (method, path, body) => { uploaded = { method, path, body }; return { garment: { id: 56 } } }

  await productsView()
  document.querySelector('#g-add').click()
  input(document.querySelector('#gf-name'), 'One-at-a-time gallery')
  input(document.querySelector('#gf-cost'), '3.50')
  const picture = document.querySelector('#gf-picture')
  assert.equal(picture.multiple, true)
  const chooseOne = (name, contents) => {
    Object.defineProperty(picture, 'files', { configurable: true, value: [new window.File([contents], name, { type: 'image/png' })] })
    picture.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  chooseOne('front.png', 'front')
  chooseOne('back.png', 'back')

  const pending = document.querySelector('#gf-picture-pending')
  assert.match(pending.textContent, /2 images selected for upload/)
  assert.match(pending.textContent, /front\.png/)
  assert.match(pending.textContent, /back\.png/)
  await document.querySelector('#gf-save').onclick()
  await tick()
  assert.equal(uploaded.path, '/api/garments/56/pictures')
  assert.deepEqual(uploaded.body.getAll('files').map((file) => file.name), ['front.png', 'back.png'])
})

test('catalog and stock history expose labeled mobile cards without losing product actions', async () => {
  screen('#/products')
  const product = {
    id: 7, brand: 'Fixture', style: 'P1', name: 'Responsive tee', type: 'Workwear', stock: 4,
    cost: 3.5, selling_price: 12, supplier: 'shop', preferred_vendor: { vendor_name: 'Vendor A' },
    mockup_picture_url: null, images: [{ id: 1, filename: 'front.png', url: '/uploads/front.png' }],
  }
  api.get = async (path) => {
    if (path === '/api/products') return { garments: [product], byBrand: { Fixture: [product] }, count: 1, suppliers: {}, removable: {} }
    if (path === '/api/garments/7/stock') return { garment: product, movements: [{ created_at: '2026-12-19T12:00:00Z', reason: 'receipt', reference: 'PO-7', delta: 4, quantity_before: 0, quantity_after: 4, actor: 'Fixture user' }] }
    throw new Error(`Unexpected GET ${path}`)
  }

  await productsView()
  assert.ok(document.querySelector('.products-page'))
  assert.ok(document.querySelector('.product-lookup-controls'))
  const catalog = document.querySelector('.products-table')
  assert.ok(catalog.classList.contains('stack'))
  assert.ok(!catalog.classList.contains('fit'))
  assert.ok(catalog.querySelector('.product-identity-row .product-thumb img'))
  assert.deepEqual([...catalog.querySelectorAll('tbody tr:first-child td')].map((cell) => cell.dataset.label), ['Product', 'On hand', 'Cost', 'Selling', 'Source / basis', 'Actions'])
  assert.ok(catalog.querySelector('[data-edit="7"]'))
  assert.ok(catalog.querySelector('[data-stock="7"]'))

  document.querySelector('[data-stock="7"]').click()
  await tick()
  const history = document.querySelector('.stock-history-table')
  assert.ok(history.classList.contains('stack'))
  assert.ok(document.querySelector('.modal').classList.contains('product-modal'))
  assert.deepEqual([...history.querySelectorAll('tbody tr:first-child td')].map((cell) => cell.dataset.label), ['When', 'Reason', 'Reference', 'Change', 'Before', 'After', 'By'])
  document.querySelector('.modal-h [data-close]').click()
})

test('lookup results keep their field labels when the table becomes mobile cards', async () => {
  screen('#/products')
  api.get = async (path) => {
    if (path === '/api/products') return { garments: [], byBrand: {}, count: 0, suppliers: {}, removable: {} }
    if (path.startsWith('/api/suppliers/lookup?')) return { source: 'Built-in catalog', live: false, products: [{ sku: 'G500', name: 'Heavyweight tee', brand: 'Gildan', type: 'Tee', cost: 4.2 }] }
    throw new Error(`Unexpected GET ${path}`)
  }
  await productsView()
  input(document.querySelector('#lookup'), 'G500')
  document.querySelector('#go').click()
  await tick()

  const lookup = document.querySelector('.lookup-table')
  assert.ok(lookup.classList.contains('stack'))
  assert.deepEqual([...lookup.querySelectorAll('tbody tr:first-child td')].map((cell) => cell.dataset.label), ['SKU/Style', 'Name', 'Type', 'Cost'])
})

test('staff products screen shows stock + selling price only, with a stock-count editor', async () => {
  screen('#/products')
  window.__me = { role: 'staff', can_manage: false }
  // Cost is included in the fixture on purpose: the staff screen must never render it.
  const product = { id: 7, sku: 'FIX-P1', brand: 'Fixture', style: 'P1', name: 'Catalog tee', cost: 987.65, selling_price: 12, stock: 5, supplier: 'shop', vendors: [], preferred_vendor: null }
  const writes = []
  api.get = async (path) => {
    if (path === '/api/products') return { garments: [product], byBrand: { Fixture: [product] }, count: 1, suppliers: {}, removable: {} }
    throw new Error(`Unexpected GET ${path}`)
  }
  api.put = async (path, body) => { writes.push({ path, body }); return { garment: { ...product, stock: body.stock } } }
  await productsView()
  const view = document.querySelector('#view')
  assert.equal(view.querySelector('.product-cost'), null, 'no cost column for staff')
  assert.equal(view.querySelector('[data-edit]'), null, 'no full edit button for staff')
  assert.equal(view.querySelector('#g-add'), null, 'no add-product button for staff')
  assert.equal(view.querySelector('#lookup'), null, 'no supplier style lookup for staff')
  assert.equal(view.querySelector('[data-stock]'), null, 'no stock history button for staff')
  assert.doesNotMatch(view.textContent, /987\.65/, 'the purchase cost never renders')
  assert.match(view.textContent, /12/, 'the selling price is shown')
  assert.deepEqual([...view.querySelectorAll('thead th')].map((th) => th.textContent.trim()), ['Product', 'On hand', 'Selling'])

  const inputEl = view.querySelector('[data-stock-input="7"]')
  assert.ok(inputEl, 'the stock count is editable inline')
  input(inputEl, '9')
  await view.querySelector('[data-stock-save="7"]').onclick()
  await tick()
  assert.deepEqual(writes, [{ path: '/api/garments/7/stock', body: { stock: 9 } }],
    'saving sends only the stock count to the stock-only endpoint')
})
