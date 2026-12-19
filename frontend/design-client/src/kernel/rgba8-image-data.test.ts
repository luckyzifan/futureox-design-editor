import { afterAll, beforeAll, expect, test } from 'vitest'
import { rgba8ImageData } from './rgba8-image-data'

class TestImageData {
  constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
}

const imageDataDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ImageData')

beforeAll(() => {
  Object.defineProperty(globalThis, 'ImageData', { configurable: true, writable: true, value: TestImageData })
})

afterAll(() => {
  if (imageDataDescriptor) Object.defineProperty(globalThis, 'ImageData', imageDataDescriptor)
  else delete (globalThis as { ImageData?: unknown }).ImageData
})

test('an ordinary ArrayBuffer keeps its backing buffer, byteOffset and byteLength', () => {
  const raw = new Uint8Array(2 * 2 * 4 + 8)
  for (let i = 0; i < raw.length; i++) raw[i] = i
  const bytes = raw.subarray(4, 4 + 2 * 2 * 4)
  const image = rgba8ImageData(bytes, 2, 2)
  expect(image).toBeInstanceOf(TestImageData)
  expect(image.data).toBeInstanceOf(Uint8ClampedArray)
  expect(image.data.buffer).toBe(bytes.buffer)
  expect(image.data.byteOffset).toBe(4)
  expect(image.data.byteLength).toBe(16)
  expect(image.data.length).toBe(16)
  expect([...image.data]).toEqual([...bytes])
  bytes[0] = 99
  expect(image.data[0]).toBe(99)
  expect(bytes.byteLength).toBe(16)
})

test('a SharedArrayBuffer keeps an independent snapshot', () => {
  if (typeof SharedArrayBuffer !== 'function') return
  const shared = new Uint8Array(new SharedArrayBuffer(16))
  for (let i = 0; i < shared.length; i++) shared[i] = i
  const image = rgba8ImageData(shared, 2, 2)
  expect(image.data.buffer).not.toBe(shared.buffer)
  expect(image.data.buffer instanceof ArrayBuffer).toBe(true)
  expect([...image.data]).toEqual([...shared])
  shared[0] = 99
  expect(image.data[0]).toBe(0)
})

test('a WASM memory view is borrowed without detaching its buffer', () => {
  const memory = new WebAssembly.Memory({ initial: 1 })
  const bytes = new Uint8Array(memory.buffer, 64, 16)
  for (let i = 0; i < 16; i++) bytes[i] = 100 + i
  const image = rgba8ImageData(bytes, 2, 2)
  expect(image.data.buffer).toBe(bytes.buffer)
  expect(image.data.byteOffset).toBe(64)
  expect(bytes.byteLength).toBe(16)
  expect(memory.buffer.byteLength).toBe(65536)
  expect([...image.data]).toEqual([...bytes])
})

test('invalid dimensions or a length mismatch reject before ImageData is built', () => {
  expect(() => rgba8ImageData(new Uint8Array(15), 2, 2)).toThrow('Invalid RGBA8 image data')
  expect(() => rgba8ImageData(new Uint8Array(16), 0, 2)).toThrow('Invalid RGBA8 image data')
  expect(() => rgba8ImageData(new Uint8Array(16), 1.5, 2)).toThrow('Invalid RGBA8 image data')
  const shared = new Uint8Array(new SharedArrayBuffer(15))
  expect(() => rgba8ImageData(shared, 2, 2)).toThrow('Invalid RGBA8 image data')
})
