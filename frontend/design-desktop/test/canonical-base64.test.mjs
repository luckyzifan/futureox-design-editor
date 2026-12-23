import assert from 'node:assert/strict'
import test from 'node:test'
import { canonicalBase64DecodedLength } from '../src/canonical-base64.mjs'
import { canonicalBase64DecodedLength as reference } from '../src/document-transport.mjs'

test('canonical base64 length matches the transport validator and Buffer canonicals', () => {
  const invalid = ['', 'A', 'AAA', 'A===', '====', 'AA=A', 'AAAA====', 'AB==', 'AAB=', 'AA== ', ' AA==', 'AA==\n', 'A A A A', 'éAAA']
  for (const value of invalid) assert.equal(canonicalBase64DecodedLength(value), -1, JSON.stringify(value))
  for (const value of ['AA==', 'AQ==', 'AAA=', 'AAAA', 'AB==', 'ABC=', 'SGVsbG8=', 'aGVsbG8gd29ybGQ=']) {
    const decoded = Buffer.from(value, 'base64')
    const expected = decoded.toString('base64') === value ? decoded.length : -1
    assert.equal(canonicalBase64DecodedLength(value), expected, value)
    assert.equal(canonicalBase64DecodedLength(value), reference(value), value)
  }
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let round = 0; round < 300; round++) {
    const length = (next() % 1000) + 1
    let text = ''
    for (let i = 0; i < length; i++) text += alphabet[next() % alphabet.length]
    if (round % 3) {
      const pad = round % 3 === 2 ? 2 : 1
      text = text.slice(0, Math.floor(length / 4) * 4 - pad) + '='.repeat(pad)
    }
    if (round % 5 === 0) text += '='
    if (round % 7 === 0) text = text.slice(0, Math.max(0, text.length - 1)) + '!'
    const actual = canonicalBase64DecodedLength(text), oracle = reference(text)
    assert.equal(actual, oracle, `round ${round} length ${text.length}`)
    if (actual >= 0) {
      const bytes = Buffer.from(text, 'base64')
      assert.equal(bytes.length, actual)
      assert.equal(bytes.toString('base64'), text)
    }
  }
})
