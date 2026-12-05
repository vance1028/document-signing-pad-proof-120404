// 摘要与确定性序列化。证据袋里每个包的 digest 都是“实际片内容”的 SHA-256。
import { createHash } from 'node:crypto'

export function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256Text(text) {
  return sha256Bytes(Buffer.from(text, 'utf8'))
}

export function sha256Json(value) {
  return sha256Bytes(canonicalStringify(value))
}

// 键排序的确定性 JSON，用于对记录/清单求摘要（不改变记录本身的展示顺序）。
export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(value[k])).join(',') + '}'
}

export function shortDigest(hex, n = 12) {
  return typeof hex === 'string' ? hex.slice(0, n) : ''
}

export function bytesToBase64(bytes) {
  return Buffer.from(bytes).toString('base64')
}

export function base64ToBytes(b64) {
  return Buffer.from(b64, 'base64')
}
