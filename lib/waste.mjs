/**
 * Waste & damage: what the shop spoiled, on which machine, why, and what it cost.
 *
 * Staff report what happened and the report waits. A manager checks it, and only that approval
 * turns it into a loss: it fixes the amount and takes the spoiled blanks out of stock. Voiding an
 * approved entry puts the stock back. Nothing here is ever deleted, and nothing here goes to staff
 * with money in it; `staffView` is the only shape they receive.
 */
import { all, get, run, tx, now, todayIso, roundMoney, logActivity, shopTimezoneSetting, utcStartOfLocalDay } from './db.mjs'
import { isoInZone, addDaysIso, effectiveTimezone } from './shop-time.mjs'
import { pageOptions } from './paging.mjs'
import { reportRange, csvCell } from './reports.mjs'
import { jobPieces } from './capacity.mjs'
import { decorationPicker } from './decorations.mjs'
import { withProductCost, productDisplayName } from './product-catalog.mjs'
import { productLinesForJob, changeProductStock } from './product-inventory.mjs'
import { WASTE_REASONS, WASTE_STATUSES, WASTE_COSTS, wasteReason, wasteStatus, wastePieces, wasteQuantity } from '../public/js/shared/waste.js'

const fail = (message, status = 400, code = 'invalid_waste') => { throw Object.assign(new Error(message), { status, code }) }
const text = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const parse = (value, fallback) => { if (typeof value !== 'string') return value ?? fallback; try { return JSON.parse(value) ?? fallback } catch { return fallback } }
const idOrNull = (value, label) => {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 0) fail(`Choose a valid ${label}`)
  return n
}
const COST_KEYS = WASTE_COSTS.map(([key]) => key)

/* ---------- what the form offers ---------- */

/** Every decoration line on a job, first line first. Free text, so it may not be on the price sheet. */
function jobDecorations(job) {
  const extra = parse(job.decorations, [])
  const seen = new Set()
  return [{ decoration: job.decoration, subtype: job.decoration_subtype }, ...(Array.isArray(extra) ? extra : [])]
    .map((d) => ({ decoration: text(d?.decoration, 120), subtype: text(d?.subtype, 120) }))
    .filter((d) => {
      const key = JSON.stringify([d.decoration.toLowerCase(), d.subtype.toLowerCase()])
      return d.decoration && !seen.has(key) && seen.add(key)
    })
}

/** The machines a job was run on, from its cost sheet. A run that was voided did not happen. */
const jobMachines = (jobId) => all(`SELECT m.id,m.name FROM costing_operations o JOIN costing_machines m ON m.id=o.machine_id
  WHERE o.job_id=? AND o.voided_at IS NULL GROUP BY m.id ORDER BY MIN(o.id)`, jobId)

/**
 * The lists behind the form. Staff may read this, so it carries names only: the catalog, the
 * decoration sheet and the machine list all hold costs, and those routes stay closed to them.
 */
export function wasteOptions(jobId = null) {
  const id = idOrNull(jobId, 'job')
  const job = id ? get('SELECT * FROM jobs WHERE id=?', id) : null
  if (id && !job) fail('Job not found', 404, 'not_found')
  const products = all('SELECT id,sku,brand,style,name FROM garments').map((g) => ({ id: g.id, name: productDisplayName(g), sku: g.sku || '' }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const lines = job ? productLinesForJob(job) : []
  const garment = job ? text(job.garment || lines.find((l) => l?.description)?.description, 160) : ''
  const linked = [...new Set(lines.map((l) => Number(l?.product_id ?? l?.product_snapshot?.id)).filter((n) => products.some((p) => p.id === n)))]
  // A job typed onto the board names its garment in words. When exactly one product has that name
  // it is that product, and choosing it is what lets the cost and the stock follow.
  const named = linked.length || !garment ? [] : products.filter((p) => p.name.toLowerCase() === garment.toLowerCase())
  // A machine that was retired after the run is still the machine this job was on.
  const ran = job ? jobMachines(job.id) : [], active = all('SELECT id,name FROM costing_machines WHERE active=1')
  return {
    reasons: WASTE_REASONS.map(([key, label]) => ({ key, label })),
    decorations: decorationPicker().map((d) => ({ name: d.name, subtypes: d.subtypes.map((s) => s.name) })),
    machines: [...active, ...ran.filter((m) => !active.some((a) => a.id === m.id))].sort((a, b) => a.name.localeCompare(b.name)),
    products,
    job: job && {
      id: job.id, job_number: job.job_number, title: job.title, garment,
      decorations: jobDecorations(job),
      product_ids: named.length === 1 ? [named[0].id] : linked,
      machine_ids: ran.map((m) => m.id),
      customer_supplied: !!get('SELECT customer_supplied FROM costing_jobs WHERE job_id=?', job.id)?.customer_supplied,
    },
  }
}

/* ---------- what one spoiled piece costs ---------- */

/**
 * Suggested cost per spoiled piece, each part with where it came from. At cost, never the selling
 * price: a spoiled shirt loses the shirt, not the sale. A part nobody has priced comes back as
 * null, not as zero, so the screen can ask for it instead of quietly under-reporting the loss.
 */
export function wasteCosts(entry) {
  const job = entry.job_id ? get('SELECT * FROM jobs WHERE id=?', entry.job_id) : null
  const sheet = job ? get('SELECT * FROM costing_jobs WHERE job_id=?', job.id) : null
  const garment = entry.garment_id ? withProductCost(get('SELECT * FROM garments WHERE id=?', entry.garment_id)) : null
  const machine = entry.machine_id ? get('SELECT * FROM costing_machines WHERE id=?', entry.machine_id) : null
  const rate = entry.member_id === null || entry.member_id === undefined ? null : get('SELECT hourly_cost FROM costing_employees WHERE member_id=?', entry.member_id)
  const perHour = machine && machine.output_hour > 0 ? machine.output_hour : null

  const product = sheet?.customer_supplied ? { unit: 0, source: 'customer_supplied' }
    : garment && garment.cost > 0 ? { unit: roundMoney(garment.cost), source: 'catalog' }
      : { unit: null, source: garment ? 'no_price' : 'no_product' }

  let material = { unit: null, source: 'not_set' }
  const pieces = job ? jobPieces(job) : 0
  if (sheet?.consumable_cost > 0 && pieces > 0) material = { unit: roundMoney(sheet.consumable_cost / pieces), source: 'job_costs' }
  else if (entry.decoration) {
    // Ink and film have no price list of their own, so the last figure a manager approved for the
    // same decoration and sub type is the shop's own best answer.
    const last = get(`SELECT unit_material_cost AS unit FROM waste_entries WHERE status='approved' AND unit_material_cost IS NOT NULL
      AND lower(decoration)=lower(?) AND lower(decoration_subtype)=lower(?) AND id<>? ORDER BY decided_at DESC,id DESC LIMIT 1`,
    entry.decoration, entry.decoration_subtype || '', entry.id || 0)
    if (last) material = { unit: last.unit, source: 'last_approved' }
  }

  const machineCost = !machine ? { unit: null, source: 'no_machine' }
    : perHour && machine.hourly_cost > 0 ? { unit: roundMoney(machine.hourly_cost / perHour), source: 'machine_rate', per_hour: perHour }
      : { unit: null, source: 'no_machine_rate' }
  const labor = !perHour ? { unit: null, source: 'no_machine' }
    : rate?.hourly_cost > 0 ? { unit: roundMoney(rate.hourly_cost / perHour), source: 'staff_rate', per_hour: perHour }
      : { unit: null, source: 'no_staff_rate' }
  return { unit_product_cost: product, unit_material_cost: material, unit_machine_cost: machineCost, unit_labor_cost: labor }
}
const lossOf = (pieces, units) => roundMoney(pieces * COST_KEYS.reduce((sum, key) => sum + (Number(units[key]) || 0), 0))

/* ---------- reading ---------- */

const photoUrl = (name) => (name ? `/uploads/${encodeURIComponent(name)}` : null)
const base = (row) => ({
  id: row.id, status: row.status, occurred_at: row.occurred_at, job_id: row.job_id, job_number: row.job_number,
  machine_id: row.machine_id, machine_name: row.machine_name, decoration: row.decoration, decoration_subtype: row.decoration_subtype,
  garment_id: row.garment_id, product_name: row.product_name, quantity: row.quantity, pieces: row.pieces, reason: row.reason,
  member_id: row.member_id, member_name: row.member_name, note: row.note, photo_url: photoUrl(row.photo),
  reported_by: row.reported_by, created_at: row.created_at,
})
/** What the person who reported it gets back. No money, no stock, no decision notes. */
export const staffView = (row) => base(row)

function managerView(row) {
  const out = { ...base(row), loss_amount: row.loss_amount, stock_quantity: row.stock_quantity, decided_by: row.decided_by, decided_at: row.decided_at, decision_note: row.decision_note, revision: row.revision }
  for (const key of COST_KEYS) out[key] = row[key]
  if (row.status !== 'pending') return out
  const costs = wasteCosts(row)
  const units = Object.fromEntries(COST_KEYS.map((key) => [key, costs[key].unit]))
  return { ...out, estimated_loss: lossOf(row.pieces, units), estimate_complete: COST_KEYS.every((key) => units[key] !== null) }
}

const rowOf = (id) => {
  const n = Number(id)
  const row = Number.isSafeInteger(n) && n > 0 ? get('SELECT * FROM waste_entries WHERE id=?', n) : null
  if (!row) fail('That entry was not found', 404, 'not_found')
  return row
}

/** One entry in full, with its suggested costs and who did what to it. Managers only. */
export function wasteEntry(id) {
  const row = rowOf(id)
  return {
    entry: managerView(row),
    costs: wasteCosts(row),
    events: all('SELECT actor,action,detail,created_at FROM waste_events WHERE entry_id=? ORDER BY id DESC LIMIT 50', row.id),
  }
}

/** Damage on one job. Managers see all of it with money; staff see only what they reported themselves. */
export function jobWaste(jobId, { manager = false, memberId = null } = {}) {
  const id = idOrNull(jobId, 'job')
  if (!id || !get('SELECT 1 AS x FROM jobs WHERE id=?', id)) fail('Job not found', 404, 'not_found')
  const rows = manager
    ? all('SELECT * FROM waste_entries WHERE job_id=? ORDER BY id DESC', id).map(managerView)
    : memberId ? all('SELECT * FROM waste_entries WHERE job_id=? AND reported_by_id=? ORDER BY id DESC', id, memberId).map(staffView) : []
  if (!manager) return { rows }
  const counted = rows.filter((r) => r.status === 'approved')
  return { rows, approved_pieces: counted.reduce((n, r) => n + r.pieces, 0), loss_amount: roundMoney(counted.reduce((n, r) => n + r.loss_amount, 0)) }
}

export const pendingWaste = () => get("SELECT COUNT(*) AS c FROM waste_entries WHERE status='pending'").c

const like = (value) => `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
function listFilter(query, { from, to }) {
  const where = ['occurred_at>=?', 'occurred_at<?'], params = [utcStartOfLocalDay(from), utcStartOfLocalDay(addDaysIso(to, 1))]
  const status = text(query.status, 20), reason = text(query.reason, 40), search = text(query.q, 80)
  if (status) {
    if (!WASTE_STATUSES.some(([key]) => key === status)) fail('Choose a status from the list')
    where.push('status=?'); params.push(status)
  }
  if (reason) {
    if (!WASTE_REASONS.some(([key]) => key === reason)) fail('Choose a reason from the list')
    where.push('reason=?'); params.push(reason)
  }
  if (search) {
    const fields = ['job_number', 'machine_name', 'decoration', 'decoration_subtype', 'product_name', 'member_name', 'reported_by', 'note']
    where.push(`(${fields.map((f) => `${f} LIKE ? ESCAPE '\\'`).join(' OR ')})`)
    params.push(...fields.map(() => like(search)))
  }
  return { where: where.join(' AND '), params, filters: { status, reason, q: search } }
}

function grouped(rows, keyOf) {
  const groups = new Map()
  for (const row of rows) {
    const name = keyOf(row)
    const g = groups.get(name.toLowerCase()) || { name, entries: 0, pieces: 0, loss_amount: 0 }
    g.entries += 1; g.pieces += row.pieces; g.loss_amount = roundMoney(g.loss_amount + row.loss_amount)
    groups.set(name.toLowerCase(), g)
  }
  return [...groups.values()].sort((a, b) => b.loss_amount - a.loss_amount || b.pieces - a.pieces || a.name.localeCompare(b.name))
}
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7) }

/**
 * The tab: what waits for approval, what was lost, and every entry in the range.
 *
 * Totals cover the date range alone. The list's own filters do not change them, so searching for
 * one job never makes the month's loss look smaller than it was. Only approved entries count.
 */
export function wasteReport(query = {}) {
  const today = todayIso(), range = reportRange(query, today)
  const { page, pageSize } = pageOptions({ page: query.page || 1, pageSize: query.page_size || 50 })
  const list = listFilter(query, range)
  const total = get(`SELECT COUNT(*) AS c FROM waste_entries WHERE ${list.where}`, ...list.params).c

  const firstMonth = addMonths(range.to.slice(0, 7), -11), since = [firstMonth + '-01', range.from].sort()[0]
  const zone = shopTimezoneSetting(), dayOf = (stamp) => isoInZone(zone, new Date(`${stamp.replace(' ', 'T')}Z`))
  const approved = all("SELECT occurred_at,pieces,loss_amount,machine_name,reason,product_name,decoration,decoration_subtype FROM waste_entries WHERE status='approved' AND occurred_at>=? AND occurred_at<?",
    utcStartOfLocalDay(since), utcStartOfLocalDay(addDaysIso(range.to, 1))).map((r) => ({ ...r, day: dayOf(r.occurred_at) }))
  const counted = approved.filter((r) => r.day >= range.from && r.day <= range.to)
  const months = new Map(Array.from({ length: 12 }, (_, i) => [addMonths(firstMonth, i), { pieces: 0, loss_amount: 0 }]))
  for (const row of approved) {
    const m = months.get(row.day.slice(0, 7))
    if (m) { m.pieces += row.pieces; m.loss_amount = roundMoney(m.loss_amount + row.loss_amount) }
  }
  const pendingRows = all("SELECT * FROM waste_entries WHERE status='pending' ORDER BY occurred_at,id LIMIT 50").map(managerView)
  return {
    today, ...range, filters: list.filters,
    summary: { entries: counted.length, pieces: counted.reduce((n, r) => n + r.pieces, 0), loss_amount: roundMoney(counted.reduce((n, r) => n + r.loss_amount, 0)) },
    pending: { total: pendingWaste(), rows: pendingRows },
    by_month: [...months].map(([month, m]) => ({ month, ...m })),
    by_machine: grouped(counted, (r) => r.machine_name || 'No machine'),
    by_reason: grouped(counted, (r) => wasteReason(r.reason)),
    by_product: grouped(counted, (r) => r.product_name || 'No product chosen'),
    by_decoration: grouped(counted, (r) => [r.decoration, r.decoration_subtype].filter(Boolean).join(' · ') || 'No decoration'),
    rows: all(`SELECT * FROM waste_entries WHERE ${list.where} ORDER BY occurred_at DESC,id DESC LIMIT ? OFFSET ?`, ...list.params, pageSize, (page - 1) * pageSize).map(managerView),
    page, total, pages: Math.max(1, Math.ceil(total / pageSize)),
  }
}

/** The same rows as the list, one line each, for the bookkeeper. */
export function wasteCsv(query = {}) {
  const range = reportRange(query), list = listFilter(query, range), zone = shopTimezoneSetting()
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: effectiveTimezone(zone), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const header = ['Entry', 'Date', 'Time', 'Status', 'Job', 'Machine', 'Decoration', 'Sub type', 'Product', 'Quantity', 'Pieces', 'Reason', 'Staff', 'Blank cost each', 'Ink / film each', 'Machine each', 'Labor each', 'Amount lost', 'Taken from stock', 'Note', 'Reported by', 'Decided by']
  const lines = all(`SELECT * FROM waste_entries WHERE ${list.where} ORDER BY occurred_at,id`, ...list.params).map((r) => {
    const at = new Date(`${r.occurred_at.replace(' ', 'T')}Z`)
    return [r.id, isoInZone(zone, at), time.format(at), wasteStatus(r.status), r.job_number, r.machine_name, r.decoration, r.decoration_subtype, r.product_name, r.quantity, r.pieces, wasteReason(r.reason), r.member_name,
      ...COST_KEYS.map((key) => r[key]), r.status === 'approved' ? r.loss_amount : '', r.stock_quantity, r.note, r.reported_by, r.decided_by]
  })
  return { ...range, csv: [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\n') + '\n' }
}

/* ---------- writing ---------- */

const log = (id, actor, action, detail = '') => run('INSERT INTO waste_events(entry_id,actor,action,detail,created_at) VALUES(?,?,?,?,?)', id, actor, action, detail, now())
const touchJob = (row, message) => { if (row.job_id) logActivity('job', message, { job_id: row.job_id, contact_id: get('SELECT contact_id FROM jobs WHERE id=?', row.job_id)?.contact_id ?? null }) }

function moment(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) fail('Enter the date and time it happened')
  const at = new Date(value)
  if (!Number.isFinite(at.getTime()) || at.getUTCFullYear() < 2000) fail('Enter the date and time it happened')
  // A phone clock a few minutes fast is normal; next week is a typing mistake.
  if (at.getTime() > Date.now() + 10 * 60000) fail('The date and time cannot be in the future')
  return at.toISOString().slice(0, 19).replace('T', ' ')
}

/**
 * The facts of an entry, checked. `old` is the saved row when a manager edits it: a machine, person
 * or product that has since been retired stays valid there, because it was valid when it happened.
 */
function facts(b, members, old = null) {
  const quantity = text(b.quantity, 60), pieces = wastePieces(quantity)
  if (!pieces) fail('Start the quantity with a whole number of single pieces, from 1 to 1,000,000. For example 5 or 5 pcs.')
  if (!WASTE_REASONS.some(([key]) => key === b.reason)) fail('Choose a reason')
  const note = String(b.note ?? '').trim()
  if (note.length > 1000) fail('Keep the note under 1,000 characters')

  const jobId = idOrNull(b.job_id, 'job')
  const job = jobId ? get('SELECT id,job_number FROM jobs WHERE id=?', jobId) : null
  if (jobId && !job) fail('That job was not found', 404, 'not_found')

  const machineId = idOrNull(b.machine_id, 'machine')
  const machine = machineId ? get('SELECT id,name,active FROM costing_machines WHERE id=?', machineId) : null
  const sameMachine = !!old && machineId !== null && old.machine_id === machineId
  if (machineId && !sameMachine && !machine?.active && !(machine && job && jobMachines(job.id).some((m) => m.id === machineId))) fail('Choose a machine from the list')

  const garmentId = idOrNull(b.garment_id, 'product')
  const garment = garmentId ? get('SELECT * FROM garments WHERE id=?', garmentId) : null
  const sameGarment = !!old && garmentId !== null && old.garment_id === garmentId
  if (garmentId && !sameGarment && !garment) fail('Choose a product from the list')

  const memberId = idOrNull(b.member_id, 'staff member')
  const member = memberId === null ? null : members.find((m) => m.id === memberId && m.status === 'active')
  const sameMember = !!old && memberId !== null && old.member_id === memberId
  if (memberId !== null && !sameMember && !member) fail('Choose a staff member from the list')

  const decoration = text(b.decoration, 120)
  return {
    occurred_at: moment(b.occurred_at),
    // A deleted job leaves its number behind; editing the entry must not wipe it.
    job_id: job?.id ?? null, job_number: job?.job_number || (old && !old.job_id ? old.job_number : ''),
    machine_id: machineId, machine_name: machineId ? (sameMachine ? old.machine_name : machine.name) : text(b.machine_name, 120),
    decoration, decoration_subtype: decoration ? text(b.decoration_subtype, 120) : '',
    garment_id: garmentId, product_name: garmentId ? (sameGarment ? old.product_name : productDisplayName(garment)) : text(b.product_name, 160),
    quantity, pieces, reason: b.reason,
    member_id: memberId, member_name: memberId === null ? '' : (sameMember ? old.member_name : member.name),
    note,
  }
}

function unitCosts(b) {
  return Object.fromEntries(WASTE_COSTS.map(([key, label]) => {
    const value = b[key]
    if (value === null || value === undefined || value === '') return [key, null]
    const n = Number(value)
    if (!Number.isFinite(n) || n < 0 || n > 1e8) fail(`${label} cost must be zero or more`)
    return [key, roundMoney(n)]
  }))
}

/**
 * Make stock match the entry. Whatever the entry took before goes back first, so changing the
 * quantity or the product of an approved entry moves only the difference and never counts twice.
 */
function settleStock(row, garmentId, pieces, actor) {
  const had = row.stock_garment_id ? row.stock_quantity : 0
  const want = garmentId ? pieces : 0
  const reference = [`Damage #${row.id}`, row.job_number].filter(Boolean).join(' · ')
  if (row.stock_garment_id && row.stock_garment_id === garmentId) {
    if (had !== want) changeProductStock(garmentId, had - want, { reason: 'waste', reference, actor })
  } else {
    if (had) changeProductStock(row.stock_garment_id, had, { reason: 'waste_returned', reference, actor })
    if (want) changeProductStock(garmentId, -want, { reason: 'waste', reference, actor })
  }
  run('UPDATE waste_entries SET stock_garment_id=?,stock_quantity=? WHERE id=?', want ? garmentId : null, want, row.id)
}

const FACTS = ['occurred_at', 'job_id', 'job_number', 'machine_id', 'machine_name', 'decoration', 'decoration_subtype', 'garment_id', 'product_name', 'quantity', 'pieces', 'reason', 'member_id', 'member_name', 'note']
const write = (id, values) => {
  const keys = Object.keys(values)
  run(`UPDATE waste_entries SET ${keys.map((k) => `${k}=?`).join(',')},revision=revision+1,updated_at=? WHERE id=?`, ...keys.map((k) => values[k]), now(), id)
}
const current = (id, revision) => {
  const row = rowOf(id)
  if (Number(revision) !== row.revision) fail('Someone else changed this entry. Close it and open it again.', 409, 'waste_changed')
  return row
}

/** Fix the money and the stock. The one path by which a report becomes a loss. */
function approve(id, b, actor) {
  const row = rowOf(id), units = unitCosts(b)
  write(id, { ...units, loss_amount: lossOf(row.pieces, units), status: 'approved', decided_by: actor.name, decided_at: now(), decision_note: '' })
  settleStock(row, b.take_stock === true ? row.garment_id : null, row.pieces, actor.name)
}

/** The answer a repeated submission gets: the entry the first one made, not a second one. */
const repeated = (key) => (key ? get('SELECT * FROM waste_entries WHERE request_key=?', key) : null)

/**
 * Record damage. A staff report must sit on a job and always waits for approval, whatever the
 * request says; the person reporting is the person on the entry. A manager's own entry is counted
 * straight away, with the costs they saw on the form.
 */
export function reportWaste(b, { actor, members, photo = null }) {
  const key = text(b?.request_key, 80) || null
  return tx(() => {
    const again = repeated(key)
    if (again) return { row: again, repeated: true }
    const f = facts(actor.manager ? b : { ...b, member_id: actor.id }, members)
    if (!actor.manager && !f.job_id) fail('Open the job first, then report the damage there', 400, 'job_required')
    const stamp = now()
    const id = Number(run(`INSERT INTO waste_entries(request_key,${FACTS.join(',')},photo,photo_name,reported_by,reported_by_id,created_at,updated_at)
      VALUES(${Array(FACTS.length + 7).fill('?').join(',')})`,
    key, ...FACTS.map((k) => f[k]), photo?.filename || null, photo?.original_name || null, actor.name, actor.id, stamp, stamp).lastInsertRowid)
    log(id, actor.name, 'reported')
    if (actor.manager) { approve(id, b, actor); log(id, actor.name, 'approved') }
    const row = rowOf(id)
    touchJob(row, `Damage reported: ${wasteQuantity(row)} — ${wasteReason(row.reason)}${row.machine_name ? ` on ${row.machine_name}` : ''}`)
    return { row, repeated: false }
  })
}

/** Correct an entry, and with `approve` also count it. An approved entry stays approved. */
export function saveWaste(id, b, { actor, members, photo = null }) {
  return tx(() => {
    const old = current(id, b.revision)
    if (old.status === 'void') fail('A voided entry cannot be changed. Add a new one instead.', 409, 'waste_closed')
    if (old.status === 'rejected' && !b.approve) fail('A rejected entry can only be approved. Add a new one instead.', 409, 'waste_closed')
    const f = facts(b, members, old)
    write(old.id, { ...f, ...(photo ? { photo: photo.filename, photo_name: photo.original_name } : {}) })
    const changed = FACTS.filter((k) => k !== 'pieces' && !/_id$/.test(k) && String(old[k] ?? '') !== String(f[k] ?? ''))
    if (changed.length || photo) log(old.id, actor.name, 'edited', [...changed, ...(photo ? ['photo'] : [])].join(', '))
    if (b.approve || old.status === 'approved') {
      const before = old.loss_amount
      approve(old.id, b, actor)
      if (old.status !== 'approved') {
        log(old.id, actor.name, 'approved')
        touchJob(rowOf(old.id), `Damage approved: ${wasteQuantity(f)} — ${wasteReason(f.reason)}`)
      } else if (before !== rowOf(old.id).loss_amount) log(old.id, actor.name, 'recosted', `${before} → ${rowOf(old.id).loss_amount}`)
    }
    return { ...wasteEntry(old.id), replaced_photo: photo && old.photo ? old.photo : null }
  })
}

/** Turn a pending report down, or take an approved one back out of the totals and return its stock. */
export function closeWaste(id, b, { actor, status }) {
  return tx(() => {
    const row = current(id, b?.revision), note = text(b?.reason, 500)
    const from = status === 'void' ? 'approved' : 'pending'
    if (row.status !== from) fail(status === 'void' ? 'Only an approved entry can be voided' : 'Only a pending report can be rejected', 409, 'waste_closed')
    if (!note) fail(status === 'void' ? 'Say why this entry is being voided' : 'Say why this report is being rejected')
    settleStock(row, null, 0, actor.name)
    write(row.id, { status, decided_by: actor.name, decided_at: now(), decision_note: note })
    log(row.id, actor.name, status === 'void' ? 'voided' : 'rejected', note)
    touchJob(row, `Damage report ${status === 'void' ? 'voided' : 'rejected'}: ${wasteQuantity(row)} — ${wasteReason(row.reason)}`)
    return wasteEntry(row.id)
  })
}

/** Does this shop hold a damage photo by that name? Asked by GET /uploads/:file. */
export const ownsWastePhoto = (filename) => !!get('SELECT 1 AS x FROM waste_entries WHERE photo=? LIMIT 1', filename)
