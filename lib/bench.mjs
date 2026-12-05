// 办件台架核心：一个 Bench 实例代表一个窗口侧的本地台架（含设备、原文、
// 签批栏、实显记录、笔迹接触、确认、离线袋、案件与查询审计）。
// 演练中窗口一与窗口二各起一个实例（各自独立 home），只通过离线袋包交接。
import { mkdir, writeFile, rename, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { sha256Bytes, bytesToBase64, base64ToBytes } from './digest.mjs'
import {
  groupPenFrames,
  framesToJsonl,
  scanTextLines,
  bindClauseToLine,
  autoLayoutColumns,
} from './layout.mjs'
import {
  makePackage,
  jsonPackage,
  penPackage,
  sealBag as buildSealedBag,
  verifyBagBundle,
  verifyPackage,
  packageContentBytes,
} from './bags.mjs'
import { evaluateConfirmation, buildStationReport } from './verify.mjs'

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

const nowIso = () => new Date().toISOString()
const shortRand = () => Math.random().toString(36).slice(2, 8)

function freshState(station) {
  return {
    format: 'signing-bench/1',
    station,
    createdAt: nowIso(),
    counters: { confirmation: 0, case: 0, bag: 0, ack: 0, query: 0, display: 0 },
    panels: {},
    texts: {},
    columns: {},
    displays: {},
    contacts: {},
    confirmations: {},
    bags: {},
    inbox: {},
    notices: {},
    cases: {},
    handoffs: [],
    acks: [],
    queries: [],
    events: [],
    travelPlan: [],
  }
}

export async function createBench(options = {}) {
  const { home = null, station = 'window-1', memory = false } = options
  let state = freshState(station)

  if (home && !memory) {
    await mkdir(home, { recursive: true })
    const statePath = path.join(home, 'state.json')
    try {
      const raw = await readFile(statePath, 'utf8')
      const loaded = JSON.parse(raw)
      state = { ...freshState(station), ...loaded, station }
    } catch {
      // 首次启动：无状态文件
    }
  }

  let saveChain = Promise.resolve()
  let saveCounter = 0
  function save() {
    if (!home || memory) return Promise.resolve()
    saveChain = saveChain.then(async () => {
      await mkdir(home, { recursive: true })
      await mkdir(path.join(home, 'bags'), { recursive: true })
      const tmp = path.join(home, `state.json.${process.pid}.${++saveCounter}.tmp`)
      await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8')
      await rename(tmp, path.join(home, 'state.json'))
    }).catch((err) => {
      // 持久化失败不应使内存台架中断；记录到事件流与 stderr。
      console.error('[bench] 状态保存失败：', err?.message || err)
    })
    return saveChain
  }

  function event(type, detail = {}) {
    state.events.push({ at: nowIso(), type, detail })
    if (state.events.length > 1000) state.events.splice(0, state.events.length - 1000)
  }

  // ---------- 基础查询 ----------
  function snapshot() {
    return JSON.parse(JSON.stringify(state))
  }

  function getPanel(panelId) {
    const p = state.panels[panelId]
    if (!p) throw new ApiError(404, 'panel-not-found', `设备面板不存在：${panelId}`)
    return p
  }

  // 某站点可见的记录视图：本台架所属站点可见全部；模拟的另一站点只见经收件包物化的记录。
  function viewFor(stationId) {
    const homeStation = state.station
    const visible = (rec) => stationId === homeStation || !rec || rec.arrivedStation === stationId || rec.station === stationId
    const filterMap = (map) => Object.fromEntries(Object.entries(map).filter(([, r]) => visible(r)))
    return {
      texts: new Map(Object.entries(filterMap(state.texts))),
      displays: new Map(Object.entries(filterMap(state.displays))),
      contacts: new Map(Object.entries(filterMap(state.contacts))),
      columns: new Map(Object.entries(filterMap(state.columns))),
      confirmations: filterMap(state.confirmations),
      notices: filterMap(state.notices),
    }
  }

  // ---------- 设备面板 ----------
  function registerPanel(input) {
    const id = String(input.id)
    const existing = state.panels[id] || {}
    const panel = {
      id,
      attestation: input.attestation || existing.attestation || 'none', // none | visible
      size: input.size || existing.size || [1920, 1080],
      penRange: input.penRange || existing.penRange || [0, 16383],
      scale: input.scale ?? existing.scale ?? 1,
      offset: input.offset || existing.offset || [0, 0],
      label: input.label || existing.label || id,
    }
    if (!['none', 'visible'].includes(panel.attestation)) {
      throw new ApiError(400, 'bad-attestation', 'attestation 只能是 none 或 visible')
    }
    state.panels[id] = panel
    event('panel-registered', { id, attestation: panel.attestation })
    return panel
  }

  // ---------- 原文 ----------
  function putTextRecord({ docId, revision, name, bytes, source = 'manual', id }) {
    const sha256 = sha256Bytes(bytes)
    const text = bytes.toString('utf8')
    const textId = id || `T-${docId}-${revision}`
    const old = state.texts[textId]
    if (old && old.sha256 !== sha256) {
      throw new ApiError(409, 'revision-conflict', `同一 ${docId} r${revision} 已存在且字节摘要不同；修订版本不可覆盖`, {
        existing: old.sha256,
        incoming: sha256,
      })
    }
    const rec = {
      kind: 'text',
      id: textId,
      docId: String(docId),
      revision: Number(revision),
      name: name || `${docId}-r${revision}.txt`,
      sha256,
      byteLength: bytes.length,
      text,
      bytesBase64: bytesToBase64(bytes),
      source,
      createdAt: nowIso(),
    }
    state.texts[textId] = rec
    return rec
  }

  async function loadDocument(input) {
    const docId = String(input.docId || input.id || `DOC-${shortRand()}`)
    const revision = Number(input.revision || 1)
    let bytes
    if (input.contentBase64) bytes = base64ToBytes(input.contentBase64)
    else if (typeof input.text === 'string') bytes = Buffer.from(input.text, 'utf8')
    else throw new ApiError(400, 'bad-document', '需要 text 或 contentBase64')
    const name = input.name || `${docId}-r${revision}.txt`
    const textRec = putTextRecord({ docId, revision, name, bytes, source: 'upload' })

    // 签批栏是独立记录：显式清单优先；否则按文本行确定性自动排版。
    let columns = input.columns
    let page = input.page || null
    if (!Array.isArray(columns) || columns.length === 0) {
      const laid = autoLayoutColumns(textRec.text, { revision })
      columns = laid.columns
      page = laid.page
    }
    const lines = scanTextLines(textRec.text)
    const colRecords = []
    for (const c of columns) {
      const block = String(c.block)
      const revList = Array.isArray(c.rev) ? c.rev : [revision]
      const bounds = c.bounds || [80, 180, 640, 150]
      const line = c.lineText
        ? lines.find((l) => l.text === c.lineText) || lines[c.lineIndex]
        : bindClauseToLine({ block, lineIndex: c.lineIndex }, lines)
      for (const rev of revList) {
        const key = `${docId}@${rev}#${block}`
        const col = {
          kind: 'column',
          key,
          docId,
          revision: Number(rev),
          block,
          label: c.label || (line ? line.text : block),
          bounds: bounds.map(Number),
          scope: c.scope || (c.independent ? 'independent' : 'condition'),
          required: c.required ?? c.scope !== 'independent',
          independent: c.scope === 'independent' || !!c.independent,
          clauseText: line ? line.text : c.clauseText || '',
          lineIndex: line ? line.index : c.lineIndex ?? null,
          source: c.auto ? 'auto-layout' : 'manifest',
          pageSign: null,
        }
        state.columns[key] = col
        colRecords.push(col)
      }
    }
    if (input.pageSign) {
      const key = `${docId}@${revision}#__pageSign`
      state.columns[key] = {
        kind: 'column', key, docId, revision, block: '__pageSign',
        label: '整页签批区', bounds: input.pageSign.map(Number), scope: 'page-sign', required: false,
        independent: false, clauseText: '', lineIndex: null, source: 'manifest',
      }
    }
    if (home) {
      await mkdir(path.join(home, 'blobs'), { recursive: true })
      await writeFile(path.join(home, 'blobs', `${textRec.sha256}.txt`), bytes)
    }
    event('document-loaded', { docId, revision, sha256: textRec.sha256, columns: colRecords.length })
    await save()
    return { text: publicText(textRec), columns: colRecords, page: page || { width: 820, height: 760 } }
  }

  // ---------- 设备资料导入（data/inputs.json + assets 字节） ----------
  async function ingestMaterials({ materialsPath, assetsDir }) {
    const raw = await readFile(materialsPath, 'utf8')
    const d = JSON.parse(raw)
    const calByPanel = {}
    const sizeByPanel = {}
    for (const p of d.panels || []) {
      const cal = (d.coordinates || []).find((c) => c.panel === p.id) || {}
      registerPanel({
        id: p.id,
        attestation: p.attestation,
        size: p.size,
        penRange: cal.penRange || [0, 16383],
        scale: cal.scale ?? 1,
        offset: cal.offset || [0, 0],
        label: p.attestation === 'visible' ? '新版实显签批板' : '旧版共享显示签批板',
      })
      calByPanel[p.id] = state.panels[p.id]
      sizeByPanel[p.id] = p.size
    }
    const docByKey = {}
    for (const doc of d.documents || []) {
      const bytes = await readFile(path.join(assetsDir, doc.file))
      const actual = sha256Bytes(bytes)
      if (actual !== doc.sha256) {
        throw new ApiError(409, 'material-hash-mismatch', `资料文件 ${doc.file} 摘要与 inputs.json 不符`, { expected: doc.sha256, actual })
      }
      const rec = putTextRecord({
        docId: doc.id, revision: doc.revision, name: doc.file, bytes, source: 'materials',
        id: `T-${doc.id}-${doc.revision}`,
      })
      docByKey[`${doc.id}@${doc.revision}`] = rec
    }
    for (const cl of d.clauses || []) {
      for (const rev of cl.rev || []) {
        const textRec = docByKey[`${'F33'}@${rev}`] || Object.values(state.texts).find((t) => t.revision === rev)
        const lines = textRec ? scanTextLines(textRec.text) : []
        const line = bindClauseToLine(cl, lines)
        const key = `F33@${rev}#${cl.block}`
        state.columns[key] = {
          kind: 'column', key, docId: 'F33', revision: rev, block: cl.block,
          label: cl.block === 'receipt' ? '收到器材确认栏' : '归还条件签批栏',
          bounds: cl.bounds,
          scope: cl.scope || 'condition',
          required: cl.scope !== 'independent',
          independent: cl.scope === 'independent',
          clauseText: line ? line.text : '',
          lineIndex: line ? line.index : null,
          source: 'materials',
        }
      }
    }
    for (const dp of d.display || []) {
      const doc = (d.documents || []).find((x) => x.revision === dp.revision)
      const id = dp.id || `${dp.panel}-${dp.at}`
      state.displays[id] = {
        kind: 'display',
        id,
        panel: dp.panel,
        at: dp.at,
        mode: dp.kind, // observed | sent | confirmed
        document: { docId: doc?.id || 'F33', revision: dp.revision, sha256: doc?.sha256 || null },
        session: dp.session || null,
        viewport: dp.viewport,
        zoom: 1,
        scroll: [0, 0],
        cssViewport: null,
        blocks: [],
        source: 'materials',
      }
    }
    const frames = d.pen || []
    const contacts = groupPenFrames(frames, { calibrations: calByPanel, panelSizes: sizeByPanel })
    for (const c of contacts) state.contacts[c.key] = c
    state.handoffs = (d.handoff || []).map((h) => ({ ...h, id: `HO-${h.at}-${h.document}-${h.block}` }))
    state.travelPlan = d.bagTravel || []
    event('materials-ingested', {
      panels: (d.panels || []).length,
      texts: (d.documents || []).length,
      columns: Object.keys(state.columns).length,
      displays: (d.display || []).length,
      contacts: contacts.length,
    })
    await save()
    return {
      panels: Object.keys(state.panels),
      texts: Object.keys(state.texts),
      columns: Object.keys(state.columns),
      displays: Object.keys(state.displays),
      contacts: contacts.map((c) => ({ key: c.key, status: c.status, frameCount: c.frameCount })),
      handoffs: state.handoffs,
      travelPlan: state.travelPlan,
    }
  }

  // ---------- 显示证据 ----------
  function recordDisplay(input) {
    const panel = getPanel(input.panelId || input.panel)
    const at = Number(input.at ?? Date.now())
    let mode = input.kind || input.mode
    if (!mode) mode = panel.attestation === 'visible' ? 'confirmed' : 'observed'
    if (mode === 'confirmed' && panel.attestation !== 'visible') {
      throw new ApiError(400, 'display-attestation-denied', `面板 ${panel.id} 是旧板（attestation=none），不能自报 confirmed；请用 observed 现场见证或改用新板`)
    }
    if (!['sent', 'observed', 'confirmed'].includes(mode)) {
      throw new ApiError(400, 'bad-display-kind', `未知显示类型：${mode}`)
    }
    const docRef = input.document || {}
    let sha = docRef.sha256 || null
    if (!sha && docRef.docId && docRef.revision != null) {
      const t = state.texts[`T-${docRef.docId}-${docRef.revision}`]
      if (t) sha = t.sha256
    }
    const id = input.id || `D-${panel.id}-${at}-${shortRand()}`
    if (state.displays[id]) throw new ApiError(409, 'display-exists', `显示记录 id 已存在：${id}`)
    const rec = {
      kind: 'display',
      id,
      panel: panel.id,
      at,
      mode,
      document: { docId: String(docRef.docId || 'UNKNOWN'), revision: Number(docRef.revision ?? 1), sha256: sha },
      session: input.session || (mode === 'confirmed' ? `SES-${panel.id}-${at}` : null),
      viewport: input.viewport ? input.viewport.map(Number) : null,
      zoom: Number(input.zoom ?? 1),
      scroll: Array.isArray(input.scroll) ? input.scroll.map(Number) : [0, 0],
      cssViewport: Array.isArray(input.cssViewport) ? input.cssViewport.map(Number) : null,
      blocks: input.blocks || [],
      witness: input.witness || (mode === 'confirmed' ? 'device' : 'observer'),
      note: input.note || '',
      screenshot: null,
      source: input.source || 'live',
      createdAt: nowIso(),
    }
    if (input.screenshot?.contentBase64) {
      const bytes = base64ToBytes(input.screenshot.contentBase64)
      rec.screenshot = {
        mediaType: input.screenshot.mediaType || 'image/png',
        sha256: sha256Bytes(bytes),
        byteLength: bytes.length,
        contentBase64: input.screenshot.contentBase64,
      }
    }
    state.displays[id] = rec
    state.counters.display += 1
    event('display-recorded', { id, panel: panel.id, mode, revision: rec.document.revision, session: rec.session })
    return rec
  }

  // 电脑向板发送页面（只产生 sent 记录——电脑只能证明发过）。
  function sendDisplay(input) {
    const panel = getPanel(input.panelId || input.panel)
    const textRec = state.texts[`T-${input.docId}-${input.revision}`]
    if (!textRec) throw new ApiError(404, 'text-not-found', `原文不存在：${input.docId} r${input.revision}，请先加载`)
    const at = Number(input.at ?? Date.now())
    return recordDisplay({
      id: input.id || `${panel.id}-${at}`,
      panelId: panel.id,
      at,
      kind: 'sent',
      document: { docId: input.docId, revision: input.revision, sha256: textRec.sha256 },
      viewport: input.viewport || [0, 0, 800, 610],
      zoom: input.zoom ?? 1,
      scroll: input.scroll || [0, 0],
      note: input.note || '电脑共享显示链路发送页面（仅发送事实）',
      source: 'send',
    })
  }

  // ---------- 笔迹 ----------
  function parseFramesInput(input) {
    if (typeof input.jsonl === 'string') {
      return input.jsonl.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l))
    }
    if (Array.isArray(input.frames)) return input.frames
    throw new ApiError(400, 'bad-pen', '需要 jsonl 字符串或 frames 数组')
  }

  function upsertContactFromFrames({ panelId, boot, stroke, frames, at }) {
    const panel = getPanel(panelId)
    const cal = { penRange: panel.penRange, scale: panel.scale, offset: panel.offset }
    const panelSize = panel.size
    const incoming = groupPenFrames(frames, { calibrations: { [panel.id]: cal }, panelSizes: { [panel.id]: panelSize } })
    if (!incoming.length) throw new ApiError(400, 'pen-empty', '笔迹帧为空')
    const results = []
    for (const inc of incoming) {
      const key = inc.key
      const existing = state.contacts[key]
      if (existing) {
        // 同一接触（同 panel+boot+stroke）的重传/续帧：按 seq 幂等合并；
        // 不同 boot 得到不同 key，绝不会走到这里——重连半笔不会并入旧接触。
        const merged = new Map()
        for (const f of existing.frames) merged.set(`${f.seq}`, f)
        let dedup = 0
        for (const f of inc.frames) {
          const prev = merged.get(`${f.seq}`)
          if (prev && JSON.stringify(prev.point) === JSON.stringify(f.point) && prev.phase === f.phase) {
            dedup += 1
            continue
          }
          merged.set(`${f.seq}`, f)
        }
        const unionFrames = [...merged.values()]
        const regrouped = groupPenFrames(unionFrames, { calibrations: { [panel.id]: cal }, panelSizes: { [panel.id]: panelSize } })[0]
        const before = existing.frameCount
        Object.assign(existing, regrouped)
        existing.duplicateFrames = (existing.duplicateFrames || 0) + dedup
        existing.mergedFrom = existing.mergedFrom || []
        if (before !== existing.frameCount) existing.lastMergedAt = nowIso()
        results.push({ contact: existing, dedupedFrames: dedup, merged: true })
      } else {
        state.contacts[key] = inc
        results.push({ contact: inc, dedupedFrames: inc.duplicateFrames || 0, merged: false })
      }
    }
    event('pen-ingested', { panel: panel.id, boot, stroke, contacts: results.map((r) => ({ key: r.contact.key, status: r.contact.status, frames: r.contact.frameCount })) })
    return results
  }

  function ingestPen(input) {
    const frames = parseFramesInput(input)
    const results = upsertContactFromFrames({
      panelId: input.panelId || input.panel,
      boot: input.boot || frames[0]?.boot,
      stroke: input.stroke || frames[0]?.stroke,
      frames,
      at: input.at,
    })
    save()
    return results.length === 1 ? results[0] : results
  }

  // 设备一次提交：实显报告（新板）+ 若干笔序接触 + 确认意图，一次成型但记录仍各自独立。
  async function deviceSubmit(input) {
    let display = null
    if (input.display) {
      display = recordDisplay({ ...input.display, panelId: input.panelId || input.display.panelId || input.panel })
    }
    const contactResults = []
    for (const s of input.strokes || []) {
      const frames = s.frames || (s.jsonl ? parseFramesInput(s) : null)
      const r = upsertContactFromFrames({
        panelId: input.panelId || s.panelId,
        boot: s.boot,
        stroke: s.stroke,
        frames,
      })
      contactResults.push(...r)
    }
    let confirmation = null
    let evaluation = null
    if (input.intent) {
      const keys = contactResults.map((r) => r.contact.key)
      confirmation = createConfirmation({
        id: input.intent.id,
        granularity: input.intent.granularity || 'column',
        document: input.document || display?.document,
        targets: input.intent.targets || (input.intent.block ? [{ block: input.intent.block }] : []),
        contactKeys: input.intent.contactKeys || keys,
        displayId: display?.id || input.intent.displayId,
        signRegion: input.intent.signRegion,
        originStation: state.station,
        note: input.intent.note || '设备一次提交',
      })
      evaluation = confirmation.evaluation
    }
    await save()
    return { display, contacts: contactResults.map((r) => r.contact), confirmation, evaluation }
  }

  // ---------- 确认 ----------
  function createConfirmation(input) {
    const doc = input.document || {}
    if (!doc.docId || doc.revision == null) throw new ApiError(400, 'bad-confirmation', '确认必须指定 document.docId/revision')
    const targets = input.targets || (input.block ? [{ block: input.block }] : [])
    if (!targets.length) throw new ApiError(400, 'bad-confirmation', '确认必须指定签批栏 targets（至少一条条件）')
    const id = input.id || `C-${doc.docId}-r${doc.revision}-${(input.granularity === 'page' ? 'page' : targets.map((t) => t.block || t).join('+'))}-${state.counters.confirmation + 1}`
    if (state.confirmations[id]) throw new ApiError(409, 'confirmation-exists', `确认 id 已存在：${id}`)
    state.counters.confirmation += 1
    const conf = {
      id,
      kind: 'confirmation',
      originStation: input.originStation || state.station,
      granularity: input.granularity || 'column', // column=一处勾选只对一条条件；page=整页签批
      document: { docId: String(doc.docId), revision: Number(doc.revision), sha256: doc.sha256 || null },
      textId: input.textId || `T-${doc.docId}-${doc.revision}`,
      targets: targets.map((t) => (typeof t === 'string' ? { block: t } : { block: t.block, revision: t.revision })),
      contactKeys: input.contactKeys || [],
      displayId: input.displayId || null,
      signRegion: input.signRegion || null,
      note: input.note || '',
      createdAt: nowIso(),
    }
    const view = viewFor(state.station)
    conf.evaluation = evaluateConfirmation(conf, view)
    conf.status = conf.evaluation.valid ? 'verified-candidate' : 'invalid'
    state.confirmations[id] = conf
    event('confirmation-created', { id, valid: conf.evaluation.valid, errors: conf.evaluation.errors.length })
    save()
    return conf
  }

  // ---------- 离线袋 ----------
  async function sealBag(input) {
    const bagId = String(input.bagId || `B${++state.counters.bag}`)
    if (state.bags[bagId]) throw new ApiError(409, 'bag-sealed', `袋 ${bagId} 已封存；袋不可变，追加内容请另封新袋`)
    const packages = []
    const add = (p) => {
      p.bag = bagId
      packages.push(p)
    }
    if (input.confirmationId) {
      const conf = state.confirmations[input.confirmationId]
      if (!conf) throw new ApiError(404, 'confirmation-not-found', `确认不存在：${input.confirmationId}`)
      const ev = conf.evaluation || evaluateConfirmation(conf, viewFor(state.station))
      if (!ev.valid && input.force !== true) {
        throw new ApiError(409, 'confirmation-not-verified', `确认 ${conf.id} 未通过核验，不能封袋交接`, { errors: ev.errors })
      }
      // 原文包（真实字节）
      const textRec = state.texts[conf.textId] || Object.values(state.texts).find((t) => t.docId === conf.document.docId && t.revision === conf.document.revision)
      if (textRec) {
        add(makePackage({
          bag: bagId, kind: 'text', id: textRec.id,
          contentBytes: Buffer.from(textRec.bytesBase64, 'base64'),
          mediaType: 'text/plain',
          meta: { textId: textRec.id, docId: textRec.docId, revision: textRec.revision, name: textRec.name },
        }))
      }
      // 实显包
      if (conf.displayId && state.displays[conf.displayId]) {
        add(jsonPackage({ bag: bagId, kind: 'display', id: conf.displayId, record: state.displays[conf.displayId] }))
      }
      // 笔迹节包（每接触一个，内容为完整 JSONL）
      for (const key of conf.contactKeys || []) {
        const c = state.contacts[key]
        if (!c) continue
        add(penPackage({ bag: bagId, id: `${c.boot}-${c.stroke}`, jsonl: framesToJsonl(c.frames) }))
        packages[packages.length - 1].meta = {
          contactKey: c.key, panel: c.panel, boot: c.boot, stroke: c.stroke,
          calibration: state.panels[c.panel] ? { penRange: state.panels[c.panel].penRange, scale: state.panels[c.panel].scale, offset: state.panels[c.panel].offset } : null,
          panelSize: state.panels[c.panel]?.size || null,
        }
      }
      // 交接包：确认意图 + 签批栏独立记录 + 业务案件要求
      const colRecords = conf.targets.map((t) => state.columns[`${conf.document.docId}@${t.revision ?? conf.document.revision}#${t.block}`]).filter(Boolean)
      add(jsonPackage({
        bag: bagId, kind: 'handoff', id: `HANDOFF-${conf.id}`,
        record: {
          handoffId: `HO-${bagId}-${conf.id}`,
          fromStation: state.station,
          toStation: input.toStation || 'window-2',
          at: nowIso(),
          confirmation: conf,
          columns: colRecords,
          case: input.case || null,
          note: input.note || '办事员将实际取得的确认交给下一窗口',
        },
      }))
    }
    for (const item of input.items || []) {
      if (item.kind === 'notice') {
        const rec = { id: item.id, kind: 'notice', bag: bagId, title: item.title || item.id, summary: item.summary || '', body: item.body || '', pending: item.pending || [], at: item.at || nowIso() }
        state.notices[item.id] = rec
        add(jsonPackage({ bag: bagId, kind: 'notice', id: item.id, record: rec }))
      } else if (item.kind === 'text' && item.textId) {
        const t = state.texts[item.textId]
        add(makePackage({ bag: bagId, kind: 'text', id: t.id, contentBytes: Buffer.from(t.bytesBase64, 'base64'), meta: { textId: t.id, docId: t.docId, revision: t.revision, name: t.name } }))
      } else if (item.kind === 'display' && item.displayId) {
        add(jsonPackage({ bag: bagId, kind: 'display', id: item.displayId, record: state.displays[item.displayId] }))
      } else if (item.kind === 'pen' && item.contactKey) {
        const c = state.contacts[item.contactKey]
        add(penPackage({ bag: bagId, id: `${c.boot}-${c.stroke}`, jsonl: framesToJsonl(c.frames) }))
      } else if (item.kind === 'handoff') {
        add(jsonPackage({ bag: bagId, kind: 'handoff', id: item.id || `HANDOFF-${shortRand()}`, record: item.record }))
      }
    }
    if (!packages.length) throw new ApiError(400, 'empty-bag', '袋内没有任何包')
    const bundle = buildSealedBag({ id: bagId, packages, sealedAt: nowIso(), note: input.note || '' })
    state.bags[bagId] = bundle
    if (home) {
      await mkdir(path.join(home, 'bags'), { recursive: true })
      await writeFile(path.join(home, 'bags', `${bagId}.bag.json`), JSON.stringify(bundle, null, 2), 'utf8')
    }
    event('bag-sealed', { bag: bagId, packages: packages.map((p) => `${p.kind}:${p.id}`) })
    await save()
    return bundle
  }

  // 收件端：接收单个包（模拟断链恢复后的分段到达，顺序可乱）。
  function receivePackage(envelope, opts = {}) {
    const stationId = opts.station || state.station
    const arrivedAt = opts.arrivalAt ?? nowIso()
    if (!envelope || !envelope.bag || !envelope.kind || !envelope.id || !envelope.digest) {
      throw new ApiError(400, 'bad-package', '包必须包含 bag/kind/id/digest')
    }
    if (!verifyPackage(envelope)) {
      throw new ApiError(400, 'package-digest-mismatch', `包 ${envelope.bag}/${envelope.kind}/${envelope.id} 摘要校验失败：内容可能被改动或传输损坏`)
    }
    const inboxKey = `${envelope.bag}/${envelope.kind}/${envelope.id}`
    if (state.inbox[inboxKey]) {
      return { duplicate: true, key: inboxKey, receivedAt: state.inbox[inboxKey].arrivedAt }
    }
    state.inbox[inboxKey] = { pkg: envelope, arrivedAt, station: stationId }
    const materialized = materializePackage(envelope, stationId)
    event('package-received', { key: inboxKey, station: stationId, arrivedAt })
    save()
    return { duplicate: false, key: inboxKey, arrivedAt, materialized }
  }

  function materializePackage(pkg, stationId) {
    const tag = (rec) => ({ ...rec, arrivedStation: stationId })
    if (pkg.kind === 'text') {
      const bytes = packageContentBytes(pkg)
      const meta = pkg.meta || {}
      const rec = putTextRecord({
        docId: meta.docId || pkg.id.split('-')[1] || 'UNKNOWN',
        revision: meta.revision ?? 1,
        name: meta.name || pkg.id,
        bytes,
        source: `bag:${pkg.bag}`,
        id: meta.textId || pkg.id,
      })
      state.texts[rec.id] = tag(rec)
      return { textId: rec.id }
    }
    if (pkg.kind === 'display') {
      const rec = JSON.parse(packageContentBytes(pkg).toString('utf8'))
      state.displays[rec.id] = tag(rec)
      return { displayId: rec.id }
    }
    if (pkg.kind === 'pen') {
      const jsonl = packageContentBytes(pkg).toString('utf8')
      const frames = jsonl.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l))
      const meta = pkg.meta || {}
      const cal = meta.calibration || { penRange: [0, 16383], scale: 1, offset: [0, 0] }
      const panelSize = meta.panelSize || [1920, 1080]
      const contacts = groupPenFrames(frames, { calibrations: { [frames[0]?.panel]: cal }, panelSizes: { [frames[0]?.panel]: panelSize } })
      for (const c of contacts) state.contacts[c.key] = tag(c)
      return { contacts: contacts.map((c) => c.key) }
    }
    if (pkg.kind === 'notice') {
      const rec = JSON.parse(packageContentBytes(pkg).toString('utf8'))
      state.notices[rec.id] = tag(rec)
      return { noticeId: rec.id }
    }
    if (pkg.kind === 'handoff') {
      const payload = JSON.parse(packageContentBytes(pkg).toString('utf8'))
      if (payload.confirmation) {
        state.confirmations[payload.confirmation.id] = tag({ ...payload.confirmation, arrivedViaBag: pkg.bag })
      }
      for (const c of payload.columns || []) state.columns[c.key] = tag(c)
      if (payload.case) {
        state.cases[payload.case.id] = tag({
          ...payload.case,
          arrivedViaBag: pkg.bag,
          state: payload.case.state || 'waiting',
          history: payload.case.history || [{ at: nowIso(), event: 'received-via-bag', bag: pkg.bag }],
        })
      }
      state.handoffs.push({ id: pkg.id, bag: pkg.bag, from: payload.fromStation, to: payload.toStation, at: payload.at, arrivedAt: nowIso() })
      return { confirmationId: payload.confirmation?.id, caseId: payload.case?.id }
    }
    return {}
  }

  function receiveBundle(bundle, opts = {}) {
    const check = verifyBagBundle(bundle)
    if (!check.ok) throw new ApiError(400, 'bag-invalid', '离线袋校验失败', check.problems)
    const results = []
    for (const pkg of bundle.packages || []) results.push(receivePackage(pkg, opts))
    return { received: results.length, results }
  }

  // ---------- 案件与放行门禁 ----------
  function createCase(input) {
    const id = input.id || `CASE-${String(++state.counters.case).padStart(3, '0')}`
    if (state.cases[id]) throw new ApiError(409, 'case-exists', `案件已存在：${id}`)
    const c = {
      id,
      kind: 'case',
      station: input.station || state.station,
      title: input.title || id,
      task: input.task || '',
      requires: input.requires || [],
      confirmationIds: input.confirmationIds || [],
      state: 'waiting', // waiting | released | completed
      history: [{ at: nowIso(), event: 'created', note: input.note || '' }],
      createdAt: nowIso(),
    }
    state.cases[id] = c
    event('case-created', { id, station: c.station })
    save()
    return c
  }

  function releaseCase(caseId, stationId) {
    const c = state.cases[caseId]
    if (!c) throw new ApiError(404, 'case-not-found', `案件不存在：${caseId}`)
    c.history ||= []
    if (c.state === 'completed') return { case: c, report: null, note: '案件已办结' }
    const station = stationId || c.station || state.station
    const view = viewFor(station)
    const evaluated = (c.confirmationIds || []).map((id) => {
      const conf = state.confirmations[id]
      if (!conf) return { id, missing: true }
      return { id, evaluation: evaluateConfirmation(conf, view) }
    })
    const blocked = evaluated.filter((e) => e.missing || !e.evaluation.valid)
    if (blocked.length) {
      const reasons = blocked.flatMap((e) => e.missing ? [`确认 ${e.id} 尚未到达本站`] : e.evaluation.errors.map((x) => `${e.id}: ${x.detail}`))
      c.history.push({ at: nowIso(), event: 'release-denied', reasons })
      save()
      throw new ApiError(409, 'case-gate-blocked', `案件 ${caseId} 的确认尚未经实际收件核验，不能释放`, { reasons })
    }
    c.state = 'released'
    c.releasedAt = nowIso()
    c.history.push({ at: nowIso(), event: 'released', station })
    event('case-released', { id: caseId, station })
    save()
    return { case: c, evaluations: evaluated.map((e) => ({ id: e.id, valid: e.evaluation.valid, scope: e.evaluation.scope })) }
  }

  function completeCase(caseId) {
    const c = state.cases[caseId]
    if (!c) throw new ApiError(404, 'case-not-found', `案件不存在：${caseId}`)
    c.history ||= []
    if (c.state !== 'released') throw new ApiError(409, 'case-not-released', `案件 ${caseId} 尚未放行，不能办结`)
    c.state = 'completed'
    c.completedAt = nowIso()
    c.history.push({ at: nowIso(), event: 'completed' })
    event('case-completed', { id: caseId })
    save()
    return c
  }

  function addAck(input) {
    const id = `ACK-${String(++state.counters.ack).padStart(3, '0')}`
    const ack = { id, kind: 'ack', bagId: input.bagId, fromStation: input.fromStation || 'window-2', toStation: input.toStation || state.station, note: input.note || '收件回执（仅证明收到袋/包，不证明签批内容）', at: nowIso() }
    state.acks.push(ack)
    event('ack-recorded', { id, bag: input.bagId })
    save()
    return ack
  }

  // ---------- 跨站新请求核验 ----------
  function query(stationId, caseId) {
    const station = stationId || state.station
    const view = viewFor(station)
    const confs = Object.values(view.confirmations)
    let cases = Object.values(state.cases).filter((c) => c.station === station || station === state.station || c.arrivedStation === station)
    if (caseId) cases = cases.filter((c) => c.id === caseId)
    const report = buildStationReport(station, view, {
      confirmations: confs,
      cases,
      notices: Object.values(view.notices),
      acks: state.acks.filter((a) => a.toStation === station || station === state.station),
    })
    state.counters.query += 1
    state.queries.push({
      requestId: report.requestId,
      station,
      caseId: caseId || null,
      at: report.at,
      passable: report.passable.length,
      pending: report.pending.length,
    })
    event('query', { requestId: report.requestId, station, passable: report.passable.length, pending: report.pending.length })
    save()
    return report
  }

  async function reset() {
    state = freshState(state.station)
    if (home) {
      try { await rm(path.join(home, 'state.json')) } catch {}
    }
    return snapshot()
  }

  return {
    home,
    get station() { return state.station },
    state,
    snapshot,
    save,
    registerPanel,
    loadDocument,
    ingestMaterials,
    recordDisplay,
    sendDisplay,
    ingestPen,
    deviceSubmit,
    createConfirmation,
    sealBag,
    receivePackage,
    receiveBundle,
    createCase,
    releaseCase,
    completeCase,
    addAck,
    query,
    reset,
    viewFor,
  }
}

function publicText(t) {
  return { id: t.id, docId: t.docId, revision: t.revision, name: t.name, sha256: t.sha256, byteLength: t.byteLength, text: t.text, source: t.source }
}

// 供脚本直接使用的袋文件读取
export async function readBagFile(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

export { verifyBagBundle }
