import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'

// board.js touches the DOM at import time (theme tokens, hotkeys), so give it a document before
// importing it. Same shim the other view tests use.
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
for (const k of ['navigator', 'localStorage', 'location']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true })
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Element = dom.window.Element
globalThis.Event = dom.window.Event
globalThis.CustomEvent = dom.window.CustomEvent
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
globalThis.addEventListener = () => {}
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0)

const { decoOptionsFor, subtypeOptions, decorationLines, extraDecorations, decorationSummary } = await import('../public/js/views/board.js')

const sheet = [
  { id: '1', name: 'Screen Print', active: true, subtypes: [
    { id: 's1', name: 'Front print', active: true, sizes: [{ name: 'Full front', price: 4.5 }] },
    { id: 's2', name: 'Retired placement', active: false, sizes: [{ name: 'Old', price: 1 }] },
  ] },
  { id: '2', name: 'UV DTF', active: false, subtypes: [] },
]

test('a decoration switched off on the pricing sheet is not offered on a new job', () => {
  const html = decoOptionsFor('', sheet)
  assert.ok(!html.includes('UV DTF'), 'a hidden decoration must not come back through the built-in list')
  assert.ok(html.includes('Screen Print'), 'the active ones are still offered')
  // The old bug: the job form unioned the shop sheet with eight built-ins, so hiding UV DTF on the
  // sheet left it in the dropdown. The built-ins are now only for a shop with no sheet at all.
  assert.ok(!html.includes('Embroidery'), 'built-ins are not mixed into a shop that has a sheet')
})

test('a job that already says a hidden decoration still shows it, as the selected option', () => {
  const html = decoOptionsFor('UV DTF', sheet)
  assert.match(html, /<option selected>UV DTF<\/option>/, 'the stored value must stay visible on the job itself')
  assert.equal((html.match(/selected/g) || []).length, 1, 'exactly one option is selected')
})

test('a shop with no decoration sheet still gets the built-ins', () => {
  assert.ok(decoOptionsFor('', []).includes('Screen Print'))
  assert.ok(decoOptionsFor('', []).includes('Embroidery'))
})

test('a hidden subtype is not offered, and the size list follows the active one', () => {
  assert.ok(!subtypeOptions(sheet, 'Screen Print').includes('Retired placement'))
  assert.ok(subtypeOptions(sheet, 'Screen Print').includes('Front print'))
})

test('a job carries its decorations as the legacy first triple plus JSON extras', () => {
  const row = {
    decoration: 'Screen Print', decoration_subtype: 'Front print', decoration_size: 'Full front',
    decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest logo', size: '6 inch' }]),
  }
  const lines = decorationLines(row)
  assert.deepEqual(lines, [
    { decoration: 'Screen Print', subtype: 'Front print', size: 'Full front', qty: '' },
    { decoration: 'Embroidery', subtype: 'Left chest logo', size: '6 inch', qty: '' },
  ], 'line 1 is the columns the work ticket already reads; the rest come from JSON')

  // Saving rebuilds the same JSON from the list, so an edit round-trips.
  assert.deepEqual(JSON.parse(extraDecorations(lines)), [{ decoration: 'Embroidery', subtype: 'Left chest logo', size: '6 inch', qty: 0 }])
  // One decoration stores nothing extra: the row is identical to what older builds write.
  assert.equal(extraDecorations([{ decoration: 'Screen Print', subtype: 'Front print', size: '' }]), '')
})

test('extra decorations are bounded and ignore empty rows', () => {
  assert.equal(extraDecorations([{ decoration: 'A' }, { decoration: '  ' }, { decoration: '' }]), '')
  const many = [{ decoration: 'first' }, ...Array.from({ length: 20 }, (_, i) => ({ decoration: 'd' + i }))]
  assert.equal(JSON.parse(extraDecorations(many)).length, 7, 'the cap matches the eight-decoration limit')
  // A malformed column (hand-edited, or an older build) must not throw a job form.
  assert.deepEqual(decorationLines({ decoration: 'X', decorations: 'not json' }), [{ decoration: 'X', subtype: '', size: '', qty: '' }])
})

test('each decoration carries its own piece count, and the summary reads it back', () => {
  const row = {
    decoration: 'Screen Print', decoration_subtype: 'Front print', decoration_size: 'Full front', decoration_qty: 300,
    decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest logo', size: '4 inch', qty: 60 }]),
    sizes: JSON.stringify({ S: 200, M: 160 }),
  }
  const lines = decorationLines(row)
  assert.equal(lines[0].qty, 300, 'the first decoration keeps its own count')
  assert.equal(lines[1].qty, 60, 'and so does the second — a single job-wide number cannot say this')

  // The summary is what the job page prints: decoration, subtype, size, pieces.
  const sum = decorationSummary(row)
  assert.deepEqual(sum.map((d) => [d.decoration, d.subtype, d.qty]), [
    ['Screen Print', 'Front print', 300],
    ['Embroidery', 'Left chest logo', 60],
  ])

  // Round-trip: the form rebuilds the same JSON, quantity included.
  assert.deepEqual(JSON.parse(extraDecorations(lines)), [
    { decoration: 'Embroidery', subtype: 'Left chest logo', size: '4 inch', qty: 60 },
  ])
})

test('a job with no per-decoration count means the whole run', () => {
  // Jobs created before quantities existed have decoration_qty 0. Their one decoration is the
  // whole job, so the form must not show an empty box the shop has to fill in again.
  const old = { decoration: 'Screen Print', decoration_subtype: 'Front print', decoration_qty: 0, sizes: JSON.stringify({ S: 40, M: 60 }) }
  assert.equal(decorationLines({ ...old, pieces: 100 })[0].qty, 100)
  // …and with no piece count at all it stays blank rather than inventing a number.
  assert.equal(decorationLines(old)[0].qty, '')
  assert.equal(decorationSummary(old)[0].qty, 0)
  // 0/negative/NaN never become a piece count on the way out.
  assert.equal(JSON.parse(extraDecorations([{ decoration: 'A' }, { decoration: 'B', qty: -5 }]))[0].qty, 0)
})

test('the jobs list names every decoration, not just the first', async () => {
  // jobs.js builds its Title second line from a plain row, so run the shipped helpers the way the
  // list does. The regression: a two-decoration job was listed as if it ran one, because the list
  // fell back to j.decoration alone.
  const jobsSrc = readFileSync(new URL('../public/js/views/jobs.js', import.meta.url), 'utf8')
  // From the helper through the single line that defines `sub`, and no further.
  const start = jobsSrc.indexOf('const decorationText')
  const end = jobsSrc.indexOf('\n', jobsSrc.indexOf('const sub = (j)')) + 1
  const helper = jobsSrc.slice(start, end)
  const fn = new Function(`${helper}; return { decorationText, sub }`)()
  const row = {
    decoration: 'Screen Print', decoration_subtype: 'Front print', decoration_qty: 300,
    decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: 'Left chest logo', qty: 60 }]),
    garment: 'Gildan 5000',
  }
  assert.equal(fn.decorationText(row), 'Screen Print · Front print (300), Embroidery · Left chest logo (60)')
  assert.match(fn.sub(row), /Embroidery/, 'the garment still follows the decorations')
  // A one-decoration job reads exactly as before, and a legacy row without the JSON does not throw.
  assert.equal(fn.decorationText({ decoration: 'Embroidery' }), 'Embroidery')
  assert.equal(fn.decorationText({ decoration: 'Embroidery', decorations: 'not json' }), 'Embroidery')
  // A stale writer repeating line 1 inside the JSON must not list it twice.
  assert.equal(fn.decorationText({ decoration: 'Embroidery', decorations: JSON.stringify([{ decoration: 'Embroidery', subtype: '' }]) }), 'Embroidery')
})

test('the new-job form has no single Quantities field — each decoration line carries its own', () => {
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  // The job-wide box was one number for the whole run, which is exactly what the shop could not
  // express: 300 front prints and 60 left chests is one job, not one quantity.
  assert.ok(!src.includes('name="quantities"'), 'no single Quantities input on the job form')
  assert.ok(!src.includes('<label>Quantities</label>'), 'the old label must be gone')
  // …and the per-decoration quantity is on both the first line and every added line.
  assert.ok(src.includes('id="job-deco-qty" name="decoration_qty"'), 'the first decoration has its quantity')
  assert.ok(src.includes('data-deco-qty="${i}"'), 'every added line has its quantity')
})

test('the job piece total rolls up from the decorations, never merging them', () => {
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  // Two decorations on the same 300 shirts is 300 pieces, not 360: the largest line is the garment
  // count. The old single box made the shop choose between two wrong numbers.
  assert.match(src, /Math\.max\(\.\.\.lineQtys\)/, 'the garment count is the largest decoration line')
  assert.match(src, /if \(lineQtys\.length\) d\.quantities = /, 'a save derives quantities from the lines')
  assert.match(src, /else if \(job\) delete d\.quantities/,
    'an edit that does not touch decorations must not blank a count this form never showed')
})

test('the job form reads: decorations, when and who, then notes — the rest is optional', () => {
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  const at = (needle) => src.indexOf(needle)
  const order = {
    decorations: at('id="job-more-decorations"'),
    due: at('id="job-due" name="due_date"'),
    assigned: at('id="job-assigned"'),
    notes: at('name="notes"'),
    more: at('id="job-more"'),
    garment: at('id="job-garment"'),
    shipping: at('id="job-shipping-address"'),
  }
  for (const [k, v] of Object.entries(order)) assert.ok(v > 0, `${k} is still on the form`)
  assert.ok(order.decorations < order.due, 'due date follows the decorations')
  assert.ok(order.due < order.assigned, 'and the assignee follows the due date')
  assert.ok(order.assigned < order.notes, 'notes come next')
  // Garment and the address are behind one closed toggle, not loose fields at the bottom of a form
  // that the shop fills in on every walk-in.
  assert.ok(order.notes < order.more, 'the options fold follows the notes')
  assert.ok(order.more < order.garment && order.garment < order.shipping, 'garment and address live inside it')
  assert.match(src, /<details class="job-more" id="job-more">/)
  assert.match(src, /<summary class="fold-sum job-more-sum">Options/, 'the toggle is labelled')
  // Due date and assignee still share a row, so the form is no taller than it was.
  assert.match(src, /<div class="grid2">\s*<div class="field"><label for="job-due">/)
})

test('the options fold stays honest about what it holds, and never hides a saved garment', () => {
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  // A closed chevron over a saved garment would read as "this job has no garment", so the summary
  // names it and the fold opens itself whenever either field already has something in it.
  assert.match(src, /if \(job \|\| gIn\?\.value\.trim\(\) \|\| sIn\?\.value\.trim\(\) \|\| sizesTotal\(\) > 0\) more\.open = true/)
  // The header names each thing it holds — piece total, garment, address — never a fixed sentence.
  assert.match(src, /const bits = \[n > 0 \? `\$\{n\} pcs` : '', g, sh \? 'address' : ''\]\.filter\(Boolean\)/)
  assert.match(src, /if \(what\) what\.textContent = bits\.length \? ` · \$\{bits\.join\(' · '\)\}` : ''/)
})

test('the job form carries no standing help text under its fields', () => {
  // Every sentence that sat under a field is gone: it made a booking form read like a manual, and
  // the shop asked for it removed. The explanatory text that matters to a screen reader is still
  // there as sr-only descriptions, so nothing became unlabelled.
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf("title: job ? `Edit ${job.job_number}` : 'New job'"), src.indexOf('footer: `<button class="btn ghost" data-close>Cancel</button>'))
  const visible = [...body.matchAll(/class="dim" style="font-size:1[12](?:\.5)?px;margin-top:4px">([^<]{10,})/g)].map((m) => m[1])
  assert.deepEqual(visible, [], 'no dim help paragraphs under the job form fields')
  for (const gone of ['Pieces getting this decoration.', 'Each line is its own quote', 'What the purchase order buys', 'Up to 8 lines']) {
    assert.ok(!body.includes(gone), `"${gone}" should no longer be on the form`)
  }
  // The assignee sentence survives ONLY as the control's description, never as standing text.
  const assigneeHelp = body.includes('Who on the floor picks this up')
  if (assigneeHelp) assert.match(body, /<span id="job-assigned-hint" class="sr-only">Who on the floor picks this up/)
  assert.match(src, /<span id="cac-hint" class="sr-only">/)
  assert.match(src, /<span id="job-assigned-hint" class="sr-only">/)
  assert.match(src, /aria-describedby="job-assigned-hint"/)
})

test('a job booked on the board can carry a real size breakdown', () => {
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  // Without a grid a job books zero press minutes (jobPieces() reads jobs.sizes) and orders no
  // blanks. The form posts "24 S / 36 M", the one shape POST/PUT already parse into a grid.
  assert.match(src, /data-job-size="\$\{esc\(sz\)\}"/, 'each size has its own count box')
  assert.match(src, /const sizeText = \(\) => sizeSummary\(sizesRead\(\)\)/)
  assert.match(src, /if \(sizeTxt\) d\.quantities = sizeTxt/, 'a typed grid wins over the decoration total')
  assert.match(src, /else if \(lineQtys\.length\) d\.quantities = `\$\{Math\.max\(\.\.\.lineQtys\)\} pieces`/,
    'and falls back to the largest decoration line when no grid is typed')
  // An edit shows the grid the job already has, including a size the everyday columns omit.
  assert.match(src, /const sizeGrid = \[\.\.\.everyday, \.\.\.carried\.filter\(\(k\) => !everyday\.includes\(k\)\)\]/)
  // Keys must be the vocabulary the server validates, so they are upper-cased on read.
  assert.match(src, /String\(inp\.dataset\.jobSize\)\.toUpperCase\(\)/)
  // The count never reads as an order for nothing.
  assert.match(src, /'No sizes set — the job books no press time until they are\.'/)
})

test('the size grid lives in the same fold as the garment, not loose on the form', () => {
  const src = readFileSync(new URL('../public/js/views/board.js', import.meta.url), 'utf8')
  const fold = src.indexOf('<details class="job-more" id="job-more">')
  const body = src.indexOf('<div class="job-more-body">')
  const sizes = src.indexOf('id="job-sizes"')
  const garment = src.indexOf('id="job-garment"')
  const end = src.indexOf('id="job-shipping-address"')
  assert.ok(fold < body && body < sizes && sizes < garment && garment < end, 'sizes sit first inside the fold')
})
