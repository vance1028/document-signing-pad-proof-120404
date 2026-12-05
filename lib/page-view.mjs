// 页面渲染模型：把原文行与签批栏统一成一份确定性的版面坐标。
// 浏览器签批板用它摆 DOM；服务端 SVG 裁切证据用它画矢量截图，
// 保证“办事人看到的页面”和“袋里的裁切显示证据”是同一套坐标。
import { scanTextLines } from './layout.mjs'

export const FONT = { title: 30, clause: 25, meta: 13 }

export function buildPageModel({ text, columns = [], pageWidth = 820 }) {
  const lines = scanTextLines(text)
  const colByBlock = new Map(columns.map((c) => [`${c.docId ?? ''}@${c.revision ?? ''}#${c.block}`, c]))
  const items = []

  // 首行单据号/标题：放在页面顶部。
  const titleLine = lines[0]
  if (titleLine) {
    items.push({ kind: 'title', text: titleLine.text, x: 80, y: 72, fontSize: FONT.title, weight: 700 })
  }

  // 每条签批栏绑定的原文条件行，文字排在栏框上部，其余区域为勾选/签名区。
  for (const c of columns) {
    if (c.block === '__pageSign' || !c.clauseText) continue
    const [x, y, w] = c.bounds
    items.push({
      kind: 'clause',
      text: c.clauseText,
      x: x + 16,
      y: y + 44,
      fontSize: FONT.clause,
      weight: 500,
      block: c.block,
      box: c.bounds,
      maxWidth: w - 32,
    })
  }

  // 若存在未被栏位绑定的正文行（例如新加载文件的自动排版），按行补排。
  const boundTexts = new Set(columns.map((c) => c.clauseText).filter(Boolean))
  let freeY = 120
  for (const line of lines.slice(1)) {
    if (boundTexts.has(line.text)) continue
    if (!line.text.trim()) continue
    items.push({ kind: 'clause', text: line.text, x: 80, y: freeY, fontSize: FONT.clause, weight: 400 })
    freeY += 52
  }

  const maxBottom = columns.reduce((m, c) => Math.max(m, c.bounds?.[1] + c.bounds?.[3] || 0), 0)
  const height = Math.max(760, maxBottom + 120)
  return { width: pageWidth, height, items }
}

export function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
