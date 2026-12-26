import test from 'node:test'
import assert from 'node:assert/strict'
import { JsonLineReader, isRecord, isRequestId } from '../src/framing.mjs'

function fixture(maxBytes = 256) {
  const lines = [], errors = []
  const reader = new JsonLineReader({ maxBytes, onLine: line => lines.push(line), onError: (error, kind) => errors.push({ message: error.message, kind }) })
  return { reader, lines, errors }
}
test('framing handles split UTF-8 and multiple lines', () => {
  const { reader, lines, errors } = fixture()
  const bytes = Buffer.from('{"text":"设计"}\n{}\r\n')
  for (const byte of bytes) reader.push(Buffer.from([byte]))
  assert.deepEqual(lines, ['{"text":"设计"}', '{}\r'])
  assert.deepEqual(errors, [])
})
test('oversized message is discarded through newline, then framing recovers', () => {
  const { reader, lines, errors } = fixture()
  reader.push(Buffer.alloc(200, 97)); reader.push(Buffer.alloc(200, 97)); reader.push(Buffer.from('\n{}\n'))
  assert.deepEqual(lines, ['{}'])
  assert.equal(errors.length, 1)
  assert.equal(errors[0].kind, 'size')
  assert(reader.buffer.length <= 256)
})
test('invalid UTF-8 rejected and unfinished EOF rejected', () => {
  const { reader, lines, errors } = fixture()
  reader.push(Buffer.from([0xff, 10])); reader.push(Buffer.from('{')); reader.end()
  assert.deepEqual(lines, [])
  assert.equal(errors.length, 2)
})
test('complete-line fast path carries exact wire byte counts for CRLF and multibyte UTF-8', () => {
  const frames = []
  const reader = new JsonLineReader({ maxBytes: 256, onLine: (line, bytes) => frames.push([line, bytes]), onError: () => assert.fail('unexpected error') })
  const input = Buffer.from('{"text":"设计"}\r\n{"text":"ok"}\n')
  reader.push(input)
  assert.deepEqual(frames, [
    ['{"text":"设计"}\r', Buffer.byteLength('{"text":"设计"}\r')],
    ['{"text":"ok"}', Buffer.byteLength('{"text":"ok"}')],
  ])
  const split = []
  const splitReader = new JsonLineReader({ maxBytes: 256, onLine: (line, bytes) => split.push([line, bytes]), onError: () => assert.fail('unexpected error') })
  for (const byte of input) splitReader.push(Buffer.from([byte]))
  assert.deepEqual(split, frames)
})


test('large split lines release the oversized growth buffer after completion or discard', () => {
  const line = 'x'.repeat(400 * 1024)
  const lines = [], errors = []
  const reader = new JsonLineReader({ maxBytes: 2 * 1024 * 1024, onLine: (value, bytes) => lines.push([value.length, bytes]), onError: (error, kind) => errors.push({ message: error.message, kind }) })
  const bytes = Buffer.from(line + '\n')
  reader.push(bytes.subarray(0, 300 * 1024))
  assert(reader.buffer.length > 256 * 1024)
  reader.push(bytes.subarray(300 * 1024))
  assert.deepEqual(lines, [[line.length, line.length]])
  assert.equal(errors.length, 0)
  assert(reader.buffer.length <= 64 * 1024)

  const oversized = new JsonLineReader({ maxBytes: 1024 * 1024, onLine: () => assert.fail('unexpected line'), onError: (error, kind) => errors.push({ message: error.message, kind }) })
  oversized.push(Buffer.alloc(400 * 1024, 97))
  assert(oversized.buffer.length <= 1024 * 1024)
  oversized.push(Buffer.alloc(700 * 1024, 97))
  assert(oversized.discarding)
  oversized.push(Buffer.from('\n'))
  assert(oversized.buffer.length <= 64 * 1024)
  assert.equal(errors.at(-1).kind, 'size')
})

test('only plain JSON records and bounded control-free request identifiers pass the wire guards', () => {
  for (const value of [new Map(), new Date(), Buffer.of(1), [], Object.create({ x: 1 })]) assert.equal(isRecord(value), false)
  for (const value of [{}, Object.create(null)]) assert.equal(isRecord(value), true)
  for (const id of ['bad\nid', 'bad\0id', '\u202eabc', 'a\u2028b']) assert.equal(isRequestId(id), false)
  for (const id of [0, 'abc-123', '设计']) assert.equal(isRequestId(id), true)
})
