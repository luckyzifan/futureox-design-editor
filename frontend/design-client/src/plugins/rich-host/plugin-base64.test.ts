import { expect, test } from 'vitest'
import { bytesToBase64 } from '../../shared/encoding'
import { decodePluginBase64, encodePluginBase64 } from './plugin-base64'

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LUT = new Int16Array(128).fill(-1)
for (let i = 0; i < B64_CHARS.length; i++) B64_LUT[B64_CHARS.charCodeAt(i)] = i

/** The pre-bridge guest decoder, kept as the exact acceptance oracle. */
function legacyBase64DecodeLocal(input: string): Uint8Array {
  const text = String(input)
  if (text.length === 0) return new Uint8Array(0)
  if (text.length % 4 !== 0) throw new Error('invalid_value: base64Decode expects base64 text')
  let padding = 0
  if (text.charCodeAt(text.length - 1) === 61) padding++
  if (text.length > 1 && text.charCodeAt(text.length - 2) === 61) padding++
  const outLen = (text.length >>> 2) * 3 - padding
  const out = new Uint8Array(outLen)
  let o = 0
  for (let i = 0; i < text.length; i += 4) {
    const c0 = text.charCodeAt(i)
    const c1 = text.charCodeAt(i + 1)
    const c2 = text.charCodeAt(i + 2)
    const c3 = text.charCodeAt(i + 3)
    const v0 = c0 < 128 ? B64_LUT[c0] : -1
    const v1 = c1 < 128 ? B64_LUT[c1] : -1
    const v2 = c2 === 61 && i + 4 === text.length ? 0 : (c2 < 128 ? B64_LUT[c2] : -1)
    const v3 = c3 === 61 && i + 4 === text.length ? 0 : (c3 < 128 ? B64_LUT[c3] : -1)
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) throw new Error('invalid_value: base64Decode expects base64 text')
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (o < outLen) out[o++] = (triple >>> 16) & 255
    if (o < outLen) out[o++] = (triple >>> 8) & 255
    if (o < outLen) out[o++] = triple & 255
  }
  return out
}

function outcome(input: string): { ok: true; bytes: number[] } | { ok: false; message: string } {
  try {
    return { ok: true, bytes: Array.from(legacyBase64DecodeLocal(input)) }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

test('host base64 decoder keeps the guest acceptance set and exact bytes', () => {
  const corpus = [
    '', 'AA==', 'AAA=', 'AAAA', 'AB==', 'A/==', 'AA=A', 'AA=B', 'A===', 'AA=A=', 'AAA==',
    'AA AA', 'AAA\n', 'éééé', '////', '++++', 'Zg==', 'Zm8=', 'Zm9v', 'Zm9vYg==', 'Zm9vYmE=',
    'Zm9vYmFy', 'A', 'AAA', '##==', 'AAAA====', 'AAAAA===', 'AAA=AAAA', 'AA==AA==',
  ]
  for (let len = 0; len <= 128; len++) {
    const bytes = new Uint8Array(len)
    let seed = 0x9e3779b9 ^ len
    for (let i = 0; i < len; i++) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      bytes[i] = seed & 255
    }
    corpus.push(bytesToBase64(bytes))
    if (len > 0) {
      const padded = bytesToBase64(bytes)
      corpus.push(padded.replace(/=+$/, ''), `${padded}AAAA`, `${padded.slice(0, -1)}A`)
    }
  }
  for (const input of corpus) {
    const expected = outcome(input)
    if (expected.ok) {
      expect(Array.from(decodePluginBase64(input)), input).toEqual(expected.bytes)
    } else {
      let message = ''
      try {
        decodePluginBase64(input)
      } catch (error) {
        const plugin = error as { code?: string; message?: string }
        message = plugin.code ? `${plugin.code}: ${plugin.message}` : String(error)
      }
      expect(message, input).toBe(expected.message)
    }
  }
})

test('host base64 bridge roundtrips multi-megabyte canonical payloads', () => {
  const bytes = new Uint8Array(2 * 1024 * 1024)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >>> 7)) & 255
  const encoded = encodePluginBase64(bytes)
  expect(encoded.length).toBe(Math.ceil(bytes.length / 3) * 4)
  expect(encoded.length).toBe(bytesToBase64(bytes).length)
  const decoded = decodePluginBase64(encoded)
  expect(decoded.length).toBe(bytes.length)
  expect(decoded[0]).toBe(bytes[0])
  expect(decoded[bytes.length - 1]).toBe(bytes[bytes.length - 1])
  expect(decoded.every((value, index) => value === bytes[index])).toBe(true)
})
