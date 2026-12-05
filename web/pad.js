// 模拟签批板页面：真实渲染原文版面与签批栏，采集指针笔迹（或生成合成笔迹），
// 测量实际显示视口/缩放/滚动并生成 PNG 裁切证据，最后通过同一套设备协议提交。
import { encodePageToTick, syntheticCheckPoints, syntheticSignatureStrokes } from '/lib/layout.mjs'
import { buildPageModel } from '/lib/page-view.mjs'

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const params = new URLSearchParams(location.search)
let S = null
let panelId = params.get('panel') || 'P2'
let docKey = `${params.get('doc') || 'F33'}|${params.get('rev') || '2'}`
let zoom = 1
let target = null // 当前确认目标 { kind:'column'|'page', block, bounds, granularity }
let strokes = [] // 已完成的笔迹接触：[{ pagePoints:[[x,y]...], drawn:true }]
let current = null // 正在书写的一笔
let bootId = `WEB-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
let canvas = null
let ctx = null

function toast(msg, kind = '') {
  const t = $('toast')
  t.textContent = msg
  t.className = 'toast show ' + kind
  clearTimeout(toast._t)
  toast._t = setTimeout(() => (t.className = 'toast'), 4200)
}

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data?.error?.message || `HTTP ${res.status}`), { status: res.status, code: data?.error?.code })
  return data
}

function currentText() {
  return Object.values(S.texts).find((t) => `${t.docId}|${t.revision}` === docKey)
}
function currentPanel() {
  return S.panels[panelId]
}
function currentColumns() {
  const t = currentText()
  if (!t) return []
  return Object.values(S.columns).filter((c) => c.docId === t.docId && c.revision === t.revision)
}

// ---------- 渲染页面 ----------
function renderPage() {
  const text = currentText()
  const panel = currentPanel()
  if (!text || !panel) return
  $('hudPanel').textContent = `${panel.id} · ${panel.attestation}`
  $('hudMode').textContent = panel.attestation === 'visible' ? '新板 confirmed 可自证实显' : '旧板 none · 仅笔序+校准'

  const cols = currentColumns()
  const model = buildPageModel({ text: text.text, columns: cols })
  const page = $('docPage')
  page.style.width = model.width + 'px'
  page.style.height = model.height + 'px'
  page.style.transform = `scale(${zoom})`
  page.innerHTML = ''

  for (const it of model.items) {
    const d = document.createElement('div')
    d.className = 'text-item'
    d.textContent = it.text
    d.style.left = it.x + 'px'
    d.style.top = (it.y - it.fontSize) + 'px' // 模型 y 是基线
    d.style.fontSize = it.fontSize + 'px'
    d.style.fontWeight = it.weight || 400
    d.style.color = '#1a1a1a'
    d.style.fontFamily = '"Noto Sans CJK SC","Source Han Sans SC","SimHei","Microsoft YaHei",sans-serif'
    page.appendChild(d)
  }

  for (const c of cols) {
    const [x, y, w, h] = c.bounds
    const ov = document.createElement('div')
    ov.className = 'col-overlay' + (c.block === '__pageSign' ? ' page-sign' : c.required ? ' required' : '')
    ov.dataset.block = c.block
    ov.style.left = x + 'px'
    ov.style.top = y + 'px'
    ov.style.width = w + 'px'
    ov.style.height = h + 'px'
    const tag = document.createElement('span')
    tag.className = 'col-tag'
    tag.textContent = `${c.label || c.block}（${c.block}）`
    ov.appendChild(tag)
    page.appendChild(ov)
  }

  // 默认目标：URL 指定 block > return 栏 > 第一个条件栏 > 整页签批区
  const urlBlock = params.get('block')
  const preferred = cols.find((c) => c.block === urlBlock) || cols.find((c) => c.block === 'return') || cols.find((c) => c.block !== '__pageSign') || cols.find((c) => c.block === '__pageSign')
  selectTarget(preferred, false)
  renderTargetList()
  updateHud()
}

function renderTargetList() {
  const cols = currentColumns().filter((c) => c.block !== '__pageSign')
  const signCol = currentColumns().find((c) => c.block === '__pageSign')
  const box = $('targetList')
  box.innerHTML = ''
  const mk = (label, sub, t) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.style.cssText = 'width:100%;justify-content:flex-start;text-align:left;margin-bottom:8px;padding:10px 12px'
    b.innerHTML = `<span style="font-weight:700">${esc(label)}</span><br><span class="small muted">${esc(sub)}</span>`
    if (target && target.block === t.block && target.granularity === t.granularity) b.className = 'primary'
    b.onclick = () => selectTarget(t, true)
    box.appendChild(b)
  }
  for (const c of cols) {
    mk(`勾选确认：${c.clauseText || c.block}`, `独立栏目 ${c.block} · 区域 [${c.bounds.join(',')}] · ${c.scope}`, {
      granularity: 'column', block: c.block, bounds: c.bounds, label: c.label,
    })
  }
  if (signCol) {
    mk('整页签批（绑定显示范围 + 全部必备条件）', `签批区 [${signCol.bounds.join(',')}]`, {
      granularity: 'page', block: '__pageSign', bounds: signCol.bounds, label: '整页签批区',
    })
  }
  $('submitHint').textContent = target
    ? `当前目标：${target.granularity === 'page' ? '整页签批（所有必备栏）' : '栏目 ' + target.block + ' —— 笔迹必须落在该栏框内'}`
    : '请先选择确认对象'
}

function selectTarget(t, clear) {
  target = t
  if (clear) { strokes = []; bootId = `WEB-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}` }
  mountCanvas()
  renderTargetList()
  drawAllStrokes()
  const ov = document.querySelector(`.col-overlay[data-block="${CSS.escape(t.block === '__pageSign' ? '__pageSign' : t.block)}"]`)
  document.querySelectorAll('.col-overlay').forEach((o) => o.style.boxShadow = '')
  if (ov) ov.style.boxShadow = '0 0 0 3px rgba(29,78,216,.35)'
  scrollToTarget(false)
}

// 在目标栏上挂载书写画布（坐标=栏内规范像素）
function mountCanvas() {
  if (canvas) canvas.remove()
  canvas = document.createElement('canvas')
  canvas.className = 'sign-canvas'
  canvas.width = Math.max(1, Math.round(target.bounds[2]))
  canvas.height = Math.max(1, Math.round(target.bounds[3]))
  canvas.style.left = target.bounds[0] + 'px'
  canvas.style.top = target.bounds[1] + 'px'
  canvas.style.width = target.bounds[2] + 'px'
  canvas.style.height = target.bounds[3] + 'px'
  $('docPage').appendChild(canvas)
  ctx = canvas.getContext('2d')
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#111827'
  ctx.lineWidth = 3
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

function eventToPage(e) {
  const r = canvas.getBoundingClientRect()
  const lx = ((e.clientX - r.left) / r.width) * canvas.width
  const ly = ((e.clientY - r.top) / r.height) * canvas.height
  return [target.bounds[0] + lx, target.bounds[1] + ly]
}

function onDown(e) {
  if (!target) return
  e.preventDefault()
  canvas.setPointerCapture?.(e.pointerId)
  const p = eventToPage(e)
  current = { pagePoints: [p] }
  ctx.beginPath()
  ctx.arc(p[0] - target.bounds[0], p[1] - target.bounds[1], 1.6, 0, Math.PI * 2)
  ctx.fillStyle = '#111827'
  ctx.fill()
}
function onMove(e) {
  if (!current) return
  e.preventDefault()
  const p = eventToPage(e)
  const prev = current.pagePoints[current.pagePoints.length - 1]
  current.pagePoints.push(p)
  ctx.beginPath()
  ctx.moveTo(prev[0] - target.bounds[0], prev[1] - target.bounds[1])
  ctx.lineTo(p[0] - target.bounds[0], p[1] - target.bounds[1])
  ctx.stroke()
}
function onUp() {
  if (!current) return
  if (current.pagePoints.length >= 1) strokes.push(current)
  current = null
}

function drawPolylineLocal(pagePoints, color = '#111827', width = 3) {
  if (!ctx || !pagePoints.length) return
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.beginPath()
  pagePoints.forEach((p, i) => {
    const x = p[0] - target.bounds[0]
    const y = p[1] - target.bounds[1]
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.stroke()
}
function drawAllStrokes() {
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  for (const s of strokes) drawPolylineLocal(s.pagePoints)
}

// ---------- 缩放/滚动/视口测量 ----------
function getViewport() {
  const sc = $('scroller')
  const cw = sc.clientWidth
  const ch = sc.clientHeight
  return {
    viewport: [sc.scrollLeft / zoom, sc.scrollTop / zoom, cw / zoom, ch / zoom].map((n) => Math.round(n * 100) / 100),
    scroll: [Math.round(sc.scrollLeft), Math.round(sc.scrollTop)],
    cssViewport: [cw, ch],
  }
}
function updateHud() {
  const v = getViewport()
  $('hudViewport').textContent = `viewport [${v.viewport.join(',')}]`
  $('hudTransform').textContent = `zoom ${zoom.toFixed(2)} · scroll ${v.scroll.join(',')}`
  $('zoomVal').textContent = Math.round(zoom * 100) + '%'
}
$('scroller').addEventListener('scroll', updateHud)
$('zoomIn').onclick = () => { zoom = Math.min(1.6, Math.round((zoom + 0.1) * 100) / 100); $('docPage').style.transform = `scale(${zoom})`; updateHud() }
$('zoomOut').onclick = () => { zoom = Math.max(0.6, Math.round((zoom - 0.1) * 100) / 100); $('docPage').style.transform = `scale(${zoom})`; updateHud() }
function scrollToTarget(smooth = true) {
  if (!target) return
  $('scroller').scrollTo({ top: Math.max(0, target.bounds[1] * zoom - 30), behavior: smooth ? 'smooth' : 'auto' })
}
$('scrollToTarget').onclick = () => scrollToTarget(true)
$('clearInk').onclick = () => { strokes = []; current = null; drawAllStrokes(); toast('已清除当前笔迹') }

// ---------- 合成笔迹 ----------
$('genCheck').onclick = () => {
  if (!target) return toast('请先选择确认对象', 'err')
  const pts = syntheticCheckPoints(target.bounds, Date.now() % 100000)
  strokes.push({ pagePoints: pts })
  drawAllStrokes()
  toast('已生成合成勾选笔迹（1 个完整接触）', 'ok')
}
$('genSign').onclick = () => {
  if (!target) return toast('请先选择确认对象', 'err')
  const all = syntheticSignatureStrokes(target.bounds, Date.now() % 100000)
  for (const pts of all) strokes.push({ pagePoints: pts })
  drawAllStrokes()
  toast('已生成合成签名（3 个完整笔序接触）', 'ok')
}

// ---------- PNG 裁切截图（与 SVG 证据同一版面模型） ----------
function renderPngCrop(vp) {
  const text = currentText()
  const cols = currentColumns()
  const model = buildPageModel({ text: text.text, columns: cols })
  const [vx, vy, vw, vh] = vp
  const c = document.createElement('canvas')
  c.width = Math.max(2, Math.round(vw))
  c.height = Math.max(2, Math.round(vh))
  const g = c.getContext('2d')
  g.fillStyle = '#fbfaf5'
  g.fillRect(0, 0, c.width, c.height)
  g.translate(-vx, -vy)
  g.textBaseline = 'alphabetic'
  for (const it of model.items) {
    g.fillStyle = '#1a1a1a'
    g.font = `${it.weight || 400} ${it.fontSize}px "Noto Sans CJK SC","SimHei","Microsoft YaHei",sans-serif`
    g.fillText(it.text, it.x, it.y)
  }
  for (const col of cols) {
    const [x, y, w, h] = col.bounds
    const sign = col.block === '__pageSign'
    g.strokeStyle = sign ? '#7c3aed' : '#b45309'
    g.lineWidth = 1.6
    g.setLineDash([8, 6])
    g.strokeRect(x, y, w, h)
    g.setLineDash([])
    g.fillStyle = sign ? '#7c3aed' : '#b45309'
    g.font = '700 13px sans-serif'
    g.fillText(`${col.label || col.block} · ${col.block}`, x + 8, y + 18)
  }
  g.strokeStyle = '#0f766e'
  g.lineWidth = 2
  g.strokeRect(vx + 1, vy + 1, vw - 2, vh - 2)
  return c.toDataURL('image/png')
}

// ---------- 提交 ----------
function framesForStroke(pagePoints, strokeId, startAt, cal, panelSize) {
  const frames = []
  pagePoints.forEach((p, i) => {
    const tick = encodePageToTick(cal, panelSize, p)
    frames.push({
      panel: panelId, boot: bootId, stroke: strokeId, seq: i + 1,
      at: startAt + i * 4,
      phase: i === 0 ? 'down' : i === pagePoints.length - 1 ? 'up' : 'move',
      point: tick,
    })
  })
  return frames
}

$('submitBtn').onclick = async () => {
  if (!target) return toast('请先选择确认对象', 'err')
  if (!strokes.length) return toast('请先书写或生成一笔合成笔迹', 'err')
  const text = currentText()
  const panel = currentPanel()
  const cal = { penRange: panel.penRange, scale: panel.scale, offset: panel.offset }
  const v = getViewport()
  const t0 = Date.now()

  // 整页目标：绑定该文档全部必备条件栏
  const pageTargets = currentColumns().filter((c) => c.block !== '__pageSign' && c.required).map((c) => ({ block: c.block }))
  const intent = target.granularity === 'page'
    ? { granularity: 'page', targets: pageTargets, signRegion: target.bounds }
    : { granularity: 'column', targets: [{ block: target.block }] }

  const allFrames = []
  strokes.forEach((s, i) => {
    allFrames.push(...framesForStroke(s.pagePoints, `w${i + 1}`, t0 + 30 + i * 200, cal, panel.size))
  })

  const png = renderPngCrop(v.viewport)
  const payload = {
    panelId,
    document: { docId: text.docId, revision: text.revision, sha256: text.sha256 },
    display: {
      panelId,
      at: t0,
      kind: panel.attestation === 'visible' ? 'confirmed' : 'observed',
      session: `SES-${panel.id}-${t0.toString(36)}`,
      document: { docId: text.docId, revision: text.revision, sha256: text.sha256 },
      viewport: v.viewport,
      zoom,
      scroll: v.scroll,
      cssViewport: v.cssViewport,
      blocks: currentColumns().map((c) => ({ block: c.block, bounds: c.bounds })),
      screenshot: { mediaType: 'image/png', contentBase64: png.split(',')[1] },
    },
    strokes: strokes.map((s, i) => ({ boot: bootId, stroke: `w${i + 1}`, frames: framesForStroke(s.pagePoints, `w${i + 1}`, t0 + 30 + i * 200, cal, panel.size) })),
    intent,
  }
  // 上面 allFrames 仅用于本地预览/HUD；实际按接触分组提交。
  void allFrames

  $('submitBtn').disabled = true
  $('submitBtn').textContent = '正在提交设备证据…'
  try {
    const r = await api('/api/device/submit', { method: 'POST', body: payload })
    const ev = r.evaluation
    $('submitResult').innerHTML = `
      <div class="rec" style="margin:0">
        <div class="rec-head">
          ${ev.valid ? '<span class="badge ok">台架核验通过</span>' : '<span class="badge bad">核验未通过</span>'}
          <b class="mono">${esc(r.confirmation?.id || '(未生成确认)')}</b>
        </div>
        <dl class="kv" style="margin-top:6px">
          <dt>展示记录</dt><dd class="mono">${esc(r.display?.id)} · ${esc(r.display?.mode)} · ${esc(r.display?.session || '')}</dd>
          <dt>截图摘要</dt><dd class="mono">${esc(r.display?.screenshot?.mediaType)} ${short(r.display?.screenshot?.sha256, 20)}</dd>
          <dt>笔序接触</dt><dd>${(r.contacts || []).map((c) => `${esc(c.key)}[${c.status},${c.frameCount}帧]`).join('；')}</dd>
        </dl>
        <ul class="checks">${ev.checks.map((c) => `<li class="${c.ok ? 'ok' : c.level === 'warn' ? 'warn' : 'fail'}"><span class="ic">${c.ok ? '✓' : c.level === 'warn' ? '!' : '✕'}</span><span><span class="code">${esc(c.code)}</span> — ${esc(c.detail)}</span></li>`).join('')}</ul>
        <div class="row" style="margin-top:8px">
          <a class="btn sm primary" href="/?#sign" target="_blank">到控制台查看确认并封袋 ↗</a>
          <button class="btn sm" id="padReset">再办一笔（新接触）</button>
        </div>
      </div>`
    $('padReset').onclick = () => { location.reload() }
    toast(ev.valid ? '笔迹与实显证据已提交，确认核验通过' : '已提交，但核验未通过，请查看明细', ev.valid ? 'ok' : 'err')
  } catch (e) {
    $('submitResult').innerHTML = `<div class="report-reject"><b>提交失败：</b>${esc(e.message)}</div>`
    toast('提交失败：' + e.message, 'err')
  } finally {
    $('submitBtn').disabled = false
    $('submitBtn').textContent = '提交本次笔迹与实显证据'
  }
}

function short(h, n = 12) { return h ? String(h).slice(0, n) : '' }

// ---------- 初始化 ----------
async function init() {
  try {
    S = await api('/api/state')
    $('connDot').className = 'dot'
    $('connText').textContent = `已连接台架（站点 ${S.station}）`
    const panelSel = $('panelSel')
    panelSel.innerHTML = Object.values(S.panels).map((p) => `<option value="${esc(p.id)}">${esc(p.id)} · ${p.attestation}</option>`).join('')
    if (S.panels[panelId]) panelSel.value = panelId
    const docSel = $('docSel')
    const docs = Object.values(S.texts).sort((a, b) => a.docId.localeCompare(b.docId) || a.revision - b.revision)
    docSel.innerHTML = docs.map((t) => `<option value="${esc(t.docId)}|${t.revision}">${esc(t.docId)} r${t.revision}（${esc(t.name)}）</option>`).join('')
    if (docs.find((t) => `${t.docId}|${t.revision}` === docKey)) docSel.value = docKey
    else { docKey = docSel.value; panelId = panelSel.value }
    panelSel.onchange = () => { panelId = panelSel.value; bootId = `WEB-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; renderPage() }
    docSel.onchange = () => { docKey = docSel.value; strokes = []; bootId = `WEB-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; renderPage() }
    renderPage()
  } catch (e) {
    $('connDot').className = 'dot amber'
    $('connText').textContent = '台架未连接，请先 npm start'
    toast('无法连接台架 API：' + e.message, 'err')
  }
}
init()
