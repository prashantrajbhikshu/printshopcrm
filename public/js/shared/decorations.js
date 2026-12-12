/** The editor, sample form and server all use the same choices and inheritance order.
 * Names are shop vocabulary, never foreign keys or instructions to a pricing formula. */
export const UNITS = { mm: 1, cm: 10, in: 25.4, ft: 304.8 }
export const FIELD_TYPES = {
  select: 'Dropdown', multi: 'Multiple choice', number: 'Number', checkbox: 'Checkbox', text: 'Short text', textarea: 'Instructions',
}
export const SIZE_MODES = { none: 'No size', presets: 'Presets', custom: 'Width × height', both: 'Presets or custom dimensions' }
export const AREA_UNITS = { mm: 'Per mm²', cm: 'Per cm²', in: 'Per in²', ft: 'Per ft²' }
const per = { piece: 'Per piece', batch: 'Per batch' }
export const COMPONENTS = {
  base: { label: 'Base price', bases: { ...per, color: 'Per color per piece', stitches: 'Per 1,000 stitches per piece' } },
  area: { label: 'Decoration area', bases: AREA_UNITS },
  time: { label: 'Machine time', bases: { minBatch: 'Per minute · batch', hourBatch: 'Per hour · batch', minPiece: 'Per minute · each', hourPiece: 'Per hour · each' } },
  material: { label: 'Material', bases: { ...per, ...AREA_UNITS } },
  setup: { label: 'Setup', bases: { batch: 'Once per batch', design: 'Per design' } },
  design: { label: 'Design', bases: { design: 'Per design', batch: 'Once per batch' } },
  finishing: { label: 'Finishing', bases: per },
  discount: { label: 'Quantity discount', bases: { percent: '% off subtotal' } },
  minimum: { label: 'Minimum order', bases: { batch: 'Order floor' } },
}

export const newRule = (charges = {}) => ({ subtype: '', material: '', grade: '', charges })
export const newSize = (mode = 'none', unit = 'mm') => ({ mode, unit, presets: [] })
export const newMethod = (id, name = '') => ({
  id, name, description: '', active: true, allowCustomer: true,
  subtypes: [], materials: [], fields: [], product: newSize(), size: newSize(), rules: [newRule()],
})

export function availableMaterials(method, library, subtype) {
  const links = new Map(method.materials.map(link => [link.id, link.subtypes]))
  return library.filter(({ id, active }) => active && links.has(id) && (!links.get(id).length || links.get(id).includes(subtype)))
}

export function choicesFor(method, library, input) {
  const subtypes = method.subtypes.filter(s => s.active)
  const materials = availableMaterials(method, library, input.subtype)
  const material = materials.find(m => m.id === input.material)
  const fields = []
  // Only earlier, currently visible dropdowns can be parents. A hidden answer must
  // not unlock a grandchild (or leave a hidden required field blocking the form).
  for (const f of method.fields) {
    if (f.subtype && f.subtype !== input.subtype) continue
    if (f.material && f.material !== material?.id) continue
    if (f.depends && (!fields.some(p => p.id === f.depends) || input.answers?.[f.depends] !== f.equals)) continue
    fields.push(f)
  }
  return { subtypes, materials, material, fields }
}

/** Client-side convenience, not validation. Posted combinations are checked again by the server. */
export function cleanSelection(method, library, input) {
  if (!method.subtypes.some(s => s.active && s.id === input.subtype)) input.subtype = ''
  const { material, fields } = choicesFor(method, library, input)
  if (!material) input.material = ''
  if (!material?.grades.includes(input.grade)) input.grade = ''
  if (!method.allowCustomer) input.customerSupplied = false
  const answers = {}
  for (const f of fields) {
    const value = input.answers?.[f.id]
    if (value == null || (f.type === 'select' && !f.options.includes(value))) continue
    if (f.type === 'multi') answers[f.id] = (Array.isArray(value) ? value : []).filter(v => f.options.includes(v))
    else answers[f.id] = value
  }
  input.answers = answers
  return input
}

/** One winner per component, not one winner per rule. A missing property inherits;
 * null explicitly switches it off. A grade always belongs to a material. */
export const specificity = r => (r.subtype ? 1 : 0) + (r.material ? 2 : 0) + (r.grade ? 4 : 0)
export function effectiveCharges(method, input) {
  const charges = {}, origins = {}
  const matches = method.rules.filter(r => (!r.subtype || r.subtype === input.subtype)
    && (!r.material || r.material === input.material) && (!r.grade || r.grade === input.grade))
  for (const rule of matches.sort((a, b) => specificity(a) - specificity(b))) {
    for (const [key, value] of Object.entries(rule.charges)) {
      charges[key] = value
      origins[key] = rule
    }
  }
  return { charges, origins }
}

export function scopeName(rule, method, materials) {
  return [rule.subtype && (method.subtypes.find(s => s.id === rule.subtype)?.name || 'Missing subtype'),
    rule.material && (materials.find(m => m.id === rule.material)?.name || 'Missing material'), rule.grade]
    .filter(Boolean).join(' / ') || 'Method default'
}

export function pricingInputs(charges, service) {
  const { base, material, setup, design, time } = charges
  const book = base?.source === 'book' ? service : null
  return {
    area: charges.area?.source === 'rate' || book?.axis === 'area',
    productArea: material?.source === 'rate' && Object.hasOwn(AREA_UNITS, material.basis),
    colors: book?.axis === 'colors' || base?.basis === 'color' || (book?.setup?.fee > 0 && book.setup.per === 'color'),
    stitches: book?.axis === 'stitches' || base?.basis === 'stitches',
    designs: setup?.basis === 'design' || design?.basis === 'design' || (setup === undefined && book?.setup?.fee > 0 && book.setup.per === 'design'),
    time: time?.source === 'rate' ? (time.basis.endsWith('Piece') ? 'each' : 'batch') : null,
  }
}
