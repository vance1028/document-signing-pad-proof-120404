#!/usr/bin/env node
// npm run analyze —— 直接回放 data/inputs.json 设备资料，打印历史来件的证据结论：
// 哪次接触完整、落在哪一栏、哪次只是重连半笔、各显示记录能证明什么。
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBench } from '../lib/bench.mjs'
import { REPO_ROOT } from '../server/app.mjs'

const home = mkdtempSync(path.join(os.tmpdir(), 'signing-analyze-'))
const bench = await createBench({ home, station: 'window-1' })
const ing = await bench.ingestMaterials({
  materialsPath: path.join(REPO_ROOT, 'data', 'inputs.json'),
  assetsDir: path.join(REPO_ROOT, 'assets'),
})

console.log('设备资料回放分析（纯合成证据）')
console.log('─'.repeat(64))
console.log('面板：')
for (const p of Object.values(bench.state.panels)) {
  console.log(`  ${p.id}  attestation=${p.attestation.padEnd(7)} size=[${p.size}] penRange=[${p.penRange}] scale=${p.scale} offset=[${p.offset}]`)
}
console.log('原文：')
for (const t of Object.values(bench.state.texts)) {
  console.log(`  ${t.id}  ${t.name}  ${t.byteLength}B  sha256=${t.sha256.slice(0, 24)}…`)
  console.log(`    内容：${JSON.stringify(t.text)}`)
}
console.log('签批栏（独立记录）：')
for (const c of Object.values(bench.state.columns)) {
  console.log(`  ${c.key}  bounds=[${c.bounds}] scope=${c.scope} 绑定文本=“${c.clauseText}”`)
}
console.log('显示记录：')
for (const d of Object.values(bench.state.displays)) {
  console.log(`  ${d.id}  at=${d.at} kind=${d.mode.padEnd(9)} rev=${d.document.revision} viewport=[${d.viewport}]${d.session ? ` session=${d.session}` : ''}`)
}
console.log('笔迹接触（按 panel|boot|stroke 分组，跨 boot 不合并）：')
for (const c of Object.values(bench.state.contacts)) {
  console.log(`  ${c.key}  状态=${c.status.padEnd(6)} 帧=${c.frameCount}${c.duplicateFrames ? ` 去重重发=${c.duplicateFrames}` : ''} at=[${c.firstAt}..${c.lastAt}]`)
  for (const m of c.mappedPoints) {
    console.log(`    seq${m.seq} ${m.phase.padEnd(4)} tick=[${m.tick}] -> 页面像素 [${m.page.map((n) => n.toFixed(1)).join(', ')}]`)
  }
}

// 用引擎直接判定资料里隐含的两份确认尝试
const verdicts = [
  {
    label: '历史完整确认：receipt@F33-1（P1/h0/r8 + P1-71 observed）',
    conf: {
      id: 'ANALYZE-C1', granularity: 'column',
      document: { docId: 'F33', revision: 1, sha256: bench.state.texts['T-F33-1'].sha256 },
      textId: 'T-F33-1', targets: [{ block: 'receipt', revision: 1 }],
      contactKeys: ['P1|h0|r8'], displayId: 'P1-71',
    },
  },
  {
    label: '陷阱尝试：h1 半笔 + P1-105(sent) 确认 return@F33-2',
    conf: {
      id: 'ANALYZE-C2', granularity: 'column',
      document: { docId: 'F33', revision: 2, sha256: bench.state.texts['T-F33-2'].sha256 },
      textId: 'T-F33-2', targets: [{ block: 'return', revision: 2 }],
      contactKeys: ['P1|h1|r8'], displayId: 'P1-105',
    },
  },
  {
    label: '陷阱尝试：把 h0 旧轨迹贴到 F33-2 return（引用 P2-147 实显）',
    conf: {
      id: 'ANALYZE-C3', granularity: 'column',
      document: { docId: 'F33', revision: 2, sha256: bench.state.texts['T-F33-2'].sha256 },
      textId: 'T-F33-2', targets: [{ block: 'return', revision: 2 }],
      contactKeys: ['P1|h0|r8'], displayId: 'P2-147',
    },
  },
]
console.log('核验判定：')
for (const v of verdicts) {
  const ev = bench.createConfirmation(v.conf).evaluation
  console.log(`  ${ev.valid ? '【成立】' : '【不成立】'} ${v.label}`)
  for (const e of ev.errors) console.log(`      ✗ [${e.code}] ${e.detail}`)
  if (ev.valid) console.log(`      ✓ 可确认文本：${ev.scope.blocks.map((b) => `“${b.clauseText}”`).join('、')}`)
}
console.log('─'.repeat(64))
console.log(`导入统计：${JSON.stringify(ing, (k, v) => (k === 'travelPlan' || k === 'handoffs' ? undefined : v), 2)}`)
