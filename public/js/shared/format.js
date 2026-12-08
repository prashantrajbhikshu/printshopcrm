/**
 * How an amount is written — imported by BOTH the browser (as a module URL) and the server (as a
 * file path), the same way pricing.js is. One source of truth: the total a customer sees on screen
 * is spelled the way it is on their PDF, in the email, on the pay page and in the assistant.
 *
 * Until this existed, money was formatted as `'$' + n.toLocaleString('en-US')` in nine separate
 * places — core.js, pdf.mjs, agent.mjs, assistant.mjs, quickquote.mjs, slack.mjs, automations.mjs,
 * server.mjs and the gang-sheet embed — and dates as `toLocaleDateString('en-US')` in three more.
 * A shop in Manchester, Toronto, Berlin or Sydney saw `$` on every screen and every document it
 * gave a customer, with no setting that could change it. On an invoice that is not cosmetic.
 *
 * The shop chooses a currency (ISO 4217) and a locale (BCP 47) once, in Settings. Both default to
 * what the app has always done, so an existing install prints byte-for-byte what it printed before.
 * Anything unrecognised falls back to the default rather than throwing — a formatter that can
 * crash a PDF over a typo in a settings row is worse than one that prints dollars.
 *
 * One shop, one currency. Per-customer currencies and exchange rates are deliberately out of scope.
 */

export const DEFAULT_CURRENCY = 'USD'
export const DEFAULT_LOCALE = 'en-US'

// The currencies this runtime actually knows. Intl accepts ANY three letters as "well-formed" —
// `currency: 'ABC'` formats as "ABC 5.00" without complaint — so the shape check alone would let a
// typo through to every invoice. supportedValuesOf is Node 18+ / every current browser; where it
// is missing, well-formed is the best that can be checked.
const KNOWN_CURRENCIES = typeof Intl.supportedValuesOf === 'function' ? new Set(Intl.supportedValuesOf('currency')) : null

/** An ISO 4217 code this runtime can format: 'USD', 'EUR', 'GBP' — not 'usd', not 'US$', not 'ABC'. */
export function isCurrencyCode(code) {
  const c = String(code || '')
  if (!/^[A-Z]{3}$/.test(c)) return false
  if (KNOWN_CURRENCIES) return KNOWN_CURRENCIES.has(c)
  try { new Intl.NumberFormat('en', { style: 'currency', currency: c }); return true } catch { return false }
}

/**
 * A locale tag Intl has data for: 'en-US', 'fr-CA', 'de', 'pt-BR'. Not 'en_US' (wrong separator),
 * and not 'american' — which is syntactically a valid eight-letter language subtag, so
 * getCanonicalLocales passes it and NumberFormat then silently falls back to whatever the runtime's
 * default locale is. supportedLocalesOf is the check that asks whether the data is really there.
 */
export function isLocale(tag) {
  const s = String(tag || '').trim()
  if (!s) return false
  try { return Intl.NumberFormat.supportedLocalesOf([s]).length === 1 } catch { return false }
}

/**
 * Currencies offered in the Settings picker. Any ISO code Intl knows works; this is just the list a
 * shop is likely to want without typing it. Ordered by how often a print shop is in that country.
 */
export const CURRENCY_CHOICES = [
  'USD', 'CAD', 'GBP', 'EUR', 'AUD', 'NZD', 'MXN', 'JPY', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK',
  'ZAR', 'INR', 'NPR', 'BRL', 'SGD', 'HKD', 'AED', 'PHP', 'THB', 'MYR', 'IDR', 'KRW', 'TRY', 'ILS',
]

/**
 * How a currency is written when the shop has not chosen a locale for it.
 *
 * Every other entry in the picker already reads correctly from en-US ("$1,234.50", "€1,234.50").
 * Nepali rupees did not: without a locale, NPR came out as the ISO code — "NPR 1,23,456.78". The
 * grouping was right (the lakh pattern Nepal uses) but a shop that had just picked NPR in the
 * dropdown was shown a code where every other row showed a sign, and a code on an invoice reads
 * as a placeholder. So a currency with a home market carries that market's own conventions:
 *
 *   NPR  →  en-IN + narrowSymbol  →  "Rs 1,23,456.78"
 *
 * en-IN is where ICU carries the `Rs` narrow symbol for NPR — ne-NP narrowSymbol is रू, which the
 * PDF's Helvetica cannot draw and which would print as "NPR 1,23,456.78" in a document but
 * "रू 1,23,456.78" on screen. Same money written two ways is worse than either. It also groups
 * amounts the lakh way and writes dates "28 Aug", so a Nepali shop's estimate lines up with how
 * its suppliers and banks write the same numbers. It is a DISPLAY default only: the locale
 * setting still wins wherever the shop has chosen one, and `narrowSymbol` is only applied when it
 * actually yields a drawable sign.
 *
 * Only NPR needs an entry so far; this is a table, not a special case.
 */
export const CURRENCY_DEFAULT_LOCALE = { NPR: 'en-IN' }

/**
 * What to call a currency's home-market format in the Settings dropdown. Only used to label the
 * row the shop is on when that row came from the currency rather than from picking a language —
 * "English (India)" is a strange thing to tell a shop in Kathmandu that its rupees are written the
 * Nepali way. A shop that picks any other row still sees that row's own name.
 */
export const CURRENCY_LOCALE_LABEL = { NPR: 'Nepal — Rs, lakh grouping' }

/**
 * "Nepalese Rupees (NPR)" — the currency's name, then its ISO code.
 *
 * The picker listed `NPR — Rs 1,234.50` and nothing else, so the thirty-second row in a box that
 * scrolls four rows at a time had no word in it that a person looking for Nepal would scan for,
 * and a native <select> matches type-ahead on the text an option STARTS with. Name first makes the
 * list findable by "nep", "pound" or "euro" as well as by code, and the codes are still all there.
 * Falls back to the bare code where Intl.DisplayNames does not exist (any current browser has it).
 */
let CURRENCY_NAMES = null
function currencyName(code) {
  if (CURRENCY_NAMES === null) {
    try { const d = new Intl.DisplayNames('en', { type: 'currency' }); CURRENCY_NAMES = (c) => String(d.of(c) || '') } catch { CURRENCY_NAMES = () => '' }
  }
  return CURRENCY_NAMES(code)
}
/** The row text for a currency in the Settings picker: "Nepalese Rupees (NPR)" or just "NPR". */
export function currencyLabel(code) {
  const name = currencyName(code)
  return name && name !== code ? `${name} (${code})` : code
}

/** Currencies whose default display is the short local sign ("Rs") rather than the ISO code. */
const NARROW_SYMBOL = new Set(['NPR'])

/**
 * The locale to write a currency in when the shop has not chosen one: the currency's own home
 * locale where that matters, otherwise the app's default.
 *
 * The tag is always one this runtime can format (`isLocale()`), so a currency in this table whose
 * locale the build lacks falls back to the app default rather than handing Intl a tag it will
 * silently ignore.
 */
export function defaultLocaleFor(currency) {
  const tag = CURRENCY_DEFAULT_LOCALE[String(currency || '')]
  return tag && isLocale(tag) ? tag : DEFAULT_LOCALE
}

/** Locales offered in the Settings picker, as [tag, label]. Any BCP 47 tag works; these are the common ones. */
export const LOCALE_CHOICES = [
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['en-CA', 'English (Canada)'],
  ['fr-CA', 'Français (Canada)'],
  ['en-AU', 'English (Australia)'],
  ['en-NZ', 'English (New Zealand)'],
  ['en-IE', 'English (Ireland)'],
  ['de-DE', 'Deutsch'],
  ['fr-FR', 'Français'],
  ['es-ES', 'Español (España)'],
  ['es-MX', 'Español (México)'],
  ['nl-NL', 'Nederlands'],
  ['it-IT', 'Italiano'],
  ['pt-BR', 'Português (Brasil)'],
  ['sv-SE', 'Svenska'],
  ['da-DK', 'Dansk'],
  ['nb-NO', 'Norsk'],
  ['pl-PL', 'Polski'],
  ['ja-JP', '日本語'],
  ['en-IN', 'English (India)'],
  // Nepali money is written "Rs 1,23,456.78" with lakh grouping on screen and in PDFs. The
  // `u-nu-latn` numbering system is deliberate: without it Intl prints Devanagari digits
  // (१,२३,४५६), which the PDF font cannot draw and no quantity column beside it uses.
  //
  // Labelled in Latin script, and first: a native <select> jumps to an option by the TEXT IT
  // STARTS WITH, so a row beginning "नेपाली" is unreachable to anyone typing "nep" — which is
  // everyone looking for it in an English screen.
  ['ne-NP-u-nu-latn', 'Nepali (Nepal)'],
  ['en-ZA', 'English (South Africa)'],
  ['en-SG', 'English (Singapore)'],
]

// Every character the PDF renderer can draw: Helvetica with WinAnsiEncoding, emitted as latin-1,
// plus the euro sign, which WinAnsi carries at 0x80 and lib/pdf.mjs maps there. A currency symbol
// outside this set (₹, ₩, ₪, zł, रू) would print as '?', so the PDF formatter spells those
// currencies by ISO code instead — "INR 1,234.50" is honest; "? 1,234.50" is a document the shop
// cannot send.
const LATIN1_PLUS_EURO = /^[\x20-\x7E\xA0-\xFF€]*$/

// Nepali (and other Devanagari) locales are formatted in their own numbering system by default,
// which the PDF font cannot draw at all — a Nepali shop would get "? १,२३,४५६.७८" where the
// digits are unreadable boxes. The PDF asks for Latin digits explicitly for those locales; the
// lakh grouping and the Rs sign are unaffected, so the document still reads the Nepali way.
const LATIN_DIGITS_FOR = /^(ne|hi|mr|bn)(-|$)/

const CACHE = new Map()

/**
 * The formatter for a shop. `currency` and `locale` come from its settings; both are optional and
 * both are validated here, so callers pass whatever the settings row holds and never think about it.
 *
 *   money(n)       → "$1,234.50"    "-$40.00"    "1.234,50 €"    "£1,234.50"    "¥1,235"    "Rs 1,23,456.78"
 *   money0(n)      → "$1,235"       whole units, for dashboards and tiles
 *   moneyShort(n)  → "$2" / "$2.50" up to the currency's own precision, for compact labels
 *   number(n)      → "1,234"        a plain count in the same locale
 *   symbol         → "$" / "€" / "£" — for labels like "Shop rate ($/hr)"
 *   currency, locale — what was actually resolved after validation
 *
 * `charset: 'latin1'` is for the PDF renderer, whose font cannot draw every symbol (see above).
 *
 * Formatters are cached per (locale, currency, charset): Intl.NumberFormat construction costs more
 * than a whole dashboard's worth of formatting calls, and money() is called in loops.
 */
export function moneyFormatter({ currency, locale, charset } = {}) {
  const cur = isCurrencyCode(currency) ? currency : DEFAULT_CURRENCY
  // An unusable or unset locale follows the currency (see defaultLocaleFor) — not the US default
  // it used to follow regardless. A Nepali shop that picks NPR in the picker therefore gets
  // "Rs 1,23,456.78" on every screen without also having to find the locale dropdown, and a shop
  // that already chose en-US keeps en-US and reads "NPR 123,456.78", exactly as before.
  const loc = isLocale(locale) ? locale : defaultLocaleFor(cur)
  // Ask Intl for Latin digits, once, in a tag it still accepts: `ne-NP` → `ne-NP-u-nu-latn`.
  const digits = charset === 'latin1' && LATIN_DIGITS_FOR.test(loc) && !loc.includes('-u-') ? `${loc}-u-nu-latn` : loc
  const key = `${digits}|${cur}|${charset || ''}`
  const hit = CACHE.get(key)
  if (hit) return hit

  const base = { style: 'currency', currency: cur }
  // "Rs 1,23,456.78" not "NPR 1,23,456.78" — but only when Intl's short sign for this currency in
  // this locale is itself drawable in the PDF (Rs is WinAnsi; रू is not).
  if (NARROW_SYMBOL.has(cur)) {
    const narrow = new Intl.NumberFormat(digits, { ...base, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((p) => p.type === 'currency')?.value ?? ''
    if (charset !== 'latin1' || LATIN1_PLUS_EURO.test(narrow)) base.currencyDisplay = 'narrowSymbol'
  }
  // Every formatter below is built from `digits`, never from the raw tag: a construction site that
  // says `loc` hands the PDF Devanagari numerals again for one of the four formats and not the
  // other three, which is exactly how a total and a quantity end up in different scripts.
  let full = new Intl.NumberFormat(digits, base)
  const symbolOf = (f) => f.formatToParts(0).find((p) => p.type === 'currency')?.value ?? cur
  if (charset === 'latin1' && !LATIN1_PLUS_EURO.test(symbolOf(full))) {
    base.currencyDisplay = 'code'
    full = new Intl.NumberFormat(digits, base)
  }
  const places = full.resolvedOptions().maximumFractionDigits
  const whole = new Intl.NumberFormat(digits, { ...base, minimumFractionDigits: 0, maximumFractionDigits: 0 })
  const plain = new Intl.NumberFormat(digits)
  // Planning prices use cent increments even in currencies whose ordinary display
  // drops decimals. A price floor must never be displayed below its computed value.
  const model = new Intl.NumberFormat(digits, { ...base, minimumFractionDigits: Math.max(2, places), maximumFractionDigits: Math.max(2, places) })

  // Never NaN, never Infinity, and never negative zero: `-$0.00` on a paid-in-full invoice is the
  // kind of thing a customer phones about.
  const num = (n) => { const v = Number(n); if (!Number.isFinite(v)) return 0; return Object.is(v, -0) ? 0 : v }

  const f = {
    currency: cur,
    locale: loc,
    symbol: symbolOf(full),
    money: (n) => full.format(num(n)),
    moneyModel: (n) => model.format(num(n)),
    // Math.round first, then format: Intl rounds half away from zero, Math.round rounds half up,
    // and this is what the previous money0 did. Keeping the rounding keeps every dashboard tile.
    money0: (n) => whole.format(num(Math.round(num(n)))),
    // "$2" for a whole amount, "$2.50" otherwise — a minimum of 0 fraction digits with a maximum of
    // the currency's own would print "$2.5", which no price tag has ever said.
    moneyShort: (n) => { const v = num(n); return Number.isInteger(v) ? whole.format(v) : full.format(v) },
    number: (n) => plain.format(num(n)),
  }
  CACHE.set(key, f)
  return f
}
