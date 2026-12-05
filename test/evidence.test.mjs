import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBench } from '../lib/bench.mjs'
import { REPO_ROOT } from '../server/app.mjs'
import { mapTickToPage, encodePageToTick, groupPenFrames, syntheticSignatureStrokes, buildPenFrames } from '../lib/layout.mjs'
import { sealBag, verifyBagBundle, makePackage } from '../lib/bags.mjs'
import { evaluateConfirmation, buildStationReport } from '../lib/verify.mjs'
import { sha256Bytes } from '../lib/digest.mjs'

const materialsPath = path.join(REPO_ROOT, 'data', 'inputs.json')
const assetsDir = path.join(REPO_ROOT, 'assets')

test('坐标校准映射复现资料数值且往返一致', () => {
  const cal = { penRange: [0, 16383], scale: 0.75, offset: [0, 100] }
  const p1 = mapTickToPage(cal, [1920, 1080], [1450, 3500])
  assert.ok(Math.abs(p1[0] - 127.49) < 0.05, `x=${p1[0]}`)
  assert.ok(Math.abs(p1[1] - 273.04) < 0.05, `y=${p1[1]}`)
  const back = encodePageToTick(cal, [1920, 1080], p1)
  assert.deepEqual(back, [1450, 3500])
  const cal2 = { penRange: [0, 32767], scale: 1, offset: [0, 0] }
  const tick = encodePageToTick(cal2, [1280, 1024], [250, 500])
  const page = mapTickToPage(cal2, [1280, 1024], tick)
  assert.ok(Math.abs(page[0] - 250) < 0.05 && Math.abs(page[1] - 500) < 0.05)
})

test('同 stroke id 跨 boot 是不同接触；同 seq 重传去重；无 up 为半笔', () => {
  const frames = [
    { panel: 'P1', boot: 'h0', stroke: 'r8', seq: 1, at: 91, phase: 'down', point: [1450, 3500] },
    { panel: 'P1', boot: 'h0', stroke: 'r8', seq: 2, at: 94, phase: 'up', point: [1820, 3700] },
    // h1 重连后复用 stroke 名 r8，只有 down
    { panel: 'P1', boot: 'h1', stroke: 'r8', seq: 1, at: 110, phase: 'down', point: [1407, 9500] },
    // h1 同一帧重发一次
    { panel: 'P1', boot: 'h1', stroke: 'r8', seq: 1, at: 110, phase: 'down', point: [1407, 9500] },
  ]
  const contacts = groupPenFrames(frames, {
    calibrations: { P1: { penRange: [0, 16383], scale: 0.75, offset: [0, 100] } },
    panelSizes: { P1: [1920, 1080] },
  })
  assert.equal(contacts.length, 2)
  const h0 = contacts.find((c) => c.boot === 'h0')
  const h1 = contacts.find((c) => c.boot === 'h1')
  assert.equal(h0.status, 'complete')
  assert.equal(h0.frameCount, 2)
  assert.equal(h1.status, 'half')
  assert.equal(h1.frameCount, 1, '重复帧必须去重')
  assert.equal(h1.duplicateFrames, 1)
  assert.notEqual(h0.key, h1.key)
})

test('合成签名编码后经服务端映射仍落在目标栏内', () => {
  const rect = [180, 410, 550, 169]
  const strokes = syntheticSignatureStrokes(rect, 7)
  const frames = buildPenFrames({
    panel: 'P2', boot: 'b1', strokes,
    calibration: { penRange: [0, 32767], scale: 1, offset: [0, 0] },
    panelSize: [1280, 1024], startAt: 1,
  })
  const contacts = groupPenFrames(frames, {
    calibrations: { P2: { penRange: [0, 32767], scale: 1, offset: [0, 0] } },
    panelSizes: { P2: [1280, 1024] },
  })
  assert.equal(contacts.length, 3)
  for (const c of contacts) {
    assert.equal(c.status, 'complete')
    for (const m of c.mappedPoints) {
      assert.ok(m.page[0] >= rect[0] - 2 && m.page[0] < rect[0] + rect[2] + 2)
      assert.ok(m.page[1] >= rect[1] - 2 && m.page[1] < rect[1] + rect[3] + 2)
    }
  }
})

test('离线袋摘要、清单与篡改检测', () => {
  const pkg = makePackage({ bag: 'B1', kind: 'text', id: 'T', contentBytes: Buffer.from('hello', 'utf8') })
  assert.equal(pkg.digest, sha256Bytes(Buffer.from('hello')))
  const bundle = sealBag({ id: 'B1', packages: [pkg], sealedAt: 't' })
  assert.equal(verifyBagBundle(bundle).ok, true)
  const tampered = JSON.parse(JSON.stringify(bundle))
  tampered.packages[0].contentBase64 = Buffer.from('hellx', 'utf8').toString('base64')
  const v = verifyBagBundle(tampered)
  assert.equal(v.ok, false)
  assert.ok(v.problems.some((p) => p.includes('摘要不符')))
})

test('引擎：回执 ACK 不能替代证据；空视图下任何确认都不通过', () => {
  const conf = {
    id: 'C-x', granularity: 'column',
    document: { docId: 'F33', revision: 1, sha256: 'a'.repeat(64) },
    textId: 'T-F33-1', targets: [{ block: 'receipt' }],
    contactKeys: ['P1|h0|r8'], displayId: 'P1-71',
  }
  const ev = evaluateConfirmation(conf, { texts: new Map(), displays: new Map(), contacts: new Map(), columns: new Map() })
  assert.equal(ev.valid, false)
  assert.ok(ev.errors.some((e) => e.code === 'text-record-missing'))
  const report = buildStationReport('window-2', { texts: new Map(), displays: new Map(), contacts: new Map(), columns: new Map() }, {
    confirmations: [conf], cases: [], notices: [], acks: [{ id: 'ACK-1', bagId: 'B17' }],
  })
  assert.equal(report.passable.length, 0)
  assert.equal(report.acks.length, 1, '回执可以存在')
  assert.equal(report.receiptAcksDoNotProveSignature, true)
})

test('Bench 回放资料：receipt 成立、半笔与贴版尝试均被拦截，袋可跨实例核验', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'signing-test-'))
  const bench = await createBench({ home, station: 'window-1' })
  const ing = await bench.ingestMaterials({ materialsPath, assetsDir })
  assert.equal(ing.contacts.length, 2)

  const ok = bench.createConfirmation({
    id: 'C-ok', granularity: 'column',
    document: { docId: 'F33', revision: 1, sha256: bench.state.texts['T-F33-1'].sha256 },
    textId: 'T-F33-1', targets: [{ block: 'receipt', revision: 1 }],
    contactKeys: ['P1|h0|r8'], displayId: 'P1-71',
  })
  assert.equal(ok.evaluation.valid, true, ok.evaluation.errors.map((e) => e.detail).join(';'))
  assert.equal(ok.evaluation.scope.blocks[0].clauseText, '确认收到器材')

  const half = bench.createConfirmation({
    id: 'C-half', granularity: 'column',
    document: { docId: 'F33', revision: 2, sha256: bench.state.texts['T-F33-2'].sha256 },
    textId: 'T-F33-2', targets: [{ block: 'return', revision: 2 }],
    contactKeys: ['P1|h1|r8'], displayId: 'P1-105',
  })
  assert.equal(half.evaluation.valid, false)
  assert.ok(half.evaluation.errors.some((e) => e.code === 'contact-complete'))
  assert.ok(half.evaluation.errors.some((e) => e.code === 'display-kind'))

  const paste = bench.createConfirmation({
    id: 'C-paste', granularity: 'column',
    document: { docId: 'F33', revision: 2, sha256: bench.state.texts['T-F33-2'].sha256 },
    textId: 'T-F33-2', targets: [{ block: 'return', revision: 2 }],
    contactKeys: ['P1|h0|r8'], displayId: 'P2-147',
  })
  assert.equal(paste.evaluation.valid, false)
  assert.ok(paste.evaluation.errors.some((e) => e.code === 'contact-context'))

  // 封袋后在全新 Bench（窗口二）中仅凭袋文件核验
  const bundle = await bench.sealBag({
    bagId: 'BTEST', confirmationId: 'C-ok',
    case: { id: 'CASE-T', station: 'window-2', title: '测试交付', requires: [{ docId: 'F33', revision: 1, block: 'receipt' }], confirmationIds: ['C-ok'] },
  })
  assert.equal(verifyBagBundle(bundle).ok, true)
  const home2 = mkdtempSync(path.join(os.tmpdir(), 'signing-test-r-'))
  const bench2 = await createBench({ home: home2, station: 'window-2' })
  const recv = bench2.receiveBundle(bundle, { station: 'window-2' })
  assert.equal(recv.received, 4)
  const rep = bench2.query('window-2')
  assert.equal(rep.passable.length, 1)
  assert.equal(rep.passable[0].blocks[0].clauseText, '确认收到器材')
  const released = bench2.releaseCase('CASE-T', 'window-2')
  assert.equal(released.case.state, 'released')

  // 证据包未到齐（缺实显）时放行被拒：模拟逐包分段到达
  const home3 = mkdtempSync(path.join(os.tmpdir(), 'signing-test-r2-'))
  const bench3 = await createBench({ home: home3, station: 'window-2' })
  for (const p of bundle.packages) {
    if (p.kind === 'display') continue
    bench3.receivePackage(p, { station: 'window-2' })
  }
  const rep3 = bench3.query('window-2')
  assert.equal(rep3.passable.length, 0)
  assert.throws(() => bench3.releaseCase('CASE-T', 'window-2'), /尚未经实际收件核验/)
  // 实显包随后到达，核验通过并可放行
  bench3.receivePackage(bundle.packages.find((p) => p.kind === 'display'), { station: 'window-2' })
  const rel3 = bench3.releaseCase('CASE-T', 'window-2')
  assert.equal(rel3.case.state, 'released')
})
