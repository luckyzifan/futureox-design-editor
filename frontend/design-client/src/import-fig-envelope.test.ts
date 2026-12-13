import { expect, test } from 'vitest'
import { decodeFig } from './import-fig'
function raw(parts: number[][]) {
  const out = new Uint8Array(12 + parts.reduce((n, part) => n + 4 + part.length, 0))
  out.set(new TextEncoder().encode('fig-kiwi'))
  const view = new DataView(out.buffer)
  view.setUint32(8, 106, true)
  let at = 12
  for (const part of parts) { view.setUint32(at, part.length, true); out.set(part, at + 4); at += 4 + part.length }
  return out
}
test('raw FIG rejects >16 segments and trailing partial bytes before attempting decompression', () => {
  expect(() => decodeFig(raw(Array.from({ length: 17 }, () => [255])))).toThrow('分段过多')
  const two = raw([[255], [255]])
  const trailing = new Uint8Array(two.length + 2)
  trailing.set(two)
  expect(() => decodeFig(trailing)).toThrow('分段长度缺失')
})
test('raw FIG rejects incomplete second segment before attempting decompression', () => {
  const bytes = raw([[255], [255]])
  expect(() => decodeFig(bytes.subarray(0, bytes.length - 1))).toThrow('分段长度无效')
})
test('raw FIG rejects empty segment', () => {
  expect(() => decodeFig(raw([[], [255]]))).toThrow('分段长度无效')
})

// Exercise the actual decoder, not merely structural preflight. No generated JS.
import { deflateSync } from 'fflate'
import { encodeBinarySchema, parseSchema } from 'kiwi-schema'
const schema = () => Array.from(deflateSync(encodeBinarySchema(parseSchema('message Message {}'))))
const zstdMessage = (declared = 1) => [0x28, 0xb5, 0x2f, 0xfd, 0x20, declared, 9, 0, 0, 0]
test('raw FIG uses interpreted schema and one bounded Zstd frame', () => {
  expect(decodeFig(raw([schema(), zstdMessage()])).data).toEqual({})
})
test('Zstd actual length must equal declared content length', () => {
  expect(() => decodeFig(raw([schema(), zstdMessage(2)]))).toThrow('内容长度不符')
})
test('raw FIG rejects trailing bytes inside deflated schema segment', () => {
  expect(() => decodeFig(raw([[...schema(), 0], zstdMessage()]))).toThrow('压缩边界')
})


test('raw FIG admits legitimate high-ratio DEFLATE/Zstd segments within byte budget (#2817)', () => {
  expect(decodeFig(raw([schema(), Array.from(deflateSync(new Uint8Array(10000)))])).data).toEqual({})
  // 2-byte frame content size (flags 0x60 => singleSegment + FCS=2 => +256 => 256 + 1 + 15*256 = 4097 bytes)
  const rle = [0x28, 0xb5, 0x2f, 0xfd, 0x60, 1, 15, 11, 128, 0, 0]
  expect(decodeFig(raw([schema(), rle])).data).toEqual({})
})
test('raw FIG rejects Zstd declared content size exceeding byte limit before decompression', () => {
  // 8-byte FCS declaring 0x1_0000_0000 (4 GiB) exceeds kiwiData budget before fzstd allocates.
  const huge = [0x28, 0xb5, 0x2f, 0xfd, 0xe0, 0, 0, 0, 0, 1, 0, 0, 0, 0x01, 0x00, 0x00]
  expect(() => decodeFig(raw([schema(), huge]))).toThrow('内容长度超限')
})
