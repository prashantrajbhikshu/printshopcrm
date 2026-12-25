/** The words both sides use for waste and damage. The server validates against the same list. */
export const WASTE_REASONS = [
  ['misprint', 'Misprint'],
  ['damaged', 'Damaged'],
  ['machine_fault', 'Machine fault'],
  ['operator_error', 'Operator error'],
  ['supplier_defect', 'Supplier defect'],
]
export const wasteReason = (key) => WASTE_REASONS.find(([k]) => k === key)?.[1] || String(key || '')

/**
 * How many pieces a typed quantity means, or null when it does not say.
 *
 * The quantity is kept as the text the person typed ("5 pcs", "5 (2 XL, 3 L)"). Stock and money
 * need the number at the front of it. "5-6", "24x36" and "2 dozen" are refused rather than read as
 * 5, 24 and 2: a wrong count here is a wrong loss and wrong stock.
 */
export function wastePieces(value) {
  const typed = /^(\d{1,3}(?:,\d{2,3})*,\d{3}|\d+)(.*)$/.exec(String(value ?? '').trim())
  if (!typed || /^\s*[-–—.,:/+&x×*]?\s*\d/i.test(typed[2]) || /^\s*(dozens?|doz|dz)\b/i.test(typed[2])) return null
  const pieces = Number(typed[1].replaceAll(',', ''))
  return pieces >= 1 && pieces <= 1000000 ? pieces : null
}
/** A quantity as a person reads it: "5 pieces", or whatever words were typed with the number. */
export const wasteQuantity = (row) => (/^\d+$/.test(row.quantity) ? `${row.quantity} piece${Number(row.quantity) === 1 ? '' : 's'}` : String(row.quantity))

export const WASTE_STATUSES = [
  ['pending', 'Pending'],
  ['approved', 'Approved'],
  ['rejected', 'Rejected'],
  ['void', 'Voided'],
]
export const wasteStatus = (key) => WASTE_STATUSES.find(([k]) => k === key)?.[1] || String(key || '')

/** The four parts of one spoiled piece's cost, in the order they are shown. */
export const WASTE_COSTS = [
  ['unit_product_cost', 'Blank product'],
  ['unit_material_cost', 'Ink / film'],
  ['unit_machine_cost', 'Machine'],
  ['unit_labor_cost', 'Labor'],
]
