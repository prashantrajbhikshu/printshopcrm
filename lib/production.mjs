import { timingConfig, offset, validDate, planDates } from './production-timing.mjs'
import { pageRows, pageOptions } from './paging.mjs'
import { getArtProduction, readinessForJobs } from './art-production.mjs'
import { all, get, run, tx, now, JOB_STAGE_KEYS, logActivity, stampShipDate, statusForStage, emitJobStage } from './db.mjs'
import { syncJobStock } from './product-inventory.mjs'
import { jobPieces, productionLine, rollupSizes, sizeTotal } from '../public/js/shared/pricing.js'

const parseJson = (value, fallback) => {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return fallback }
}

/** Sized and flat receiving expectations, kept separate so no size is invented for a flat line. */
export function countExpectations(job = {}) {
  const stored = parseJson(job.line_sizes, [])
  const lines = Array.isArray(stored) ? stored.filter(productionLine) : []
  const grid = parseJson(job.sizes, {})
  const rolled = sizeTotal(grid) > 0 ? grid : rollupSizes(lines.filter((line) => sizeTotal(line?.sizes) > 0))
  const sizedTotal = sizeTotal(rolled)
  // Derive receiving from the same reconciled total as the board and documents. The remainder is
  // the flat bucket; an irreconcilable legacy grid stays authoritative and has no second bucket.
  const total = jobPieces(job)
  const flatQty = Math.max(0, total - sizedTotal)
  return { sizes: rolled, sizedTotal, flatQty, total, hasFlat: flatQty > 0 }
}
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status })
}
const text = (v, max = 120) => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max)
    fail(`Enter text between 1 and ${max} characters`)
  return v.trim()
}
export const templates = () =>
  all('SELECT * FROM production_templates ORDER BY archived,id').map((t) => ({
    ...t,
    steps: JSON.parse(t.steps), timing: timingConfig(JSON.parse(t.timing))
  }))
export function validateSteps(steps, members = []) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 80) fail('Use 1–80 tasks')
  return steps.map((s) => {
    if (!s || !JOB_STAGE_KEYS.slice(0, -1).includes(s.stage)) fail('Choose a valid production stage')
    if (!['', 'receiving', 'approval', 'preflight'].includes(s.gate || '')) fail('Invalid task requirement')
    const assigned =
      s.assigned_id === null || s.assigned_id === undefined || s.assigned_id === '' ? null : s.assigned_id
    if (
      assigned !== null &&
      (!Number.isSafeInteger(assigned) || !members.some((m) => m.id === assigned && m.status === 'active'))
    )
      fail('Assign an active employee in this shop')
    return {
      title: text(s.title),
      department: text(s.department, 60),
      stage: s.stage,
      gate: s.gate || '',
      assigned_id: assigned, due_offset: offset(s.due_offset)
    }
  })
}
export function saveTemplate(id, b, members) {
  return tx(() => {
    const timing = timingConfig(b.timing ?? (id ? JSON.parse(get('SELECT timing FROM production_templates WHERE id=?', id)?.timing || '{}') : {})), steps = validateSteps(b.steps, members),
      name = text(b.name, 60),
      match = b.match_text === undefined ? '' : String(b.match_text).trim().toLowerCase()
    if (match.length > 60) fail('Match text is too long')
    if (id) {
      const old = get('SELECT * FROM production_templates WHERE id=?', id)
      if (!old) fail('Workflow not found', 404)
      if (old.revision !== b.revision) fail('Workflow changed. Reload before saving.', 409)
      run(
        'UPDATE production_templates SET name=?,match_text=?,steps=?,timing=?,archived=?,revision=revision+1 WHERE id=?',
        name,
        match,
        JSON.stringify(steps),
        JSON.stringify(timing),
        b.archived === true ? 1 : 0,
        id
      )
    } else
      id = Number(
        run(
          'INSERT INTO production_templates(name,match_text,steps,timing) VALUES(?,?,?,?)',
          name,
          match,
          JSON.stringify(steps), JSON.stringify(timing)
        ).lastInsertRowid
      )
    return templates().find((t) => t.id === id)
  })
}
export function workflow(jobId) {
  const row = get('SELECT * FROM production_jobs WHERE job_id=?', jobId)
  const planned = planDates(JSON.parse(row?.timing || '{}'), all('SELECT * FROM production_tasks WHERE job_id=? ORDER BY position,id', jobId))
  const { tasks, ...timing } = planned
  return { revision: row?.revision || 0, timing, tasks,
    events: all('SELECT * FROM production_events WHERE job_id=? ORDER BY id DESC LIMIT 50', jobId) }
}
export function saveJobTiming(jobId, b, actor) {
  b = b && typeof b === 'object' ? b : {} // a PUT with no JSON body was a TypeError and a 500
  return tx(() => {
    const j = check(jobId, b.revision)
    const timing = timingConfig(b.timing)
    if (timing.enabled && !timing.start_date && !timing.production_date) fail('Set a start date or a production date.')
    const before = workflow(jobId).timing
    run('INSERT OR IGNORE INTO production_jobs(job_id) VALUES(?)', jobId)
    run('UPDATE production_jobs SET timing=? WHERE job_id=?', JSON.stringify(timing), jobId)
    event(jobId, null, actor, 'schedule.changed', JSON.stringify({ before, after: timing, reason: String(b.reason || '').slice(0,500) }))
    return workflow(jobId)
  })
}

function event(jobId, taskId, actor, action, detail) {
  run(
    'INSERT INTO production_events(job_id,task_id,actor,action,detail) VALUES(?,?,?,?,?)',
    jobId,
    taskId,
    actor,
    action,
    detail
  )
  run('UPDATE production_jobs SET revision=revision+1 WHERE job_id=?', jobId)
}
function check(jobId, revision) {
  const j = get('SELECT * FROM jobs WHERE id=?', jobId)
  if (!j) fail('Job not found', 404)
  if (workflow(jobId).revision !== revision) fail('This job changed. Refresh before continuing.', 409)
  return j
}
export function applyWorkflow(jobId, b, actor) {
  return tx(() => {
    const j = check(jobId, b.revision)
    if (j.status !== 'active') fail('Reopen the job before adding tasks', 409)
    if (
      !Array.isArray(b.template_ids) ||
      !b.template_ids.length ||
      b.template_ids.length > 10 ||
      new Set(b.template_ids).size !== b.template_ids.length
    )
      fail('Choose 1–10 different workflows')
    if (workflow(jobId).tasks.length) fail('Tasks already exist. Edit this job’s tasks instead.', 409)
    const chosen = b.template_ids.map((id) => templates().find((t) => t.id === id && !t.archived))
    if (chosen.some((t) => !t)) fail('Workflow not found')
    // Shared receiving, approval, QC and shipping occur once; decoration-specific work stays separate.
    const seen = new Set(),
      steps = []
    for (const t of chosen)
      for (const s of t.steps) {
        const key = JSON.stringify([s.title, s.department, s.stage, s.gate, s.assigned_id])
        if (!seen.has(key)) {
          steps.push({ ...s, template_name: t.name })
          seen.add(key)
        } else {
          const shared = steps.find(x => JSON.stringify([x.title,x.department,x.stage,x.gate,x.assigned_id]) === key)
          if (s.due_offset != null) shared.due_offset = shared.due_offset == null ? s.due_offset : Math.min(shared.due_offset,s.due_offset)
        }
      }
    if (chosen.length > 1)
      steps.sort((a, b) => JOB_STAGE_KEYS.indexOf(a.stage) - JOB_STAGE_KEYS.indexOf(b.stage))
    run('INSERT OR IGNORE INTO production_jobs(job_id) VALUES(?)', jobId)
    if (!workflow(jobId).timing.enabled) {
      const timed = chosen.filter(t => t.timing.enabled).sort((a,b) => b.timing.turnaround_days - a.timing.turnaround_days)[0]
      if (timed) run('UPDATE production_jobs SET timing=? WHERE job_id=?', JSON.stringify({ ...timed.timing, start_date: String(j.created_at || now()).slice(0,10) }), jobId)
    }
    steps.forEach((s, i) =>
      run(
        'INSERT INTO production_tasks(job_id,template_name,title,department,stage,gate,position,assigned_id,timing) VALUES(?,?,?,?,?,?,?,?,?)',
        jobId,
        s.template_name,
        s.title,
        s.department,
        s.stage,
        s.gate,
        i,
        s.assigned_id, JSON.stringify({due_offset:s.due_offset})
      )
    )
    event(jobId, null, actor, 'workflow.added', chosen.map((t) => t.name).join(' + '))
    return workflow(jobId)
  })
}
export function editTask(jobId, taskId, b, actor, members) {
  return tx(() => {
    const job = check(jobId, b.revision)
    if (job.status !== 'active') fail('Reopen a completed task before adding or editing tasks.', 409)
    const s = validateSteps([b], members)[0]
    const before = taskId
      ? get('SELECT * FROM production_tasks WHERE id=? AND job_id=?', taskId, jobId)
      : null
    if (taskId && !before) fail('Task not found', 404)
    if (before && before.status !== 'pending') fail('Only pending tasks can be edited. Reopen first.', 409)
    if (!Number.isSafeInteger(b.position) || b.position < 0 || b.position > 10000)
      fail('Order must be a whole number between 0 and 10000')
    if (!get('SELECT 1 FROM production_jobs WHERE job_id=?', jobId))
      run('INSERT INTO production_jobs(job_id) VALUES(?)', jobId)
    if (taskId)
      run(
        'UPDATE production_tasks SET title=?,department=?,stage=?,gate=?,position=?,assigned_id=?,updated_at=? WHERE id=?',
        s.title,
        s.department,
        s.stage,
        s.gate,
        b.position,
        s.assigned_id,
        now(),
        taskId
      )
    else
      taskId = Number(
        run(
          'INSERT INTO production_tasks(job_id,title,department,stage,gate,position,assigned_id) VALUES(?,?,?,?,?,?,?)',
          jobId,
          s.title,
          s.department,
          s.stage,
          s.gate,
          b.position,
          s.assigned_id
        ).lastInsertRowid
      )
    const dueDate = b.due_date === undefined ? JSON.parse(before?.timing || '{}').due_date || null : b.due_date || null
    if (dueDate && !validDate(dueDate)) fail('Enter a real task date in YYYY-MM-DD format.')
    run('UPDATE production_tasks SET timing=? WHERE id=?', JSON.stringify({due_offset:s.due_offset, due_date:dueDate}), taskId)
    event(
      jobId,
      taskId,
      actor,
      before ? 'task.edited' : 'task.added',
      JSON.stringify({ before, after: { ...s, due_date: dueDate }, position: b.position })
    )
    return workflow(jobId)
  })
}
export function taskBlock(job, t, rows, state = null) {
  if (job.status !== 'active') return 'Job is not active'
  if (
    rows.some(
      (x) => x.status === 'pending' && (x.position < t.position || (x.position === t.position && x.id < t.id))
    )
  )
    return 'Waiting for earlier tasks'
  if (
    job.invoice_id &&
    (state
      ? state.payment_review
      : get('SELECT payment_review FROM invoices WHERE id=?', job.invoice_id)?.payment_review)
  )
    return 'Payment review is holding this job'
  if (
    (t.gate === 'approval' || ['production', 'qc', 'shipping'].includes(t.stage)) &&
    job.approval_gated &&
    (!job.art_approved_at || ((state ? state.latest_art_status : get('SELECT status FROM art_versions WHERE job_id=? ORDER BY version DESC,id DESC LIMIT 1',job.id)?.status) || 'approved') !== 'approved')
  )
    return 'Artwork approval required'
  if (t.gate === 'preflight' || ['production','qc','shipping','complete'].includes(t.stage)) {
    const art = state ? state.art_production : getArtProduction(job.id)
    if ((t.gate === 'preflight' || art?.required) && !art?.technical_ready) return 'Technical production release required'
  }
  if (t.gate === 'receiving') {
    const open = state
      ? state.orders?.shortage
      : get(
          `SELECT 1 FROM purchase_orders p JOIN po_lines l ON l.po_id=p.id WHERE p.job_id=? AND p.status NOT IN ('closed','cancelled') AND l.qty_received<l.qty_ordered LIMIT 1`,
          job.id
        )
    if (open) return 'Receive or resolve outstanding PO quantities first'
    if (!(state ? state.orders : get('SELECT 1 FROM purchase_orders WHERE job_id=?', job.id))) {
      const expectation = countExpectations(job),
        expected = { ...expectation.sizes, ...(expectation.flatQty > 0 ? { qty: expectation.flatQty } : {}) },
        counts = state
          ? state.counts
          : JSON.parse(get('SELECT counts FROM production_counts WHERE job_id=?', job.id)?.counts || '{}')
      if (
        !Object.values(expected).some((n) => Number(n) > 0) ||
        Object.entries(expected).some(([size, n]) => Number(n) > Number(counts[size] || 0))
      )
        return expectation.hasFlat && !expectation.sizedTotal
          ? 'Record the received flat quantity first (no size breakdown was recorded)'
          : 'Record the received garment counts first'
    }
  }
  return ''
}
export function transitionTask(jobId, taskId, b, { name = 'Staff', id = null, manager = false } = {}) {
  return tx(() => {
    const job = check(jobId, b.revision),
      w = workflow(jobId),
      t = w.tasks.find((t) => t.id === taskId)
    if (!t) fail('Task not found', 404)
    if (!['complete', 'skip', 'reopen'].includes(b.action)) fail('Invalid task action')
    if (b.action !== 'complete' && !manager) fail('A manager must skip or reopen tasks', 403)
    if (!manager && t.assigned_id !== null && t.assigned_id !== id)
      fail('This task is assigned to another employee', 403)
    const note = typeof b.note === 'string' ? b.note.trim() : ''
    if (note.length > 1000) fail('Note is too long')
    if (b.action !== 'complete' && !note) fail('Add a reason for this change')
    if (b.action === 'reopen') {
      if (t.status === 'pending') fail('Task is already open', 409)
      if (
        w.tasks.some(
          (x) =>
            x.status === 'done' && (x.position > t.position || (x.position === t.position && x.id > t.id))
        )
      )
        fail('Reopen completed later tasks first', 409)
    } else {
      if (t.status !== 'pending') fail('Task has already changed', 409)
      if (b.action === 'complete') {
        const blocked = taskBlock(job, t, w.tasks)
        if (blocked) fail(blocked, 409)
      }
    }
    const status = b.action === 'reopen' ? 'pending' : b.action === 'skip' ? 'skipped' : 'done'
    run(
      'UPDATE production_tasks SET status=?,note=?,completed_by=?,completed_at=?,updated_at=? WHERE id=?',
      status,
      note,
      status === 'pending' ? null : name,
      status === 'pending' ? null : now(),
      now(),
      taskId
    )
    event(jobId, taskId, name, `task.${b.action}`, note || t.title)
    // Workflows are authoritative only for enrolled jobs. Never auto-send customer communication.
    const next = workflow(jobId).tasks.find((x) => x.status === 'pending'),
      stage = next?.stage || 'complete'
    // Skipping a task or finishing prepress must not bypass the job's separate release hold.
    guardTechnicalRelease(jobId,stage)
    tx(() => {
      run(
        'UPDATE jobs SET stage=?,status=?,updated_at=? WHERE id=?',
        stage,
        statusForStage(stage),
        now(),
        jobId
      )
      syncJobStock(jobId, { complete: stage === 'complete', actor: name })
    })
    // Unconditional: the helper ignores every stage but shipping/complete, and finishing the last
    // pre-shipping task lands the job in 'shipping', which never stamped the ship date.
    stampShipDate(job, stage)
    // Same timeline row, job.stage automations and board push as a drag (wired in server.mjs).
    emitJobStage({ job_id: jobId, from: job.stage, to: stage, source: 'workflow', actor: name })
    logActivity('production', `${t.title}: ${status} — ${name}`, {
      job_id: jobId,
      contact_id: job.contact_id
    })
    return workflow(jobId)
  })
}
export function guardWorkflowStage(jobId, stage) {
  guardTechnicalRelease(jobId,stage)
  const w = workflow(jobId)
  if (!w.tasks.length) return
  const next = w.tasks.find((t) => t.status === 'pending')
  if (stage !== (next?.stage || 'complete'))
    fail('Complete or edit the production tasks to move this job.', 409)
}

export function guardTechnicalRelease(jobId, stage) {
  if (!['production','qc','shipping','complete'].includes(stage)) return
  const art = getArtProduction(jobId)
  if (art.required && !art.technical_ready) fail('Technical production release required before advancing this job.',409)
}

/** A single read per table, with the same gates used by task completion. */
function openWork({ withoutWorkflow = false } = {}) {
  const jobs = all(
    "SELECT j.*,p.revision workflow_revision,p.timing workflow_timing,(SELECT a.status FROM art_versions a WHERE a.job_id=j.id ORDER BY a.version DESC,a.id DESC LIMIT 1) latest_art_status,(SELECT a.purpose FROM art_versions a WHERE a.job_id=j.id ORDER BY a.version DESC,a.id DESC LIMIT 1) latest_art_purpose FROM jobs j " + (withoutWorkflow ? 'LEFT ' : '') + "JOIN production_jobs p ON p.job_id=j.id WHERE j.status='active' ORDER BY j.rush DESC,j.due_date IS NULL,j.due_date,j.id"
  )
  const tasks = new Map()
  for (const task of all(
    "SELECT t.* FROM production_tasks t JOIN jobs j ON j.id=t.job_id WHERE j.status='active' AND t.status='pending' ORDER BY t.job_id,t.position,t.id"
  )) {
    if (!tasks.has(task.job_id)) tasks.set(task.job_id, [])
    tasks.get(task.job_id).push(task)
  }
  const holds = new Map(
    all("SELECT id,payment_review FROM invoices WHERE payment_review IS NOT NULL AND payment_review<>''").map(
      (i) => [i.id, i.payment_review]
    )
  )
  const orders = new Map(
    all(
      "SELECT p.job_id,sum(CASE WHEN p.status NOT IN ('closed','cancelled') AND l.qty_received<l.qty_ordered THEN 1 ELSE 0 END) shortage FROM purchase_orders p JOIN jobs j ON j.id=p.job_id LEFT JOIN po_lines l ON l.po_id=p.id WHERE j.status='active' GROUP BY p.job_id"
    ).map((p) => [p.job_id, p])
  )
  const counts = new Map(
    all(
      "SELECT c.job_id,c.counts FROM production_counts c JOIN jobs j ON j.id=c.job_id WHERE j.status='active'"
    ).map((c) => [c.job_id, JSON.parse(c.counts)])
  )
  const artStates = readinessForJobs(jobs.filter(j => j.art_release_required || j.latest_art_purpose === 'appearance_mockup' || (tasks.get(j.id) || []).some(t => t.gate === 'preflight')))
  return jobs.map((j) => {
    const pending = planDates(parseJson(j.workflow_timing, {}), tasks.get(j.id) || []).tasks
    const state = {
      latest_art_status: j.latest_art_status,
      art_production: artStates.get(j.id),
      payment_review: holds.get(j.invoice_id),
      orders: orders.get(j.id),
      counts: counts.get(j.id) || {}
    }
    const blocked = (task) => taskBlock(j, task, pending.length ? [pending[0]] : [], state)
    return { job: j, pending, blocked }
  })
}

export function productionQueue({ department = '', mine = false, memberId = null, ...options } = {}) {
  pageOptions(options)
  const rows = []
  for (const { job: j, pending, blocked } of openWork()) {
    for (const task of pending) {
      if ((department && task.department !== department) || (mine && task.assigned_id !== memberId)) continue
      rows.push({
        job_id: j.id,
        job_number: j.job_number,
        title: j.title,
        due_date: j.due_date,
        rush: j.rush,
        task,
        blocked: blocked(task),
        revision: j.workflow_revision
      })
    }
  }
  // Stable sorting keeps the shop's rush/date order within ready and waiting sections.
  rows.sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked))
  const ready = rows.filter((r) => !r.blocked).length
  return { ...pageRows(rows, options), ready, waiting: rows.length - ready }
}

/** Every decoration line on a job: the first from its own columns, the rest from the JSON list. */
function decorationLines(job) {
  const extra = parseJson(job.decorations, [])
  const lines = new Map()
  for (const d of [
    { decoration: job.decoration, subtype: job.decoration_subtype, qty: job.decoration_qty },
    ...(Array.isArray(extra) ? extra : [])
  ]) {
    const decoration = String(d?.decoration || '').trim()
    if (!decoration) continue
    const subtype = String(d?.subtype || '').trim()
    const key = JSON.stringify([decoration.toLowerCase(), subtype.toLowerCase()])
    if (!lines.has(key)) lines.set(key, { decoration, subtype, qty: Number(d.qty) > 0 ? Number(d.qty) : 0 })
  }
  const out = [...lines.values()]
  if (!out.length) out.push({ decoration: '', subtype: '', qty: 0 })
  // With one decoration and no stated quantity, the whole run gets it. With several, do not guess.
  if (out.length === 1 && !out[0].qty) out[0].qty = jobPieces(job)
  return out
}

/**
 * Active jobs under decoration, then sub-type. Jobs with no tasks yet are listed too, because the
 * work exists whether or not a workflow has been applied. A job with two decorations is under both.
 */
export function productionByDecoration({ department = '', mine = false, memberId = null } = {}) {
  const groups = new Map()
  const listed = new Set()
  // Case differences are one group; blank names sort last.
  const child = (map, name, make) => {
    const key = name.toLowerCase()
    if (!map.has(key)) map.set(key, make())
    return map.get(key)
  }
  for (const { job: j, pending, blocked } of openWork({ withoutWorkflow: true })) {
    const task = pending.find(
      (t) => (!department || t.department === department) && (!mine || t.assigned_id === memberId)
    )
    if ((department || mine) && !task) continue
    listed.add(j.id)
    for (const line of decorationLines(j)) {
      const group = child(groups, line.decoration, () => ({ decoration: line.decoration, subtypes: new Map() }))
      child(group.subtypes, line.subtype, () => ({ subtype: line.subtype, jobs: [] })).jobs.push({
        job_id: j.id,
        job_number: j.job_number,
        title: j.title,
        due_date: j.due_date,
        rush: j.rush,
        stage: j.stage,
        qty: line.qty,
        task: task || null,
        blocked: task ? blocked(task) : null
      })
    }
  }
  const sorted = (map, field) =>
    [...map.values()].sort((a, b) => !a[field] - !b[field] || a[field].localeCompare(b[field]))
  return {
    job_count: listed.size,
    groups: sorted(groups, 'decoration').map((g) => ({
      decoration: g.decoration,
      subtypes: sorted(g.subtypes, 'subtype')
    }))
  }
}
