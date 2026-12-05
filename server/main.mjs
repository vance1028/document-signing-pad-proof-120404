// 台架入口：npm start 启动办事员控制台 + 模拟签批板。
// 默认仅监听本机 127.0.0.1:8787，可用 PORT / HOST / BENCH_HOME / BENCH_STATION 覆盖。
import { createBench } from '../lib/bench.mjs'
import { createAppServer, listenPort, REPO_ROOT } from './app.mjs'
import path from 'node:path'

const port = Number(process.env.PORT || 8787)
const host = process.env.HOST || '127.0.0.1'
const home = process.env.BENCH_HOME || new URL('../.bench', import.meta.url).pathname
const station = process.env.BENCH_STATION || 'window-1'

const bench = await createBench({ home, station })

// 首次启动（空台架）自动载入随仓库提供的设备资料，打开控制台/签批板即可演练；
// 已有状态目录时保持现状，也可在控制台点“载入设备资料”重新导入。
if (Object.keys(bench.state.panels).length === 0) {
  const ing = await bench.ingestMaterials({
    materialsPath: path.join(REPO_ROOT, 'data', 'inputs.json'),
    assetsDir: path.join(REPO_ROOT, 'assets'),
  })
  console.log(`已自动载入设备资料：面板 ${ing.panels.length}、原文 ${ing.texts.length}、显示 ${ing.displays.length}、接触 ${ing.contacts.length}`)
}

const server = createAppServer(bench)
const url = await listenPort(server, port, host)

console.log('────────────────────────────────────────────────────────')
console.log('  实体签批板页面见证与离线交付 · 本地办件台架')
console.log(`  站点：${station}    状态目录：${home}`)
console.log(`  办事员控制台：${url}/`)
console.log(`  模拟签批板：  ${url}/pad.html`)
console.log('  演练脚本：    npm run demo')
console.log('────────────────────────────────────────────────────────')

const shutdown = async () => {
  console.log('\n台架关闭中…')
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
