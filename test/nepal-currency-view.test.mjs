import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * Nepali rupees, in the two places a shop meets them before anything is saved.
 *
 * The formatter itself is covered by bin/gate.mjs, and the whole path through the server by
 * bin/gate-e2e.mjs. What is left is the Settings screen, which is a browser module with DOM side
 * effects and so is checked by reading it: the currency a shop picks has to be offered, written
 * the way that currency is written, and answered by the format dropdown underneath it.
 *
 * NPR was absent entirely. A Nepali shop could not say what its money was, and the obvious fix —
 * a shop setting ne-NP — would have put Devanagari digits on a PDF whose font has no glyph for
 * them. These cases hold the shape of the answer: Rs and lakh grouping, Latin digits, every screen
 * and every document agreeing.
 */

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const sp = (s) => String(s).replace(/\s/g, ' ')

test('Nepal is offered in the currency picker, and Nepal is offered as a format', async () => {
  const F = await import('../public/js/shared/format.js')
  assert.ok(F.CURRENCY_CHOICES.includes('NPR'), 'NPR is in the Settings → Shop currency picker')
  assert.ok(F.CURRENCY_CHOICES.indexOf('NPR') === F.CURRENCY_CHOICES.indexOf('INR') + 1, '…next to its neighbour, where a shop looks first')
  assert.ok(F.LOCALE_CHOICES.some(([tag]) => tag === 'ne-NP-u-nu-latn'), 'Nepali is offered as a number/date format')
  assert.equal(F.defaultLocaleFor('NPR'), 'en-IN')
  assert.equal(F.defaultLocaleFor('USD'), 'en-US', 'nothing else moved')
})

test('the money NPR is written with is the money a Nepali shop reads', async () => {
  const F = await import('../public/js/shared/format.js')
  const onScreen = F.moneyFormatter({ currency: 'NPR' })
  assert.equal(sp(onScreen.money(123456.78)), 'Rs 1,23,456.78')
  assert.equal(sp(onScreen.money(1234.5)), 'Rs 1,234.50')
  assert.equal(onScreen.symbol, 'Rs', 'a sign, not the ISO code, beside every other row that shows a sign')
  // The PDF's Helvetica has no ₹, no रू and no Devanagari digits.
  const pdf = F.moneyFormatter({ currency: 'NPR', charset: 'latin1' })
  for (const s of [pdf.money(123456.78), pdf.money0(1260000), pdf.moneyShort(2.5), pdf.number(1234567)]) {
    assert.ok(!/[^\x20-\x7E\xA0-\xFF€]/.test(s), `drawable on a PDF: ${s}`)
  }
  assert.equal(sp(pdf.money(123456.78)), 'Rs 1,23,456.78', 'and identical to what the screen says')
  // A shop that picked a format keeps it. That is the whole point of it being a setting.
  assert.equal(sp(F.moneyFormatter({ currency: 'NPR', locale: 'en-US' }).money(123456.78)), 'Rs 123,456.78')
})

test('Settings → Shop writes NPR the Nepali way, and moves the format dropdown with it', () => {
  const misc = read('../public/js/views/misc.js')
  // The dropdown row for each currency is previewed in that currency's own conventions. It used to
  // be previewed in the SHOP's locale, so every NRs row read "NPR 1,234.50" — a code in a list of
  // signs, which is exactly the "I do not see Nepalese currency here" this is fixing.
  assert.match(misc, /const preview = \(c\) => moneyFormatter\(\{ currency: c, locale: s\.currency && c === cur \? loc : defaultLocaleFor\(c\) \}\)/)
  assert.match(misc, /\$\{esc\(preview\(c\)\.money\(1234\.5\)\)\}/)
  // Picking a currency repaints the page, because half of it is labelled in that currency: the
  // "Shop rate (Rs/hr)" label, the screen fee, the upcharge grid, the previews and the format list.
  const shop = misc.slice(misc.indexOf('id="shop"'), misc.indexOf('id="costing"'))
  assert.ok(shop.includes('id="fs-currency"') && shop.includes('name="currency"'), 'inside #shop, so the one Save button submits it')
  assert.match(misc, /const currencySel = \$\('#fs-currency'\)\s*\n\s*if \(currencySel\) currencySel\.onchange = \(\) => \{/)
  assert.match(misc, /settingsView\(\{ draft: held \}\)/, 'repaints from the form\'s own answers, so nothing typed is lost')
  assert.match(misc, /const followsCurrency = loc === defaultLocaleFor\(cur\) \|\| loc === 'en-US'/)
  // The sign on "Shop rate (…/hr)" comes from the form's currency, not from the last saved one.
  assert.match(misc, /const sym = cur === shopCurrency\(\) \? shopSymbol\(\) : preview\(cur\)\.symbol/)
  assert.match(read('../public/js/core.js'), /export const shopCurrency = \(\) => fmt\.currency/)
  // The format row the shop is on says what it is, not the language ICU files it under.
  assert.match(misc, /labelOf\(t, label\)/)
  assert.ok(misc.includes('CURRENCY_LOCALE_LABEL[cur]'))
})

test('choosing NPR reaches the server, and the PDF a customer gets is in rupees', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const dbm = await import('../lib/db.mjs')
  const pdf = await import('../lib/pdf.mjs')
  const db = new DatabaseSync(':memory:')
  dbm.initDb(db)
  const prev = dbm.getDb(); dbm.setDefaultDb(db)
  try {
    dbm.applySettingsPatch({ currency: 'NPR', locale: 'en-IN' })
    assert.equal(sp(dbm.shopFormat().money(1234.5)), 'Rs 1,234.50')
    assert.equal(dbm.publicSettings().currency, 'NPR', 'and the browser is told, so every screen agrees with the PDF')

    const settings = { ...dbm.getSettings(), shop_name: 'Himalayan Prints', shop_address: 'Thamel, Kathmandu' }
    const doc = { invoice_number: 'INV-2001', number: 'INV-2001', subtotal: 123456, tax: 0, total: 123456, amount_due: 123456, amount_paid: 0, created_at: '2026-12-01', due_date: '2026-12-15', status: 'sent' }
    const items = [{ description: 'Heavy tee', qty: 100, unit_price: 1234.56, sizes: { M: 100 } }]
    const bytes = pdf.renderDocument('INVOICE', { doc, contact: { name: 'Sita Sharma', email: 's@example.test' }, settings, items }).toString('latin1')
    assert.ok(bytes.includes('Rs\xa01,23,456.00'), 'the total, written the Nepali way')
    assert.ok(!/\$[0-9]/.test(bytes), 'no dollar sign')
    assert.ok(!/[\u0966-\u096F]/.test(bytes), 'no Devanagari digits the font cannot draw')
  } finally { dbm.setDefaultDb(prev); db.close() }
})
