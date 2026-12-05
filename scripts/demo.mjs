#!/usr/bin/env node
// npm run demo —— 运行完整本地办件演练（双窗口 + 离线袋 + 合成笔迹），
// 所有关键不变量以断言形式核对，任一失败则退出码非 0。
import { runScenario } from '../lib/scenario.mjs'

const result = await runScenario({ logger: (m) => console.log(m) })
console.log('\n========================================')
console.log(`演练核对项：${result.checks.filter((c) => c.ok).length}/${result.checks.length} 通过`)
if (result.fatal) {
  console.error('演练因异常中断：', result.fatal)
  process.exit(1)
}
const failed = result.checks.filter((c) => !c.ok)
if (failed.length) {
  console.error('\n失败项：')
  for (const c of failed) console.error(`  ✗ ${c.name} —— ${c.detail}`)
  process.exit(1)
}
console.log('全部不变量核对通过：台架可用于窗口加载文件、实显切换、合成收笔、离线袋交接与跨站核验。')
process.exit(0)
