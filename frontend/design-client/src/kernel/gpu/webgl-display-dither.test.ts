/** 8-bit display dither negative control. The host launch bit is the only way to
 * enable GL_DITHER, and it is scoped to the single canvas present so exports,
 * PNGs and pixel readbacks — which all render into textures — stay exact. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { WebGlDriver } from './webgl'

const DITHER = 0x0bd0
const NO_ERROR = 0
const constants = new Map<string, number>([
  ['DITHER', DITHER], ['NO_ERROR', NO_ERROR], ['TRIANGLES', 4], ['TEXTURE_2D', 0x0de1],
  ['UNIFORM_BUFFER', 0x8a11], ['TEXTURE0', 0x84c0], ['FRAMEBUFFER', 0x8d40],
])

/** Records every GL call in order; every non-constant property is a no-op. */
function recordingGl() {
  const calls: string[] = []
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_target, key: string) {
      if (key === 'getError') return () => NO_ERROR
      if (constants.has(key)) return constants.get(key)
      return (...args: unknown[]) => { calls.push(`${key}:${args[0]}`) }
    },
  })
  return { gl: gl as unknown as WebGL2RenderingContext, calls }
}

/** Only the fields `finish(present)` touches, so the present draw runs against
 * the recording context without a real GL device. */
function driver(gl: WebGL2RenderingContext, displayDither: boolean) {
  const instance = Object.create(WebGlDriver.prototype) as Record<string, unknown>
  Object.assign(instance, {
    gl,
    displayDither,
    managed: false,
    linearLight: false,
    encodedP3: false,
    softwareRaster: false,
    disposed: false,
    lost: false,
    drawCalls: 0,
    presentProgram: {},
    quadVao: {},
    uniforms: {},
    blank: { resource: {} },
    canvas: { width: 1, height: 1, transferToImageBitmap: () => ({ close() {} }) },
  })
  return instance as unknown as WebGlDriver
}

async function present(displayDither: boolean) {
  const { gl, calls } = recordingGl()
  await driver(gl, displayDither).finish({} as never, { x: 0, y: 0, w: 4, h: 4 }, 4, 4, false, undefined, true)
  return calls
}

test('display dither stays off by default and never enables GL_DITHER', async () => {
  const calls = await present(false)
  expect(calls).toContain('drawArrays:4')
  expect(calls).toContain(`disable:${DITHER}`)
  expect(calls).not.toContain(`enable:${DITHER}`)
})

test('the opt-in bit wraps only the canvas present with GL_DITHER', async () => {
  const calls = await present(true)
  const enabled = calls.indexOf(`enable:${DITHER}`), drawn = calls.indexOf('drawArrays:4'), cleared = calls.indexOf(`disable:${DITHER}`)
  expect(enabled).toBeGreaterThanOrEqual(0)
  expect(enabled).toBeLessThan(drawn)
  expect(cleared).toBeGreaterThan(drawn)
})

test('GL_DITHER can only be enabled by the present-scoped opt-in', () => {
  const source = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'webgl.ts'), 'utf8')
    .replace(/\r\n/g, '\n')
  const enables = source.match(/gl\.enable\(gl\.DITHER\)/g) ?? []
  expect(enables).toHaveLength(1)
  // The single enable lives in `finish`, after the present program is bound, and
  // every texture pass keeps the constructor's unconditional disable.
  expect(source).toMatch(/gl\.disable\(gl\.DITHER\)\n  }/)
  const enableAt = source.indexOf('gl.enable(gl.DITHER)')
  expect(source.indexOf('gl.useProgram(presentProgram)')).toBeLessThan(enableAt)
  expect(source.indexOf('async finish(')).toBeLessThan(enableAt)
})