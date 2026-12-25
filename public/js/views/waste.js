import { api, $, $$, esc, money, money0, moneyShort, setPage, empty, skeleton, shopLocale } from '../core.js'
import { presets, niceMax } from './reports.js'
import { WASTE_REASONS, WASTE_STATUSES, wasteReason, wasteQuantity } from '../shared/waste.js'
import { reportDamage, openWasteEntry, wastePill, wasteWhen, wasteDecoration } from '../shared/waste-form.js'

/**
 * Waste & Damage: what is waiting for a decision, what was lost and why, and every entry.
 * Managers and the owner only; the API enforces it. Staff report from the job and Floor Mode.
 */

let visit = 0
const FILTERS = ['from', 'to', 'status', 'reason', 'q', 'page']
const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(shopLocale(), { month: 'short', day: 'numeric', year: 'numeric' })
const fmtMonth = (ym, style = 'short') => new Date(`${ym}-15T12:00:00`).toLocaleDateString(shopLocale(), { month: style, year: style === 'short' ? '2-digit' : 'numeric' })
const pcs = (n) => `${n} piece${n === 1 ? '' : 's'}`

export async function wasteView() {
  const request = ++visit, route = location.hash, params = new URLSearchParams(route.split('?')[1] || '')
  const query = new URLSearchParams()
  for (const k of FILTERS) if (params.get(k)) query.set(k, params.get(k))
  // A repaint after saving keeps the page where it is; only a first visit shows the skeleton.
  if (!$('#waste-page')) { setPage('Waste & Damage'); $('#view').innerHTML = skeleton('cards') }
  let d
  try { d = await api.get('/api/waste' + (query.toString() ? `?${query}` : '')) } catch (e) {
    if (request !== visit || route !== location.hash) return
    $('#view').innerHTML = empty('alert', 'Waste & Damage did not load', e.message, '<a class="btn ghost" href="#/waste">Back to this month</a>')
    return
  }
  if (request !== visit || route !== location.hash) return
  render(d, params.get('range') === 'custom')
}

function render(d, customOpen) {
  const list = presets(d.today)
  const active = customOpen ? null : list.find(([, , f, t]) => f === d.from && t === d.to)?.[0]
  const f = d.filters, s = d.summary
  const link = (changes) => {
    const next = { range: active || 'custom', from: d.from, to: d.to, ...f, page: '', ...changes }
    return `#/waste?${new URLSearchParams(Object.entries(next).filter(([, v]) => v))}`
  }
  const csv = `/api/waste/export.csv?${new URLSearchParams(Object.entries({ from: d.from, to: d.to, ...f }).filter(([, v]) => v))}`
  const filtered = !!(f.status || f.reason || f.q)
  setPage('Waste & Damage', '<button class="btn primary" id="waste-add">Add damage</button>')

  $('#view').innerHTML = `<div class="rpt wst" id="waste-page">
    ${d.pending.total ? `<section class="card rpt-card wst-pending"><div class="card-h"><h3>Waiting for you</h3><div class="spacer"></div><span class="rpt-sub">${d.pending.total} report${d.pending.total === 1 ? '' : 's'}</span></div>
      <div class="card-b wst-list">${d.pending.rows.map((r) => `<div class="wst-row">
        ${r.photo_url ? `<a class="wst-thumb" href="${esc(r.photo_url)}" target="_blank" rel="noopener"><img src="${esc(r.photo_url)}" alt="Photo of the damage" loading="lazy"></a>` : ''}
        <div class="wst-row-main"><strong>${esc(wasteQuantity(r))} · ${esc(wasteReason(r.reason))}</strong>
          <div>${[r.job_number, wasteDecoration(r), r.machine_name, r.product_name].filter(Boolean).map(esc).join(' · ')}</div>
          <div class="dim">${esc(r.reported_by)} · ${esc(wasteWhen(r.occurred_at))}${r.note ? ` · ${esc(r.note)}` : ''}</div></div>
        <div class="wst-row-end"><span class="wst-est">${r.estimate_complete ? `About ${money(r.estimated_loss)}` : r.estimated_loss > 0 ? `At least ${money(r.estimated_loss)}` : 'Cost not set'}</span><button class="btn primary sm" type="button" data-waste-id="${r.id}" aria-label="Check the report from ${esc(r.reported_by)}, ${esc(wasteQuantity(r))}">Check</button></div></div>`).join('')}
        ${d.pending.total > d.pending.rows.length ? `<p class="rpt-sub">Showing the oldest ${d.pending.rows.length}. The rest appear as you clear these.</p>` : ''}</div></section>` : ''}

    <div class="rpt-bar">
      <div class="rpt-chips" role="group" aria-label="Date range">
        ${list.map(([key, label, from, to]) => `<a class="rpt-chip${active === key ? ' on' : ''}" href="${esc(link({ range: key, from, to }))}"${active === key ? ' aria-current="true"' : ''}>${label}</a>`).join('')}
        <a class="rpt-chip${active ? '' : ' on'}" href="${esc(link({ range: 'custom' }))}"${active ? '' : ' aria-current="true"'}>Custom</a>
      </div>
      <form class="rpt-custom" id="waste-custom"${active ? ' hidden' : ''}>
        <label for="waste-from">From</label><input class="input" type="date" id="waste-from" name="from" value="${esc(d.from)}" required>
        <label for="waste-to">To</label><input class="input" type="date" id="waste-to" name="to" value="${esc(d.to)}" required>
        <button class="btn primary sm">Apply</button>
      </form>
      <p class="rpt-range">${fmtDay(d.from)} – ${fmtDay(d.to)}</p>
    </div>

    <div class="kpis rpt-kpis">
      ${kpi('Amount lost', money(s.loss_amount), 'Approved entries, at cost', s.loss_amount > 0 ? 'bad' : '')}
      ${kpi('Pieces lost', String(s.pieces), `${s.entries} approved ${s.entries === 1 ? 'entry' : 'entries'}`)}
      ${kpi('Costliest machine', d.by_machine[0]?.name || '—', d.by_machine[0] ? `${money(d.by_machine[0].loss_amount)} lost` : 'Nothing lost in this range', 'info')}
      ${kpi('Main reason', d.by_reason[0]?.name || '—', d.by_reason[0] ? `${money(d.by_reason[0].loss_amount)} lost` : 'Nothing lost in this range', 'info')}
    </div>

    <section class="card rpt-card"><div class="card-h"><h3>Loss by month</h3></div><div class="card-b">${chart(d.by_month)}</div></section>
    <div class="wst-split">${breakdown('By machine', d.by_machine, s)}${breakdown('By reason', d.by_reason, s)}${breakdown('By product', d.by_product, s)}${breakdown('By decoration', d.by_decoration, s)}</div>

    <section class="card rpt-card"><div class="card-h"><h3>All entries</h3><div class="spacer"></div><a class="btn ghost sm" href="${esc(csv)}" download>Download CSV</a></div>
      <form class="wst-filter" id="waste-filter" role="search">
        <div class="field"><label for="waste-q">Search</label><input class="input" type="search" id="waste-q" name="q" value="${esc(f.q)}" placeholder="Job, machine, product or name"></div>
        <div class="field"><label for="waste-status">Status</label><select class="input" id="waste-status" name="status"><option value="">All</option>${WASTE_STATUSES.map(([k, l]) => `<option value="${k}"${f.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label for="waste-reason">Reason</label><select class="input" id="waste-reason" name="reason"><option value="">All</option>${WASTE_REASONS.map(([k, l]) => `<option value="${k}"${f.reason === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <button class="btn ghost">Search</button>${filtered ? `<a class="btn ghost" href="${esc(link({ status: '', reason: '', q: '' }))}">Clear</a>` : ''}
      </form>
      ${d.rows.length ? `<div class="tbl-wrap"><table class="tbl stack wst-tbl"><thead><tr><th scope="col">When</th><th scope="col">Job and product</th><th scope="col">Machine</th><th scope="col">Decoration</th><th scope="col">Reason and staff</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Amount lost</th><th scope="col">Status</th></tr></thead><tbody>
        ${d.rows.map((r) => `<tr><td><button class="wst-open" type="button" data-waste-id="${r.id}">${esc(wasteWhen(r.occurred_at))}</button></td>
          <td data-label="Job and product">${r.job_id ? `<a href="#/jobs/${r.job_id}">${esc(r.job_number)}</a>` : esc(r.job_number || 'No job')}${under(r.product_name)}</td>
          <td data-label="Machine">${esc(r.machine_name || '—')}</td>
          <td data-label="Decoration">${esc(r.decoration || '—')}${under(r.decoration_subtype)}</td>
          <td data-label="Reason and staff">${esc(wasteReason(r.reason))}${under(r.member_name)}</td>
          <td class="num wst-typed" data-label="Quantity">${esc(r.quantity)}</td>
          <td class="num" data-label="Amount lost">${r.status === 'approved' ? money(r.loss_amount) : '—'}</td>
          <td data-label="Status">${wastePill(r.status)}</td></tr>`).join('')}</tbody></table></div>
        ${d.pages > 1 ? `<nav class="wst-pages" aria-label="Pages of entries">${d.page > 1 ? `<a class="btn ghost sm" href="${esc(link({ page: d.page - 1 }))}">Newer</a>` : ''}<span class="rpt-sub">Page ${d.page} of ${d.pages} · ${d.total} entries</span>${d.page < d.pages ? `<a class="btn ghost sm" href="${esc(link({ page: d.page + 1 }))}">Older</a>` : ''}</nav>` : ''}`
        : `<p class="rpt-none">${filtered ? 'No entry matches these filters.' : 'No damage recorded in this range. Staff report it from the job page, or add it here.'}</p>`}
    </section></div>`

  const again = () => { if (location.hash.startsWith('#/waste')) wasteView() }
  $('#waste-add').onclick = () => reportDamage({ onSaved: again })
  for (const b of $$('[data-waste-id]', $('#waste-page'))) b.onclick = () => openWasteEntry(b.dataset.wasteId, again)
  const go = (hash) => { if (location.hash === hash) wasteView(); else location.hash = hash }
  $('#waste-custom').onsubmit = (e) => {
    e.preventDefault()
    const a = $('#waste-from').value, b = $('#waste-to').value
    if (a && b) go(link({ range: 'custom', from: a <= b ? a : b, to: a <= b ? b : a }))
  }
  const filter = $('#waste-filter')
  const apply = () => go(link({ q: $('#waste-q').value.trim(), status: $('#waste-status').value, reason: $('#waste-reason').value }))
  filter.onsubmit = (e) => { e.preventDefault(); apply() }
  $('#waste-status').onchange = apply
  $('#waste-reason').onchange = apply
}

const under = (text) => (text ? `<div class="rpt-sub">${esc(text)}</div>` : '')
const kpi = (label, value, sub, tone = '') => `<div class="kpi${tone ? ` ${tone}` : ''}"><div class="lbl">${esc(label)}</div><div class="val">${esc(value)}</div><div class="sub">${esc(sub)}</div></div>`

function breakdown(title, rows, summary) {
  const share = (r) => (summary.loss_amount > 0 ? Math.round((r.loss_amount / summary.loss_amount) * 100) : 0)
  const row = (r) => `<div class="rpt-deco-row"><div class="rpt-deco-t"><span>${esc(r.name)}</span><span class="num">${money(r.loss_amount)}</span></div>
    <div class="rpt-meter" role="img" aria-label="${esc(r.name)}: ${share(r)}% of the loss"><i style="width:${share(r)}%"></i></div><div class="rpt-sub">${pcs(r.pieces)} · ${share(r)}% of the loss</div></div>`
  return `<section class="card rpt-card"><div class="card-h"><h3>${title}</h3></div>${rows.length ? `<div class="card-b rpt-deco">${rows.slice(0, 6).map(row).join('')}${rows.length > 6 ? `<details class="wst-more"><summary>Show ${rows.length - 6} more</summary><div class="rpt-deco">${rows.slice(6).map(row).join('')}</div></details>` : ''}</div>` : '<p class="rpt-none">Nothing lost in this range.</p>'}</section>`
}

/** Twelve months of approved loss, drawn the way Reports draws its months. */
function chart(months) {
  const W = 720, H = 180, left = 52, pad = 14, base = H - 24, top = niceMax(Math.max(1, ...months.map((m) => m.loss_amount)))
  const slot = (W - left - pad) / months.length, bw = Math.min(30, slot * 0.5), y = (v) => base - (v / top) * (H - 44)
  const bars = months.map((m, i) => {
    const x = left + i * slot + slot / 2
    return `<g><title>${esc(fmtMonth(m.month, 'long'))}: ${esc(money0(m.loss_amount))}, ${pcs(m.pieces)}</title><rect class="wst-bar${i === months.length - 1 ? ' now' : ''}" x="${(x - bw / 2).toFixed(1)}" y="${y(m.loss_amount).toFixed(1)}" width="${bw.toFixed(1)}" height="${(base - y(m.loss_amount)).toFixed(1)}" rx="2"/><text x="${x.toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(fmtMonth(m.month))}</text></g>`
  }).join('')
  const grid = [1, 0.5].map((k) => `<line class="rpt-axis" x1="${left}" x2="${W - pad}" y1="${y(top * k).toFixed(1)}" y2="${y(top * k).toFixed(1)}" stroke-dasharray="2 4" opacity=".55"/><text x="${left - 6}" y="${(y(top * k) + 4).toFixed(1)}" text-anchor="end">${esc(moneyShort(top * k))}</text>`).join('')
  const total = months.reduce((n, m) => n + m.loss_amount, 0)
  return `<div class="wst-chart"><svg class="rpt-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Approved loss per month for twelve months, ${esc(money0(total))} in all">${grid}<line class="rpt-axis" x1="${left}" x2="${W - pad}" y1="${base}" y2="${base}"/>${bars}</svg></div>`
}
