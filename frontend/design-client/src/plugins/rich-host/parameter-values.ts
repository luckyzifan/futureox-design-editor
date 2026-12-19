import { PluginApiError } from './errors'

export type PluginParameterValue = string | boolean | number | null
  | readonly PluginParameterValue[] | { readonly [key: string]: PluginParameterValue }

/** A finite JSON tree; navigation results are data only, not live guest objects. */
export function isPluginParameterValue(value: unknown): value is PluginParameterValue {
  let visited = 0
  let remaining = 16_384
  function visit(value: unknown, depth: number): boolean {
    if (++visited > 256 || depth > 8) return false
    if (value === null || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'string') return (remaining -= value.length) >= 0
    if (typeof value !== 'object') return false
    if (Array.isArray(value)) return value.length <= 64 && Array.from(value).every(item => visit(item, depth + 1))
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) return false
    const fields = Object.entries(value)
    return fields.length <= 64 && fields.every(([key, entry]) =>
      (remaining -= key.length) >= 0 && visit(entry, depth + 1))
  }
  return visit(value, 0)
}

export function parameterValues(value: Readonly<Record<string, PluginParameterValue>> | null | undefined) {
  if (value == null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', 'Plugin parameters must be an object')
  const entries = Object.entries(value)
  for (const [, entry] of entries) {
    if (typeof entry !== 'string' && !isPluginParameterValue(entry))
      throw new PluginApiError('invalid_value', 'Plugin parameter values must be bounded JSON data')
  }
  return Object.fromEntries(entries)
}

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
