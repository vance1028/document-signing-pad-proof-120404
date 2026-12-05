// 离线回执袋：袋由若干“包”组成，每个包以 bag/kind/id/digest 标识
// （对应 protocol.md 的交付字段）。digest 是实际片内容字节的 SHA-256。
// 袋一旦封存即不可变；追加新页只能另封新袋，旧袋永远按原内容可查证。
import { sha256Bytes, canonicalStringify, bytesToBase64, base64ToBytes } from './digest.mjs'

export const BAG_FORMAT = 'signing-bag/1'

// 构造一个包信封。contentBytes 是该片的实际字节（原文就是文件字节，
// 笔迹节就是 UTF-8 JSONL，实显/确认/说明是规范化 JSON）。
export function makePackage({ bag, kind, id, contentBytes, mediaType = 'application/json', meta = {} }) {
  const digest = sha256Bytes(contentBytes)
  return {
    bag,
    kind, // text | display | pen | notice | handoff
    id,
    digest,
    mediaType,
    encoding: 'base64',
    contentBase64: bytesToBase64(contentBytes),
    ...meta,
  }
}

export function packageContentBytes(pkg) {
  if (pkg.contentBase64) return base64ToBytes(pkg.contentBase64)
  return Buffer.from(pkg.content ?? '', 'utf8')
}

export function verifyPackage(pkg) {
  const actual = sha256Bytes(packageContentBytes(pkg))
  return actual === pkg.digest
}

// 把任意 JSON 记录做成包（摘要基于规范化 JSON 字节）。
export function jsonPackage({ bag, kind, id, record, mediaType = 'application/json' }) {
  const bytes = Buffer.from(canonicalStringify(record), 'utf8')
  return makePackage({ bag, kind, id, contentBytes: bytes, mediaType })
}

// 笔迹节包：内容必须是设备来件的原始 UTF-8 JSONL 字节。
export function penPackage({ bag, id, jsonl }) {
  return makePackage({
    bag,
    kind: 'pen',
    id,
    contentBytes: Buffer.from(jsonl, 'utf8'),
    mediaType: 'application/x-ndjson',
  })
}

// 原文包：内容是原文文件的真实字节（digest 与资料里的 document.sha256 同一算法）。
export function textPackage({ bag, id, bytes }) {
  return makePackage({ bag, kind: 'text', id, contentBytes: bytes, mediaType: 'text/plain' })
}

export function sealBag({ id, packages, sealedAt, note = '' }) {
  const manifestPackages = packages.map((p) => ({ bag: p.bag, kind: p.kind, id: p.id, digest: p.digest }))
  const manifest = {
    format: BAG_FORMAT,
    bag: id,
    sealedAt,
    note,
    packages: manifestPackages,
  }
  const bagDigest = sha256Bytes(Buffer.from(canonicalStringify(manifestPackages), 'utf8'))
  return {
    format: BAG_FORMAT,
    id,
    sealedAt,
    note,
    bagDigest,
    manifest,
    packages,
  }
}

export function verifyBagBundle(bundle) {
  const problems = []
  if (!bundle || bundle.format !== BAG_FORMAT) problems.push('袋格式标记不符')
  const byKey = new Map()
  for (const p of bundle.packages ?? []) {
    const key = `${p.bag}/${p.kind}/${p.id}`
    if (byKey.has(key)) problems.push(`包重复：${key}`)
    byKey.set(key, p)
    if (!verifyPackage(p)) problems.push(`包摘要不符：${key}`)
    const m = bundle.manifest?.packages?.find((x) => x.bag === p.bag && x.kind === p.kind && x.id === p.id)
    if (!m || m.digest !== p.digest) problems.push(`清单摘要不符：${key}`)
  }
  for (const m of bundle.manifest?.packages ?? []) {
    if (!byKey.has(`${m.bag}/${m.kind}/${m.id}`)) problems.push(`清单列出但袋内缺包：${m.kind}/${m.id}`)
  }
  const recomputed = sha256Bytes(Buffer.from(canonicalStringify(bundle.manifest.packages), 'utf8'))
  if (bundle.bagDigest && recomputed !== bundle.bagDigest) problems.push('袋总摘要不符（袋可能被改动）')
  return { ok: problems.length === 0, problems }
}

// 资料 bagTravel 式的轻量清单条目（用于审计/展示到达窗口）。
export function travelEntry(pkg, window = null) {
  const e = { bag: pkg.bag, kind: pkg.kind, id: pkg.id, digest: pkg.digest }
  if (window) e.window = window
  return e
}
