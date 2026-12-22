import test from 'node:test'
import assert from 'node:assert/strict'
import { moneyFormatter } from '../public/js/shared/format.js'

test('a new shop writes money in Nepalese rupees with lakh grouping', async () => {
  process.env.PSC_DB = ':memory:'
  const { getSettings } = await import('../lib/db.mjs')
  const { currency, locale } = getSettings()
  assert.deepEqual([currency, locale], ['NPR', 'en-IN'])
  for (const charset of [undefined, 'latin1']) assert.equal(moneyFormatter({ currency, locale, charset }).money(1234567.5), 'Rs\u00a012,34,567.50')
})
