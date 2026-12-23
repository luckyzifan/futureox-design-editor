import { afterEach, expect, test, vi } from 'vitest'
import { effect, type Effect } from '../../model'
import { backdropEffect, backdropRadius, cachedFrozenJson, effectsAreKnown } from '../render-dependency'
import { staticBackdropKey, movingBackdropKey } from './static-backdrop'
import type { Surface } from './renderer-surface-math'
import type { GpuNode, GpuScene, Texture } from './types'

afterEach(() => vi.restoreAllMocks())
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    if (Array.isArray(value)) value.forEach(item => deepFreeze(item))
    else for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}

test('frozen render dependency scans are cached and return identical effect identity', () => {
  const inert = deepFreeze({ ...effect('background-blur'), radius: 0 })
  const glass = deepFreeze(effect('glass'))
  const effects = deepFreeze([inert, glass]) as Effect[]
  const find = vi.spyOn(Array.prototype, 'find')
  expect(backdropEffect(effects)).toBe(glass)
  const afterFirst = find.mock.calls.length
  expect(afterFirst).toBeGreaterThan(0)
  expect(backdropEffect(effects)).toBe(glass)
  expect(find.mock.calls.length).toBe(afterFirst)
  const empty = deepFreeze([inert]) as Effect[]
  expect(backdropEffect(empty)).toBeUndefined()
  expect(backdropEffect(empty)).toBeUndefined()
  const every = vi.spyOn(Array.prototype, 'every')
  expect(effectsAreKnown(effects)).toBe(true)
  const everyCalls = every.mock.calls.length
  expect(effectsAreKnown(effects)).toBe(true)
  expect(every.mock.calls.length).toBe(everyCalls)
})

test('mutable or partially frozen effect arrays bypass dependency caches and reflect changes', () => {
  const blur = { ...effect('background-blur'), radius: 0, colorControls: { brightness: 0, contrast: 1, saturation: 1, hue: 0 } }
  const mutable = [blur]
  const find = vi.spyOn(Array.prototype, 'find')
  expect(backdropEffect(mutable)).toBeUndefined()
  const firstCalls = find.mock.calls.length
  blur.colorControls.saturation = 0
  expect(backdropEffect(mutable)).toBe(blur)
  expect(find.mock.calls.length).toBeGreaterThan(firstCalls)
  const partiallyFrozen = Object.freeze([blur]) as Effect[]
  blur.colorControls.saturation = 1
  expect(backdropEffect(partiallyFrozen)).toBeUndefined()
  blur.colorControls.saturation = 0
  expect(backdropEffect(partiallyFrozen)).toBe(blur)
  const frozenEffects = deepFreeze([{ ...effect('background-blur'), visible: true, radius: 2, colorControls: { brightness: 0, contrast: 1, saturation: 0, hue: 0 } }]) as Effect[]
  const every = vi.spyOn(Array.prototype, 'every')
  expect(effectsAreKnown(frozenEffects)).toBe(true)
  const counted = every.mock.calls.length
  expect(effectsAreKnown(frozenEffects)).toBe(true)
  expect(every.mock.calls.length).toBe(counted)
  const unknown = [{ ...effect('blur'), visible: false, kind: 'future-effect' as never }]
  expect(effectsAreKnown(unknown)).toBe(true)
  const mutableUnknown = Object.freeze(unknown) as unknown as Effect[]
  const live = [{ ...effect('blur'), visible: true }] as Effect[]
  expect(effectsAreKnown(live)).toBe(true)
  live[0].kind = 'future-effect' as never
  expect(effectsAreKnown(live)).toBe(false)
  expect(effectsAreKnown(mutableUnknown)).toBe(true)
})

test('backdrop radius caches only frozen effects and mutable gradient blur still updates', () => {
  let reads = 0
  const frozen = Object.freeze({
    ...effect('background-blur'),
    get radius() { reads++; return 4 },
  }) as Effect
  expect(backdropRadius(frozen)).toBe(4)
  expect(reads).toBe(1)
  expect(backdropRadius(frozen)).toBe(4)
  expect(reads).toBe(1)
  const mutable = { ...effect('background-blur'), radius: 2, gradientBlur: { start: [0, 0] as [number, number], end: [1, 0] as [number, number], startCount: 1, endCount: 1, smooth: true } }
  expect(backdropRadius(mutable)).toBe(2)
  mutable.gradientBlur.endCount = 4
  expect(backdropRadius(mutable)).toBe(8)
  Object.freeze(mutable)
  expect(backdropRadius(mutable)).toBe(8)
  mutable.gradientBlur.endCount = 2
  expect(backdropRadius(mutable)).toBe(4)
})

test('frozen JSON cache preserves exact text and bypasses partially frozen drafts', () => {
  const value = deepFreeze({ z: [1, -0, 'x'], a: { b: 3, c: 'y' } })
  const expected = JSON.stringify(value)
  const stringify = vi.spyOn(JSON, 'stringify')
  expect(cachedFrozenJson(value)).toBe(expected)
  const afterFirst = stringify.mock.calls.length
  expect(cachedFrozenJson(value)).toBe(expected)
  expect(stringify.mock.calls.length).toBe(afterFirst)
  const partiallyFrozen = { nested: { count: 1 }, label: 'a' }
  Object.freeze(partiallyFrozen)
  expect(cachedFrozenJson(partiallyFrozen)).toBe('{"nested":{"count":1},"label":"a"}')
  const afterFirstPartial = stringify.mock.calls.length
  partiallyFrozen.nested.count = 2
  expect(cachedFrozenJson(partiallyFrozen)).toBe('{"nested":{"count":2},"label":"a"}')
  expect(stringify.mock.calls.length).toBeGreaterThan(afterFirstPartial)
  expect(cachedFrozenJson(undefined as unknown as object)).toBeUndefined()
})

test('frozen static and moving backdrop keys reuse results without repeated JSON serialization', () => {
  const node = (id: string, children: string[] = []) => ({ id, children, clip: true, rect: { x: 0, y: 0, w: 32, h: 32 },
    matrix: [1, 0, 0, 1, 0, 0], fills: [], strokes: [], effects: [], mask: false } as unknown as GpuNode)
  const root = node('root', ['text']), before = node('before'), text = node('text')
  const scene = {
    version: 8, width: 64, height: 64, transparent: false, grid: false, vertices: [], interactionRetained: true,
    interactionSelection: ['text'], coherentSamples: false, nodes: { root, before, text }, roots: ['before', 'root'],
    view: { x: 0, y: 0, zoom: 1 }, extent: { x: 0, y: 0, w: 64, h: 64 }, background: '#ffffff',
  } as GpuScene
  deepFreeze(scene)
  const stringify = vi.spyOn(JSON, 'stringify')
  const key = staticBackdropKey(scene, root)
  expect(key).toBeTypeOf('string')
  const afterStatic = stringify.mock.calls.length
  expect(staticBackdropKey(scene, root)).toBe(key)
  expect(stringify.mock.calls.length).toBe(afterStatic)
  const movingScene = deepFreeze({ ...scene, nativeInteraction: true, interactionLease: {}, interactionSelection: ['root'] })
  const moving = movingBackdropKey(movingScene, root)
  expect(moving).toBeTypeOf('string')
  const afterMoving = stringify.mock.calls.length
  expect(movingBackdropKey(movingScene, root)).toBe(moving)
  expect(stringify.mock.calls.length).toBe(afterMoving)
  const mutableView = { x: 0, y: 0, zoom: 1 }
  const partial = { ...scene, nodes: Object.freeze({ ...scene.nodes }), view: mutableView }
  const initial = staticBackdropKey(partial, root)
  mutableView.x = 0.125
  expect(staticBackdropKey(partial, root)).not.toBe(initial)
  const mutableRoot = { ...root, effects: [{ ...effect('background-blur'), radius: 0 }] } as GpuNode
  const partialNode = { ...scene, nodes: Object.freeze({ ...scene.nodes, root: mutableRoot }) }
  const beforeNode = staticBackdropKey(partialNode, mutableRoot)
  mutableRoot.effects[0].radius = 4
  expect(staticBackdropKey(partialNode, mutableRoot)).not.toBe(beforeNode)
})

test('frozen progressive blur and sparse glass reuse JSON and uniform work', async () => {
  const { gradientBlur } = await import('./renderer-progressive-blur')
  const { sparseGlass } = await import('./renderer-glass-and-replay')
  const fx = deepFreeze({ ...effect('background-blur'), radius: 8,
    gradientBlur: { start: [0, 0] as [number, number], end: [8, 0] as [number, number], startCount: 1, endCount: 2, smooth: true } }) as Effect
  const matrix = deepFreeze([1, 0, 0, 1, 0, 0]) as unknown as GpuNode['matrix']
  const n = { id: 'lens', matrix, rect: deepFreeze({ x: 0, y: 0, w: 16, h: 16 }) } as GpuNode
  const rect = deepFreeze({ x: 0, y: 0, w: 16, h: 16 })
  const texture = { width: 16, height: 16, bytes: 16 * 16 * 16, resource: {} } as unknown as Texture
  const sharp = { texture, rect } as Surface
  const out = { texture, rect } as Surface
  const uniforms: Float32Array[] = []
  const host = { run: (_mode: number, _rect: unknown, _inputs: unknown, setup: (u: Float32Array) => void) => {
    const u = new Float32Array(256); setup(u); uniforms.push(u.slice()); return out
  } }
  const stringify = vi.spyOn(JSON, 'stringify')
  const first = await gradientBlur.call(host as never, sharp, sharp, n, fx)
  expect(first).toBe(out)
  const afterFirst = stringify.mock.calls.length
  const second = await gradientBlur.call(host as never, sharp, sharp, n, fx)
  expect(second).toBe(out)
  expect(stringify.mock.calls.length).toBe(afterFirst)
  expect(uniforms[1]).toEqual(uniforms[0])
  const glassEffect = deepFreeze(effect('glass')) as Effect
  const glassShape = deepFreeze({ size: [16, 16], radius: 4 })
  const glassNode = { id: 'glass', rect, matrix, glassShape } as unknown as GpuNode
  const backdrop = { texture, rect } as Surface
  const mask = { texture, rect } as Surface
  const passes: Float32Array[] = []
  const glassOut = { texture, rect } as Surface
  const glassHost = {
    acquire: () => glassOut, drawRegion: () => undefined, passPixels: 0,
    driver: { clear() {}, pass(_texture: unknown, u: Float32Array) { passes.push(u.slice()) } },
  }
  const plan = { interior: rect, value: [1, 0, 0, 0] }
  const beforeGlass = stringify.mock.calls.length
  expect(sparseGlass.call(glassHost as never, backdrop, mask, glassNode, glassEffect, rect, plan, false, 0)).toBe(glassOut)
  const afterGlassFirst = stringify.mock.calls.length
  expect(afterGlassFirst).toBeGreaterThan(beforeGlass)
  expect(sparseGlass.call(glassHost as never, backdrop, mask, glassNode, glassEffect, rect, plan, false, 0)).toBe(glassOut)
  expect(stringify.mock.calls.length).toBe(afterGlassFirst)
  expect(passes[1]).toEqual(passes[0])
  const mutable = { ...effect('glass'), glass: { depth: 8, refraction: 0.5, dispersion: 0.3, lightAngle: 45, lightIntensity: 0.5 } }
  const beforeMutable = stringify.mock.calls.length
  sparseGlass.call(glassHost as never, backdrop, mask, glassNode, mutable, rect, plan, false, 0)
  expect(stringify.mock.calls.length).toBeGreaterThan(beforeMutable)
})
