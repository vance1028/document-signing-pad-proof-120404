// npm run build —— 对项目内全部 JS/MJS 做语法检查（零依赖，node --check）。
import { spawnSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = ['server', 'lib', 'scripts', 'web', 'test']
const files = []
for (const d of dirs) {
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (/\.(mjs|js)$/.test(name)) files.push(full)
    }
  }
  const full = path.join(root, d)
  try { walk(full) } catch { /* 目录不存在则跳过 */ }
}
let failed = 0
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
  if (r.status !== 0) {
    failed += 1
    console.error(`语法错误：${path.relative(root, f)}\n${r.stderr}`)
  } else {
    console.log(`ok  ${path.relative(root, f)}`)
  }
}
if (failed) {
  console.error(`\n${failed} 个文件语法检查失败`)
  process.exit(1)
}
console.log(`\n${files.length} 个脚本语法检查通过`)
