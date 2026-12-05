// 端到端办件演练剧本：
//  窗口一(A) 载入设备资料 -> 旧板 P1 完整接触确认 receipt@F33-1 -> 封 B17 离线袋
//  -> 窗口二(B) 以独立台架、按资料 bagTravel 时间窗乱序收包，逐段门禁 -> 放行器材交付
//  -> P1 重连半笔 h1/r8 去重且不与 h0 合并；旧轨迹贴新文件被拒
//  -> 新板 P2 实显 F33-2 + 新合成笔迹补签 return 栏 -> B19 跨站核验放行
//  -> 加载全新 F40 文件，整页签批绑定全部必备条件 -> B20
//  -> 旧袋 B17 文件在全新窗口 C 中独立核验，内容不变
//  -> F33-3 更正说明先到，查询显示仍需当事人确认
//
// 所有笔迹均为确定性合成笔迹；本剧本同时是 npm test 的场景测试。
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBench } from './bench.mjs'
import { createAppServer, listenEphemeral, REPO_ROOT } from '../server/app.mjs'
import { renderCropSvg } from './crop-svg.mjs'
import { syntheticSignatureStrokes, buildPenFrames, framesToJsonl } from './layout.mjs'
import { verifyBagBundle } from './bags.mjs'
import { sha256Bytes } from './digest.mjs'

export const V1_SHA = '820f643ca0cd3c006656105b70cd78d987c8cba00ee97660ae51a493aef20478'
export const V2_SHA = '5cdf471035678c505d6bd6e84074f0a3c9e44c8f03016dcd7214ed92ea80991d'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function runScenario(options = {}) {
  const log = options.logger || (() => {})
  const repoRoot = options.repoRoot || REPO_ROOT
  const root = mkdtempSync(path.join(os.tmpdir(), 'signing-bench-'))
  const dirA = path.join(root, 'window-1')
  const dirB = path.join(root, 'window-2')
  const dirC = path.join(root, 'window-3')
  const transportDir = path.join(root, 'transport')
  mkdirSync(transportDir, { recursive: true })

  const checks = []
  const check = (name, cond, detail = '') => {
    checks.push({ name, ok: !!cond, detail: String(detail) })
    log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` —— ${detail}` : ''}`)
  }
  const section = (t) => log(`\n=== ${t} ===`)

  // ---------- 起两个互相独立的窗口台架（各自状态目录） ----------
  const benchA = await createBench({ home: dirA, station: 'window-1' })
  const benchB = await createBench({ home: dirB, station: 'window-2' })
  const serverA = createAppServer(benchA, { repoRoot })
  const serverB = createAppServer(benchB, { repoRoot })
  const baseA = await listenEphemeral(serverA)
  const baseB = await listenEphemeral(serverB)
  log(`台架根目录：${root}`)
  log(`窗口一 ${baseA}（${dirA}）`)
  log(`窗口二 ${baseB}（${dirB}，空台架，只收袋）`)

  async function api(base, method, urlPath, body, rawBody, headers = {}) {
    const init = { method, headers: { ...headers } }
    if (rawBody !== undefined) {
      init.body = rawBody
      init.headers['Content-Type'] = headers['Content-Type'] || 'application/x-ndjson'
    } else if (body !== undefined) {
      init.body = JSON.stringify(body)
      init.headers['Content-Type'] = 'application/json'
    }
    const res = await fetch(base + urlPath, init)
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = { raw: text } }
    return { status: res.status, data }
  }
  const must200 = async (label, p) => {
    const r = await p
    if (r.status !== 200) {
      throw new Error(`${label} 期望 200，实际 ${r.status}：${JSON.stringify(r.data).slice(0, 500)}`)
    }
    return r.data
  }
  const expectBlocked = async (label, p, code) => {
    const r = await p
    check(`${label} 被门禁拒绝`, r.status === 409 && r.data?.error?.code === code, `status=${r.status} code=${r.data?.error?.code}`)
    return r
  }

  try {
    // ---------- Act 0：健康检查 ----------
    section('Act 0 双窗口台架健康')
    const hA = await api(baseA, 'GET', '/api/health')
    const hB = await api(baseB, 'GET', '/api/health')
    check('窗口一健康', hA.status === 200 && hA.data.station === 'window-1')
    check('窗口二健康（独立空台架）', hB.status === 200 && hB.data.station === 'window-2')
    const stateB0 = await api(baseB, 'GET', '/api/state')
    check('窗口二初始无任何原文/证据', Object.keys(stateB0.data.texts).length === 0 && Object.keys(stateB0.data.displays).length === 0)

    // ---------- Act 1：载入设备资料 ----------
    section('Act 1 窗口一载入 data/inputs.json 设备资料与 assets 原文字节')
    const ing = await must200('ingest', api(baseA, 'POST', '/api/admin/ingest-materials', {}))
    check('资料导入条数正确', ing.texts?.length === 2 && ing.displays?.length === 3 && ing.contacts?.length === 2,
      `texts=${ing.texts?.length} displays=${ing.displays?.length} contacts=${ing.contacts?.length}`)
    const stA = (await api(baseA, 'GET', '/api/state')).data
    const cH0 = stA.contacts['P1|h0|r8']
    const cH1 = stA.contacts['P1|h1|r8']
    check('h0/r8 是完整接触（boot=h0，down+up，2 帧）', cH0?.status === 'complete' && cH0.frameCount === 2 && cH0.boot === 'h0',
      cH0 ? `status=${cH0.status} frames=${cH0.frameCount}` : '缺失')
    check('h1/r8 是重连新 boot 的半笔（boot=h1，仅 down，1 帧）', cH1?.status === 'half' && cH1.frameCount === 1 && cH1.boot === 'h1',
      cH1 ? `status=${cH1.status} frames=${cH1.frameCount}` : '缺失')
    check('两条 r8 没有被合并成一条接触', !!cH0 && !!cH1 && cH0.key !== cH1.key && stA.contacts['P1|h1|r8'] !== cH0)
    // 校准映射复算：h0 两点在 receipt 栏内
    const receiptCol = stA.columns['F33@1#receipt']
    check('h0 映射坐标落在 receipt 签批栏', cH0.mappedPoints.every((m) => {
      const [x, y] = m.page
      return x >= receiptCol.bounds[0] && y >= receiptCol.bounds[1] && x < receiptCol.bounds[0] + receiptCol.bounds[2] && y < receiptCol.bounds[1] + receiptCol.bounds[3]
    }), cH0.mappedPoints.map((m) => `(${m.page.map((n) => n.toFixed(1)).join(',')})`).join(' '))

    // 重发同一半帧：幂等去重，帧数不增加
    const halfJsonl = framesToJsonl([{ panel: 'P1', boot: 'h1', stroke: 'r8', seq: 1, at: 110, phase: 'down', point: [1407, 9500] }])
    const resend = await api(baseA, 'POST', '/api/pen/frames?panel=P1', undefined, halfJsonl, { 'Content-Type': 'application/x-ndjson' })
    check('重发半帧按 seq 幂等去重且仍为半笔', resend.status === 200 && resend.data.result?.contact?.frameCount === 1 && resend.data.result?.dedupedFrames === 1,
      `frameCount=${resend.data.result?.contact?.frameCount} dedup=${resend.data.result?.dedupedFrames}`)

    // ---------- Act 2：形成第一栏确认 ----------
    section('Act 2 旧板 P1 上的 receipt@F33-1 独立确认（勾选只针对一条条件）')
    const cReceipt = await must200('create C-receipt', api(baseA, 'POST', '/api/confirmations', {
      id: 'C-F33-1-receipt-P1h0r8-P1-71',
      granularity: 'column',
      document: { docId: 'F33', revision: 1, sha256: V1_SHA },
      textId: 'T-F33-1',
      targets: [{ block: 'receipt', revision: 1 }],
      contactKeys: ['P1|h0|r8'],
      displayId: 'P1-71',
      note: 'at=71 现场实显观察 rev1；at=91-94 h0/r8 完整接触落在 receipt 栏；at=99 交接 window-2',
    }))
    const evR = cReceipt.confirmation.evaluation
    check('receipt@v1 确认核验通过', evR.valid === true, evR.errors.map((e) => e.code).join(','))
    check('确认绑定的原文逐字是“确认收到器材”', evR.scope.blocks[0]?.clauseText === '确认收到器材', evR.scope.blocks[0]?.clauseText)
    check('P1-71 实显视口完整覆盖 receipt 栏', evR.checks.some((c) => c.code === 'display-coverage' && c.ok))
    check('h0 接触上下文绑定 F33 r1（不可跨版）', evR.checks.some((c) => c.code === 'contact-context' && c.ok))

    // 用半笔 + 仅 sent 的 rev2 记录强行形成 return@v2 确认 -> 必须失败
    const cHalfAttempt = await api(baseA, 'POST', '/api/confirmations', {
      id: 'C-ATTEMPT-half-h1',
      granularity: 'column',
      document: { docId: 'F33', revision: 2, sha256: V2_SHA },
      textId: 'T-F33-2',
      targets: [{ block: 'return', revision: 2 }],
      contactKeys: ['P1|h1|r8'],
      displayId: 'P1-105',
    })
    const evHalf = cHalfAttempt.data.confirmation.evaluation
    check('半笔 h1 + 仅 sent 的 rev2 不能形成确认', evHalf.valid === false)
    check('失败原因包含 contact-complete（半条笔迹）', evHalf.errors.some((e) => e.code === 'contact-complete'), evHalf.errors.map((e) => e.code).join(','))
    check('失败原因包含 display-kind（旧板只有发送记录）', evHalf.errors.some((e) => e.code === 'display-kind'), evHalf.errors.map((e) => e.code).join(','))

    // 把旧轨迹 h0 贴到新文件 rev2 -> 上下文/几何拦截
    const cPaste = await api(baseA, 'POST', '/api/confirmations', {
      id: 'C-ATTEMPT-paste-h0-to-v2',
      granularity: 'column',
      document: { docId: 'F33', revision: 2, sha256: V2_SHA },
      textId: 'T-F33-2',
      targets: [{ block: 'return', revision: 2 }],
      contactKeys: ['P1|h0|r8'],
      displayId: 'P2-147',
    })
    const evPaste = cPaste.data.confirmation.evaluation
    check('旧版轨迹贴到新版被 contact-context 拦截', evPaste.valid === false && evPaste.errors.some((e) => e.code === 'contact-context'),
      evPaste.errors.map((e) => `${e.code}`).join(','))

    // ---------- Act 3：封 B17 / B18 ----------
    section('Act 3 窗口一封存 B17（旧确认袋）与 B18（新条款更正说明袋）')
    const b17 = await must200('seal B17', api(baseA, 'POST', '/api/bags/seal', {
      bagId: 'B17',
      confirmationId: 'C-F33-1-receipt-P1h0r8-P1-71',
      toStation: 'window-2',
      case: {
        id: 'CASE-EQUIP-01', station: 'window-2',
        title: '实物器材交付（依据：确认收到器材）', task: '凭 receipt@F33-1 独立确认办理器材交付',
        requires: [{ docId: 'F33', revision: 1, block: 'receipt' }],
        confirmationIds: ['C-F33-1-receipt-P1h0r8-P1-71'],
      },
      note: '旧袋：F33-1 原文 + P1-71 实显 + h0-r8 笔迹 + 交接意图',
    }))
    const b17Bundle = b17.bundle
    const b17Keys = b17Bundle.packages.map((p) => `${p.kind}/${p.id}`)
    check('B17 含 text/display/pen/handoff 四类包', ['text/T-F33-1', 'display/P1-71', 'pen/h0-r8', 'handoff/HANDOFF-C-F33-1-receipt-P1h0r8-P1-71'].every((k) => b17Keys.includes(k)),
      b17Keys.join(' , '))
    const b17Verify = verifyBagBundle(b17Bundle)
    check('B17 封存时整袋摘要校验通过', b17Verify.ok, b17Verify.problems.join(';'))
    const b17File = path.join(transportDir, 'B17.bag.json')
    writeFileSync(b17File, JSON.stringify(b17Bundle, null, 2))
    const b17FileShaAfterSeal = sha256Bytes(readFileSync(b17File))

    const b18 = await must200('seal B18', api(baseA, 'POST', '/api/bags/seal', {
      bagId: 'B18',
      items: [{
        kind: 'notice', id: 'F33-2',
        title: 'F33 第二版更正说明：归还条件已修改',
        summary: 'return 栏由“当班归回”更正为“在两日内归回”；receipt 栏未改',
        body: 'F33 revision 2：return 条件文本变更为“在两日内归回”（SHA-256 ' + V2_SHA.slice(0, 16) + '…）。receipt“确认收到器材”在 r1/r2 完全一致，其独立确认继续有效。',
        pending: [{ docId: 'F33', revision: 2, block: 'return' }],
      }],
    }))
    writeFileSync(path.join(transportDir, 'B18.bag.json'), JSON.stringify(b18.bundle, null, 2))
    check('B18 是独立的新袋（仅更正说明），不改动 B17', b18.bundle.id === 'B18' && b18.bundle.packages.length === 1)

    // ---------- Act 4：乱序/分段到达窗口二，门禁逐段核验 ----------
    section('Act 4 离线投递：按 bagTravel 接触窗口乱序到达窗口二，核验前不放行')
    const pkgOf = (bundle, kind, id) => bundle.packages.find((p) => p.kind === kind && p.id === id)
    const deliver = async (label, pkg, t) => {
      const r = await api(baseB, 'POST', '/api/inbox/package', { envelope: pkg, station: 'window-2', arrivalAt: `逻辑时刻 t=${t}｜${label}` })
      check(`收件：${label}（${pkg.kind}/${pkg.id}）`, r.status === 200 && r.data.ok, r.data.error?.message || '')
      await sleep(2)
      return r
    }
    const qB = async (caseId) => (await api(baseB, 'POST', '/api/query', { station: 'window-2', caseId })).data.report

    // t=100 交接包先到（handoff 记录 at=99 actual=window-2）
    await deliver('交接意图+案件+签批栏', pkgOf(b17Bundle, 'handoff', 'HANDOFF-C-F33-1-receipt-P1h0r8-P1-71'), 100)
    let rep = await qB('CASE-EQUIP-01')
    check('交接后窗口二已建案件但无可通行确认', rep.passable.length === 0 && rep.cases[0]?.id === 'CASE-EQUIP-01')
    await expectBlocked('仅有交接包时释放器材交付', api(baseB, 'POST', '/api/cases/CASE-EQUIP-01/release', { station: 'window-2' }), 'case-gate-blocked')

    // t=118 笔迹节先到（bagTravel B17/pen/h0-r8 窗口 [99,119]）
    await deliver('笔迹节 h0-r8 先到', pkgOf(b17Bundle, 'pen', 'h0-r8'), 118)
    rep = await qB('CASE-EQUIP-01')
    const histH0 = rep.contactHistory.find((h) => h.key === 'P1|h0|r8')
    check('笔迹节到达后可查到完整接触史', histH0?.status === 'complete' && histH0.usedBy.includes('C-F33-1-receipt-P1h0r8-P1-71'))
    check('缺原文与实显时仍不可核验', rep.passable.length === 0)
    await expectBlocked('只有笔迹时释放', api(baseB, 'POST', '/api/cases/CASE-EQUIP-01/release', { station: 'window-2' }), 'case-gate-blocked')

    // t=130 新条款说明先到（B18/notice/F33-2 窗口 [122,135]）
    await deliver('新条款更正说明 B18 先到', pkgOf(b18.bundle, 'notice', 'F33-2'), 130)
    rep = await qB()
    check('收到 F33-2 更正说明后，return@v2 进入待确认', rep.pending.some((p) => p.docId === 'F33' && p.revision === 2 && p.block === 'return'),
      rep.pending.map((p) => `${p.docId}r${p.revision}/${p.block}`).join(','))
    await expectBlocked('新条款说明到达不构成签批', api(baseB, 'POST', '/api/cases/CASE-EQUIP-01/release', { station: 'window-2' }), 'case-gate-blocked')

    // 篡改包必须被摘要拦截
    const tampered = JSON.parse(JSON.stringify(pkgOf(b17Bundle, 'text', 'T-F33-1')))
    tampered.contentBase64 = tampered.contentBase64.slice(0, -4) + 'AAAA'
    const tamperRes = await api(baseB, 'POST', '/api/inbox/package', { envelope: tampered, station: 'window-2' })
    check('被篡改的原文包被 digest 校验拒绝', tamperRes.status === 400 && tamperRes.data.error.code === 'package-digest-mismatch')
    const stBAfterTamper = (await api(baseB, 'GET', '/api/state')).data
    check('篡改包未物化进窗口二状态', !stBAfterTamper.texts['T-F33-1'])

    // t=160 旧版原文纸单到达（B17/text/F33-1 窗口 [141,167]）
    await deliver('旧版原文 F33-1 到达', pkgOf(b17Bundle, 'text', 'T-F33-1'), 160)
    rep = await qB('CASE-EQUIP-01')
    check('原文到达且字节摘要核验通过，但仍缺实显', rep.passable.length === 0)
    await expectBlocked('缺实显证据时释放', api(baseB, 'POST', '/api/cases/CASE-EQUIP-01/release', { station: 'window-2' }), 'case-gate-blocked')

    // t=175 对应实显证据最后到达（B17/display/P1-71 窗口 [151,179]）
    await deliver('对应实显 P1-71 最后到达（笔迹早于显示）', pkgOf(b17Bundle, 'display', 'P1-71'), 175)
    rep = await qB('CASE-EQUIP-01')
    const passR = rep.passable.find((p) => p.confirmationId === 'C-F33-1-receipt-P1h0r8-P1-71')
    check('三件证据齐套后 receipt@v1 跨站核验通过', !!passR && passR.blocks[0].clauseText === '确认收到器材',
      passR ? passR.blocks.map((b) => b.clauseText).join('|') : '无可通行项')
    check('新请求分配了唯一 requestId', !!rep.requestId && rep.requestId.startsWith('Q-'))
    const rel = await api(baseB, 'POST', '/api/cases/CASE-EQUIP-01/release', { station: 'window-2' })
    check('核验实际收件后器材交付案件放行', rel.status === 200 && rel.data.case.state === 'released', rel.data.error?.message || '')
    const done = await api(baseB, 'POST', '/api/cases/CASE-EQUIP-01/complete', {})
    check('无关实物交付办结（不必等 return 重签）', done.status === 200 && done.data.case.state === 'completed')

    // 收件回执（ACK）往返：回执只证明收到，不替代板上表达
    const ackB = await api(baseB, 'POST', '/api/acks', { bagId: 'B17', fromStation: 'window-2', note: 'B17 已收齐并核验' })
    check('窗口二出具 B17 收件回执', ackB.status === 200)
    const ackA = await api(baseA, 'POST', '/api/acks', { bagId: 'B17', fromStation: 'window-2', note: '回执经回执通道回到窗口一' })
    check('窗口一收到回执并留痕', ackA.status === 200 && (await api(baseA, 'GET', '/api/audit')).data.acks.length >= 1)

    // 重复投递幂等
    const dup = await api(baseB, 'POST', '/api/inbox/package', { envelope: pkgOf(b17Bundle, 'pen', 'h0-r8'), station: 'window-2' })
    check('同一包重复到达按幂等处理', dup.status === 200 && dup.data.duplicate === true)

    // ---------- Act 5：新板 P2 实显 rev2 + 新合成笔迹补签 return ----------
    section('Act 5 新板 P2 实显 F33-2（会话 V2-LIVE-01）并提交一次全新合成笔迹补签 return 栏')
    const stA1 = (await api(baseA, 'GET', '/api/state')).data
    const p2 = stA1.panels['P2']
    const retColV2 = stA1.columns['F33@2#return']
    check('P2 是 attestation=visible 新板且校准就位', p2.attestation === 'visible' && p2.penRange[1] === 32767)

    const sigStrokes = syntheticSignatureStrokes(retColV2.bounds, 20261205)
    const liveFrames = buildPenFrames({
      panel: 'P2', boot: 'LIVE-V2-01', strokes: sigStrokes,
      calibration: { penRange: p2.penRange, scale: p2.scale, offset: p2.offset },
      panelSize: p2.size, startAt: 201, stepMs: 4,
    })
    const byStroke = new Map()
    for (const f of liveFrames) {
      if (!byStroke.has(f.stroke)) byStroke.set(f.stroke, [])
      byStroke.get(f.stroke).push(f)
    }
    const penSubmit = await must200('P2 三笔序提交', api(baseA, 'POST', '/api/pen/frames', {
      panelId: 'P2', boot: 'LIVE-V2-01', frames: liveFrames,
    }))
    const liveKeys = penSubmit.result.map ? penSubmit.result.map((r) => r.contact.key) : [penSubmit.result.contact.key]
    check('新合成笔迹分为 3 个完整接触（s1/s2/s3，同一 boot）', liveKeys.length === 3 && liveKeys.every((k) => k.startsWith('P2|LIVE-V2-01|s')), liveKeys.join(','))
    const allComplete = liveKeys.every((k) => contactInsideV2Return(benchA, k))
    check('三个笔序接触均为 complete 且坐标落在 return 栏', allComplete)

    // 实际显示证据：视口 [100,0,720,650]（与资料 P2@147 同版式），zoom/scroll 可追查 + SVG 裁切片
    const v2Text = stA1.texts['T-F33-2'].text
    const cropSvg = renderCropSvg({
      text: v2Text,
      columns: [stA1.columns['F33@2#receipt'], retColV2],
      viewport: [100, 0, 720, 650],
      meta: { session: 'V2-LIVE-01', doc: 'F33 r2' },
    })
    const disp = await must200('P2 实显报告', api(baseA, 'POST', '/api/display/report', {
      id: 'P2-V2LIVE', panelId: 'P2', at: 190, kind: 'confirmed', session: 'V2-LIVE-01',
      document: { docId: 'F33', revision: 2, sha256: V2_SHA },
      viewport: [100, 0, 720, 650], zoom: 1, scroll: [100, 0], cssViewport: [720, 650],
      blocks: [stA1.columns['F33@2#receipt'], retColV2].map((c) => ({ block: c.block, bounds: c.bounds })),
      screenshot: { mediaType: 'image/svg+xml', contentBase64: Buffer.from(cropSvg, 'utf8').toString('base64') },
    }))
    check('新板实显记录含会话/页面摘要/视口/截图摘要', disp.display.mode === 'confirmed' && disp.display.session === 'V2-LIVE-01' && !!disp.display.screenshot?.sha256)
    check('视口完整覆盖 return@v2 栏（receipt 左缘被裁不影响本栏）',
      disp.display.viewport[0] <= retColV2.bounds[0] && disp.display.viewport[1] <= retColV2.bounds[1] &&
      disp.display.viewport[0] + disp.display.viewport[2] >= retColV2.bounds[0] + retColV2.bounds[2] &&
      disp.display.viewport[1] + disp.display.viewport[3] >= retColV2.bounds[1] + retColV2.bounds[3])

    const cReturn = await must200('C-return-v2', api(baseA, 'POST', '/api/confirmations', {
      id: 'C-F33-2-return-P2LIVE',
      granularity: 'column',
      document: { docId: 'F33', revision: 2, sha256: V2_SHA },
      textId: 'T-F33-2',
      targets: [{ block: 'return', revision: 2 }],
      contactKeys: liveKeys,
      displayId: 'P2-V2LIVE',
    }))
    const evR2 = cReturn.confirmation.evaluation
    check('P2 补签 return@v2 核验通过', evR2.valid === true, evR2.errors.map((e) => `${e.code}:${e.detail}`).join(' | '))
    check('补签确认的原文是更正后的“在两日内归回”', evR2.scope.blocks[0]?.clauseText === '在两日内归回', evR2.scope.blocks[0]?.clauseText)

    const b19 = await must200('seal B19', api(baseA, 'POST', '/api/bags/seal', {
      bagId: 'B19', confirmationId: 'C-F33-2-return-P2LIVE', toStation: 'window-2',
      case: {
        id: 'CASE-RETURN-01', station: 'window-2',
        title: '限制条款（归还期限）补签后受理', task: '凭 P2 实显+新笔迹确认 return@F33-2',
        requires: [{ docId: 'F33', revision: 2, block: 'return' }],
        confirmationIds: ['C-F33-2-return-P2LIVE'],
      },
      note: '新板补签袋：F33-2 原文 + P2-V2LIVE 实显 + 3 个完整笔序',
    }))
    writeFileSync(path.join(transportDir, 'B19.bag.json'), JSON.stringify(b19.bundle, null, 2))

    // B19 也按“交接先到、笔迹先于显示”的顺序投递
    await deliver('B19 交接包', pkgOf(b19.bundle, 'handoff', 'HANDOFF-C-F33-2-return-P2LIVE'), 225)
    await expectBlocked('B19 仅交接时 CASE-RETURN 不放行', api(baseB, 'POST', '/api/cases/CASE-RETURN-01/release', { station: 'window-2' }), 'case-gate-blocked')
    for (const sid of ['s1', 's2', 's3']) {
      await deliver(`B19 笔迹节 ${sid} 先到`, pkgOf(b19.bundle, 'pen', `LIVE-V2-01-${sid}`), 230 + Number(sid[1]) * 4)
    }
    await expectBlocked('B19 笔迹齐但缺原文/显示时不放行', api(baseB, 'POST', '/api/cases/CASE-RETURN-01/release', { station: 'window-2' }), 'case-gate-blocked')
    await deliver('B19 原文 F33-2', pkgOf(b19.bundle, 'text', 'T-F33-2'), 245)
    await expectBlocked('B19 缺实显时不放行', api(baseB, 'POST', '/api/cases/CASE-RETURN-01/release', { station: 'window-2' }), 'case-gate-blocked')
    await deliver('B19 实显 P2-V2LIVE 最后到', pkgOf(b19.bundle, 'display', 'P2-V2LIVE'), 255)
    rep = await qB('CASE-RETURN-01')
    const passR2 = rep.passable.find((p) => p.confirmationId === 'C-F33-2-return-P2LIVE')
    check('窗口二核验到 return@v2 新确认', !!passR2 && passR2.blocks[0].clauseText === '在两日内归回')
    const rel2 = await api(baseB, 'POST', '/api/cases/CASE-RETURN-01/release', { station: 'window-2' })
    check('归还条件业务放行', rel2.status === 200 && rel2.data.case.state === 'released', rel2.data.error?.message || '')
    await api(baseB, 'POST', '/api/cases/CASE-RETURN-01/complete', {})

    // ---------- Act 6：加载全新文件 F40，整页签批绑定全部必备条件 ----------
    section('Act 6 窗口加载新文件 F40，实际切换 P2 显示并完成一次整页签批')
    const f40Text = 'F40 窗口交接说明\n条件一：随附器材清单与实物一致。\n条件二：周转箱于三日内归还。\n'
    const f40Cols = [
      { block: 'c1', label: '条件一：器材清单一致', bounds: [80, 170, 640, 120], scope: 'page-required', required: true, lineText: '条件一：随附器材清单与实物一致。' },
      { block: 'c2', label: '条件二：三日内归还周转箱', bounds: [80, 330, 640, 120], scope: 'page-required', required: true, lineText: '条件二：周转箱于三日内归还。' },
    ]
    const f40 = await must200('加载 F40', api(baseA, 'POST', '/api/admin/load-document', {
      docId: 'F40', revision: 1, name: 'handover-f40.txt', text: f40Text, columns: f40Cols, pageSign: [80, 500, 640, 120],
    }))
    const f40Sha = f40.text.sha256
    check('新文件字节摘要已登记', /^[0-9a-f]{64}$/.test(f40Sha) && f40.text.byteLength === Buffer.byteLength(f40Text))

    const f40Strokes = syntheticSignatureStrokes([80, 500, 640, 120], 4040)
    const f40Frames = buildPenFrames({
      panel: 'P2', boot: 'LIVE-F40-01', strokes: f40Strokes,
      calibration: { penRange: p2.penRange, scale: p2.scale, offset: p2.offset },
      panelSize: p2.size, startAt: 401, stepMs: 4,
    })
    const f40Pen = await must200('F40 整页签名笔迹', api(baseA, 'POST', '/api/pen/frames', { panelId: 'P2', boot: 'LIVE-F40-01', frames: f40Frames }))
    const f40Keys = (f40Pen.result.map ? f40Pen.result.map((r) => r.contact.key) : [f40Pen.result.contact.key])
    const stA2 = (await api(baseA, 'GET', '/api/state')).data
    const f40ColsNow = ['F40@1#c1', 'F40@1#c2', 'F40@1#__pageSign'].map((k) => stA2.columns[k])
    const svg40 = renderCropSvg({ text: f40Text, columns: f40ColsNow, viewport: [0, 120, 820, 560], meta: { session: 'F40-LIVE-01', doc: 'F40 r1' } })
    await must200('F40 实显报告', api(baseA, 'POST', '/api/display/report', {
      id: 'P2-F40', panelId: 'P2', at: 300, kind: 'confirmed', session: 'F40-LIVE-01',
      document: { docId: 'F40', revision: 1, sha256: f40Sha },
      viewport: [0, 120, 820, 560], zoom: 1, scroll: [0, 120], cssViewport: [820, 560],
      blocks: f40ColsNow.filter((c) => c.block !== '__pageSign').map((c) => ({ block: c.block, bounds: c.bounds })),
      screenshot: { mediaType: 'image/svg+xml', contentBase64: Buffer.from(svg40, 'utf8').toString('base64') },
    }))
    const cPage = await must200('F40 整页确认', api(baseA, 'POST', '/api/confirmations', {
      id: 'C-F40-1-page-P2',
      granularity: 'page',
      document: { docId: 'F40', revision: 1, sha256: f40Sha },
      textId: 'T-F40-1',
      targets: [{ block: 'c1' }, { block: 'c2' }],
      signRegion: [80, 500, 640, 120],
      contactKeys: f40Keys,
      displayId: 'P2-F40',
      note: '整页签批：同时绑定实显范围与两条必备条件',
    }))
    const evPage = cPage.confirmation.evaluation
    check('整页签批核验通过且绑定全部必备条件文本', evPage.valid === true && evPage.scope.blocks.length === 2 &&
      evPage.scope.blocks.some((b) => b.clauseText.includes('器材清单')) && evPage.scope.blocks.some((b) => b.clauseText.includes('周转箱')),
      evPage.errors.map((e) => `${e.code}:${e.detail}`).join(' | '))

    const b20 = await must200('seal B20', api(baseA, 'POST', '/api/bags/seal', {
      bagId: 'B20', confirmationId: 'C-F40-1-page-P2', toStation: 'window-2',
      case: {
        id: 'CASE-F40-01', station: 'window-2', title: 'F40 新交接单整页受理',
        requires: [{ docId: 'F40', revision: 1, block: 'c1' }, { docId: 'F40', revision: 1, block: 'c2' }],
        confirmationIds: ['C-F40-1-page-P2'],
      },
    }))
    writeFileSync(path.join(transportDir, 'B20.bag.json'), JSON.stringify(b20.bundle, null, 2))
    await api(baseB, 'POST', '/api/inbox/package', { envelope: pkgOf(b20.bundle, 'handoff', 'HANDOFF-C-F40-1-page-P2'), station: 'window-2', arrivalAt: 't=260' })
    for (const p of b20.bundle.packages.filter((p) => p.kind === 'pen')) {
      await api(baseB, 'POST', '/api/inbox/package', { envelope: p, station: 'window-2' })
    }
    await api(baseB, 'POST', '/api/inbox/package', { envelope: pkgOf(b20.bundle, 'text', 'T-F40-1'), station: 'window-2' })
    await api(baseB, 'POST', '/api/inbox/package', { envelope: pkgOf(b20.bundle, 'display', 'P2-F40'), station: 'window-2' })
    const rel3 = await api(baseB, 'POST', '/api/cases/CASE-F40-01/release', { station: 'window-2' })
    check('窗口二核验 F40 整页确认并放行', rel3.status === 200 && rel3.data.case.state === 'released', rel3.data.error?.message || '')
    await api(baseB, 'POST', '/api/cases/CASE-F40-01/complete', {})
    rep = await qB()
    check('窗口二当前可通行范围为 3 项独立确认', rep.passable.length === 3, rep.passable.map((p) => p.confirmationId).join(','))

    // ---------- Act 7：旧袋不可变 + 全新窗口 C 仅凭袋文件核验 ----------
    section('Act 7 B17 已发出后追加内容不影响旧袋；全新窗口 C 只读 B17 文件即可核验')
    const b17FileShaNow = sha256Bytes(readFileSync(b17File))
    check('B17 袋文件在后续全部操作后字节未变', b17FileShaNow === b17FileShaAfterSeal)
    const b17FromDisk = JSON.parse(readFileSync(b17File, 'utf8'))
    const vB17disk = verifyBagBundle(b17FromDisk)
    check('磁盘上的 B17 仍通过整袋校验', vB17disk.ok, vB17disk.problems.join(';'))
    check('B17 清单只含 F33-1 时代的包，不含任何 F33-2/F40 内容',
      !b17FromDisk.packages.some((p) => String(p.id).includes('F33-2') || String(p.id).includes('F40') || p.id === 'P2-V2LIVE'))
    const benchC = await createBench({ home: dirC, station: 'window-3' })
    const recvC = benchC.receiveBundle(b17FromDisk, { station: 'window-3' })
    check('全新窗口 C 仅用 B17 文件收件成功（4 包）', recvC.received === 4, `received=${recvC.received}`)
    const repC = benchC.query('window-3')
    check('C 站核验出唯一可通行项 receipt@F33-1（“确认收到器材”）',
      repC.passable.length === 1 && repC.passable[0].blocks[0].clauseText === '确认收到器材',
      repC.passable.map((p) => p.confirmationId).join(','))
    check('C 站没有收到新版证据（无 F33-2 原文）', !benchC.state.texts['T-F33-2'])
    const relC = benchC.releaseCase('CASE-EQUIP-01', 'window-3')
    check('C 站凭旧袋独立放行同一器材交付', relC.case.state === 'released')
    benchC.completeCase('CASE-EQUIP-01')

    // ---------- Act 8：F33-3 再次更正，说明先到，仍需当事人确认 ----------
    section('Act 8 F33 第三版条款更正：仅新说明到达窗口二，查询应显示仍需当事人确认')
    const v3Text = 'F33\n确认收到器材\n需在三个工作日内归回\n'
    const f33r3 = await must200('加载 F33 r3', api(baseA, 'POST', '/api/admin/load-document', {
      docId: 'F33', revision: 3, name: 'terms-v3.txt', text: v3Text,
      columns: [
        { block: 'receipt', label: '收到器材确认栏', bounds: [80, 180, 320, 140], scope: 'independent', lineText: '确认收到器材' },
        { block: 'return', label: '归还条件签批栏（第三版）', bounds: [180, 410, 550, 169], scope: 'condition', required: true, lineText: '需在三个工作日内归回' },
      ],
    }))
    check('F33 r3 原文登记', !!f33r3.text.sha256)
    const sent3 = await must200('P1 发送 r3（仅 sent）', api(baseA, 'POST', '/api/display/send', {
      panelId: 'P1', docId: 'F33', revision: 3, at: 320, viewport: [0, 0, 800, 610],
      note: '旧板共享链路发送第三版；无实显 attestation',
    }))
    check('P1 对 r3 只有 sent 记录（不能证明实际显示）', sent3.display.mode === 'sent' && sent3.display.id === 'P1-320')
    const b21 = await must200('seal B21 更正说明', api(baseA, 'POST', '/api/bags/seal', {
      bagId: 'B21',
      items: [{
        kind: 'notice', id: 'F33-3', title: 'F33 第三版更正说明：归还期限调整为三个工作日',
        summary: 'return 条件再次修改；旧签批边界不变',
        body: 'F33 revision 3：return 文本更正为“需在三个工作日内归回”。此前 receipt@r1 的独立确认、return@r2 的 P2 补签均不自动覆盖 r3。',
        pending: [{ docId: 'F33', revision: 3, block: 'return' }],
      }],
    }))
    await deliver('B21 新条款说明到达窗口二', pkgOf(b21.bundle, 'notice', 'F33-3'), 330)

    // ---------- Act 9：用新请求从各站核对 ----------
    section('Act 9 用新的核验请求分别从窗口一/窗口二核对可通行部分与待确认项')
    const qA = (await api(baseA, 'POST', '/api/query', { station: 'window-1' })).data.report
    const qBfinal = (await api(baseB, 'POST', '/api/query', { station: 'window-2' })).data.report
    check('窗口一报告包含半笔史结论', qA.contactHistory.some((h) => h.key === 'P1|h1|r8' && h.status === 'half' && h.conclusion.includes('半条笔迹')))
    check('窗口二最终仍有 F33 r3 return 待当事人确认', qBfinal.pending.some((p) => p.docId === 'F33' && p.revision === 3 && p.block === 'return'))
    check('窗口二最终可通行 3 项（receipt@r1 / return@r2 / F40 整页）', qBfinal.passable.length === 3,
      qBfinal.passable.map((p) => `${p.confirmationId}[${p.blocks.map((b) => b.clauseText).join('/')}]`).join(' ; '))
    const oldSigned = qBfinal.passable.find((p) => p.confirmationId === 'C-F33-1-receipt-P1h0r8-P1-71')
    check('旧签批实际确认的文本可逐字追查为 r1 的“确认收到器材”（不含任何 return 条款）',
      oldSigned && oldSigned.blocks.length === 1 && oldSigned.blocks[0].clauseText === '确认收到器材')
    const requestIds = [qA.requestId, qBfinal.requestId]
    check('两次新核验请求 id 不同且均留审计', requestIds[0] !== requestIds[1])

    // 输出演练摘要
    log('\n──────────────── 演练结论 ────────────────')
    log(`窗口二可通行：`)
    for (const p of qBfinal.passable) {
      log(`  · ${p.confirmationId} [${p.granularity}] ${p.document.docId} r${p.document.revision}`)
      for (const b of p.blocks) log(`      栏 ${b.block} ← 原文“${b.clauseText}”`)
      log(`      实显 ${p.display?.id}（${p.display?.mode}${p.display?.session ? `/${p.display.session}` : ''}）视口 [${(p.display?.viewport || []).join(',')}]`)
    }
    log(`窗口二仍待确认：${qBfinal.pending.map((p) => `${p.docId} r${p.revision}/${p.block}（${p.source}）`).join('；') || '无'}`)
    log(`笔迹史：${qBfinal.contactHistory.length} 条接触记录在案（含跨包到达）`)
    log(`产物目录：${root}`)

    serverA.close()
    serverB.close()
    const ok = checks.every((c) => c.ok)
    return { ok, checks, root, reportB: qBfinal, reportA: qA }
  } catch (err) {
    serverA.close()
    serverB.close()
    log(`\n演练中断：${err?.stack || err}`)
    return { ok: false, checks, root, fatal: String(err?.message || err) }
  }
}

// 测试/脚本里用到的小工具：直接从 bench 状态判断接触完整性与栏位几何
function contactInsideV2Return(benchA, key) {
  const c = benchA.state.contacts[key]
  if (!c || c.status !== 'complete') return false
  const col = benchA.state.columns['F33@2#return']
  return c.pagePoints.every((p) => {
    const [x, y] = p
    return x >= col.bounds[0] - 2 && y >= col.bounds[1] - 2 &&
      x < col.bounds[0] + col.bounds[2] + 2 && y < col.bounds[1] + col.bounds[3] + 2
  })
}
