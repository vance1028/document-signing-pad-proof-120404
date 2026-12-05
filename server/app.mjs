// 本地办件台架 HTTP 服务：JSON API + 签批板/办事员控制台静态页面。
// 仅绑定 127.0.0.1，零第三方依赖（Node 标准库）。
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ApiError } from '../lib/bench.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '..')
const WEB_DIR = path.join(REPO_ROOT, 'web')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body)
}

function readBody(req, limitBytes = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limitBytes) {
        reject(new ApiError(413, 'body-too-large', `请求体超过 ${limitBytes} 字节`))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req) {
  const buf = await readBody(req)
  if (!buf.length) return {}
  try {
    return JSON.parse(buf.toString('utf8'))
  } catch (e) {
    throw new ApiError(400, 'bad-json', `请求体不是合法 JSON：${e.message}`)
  }
}

async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath)
  if (rel === '/' || rel === '') rel = '/index.html'
  if (rel === '/pad' || rel === '/pad.html') rel = '/pad.html'
  return serveRepoFile(res, rel, WEB_DIR)
}

async function serveRepoFile(res, rel, baseDir) {
  const filePath = path.normalize(path.join(baseDir, decodeURIComponent(rel)))
  if (!filePath.startsWith(baseDir + path.sep) && filePath !== baseDir) {
    sendJson(res, 403, { error: { code: 'forbidden', message: '路径越界' } })
    return
  }
  try {
    const data = await readFile(filePath)
    const ext = path.extname(filePath).toLowerCase()
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
    res.end(data)
  } catch {
    sendJson(res, 404, { error: { code: 'not-found', message: `资源不存在：${rel}` } })
  }
}

export function createAppServer(bench, options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const p = url.pathname
    try {
      if (!p.startsWith('/api/')) {
        if (req.method !== 'GET') return sendJson(res, 405, { error: { code: 'method-not-allowed', message: '静态资源仅支持 GET' } })
        // 浏览器端复用与 Node 相同的布局/坐标/笔迹规则模块
        if (p.startsWith('/lib/')) return await serveRepoFile(res, p.slice('/lib/'.length), path.join(REPO_ROOT, 'lib'))
        return await serveStatic(req, res, p)
      }

      // ---------- 健康与状态 ----------
      if (p === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, station: bench.station, home: bench.home || null, time: new Date().toISOString() })
      }
      if (p === '/api/state' && req.method === 'GET') {
        return sendJson(res, 200, bench.snapshot())
      }
      if (p === '/api/audit' && req.method === 'GET') {
        const s = bench.snapshot()
        return sendJson(res, 200, { events: s.events, queries: s.queries, acks: s.acks })
      }
      if (p === '/api/admin/reset' && req.method === 'POST') {
        await bench.reset()
        return sendJson(res, 200, { ok: true })
      }

      // ---------- 资料与文件 ----------
      if (p === '/api/admin/ingest-materials' && req.method === 'POST') {
        const body = await readJson(req)
        const result = await bench.ingestMaterials({
          materialsPath: body.materialsPath || path.join(repoRoot, 'data', 'inputs.json'),
          assetsDir: body.assetsDir || path.join(repoRoot, 'assets'),
        })
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (p === '/api/admin/load-document' && req.method === 'POST') {
        const body = await readJson(req)
        const result = await bench.loadDocument(body)
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (p === '/api/panels' && req.method === 'POST') {
        const body = await readJson(req)
        return sendJson(res, 200, { ok: true, panel: bench.registerPanel(body) })
      }

      // ---------- 显示链路 ----------
      if (p === '/api/display/send' && req.method === 'POST') {
        const body = await readJson(req)
        return sendJson(res, 200, { ok: true, display: bench.sendDisplay(body) })
      }
      if (p === '/api/display/report' && req.method === 'POST') {
        const body = await readJson(req)
        return sendJson(res, 200, { ok: true, display: bench.recordDisplay(body) })
      }

      // ---------- 笔迹 ----------
      if (p === '/api/pen/frames' && req.method === 'POST') {
        const ct = req.headers['content-type'] || ''
        if (ct.includes('application/x-ndjson') || ct.includes('application/jsonl') || url.searchParams.get('format') === 'jsonl') {
          const buf = await readBody(req)
          const jsonl = buf.toString('utf8')
          const panelId = url.searchParams.get('panel') || undefined
          const result = bench.ingestPen({ jsonl, panelId, boot: url.searchParams.get('boot') || undefined, stroke: url.searchParams.get('stroke') || undefined })
          return sendJson(res, 200, { ok: true, result })
        }
        const body = await readJson(req)
        const result = bench.ingestPen(body)
        return sendJson(res, 200, { ok: true, result })
      }
      if (p === '/api/device/submit' && req.method === 'POST') {
        const body = await readJson(req)
        const result = await bench.deviceSubmit(body)
        return sendJson(res, 200, { ok: true, ...result })
      }

      // ---------- 确认 ----------
      if (p === '/api/confirmations' && req.method === 'POST') {
        const body = await readJson(req)
        const conf = bench.createConfirmation(body)
        return sendJson(res, 200, { ok: true, confirmation: conf })
      }
      const confMatch = p.match(/^\/api\/confirmations\/([^/]+)$/)
      if (confMatch && req.method === 'GET') {
        const conf = bench.state.confirmations[decodeURIComponent(confMatch[1])]
        if (!conf) throw new ApiError(404, 'confirmation-not-found', `确认不存在：${confMatch[1]}`)
        return sendJson(res, 200, { ok: true, confirmation: conf })
      }

      // ---------- 离线袋 ----------
      if (p === '/api/bags/seal' && req.method === 'POST') {
        const body = await readJson(req)
        const bundle = await bench.sealBag(body)
        return sendJson(res, 200, { ok: true, bundle })
      }
      if (p === '/api/bags' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, bags: Object.values(bench.state.bags).map((b) => ({ id: b.id, sealedAt: b.sealedAt, bagDigest: b.bagDigest, packages: b.manifest.packages })) })
      }
      const bagDownload = p.match(/^\/api\/bags\/([^/]+)\/download$/)
      if (bagDownload && req.method === 'GET') {
        const b = bench.state.bags[decodeURIComponent(bagDownload[1])]
        if (!b) throw new ApiError(404, 'bag-not-found', `袋不存在：${bagDownload[1]}`)
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${b.id}.bag.json"`,
        })
        return res.end(JSON.stringify(b, null, 2))
      }
      const bagMatch = p.match(/^\/api\/bags\/([^/]+)$/)
      if (bagMatch && req.method === 'GET') {
        const b = bench.state.bags[decodeURIComponent(bagMatch[1])]
        if (!b) throw new ApiError(404, 'bag-not-found', `袋不存在：${bagMatch[1]}`)
        return sendJson(res, 200, { ok: true, bundle: b })
      }

      // ---------- 收件 ----------
      if (p === '/api/inbox/package' && req.method === 'POST') {
        const body = await readJson(req)
        const result = bench.receivePackage(body.envelope || body.package || body, { station: body.station, arrivalAt: body.arrivalAt })
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (p === '/api/inbox/bundle' && req.method === 'POST') {
        const body = await readJson(req)
        const bundle = body.bundle || body
        const result = bench.receiveBundle(bundle, { station: body.station })
        return sendJson(res, 200, { ok: true, ...result })
      }

      // ---------- 案件 ----------
      if (p === '/api/cases' && req.method === 'POST') {
        const body = await readJson(req)
        return sendJson(res, 200, { ok: true, case: bench.createCase(body) })
      }
      const caseAction = p.match(/^\/api\/cases\/([^/]+)\/(release|complete)$/)
      if (caseAction && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}))
        const [, id, action] = caseAction
        const result = action === 'release'
          ? bench.releaseCase(decodeURIComponent(id), body.station)
          : { case: bench.completeCase(decodeURIComponent(id)) }
        return sendJson(res, 200, { ok: true, ...result })
      }

      // ---------- 回执与查询 ----------
      if (p === '/api/acks' && req.method === 'POST') {
        const body = await readJson(req)
        return sendJson(res, 200, { ok: true, ack: bench.addAck(body) })
      }
      if (p === '/api/query' && req.method === 'POST') {
        const body = await readJson(req).catch(() => ({}))
        const report = bench.query(body.station || bench.station, body.caseId)
        return sendJson(res, 200, { ok: true, report })
      }

      return sendJson(res, 404, { error: { code: 'not-found', message: `无此路由：${req.method} ${p}` } })
    } catch (err) {
      if (err instanceof ApiError) {
        return sendJson(res, err.status, { error: { code: err.code, message: err.message, details: err.details || null } })
      }
      console.error('[bench] 未处理错误：', err)
      return sendJson(res, 500, { error: { code: 'internal', message: String(err?.message || err) } })
    }
  })
  return server
}

export async function listenEphemeral(server, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, resolve)
  })
  const addr = server.address()
  return `http://${addr.address}:${addr.port}`
}

export async function listenPort(server, port, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  return `http://${host}:${server.address().port}`
}
