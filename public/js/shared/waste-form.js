import { api, $, $$, esc, money, modal, closeModal, promptModal, onceClick, toast, relTime, shopLocale } from '../core.js'
import { roundMoney } from './pricing.js'
import { WASTE_REASONS, WASTE_COSTS, wasteReason, wasteStatus, wastePieces, wasteQuantity } from './waste.js'

/**
 * The one damage form. The job page, the department work sheet, Floor Mode and the Waste & Damage
 * tab all open this, so an entry is typed once and looks the same wherever it started.
 *
 * Staff see what happened and nothing about money. A manager also sees the cost of one piece, part
 * by part, already filled in where the shop has saved a price.
 */

const STATUS_TONE = { pending: 'amber', approved: 'green', rejected: 'gray', void: 'gray' }
export const wastePill = (status) => `<span class="pill ${STATUS_TONE[status] || 'gray'}">${esc(wasteStatus(status))}</span>`

const utcDate = (stamp) => new Date(`${String(stamp).replace(' ', 'T')}Z`)
export const wasteWhen = (stamp) => { const d = utcDate(stamp); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(shopLocale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) }
export const wasteDecoration = (row) => [row.decoration, row.decoration_subtype].filter(Boolean).join(' · ')

/** A Date as the value a datetime-local box holds: this device's clock, to the minute. */
const localStamp = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}` }
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()
const option = (value, label, chosen) => `<option value="${esc(value)}"${chosen ? ' selected' : ''}>${esc(label)}</option>`
const unique = (names) => names.filter((n, i) => names.findIndex((x) => same(x, n)) === i)
/** "No machine", "No product": a real answer. An empty value means nobody has answered yet. */
const NONE = 'none:'
/** What the job says for one field. One answer is taken, none is "No …", and several are asked. */
const fromJob = (answers) => (answers.length > 1 ? '' : String(answers[0] || '') || NONE)
const blank = (kind, value) => (value ? '' : option('', `Choose a ${kind}`, true)) + option(NONE, `No ${kind}`, value === NONE)
const group = (label, options) => (options ? `<optgroup label="${esc(label)}">${options}</optgroup>` : '')

const COST_HELP = {
  catalog: () => 'From the product cost in your catalog',
  customer_supplied: () => 'The customer supplied the blanks',
  no_price: () => 'This product has no cost saved',
  no_product: () => 'Choose a catalog product to fill this in',
  job_costs: () => "From this job's cost sheet",
  last_approved: () => 'Same as the last approved entry for this decoration',
  not_set: () => 'Type what ink or film costs for one piece',
  machine_rate: (c) => `Machine hourly cost ÷ ${c.per_hour} pieces an hour`,
  no_machine_rate: () => 'This machine has no hourly cost saved',
  no_machine: () => 'Choose a machine to fill this in',
  staff_rate: (c) => `Staff hourly cost ÷ ${c.per_hour} pieces an hour`,
  no_staff_rate: () => 'Choose a person with an hourly cost saved',
}

/**
 * A phone photo made small enough for shop wifi: 1600px on its long side, as a JPEG. Redrawing it
 * also drops the location the camera wrote into it. A browser that cannot do this sends the
 * original, and the server's own limits decide.
 */
async function smallPhoto(file) {
  try {
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, 1600 / Math.max(picture.width, picture.height)), canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(picture.width * scale)); canvas.height = Math.max(1, Math.round(picture.height * scale))
    canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height)
    picture.close()
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    return blob ? new File([blob], 'damage.jpg', { type: 'image/jpeg' }) : file
  } catch { return file }
}

/** Report damage. On a job the job is fixed; a manager may also start from the tab with none. */
export async function reportDamage({ jobId = null, onSaved } = {}) {
  let options
  try { options = await api.get('/api/waste/options' + (jobId ? `?job=${jobId}` : '')) } catch (e) { toast(e.message, true); return }
  const job = options.job
  form({
    options, onSaved, title: 'Report damage',
    entry: { status: 'new', occurred_at: null, job_id: job?.id || null, job_number: job?.job_number || '', member_id: options.me.id },
  })
}

/** Open a saved entry to check, correct, approve, reject or void it. Managers only. */
export async function openWasteEntry(id, onSaved) {
  try {
    const detail = await api.get(`/api/waste/${id}`)
    const options = await api.get('/api/waste/options' + (detail.entry.job_id ? `?job=${detail.entry.job_id}` : ''))
    form({ options, onSaved, entry: detail.entry, detail, title: detail.entry.status === 'pending' ? 'Check this damage report' : `Damage #${id}` })
  } catch (e) { toast(e.message, true) }
}

function form({ options, entry, detail = null, title, onSaved }) {
  const manager = options.can_manage, fresh = entry.status === 'new', closed = entry.status === 'void'
  const fixedJob = fresh && !!entry.job_id
  // One key per open form. A send that is repeated because the wifi dropped the answer is then
  // recognised by the server instead of being counted as a second loss.
  const requestKey = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  let job = options.job, lookup = 0
  const help = (id, words) => `<p class="wst-help" id="${id}">${words}</p>`

  /** The job's own choices first, then everything else. */
  const listed = (onJob, rest, all) => (onJob ? group('On this job', onJob) + group(all, rest) : rest)
  const opts = (list, value) => list.map(([v, label]) => option(v, label, same(v, value))).join('')

  const jobDecorations = () => unique((job?.decorations || []).map((d) => d.decoration))
  const jobSubtypes = (name) => unique((job?.decorations || []).filter((d) => same(d.decoration, name)).map((d) => d.subtype))
  const decorationOptions = (value) => {
    const onJob = jobDecorations(), rest = unique([...options.decorations.map((d) => d.name), entry.decoration].filter((n) => n && !onJob.some((o) => same(o, n))))
    const pairs = (list) => list.map((n) => [n, n])
    return blank('decoration', value) + listed(opts(pairs(onJob), value), opts(pairs(rest), value), 'All decorations')
  }
  const subtypesFor = (name) => unique([
    ...jobSubtypes(name),
    ...(options.decorations.find((d) => same(d.name, name))?.subtypes || []),
    ...(same(entry.decoration, name) ? [entry.decoration_subtype] : []),
  ].filter(Boolean))
  const machineOptions = (value) => {
    const pairs = (list) => list.map((m) => [m.id, m.name]), onJob = (m) => !!job?.machine_ids.includes(m.id)
    const gone = entry.machine_id && !options.machines.some((m) => m.id === entry.machine_id) ? opts([[entry.machine_id, entry.machine_name]], value) : ''
    return blank('machine', value) + gone + listed(opts(pairs(options.machines.filter(onJob)), value), opts(pairs(options.machines.filter((m) => !onJob(m))), value), 'All machines') + option('other', 'Other machine…', value === 'other')
  }
  /** A garment typed on the job in words, when it is not a product in the catalog. */
  const jobGarment = () => (!job?.product_ids.length && job?.garment ? `text:${job.garment}` : '')
  const productOptions = (value) => {
    const pairs = (list) => list.map((p) => [`id:${p.id}`, p.sku && !p.name.includes(p.sku) ? `${p.name} (${p.sku})` : p.name]), onJob = (p) => !!job?.product_ids.includes(p.id)
    const typed = unique([!entry.garment_id && entry.product_name ? `text:${entry.product_name}` : '', jobGarment()].filter(Boolean)).map((t) => [t, t.slice(5)])
    const gone = entry.garment_id && !options.products.some((p) => p.id === entry.garment_id) ? [[`id:${entry.garment_id}`, entry.product_name]] : []
    return blank('product', value) + opts([...gone, ...typed], value) + listed(opts(pairs(options.products.filter(onJob)), value), opts(pairs(options.products.filter((p) => !onJob(p))), value), 'All products')
  }
  const personGone = entry.member_name && !options.members.some((m) => m.id === entry.member_id)
  const when = entry.occurred_at ? utcDate(entry.occurred_at) : new Date()

  const body = `<form class="wst-form" id="wst-form" novalidate><fieldset class="wst-set"${closed ? ' disabled' : ''}><legend class="sr-only">What happened</legend>
    ${entry.decision_note ? `<p class="wst-note"><strong>${esc(wasteStatus(entry.status))} by ${esc(entry.decided_by || '')}:</strong> ${esc(entry.decision_note)}</p>` : ''}
    ${fixedJob ? `<p class="wst-job"><strong>${esc(job.job_number)}</strong> ${esc(job.title || '')}</p>`
      : manager ? `<div class="field"><label for="wst-job">Job number (optional)</label><input class="input" id="wst-job" autocomplete="off" placeholder="Leave empty if it was not for a job" value="${esc(entry.job_number)}" aria-describedby="wst-job-help">${help('wst-job-help', esc(job?.title || (entry.job_number && !entry.job_id ? 'This job was deleted. Its number is kept here.' : 'Type a number to fill in its decoration, machine and product.')))}</div>` : ''}
    <div class="grid2">
      <div class="field"><label for="wst-qty">Quantity damaged</label><input class="input" id="wst-qty" type="text" autocomplete="off" maxlength="60" required placeholder="5 or 5 pcs" value="${esc(entry.quantity ?? '')}" aria-describedby="wst-qty-help"><p class="wst-help" id="wst-qty-help" aria-live="polite"></p></div>
      <div class="field"><label for="wst-reason">Reason</label><select class="input" id="wst-reason" required>${option('', 'Choose a reason', !entry.reason)}${WASTE_REASONS.map(([k, l]) => option(k, l, entry.reason === k)).join('')}</select></div>
      <div class="field"><label for="wst-decoration">Decoration</label><select class="input" id="wst-decoration" required></select></div>
      <div class="field"><label for="wst-subtype">Sub type</label><select class="input" id="wst-subtype" required></select></div>
      <div class="field"><label for="wst-machine">Machine</label><select class="input" id="wst-machine" required></select>
        <input class="input wst-other" id="wst-machine-name" aria-label="Machine name" maxlength="120" placeholder="Machine name" value="${esc(entry.machine_id ? '' : entry.machine_name || '')}" hidden></div>
      <div class="field"><label for="wst-product">Product</label><select class="input" id="wst-product" required></select></div>
      <div class="field"><label for="wst-when">When it happened</label><input class="input" id="wst-when" type="datetime-local" required value="${localStamp(when)}"></div>
      <div class="field">${manager ? `<label for="wst-member">Staff</label><select class="input" id="wst-member">${option('', 'Not known', entry.member_id === null || entry.member_id === undefined)}${options.members.map((m) => option(m.id, m.name, m.id === entry.member_id)).join('')}${personGone ? option(entry.member_id, entry.member_name, true) : ''}</select>`
        : `<span class="lbl">Staff</span><p class="wst-me">${esc(options.me.name)}</p>`}</div>
    </div>
    <div class="field"><label for="wst-note">Note (optional)</label><textarea class="input" id="wst-note" rows="2" maxlength="1000">${esc(entry.note || '')}</textarea></div>
    ${entry.photo_url ? `<a class="wst-photo" href="${esc(entry.photo_url)}" target="_blank" rel="noopener"><img src="${esc(entry.photo_url)}" alt="Photo of the damage"></a>` : ''}
    ${closed ? '' : `<div class="field"><label for="wst-photo">${entry.photo_url ? 'Replace photo' : 'Photo (optional)'}</label><input class="input" id="wst-photo" type="file" accept="image/png,image/jpeg,image/webp"></div>`}
    ${manager ? costSection(entry) : ''}
    ${detail?.events.length ? `<details class="wst-history"><summary>History</summary><ul>${detail.events.map((e) => `<li>${esc(e.action[0].toUpperCase() + e.action.slice(1))} by ${esc(e.actor)} · ${esc(relTime(e.created_at))}${e.detail && e.action !== 'recosted' ? `<br><span class="dim">${esc(e.detail)}</span>` : ''}</li>`).join('')}</ul></details>` : ''}
  </fieldset></form>`

  const cancel = `<button class="btn ghost" type="button" data-close>${closed ? 'Close' : 'Cancel'}</button>`
  const footer = `<p class="wst-error" id="wst-error" role="alert" hidden></p>${closed ? cancel
    : fresh ? `${cancel}<button class="btn primary" type="button" id="wst-save">${manager ? 'Save damage' : 'Send to manager'}</button>`
      : entry.status === 'approved' ? `<button class="btn danger" type="button" id="wst-void">Void</button>${cancel}<button class="btn primary" type="button" id="wst-save">Save changes</button>`
        : `${entry.status === 'pending' ? '<button class="btn danger" type="button" id="wst-reject">Reject</button>' : ''}${cancel}${entry.status === 'pending' ? '<button class="btn ghost" type="button" id="wst-save">Save for later</button>' : ''}<button class="btn primary" type="button" id="wst-approve">Approve</button>`}`

  modal({
    title, body, footer, wide: manager,
    onMount: (bg) => {
      const q = (id) => $(`#wst-${id}`, bg)
      const say = (message) => { const box = q('error'); box.textContent = message; box.hidden = !message }
      const picked = (id) => (q(id).value === NONE ? '' : q(id).value)
      const drawSubtypes = (value) => {
        const name = picked('decoration'), list = subtypesFor(name)
        q('subtype').innerHTML = name || q('decoration').value ? blank('sub type', value) + opts(list.map((n) => [n, n]), value) : option('', 'Choose a decoration first', true)
        q('subtype').disabled = !list.length
      }
      const drawMachine = (value) => { q('machine').innerHTML = machineOptions(value); q('machine-name').hidden = value !== 'other' }

      /* A person's own choice stays. Every other field says what the job says. */
      const chosen = new Set([entry.decoration && 'decoration', entry.decoration && 'subtype', entry.machine_name && 'machine', entry.product_name && 'product'].filter(Boolean))
      const fillFromJob = () => {
        if (!chosen.has('decoration')) { q('decoration').innerHTML = decorationOptions(fromJob(jobDecorations())); drawSubtypes(fromJob(jobSubtypes(picked('decoration')))) }
        else { const kept = q('subtype').value; q('decoration').innerHTML = decorationOptions(q('decoration').value); drawSubtypes(chosen.has('subtype') ? kept : fromJob(jobSubtypes(picked('decoration')))) }
        drawMachine(chosen.has('machine') ? q('machine').value : fromJob(job?.machine_ids || []))
        const product = job?.product_ids.length ? fromJob(job.product_ids.map((id) => `id:${id}`)) : jobGarment() || NONE
        q('product').innerHTML = productOptions(chosen.has('product') ? q('product').value : product)
      }
      if (fresh) fillFromJob()
      else {
        q('decoration').innerHTML = decorationOptions(entry.decoration || NONE)
        drawSubtypes(entry.decoration_subtype || NONE)
        drawMachine(entry.machine_id ? String(entry.machine_id) : entry.machine_name ? 'other' : NONE)
        q('product').innerHTML = productOptions(entry.garment_id ? `id:${entry.garment_id}` : entry.product_name ? `text:${entry.product_name}` : NONE)
      }
      const machineId = () => (/^\d+$/.test(q('machine').value) ? Number(q('machine').value) : null)
      const memberId = () => (manager && q('member').value !== '' ? Number(q('member').value) : null)
      const garmentId = () => (q('product').value.startsWith('id:') ? Number(q('product').value.slice(3)) : null)

      const readQuantity = () => {
        const typed = q('qty').value.trim(), pieces = wastePieces(typed)
        q('qty').setCustomValidity(pieces ? '' : 'Not a number of pieces')
        // Said back only when words were typed with the number, so a misread is seen before it is sent.
        q('qty-help').textContent = pieces && !/^\d+$/.test(typed) ? `Counts as ${pieces} piece${pieces === 1 ? '' : 's'}` : ''
        return pieces || 0
      }
      readQuantity()

      /* ---- money, managers only ---- */
      // Blanks the customer supplied were never the shop's stock, so spoiling them takes none.
      const tickStock = () => { if (manager) q('stock').checked = !!garmentId() && !job?.customer_supplied }
      if (entry.status !== 'approved' && !closed) tickStock()
      const typed = new Set()
      if (detail && entry.status === 'approved') for (const [key] of WASTE_COSTS) typed.add(key)
      let costRun = 0
      const drawTotal = () => {
        if (!manager) return
        const each = roundMoney(WASTE_COSTS.reduce((n, [key]) => n + (Number(q(key).value) || 0), 0)), qty = readQuantity()
        q('total').textContent = money(roundMoney(qty * each))
        q('sum').textContent = `${qty} piece${qty === 1 ? '' : 's'} × ${money(each)} each`
        const stock = q('stock')
        stock.disabled = closed || !garmentId()
        q('stock-text').textContent = garmentId() ? `Take ${qty || 'these'} piece${qty === 1 ? '' : 's'} out of stock` : 'Choose a catalog product to take it out of stock'
      }
      const paintCosts = (costs) => {
        for (const [key] of WASTE_COSTS) {
          const c = costs[key]
          if (!typed.has(key)) q(key).value = c.unit ?? ''
          q(`${key}-help`).textContent = typed.has(key) ? 'Your own figure' : COST_HELP[c.source]?.(c) || ''
        }
        drawTotal()
      }
      const fetchCosts = async () => {
        if (!manager || closed) return
        const run = ++costRun, query = new URLSearchParams({ job: job?.id || '', machine: machineId() ?? '', member: memberId() ?? '', product: garmentId() ?? '', decoration: picked('decoration'), subtype: picked('subtype'), entry: entry.id || '' })
        try { const { costs } = await api.get(`/api/waste/costs?${query}`); if (run === costRun && bg.isConnected) paintCosts(costs) } catch (e) { if (run === costRun && bg.isConnected) say(`The costs could not be filled in. ${e.message}`) }
      }
      if (manager) {
        for (const [key] of WASTE_COSTS) q(key).addEventListener('input', () => { typed.add(key); q(`${key}-help`).textContent = 'Your own figure'; drawTotal() })
        q('suggest')?.addEventListener('click', () => { typed.clear(); fetchCosts() })
        if (closed) drawTotal(); else fetchCosts()
      }

      /* ---- fields that change other fields ---- */
      q('qty').addEventListener('input', () => { readQuantity(); drawTotal() })
      q('decoration').addEventListener('change', () => {
        chosen.add('decoration'); chosen.delete('subtype')
        drawSubtypes(fromJob(jobSubtypes(picked('decoration'))))
        fetchCosts()
      })
      q('subtype').addEventListener('change', () => { chosen.add('subtype'); fetchCosts() })
      q('member')?.addEventListener('change', fetchCosts)
      q('product').addEventListener('change', () => { chosen.add('product'); tickStock(); drawTotal(); fetchCosts() })
      q('machine').addEventListener('change', () => {
        chosen.add('machine')
        const other = q('machine').value === 'other'
        q('machine-name').hidden = !other
        if (other) q('machine-name').focus()
        fetchCosts()
      })
      const findJob = async () => {
        const code = q('job').value.trim(), run = ++lookup, hint = q('job-help')
        if (code === (job?.job_number || (entry.job_id ? '' : entry.job_number))) return
        try {
          const id = code ? (await api.get(`/api/scan/${encodeURIComponent(code)}`)).id : null
          const next = id ? await api.get(`/api/waste/options?job=${id}`) : null
          if (run !== lookup || !bg.isConnected) return
          job = next?.job || null
          if (next) options = { ...options, machines: next.machines }
          if (job) q('job').value = job.job_number
          hint.textContent = job ? job.title || '' : 'Not on a job.'
          fillFromJob()
          if (entry.status !== 'approved') tickStock()
          drawTotal(); fetchCosts()
        } catch (e) { if (run === lookup && bg.isConnected) { job = null; hint.textContent = e.message } }
      }
      let jobSearch = null
      q('job')?.addEventListener('change', () => { jobSearch = findJob() })

      /* ---- saving ---- */
      const collect = () => {
        const product = q('product').value
        return {
          job_id: job?.id || null,
          occurred_at: q('when').value ? new Date(q('when').value).toISOString() : '',
          quantity: q('qty').value.trim(), reason: q('reason').value,
          machine_id: machineId(), machine_name: q('machine').value === 'other' ? q('machine-name').value.trim() : '',
          decoration: picked('decoration'), decoration_subtype: picked('subtype'),
          garment_id: garmentId(), product_name: product.startsWith('text:') ? product.slice(5) : '',
          note: q('note').value,
          ...(manager ? { member_id: memberId(), take_stock: q('stock').checked && !q('stock').disabled, ...Object.fromEntries(WASTE_COSTS.map(([key]) => [key, q(key).value === '' ? null : Number(q(key).value)])) } : {}),
        }
      }
      const payload = async (data) => {
        const photo = q('photo')?.files?.[0]
        if (!photo) return data
        const send = new FormData(); send.append('entry', JSON.stringify(data)); send.append('photo', await smallPhoto(photo))
        return send
      }
      const save = async (extra = {}) => {
        say('')
        const wrong = $$('input,select,textarea', q('form')).find((f) => !f.disabled && !f.checkValidity())
        if (wrong) { say(({ 'wst-qty': 'Start with how many single pieces were damaged, for example 5 or 5 pcs.', 'wst-reason': 'Choose a reason.', 'wst-machine': 'This job used more than one machine. Choose one.', 'wst-decoration': 'This job has more than one decoration. Choose one.', 'wst-subtype': 'This job has more than one sub type. Choose one.', 'wst-product': 'This job has more than one product. Choose one.', 'wst-when': 'Enter the date and time it happened.' })[wrong.id] || 'Check the highlighted field.'); wrong.focus(); return }
        if (q('job')) {
          await jobSearch
          const code = q('job').value.trim()
          if (code && !job && !(entry.job_number && !entry.job_id && code === entry.job_number)) { say(`No job matches “${code}”. Correct the number, or clear it.`); q('job').focus(); return }
        }
        const data = collect()
        try {
          const out = fresh ? await api.post('/api/waste', await payload({ ...data, request_key: requestKey })) : await api.put(`/api/waste/${entry.id}`, await payload({ ...data, ...extra, revision: entry.revision }))
          closeModal()
          toast(!manager ? 'Damage reported. A manager will check it.' : extra.approve ? 'Approved and added to your losses.' : 'Damage saved.')
          onSaved?.(out)
        } catch (e) { if (bg.isConnected) say(e.message); else toast(e.message, true) }
      }
      const close = (path, words) => async () => {
        const reason = await promptModal(words)
        // The reason box replaced this form, so backing out of it reopens the entry.
        if (!reason) { openWasteEntry(entry.id, onSaved); return }
        try { const out = await api.post(`/api/waste/${entry.id}/${path}`, { revision: entry.revision, reason }); toast(words.done); onSaved?.(out) } catch (e) { toast(e.message, true) }
      }
      onceClick(q('save'), 'Saving…', () => save())
      onceClick(q('approve'), 'Approving…', () => save({ approve: true }))
      onceClick(q('reject'), '', close('reject', { title: 'Reject this report', label: 'Why is it rejected?', okLabel: 'Reject report', hint: 'It stays in the list but does not count as a loss.', done: 'Report rejected.' }))
      onceClick(q('void'), '', close('void', { title: 'Void this entry', label: 'Why is it voided?', okLabel: 'Void entry', hint: 'It leaves your totals, and any stock it took is put back.', done: 'Entry voided.' }))
      q('form').addEventListener('submit', (e) => e.preventDefault())
      if (fresh) setTimeout(() => { if (bg.isConnected) (q('job') || q('qty')).focus() }, 0)
    },
  })
}

function costSection(entry) {
  return `<section class="wst-money" aria-labelledby="wst-money-h"><div class="wst-money-h"><h4 id="wst-money-h">Amount lost</h4>${entry.status === 'approved' ? '<button class="btn ghost sm" type="button" id="wst-suggest">Work out again</button>' : ''}</div>
    <p class="wst-help">Cost of one piece, not its selling price. Change any figure that is wrong.</p>
    <div class="wst-costs">${WASTE_COSTS.map(([key, label]) => `<div class="field"><label for="wst-${key}">${esc(label)}</label><input class="input" id="wst-${key}" type="number" inputmode="decimal" min="0" step="any" value="${esc(entry[key] ?? '')}" aria-describedby="wst-${key}-help"><p class="wst-help" id="wst-${key}-help"></p></div>`).join('')}</div>
    <p class="wst-total" role="status"><strong id="wst-total"></strong><span id="wst-sum"></span></p>
    <label class="wst-check" for="wst-stock"><input type="checkbox" id="wst-stock"${entry.stock_quantity > 0 ? ' checked' : ''}> <span id="wst-stock-text"></span></label></section>`
}

/**
 * The damage already reported on a job, on the job page. Managers get every entry with its loss;
 * staff get their own, so they can see that a report arrived. Nothing is drawn when there is none.
 */
export async function mountJobDamage(host, jobId, onSaved) {
  if (!host) return
  let d
  // A side panel must not take the job page down with it.
  try { d = await api.get(`/api/waste/jobs/${jobId}`) } catch { return }
  if (!host.isConnected || !d.rows.length) { host.replaceChildren(); return }
  const manager = d.loss_amount !== undefined
  host.innerHTML = `<div class="card"><div class="card-h"><h3>${manager ? 'Damage on this job' : 'Damage you reported'}</h3><div class="spacer"></div>${manager ? `<strong>${money(d.loss_amount)} lost</strong>` : ''}</div><div class="card-b wst-list">
    ${d.rows.map((r) => `<div class="wst-row"><div><strong>${esc(wasteQuantity(r))} · ${esc(wasteReason(r.reason))}</strong><div class="dim">${[wasteWhen(r.occurred_at), r.machine_name, wasteDecoration(r)].filter(Boolean).map(esc).join(' · ')}</div></div>
      <div class="wst-row-end">${wastePill(r.status)}${manager ? `<button class="btn ghost sm" type="button" data-waste-open="${r.id}" aria-label="${r.status === 'pending' ? 'Check' : 'Open'} damage entry ${r.id}">${r.status === 'pending' ? 'Check' : 'Open'}</button>` : ''}</div></div>`).join('')}</div></div>`
  for (const b of $$('[data-waste-open]', host)) b.onclick = () => openWasteEntry(b.dataset.wasteOpen, onSaved)
}
