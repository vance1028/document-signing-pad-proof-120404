// 页面布局、坐标映射与笔序接触分组。
// 该模块不依赖 Node 内置模块，浏览器签批板页面与服务端核验引擎共用同一份规则。
import { containsPoint, rectFromArray } from './geometry.mjs'

// 台架规范页面的逻辑画布（页面像素，zoom=1）。资料里的 clause.bounds / viewport
// 都在这一坐标帧内；P1 校准仿射的输出也落在该帧（已用 data/inputs.json 数值核对）。
export const PAGE = { width: 820, height: 760, marginX: 80 }

// 硬件刻度 -> 页面像素 的校准仿射。
// 依据 protocol.md：penRange=[lo,hi] 为两个轴共用的刻度范围，panelSize 为面板像素，
// scale/offset 为校准。page = (tick-lo)/(hi-lo) * panelSize * scale + offset。
export function mapTickToPage(calibration, panelSize, point) {
  const [tx, ty] = point
  const [rangeLo, rangeHi] = calibration.penRange
  const mapAxis = (t, panelPx, off) =>
    ((t - rangeLo) / (rangeHi - rangeLo)) * panelPx * calibration.scale + off
  return [
    mapAxis(tx, panelSize[0], calibration.offset?.[0] ?? 0),
    mapAxis(ty, panelSize[1], calibration.offset?.[1] ?? 0),
  ]
}

// 页面像素 -> 硬件刻度（签批板页面把指针位置编码回设备刻度时使用，保证往返一致）。
export function encodePageToTick(calibration, panelSize, pagePoint) {
  const [px, py] = pagePoint
  const [rangeLo, rangeHi] = calibration.penRange
  const inv = (p, panelPx, off) =>
    ((p - off) / (panelPx * calibration.scale)) * (rangeHi - rangeLo) + rangeLo
  return [Math.round(inv(px, panelSize[0], calibration.offset?.[0] ?? 0)), Math.round(inv(py, panelSize[1], calibration.offset?.[1] ?? 0))]
}

// 扫描 UTF-8 原文的行与字节区间（不含行尾换行符），用于逐字引用“实际确认的文本”。
export function scanTextLines(text) {
  const lines = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      let end = i
      if (end > start && text[end - 1] === '\r') end -= 1
      lines.push({ index: lines.length, text: text.slice(start, end), charStart: start, charEnd: end })
      start = i + 1
    }
  }
  if (start < text.length) {
    let end = text.length
    if (text[end - 1] === '\r') end -= 1
    lines.push({ index: lines.length, text: text.slice(start, end), charStart: start, charEnd: end })
  }
  return lines
}

// 把资料中的 clause（block + bounds）绑定到原文里的具体行。
// 优先用关键词；否则按“标题行之后的条件行”顺序绑定。
const BLOCK_KEYWORDS = {
  receipt: ['确认收到器材', '收到器材', '器材'],
  return: ['归回', '归还', '退回', '返还', '两日内', '当班'],
  materials: ['器材清单', '清单'],
  damage: ['损坏', '赔偿'],
}

export function bindClauseToLine(clause, lines) {
  const keywords = BLOCK_KEYWORDS[clause.block] || [clause.block]
  for (const kw of keywords) {
    const hit = lines.find((l) => l.text.includes(kw))
    if (hit) return hit
  }
  // 兜底：第一条非标题行对应第一个条件栏。
  const body = lines.filter((l) => l.text.trim().length > 0)
  const idx = Number.isInteger(clause.lineIndex) ? clause.lineIndex : clause.block === 'receipt' ? 1 : 2
  return body[Math.min(idx, body.length - 1)] || null
}

// 为“新加载、未附签批栏清单”的文本生成确定性的版面与签批栏。
// 规则与资料版式风格一致：首行是单据号/标题，其后每个非空行是一条条件栏。
export function autoLayoutColumns(text, opts = {}) {
  const lines = scanTextLines(text).filter((l) => l.text.trim().length > 0)
  const columns = []
  let y = opts.startY ?? 170
  const gap = opts.gap ?? 218
  lines.forEach((line, i) => {
    if (i === 0 && /^[A-Za-z]{0,4}\d{0,4}$/.test(line.text.trim())) return // 单据号标题行
    const block = `clause-${columns.length + 1}`
    columns.push({
      block,
      label: line.text.length > 14 ? line.text.slice(0, 14) + '…' : line.text,
      rev: [opts.revision ?? 1],
      bounds: [PAGE.marginX, y, 640, 150],
      scope: 'independent',
      required: true,
      lineText: line.text,
      lineIndex: line.index,
      auto: true,
    })
    y += gap
  })
  const pageHeight = Math.max(PAGE.height, y + 120)
  return { columns, page: { width: PAGE.width, height: pageHeight } }
}

// 把一帧笔序的硬件坐标换算为页面像素点。
export function frameToPagePoint(frame, calibration, panelSize) {
  return mapTickToPage(calibration, panelSize, frame.point)
}

// 接触（一次设备接触 = 同一 panel+boot+stroke 的帧序列）。
// 关键规则：stroke id 字符串跨 boot 复用时，是两次不同接触，绝不能合并；
// 同一 (panel,boot,stroke,seq) 的重复帧是重传，去重。
export const contactKey = (panel, boot, stroke) => `${panel}|${boot}|${stroke}`

export function groupPenFrames(frames, context = {}) {
  const groups = new Map()
  for (const raw of frames) {
    const f = normalizeFrame(raw)
    const key = contactKey(f.panel, f.boot, f.stroke)
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        panel: f.panel,
        boot: f.boot,
        stroke: f.stroke,
        frames: [],
        seenSeq: new Map(),
        duplicateFrames: 0,
        seqConflict: false,
      })
    }
    const g = groups.get(key)
    const seqKey = `${f.seq}`
    if (g.seenSeq.has(seqKey)) {
      const prev = g.seenSeq.get(seqKey)
      if (JSON.stringify(prev.point) === JSON.stringify(f.point) && prev.phase === f.phase) {
        g.duplicateFrames += 1
        continue // 完全相同的重发帧：幂等去重
      }
      g.seqConflict = true
    }
    g.seenSeq.set(seqKey, f)
    g.frames.push(f)
  }
  const contacts = []
  for (const g of groups.values()) {
    g.frames.sort((a, b) => (a.seq - b.seq) || (a.at - b.at))
    const phases = new Set(g.frames.map((f) => f.phase))
    const complete = phases.has('down') && phases.has('up')
    const cal = context.calibrations?.[g.panel]
    const panelSize = context.panelSizes?.[g.panel]
    const mappedPoints = cal && panelSize
      ? g.frames.map((f) => ({ seq: f.seq, phase: f.phase, tick: f.point, page: frameToPagePoint(f, cal, panelSize) }))
      : g.frames.map((f) => ({ seq: f.seq, phase: f.phase, tick: f.point, page: null }))
    const pagePoints = mappedPoints.map((m) => m.page).filter(Boolean)
    contacts.push({
      key: g.key,
      panel: g.panel,
      boot: g.boot,
      stroke: g.stroke,
      frames: g.frames,
      frameCount: g.frames.length,
      duplicateFrames: g.duplicateFrames,
      seqConflict: g.seqConflict,
      status: complete ? 'complete' : 'half',
      hasDown: phases.has('down'),
      hasUp: phases.has('up'),
      firstAt: g.frames[0]?.at ?? null,
      lastAt: g.frames[g.frames.length - 1]?.at ?? null,
      mappedPoints,
      pagePoints,
    })
  }
  return contacts.sort((a, b) => (a.firstAt ?? 0) - (b.firstAt ?? 0) || a.key.localeCompare(b.key))
}

function normalizeFrame(f) {
  return {
    panel: String(f.panel),
    boot: String(f.boot),
    stroke: String(f.stroke),
    seq: Number(f.seq),
    at: Number(f.at),
    phase: String(f.phase),
    point: [Number(f.point[0]), Number(f.point[1])],
  }
}

// 判断一次接触的全部笔迹点是否落在某签批栏矩形内（允许少量校准误差）。
export function contactInsideColumn(contact, rect, eps = 1.5) {
  if (!contact.pagePoints.length) return false
  return contact.pagePoints.every((p) => containsPoint(rectFromArray(rect), p, eps))
}

// 生成确定性的合成笔迹（纯合成，不含任何真实签名）。
// 在给定签批栏的签名子区域内生成若干笔画的“类签名”折线，返回页面坐标点序列。
export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// 一条醒目的勾选折线（用于“一处勾选只针对一条条件”的轻点/勾）。
export function syntheticCheckPoints(rect, seed = 7) {
  const r = rectFromArray(rect)
  const rnd = mulberry32(seed)
  const x0 = r.x + r.w * (0.18 + rnd() * 0.08)
  const y0 = r.y + r.h * (0.55 + rnd() * 0.1)
  const x1 = x0 + r.w * 0.16
  const y1 = r.y + r.h * (0.72 + rnd() * 0.06)
  const x2 = x1 + r.w * 0.34
  const y2 = r.y + r.h * (0.28 + rnd() * 0.1)
  return [
    [x0, y0],
    [(x0 + x1) / 2, (y0 + y1) / 2 + 2],
    [x1, y1],
    [(x1 + x2) / 2, (y1 + y2) / 2 - 4],
    [x2, y2],
  ]
}

// 多笔画合成签名：三条互不相同的接触（竖折、波浪、底扫），全部留在栏内。
export function syntheticSignatureStrokes(rect, seed = 21) {
  const r = rectFromArray(rect)
  const rnd = mulberry32(seed)
  const padX = Math.min(24, r.w * 0.08)
  const top = r.y + r.h * 0.3
  const bottom = r.y + r.h * 0.82
  const left = r.x + padX
  const right = r.x + r.w - padX
  const strokes = []

  // 笔画 1：起笔竖下带折
  const s1 = []
  const sx = left + rnd() * r.w * 0.1
  for (let i = 0; i <= 6; i++) {
    const t = i / 6
    s1.push([sx + Math.sin(t * 2.2) * 6 + t * 10, top + (bottom - top) * t])
  }
  strokes.push(s1)

  // 笔画 2：中部波浪连笔
  const s2 = []
  const xStart = left + r.w * 0.12
  const xEnd = left + r.w * 0.62
  const midY = (top + bottom) / 2 + rnd() * 8
  for (let i = 0; i <= 10; i++) {
    const t = i / 10
    s2.push([xStart + (xEnd - xStart) * t, midY + Math.sin(t * Math.PI * 3) * r.h * 0.16])
  }
  strokes.push(s2)

  // 笔画 3：底部横扫+上挑
  const s3 = []
  const yBase = bottom - r.h * 0.05
  for (let i = 0; i <= 8; i++) {
    const t = i / 8
    const x = left + r.w * 0.18 + (right - (left + r.w * 0.18)) * t
    const y = yBase + Math.sin(t * Math.PI) * -6 - (t > 0.8 ? (t - 0.8) * r.h * 0.9 : 0)
    s3.push([x, y])
  }
  strokes.push(s3)
  return strokes
}

// 把页面坐标折线编码为设备 JSONL 帧（与 data/inputs.json 的帧字段一致）。
export function buildPenFrames({ panel, boot, strokes, calibration, panelSize, startAt = 1, stepMs = 3 }) {
  const out = []
  let at = startAt
  strokes.forEach((pagePoints, si) => {
    const stroke = `s${si + 1}`
    let seq = 0
    pagePoints.forEach((p, pi) => {
      const tick = encodePageToTick(calibration, panelSize, p)
      const phase = pi === 0 ? 'down' : pi === pagePoints.length - 1 ? 'up' : 'move'
      seq += 1
      out.push({ panel, boot, stroke, seq, at, phase, point: tick })
      at += stepMs
    })
  })
  return out
}

export function framesToJsonl(frames) {
  return frames.map((f) => JSON.stringify(f)).join('\n') + '\n'
}

// 资料中 P1/h1/r8 重连后重发的半条笔迹（仅 down，无 up；新 boot=h1，stroke 复用 r8）。
export function fixtureHalfFrame() {
  return { panel: 'P1', boot: 'h1', stroke: 'r8', seq: 1, at: 110, phase: 'down', point: [1407, 9500] }
}
