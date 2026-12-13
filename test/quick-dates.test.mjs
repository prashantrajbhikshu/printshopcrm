import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

// core.js reads the DOM at import time; give it one, as the other view tests do.
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
for (const k of ['navigator', 'localStorage', 'location']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true })
globalThis.HTMLElement = dom.window.HTMLElement

const { dayPlus, quickDates, localDay, today } = await import('../public/js/core.js')

test('dayPlus walks calendar days, not 24-hour blocks', () => {
  // A daylight-saving change is 23 or 25 hours long; adding 864e5 to the instant lands on the wrong
  // day twice a year. The chips must say the day the date field will hold.
  assert.equal(dayPlus(0, new Date(2026, 2, 7)), '2026-03-07')
  assert.equal(dayPlus(1, new Date(2026, 2, 7)), '2026-03-08')   // US spring forward
  assert.equal(dayPlus(2, new Date(2026, 9, 31)), '2026-11-02')  // US fall back
  // Month and year ends.
  assert.equal(dayPlus(1, new Date(2026, 11, 31)), '2027-01-01')
  assert.equal(dayPlus(2, new Date(2028, 1, 28)), '2028-03-01')  // leap year
  assert.equal(dayPlus(0), today())
  assert.equal(dayPlus(1), localDay(new Date(Date.now() + 864e5)) === localDay() ? dayPlus(0) : dayPlus(1), 'stable')
})

test('quickDates offers today, tomorrow and the day after — each as its own one-press chip', () => {
  const html = quickDates('job-due', dayPlus(1))
  assert.match(html, /<div class="qdates" data-quick-group="job-due" role="group"/)
  const labels = [...html.matchAll(/class="qdate-l">([^<]+)</g)].map((m) => m[1])
  assert.deepEqual(labels, ['Today', 'Tomorrow', 'Day after'], 'the three days a shop actually books')
  const days = [...html.matchAll(/data-quick-date="(\d)"/g)].map((m) => Number(m[1]))
  assert.deepEqual(days, [0, 1, 2])
  // The chip carries the weekday and day number, so nobody has to count squares in a calendar.
  const when = new Date(`${dayPlus(1)}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })
  assert.ok(html.includes(`>${when}<`), 'tomorrow is spelled out, not just numbered')
  // Exactly the day already in the field is lit.
  assert.equal((html.match(/qdate on/g) || []).length, 1)
  assert.match(quickDates('x', dayPlus(1)), /class="qdate on" data-quick-date="1" aria-pressed="true"/)
})

test('the chips are wired to the date field they sit under, everywhere they are placed', () => {
  const core = read('public/js/core.js')
  // One delegated listener for the whole app: the chips arrive inside modals and guides long after
  // core.js has run, so per-field binding would miss half of them.
  assert.match(core, /closest\?\.\('\[data-quick-date\]'\)/)
  assert.match(core, /document\.getElementById\(group\.dataset\.quickGroup\)/)
  // Every save path reads the field, so the press must move the field — not carry a value itself.
  assert.match(core, /field\.dispatchEvent\(new Event\('input', \{ bubbles: true \}\)\)/)
  assert.match(core, /field\.dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\)/)
  // …and typing a date by hand keeps the highlight honest.
  assert.match(core, /const lightChips = \(group, value\) => \{[\s\S]{0,900}?const on = value === dayPlus\(i\)/)
  // A form left open across midnight re-stamps the weekday instead of keeping yesterday's calendar.
  assert.match(core, /if \(dayEl && dayEl\.textContent !== when\) dayEl\.textContent = when/)
  assert.match(core, /document\.addEventListener\('input', \(e\) => syncQuick\(e\.target\)\)/)

  // The three dates a job is actually booked for: the job form, the guided start, and the promise.
  for (const [file, id] of [['public/js/views/board.js', 'job-due'], ['public/js/views/do-job.js', 'dj-due'], ['public/js/views/capacity.js', 'pd']]) {
    const src = read(file)
    assert.ok(src.includes(`quickDates('${id}'`), `${file} should offer the quick dates`)
    assert.match(src, new RegExp(`id="${id}"`), `${file} must name the field the chips drive`)
  }
})

test('the quick dates are not offered twice on a screen that already has a preset row', () => {
  // Reports has its own range presets (this month, last month…), which are a different question.
  // The chips are for "what day is this due", so a range picker must not gain them.
  const reports = read('public/js/views/reports.js')
  assert.ok(!reports.includes('quickDates'), 'reports ranges are not due dates')
})

test('every date field that gained chips kept its own form name and value', () => {
  const board = read('public/js/views/board.js')
  // The job form's field still posts as due_date; the chips add no second input to the form.
  assert.match(board, /<input class="input" id="job-due" name="due_date" type="date" value="\$\{esc\(job\?\.due_date \|\| draft\?\.due_date \|\| ''\)\}">\$\{quickDates\('job-due'/)
  const jobs = read('public/js/views/do-job.js')
  assert.match(jobs, /<input class="input" id="dj-due" type="date" value="\$\{localDay\(due\)\}">\$\{quickDates\('dj-due'/)
  // Chips are <button type="button">: inside a <form> a bare button submits it, which would save the
  // job the moment somebody pressed "Tomorrow".
  const { quickDates: q } = { quickDates }
  assert.match(q('x'), /<button type="button" class="qdate/)
  assert.ok(!/name="[^"]*"/.test(q('x')), 'the chips must not post a value of their own')
})

test('the styles target the chips that exist, in both themes', () => {
  const css = read('public/css/app.css')
  assert.match(css, /\.qdates \{ display: grid; grid-template-columns: repeat\(auto-fit, minmax\(72px, 1fr\)\)/)
  assert.match(css, /\.qdate-l \{ font-size: 11\.5px; font-weight: 650; color: var\(--txt-2\); white-space: nowrap; \}/)
  // Colour comes from tokens so the light theme is not handed a dark chip.
  assert.match(css, /\.qdate\.on \{ background: color-mix\(in srgb, var\(--accent\) 15%/)
  assert.doesNotMatch(css, /\.qdate\.on \{[^}]*#[0-9a-f]{3,6}/i, 'no hard-coded colour in the chosen chip')
})
