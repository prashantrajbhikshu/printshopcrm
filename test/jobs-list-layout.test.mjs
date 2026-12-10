import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

/**
 * The job history table at every width, resolved by a real CSS engine.
 *
 * The first attempt at this got the structure wrong: `overflow-x:auto` and `min-width:840px` were
 * on the SAME element (the table). A scroll container sized to its own min-width has nothing to
 * overflow, so the table simply widened the page and the shop reported "the table is not
 * scrollable". Nothing in the source looks wrong — you have to compute the layout to see it.
 *
 * jsdom cannot resize a window, so each width is evaluated by rewriting the media queries: blocks
 * whose range contains the width under test are made unconditional, the rest are disabled. That is
 * the cascade a browser would apply, not a reimplementation of it.
 */

const css = readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8')

const BODY = `<div class="card" id="list"><div class="tbl-wrap jobswrap">
  <table class="tbl stack jobs-list">
    <thead><tr><th>Job #</th><th class="num">Amount</th></tr></thead>
    <tbody><tr class="click" data-id="1">
      <td class="mono">JOB-1002</td>
      <td class="num jv-amt">$4,674.36</td>
    </tr></tbody>
  </table>
</div></div>`

/** Resolve computed styles for the tree above at `width` px. */
function at(width) {
  const rewritten = css.replace(/@media([^{]+)\{/g, (_m, cond) => {
    const max = cond.match(/max-width:\s*(\d+)px/)
    const min = cond.match(/min-width:\s*(\d+)px/)
    const inside = (!max || width <= +max[1]) && (!min || width >= +min[1])
    // Kept blocks become unconditional; dropped blocks can never match.
    return inside ? '@media (min-width: 0px) {' : '@media (min-width: 99999px) {'
  })
  const dom = new JSDOM(`<html><head><style>${rewritten}</style></head><body>${BODY}</body></html>`, { pretendToBeVisual: true })
  const win = dom.window
  const get = (sel, prop) => win.getComputedStyle(win.document.querySelector(sel))[prop]
  return { get, dom }
}

const WIDTHS = [1400, 1200, 1000, 900, 800, 721, 720, 600, 375]

test('above the card tier, the TABLE is a real table, not its own scroll box', () => {
  for (const w of WIDTHS.filter((x) => x > 720)) {
    const { get, dom } = at(w)
    assert.equal(get('table.jobs-list', 'display'), 'table',
      `at ${w}px the table must stay a table; a block scroll box would nest inside the wrapper`)
    assert.equal(get('table.jobs-list', 'overflowX'), 'visible',
      `at ${w}px the table must not scroll itself — that is the wrapper's job`)
    dom.window.close()
  }
})

test('the WRAPPER scrolls sideways and the table carries the width floor', () => {
  for (const w of [1150, 1000, 900, 800, 721]) {
    const { get, dom } = at(w)
    assert.equal(get('.jobswrap', 'overflowX'), 'auto', `at ${w}px the wrapper must scroll`)
    assert.equal(get('table.jobs-list', 'minWidth'), '900px',
      `at ${w}px the table needs a floor to scroll to — without it there is nothing to overflow`)
    // …and it must NOT still be pinned to 100%, which is what silently defeated the floor before.
    assert.equal(get('table.jobs-list', 'width'), 'auto',
      `at ${w}px width:100% would cap the table at the container, so it would never overflow`)
    dom.window.close()
  }
})

test('wide desktops are not given a pointless scrollbar', () => {
  // Above 1150px the eight columns fit; a stray min-width here would add a scrollbar for nothing.
  for (const w of [1200, 1400, 1920]) {
    const { get, dom } = at(w)
    // Unset min-width computes to `auto`; anything with a px value would be a floor we added.
    assert.match(get('table.jobs-list', 'minWidth'), /^(auto|0px)$/,
      `at ${w}px the table must not be floored — a stray min-width adds a scrollbar for nothing`)
    dom.window.close()
  }
})

test('the card tier releases both the floor and the scroll, so cards are not in a scroll box', () => {
  for (const w of [720, 600, 375]) {
    const { get, dom } = at(w)
    assert.equal(get('.jobswrap', 'overflowX'), 'visible', `at ${w}px the wrapper must stop scrolling`)
    assert.equal(get('table.jobs-list', 'minWidth'), '0px', `at ${w}px a leftover floor would leave cards scrolling`)
    dom.window.close()
  }
})

test('cards win the specificity fight with the generic .tbl.stack stacking', () => {
  // <tr> would be `block` under the global rule and `grid` under ours; only the winner matters.
  for (const w of [720, 600, 375]) {
    const { get, dom } = at(w)
    assert.equal(get('tr.click', 'display'), 'grid',
      `at ${w}px the job row must be a grid card, not the generic full-width stack`)
    assert.equal(get('table.jobs-list thead', 'display'), 'none', `at ${w}px the header row must be gone`)
    dom.window.close()
  }
})

test('the amount stays the biggest thing on a phone card', () => {
  const { get, dom } = at(375)
  assert.equal(get('td.jv-amt', 'textAlign'), 'right')
  assert.match(get('td.jv-amt', 'fontWeight'), /^(700|bold)$/)
  dom.window.close()
})
