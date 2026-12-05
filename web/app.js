// 办事员控制台前端：状态渲染 + 全部台架操作。纯原生 ESM，无依赖。
const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const short = (h, n = 12) => (h ? String(h).slice(0, n) : '')

let S = null
let lastReportStation = 'window-1'

function toast(msg, kind = '') {
  const t = $('toast')
  t.textContent = msg
  t.className = 'toast show ' + kind
  clearTimeout(toast._t)
  toast._t = setTimeout(() => { t.className = 'toast' }, 3800)
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
    body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`
    const err = new Error(msg)
    err.status = res.status
    err.code = data?.error?.code
    err.details = data?.error?.details
    throw err
  }
  return data
}

function badge(ok, okText, badText) {
  return ok ? `<span class="badge ok">${esc(okText)}</span>` : `<span class="badge bad">${esc(badText)}</span>`
}
function modeBadge(mode) {
  const map = { confirmed: ['teal', '新板实显 confirmed'], observed: ['info', '现场见证 observed'], sent: ['warn', '仅发送 sent'] }
  const [cls, txt] = map[mode] || ['gray', mode]
  return `<span class="badge ${cls}">${esc(txt)}</span>`
}
function statusBadge(st) {
  if (st === 'complete' || st === 'released' || st === 'completed' || st === 'verified-candidate') return `<span class="badge ok">${esc(st)}</span>`
  if (st === 'half') return `<span class="badge warn">半笔 half</span>`
  if (st === 'invalid') return `<span class="badge bad">invalid</span>`
  if (st === 'waiting') return `<span class="badge warn">待核验 waiting</span>`
  return `<span class="badge gray">${esc(st)}</span>`
}

// ---------- 渲染：资料 ----------
function renderMaterials() {
  const texts = Object.values(S.texts).sort((a, b) => a.docId.localeCompare(b.docId) || a.revision - b.revision)
  $('textCount').textContent = `${texts.length} 份原文`
  $('textList').innerHTML = texts.map((t) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title">${esc(t.docId)} · r${t.revision}</span>
        <span class="badge info">${esc(t.source)}</span>
        <span class="rec-meta">${esc(t.name)} · ${t.byteLength}B</span>
      </div>
      <div class="rec-meta mono" style="margin-top:4px">sha256 ${esc(t.sha256)}</div>
      <pre class="json light" style="max-height:120px">${esc(t.text)}</pre>
      <div class="row" style="margin-top:6px">
        <a class="btn sm" href="/api/state" target="_blank">查看状态 JSON</a>
      </div>
    </div>`).join('') || '<p class="muted small">尚无原文。可点顶部“载入设备资料”或在左侧加载新文件。</p>'

  const cols = Object.values(S.columns).sort((a, b) => a.key.localeCompare(b.key))
  $('columnList').innerHTML = cols.map((c) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title">${esc(c.key)}</span>
        <span class="badge ${c.independent ? 'purple' : c.block === '__pageSign' ? 'purple' : 'warn'}">${esc(c.scope)}</span>
        ${c.required ? '<span class="badge bad">必备</span>' : ''}
        <span class="rec-meta">来源 ${esc(c.source)}</span>
      </div>
      <dl class="kv" style="margin-top:6px">
        <dt>区域</dt><dd class="mono">[${c.bounds.join(', ')}]</dd>
        <dt>绑定原文</dt><dd>“${esc(c.clauseText || '（无文本绑定）')}”</dd>
      </dl>
    </div>`).join('') || '<p class="muted small">尚无签批栏。</p>'
}

// ---------- 渲染：设备 / 显示 ----------
function renderDisplay() {
  $('panelList').innerHTML = Object.values(S.panels).map((p) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title">${esc(p.id)} ${esc(p.label || '')}</span>
        ${p.attestation === 'visible' ? '<span class="badge teal">attestation=visible 新板</span>' : '<span class="badge warn">attestation=none 旧板</span>'}
      </div>
      <dl class="kv" style="margin-top:6px">
        <dt>面板尺寸</dt><dd class="mono">[${p.size.join(', ')}] px</dd>
        <dt>刻度范围</dt><dd class="mono">[${p.penRange.join(', ')}]</dd>
        <dt>校准</dt><dd class="mono">scale=${p.scale} offset=[${p.offset.join(', ')}]</dd>
      </dl>
      <div class="row" style="margin-top:8px">
        <a class="btn sm primary" href="/pad.html?panel=${encodeURIComponent(p.id)}" target="_blank">打开此板签批页 ↗</a>
      </div>
    </div>`).join('') || '<p class="muted small">尚无面板，请先载入设备资料。</p>'

  const sendPanel = $('sendPanel')
  const curPanel = sendPanel.value
  sendPanel.innerHTML = Object.values(S.panels).map((p) => `<option value="${esc(p.id)}">${esc(p.id)}（${p.attestation}）</option>`).join('')
  if (curPanel) sendPanel.value = curPanel

  const sendDoc = $('sendDoc')
  const curDoc = sendDoc.value
  sendDoc.innerHTML = Object.values(S.texts).sort((a, b) => a.docId.localeCompare(b.docId) || a.revision - b.revision)
    .map((t) => `<option value="${esc(t.docId)}|${t.revision}">${esc(t.docId)} r${t.revision} · ${esc(t.name)}</option>`).join('')
  if (curDoc) sendDoc.value = curDoc
  $('openPadLink').href = `/pad.html?panel=${encodeURIComponent(sendPanel.value || 'P2')}&doc=${encodeURIComponent((sendDoc.value || 'F33|2').split('|')[0])}&rev=${(sendDoc.value || 'F33|2').split('|')[1]}`

  const disps = Object.values(S.displays).sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
  $('displayList').innerHTML = disps.map((d) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title mono">${esc(d.id)}</span>
        ${modeBadge(d.mode)}
        <span class="badge gray">面板 ${esc(d.panel)}</span>
        <span class="badge info">${esc(d.document.docId)} r${d.document.revision}</span>
        ${d.session ? `<span class="badge purple">session ${esc(d.session)}</span>` : ''}
      </div>
      <dl class="kv" style="margin-top:6px">
        <dt>时刻 at</dt><dd class="mono">${esc(d.at)}</dd>
        <dt>视口</dt><dd class="mono">[${(d.viewport || []).join(', ')}]（左闭右开页面像素）</dd>
        <dt>缩放/滚动</dt><dd class="mono">zoom=${d.zoom ?? 1} scroll=[${(d.scroll || [0, 0]).join(',')}] cssViewport=[${(d.cssViewport || []).join(',')}]</dd>
        <dt>页面摘要</dt><dd>${(d.blocks || []).length ? d.blocks.map((b) => `${esc(b.block)}[${(b.bounds || []).join(',')}]`).join('；') : '—'}</dd>
        <dt>截图证据</dt><dd>${d.screenshot?.sha256 ? `<span class="mono">${esc(d.screenshot.mediaType)} ${short(d.screenshot.sha256, 20)}…（${d.screenshot.byteLength}B）</span>` : '—'}</dd>
        <dt>说明</dt><dd>${esc(d.note || d.witness || '')}</dd>
      </dl>
    </div>`).join('') || '<p class="muted small">尚无显示记录。</p>'
}

// ---------- 渲染：笔迹 / 确认表单 ----------
function renderSignForms() {
  const cfDoc = $('cfDoc')
  const curDoc = cfDoc.value
  cfDoc.innerHTML = Object.values(S.texts).sort((a, b) => a.docId.localeCompare(b.docId) || a.revision - b.revision)
    .map((t) => `<option value="${esc(t.id)}">${esc(t.docId)} r${t.revision} · ${esc(t.name)}</option>`).join('')
  if (curDoc && S.texts[curDoc]) cfDoc.value = curDoc

  const doc = S.texts[cfDoc.value]
  const colSel = $('cfTargets')
  if (doc) {
    const cols = Object.values(S.columns).filter((c) => c.docId === doc.docId && c.revision === doc.revision)
    const curTargets = [...colSel.selectedOptions].map((o) => o.value)
    colSel.innerHTML = cols.map((c) => `<option value="${esc(c.block)}" ${curTargets.includes(c.block) ? 'selected' : ''}>${esc(c.block)} · ${esc(c.clauseText || c.scope)} [${c.bounds.join(',')}]</option>`).join('')
  }

  const contactSel = $('cfContacts')
  const curContacts = [...contactSel.selectedOptions].map((o) => o.value)
  contactSel.innerHTML = Object.values(S.contacts).sort((a, b) => a.key.localeCompare(b.key)).map((c) => `
    <option value="${esc(c.key)}" ${c.status !== 'complete' ? 'disabled' : ''} ${curContacts.includes(c.key) ? 'selected' : ''}>
      ${c.status === 'complete' ? '✓' : '✗半笔'} ${esc(c.key)}（${c.frameCount}帧）
    </option>`).join('')

  const dispSel = $('cfDisplay')
  const curDisp = dispSel.value
  dispSel.innerHTML = Object.values(S.displays).sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    .map((d) => `<option value="${esc(d.id)}" ${doc && d.document.docId === doc.docId && Number(d.document.revision) === doc.revision ? '' : 'data-other=1'}>${esc(d.id)} · ${esc(d.mode)} · ${esc(d.document.docId)}r${d.document.revision}${d.session ? ' · ' + esc(d.session) : ''}</option>`).join('')
  if (curDisp && S.displays[curDisp]) dispSel.value = curDisp
}

function checksHtml(ev) {
  if (!ev) return ''
  return `<ul class="checks">${ev.checks.map((c) => `
    <li class="${c.ok ? 'ok' : c.level === 'warn' ? 'warn' : 'fail'}">
      <span class="ic">${c.ok ? '✓' : c.level === 'warn' ? '!' : '✕'}</span>
      <span><span class="code">${esc(c.code)}</span> — ${esc(c.detail)}</span>
    </li>`).join('')}</ul>`
}

function renderContactsAndConfs() {
  $('contactList').innerHTML = Object.values(S.contacts).sort((a, b) => a.key.localeCompare(b.key)).map((c) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title mono">${esc(c.key)}</span>
        ${statusBadge(c.status)}
        <span class="rec-meta">${c.frameCount} 帧${c.duplicateFrames ? ` · 去重重发 ${c.duplicateFrames}` : ''}${c.seqConflict ? ' · <b style="color:var(--red)">seq 冲突</b>' : ''}</span>
      </div>
      <div class="rec-meta">at [${c.firstAt}..${c.lastAt}] · 映射点 ${c.pagePoints.map((p) => `(${Math.round(p[0])},${Math.round(p[1])})`).join(' ')}</div>
      <details><summary class="small muted" style="cursor:pointer">查看 JSONL 帧</summary>
        <pre class="json">${esc(c.frames.map((f) => JSON.stringify(f)).join('\n'))}</pre>
      </details>
    </div>`).join('') || '<p class="muted small">尚无笔迹。可在签批板页面提交合成笔迹，或点②中的半笔模拟。</p>'

  const confs = Object.values(S.confirmations).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  $('confList').innerHTML = confs.map((c) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title mono">${esc(c.id)}</span>
        ${badge(c.evaluation?.valid, '核验通过', '未通过')}
        <span class="badge ${c.granularity === 'page' ? 'purple' : 'info'}">${c.granularity === 'page' ? '整页签批' : '栏目确认'}</span>
      </div>
      <div class="rec-meta">${esc(c.document.docId)} r${c.document.revision} · 栏 ${c.targets.map((t) => esc(t.block)).join('+')} · 显示 ${esc(c.displayId || '—')} · 接触 ${(c.contactKeys || []).length}</div>
      <details><summary class="small muted" style="cursor:pointer">核验明细</summary>${checksHtml(c.evaluation)}</details>
    </div>`).join('') || '<p class="muted small">尚无确认。</p>'

  const bagConf = $('bagConf')
  const curBagConf = bagConf.value
  bagConf.innerHTML = confs.map((c) => `<option value="${esc(c.id)}" ${c.evaluation?.valid ? '' : 'disabled'}>${esc(c.id)} ${c.evaluation?.valid ? '✓' : '✗未通过'}</option>`).join('')
  if (curBagConf) bagConf.value = curBagConf
}

// ---------- 渲染：袋 / 收件 ----------
function renderBags() {
  const bags = Object.values(S.bags).sort((a, b) => a.sealedAt.localeCompare(b.sealedAt))
  $('bagList').innerHTML = bags.map((b) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title mono">${esc(b.id)}</span>
        <span class="badge ok">已封存</span>
        <span class="rec-meta">${b.packages.length} 包 · ${esc(b.sealedAt)}</span>
      </div>
      <div class="rec-body">
        ${b.manifest.packages.map((p) => `<span class="badge gray" style="margin:2px">${esc(p.kind)}/${esc(p.id)} <span class="mono">${short(p.digest, 8)}</span></span>`).join('')}
      </div>
      <div class="row" style="margin-top:8px">
        <a class="btn sm" href="/api/bags/${encodeURIComponent(b.id)}/download" download>下载 ${esc(b.id)}.bag.json</a>
        <button class="btn sm teal" data-deliver="${esc(b.id)}">模拟乱序投递到窗口二</button>
        <button class="btn sm" data-import-file="${esc(b.id)}">导入袋文件到窗口二…</button>
      </div>
    </div>`).join('') || '<p class="muted small">尚无离线袋。在左侧选择已核验确认封存。</p>'

  const inbox = Object.values(S.inbox).sort((a, b) => String(a.arrivedAt).localeCompare(String(b.arrivedAt)))
  $('inboxList').innerHTML = inbox.length ? inbox.map((e) => `
    <div class="rec">
      <div class="rec-head">
        <span class="badge ${e.station === 'window-2' ? 'teal' : 'info'}">${esc(e.station)}</span>
        <span class="rec-title mono">${esc(e.pkg.bag)}/${esc(e.pkg.kind)}/${esc(e.pkg.id)}</span>
        <span class="rec-meta mono">${short(e.pkg.digest, 12)}</span>
      </div>
      <div class="rec-meta">到达：${esc(e.arrivedAt)}</div>
    </div>`).join('') : '<p class="muted small">收件箱为空。</p>'
}

// ---------- 渲染：案件 ----------
function renderCases() {
  const cases = Object.values(S.cases).sort((a, b) => a.id.localeCompare(b.id))
  $('caseList').innerHTML = cases.map((c) => `
    <div class="rec">
      <div class="rec-head">
        <span class="rec-title">${esc(c.id)} · ${esc(c.title)}</span>
        ${statusBadge(c.state)}
        <span class="badge info">站点 ${esc(c.station)}</span>
      </div>
      <dl class="kv" style="margin-top:6px">
        <dt>业务要求</dt><dd>${(c.requires || []).map((r) => `${esc(r.docId)} r${r.revision}/${esc(r.block)}`).join('；') || '—'}</dd>
        <dt>关联确认</dt><dd class="mono">${(c.confirmationIds || []).map(esc).join('，') || '—'}</dd>
      </dl>
      <div class="row" style="margin-top:8px">
        ${c.state === 'waiting' ? `<button class="btn sm primary" data-release="${esc(c.id)}" data-station="${esc(c.station)}">尝试放行（核验门禁）</button>` : ''}
        ${c.state === 'released' ? `<button class="btn sm teal" data-complete="${esc(c.id)}">办结实物交付/业务</button>` : ''}
        <details style="flex:1"><summary class="small muted" style="cursor:pointer">流转记录</summary>
          <pre class="json light" style="max-height:160px">${esc((c.history || []).map((h) => `${h.at} ${h.event}${h.reasons ? '\n  ' + h.reasons.join('\n  ') : ''}`).join('\n'))}</pre>
        </details>
      </div>
    </div>`).join('') || '<p class="muted small">尚无案件。袋中交接包携带案件时会自动建立；也可点“新建案件”。</p>'
}

// ---------- 查询报告 ----------
function renderReport(rep) {
  lastReportStation = rep.station
  let html = `<div class="row between"><div><b>核验请求 ${esc(rep.requestId)}</b> <span class="muted small">站点 ${esc(rep.station)} · ${esc(rep.at)}</span></div>
    <span class="badge ${rep.passable.length ? 'ok' : 'warn'}">可通行 ${rep.passable.length}</span>
    <span class="badge ${rep.pending.length ? 'warn' : 'ok'}">待确认 ${rep.pending.length}</span></div>`

  html += '<h3 style="font-size:13px;margin:14px 0 6px">✅ 可继续受理的范围（基于本站实际收到并核验的证据）</h3>'
  html += rep.passable.length ? rep.passable.map((p) => `
    <div class="report-scope">
      <div class="row"><b class="mono">${esc(p.confirmationId)}</b> ${badge(true, 'verified', '')}
        <span class="badge ${p.granularity === 'page' ? 'purple' : 'info'}">${p.granularity === 'page' ? '整页签批' : '栏目确认'}</span>
        <span class="badge gray">${esc(p.document.docId)} r${p.document.revision} · ${short(p.document.sha256, 12)}</span>
      </div>
      ${p.blocks.map((b) => `<div style="margin-top:4px">栏 <b>${esc(b.block)}</b>（r${b.revision}）实际确认原文：<span class="quote-text">${esc(b.clauseText)}</span></div>`).join('')}
      <div class="small muted" style="margin-top:6px">实显：${p.display ? `${esc(p.display.id)}（${esc(p.display.mode)}${p.display.session ? '/' + esc(p.display.session) : ''}）视口 [${(p.display.viewport || []).join(',')}]` : '—'}；笔迹接触 ${p.contacts.map((c) => `${esc(c.key)}(${c.status})`).join('、')}</div>
    </div>`).join('') : '<p class="muted small">暂无通过核验的确认（证据可能未到齐）。</p>'

  html += '<h3 style="font-size:13px;margin:14px 0 6px">⏳ 是否仍需当事人确认</h3>'
  html += rep.pending.length ? rep.pending.map((p) => `
    <div class="report-pending"><b>${esc(p.docId)} r${p.revision} / 栏 ${esc(p.block)}</b>
      <div class="small">来源 ${esc(p.source)}：${esc(p.reason)}</div></div>`).join('') : '<p class="muted small">当前没有未满足的确认要求。</p>'

  if (rep.rejected.length) {
    html += '<h3 style="font-size:13px;margin:14px 0 6px">⛔ 已评估但不成立的确认</h3>'
    html += rep.rejected.map((r) => `<div class="report-reject"><b class="mono">${esc(r.confirmationId)}</b> <span class="muted">${esc(r.document?.docId)} r${r.document?.revision}</span>
      <ul class="checks">${r.errors.map((e) => `<li class="fail"><span class="ic">✕</span><span><span class="code">${esc(e.code)}</span> — ${esc(e.detail)}</span></li>`).join('')}</ul></div>`).join('')
  }

  html += '<h3 style="font-size:13px;margin:14px 0 6px">🧾 端点真实笔迹史（完整/半笔如实列出）</h3>'
  html += `<div class="rec"><table style="width:100%;font-size:12px;border-collapse:collapse">
    <tr><th align="left">接触键</th><th align="left">状态</th><th align="left">采集上下文</th><th align="left">结论</th></tr>
    ${rep.contactHistory.map((h) => `<tr style="border-top:1px solid #eef2f7">
      <td class="mono">${esc(h.key)}</td><td>${statusBadge(h.status)} ${h.frameCount}帧</td>
      <td class="small">${h.context ? `${esc(h.context.displayId)} / ${esc(h.context.mode)} / ${esc(h.context.docId)} r${h.context.revision}` : '—'}</td>
      <td class="small">${esc(h.conclusion)}</td></tr>`).join('')}
  </table></div>`

  html += `<p class="small muted" style="margin-top:10px">回执/ACK 记录 ${rep.acks.length} 条；回执只证明收件，不替代板上表达的内容（receiptAcksDoNotProveSignature=${rep.receiptAcksDoNotProveSignature}）。</p>`
  $('queryReport').innerHTML = html
}

function renderAudit() {
  $('eventLog').innerHTML = S.events.slice(-220).reverse().map((e) => {
    const cls = e.type.includes('error') || e.type === 'package-digest' ? 'evt-err' : ['confirmation-created', 'case-released', 'bag-sealed', 'materials-ingested'].includes(e.type) ? 'evt-ok' : ''
    return `<div class="line ${cls}"><span class="t">${esc(e.at)}</span> ${esc(e.type)} ${esc(JSON.stringify(e.detail))}</div>`
  }).join('')
  $('auditList').innerHTML = `
    <h3 style="font-size:13px">核验请求（${S.queries.length}）</h3>
    ${S.queries.slice(-30).reverse().map((q) => `<div class="rec"><span class="mono">${esc(q.requestId)}</span> · ${esc(q.station)} · ${esc(q.at)}<br><span class="small muted">可通行 ${q.passable} / 待确认 ${q.pending}${q.caseId ? ` / 案件 ${esc(q.caseId)}` : ''}</span></div>`).join('') || '<p class="muted small">无</p>'}
    <h3 style="font-size:13px;margin-top:12px">收件回执（${S.acks.length}）</h3>
    ${S.acks.map((a) => `<div class="rec"><span class="badge info">${esc(a.id)}</span> 袋 ${esc(a.bagId)} 来自 ${esc(a.fromStation)} <span class="small muted">${esc(a.at)}</span><div class="small">${esc(a.note)}</div></div>`).join('') || '<p class="muted small">无</p>'}`
}

async function refresh() {
  try {
    S = await api('/api/state')
    $('envInfo').textContent = `站点 ${S.station} · ${S.createdAt}`
    $('healthDot').className = 'dot'
    $('healthText').textContent = 'API 已连接'
    renderMaterials()
    renderDisplay()
    renderSignForms()
    renderContactsAndConfs()
    renderBags()
    renderCases()
    renderAudit()
  } catch (e) {
    $('healthDot').className = 'dot amber'
    $('healthText').textContent = 'API 未连接'
  }
}

// ---------- 动作 ----------
async function withToast(label, fn) {
  try { const r = await fn(); toast(label + ' 成功', 'ok'); return r }
  catch (e) { toast(label + '失败：' + e.message, 'err'); console.error(e); return null }
}

function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name))
  document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name))
  if (name === 'query') refresh()
}

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)))
$('btnRefresh').addEventListener('click', refresh)
$('btnRefreshInbox').addEventListener('click', refresh)
$('btnClearLogView').addEventListener('click', refresh)

$('btnIngest').addEventListener('click', () => withToast('载入设备资料', async () => {
  const r = await api('/api/admin/ingest-materials', { method: 'POST', body: {} })
  toast(`资料已载入：面板 ${r.panels?.length}、原文 ${r.texts?.length}、显示 ${r.displays?.length}、接触 ${r.contacts?.length}`, 'ok')
  await refresh()
}))

$('btnLoadText').addEventListener('click', () => withToast('加载新原文', async () => {
  await api('/api/admin/load-document', {
    method: 'POST',
    body: { docId: $('loadDocId').value.trim(), revision: Number($('loadRev').value), name: $('loadName').value.trim(), text: $('loadText').value },
  })
  await refresh()
}))
$('btnPickFile').addEventListener('click', () => $('filePick').click())
$('filePick').addEventListener('change', (e) => {
  const f = e.target.files[0]
  if (!f) return
  const reader = new FileReader()
  reader.onload = () => { $('loadText').value = String(reader.result); $('loadName').value = f.name }
  reader.readAsText(f, 'utf-8')
})

$('sendDoc').addEventListener('change', () => {
  const [doc, rev] = ($('sendDoc').value || 'F33|2').split('|')
  $('openPadLink').href = `/pad.html?panel=${encodeURIComponent($('sendPanel').value)}&doc=${encodeURIComponent(doc)}&rev=${rev}`
})
$('sendPanel').addEventListener('change', () => {
  const [doc, rev] = ($('sendDoc').value || 'F33|2').split('|')
  $('openPadLink').href = `/pad.html?panel=${encodeURIComponent($('sendPanel').value)}&doc=${encodeURIComponent(doc)}&rev=${rev}`
})
$('btnSend').addEventListener('click', () => withToast('发送页面', async () => {
  const [docId, rev] = $('sendDoc').value.split('|')
  const vp = $('sendViewport').value.split(',').map((x) => Number(x.trim()))
  const r = await api('/api/display/send', { method: 'POST', body: { panelId: $('sendPanel').value, docId, revision: Number(rev), viewport: vp } })
  $('halfResult').textContent = JSON.stringify(r.display, null, 2)
  await refresh()
}))
$('btnHalfResend').addEventListener('click', async () => {
  const frame = { panel: 'P1', boot: 'h1', stroke: 'r8', seq: 1, at: 110, phase: 'down', point: [1407, 9500] }
  const r = await fetch('/api/pen/frames?panel=P1', { method: 'POST', headers: { 'Content-Type': 'application/x-ndjson' }, body: JSON.stringify(frame) + '\n' }).then((x) => x.json())
  $('halfResult').textContent = JSON.stringify(r, null, 2)
  toast('半帧已投递（新 boot h1，半笔，不与 h0 合并）', 'ok')
  await refresh()
})

$('cfDoc').addEventListener('change', () => { renderSignForms(); renderContactsAndConfs() })
$('btnCreateConf').addEventListener('click', async () => {
  const doc = S.texts[$('cfDoc').value]
  const targets = [...$('cfTargets').selectedOptions].map((o) => ({ block: o.value }))
  const contactKeys = [...$('cfContacts').selectedOptions].map((o) => o.value)
  const granularity = $('cfGranularity').value
  const body = {
    granularity,
    document: { docId: doc.docId, revision: doc.revision, sha256: doc.sha256 },
    textId: doc.id, targets, contactKeys,
    displayId: $('cfDisplay').value || null,
  }
  if (granularity === 'page') {
    const signCol = Object.values(S.columns).find((c) => c.docId === doc.docId && c.revision === doc.revision && c.block === '__pageSign')
    if (signCol) body.signRegion = signCol.bounds
  }
  try {
    const r = await api('/api/confirmations', { method: 'POST', body })
    $('confResult').innerHTML = `<div class="rec" style="margin-top:10px">
      <div class="rec-head">${badge(r.confirmation.evaluation.valid, '确认核验通过，可封袋', '核验未通过，不可封袋')}<b class="mono">${esc(r.confirmation.id)}</b></div>
      ${checksHtml(r.confirmation.evaluation)}</div>`
    await refresh()
    switchTab('sign')
  } catch (e) { toast('形成确认失败：' + e.message, 'err') }
})

$('btnSealBag').addEventListener('click', async () => {
  const confId = $('bagConf').value
  if (!confId) return toast('请先选择一个已核验确认', 'err')
  const conf = S.confirmations[confId]
  const title = $('bagCaseTitle').value.trim()
  const body = { bagId: $('bagId').value.trim() || undefined, confirmationId: confId }
  if (title) {
    body.case = {
      id: 'CASE-' + (body.bagId || 'AUTO') + '-01',
      station: 'window-2', title,
      requires: conf.targets.map((t) => ({ docId: conf.document.docId, revision: conf.document.revision, block: t.block })),
      confirmationIds: [confId],
    }
  }
  try {
    const r = await api('/api/bags/seal', { method: 'POST', body })
    $('sealResult').innerHTML = `<div class="rec" style="margin-top:10px"><span class="badge ok">袋 ${esc(r.bundle.id)} 已封存</span>
      <div class="small muted" style="margin-top:6px">${r.bundle.packages.map((p) => `${p.kind}/${p.id}`).join('，')}</div></div>`
    $('bagId').value = ''
    await refresh()
    switchTab('bags')
    toast(`袋 ${r.bundle.id} 已封存并写入 bags 目录`, 'ok')
  } catch (e) { toast('封袋失败：' + e.message + (e.details?.reasons ? '（' + e.details.reasons.join('；') + '）' : ''), 'err') }
})
$('btnSealNotice').addEventListener('click', () => withToast('封存说明袋', async () => {
  await api('/api/bags/seal', {
    method: 'POST',
    body: {
      bagId: $('noticeBagId').value.trim(),
      items: [{ kind: 'notice', id: $('noticeId').value.trim(), title: $('noticeTitle').value.trim(), body: $('noticeBody').value, pending: [] }],
    },
  })
  await refresh()
}))

// 袋列表事件委托：投递 / 导入
$('bagList').addEventListener('click', async (e) => {
  const deliverId = e.target.dataset.deliver
  const importId = e.target.dataset.importFile
  if (deliverId) await deliverBag(deliverId)
  if (importId) pickBagFile(importId)
})

async function deliverBag(bagId) {
  try {
    const r = await api(`/api/bags/${encodeURIComponent(bagId)}`)
    const bundle = r.bundle
    toast(`开始把袋 ${bagId} 的 ${bundle.packages.length} 个包按“交接→笔迹→原文→实显”顺序投递到窗口二…`)
    const order = { handoff: 0, pen: 1, notice: 2, text: 3, display: 4 }
    const pkgs = [...bundle.packages].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
    for (const p of pkgs) {
      const res = await fetch('/api/inbox/package', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ envelope: p, station: 'window-2', arrivalAt: `UI 模拟到达 ${new Date().toLocaleTimeString()}` }),
      }).then((x) => x.json().then((d) => ({ status: x.status, d })))
      if (res.status !== 200) toast(`包 ${p.kind}/${p.id} 被拒：${res.d?.error?.message}`, 'err')
      await new Promise((r) => setTimeout(r, 180))
    }
    toast(`袋 ${bagId} 投递完成，可到“⑤ 跨站核验”选择窗口二查询`, 'ok')
    await refresh()
    switchTab('query')
    $('queryStation').value = 'window-2'
    runQuery()
  } catch (e) { toast('投递失败：' + e.message, 'err') }
}

function pickBagFile(bagId) {
  const inp = document.createElement('input')
  inp.type = 'file'
  inp.accept = '.json,application/json'
  inp.onchange = async () => {
    const f = inp.files[0]
    if (!f) return
    const bundle = JSON.parse(await f.text())
    try {
      const r = await api('/api/inbox/bundle', { method: 'POST', body: { bundle, station: 'window-2' } })
      toast(`袋文件导入窗口二：收件 ${r.received} 包（来源袋 ${bagId || bundle.id}）`, 'ok')
      await refresh()
    } catch (e) { toast('袋文件校验/导入失败：' + e.message, 'err') }
  }
  inp.click()
}

$('btnQuery').addEventListener('click', runQuery)
$('queryStation').addEventListener('change', () => { lastReportStation = $('queryStation').value })
async function runQuery() {
  const station = $('queryStation').value
  try {
    const r = await api('/api/query', { method: 'POST', body: { station } })
    renderReport(r.report)
    await refresh()
  } catch (e) { toast('查询失败：' + e.message, 'err') }
}

$('caseList').addEventListener('click', async (e) => {
  const rel = e.target.dataset.release
  const done = e.target.dataset.complete
  if (rel) {
    try {
      await api(`/api/cases/${encodeURIComponent(rel)}/release`, { method: 'POST', body: { station: e.target.dataset.station || 'window-2' } })
      toast(`案件 ${rel} 核验门禁通过，已放行`, 'ok')
      await refresh()
      if ($('tab-query').classList.contains('active')) runQuery()
    } catch (err) {
      toast(`放行被拦截：${err.message}`, 'err')
      await refresh()
    }
  }
  if (done) {
    try { await api(`/api/cases/${encodeURIComponent(done)}/complete`, { method: 'POST', body: {} }); toast(`案件 ${done} 已办结`, 'ok'); await refresh() }
    catch (err) { toast('办结失败：' + err.message, 'err') }
  }
})

$('btnNewCase').addEventListener('click', async () => {
  const title = prompt('案件标题（例如：窗口二实物交付）')
  if (!title) return
  const doc = Object.values(S.texts).sort().at(-1)
  try {
    await api('/api/cases', { method: 'POST', body: { station: $('queryStation').value, title, requires: doc ? [{ docId: doc.docId, revision: doc.revision, block: 'receipt' }] : [] } })
    toast('案件已创建', 'ok')
    await refresh()
  } catch (e) { toast('创建失败：' + e.message, 'err') }
})

refresh()
setInterval(() => { if (!document.hidden) refresh() }, 15000)
if (location.hash) {
  const name = location.hash.slice(1)
  if (document.querySelector(`.tabs button[data-tab="${name}"]`)) switchTab(name)
}
