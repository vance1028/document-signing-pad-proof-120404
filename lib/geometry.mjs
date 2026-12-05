// 矩形与点的几何工具。所有矩形统一为 { x, y, w, h }，
// 坐标帧为“页面逻辑像素”，区间左闭右开（与 protocol.md 的 viewport 约定一致）。

export function rectFromArray(a) {
  return { x: a[0], y: a[1], w: a[2], h: a[3] }
}

export function rectToArray(r) {
  return [r.x, r.y, r.w, r.h]
}

export function right(r) {
  return r.x + r.w
}

export function bottom(r) {
  return r.y + r.h
}

export function containsPoint(r, p, eps = 0) {
  const [x, y] = p
  return x >= r.x - eps && y >= r.y - eps && x < right(r) + eps && y < bottom(r) + eps
}

// outer 是否完整包含 inner（签批栏必须被实际显示区域看全）。
export function fullyContains(outer, inner, eps = 0) {
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    right(inner) <= right(outer) + eps &&
    bottom(inner) <= bottom(outer) + eps
  )
}

export function intersects(a, b) {
  return a.x < right(b) && right(a) > b.x && a.y < bottom(b) && bottom(a) > b.y
}

export function area(r) {
  return r.w * r.h
}

// 把点集的包围盒算出来，便于在报告中展示笔迹实际落在哪个区域。
export function boundsOfPoints(points) {
  if (!points.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

export function rectsOverlapRatio(a, b) {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(right(a), right(b))
  const y1 = Math.min(bottom(a), bottom(b))
  if (x1 <= x0 || y1 <= y0) return 0
  const inter = (x1 - x0) * (y1 - y0)
  return inter / area(a)
}
