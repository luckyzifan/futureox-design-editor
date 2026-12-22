import { expect, test } from 'vitest'
import { base64ToBytes, bytesToBase64, canonicalBase64DecodedLength, utf8ByteLength } from './encoding'

test('utf8ByteLength matches TextEncoder for ASCII, multibyte and lone surrogate inputs', () => {
  const samples = [
    '', 'ascii', 'é', '中文', '😀', '\ud800', '\udc00', 'a\ud800b',
    'a\udc00b', '\ud83d\ude00', '\u0000\u007f\u0080\u07ff\u0800\uffff',
    'line\nbreak\t"quote"\\',
  ]
  for (const sample of samples) {
    expect(utf8ByteLength(sample)).toBe(new TextEncoder().encode(sample).byteLength)
  }
  let state = 0x12345678
  for (let sample = 0; sample < 200; sample += 1) {
    let value = ''
    for (let i = 0; i < 64; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      value += String.fromCharCode(state & 0xffff)
    }
    expect(utf8ByteLength(value)).toBe(new TextEncoder().encode(value).byteLength)
  }
  for (const offset of [4095, 8191]) {
    const prefix = 'a'.repeat(offset)
    const value = prefix + '😀' + '中文'.repeat(9000) + '\ud800'
    expect(utf8ByteLength(value)).toBe(new TextEncoder().encode(value).byteLength)
  }
  expect(utf8ByteLength('😀'.repeat(4096))).toBe(new TextEncoder().encode('😀'.repeat(4096)).byteLength)
})

test('canonicalBase64DecodedLength matches strict btoa(atob()) canonical validation', () => {
  const alphabet = ['A', 'B', '/', '+', '=']
  let checked = 0
  for (let length = 0; length <= 4; length += 1) {
    const total = alphabet.length ** length
    for (let index = 0; index < total; index += 1) {
      let value = ''
      let remaining = index
      for (let i = 0; i < length; i += 1) {
        value += alphabet[remaining % alphabet.length]
        remaining = Math.floor(remaining / alphabet.length)
      }
      let canonical = false
      let decodedLength = 0
      try {
        canonical = value.length > 0 && btoa(atob(value)) === value
        if (canonical) decodedLength = base64ToBytes(value).length
      } catch {
        canonical = false
      }
      expect(canonicalBase64DecodedLength(value) === null).toBe(!canonical)
      if (canonical) expect(canonicalBase64DecodedLength(value)).toBe(decodedLength)
      checked += 1
    }
  }
  expect(checked).toBe(781)
  for (const value of ['AAAA', 'AAA=', 'AA==', 'AQ==', 'AB==', 'AAB=', 'UEsDBBQ=', '====', 'A===', '=AAA']) {
    expect(canonicalBase64DecodedLength(value) !== null).toBe(['AAAA', 'AAA=', 'AA==', 'AQ==', 'UEsDBBQ='].includes(value))
  }
  for (const bytes of [new Uint8Array([]), new Uint8Array([0]), new Uint8Array([0, 1]), new Uint8Array([1, 2, 3]), new Uint8Array([255, 254, 253, 252])]) {
    const encoded = bytesToBase64(bytes)
    if (!encoded.length) continue
    expect(canonicalBase64DecodedLength(encoded)).toBe(bytes.length)
  }

  expect(canonicalBase64DecodedLength('A'.repeat(4096) + 'AA==')).toBe(3072 + 1)
  expect(canonicalBase64DecodedLength('A'.repeat(4096) + 'AB==')).toBeNull()
  expect(canonicalBase64DecodedLength('A'.repeat(4094) + 'B=')).toBeNull()
  expect(canonicalBase64DecodedLength('A'.repeat(4094) + 'A=')).toBe(3071)
  expect(canonicalBase64DecodedLength('A'.repeat(2000) + '!AAA')).toBeNull()
})
