// 服务端（无浏览器）生成的“裁切后的签批显示”矢量截图：
// 按实显视口 viewBox 裁切，画出原文条件文本、签批栏框与视口边界。
// 其字节作为 display 包的 screenshot 证据留存并计算 SHA-256。
import { buildPageModel, escapeXml } from './page-view.mjs'

export function renderCropSvg({ text, columns = [], viewport, meta = {} }) {
  const [vx, vy, vw, vh] = viewport
  const model = buildPageModel({ text, columns })
  const out = []
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(vw)}" height="${Math.round(vh)}" viewBox="${vx} ${vy} ${vw} ${vh}" font-family="'Noto Sans CJK SC','Source Han Sans SC','SimHei','Microsoft YaHei',sans-serif">`,
  )
  out.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#fbfaf5"/>`)
  out.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="none" stroke="#0f766e" stroke-width="2"/>`)

  for (const it of model.items) {
    const weight = it.weight ? `font-weight="${it.weight}"` : ''
    out.push(
      `<text x="${it.x}" y="${it.y}" font-size="${it.fontSize}" ${weight} fill="#1a1a1a">${escapeXml(it.text)}</text>`,
    )
  }

  for (const c of columns) {
    const [x, y, w, h] = c.bounds
    const isSign = c.block === '__pageSign'
    const stroke = isSign ? '#7c3aed' : '#b45309'
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${stroke}11" stroke="${stroke}" stroke-width="1.6" stroke-dasharray="8 6"/>`)
    const label = c.label || c.block
    out.push(`<text x="${x + 8}" y="${y + 18}" font-size="13" fill="${stroke}" font-weight="700">${escapeXml(label)} · ${c.block}</text>`)
  }

  const caption = `实显裁切视口 [${viewport.join(',')}]${meta.session ? ` · 会话 ${escapeXml(meta.session)}` : ''}${meta.doc ? ` · ${escapeXml(meta.doc)}` : ''}`
  out.push(`<rect x="${vx + 8}" y="${vy + vh - 30}" width="${Math.min(vw - 16, caption.length * 13 + 24)}" height="22" rx="4" fill="#0f766e" opacity="0.92"/>`)
  out.push(`<text x="${vx + 20}" y="${vy + vh - 14}" font-size="12" fill="#ffffff">${escapeXml(caption)}</text>`)
  out.push('</svg>')
  return out.join('\n') + '\n'
}
