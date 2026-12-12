import { api, $, esc, money, setPage, toast, onOnce, confirmModal, guardLeave, shopSymbol, announce } from '../core.js'
import { newMethod, newRule, COMPONENTS, FIELD_TYPES, SIZE_MODES, effectiveCharges, scopeName, choicesFor, pricingInputs, cleanSelection } from '../shared/decorations.js'
import { quantityBands } from '../shared/location-pricing.js'

let state, selected = '', dirty = false, sample = {}, preview = null, busy = false
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = '' } })
const clone = v => structuredClone(v)
const $view = () => $('#view')
const method = () => state?.methods.find(m => m.id === selected)
const id = prefix => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
const val = v => esc(v ?? '')
const moneyLabel = `${shopSymbol()} · shop currency`

export async function decorationsView() {
  setPage('Decorations & pricing')
  try {
    state = await api.get('/api/decorations')
    selected = state.methods[0]?.id || ''
    dirty = false; preview = null; sample = {}
    render()
    bind()
  } catch (e) {
    $view().innerHTML = `<div class="card"><div class="card-b"><h2>Could not load decorations</h2><p class="dim">${val(e.message)}</p><button class="btn sm" id="dc-reload">Try again</button></div></div>`
    bind()
  }
}

const select = (key, value, entries, label, cls = 'input') => `<div class="field"><label>${label}</label><select class="${cls}" ${key.startsWith('sample.') ? `data-sample="${key.slice(7)}"` : key === 'unused' ? 'data-pick="1"' : `data-edit="${key}"`}>${entries.map(([v, n]) => `<option value="${val(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${val(n)}</option>`).join('')}</select></div>`
const text = (key, value, label, opts = {}) => `<div class="field"><label>${label}</label><input class="input" data-edit="${key}" type="${opts.type || 'text'}" value="${val(value)}" ${opts.min !== undefined ? `min="${opts.min}"` : ''} ${opts.step ? `step="${opts.step}"` : ''} ${opts.placeholder ? `placeholder="${val(opts.placeholder)}"` : ''}></div>`
const check = (key, value, label) => `<label class="dc-check"><input ${key.startsWith('sample.') ? `data-sample="${key.slice(7)}"` : `data-edit="${key}"`} type="checkbox" ${value ? 'checked' : ''}> ${label}</label>`
const card = (title, body, extra = '') => `<section class="card"><div class="card-h"><h3>${title}</h3>${extra}</div><div class="card-b">${body}</div></section>`
const blank = name => `<option value="">— ${name} —</option>`
const nameOptions = items => items.map(x => [x.id, x.name])

function tabs() {
  return `<div class="tabs" id="pm-tabs" style="margin-bottom:14px" role="tablist" aria-label="Pricing settings">
    ${[['screen','Screen Print'],['embroidery','Embroidery'],['dtf','DTF'],['book','Your prices'],['matrices','Your matrices'],['decorations','Decorations & pricing']]
      .map(([k,l]) => `<button type="button" role="tab" data-c="${k}" class="${k==='decorations'?'on':''}" aria-selected="${k==='decorations'}" tabindex="${k==='decorations'?0:-1}">${l}</button>`).join('')}
  </div>`
}

function render() {
  if (!state) return
  const m = method()
  const methodList = state.methods.map(x => `<button class="dc-method ${x.id===selected?'on':''}" type="button" data-method="${val(x.id)}" aria-pressed="${x.id===selected}"><span>${val(x.name)}</span><small>${x.active?'Active':'Disabled'}${x.rules.some(r=>Object.values(r.charges).some(c=>c?.source==='matrix'))?' · matrix':''}</small></button>`).join('')
  const panel = m ? renderEditor(m) : `<div class="card"><div class="card-b"><h3>No decoration selected</h3><p class="dim">Add a method to define the options and pricing your shop needs.</p></div></div>`
  $view().innerHTML = `<div class="stack dc-workspace">${tabs()}
    <div class="card"><div class="card-h"><div><h2 style="margin:0">Decorations &amp; pricing</h2><p class="dim" style="margin:5px 0 0">One configurable catalog for any service. Existing price-book rates and matrices stay connected; no jobs or estimates are changed here.</p></div><div class="spacer"></div><button class="btn sm" id="dc-save" ${dirty?'':'disabled'}>${busy?'Saving…':dirty?'Save changes':'Saved'}</button></div></div>
    <div class="dc-layout"><aside class="dc-list card"><div class="card-h"><h3>Methods</h3></div><div class="card-b"><div class="dc-method-list">${methodList}</div><button class="btn ghost sm" style="margin-top:12px;width:100%" id="dc-add-method">＋ Add a method</button><p class="dim dc-hint">Rename, disable, reorder or configure any existing or custom service.</p></div></aside><div class="dc-main">${panel}</div></div>
    ${renderLibrary()}
  </div>`
}

function renderEditor(m) {
  const subtypes = m.subtypes.map(s => {
    const linked=state.machines.find(x=>x.id===Number(s.machine_id))
    const choices=state.machines.filter(x=>x.active||x.id===Number(s.machine_id)).map(x=>[x.id,`${x.name} · ${x.method}`])
    return `<div class="dc-subtype" data-subrow="${val(s.id)}"><div class="dc-inline"><input class="input" data-edit="subtype.${val(s.id)}.name" aria-label="Subtype name" value="${val(s.name)}"><label class="dc-check"><input type="checkbox" data-edit="subtype.${val(s.id)}.active" ${s.active?'checked':''}> Active</label><button class="btn ghost sm" data-remove-subtype="${val(s.id)}">Remove</button></div><div class="grid2">${select(`subtype.${s.id}.machine_id`,s.machine_id??'',[[ '', 'No machine linked'],...choices],'Registered machine · optional')}</div>${linked?`<p class="dim dc-machine-summary">${money(linked.hourly_cost)} / hour · ${linked.output_hour||'Output not set'} units/hour · ${linked.setup_minutes||0} min setup</p>`:'<p class="dim dc-machine-summary">Choose a costing machine. Machine rates are edited in Machine &amp; job costs; no machine assignment is required.</p>'}</div>`
  }).join('')
  const allowedMaterials = m.materials.map(l => {
    const mat = state.materials.find(x => x.id === l.id)
    return `<div class="dc-inline"><strong>${val(mat?.name || 'Missing material')}</strong><div class="dc-chipchecks">${m.subtypes.length ? m.subtypes.map(s => `<label class="dc-check"><input type="checkbox" data-link="${val(l.id)}" data-sub="${val(s.id)}" ${l.subtypes.includes(s.id)?'checked':''}> ${val(s.name)}</label>`).join('') : '<span class="dim">Available to this method</span>'}</div><button class="btn ghost sm" data-unlink="${val(l.id)}">Unlink</button></div>`
  }).join('')
  const materialChoices = state.materials.filter(x=>x.active&&!m.materials.some(l=>l.id===x.id)).map(x=>[x.id,x.name])
  const size = config => `<div class="grid2">${select('size.mode',config.mode,Object.entries(SIZE_MODES), 'Decoration size')}${select('size.unit',config.unit,[['mm','Millimetres'],['cm','Centimetres'],['in','Inches'],['ft','Feet']], 'Measurement unit')}</div>
    ${['presets','both'].includes(config.mode)?`<div class="dc-presets">${config.presets.map((p,i)=>`<div class="dc-inline"><input class="input" data-edit="size.preset.${i}.name" aria-label="Preset name" value="${val(p.name)}" placeholder="Name"><input class="input" data-edit="size.preset.${i}.width" aria-label="Preset width" type="number" min="0" step="any" value="${val(p.width)}" placeholder="Width"><input class="input" data-edit="size.preset.${i}.height" aria-label="Preset height" type="number" min="0" step="any" value="${val(p.height)}" placeholder="Height"><button class="btn ghost sm" data-remove-preset="${i}">Remove</button></div>`).join('')}<button class="btn ghost sm" data-add-preset="size">＋ Size preset</button></div>`:''}`
  const product = `<div class="grid2">${select('product.mode',m.product.mode,[['none','No product size'],['apparel','Garment sizes (S–6XL)'],['presets','Product presets'],['custom','Custom product dimensions'],['both','Presets or custom dimensions']], 'Product size')}${select('product.unit',m.product.unit,[['mm','Millimetres'],['cm','Centimetres'],['in','Inches'],['ft','Feet']], 'Product unit')}</div>
    ${['presets','both'].includes(m.product.mode)?`<div class="dc-presets">${m.product.presets.map((p,i)=>`<div class="dc-inline"><input class="input" data-edit="product.preset.${i}.name" aria-label="Product preset name" value="${val(p.name)}" placeholder="Name"><input class="input" data-edit="product.preset.${i}.width" aria-label="Product width" type="number" min="0" step="any" value="${val(p.width)}" placeholder="Width"><input class="input" data-edit="product.preset.${i}.height" aria-label="Product height" type="number" min="0" step="any" value="${val(p.height)}" placeholder="Height"><button class="btn ghost sm" data-remove-preset="product:${i}">Remove</button></div>`).join('')}<button class="btn ghost sm" data-add-preset="product">＋ Product size preset</button></div>`:''}`
  const rules = m.rules.map((r,i)=>ruleEditor(m,r,i)).join('')
  const fields = m.fields.map((f,i)=>fieldEditor(m,f,i)).join('')
  const activeMaterials = m.materials.map(l=>state.materials.find(x=>x.id===l.id)).filter(Boolean)
  return `${card('Method settings',`<div class="grid2">${text('name',m.name,'Method name')}${check('active',m.active,'Available for future selection')}</div>${text('description',m.description,'Description · optional',{placeholder:'Shown only to managers configuring this service'})}${check('allowCustomer',m.allowCustomer,'Allow customer-supplied materials (waive material charge)')}<div class="row dc-controls"><button class="btn ghost sm" data-move="up" ${state.methods[0]?.id===m.id?'disabled':''}>↑ Move up</button><button class="btn ghost sm" data-move="down" ${state.methods.at(-1)?.id===m.id?'disabled':''}>↓ Move down</button><button class="btn ghost sm" id="dc-duplicate">Duplicate method</button><button class="btn ghost sm dc-delete" data-delete-method="${val(m.id)}">Delete type</button></div>`, '<span class="pill">'+(m.active?'Active':'Disabled')+'</span>')}
    ${card('Subtypes',`<p class="dim">Optional next-level choices, such as Fiber, CO₂ or rotary. They are generic labels, not special-case pricing logic.</p><div class="dc-list-rows">${subtypes || '<p class="dim">No subtypes. Add them when the method needs another choice.</p>'}</div><div class="dc-add-row"><input class="input" id="dc-new-subtype" placeholder="e.g. Foil, fiber, single-pass"><button class="btn ghost sm" id="dc-add-subtype">Add subtype</button></div>`)}
    ${card('Reusable materials',`<p class="dim">Material definitions are shared across methods. Connect only the compatible materials; grades can represent thickness, GSM or another shop-specific variant. This is a selectable specification, not inventory.</p><div class="dc-list-rows">${allowedMaterials||'<p class="dim">No materials linked to this method.</p>'}</div>${m.subtypes.length?'<p class="dim">No subtype boxes selected means the material is compatible with every subtype.</p>':''}<div class="dc-add-row">${select('unused','',[[ '', 'Choose a material to link…'],...materialChoices],'Add material','input dc-unused')}<button class="btn ghost sm" id="dc-link-material" ${materialChoices.length?'':'disabled'}>Link material</button></div>`)}
    ${card('Size and measurement',`<p class="dim">Decoration dimensions are separate from the product size. Area pricing converts between millimetres, centimetres, inches and feet before calculating.</p>${size(m.size)}<hr class="dc-divider"><h4>Product size</h4>${product}`)}
    ${card('Conditional custom fields',`<p class="dim">Ask method-specific questions. A field can depend on an earlier dropdown answer and can be restricted to a subtype or material. Hidden answers are cleared when the selection changes.</p><div class="dc-list-rows">${fields||'<p class="dim">No custom fields configured.</p>'}</div><button class="btn ghost sm" data-add-field>Add a custom field</button>`)}
    ${card('Combination pricing',`<p class="dim">Each component resolves independently: method default → subtype → material → grade. Missing overrides inherit; an explicit zero is free; removing a component disables it. Prices are selling prices in ${moneyLabel}, before tax.</p><div class="dc-rules">${rules}</div><button class="btn ghost sm" data-add-rule>Add an option-specific override</button>`)}
    ${renderPreview(m,activeMaterials)}`
}

function fieldEditor(m,f,i) {
  const subtypeOpts=[[ '', 'All subtypes'],...nameOptions(m.subtypes)], materialOpts=[[ '', 'All materials'],...nameOptions(state.materials)], earlier=m.fields.slice(0,i).filter(x=>x.type==='select')
  return `<div class="dc-box"><div class="dc-inline dc-topline"><strong>${val(f.name||'Custom field')}</strong><button class="btn ghost sm" data-remove-field="${val(f.id)}">Remove field</button></div><div class="grid2">${text(`field.${f.id}.name`,f.name,'Field label')}${select(`field.${f.id}.type`,f.type,Object.entries(FIELD_TYPES),'Answer type')}</div>
    ${['select','multi'].includes(f.type)?text(`field.${f.id}.optionsText`,(f.options||[]).join(', '),'Choices · comma separated',{placeholder:'Gold, Silver, Matte'}):''}
    <div class="grid2">${select(`field.${f.id}.subtype`,f.subtype||'',subtypeOpts,'Show for subtype')}${select(`field.${f.id}.material`,f.material||'',materialOpts,'Show for material')}</div>
    <div class="grid2">${select(`field.${f.id}.depends`,f.depends||'',[[ '', 'No dependency'],...earlier.map(x=>[x.id,x.name])],'Show when dropdown answer is')}${f.depends?select(`field.${f.id}.equals`,f.equals||'',(m.fields.find(x=>x.id===f.depends)?.options||[]).map(o=>[o,o]),'Equals'):text(`field.${f.id}.equals`,f.equals||'','Equals answer')}</div>
    ${check(`field.${f.id}.required`,f.required,'Required when visible')}</div>`
}

function ruleEditor(m,r,i) {
  const title=scopeName(r,m,state.materials)
  const charges=Object.entries(r.charges).map(([key,c])=>chargeEditor(m,r,i,key,c)).join('')
  const addable=Object.keys(COMPONENTS).filter(k=>!Object.hasOwn(r.charges,k))
  const scopes = `<div class="grid2">${select(`rule.${i}.subtype`,r.subtype||'',[[ '',i?'Choose subtype…':'All subtypes'],...nameOptions(m.subtypes)],'Subtype scope')}${select(`rule.${i}.material`,r.material||'',[[ '',i?'Choose material…':'All materials'],...nameOptions(state.materials.filter(x=>m.materials.some(l=>l.id===x.id)))],'Material scope')}</div>
    ${r.material?select(`rule.${i}.grade`,r.grade||'',[[ '', 'All grades'],...(state.materials.find(x=>x.id===r.material)?.grades||[]).map(g=>[g,g])],'Material grade'):''}`
  return `<div class="dc-rule"><div class="dc-inline dc-topline"><strong>${val(title)}</strong>${i?`<button class="btn ghost sm" data-remove-rule="${i}">Remove override</button>`:'<span class="pill">Default</span>'}</div>${i?scopes:'<p class="dim">Applies when no more-specific rule overrides a component.</p>'}<div class="dc-charges">${charges||'<p class="dim">No charges in this rule. Add at least one component.</p>'}</div>
    ${addable.length?`<div class="dc-add-row">${select('unused','',[[ '', 'Add a pricing component…'],...addable.map(k=>[k,COMPONENTS[k].label])],'Add component','input dc-unused')}<button class="btn ghost sm" data-add-charge="${i}">Add</button></div>`:''}</div>`
}

function chargeEditor(m,r,i,key,c) {
  const component=COMPONENTS[key]
  const remove=`<button type="button" class="btn ghost sm" data-remove-charge="${i}:${key}">Remove</button>`
  const current=c?.source||'rate'
  const refs=state.services.map(s=>[s.name,`${s.name} · ${s.axisLabel}`])
  const mats=state.matrices.map(x=>[x.id,`${x.name} · ${x.unit}`])
  let config=''
  if(current==='book') config=select(`charge.${i}.${key}.service`,c.service||'',refs,'Price book service')
  else if(current==='matrix') {
    const mat=state.matrices.find(x=>x.id===Number(c.id))
    config=`<div class="grid2">${select(`charge.${i}.${key}.id`,c.id||'',mats,'Price matrix')}${mat?select(`charge.${i}.${key}.column`,c.column||'',[[ '', 'Choose column when testing…'],...mat.cols.map(x=>[x,x])],'Fixed matrix column'):''}</div><p class="dim">${mat?`Rows: ${val(mat.rows.join(' · '))}. Empty cells stay unpriced; quantity gaps require review.`:'Choose a matrix. The preview can also choose a column.'}</p>`
  } else {
    const bases=component.bases
    config=`<div class="grid2">${select(`charge.${i}.${key}.basis`,c.basis||Object.keys(bases)[0],Object.entries(bases),'Charge basis')}${text(`charge.${i}.${key}.rate`,c.rate??0,`Rate (${esc(shopSymbol())})`,{type:'number',min:0,step:'any'})}</div>${key==='discount'?text(`charge.${i}.${key}.from`,c.from??10,'Starts at quantity',{type:'number',min:1,step:1}):''}`
  }
  const sources=key==='base'?[['rate','Rate'],['book','Existing price book'],['matrix','Price matrix']]:[['rate','Rate'],['matrix','Price matrix']]
  return `<div class="dc-charge"><div class="dc-inline"><strong>${val(component.label)}</strong>${remove}</div><div class="grid2">${select(`charge.${i}.${key}.source`,current,sources,'Pricing source')}</div>${config}</div>`
}

function renderLibrary() {
  const rows=state.materials.map(m=>`<div class="dc-inline dc-material-row"><input class="input" data-material="${val(m.id)}.name" aria-label="Material name" value="${val(m.name)}"><input class="input" data-material="${val(m.id)}.gradeLabel" aria-label="Grade label" value="${val(m.gradeLabel)}" placeholder="Thickness, GSM…"><input class="input" data-material="${val(m.id)}.grades" aria-label="Grades" value="${val(m.grades.join(', '))}" placeholder="3 mm, 6 mm"><label class="dc-check"><input type="checkbox" data-material="${val(m.id)}.active" ${m.active?'checked':''}> Active</label><button class="btn ghost sm" data-remove-material="${val(m.id)}">Remove</button></div>`).join('')
  return card('Shared material library',`<div class="dc-list-rows">${rows||'<p class="dim">Create a material once, then link it to compatible methods.</p>'}</div><div class="dc-add-row"><input class="input" id="dc-new-material" placeholder="e.g. Acrylic sheet"><button class="btn ghost sm" id="dc-add-material">＋ Add material</button></div>`)
}

function renderPreview(m, materials) {
  if(!m) return ''
  const effective=effectiveCharges(m,sample)
  const service=effective.charges.base?.source==='book'?state.services.find(s=>s.name===effective.charges.base.service):null
  const needs=pricingInputs(effective.charges,service)
  const picks=choicesFor(m,materials,sample)
  const subtypes=m.subtypes.filter(s=>s.active)
  const material=picks.material
  const controls=[]
  if(subtypes.length) controls.push(select('sample.subtype',sample.subtype||'',[[ '', 'Choose subtype…'],...subtypes.map(s=>[s.id,s.name])],'Subtype'))
  if(picks.materials.length) controls.push(select('sample.material',sample.material||'',[[ '', 'Choose material…'],...picks.materials.map(s=>[s.id,`${s.name}${s.grades.length?' · '+s.gradeLabel:''}`])],'Material'))
  if(material?.grades.length) controls.push(select('sample.grade',sample.grade||'',[[ '',`Choose ${material.gradeLabel}…`],...material.grades.map(g=>[g,g])],material.gradeLabel))
  for(const [key,c] of Object.entries(effective.charges)) if(c?.source==='matrix') {
    const matrix=state.matrices.find(x=>x.id===c.id)
    if(!matrix) continue
    const selection=sample.matrix?.[key]||{}
    if(!c.column&&matrix.cols.length>1) controls.push(select(`sample.matrix.${key}.column`,selection.column||'',[[ '',`Choose ${matrix.name} column…`],...matrix.cols.map(x=>[x,x])],`${COMPONENTS[key]?.label||key} · ${matrix.name} option`))
    if(!quantityBands(matrix.rows)&&matrix.rows.length>1) controls.push(select(`sample.matrix.${key}.row`,selection.row||'',[[ '',`Choose ${matrix.name} row…`],...matrix.rows.map(x=>[x,x])],`${COMPONENTS[key]?.label||key} · ${matrix.name} tier`))
  }
  if(needs.area) controls.push(...dimensionInputs('size',sample.size,'Decoration dimensions',m.size))
  if(needs.productArea&&!sample.customerSupplied) controls.push(...dimensionInputs('product',sample.product,'Product dimensions',m.product))
  const garment=m.product.mode==='apparel'
  if(garment) controls.push(`<div class="field"><div class="lbl">Garment size quantities (S–6XL)</div><div class="dc-size-grid">${['S','M','L','XL','2XL','3XL','4XL','5XL','6XL'].map(s=>`<label>${s}<input class="input" type="number" min="0" step="1" data-sample="grid.${s}" value="${val(sample.grid?.[s]||0)}"></label>`).join('')}</div></div>`)
  else controls.push(inputField('qty',sample.qty??24,'Quantity','number',1))
  if(needs.time) controls.push(inputField('minutes',sample.minutes??30,`Machine minutes · ${needs.time==='each'?'per piece':'per batch'}`,'number',0.1))
  if(needs.colors) controls.push(inputField('colors',sample.colors??1,'Ink colors','number',1))
  if(needs.stitches) controls.push(inputField('stitches',sample.stitches??5000,'Stitches','number',1))
  if(needs.designs) controls.push(inputField('designs',sample.designs??1,'Designs / setups','number',1))
  for(const f of picks.fields) {
    const v=sample.answers?.[f.id]
    if(f.type==='select') controls.push(select(`sample.answer.${f.id}`,v||'',[[ '',`Choose ${f.name}…`],...f.options.map(o=>[o,o])],f.name))
    else if(f.type==='multi') controls.push(`<div class="field"><label>${val(f.name)}${f.required?' · required':''}</label>${f.options.map(o=>`<label class="dc-check"><input type="checkbox" data-answer-multi="${val(f.id)}" value="${val(o)}" ${(v||[]).includes(o)?'checked':''}> ${val(o)}</label>`).join('')}</div>`)
    else if(f.type==='checkbox') controls.push(check(`sample.answer.${f.id}`,v===true,f.name))
    else controls.push(inputField(`answer.${f.id}`,v??'',f.name,f.type==='number'?'number':'text',f.type==='number'?0:undefined))
  }
  if(m.allowCustomer&&(material||garment)) controls.push(check('sample.customerSupplied',sample.customerSupplied===true,'Customer supplied materials / garment · waive material charges and garment-size upcharges'))
  const result=preview?`<div class="dc-result"><div class="dc-inline"><strong>Sample total</strong><strong>${money(preview.total)}</strong></div>${preview.lines.map(l=>`<div class="dc-result-line"><span>${val(l.label)} <small>${val(l.detail)}${l.source?` · ${val(l.source)}`:''}</small></span><strong>${money(l.amount)}</strong></div>`).join('')}<div class="dc-inline dc-total"><span>Per piece · ${preview.qty} pieces</span><strong>${money(preview.perPiece)}</strong></div>${preview.materialExcluded?'<p class="dim">Customer-supplied material: its charge was excluded.</p>':''}</div>`:''
  return card('Try a sample combination',`<p class="dim">Test the current unsaved configuration using shop price-book and matrix data. This preview is read-only; it does not create or change a job, estimate, invoice or price.</p><div class="dc-sample-grid">${controls.join('')}</div><div class="row dc-controls"><button class="btn" id="dc-preview">${preview?'Recalculate sample':'Calculate sample'}</button><span class="dim" role="status" id="dc-preview-status"></span></div>${result}`)
}
function dimensionInputs(key,v,title,config) {
  const presetMode=['presets','both'].includes(config.mode), isPreset=!!v?.preset
  const fields=[]
  if(presetMode) fields.push(select(`sample.${key}.preset`,v?.preset||'',[[ '',config.mode==='both'?'Custom dimensions':'Choose a preset'],...config.presets.map(p=>[p.name,p.name])],`${title} preset`))
  if(!isPreset&&config.mode!=='presets') fields.push(inputField(`${key}.width`,v?.width??100,`${title} · width`,'number',0.001),inputField(`${key}.height`,v?.height??50,`${title} · height`,'number',0.001),select(`sample.${key}.unit`,v?.unit||config.unit,[['mm','mm'],['cm','cm'],['in','in'],['ft','ft']],'Unit'))
  return fields
}
function inputField(key,value,label,type='text',min) { return `<div class="field"><label>${val(label)}</label><input class="input" data-sample="${val(key)}" type="${type}" ${min!==undefined?`min="${min}"`:''} ${type==='number'?'step="any"':''} value="${val(value)}"></div>` }

function mark() { dirty=true; preview=null; const b=$('#dc-save'); if(b){b.disabled=false;b.textContent='Save changes'} }
function pathSet(root,path,value) { const parts=path.split('.'); let obj=root; for(const p of parts.slice(0,-1)) obj=obj?.[p]; if(obj) obj[parts.at(-1)]=value }
function changeEdit(key,value) {
  const m=method(); if(!m) return
  if(key==='name') m.name=value
  else if(['active','allowCustomer'].includes(key)) m[key]=value
  else if(key==='description') m.description=value
  else if(key.startsWith('subtype.')) {
    const [,sid,...rest]=key.split('.'), field=rest.join('.'), subtype=m.subtypes.find(s=>s.id===sid)
    if(subtype) subtype[field]=field==='machine_id'?(value===''?null:Number(value)):value
  }
  else if(key.startsWith('field.')) {
    const [,fid,field]=key.split('.'), f=m.fields.find(x=>x.id===fid); if(!f)return
    if(field==='optionsText') f.options=value.split(',').map(x=>x.trim()).filter(Boolean)
    else f[field]=value
    if(field==='type'&&!['select','multi'].includes(value)) delete f.options
    if(field==='type'&&['select','multi'].includes(value)) f.options ||= []
  } else if(key.startsWith('size.')||key.startsWith('product.')) {
    const [which,...rest]=key.split('.'), target=m[which]
    if(rest[0]==='preset') {const p=target.presets[Number(rest[1])]; p[rest[2]]=rest[2]==='name'?value:(value===''?null:Number(value))}
    else target[rest[0]]=value
  } else if(key.startsWith('rule.')) {
    const [,i,...rest]=key.split('.'),r=m.rules[Number(i)]; if(!r)return
    if(rest[0]==='grade') r.grade=value
    else r[rest[0]]=value
    if(rest[0]==='material'&&value){r.grade='';const links=m.materials.find(l=>l.id===value);if(r.subtype&&links?.subtypes.length&&!links.subtypes.includes(r.subtype))r.subtype=''}
  } else if(key.startsWith('charge.')) {
    const [,i,c,...rest]=key.split('.'), charge=m.rules[Number(i)]?.charges[c]; if(!charge)return
    if(rest[0]==='source') {
      const source=value; m.rules[Number(i)].charges[c]=source==='rate'?{source,rate:0,basis:Object.keys(COMPONENTS[c].bases)[0]}:source==='book'?{source,service:state.services[0]?.name||''}:{source,id:Number(state.matrices[0]?.id||0),unit:state.matrices[0]?.unit||'piece',column:''}
    } else charge[rest[0]]=rest[0]==='id'?Number(value):rest[0]==='rate'?Number(value):rest[0]==='from'?Number(value):value
  }
}
function changeMaterial(key,value) {const [mid,field]=key.split('.'), m=state.materials.find(x=>x.id===mid);if(!m)return;if(field==='active')m.active=value;else if(field==='grades')m.grades=value.split(',').map(x=>x.trim()).filter(Boolean);else m[field]=value}
function changeSample(key,value) {
  const parts=key.split('.'); let obj=sample
  if(parts[0]==='answer'){sample.answers ||= {};const m=method(),f=m?.fields.find(x=>x.id===parts[1]);sample.answers[parts[1]]=value;if(f?.type==='select'){const clear=id=>{for(const child of m.fields.filter(x=>x.depends===id)){delete sample.answers[child.id];clear(child.id)}};clear(f.id)}cleanSelection(m,state.materials,sample)}
  else if(parts[0]==='grid'){sample.grid ||= {};sample.grid[parts[1]]=Number(value)||0}
  else if(parts[0]==='matrix'){sample.matrix ||= {};sample.matrix[parts[1]] ||= {};sample.matrix[parts[1]][parts[2]]=value}
  else if(parts[0]==='size'||parts[0]==='product'){sample[parts[0]] ||= {};sample[parts[0]][parts[1]]=parts[1]==='unit'?value:Number(value)}
  else sample[parts[0]]=parts[0]==='customerSupplied'?value:parts[0]==='qty'||parts[0]==='minutes'||parts[0]==='colors'||parts[0]==='stitches'||parts[0]==='designs'?Number(value):value
  if (['subtype','material','grade'].includes(parts[0])) cleanSelection(method(),state.materials,sample)
  preview=null
}

function bind() {
  const root=$view(); if(!root)return
  onOnce(root,'#dc-reload',()=>decorationsView())
  onOnce(root,'button[data-c]',(_e,el)=>{if(el.dataset.c==='decorations')return;if(el.dataset.c==='matrices')location.hash='#/matrices';else location.hash='#/pricing?tab='+el.dataset.c})
  onOnce(root,'[data-method]',(_e,el)=>{selected=el.dataset.method;sample={};preview=null;render();root.querySelector(`[data-method="${CSS.escape(selected)}"]`)?.focus()})
  onOnce(root,'#dc-add-method',()=>{const name='New decoration';const m=newMethod(id('custom'),name);state.methods.push(m);selected=m.id;mark();render();root.querySelector('[data-edit="name"]')?.focus()})
  onOnce(root,'#dc-save',async()=>{if(busy||!dirty)return;busy=true;render();try{const r=await api.put('/api/decorations',{revision:state.revision,methods:state.methods,materials:state.materials});state.revision=r.revision;dirty=false;toast('Decoration configuration saved');announce('Decoration configuration saved.');}catch(e){toast(e.message,true);announce(`Could not save decorations. ${e.message}`,true)}finally{busy=false;render()}})
  onOnce(root,'[data-edit]',(_e,el)=>{const key=el.dataset.edit,v=el.type==='checkbox'?el.checked:el.value;changeEdit(key,v);mark();if(el.tagName==='SELECT'){render();root.querySelector(`[data-edit="${CSS.escape(key)}"]`)?.focus()} },'change')
  onOnce(root,'[data-edit]',(_e,el)=>{if(el.type==='text'||el.type==='number') {changeEdit(el.dataset.edit,el.value);mark()}},'input')
  onOnce(root,'[data-material]',(_e,el)=>{changeMaterial(el.dataset.material,el.type==='checkbox'?el.checked:el.value);mark()},'change')
  onOnce(root,'[data-material]',(_e,el)=>{if(el.type==='text'){changeMaterial(el.dataset.material,el.value);mark()}},'input')
  onOnce(root,'[data-add-subtype]',()=>{const v=$('#dc-new-subtype')?.value.trim();if(!v)return toast('Name the subtype');method().subtypes.push({id:id('sub'),name:v,active:true,machine_id:null});mark();render()})
  onOnce(root,'[data-remove-subtype]',(_e,el)=>{const m=method(),sid=el.dataset.removeSubtype;m.rules=m.rules.filter(r=>r.subtype!==sid);for(const f of m.fields)if(f.subtype===sid)f.subtype='';m.materials.forEach(l=>l.subtypes=l.subtypes.filter(x=>x!==sid));m.subtypes=m.subtypes.filter(s=>s.id!==sid);mark();render()})
  onOnce(root,'[data-delete-method]',(_e,el)=>{const m=state.methods.find(x=>x.id===el.dataset.deleteMethod);if(!m)return;confirmModal('Delete this decoration type?',`“${m.name}” will be removed from future selections and its saved decoration labels will be removed from estimates, jobs and invoices. Prices and quantities stay unchanged.`,()=>{state.methods=state.methods.filter(x=>x.id!==m.id);selected=state.methods[0]?.id||'';sample={};mark();render()},'Delete type')})
  onOnce(root,'[data-link-material]',()=>{const id=$('.dc-unused')?.value;if(!id)return toast('Choose a material');method().materials.push({id,subtypes:[]});mark();render()})
  onOnce(root,'[data-unlink]',(_e,el)=>{const m=method(),mid=el.dataset.unlink;if(m.rules.some(r=>r.material===mid)||m.fields.some(f=>f.material===mid))return toast('Remove this material from pricing rules and fields first.',true);m.materials=m.materials.filter(l=>l.id!==mid);mark();render()})
  onOnce(root,'[data-sub]',(_e,el)=>{const l=method().materials.find(x=>x.id===el.dataset.link);if(!l)return; l.subtypes=el.checked?[...l.subtypes,el.dataset.sub]:l.subtypes.filter(s=>s!==el.dataset.sub);mark()},'change')
  onOnce(root,'#dc-add-material',()=>{const name=$('#dc-new-material')?.value.trim();if(!name)return toast('Name the material');state.materials.push({id:id('material'),name,active:true,gradeLabel:'Thickness',grades:[]});mark();render()})
  onOnce(root,'[data-remove-material]',(_e,el)=>{const mid=el.dataset.removeMaterial;const used=state.methods.some(m=>m.materials.some(x=>x.id===mid)||m.rules.some(r=>r.material===mid)||m.fields.some(f=>f.material===mid));if(used)return toast('Unlink this material from methods, rules and fields first.',true);state.materials=state.materials.filter(x=>x.id!==mid);mark();render()})
  onOnce(root,'[data-add-field]',()=>{method().fields.push({id:id('field'),name:'New field',type:'select',options:['Option 1'],required:false,subtype:'',material:'',depends:'',equals:''});mark();render()})
  onOnce(root,'[data-remove-field]',(_e,el)=>{const m=method(),fid=el.dataset.removeField;if(m.fields.some(f=>f.depends===fid))return toast('Remove dependent fields first.',true);m.fields=m.fields.filter(f=>f.id!==fid);delete sample.answers?.[fid];mark();render()})
  onOnce(root,'[data-add-rule]',()=>{const m=method();if(m.rules.length>=150)return toast('This method has reached its rule limit.',true);m.rules.push(newRule());mark();render()})
  onOnce(root,'[data-remove-rule]',(_e,el)=>{method().rules.splice(Number(el.dataset.removeRule),1);mark();render()})
  onOnce(root,'[data-add-charge]',(_e,el)=>{const i=Number(el.dataset.addCharge),key=el.closest('.dc-add-row')?.querySelector('.dc-unused')?.value;if(!key||!COMPONENTS[key])return toast('Choose a pricing component');const c=method().rules[i].charges; c[key]={source:'rate',rate:0,basis:Object.keys(COMPONENTS[key].bases)[0]};mark();render()})
  onOnce(root,'[data-remove-charge]',(_e,el)=>{const [i,key]=el.dataset.removeCharge.split(':');delete method().rules[Number(i)].charges[key];mark();render()})
  onOnce(root,'[data-move]',(_e,el)=>{const i=state.methods.findIndex(m=>m.id===selected),n=i+(el.dataset.move==='up'?-1:1);if(n<0||n>=state.methods.length)return;[state.methods[i],state.methods[n]]=[state.methods[n],state.methods[i]];mark();render()})
  onOnce(root,'#dc-duplicate',()=>{const copy=clone(method());copy.id=id('custom');copy.name += ' copy';state.methods.splice(state.methods.findIndex(x=>x.id===selected)+1,0,copy);selected=copy.id;mark();render()})
  onOnce(root,'[data-add-preset]',(_e,el)=>{const which=el.dataset.addPreset==='product'?'product':'size',cfg=method()[which];cfg.presets.push({name:`Size ${cfg.presets.length+1}`,width:null,height:null});mark();render()})
  onOnce(root,'[data-remove-preset]',(_e,el)=>{const [which,i]=el.dataset.removePreset.split(':');method()[which||'size'].presets.splice(Number(i),1);mark();render()})
  onOnce(root,'[data-sample]',(_e,el)=>{changeSample(el.dataset.sample,el.type==='checkbox'?el.checked:el.value);root.querySelector('.dc-result')?.remove()},'input')
  onOnce(root,'[data-sample]',(_e,el)=>{if(el.tagName!=='SELECT'&&el.type!=='checkbox')return;const key=el.dataset.sample;changeSample(key,el.type==='checkbox'?el.checked:el.value);root.querySelector('.dc-result')?.remove();if(el.tagName==='SELECT'&&(key==='subtype'||key==='material'||key==='grade'||key.startsWith('answer.')||key.endsWith('.preset'))){render();const next=[...root.querySelectorAll('[data-sample]')].find(x=>x.dataset.sample===key);next?.focus()}},'change')
  onOnce(root,'[data-answer-multi]',(_e,el)=>{sample.answers ||= {};const old=sample.answers[el.dataset.answerMulti]||[];sample.answers[el.dataset.answerMulti]=el.checked?[...old,el.value]:old.filter(v=>v!==el.value)},'change')
  onOnce(root,'#dc-preview',async()=>{const status=$('#dc-preview-status');if(status)status.textContent='Calculating…';try{const r=await api.post('/api/decorations/preview',{method:method(),materials:state.materials,input:sample});preview=r;render()}catch(e){preview=null;if(status)status.textContent=e.message;toast(e.message,true)}})
  guardLeave(to=>{if(!dirty)return true;confirmModal('Discard decoration changes?','You have unsaved decoration settings. Leaving now discards them.',()=>{dirty=false;if(to)location.hash=to;else location.hash='#/pricing'},'Discard changes');return false})
}
