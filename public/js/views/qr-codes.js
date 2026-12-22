import { api, $, esc, setPage, empty, toast, modal, closeModal, confirmModal } from '../core.js'

const KINDS = [['payment', 'Payment (bank, eSewa, Khalti…)'], ['wifi', 'Wi-Fi'], ['link', 'Send files or a link'], ['other', 'Other']]
const kindName = (k) => (KINDS.find(([v]) => v === k)?.[1] || k).replace(/ \(.*/, '')
const canManage = () => window.__me?.can_manage !== false

/** The tab: large codes to hold up to a customer. */
export async function qrCodesView() {
  setPage('QR codes', canManage() ? '<a class="btn ghost" href="#/settings">Add or remove</a>' : '')
  const { codes } = await api.get('/api/qr-codes')
  $('#view').innerHTML = codes.length
    ? `<div class="qr-grid">${codes.map((c) => `<button type="button" class="card qr-tile" data-qr="${c.id}">
        <span class="pill">${esc(kindName(c.kind))}</span><img src="${esc(c.src)}" alt="QR code: ${esc(c.label)}">
        <strong>${esc(c.label)}</strong><span class="dim">${esc(c.details)}</span></button>`).join('')}</div>`
    : empty('qr', 'No QR codes yet', canManage() ? 'Add your bank, eSewa, Wi-Fi or file-sending codes in Settings.' : 'Ask an owner or manager to add them in Settings.')
  $('#view').querySelectorAll('[data-qr]').forEach((tile) => {
    tile.onclick = () => {
      const c = codes.find((x) => x.id === +tile.dataset.qr)
      modal({ title: c.label, body: `<div class="qr-big"><img src="${esc(c.src)}" alt="QR code: ${esc(c.label)}"><p>${esc(c.details)}</p></div>` })
    }
  })
}

/** Phone screenshots and PNGs become a JPEG small enough to store and to print. */
async function toJpeg(file) {
  const bitmap = await createImageBitmap(file)
  for (const limit of [1000, 800, 600]) {
    const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const url = canvas.toDataURL('image/jpeg', 0.92)
    if (url.length < 500_000) return url
  }
  throw new Error('That picture is too large. Crop it to just the QR code.')
}

const wifiText = (name, password) => {
  const e = (v) => v.replace(/([\\;,":])/g, '\\$1')
  return `WIFI:T:${password ? 'WPA' : 'nopass'};S:${e(name)};${password ? `P:${e(password)};` : ''};`
}

function addCode(done) {
  modal({
    title: 'Add a QR code',
    body: `<div class="field"><label for="qr-kind">What is it for?</label><select class="input" id="qr-kind">${KINDS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></div>
      <div class="field"><label for="qr-label">Name</label><input class="input" id="qr-label" maxlength="60" placeholder="eSewa, Nabil Bank, Shop Wi-Fi…"></div>
      <div class="field"><label for="qr-details">Details shown under the code</label><input class="input" id="qr-details" maxlength="200" placeholder="Account name and number"></div>
      <div id="qr-wifi" hidden>
        <div class="field"><label for="qr-ssid">Wi-Fi name</label><input class="input" id="qr-ssid"></div>
        <div class="field"><label for="qr-pass">Wi-Fi password</label><input class="input" id="qr-pass"></div>
      </div>
      <div id="qr-source">
        <div class="field"><label for="qr-file">Picture of your QR code</label><input class="input" id="qr-file" type="file" accept="image/png,image/jpeg,image/webp"></div>
        <div class="field"><label for="qr-content">Or type a link or text to make one</label><input class="input" id="qr-content" maxlength="1000" placeholder="https://wa.me/97798XXXXXXXX"></div>
      </div>
      <label id="qr-inv-row" class="row"><input type="checkbox" id="qr-inv"> Print on invoices</label>`,
    footer: '<button class="btn ghost" data-close>Cancel</button><button class="btn" id="qr-save">Add code</button>',
    onMount: (bg) => {
      const kind = $('#qr-kind', bg)
      kind.onchange = () => {
        $('#qr-wifi', bg).hidden = kind.value !== 'wifi'
        $('#qr-source', bg).hidden = kind.value === 'wifi'
        $('#qr-inv-row', bg).hidden = kind.value !== 'payment'
      }
      $('#qr-save', bg).onclick = async () => {
        const btn = $('#qr-save', bg); btn.disabled = true
        try {
          const body = { kind: kind.value, label: $('#qr-label', bg).value, details: $('#qr-details', bg).value, on_invoice: kind.value === 'payment' && $('#qr-inv', bg).checked }
          if (kind.value === 'wifi') {
            const name = $('#qr-ssid', bg).value
            if (!name) throw new Error('Enter the Wi-Fi name.')
            body.content = wifiText(name, $('#qr-pass', bg).value)
          } else if ($('#qr-file', bg).files[0]) body.image = await toJpeg($('#qr-file', bg).files[0])
          else body.content = $('#qr-content', bg).value
          await api.post('/api/qr-codes', body)
          closeModal(); toast('QR code added'); done()
        } catch (e) { toast(e.message, true); btn.disabled = false }
      }
    },
  })
}

/** The Settings card. It saves on its own, apart from the page's Save settings button. */
export async function mountQrSettings(box) {
  if (!box) return
  const { codes } = await api.get('/api/qr-codes')
  box.innerHTML = `<div class="card-h"><h3>QR codes</h3></div><div class="card-b">
    <p class="dim">Bank, eSewa, Wi-Fi, file sending. They appear on the <a href="#/qr-codes">QR codes</a> tab; up to 3 payment codes print on unpaid invoices. Scan each one with your phone after adding it.</p>
    ${codes.map((c) => `<div class="qr-row"><img src="${esc(c.src)}" alt="">
      <div><strong>${esc(c.label)}</strong><div class="dim">${esc(kindName(c.kind))}${c.details ? ` · ${esc(c.details)}` : ''}</div></div>
      ${c.kind === 'payment' ? `<label class="row"><input type="checkbox" data-qr-inv="${c.id}" ${c.on_invoice ? 'checked' : ''}> On invoices</label>` : '<span></span>'}
      <button class="btn ghost sm" type="button" data-qr-del="${c.id}">Remove</button></div>`).join('')}
    <button class="btn sm" type="button" id="qr-add">Add QR code</button></div>`
  const again = () => mountQrSettings(box)
  $('#qr-add', box).onclick = () => addCode(again)
  box.querySelectorAll('[data-qr-inv]').forEach((input) => {
    input.onchange = async () => {
      try { await api.put(`/api/qr-codes/${input.dataset.qrInv}`, { on_invoice: input.checked }); toast('Saved') } catch (e) { toast(e.message, true) }
      again()
    }
  })
  box.querySelectorAll('[data-qr-del]').forEach((btn) => {
    btn.onclick = () => confirmModal('Remove this QR code?', 'It will no longer show on the tab or on invoices.', async () => {
      closeModal()
      try { await api.del(`/api/qr-codes/${btn.dataset.qrDel}`) } catch (e) { toast(e.message, true) }
      again()
    }, 'Remove')
  })
}
