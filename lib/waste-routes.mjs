import { unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import * as w from './waste.mjs'

/**
 * Waste & damage over HTTP.
 *
 * Three routes answer staff (see lib/staff-access.mjs): the form's lists, the report itself, and a
 * person's own reports on a job. Everything with money, totals or a decision needs a manager.
 */
export function registerWasteRoutes(app, { requireRole, hasRole, listMembers, photoUpload, inspectImage, dropUpload, reTenant, uploads, broadcast }) {
  const PHOTO_LIMIT = 15 * 1024 * 1024
  const safe = (fn) => async (req, res, next) => {
    try { await fn(req, res) } catch (e) {
      if (e.status) res.status(e.status).json({ error: e.message, code: e.code })
      else next(e)
    }
  }
  const team = (req) => req.tenant
    ? listMembers(req.tenant.id).map(({ id, name, status }) => ({ id, name, status }))
    : [{ id: 0, name: 'Shop operator', status: 'active' }]
  const actor = (req) => ({ id: req.member?.id ?? (req.tenant ? null : 0), name: req.member?.name || 'Shop operator', manager: hasRole(req, 'manager') })
  const manager = requireRole('manager')

  // A phone sends the entry with its photo as a form; without one it is ordinary JSON.
  // reTenant follows multer, which loses the shop's database context while it streams the file.
  const withPhoto = [(req, res, next) => photoUpload.single('photo')(req, res, (error) => { if (error) dropUpload(req); next(error) }), reTenant]
  const entryOf = (req) => {
    if (!req.is('multipart/form-data')) return req.body || {}
    try {
      const entry = JSON.parse(req.body?.entry)
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) return entry
    } catch { /* answered below */ }
    throw Object.assign(new Error('That form did not arrive in full. Try again.'), { status: 400, code: 'invalid_waste' })
  }
  // The shared image check answers in the mockup composer's words, so a refused file is answered here.
  const inspect = async (file) => {
    try { return await inspectImage(file, PHOTO_LIMIT) } catch (e) {
      if (e.status && e.status < 500) throw Object.assign(new Error('Use a PNG, JPG or WebP photo up to 15 MB.'), { status: 400, code: 'invalid_photo' })
      throw e
    }
  }
  /** Run a write that may keep an uploaded photo; delete the file on every path that does not. */
  const keepPhoto = async (req, fn) => {
    let kept = false
    try {
      const entry = entryOf(req), photo = req.file ? await inspect(req.file) : null
      const out = fn(entry, photo)
      kept = !!photo && !out.repeated
      return out
    } finally { if (!kept) dropUpload(req) }
  }
  const changed = (row) => broadcast('waste', { id: row.id })

  app.get('/api/waste/options', safe((req, res) => {
    const me = actor(req)
    res.json({ ...w.wasteOptions(req.query.job), can_manage: me.manager, me: { id: me.id, name: me.name }, members: me.manager ? team(req).filter((m) => m.status === 'active').map(({ id, name }) => ({ id, name })) : [] })
  }))
  app.get('/api/waste/jobs/:id', safe((req, res) => {
    const me = actor(req)
    res.json(w.jobWaste(req.params.id, { manager: me.manager, memberId: me.id }))
  }))
  app.post('/api/waste', ...withPhoto, safe(async (req, res) => {
    const me = actor(req)
    const { row, repeated } = await keepPhoto(req, (entry, photo) => w.reportWaste(entry, { actor: me, members: team(req), photo }))
    if (!repeated) changed(row)
    res.status(repeated ? 200 : 201).json({ entry: w.staffView(row) })
  }))

  app.get('/api/waste', manager, safe((req, res) => res.json(w.wasteReport(req.query))))
  app.get('/api/waste/export.csv', manager, safe((req, res) => {
    const { from, to, csv } = w.wasteCsv(req.query)
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="waste-${from}-to-${to}.csv"`)
    res.send(csv)
  }))
  app.get('/api/waste/costs', manager, safe((req, res) => {
    const id = (key) => { const n = Number(req.query[key]); return req.query[key] !== undefined && req.query[key] !== '' && Number.isSafeInteger(n) ? n : null }
    res.json({ costs: w.wasteCosts({
      id: id('entry'), job_id: id('job'), machine_id: id('machine'), member_id: id('member'), garment_id: id('product'),
      decoration: String(req.query.decoration || '').slice(0, 120), decoration_subtype: String(req.query.subtype || '').slice(0, 120),
    }) })
  }))
  app.get('/api/waste/:id', manager, safe((req, res) => res.json(w.wasteEntry(req.params.id))))
  app.put('/api/waste/:id', manager, ...withPhoto, safe(async (req, res) => {
    const { replaced_photo, ...out } = await keepPhoto(req, (entry, photo) => w.saveWaste(req.params.id, entry, { actor: actor(req), members: team(req), photo }))
    // The old picture belongs to nobody now. Leaving it costs disk space, not correctness.
    if (replaced_photo) { try { unlinkSync(join(uploads, basename(replaced_photo))) } catch { /* already gone */ } }
    changed(out.entry)
    res.json(out)
  }))
  for (const [path, status] of [['reject', 'rejected'], ['void', 'void']]) app.post(`/api/waste/:id/${path}`, manager, safe((req, res) => {
    const out = w.closeWaste(req.params.id, req.body, { actor: actor(req), status })
    changed(out.entry)
    res.json(out)
  }))
}
