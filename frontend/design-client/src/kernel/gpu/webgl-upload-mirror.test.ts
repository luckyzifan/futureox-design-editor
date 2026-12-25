import { expect, test, vi } from 'vitest'
import { WebGlDriver } from './webgl'

type Calls = Array<{ name: string; args: unknown[] }>
type Fixture = {
  driver: ReturnType<typeof Object.create> & Record<string, any>
  calls: Calls
}

// begin() only touches the texture, buffer and capability calls below. A
// recording stand-in keeps the test on the production upload decisions
// without a GL context; real compilation and parity stay with the GPU gates.
function fixture(): Fixture {
  const calls: Calls = []
  const gl: Record<string, unknown> = {}
  for (const name of ['activeTexture', 'bindTexture', 'texParameteri', 'texImage2D', 'bindBuffer', 'bufferData',
    'disable', 'getParameter']) gl[name] = vi.fn((...args: unknown[]) => {
      calls.push({ name, args })
      return name === 'getParameter' ? 16384 : undefined
    })
  Object.assign(gl, { TEXTURE0: 0x84c0, TEXTURE3: 0x84c3, TEXTURE_2D: 0x0de1, ARRAY_BUFFER: 0x8892,
    TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, NEAREST: 0x2600, RGBA32F: 0x8814,
    RGBA: 0x1908, FLOAT: 0x1406, DYNAMIC_DRAW: 0x88e8, BLEND: 0x0be2, DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44, SCISSOR_TEST: 0x0c11, MAX_TEXTURE_SIZE: 0x0d33 })
  const driver = Object.create(WebGlDriver.prototype) as Record<string, any>
  driver.gl = gl
  driver.curves = { texture: true }
  driver.vertices = { buffer: true }
  driver.msaa = new Map()
  driver.msaaBytes = 0
  driver.disposed = false
  driver.lost = false
  driver.lastSolid = new Float32Array(4)
  return { driver, calls }
}

const uploads = (calls: Calls, name: string) => calls.filter(call => call.name === name)
const curveBytes = (call: { args: unknown[] }) => Array.from(call.args[8] as Float32Array)
const padded = (words: number[], texels: number) => {
  const data = new Float32Array(texels * 4)
  data.set(words)
  return Array.from(data)
}

test('a repeated batch skips the curve texture and vertex upload it used to repeat', () => {
  const { driver, calls } = fixture()
  const curves = new Float32Array([1, 2, 3, 4, 5, 0, -0, 7, 8, 9])
  const vertices = new Float32Array([0.25, -1, 2, 3])
  driver.begin(vertices, curves)
  // texels = ceil(10 / 4) = 3: one row, the final two words are zero padding.
  expect(curveBytes(uploads(calls, 'texImage2D')[0])).toEqual(padded([1, 2, 3, 4, 5, 0, -0, 7, 8, 9], 3))
  expect(uploads(calls, 'texImage2D')[0].args.slice(1, 6)).toEqual([0, 0x8814, 3, 1, 0])
  expect(uploads(calls, 'bufferData')[0].args[1]).toBe(vertices)
  // The binding and active unit the old code left behind are still restored.
  expect(uploads(calls, 'bindTexture')).toHaveLength(1)
  expect(calls.filter(call => call.name === 'activeTexture').map(call => call.args[0])).toEqual([0x84c3, 0x84c0])

  calls.length = 0
  // The same compiled geometry, as every further tile of the batch submits it.
  driver.begin(vertices, curves)
  driver.begin(vertices.slice(), Float32Array.from(curves))
  expect(uploads(calls, 'texImage2D')).toHaveLength(0)
  expect(uploads(calls, 'bufferData')).toHaveLength(0)
  expect(uploads(calls, 'texParameteri')).toHaveLength(0)
  // Unit 3 keeps the curve texture bound, unit 0 stays active and the vertex
  // buffer stays bound to ARRAY_BUFFER for whatever the frame binds next.
  expect(uploads(calls, 'bindTexture')[0].args[1]).toBe(driver.curves)
  expect(uploads(calls, 'bindBuffer')[0].args[1]).toBe(driver.vertices)
  expect(uploads(calls, 'activeTexture').at(-1)?.args[0]).toBe(0x84c0)
})

test('changed words, a changed shape and an in-place edit each upload again', () => {
  const { driver, calls } = fixture()
  const curves = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8])
  driver.begin(new Float32Array(2), curves)
  calls.length = 0

  // Same length, different content.
  const changed = Float32Array.from(curves)
  changed[5] = 60
  driver.begin(new Float32Array(2), changed)
  expect(uploads(calls, 'texImage2D')).toHaveLength(1)
  expect(curveBytes(uploads(calls, 'texImage2D')[0]).slice(0, 8)).toEqual([1, 2, 3, 4, 5, 60, 7, 8])

  calls.length = 0
  // Same array object, edited in place: identity cannot stand for content.
  changed[0] = -1
  driver.begin(new Float32Array(2), changed)
  expect(uploads(calls, 'texImage2D')).toHaveLength(1)

  calls.length = 0
  // A shorter program keeps the 2-texel shape. The words the old texture held
  // past the new program must return to zero, as a fresh upload would write.
  const shorter = new Float32Array([9, 10, 11, 12, 13])
  driver.begin(new Float32Array(2), shorter)
  expect(uploads(calls, 'texImage2D')).toHaveLength(1)
  expect(curveBytes(uploads(calls, 'texImage2D')[0])).toEqual([9, 10, 11, 12, 13, 0, 0, 0])

  calls.length = 0
  // The same shorter program again: nothing left to upload.
  driver.begin(new Float32Array(2), shorter.slice())
  expect(uploads(calls, 'texImage2D')).toHaveLength(0)

  calls.length = 0
  // A longer program widens the row.
  driver.begin(new Float32Array(2), new Float32Array(9))
  expect(uploads(calls, 'texImage2D')[0].args.slice(3, 5)).toEqual([3, 1])

  calls.length = 0
  // A vertex change uploads the buffer only.
  driver.begin(new Float32Array([5, 6]), new Float32Array(9))
  expect(uploads(calls, 'bufferData')).toHaveLength(1)
  expect(uploads(calls, 'texImage2D')).toHaveLength(0)
})

test('a long program pads whole rows and a context loss forgets the uploaded words', () => {
  const { driver, calls } = fixture()
  const curves = new Float32Array(1024 * 4 + 5).fill(3)
  driver.begin(new Float32Array(0), curves)
  const upload = uploads(calls, 'texImage2D')[0]
  expect(upload.args.slice(3, 5)).toEqual([1024, 2])
  const words = upload.args[8] as Float32Array
  expect(words.length).toBe(1024 * 8)
  expect(Array.from(words.subarray(1024 * 4, 1024 * 4 + 8))).toEqual([3, 3, 3, 3, 3, 0, 0, 0])

  calls.length = 0
  driver.begin(new Float32Array(0), curves)
  expect(uploads(calls, 'texImage2D')).toHaveLength(0)

  // One more word inside the same two-row shape uploads that shape again.
  const longer = new Float32Array(1024 * 4 + 6).fill(3)
  driver.begin(new Float32Array(0), longer)
  expect(uploads(calls, 'texImage2D')).toHaveLength(1)
  expect(uploads(calls, 'texImage2D')[0].args.slice(3, 5)).toEqual([1024, 2])

  driver.curveWords = undefined
  driver.vertexWords = undefined
  calls.length = 0
  driver.begin(new Float32Array(0), longer)
  expect(uploads(calls, 'texImage2D')).toHaveLength(1)
})

test('an asynchronously lost WebGL context is observed before the next operation', async () => {
  const { driver } = fixture()
  let lost = false
  driver.gl.isContextLost = () => lost
  driver.gl.finish = () => {}
  lost = true
  await expect(driver.checkpoint()).rejects.toThrow('GPU 设备已丢失')
  expect(driver.lost).toBe(true)
})

test('context limits are read once per context', () => {
  const { driver, calls } = fixture()
  expect(driver.textureSizeLimit()).toBe(16384)
  expect(driver.textureSizeLimit()).toBe(16384)
  expect(uploads(calls, 'getParameter')).toHaveLength(1)
  expect(uploads(calls, 'getParameter')[0].args[0]).toBe(0x0d33)
})
