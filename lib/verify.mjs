// 证据核验引擎：把“原文 / 实显记录 / 签批栏 / 笔迹接触”四类独立记录
// 按确定性规则交叉核验，给出某一站点当前真正可通行的范围。
// 引擎只接受传入的“该站点实际已收到”的记录视图，因此未收件的证据不可能放行。
import { sha256Bytes } from './digest.mjs'
import { fullyContains, containsPoint, rectFromArray } from './geometry.mjs'
import { contactInsideColumn, scanTextLines } from './layout.mjs'

let querySeq = 0
export function newRequestId() {
  querySeq += 1
  return `Q-${Date.now().toString(36)}-${querySeq.toString(36)}`
}

// 推断一次笔迹接触在采集时对应的显示上下文（同面板、时间上不晚于首帧的最近显示事件）。
// 新板在提交时会显式带 session/displayId；历史资料按时间线推断。
export function inferDisplayContext(contact, displays) {
  const list = [...displays.values()]
    .filter((d) => d.panel === contact.panel)
    .filter((d) => (d.at ?? -Infinity) <= (contact.firstAt ?? Infinity))
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || String(a.id).localeCompare(String(b.id)))
  return list.length ? list[list.length - 1] : null
}

function check(code, ok, detail, level = 'error') {
  return { code, ok, level, detail }
}

// 核验一份确认（签批承诺）。view 中所有 Map 都只包含当前站点实际持有/收到的记录。
export function evaluateConfirmation(conf, view) {
  const checks = []
  const { texts = new Map(), displays = new Map(), contacts = new Map(), columns = new Map() } = view
  const doc = conf.document || {}

  // 1) 原文记录在场且字节摘要一致（确认绑定的是哪些字节，必须可复查）。
  const textId = conf.textId || `T-${doc.docId}-${doc.revision}`
  const textRec = texts.get(textId) || [...texts.values()].find(
    (t) => t.docId === doc.docId && Number(t.revision) === Number(doc.revision),
  )
  if (!textRec) {
    checks.push(check('text-record-missing', false, `本站缺少原文包 ${textId}（${doc.docId} r${doc.revision}）`))
  } else {
    const bytes = Buffer.from(textRec.bytesBase64, 'base64')
    const actualSha = sha256Bytes(bytes)
    const digestOk = actualSha === textRec.sha256 && (!doc.sha256 || actualSha === doc.sha256)
    checks.push(check(
      'text-digest',
      digestOk,
      digestOk
        ? `原文字节 SHA-256 一致（${actualSha.slice(0, 16)}…，${bytes.length} 字节）`
        : `原文摘要不符：实算 ${actualSha}，记录 ${textRec.sha256}，确认引用 ${doc.sha256}`,
    ))
  }

  // 2) 签批栏记录存在，并把栏位绑定到原文中的具体行文本（逐字可引）。
  const targetCols = []
  for (const t of conf.targets || []) {
    const block = typeof t === 'string' ? t : t.block
    const rev = Number(t.revision ?? doc.revision)
    const colKey = `${doc.docId}@${rev}#${block}`
    const col = columns.get(colKey)
    if (!col) {
      checks.push(check('column-missing', false, `签批栏记录缺失：${colKey}`))
      continue
    }
    let exactText = col.clauseText || ''
    if (textRec) {
      const lines = scanTextLines(Buffer.from(textRec.bytesBase64, 'base64').toString('utf8'))
      const line = col.lineIndex != null ? lines[col.lineIndex] : lines.find((l) => l.text.includes(exactText))
      if (line) exactText = line.text
      if (col.clauseText && line && line.text !== col.clauseText) {
        checks.push(check('column-text-binding', false, `栏位 ${block} 的绑定文本与原文字节不一致：“${col.clauseText}” vs “${line.text}”`))
      }
    }
    targetCols.push({ ...col, revision: rev, exactText })
    checks.push(check('column-known', true, `签批栏 ${block}（r${rev}）已登记，区域 [${col.bounds.join(',')}]，绑定文本“${exactText}”`))
  }

  // 3) 实显记录在场，且必须是“实际显示”证据；旧板的 sent 只证明电脑发过页面。
  const display = conf.displayId ? displays.get(conf.displayId) : null
  if (!display) {
    checks.push(check('display-record-missing', false, `本站缺少实显证据包 ${conf.displayId || '(未指定)'}`))
  } else {
    const attested = display.mode === 'confirmed' || display.mode === 'observed'
    checks.push(check(
      'display-kind',
      attested,
      attested
        ? `实显记录 ${display.id} 类型=${display.mode}${display.session ? `，展示会话 ${display.session}` : ''}（面板 ${display.panel}）`
        : `显示记录 ${display.id} 仅为 kind=${display.mode}：只证明发送链路，不能证明板上实际显示了该页`,
    ))
    if (display.document) {
      const docOk = display.document.docId === doc.docId &&
        Number(display.document.revision) === Number(doc.revision) &&
        (!display.document.sha256 || !doc.sha256 || display.document.sha256 === doc.sha256)
      checks.push(check(
        'display-document',
        docOk,
        docOk
          ? `实显页面摘要与确认原文一致（r${display.document.revision} ${String(display.document.sha256 || '').slice(0, 16)}…）`
          : `实显的是 ${display.document.docId} r${display.document.revision}，与确认目标 ${doc.docId} r${doc.revision} 不是同一版`,
      ))
    }
    if (display.viewport) {
      const vp = rectFromArray(display.viewport)
      for (const c of targetCols) {
        const colRect = rectFromArray(c.bounds)
        const covered = fullyContains(vp, colRect)
        checks.push(check(
          'display-coverage',
          covered,
          covered
            ? `显示视口 [${display.viewport.join(',')}] 完整覆盖签批栏 ${c.block} [${c.bounds.join(',')}]`
            : `显示视口 [${display.viewport.join(',')}] 未看全签批栏 ${c.block} [${c.bounds.join(',')}]（裁切后不能视为已展示该条件）`,
        ))
      }
      if (conf.granularity === 'page') {
        const signRect = conf.signRegion
          ? rectFromArray(conf.signRegion)
          : columns.get(`${doc.docId}@${doc.revision}#__pageSign`) || null
        if (!signRect) {
          checks.push(check('page-sign-region', false, '整页签批缺少签批区域记录（pageSign）'))
        } else {
          checks.push(check('page-coverage', fullyContains(vp, signRect), `整页签批区 [${[signRect.x, signRect.y, signRect.w, signRect.h].join(',')}] ${fullyContains(vp, signRect) ? '在实显范围内' : '未被实显范围覆盖'}`))
        }
      }
    } else {
      checks.push(check('display-viewport-missing', false, `实显记录 ${display.id} 没有视口区域`))
    }
    const traceComplete = Number.isFinite(display.zoom) && Array.isArray(display.scroll)
    checks.push(check(
      'display-transform-trace',
      traceComplete,
      traceComplete
        ? `缩放 zoom=${display.zoom}，滚动 scroll=[${display.scroll.join(',')}]，CSS 视口=[${(display.cssViewport || []).join(',')}]，缩放/裁切/滚动可追查`
        : `历史实显记录 ${display.id} 未携带 zoom/scroll 变换元数据，仅能按视口矩形追查（资料型证据）`,
      traceComplete ? 'info' : 'warn',
    ))
    if (display.screenshot?.sha256) {
      checks.push(check('display-screenshot', true, `裁切显示截图/矢量片已留存，SHA-256 ${display.screenshot.sha256.slice(0, 16)}…（${display.screenshot.mediaType}）`, 'info'))
    }
  }

  // 4) 笔迹接触：每个引用的接触必须存在、是完整接触（有 down 也有 up），
  //    且几何上落在目标栏内；半笔（重连重发的残帧）永远不能充当签名。
  const resolvedContacts = []
  for (const key of conf.contactKeys || []) {
    const contact = contacts.get(key)
    if (!contact) {
      checks.push(check('contact-missing', false, `笔迹接触不存在：${key}`))
      continue
    }
    resolvedContacts.push(contact)
    checks.push(check(
      'contact-complete',
      contact.status === 'complete' && !contact.seqConflict,
      contact.status === 'complete'
        ? `接触 ${key} 完整（${contact.frameCount} 帧，down→up${contact.duplicateFrames ? `，去重重发帧 ${contact.duplicateFrames}` : ''}）`
        : `接触 ${key} 是${contact.status === 'half' ? '半条笔迹（只有 down 没有 up，可能是重连后重发的残帧）' : '状态异常'}，不得作为确认`,
    ))
    if (conf.granularity === 'column' && targetCols.length === 1) {
      const inside = contactInsideColumn(contact, targetCols[0].bounds)
      checks.push(check(
        'contact-geometry',
        inside,
        inside
          ? `接触 ${key} 的全部坐标经校准映射后落在签批栏 ${targetCols[0].block} 内`
          : `接触 ${key} 的笔迹坐标不在签批栏 ${targetCols[0].block} 区域内（映射点：${JSON.stringify(contact.pagePoints.map((p) => [Math.round(p[0]), Math.round(p[1])]))}）`,
      ))
    } else if (conf.granularity === 'page') {
      const signRect = conf.signRegion
        ? rectFromArray(conf.signRegion)
        : columns.get(`${doc.docId}@${doc.revision}#__pageSign`)
      if (signRect) {
        const inside = contact.pagePoints.length > 0 && contact.pagePoints.every((p) => containsPoint(signRect, p, 2))
        checks.push(check('contact-page-geometry', inside, inside ? `整页签名 ${key} 落在签批区` : `整页签名 ${key} 不在签批区`))
      }
    }
    // 5) 防“把上次轨迹贴到新文件”：接触采集时的显示上下文必须就是本确认的版本。
    const ctx = inferDisplayContext(contact, displays)
    if (ctx && ctx.document?.sha256) {
      const ctxOk = ctx.document.sha256 === doc.sha256
      checks.push(check(
        'contact-context',
        ctxOk,
        ctxOk
          ? `接触 ${key} 采集时的实显上下文为 ${ctx.id}（${ctx.document.docId} r${ctx.document.revision}），与确认版本一致`
          : `接触 ${key} 采集时板上是 ${ctx.document.docId} r${ctx.document.revision}（${ctx.id}/${ctx.mode}），不能用于 r${doc.revision} 的确认——旧轨迹不得贴到新文件`,
      ))
    } else {
      checks.push(check('contact-context', true, `接触 ${key} 无时间线显示上下文可比对（按显式会话关联处理）`, 'warn'))
    }
    if (contact.seqConflict) {
      checks.push(check('contact-seq-conflict', false, `接触 ${key} 存在同 seq 不同内容的帧冲突`))
    }
  }

  const errors = checks.filter((c) => !c.ok && c.level === 'error')
  const warnings = checks.filter((c) => !c.ok && c.level === 'warn')
  return {
    valid: errors.length === 0,
    hasWarnings: warnings.length > 0,
    checks,
    errors: errors.map((c) => ({ code: c.code, detail: c.detail })),
    warnings: warnings.map((c) => ({ code: c.code, detail: c.detail })),
    scope: {
      document: doc,
      blocks: targetCols.map((c) => ({ block: c.block, revision: c.revision, clauseText: c.exactText, bounds: c.bounds })),
      displayId: display?.id ?? null,
      contacts: resolvedContacts.map((c) => ({ key: c.key, status: c.status, frameCount: c.frameCount })),
    },
    evaluatedAt: new Date().toISOString(),
  }
}

// 站点级核验报告：用“本站可见记录”重新评估所有确认，并汇总可通行/待确认/笔迹史。
export function buildStationReport(station, view, extras = {}) {
  const requestId = newRequestId()
  const confirmations = extras.confirmations || []
  const cases = extras.cases || []
  const notices = extras.notices || []
  const acks = extras.acks || []

  const evaluated = confirmations.map((conf) => ({ conf, evaluation: evaluateConfirmation(conf, view) }))
  const passable = evaluated
    .filter((e) => e.evaluation.valid)
    .map((e) => ({
      confirmationId: e.conf.id,
      originStation: e.conf.originStation || null,
      granularity: e.conf.granularity,
      document: e.evaluation.scope.document,
      blocks: e.evaluation.scope.blocks,
      display: e.conf.displayId
        ? (() => {
            const d = view.displays.get(e.conf.displayId)
            return d ? { id: d.id, mode: d.mode, session: d.session || null, viewport: d.viewport, panel: d.panel } : null
          })()
        : null,
      contacts: e.evaluation.scope.contacts,
      verifiedAt: e.evaluation.evaluatedAt,
    }))
  const rejected = evaluated
    .filter((e) => !e.evaluation.valid)
    .map((e) => ({ confirmationId: e.conf.id, document: e.conf.document, errors: e.evaluation.errors }))

  // 业务案件门禁状态：关联确认全部核验通过才可释放。
  const caseStates = cases.map((c) => {
    const linked = (c.confirmationIds || []).map((id) => evaluated.find((e) => e.conf.id === id)).filter(Boolean)
    const gateOk = linked.length > 0 && linked.every((e) => e.evaluation.valid)
    const missing = []
    for (const id of c.confirmationIds || []) {
      const e = evaluated.find((x) => x.conf.id === id)
      if (!e) missing.push({ confirmationId: id, reason: '确认记录未到达本站' })
      else if (!e.evaluation.valid) missing.push({ confirmationId: id, reasons: e.evaluation.errors })
    }
    return { ...c, gateReady: gateOk, missing }
  })

  // 待当事人确认：案件未满足的要求 + 更正说明里显式声明的待签条款。
  const pending = []
  for (const c of caseStates) {
    if (c.state === 'completed') continue
    if (!c.gateReady) {
      for (const req of c.requirements || []) {
        const covered = passable.some(
          (p) => p.document.docId === req.docId && Number(p.document.revision) === Number(req.revision) &&
            p.blocks.some((b) => b.block === req.block),
        )
        if (!covered) pending.push({ source: `case:${c.id}`, ...req, reason: `业务 ${c.id}（${c.title}）尚缺该栏的已核验确认` })
      }
    }
  }
  for (const n of notices) {
    for (const p of n.pending || []) {
      const covered = passable.some(
        (x) => x.document.docId === p.docId && Number(x.document.revision) === Number(p.revision) &&
          x.blocks.some((b) => b.block === p.block),
      )
      if (!covered) pending.push({ source: `notice:${n.id}`, ...p, reason: n.summary || '收到新版条款说明，但本站尚无对应实显与笔迹证据' })
    }
  }

  // 端点真实操作留下的笔迹史：哪次是完整确认、哪次只剩半笔，全部如实列出。
  const contactHistory = [...view.contacts.values()].map((c) => {
    const ctx = inferDisplayContext(c, view.displays)
    const usedBy = confirmations.filter((cf) => (cf.contactKeys || []).includes(c.key)).map((cf) => cf.id)
    return {
      key: c.key,
      panel: c.panel,
      boot: c.boot,
      stroke: c.stroke,
      status: c.status,
      frameCount: c.frameCount,
      duplicateFrames: c.duplicateFrames || 0,
      firstAt: c.firstAt,
      lastAt: c.lastAt,
      context: ctx ? { displayId: ctx.id, mode: ctx.mode, docId: ctx.document?.docId, revision: ctx.document?.revision, sha256: ctx.document?.sha256 } : null,
      usedBy,
      conclusion: c.status === 'half'
        ? '半条笔迹（接触未完成），不构成任何确认'
        : usedBy.length
          ? `完整接触，已用于确认 ${usedBy.join(', ')}`
          : '完整接触，但尚未形成/通过确认',
    }
  })

  return {
    requestId,
    station,
    at: new Date().toISOString(),
    passable,
    rejected,
    pending,
    cases: caseStates,
    contactHistory,
    notices: notices.map((n) => ({ id: n.id, bag: n.bag, title: n.title, at: n.at })),
    acks: acks.map((a) => ({ id: a.id, bagId: a.bagId, fromStation: a.fromStation, at: a.at })),
    // 回执只证明“收到过袋/回执”，绝不参与确认有效性（单独列明，防止越权替代）。
    receiptAcksDoNotProveSignature: true,
  }
}
