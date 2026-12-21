import { base64ToBytes, bytesToBase64 } from '../../shared/encoding'
import { PluginApiError } from './errors'

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LUT = new Int16Array(128).fill(-1)
for (let i = 0; i < B64_CHARS.length; i++) B64_LUT[B64_CHARS.charCodeAt(i)] = i

function invalid(): never {
  throw new PluginApiError('invalid_value', 'base64Decode expects base64 text')
}

function sextet(code: number): number {
  const value = code < 128 ? B64_LUT[code] : -1
  if (value < 0) invalid()
  return value
}

/** Native fast path for canonical base64, with the guest decoder's exact
 * legacy acceptance for non-canonical padding placement and trailing bits. */
function isCanonicalBase64(input: string, padding: number): boolean {
  const body = input.length - padding
  for (let i = 0; i < body; i++) {
    const code = input.charCodeAt(i)
    if (code >= 128 || B64_LUT[code] < 0) return false
  }
  return true
}

export function decodePluginBase64(input: string): Uint8Array {
  if (input.length === 0) return new Uint8Array(0)
  if (input.length % 4 !== 0) invalid()
  let padding = 0
  if (input.charCodeAt(input.length - 1) === 61) padding++
  if (input.length > 1 && input.charCodeAt(input.length - 2) === 61) padding++
  if (isCanonicalBase64(input, padding)) return base64ToBytes(input)
  const outLen = (input.length >>> 2) * 3 - padding
  if (outLen < 0) invalid()
  const out = new Uint8Array(outLen)
  let outAt = 0
  for (let i = 0; i < input.length; i += 4) {
    const c0 = input.charCodeAt(i)
    const c1 = input.charCodeAt(i + 1)
    const c2 = input.charCodeAt(i + 2)
    const c3 = input.charCodeAt(i + 3)
    const v0 = sextet(c0)
    const v1 = sextet(c1)
    const last = i + 4 === input.length
    const v2 = c2 === 61 && last ? 0 : sextet(c2)
    const v3 = c3 === 61 && last ? 0 : sextet(c3)
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outAt < outLen) out[outAt++] = (triple >>> 16) & 255
    if (outAt < outLen) out[outAt++] = (triple >>> 8) & 255
    if (outAt < outLen) out[outAt++] = triple & 255
  }
  return out
}

export function encodePluginBase64(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
}

