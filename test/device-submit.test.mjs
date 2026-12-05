// 验证浏览器签批板 pad.js 使用的复合提交契约 /api/device/submit：
// 新板 P2 confirmed + 多笔合成签名；旧板 P1 observed + 勾选，均应形成可核验确认。
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBench } from '../lib/bench.mjs'
import { createAppServer, listenEphemeral, REPO_ROOT } from '../server/app.mjs'
import { syntheticSignatureStrokes, syntheticCheckPoints, encodePageToTick } from '../lib/layout.mjs'

async function start() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'signing-pad-ui-'))
  const bench = await createBench({ home, station: 'window-1' })
  await bench.ingestMaterials({
    materialsPath: path.join(REPO_ROOT, 'data', 'inputs.json'),
    assetsDir: path.join(REPO_ROOT, 'assets'),
  })
  const server = createAppServer(bench)
  const base = await listenEphemeral(server)
  return { bench, server, base }
}

// 与 web/pad.js framesForStroke 相同的帧构造
function framesForStroke(panel, boot, strokeId, pagePoints, cal, panelSize, startAt) {
  return pagePoints.map((p, i) => {
    const tick = encodePageToTick(cal, panelSize, p)
    return {
      panel, boot, stroke: strokeId, seq: i + 1, at: startAt + i * 4,
      phase: i === 0 ? 'down' : i === pagePoints.length - 1 ? 'up' : 'move', point: tick,
    }
  })
}

test('签批板复合提交：P2 新板实显 + 3 笔合成签名确认 return@F33-2', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const state = await (await fetch(base + '/api/state')).json()
  const p2 = state.panels.P2
  const rect = state.columns['F33@2#return'].bounds
  const cal = { penRange: p2.penRange, scale: p2.scale, offset: p2.offset }
  const boot = 'WEB-TEST-P2'
  const strokes = syntheticSignatureStrokes(rect, 99)
  const payload = {
    panelId: 'P2',
    document: { docId: 'F33', revision: 2, sha256: state.texts['T-F33-2'].sha256 },
    display: {
      panelId: 'P2', at: 5000, kind: 'confirmed', session: 'SES-WEB-TEST',
      document: { docId: 'F33', revision: 2, sha256: state.texts['T-F33-2'].sha256 },
      viewport: [100, 0, 720, 650], zoom: 1, scroll: [100, 0], cssViewport: [720, 650],
      blocks: [state.columns['F33@2#receipt'], state.columns['F33@2#return']].map((c) => ({ block: c.block, bounds: c.bounds })),
      screenshot: { mediaType: 'image/png', contentBase64: Buffer.from('fake-png-bytes').toString('base64') },
    },
    strokes: strokes.map((pts, i) => ({ boot, stroke: `w${i + 1}`, frames: framesForStroke('P2', boot, `w${i + 1}`, pts, cal, p2.size, 5030 + i * 200) })),
    intent: { granularity: 'column', targets: [{ block: 'return' }] },
  }
  const res = await fetch(base + '/api/device/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const resText = await res.text()
  assert.equal(res.status, 200, resText)
  const r = JSON.parse(resText)
  assert.equal(r.display.mode, 'confirmed')
  assert.equal(r.display.session, 'SES-WEB-TEST')
  assert.ok(r.display.screenshot.sha256)
  assert.equal(r.contacts.length, 3)
  assert.ok(r.contacts.every((c) => c.status === 'complete'))
  assert.equal(r.evaluation.valid, true, r.evaluation.errors.map((e) => e.detail).join(';'))
  assert.equal(r.evaluation.scope.blocks[0].clauseText, '在两日内归回')
  // 生成的确认可直接封袋
  const seal = await fetch(base + '/api/bags/seal', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bagId: 'B-WEB', confirmationId: r.confirmation.id }),
  })
  assert.equal(seal.status, 200, await seal.text())
})

test('签批板复合提交：旧板 P1 以 observed 现场见证 + 合成勾选确认 receipt@F33-1', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const state = await (await fetch(base + '/api/state')).json()
  const p1 = state.panels.P1
  const rect = state.columns['F33@1#receipt'].bounds
  const cal = { penRange: p1.penRange, scale: p1.scale, offset: p1.offset }
  const boot = 'WEB-TEST-P1'
  const checkPts = syntheticCheckPoints(rect, 5)
  const payload = {
    panelId: 'P1',
    document: { docId: 'F33', revision: 1, sha256: state.texts['T-F33-1'].sha256 },
    display: {
      panelId: 'P1', at: 6000, kind: 'observed',
      document: { docId: 'F33', revision: 1, sha256: state.texts['T-F33-1'].sha256 },
      viewport: [0, 0, 800, 610], zoom: 1, scroll: [0, 0], cssViewport: [800, 610],
      blocks: [{ block: 'receipt', bounds: rect }],
    },
    strokes: [{ boot, stroke: 'check1', frames: framesForStroke('P1', boot, 'check1', checkPts, cal, p1.size, 6020) }],
    intent: { granularity: 'column', targets: [{ block: 'receipt' }] },
  }
  const res = await fetch(base + '/api/device/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  const resText = await res.text()
  assert.equal(res.status, 200, resText)
  const r = JSON.parse(resText)
  assert.equal(r.display.mode, 'observed')
  assert.equal(r.contacts[0].status, 'complete')
  assert.equal(r.evaluation.valid, true, r.evaluation.errors.map((e) => `${e.code}:${e.detail}`).join(' | '))
  assert.equal(r.evaluation.scope.blocks[0].clauseText, '确认收到器材')
})

test('旧板不能自报 confirmed（协议守卫）', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  const res = await fetch(base + '/api/display/report', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ panelId: 'P1', kind: 'confirmed', document: { docId: 'F33', revision: 1 }, viewport: [0, 0, 800, 610] }),
  })
  assert.equal(res.status, 400)
  const j = await res.json()
  assert.equal(j.error.code, 'display-attestation-denied')
})
