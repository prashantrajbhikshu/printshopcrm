import { api, $, esc, setPage, toast, go, localDay } from '../core.js'
import { customerPicker } from '../shared/customer-picker.js'

/**
 * Start a job — for work that never needed a quote: the walk-in, the reorder agreed on the phone,
 * the shop's own merch. The Job Board's "+ New job" form asks for everything at once; this asks who
 * it's for, then what it is and when it's due, and drops the job straight onto the board.
 */
export async function doJobView() {
  setPage('Start a job', '', '<a href="#/">Home</a> /')
  // Who works here. Not awaited: this is an intake form on a phone on the shop floor, and the first
  // step ("who is it for") does not depend on the staff list at all. So the form paints first and
  // the optional assignee select appears when the answer does — a slow or failed read costs the
  // optional step, never the form.
  //
  // The select starts on unassigned, even for the person filling it in. Starting on "yourself"
  // reads as a suggestion and is easy to skip past, and whoever takes the order on the phone is
  // usually not whoever runs the press — their board would fill with other people's work, and the
  // "your job" mark on that board would say a job is theirs when it is not.
  const staffLater = api.get('/api/staff').catch(() => ({ members: [] }))
  const decorationsLater = api.get('/api/decorations/options').catch(() => ({methods:[]}))
  $('#view').innerHTML = `<div class="guide">
    <ol class="guide-steps" aria-label="Steps"><li class="on" aria-current="step" id="dj-s1"><span class="gs-n">1</span>Who is it for?</li><li id="dj-s2"><span class="gs-n">2</span>What and when?</li></ol>
    <section class="guide-card" style="max-width:760px" id="dj-body"></section>
  </div>`
  const body = $('#dj-body')
  const ask = async (c) => {
    // The picker does not need the staff list, but the optional assignee select does — so it is
    // awaited HERE, behind "who is it for", where the customer has already been chosen and the
    // wait is invisible. On a fast network it has long since resolved.
    const [staff, deco] = await Promise.all([staffLater,decorationsLater])
    const members = staff?.members || []
    const methods=deco?.methods||[]
    const me = staff?.me || null
    $('#dj-s1').className = 'done'; $('#dj-s1').removeAttribute('aria-current'); $('#dj-s1 .gs-n').textContent = '✓'
    $('#dj-s2').className = 'on'; $('#dj-s2').setAttribute('aria-current', 'step')
    const due = new Date(); due.setDate(due.getDate() + 14)
    body.innerHTML = `<form id="dj-form" novalidate>
      <div class="guide-who">For <strong>${esc(c.name)}</strong> <button type="button" class="linkbtn" id="dj-change">Change</button></div>
      <h2 class="guide-q">What is it?</h2>
      <div class="field"><label for="dj-title" class="sr-only">Job name</label><input class="input" id="dj-title" autocomplete="off" placeholder="24 staff tees, front logo"></div>
      <div class="grid2">
        <div class="field"><label for="dj-garment">Item (optional)</label><input class="input" id="dj-garment" autocomplete="off" placeholder="Gildan 5000 Black"></div>
        <div class="field"><label for="dj-due">Due date</label><input class="input" id="dj-due" type="date" value="${localDay(due)}"></div>
      </div>
      <div class="grid2"><div class="field"><label for="dj-decoration">Decoration type <span class="dim">(optional)</span></label><select class="input" id="dj-decoration"><option value="">Choose type…</option>${methods.map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></div><div class="field"><label for="dj-subtype">Subtype <span class="dim">(optional)</span></label><select class="input" id="dj-subtype" disabled><option value="">No subtype</option></select></div></div>
      ${members.length ? `<div class="field"><label for="dj-assigned">Who is doing it? <span class="dim" style="font-weight:400">(optional)</span></label>
        <select class="input" id="dj-assigned" name="assigned_to">
          <option value="">Anybody — leave it unassigned</option>
          ${members.map((m) => `<option value="${esc(m.name)}">${esc(m.name)}${me && m.id === me.id ? ' (you)' : ''}</option>`).join('')}
        </select>
        <div class="dim" style="font-size:11.5px;margin-top:4px">They get it on their board, highlighted, and under “My jobs”.</div></div>` : ''}
      <div class="field"><label for="dj-notes">Notes for the shop (optional)</label><textarea class="input" id="dj-notes" rows="3" placeholder="Sizes, ink colors, where it prints…"></textarea></div>
      <button class="btn primary big" type="submit" id="dj-go">Put it on the board →</button>
    </form>`
    $('#dj-change').onclick = () => doJobView()
    $('#dj-title').focus()
    const main=$('#dj-decoration'),sub=$('#dj-subtype')
    main.addEventListener('change',()=>{
      const method=methods.find(m=>m.id===main.value),choices=method?.subtypes||[]
      sub.innerHTML='<option value="">No subtype</option>'+choices.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')
      sub.disabled=!choices.length
    })
    $('#dj-form').addEventListener('submit', async (e) => {
      e.preventDefault()
      const title = $('#dj-title').value.trim()
      if (!title) { toast('Give the job a short name', true); $('#dj-title').focus(); return }
      const btn = $('#dj-go'); btn.disabled = true; btn.textContent = 'Starting…'
      try {
        const job = await api.post('/api/jobs', { contact_id: c.id, title, garment: $('#dj-garment').value.trim(), due_date: $('#dj-due').value || null, notes: $('#dj-notes').value.trim(), assigned_to: $('#dj-assigned')?.value || '', decoration_id: main.value, decoration_subtype_id: sub.value })
        toast(`${job.job_number} is on the board`)
        go(`/jobs/${job.id}`)
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Put it on the board →' }
    })
  }
  body.innerHTML = '<h2 class="guide-q">Who is this job for?</h2><p class="guide-hint">Start typing their name. New customer? Add them right here.</p><div id="dj-picker"></div>'
  await customerPicker($('#dj-picker'), ask)
}
