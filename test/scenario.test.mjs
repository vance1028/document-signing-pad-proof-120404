// 完整端到端演练作为测试：双 HTTP 台架、乱序袋、半笔、补签、整页签批、
// 旧袋不可变与跨站查询，全部不变量必须通过。
import test from 'node:test'
import assert from 'node:assert/strict'
import { runScenario } from '../lib/scenario.mjs'

test('办件台架完整剧本：证据边界、离线交接与跨站核验', { timeout: 60000 }, async () => {
  const result = await runScenario({ logger: () => {} })
  if (result.fatal) {
    assert.fail('演练异常中断：' + result.fatal)
  }
  const failed = result.checks.filter((c) => !c.ok)
  if (failed.length) {
    assert.fail('核对项失败：\n' + failed.map((c) => `  ✗ ${c.name} —— ${c.detail}`).join('\n'))
  }
  assert.ok(result.checks.length >= 70, `核对项数量异常：${result.checks.length}`)
})
