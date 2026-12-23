/**
 * What the `staff` role may reach, and what is taken out of what it gets.
 *
 * Owners and managers see money and administration. Employees work on jobs. Hiding a menu item
 * protects nothing, so both rules are applied by the server's session gate:
 *   1. An allowlist. A route added later is refused to staff until someone decides otherwise.
 *   2. Redaction. A job row carries prices in several columns, so they are removed on the way out.
 */
const ID = '[0-9]+'
const route = (methods, pattern) => ({ methods: methods.split(' '), re: new RegExp(`^${pattern}/?$`) })

const ALLOWED = [
  // Signing in and out, and the public endpoints a signed-in browser may also call.
  route('GET HEAD POST PUT PATCH DELETE', '/api/(auth|embed)/.*'),
  route('POST', '/api/capture'),
  // App shell. Settings is trimmed to identity and display options below.
  route('GET HEAD', '/api/(settings|chrome/badges|notify/status|today|project-support)'),
  // Jobs: read them and move them. Creating, editing and deleting carry prices, so they are not here.
  route('GET HEAD', '/api/(board|jobs|tv|staff|art|capacity)'),
  route('GET HEAD', `/api/jobs/${ID}`),
  // Building or downloading the purchase order is manager work; staff only count what arrives on it.
  route('GET HEAD', `/api/jobs/${ID}/(purchase-orders|print-package|packing-slip\\.pdf|pick-ticket\\.pdf)`),
  route('PATCH', `/api/jobs/${ID}/stage`),
  route('GET HEAD POST', '/api/scan(/[^/]+)?'),
  // Production tasks, receiving, counts and shipping. Manager-only actions are gated on the route.
  route('GET HEAD POST PUT PATCH DELETE', '/api/(production|shipping)(/.*)?'),
  route('GET HEAD POST', `/api/orders/${ID}/shipments`),
  // Codes to hold up to a customer. Changing them is manager-only on the route.
  route('GET HEAD', '/api/qr-codes'),
  // Report damage on a job and see one's own reports there. The list, totals and money are manager-only.
  route('GET HEAD', `/api/waste/(options|jobs/${ID})`),
  route('POST', '/api/waste'),
  // The receiving queue, read-only, with costs removed.
  route('GET HEAD', '/api/purchasing'),
  route('POST', `/api/purchase-orders/${ID}/receive`),
  // Artwork and proofs.
  route('GET HEAD POST DELETE', `/api/jobs/${ID}/art(-production|-assets)?(/.*)?`),
  route('POST', `/api/jobs/${ID}/mockup-compositions`),
  route('POST', `/api/art/${ID}/(send|decide)`),
  route('GET HEAD', '/api/catalog/.*')
]

export function staffMayUse(method, path) {
  if (!path.startsWith('/api/')) return true
  return ALLOWED.some((r) => r.methods.includes(method) && r.re.test(path))
}

const SETTING = /^(shop_(name|logo|email|phone|address)|brand_.*|currency|locale|timezone|send_email|default_turnaround_days|press_type)$/
const MONEY_KEY = /^(pricing|matrix|decoration_pricing|money|subtotal|tax|balance|deposit.*|margin.*|revenue.*|profit.*)$|(^|_)(price|cost|amount|upcharges?|fee|rate)s?(_cents)?$/
const FLOOR_ACTIVITY = new Set(['stage', 'job', 'production', 'art'])

function strip(value) {
  if (Array.isArray(value)) return value.map(strip)
  if (typeof value === 'string') {
    // Several job columns hold JSON text (line_sizes, est_items) with a unit price on every line.
    if (!/^[[{]/.test(value) || !/price|cost|pricing|matrix|upcharge/.test(value)) return value
    try { return JSON.stringify(strip(JSON.parse(value))) } catch { return value }
  }
  if (!value || typeof value !== 'object' || typeof value.toJSON === 'function') return value
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    // The job card reads these as present-but-empty.
    if (key === 'amount_due' || key === 'amount_paid') out[key] = null
    else if (key === 'payments') out[key] = []
    // Timeline entries about quotes, invoices and payments quote the figure in their text.
    else if (key === 'activities' && Array.isArray(v)) out[key] = strip(v.filter((a) => FLOOR_ACTIVITY.has(a?.type)))
    else if (!MONEY_KEY.test(key)) out[key] = strip(v)
  }
  return out
}

export function redactForStaff(path, body) {
  // Carrier rates belong to the separately granted "staff may buy labels" permission.
  if (/^\/api\/(shipping\/|production\/jobs\/[0-9]+\/labels)/.test(path)) return body
  if (/^\/api\/settings\/?$/.test(path) && body?.settings) {
    return { ...body, settings: Object.fromEntries(Object.entries(body.settings).filter(([k]) => SETTING.test(k))) }
  }
  return strip(body)
}
