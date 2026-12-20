export function unpackHostBinaryMessage(value: unknown, depth = 0): unknown {
  if (depth > 32 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => unpackHostBinaryMessage(item, depth + 1))
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.length === 1 && keys[0] === '__futureox_u8__' && typeof rec.__futureox_u8__ === 'string') {
    const binary = atob(rec.__futureox_u8__)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  }
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    out[key] = unpackHostBinaryMessage(rec[key], depth + 1)
  }
  return out
}
