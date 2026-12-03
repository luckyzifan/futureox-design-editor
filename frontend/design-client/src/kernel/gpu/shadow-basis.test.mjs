// CPU command-graph check for issue #177. No WebGPU device, shader execution,
// or claim that these passes match a Sketch CLI or Metal readback.
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { rendererKernelStubNames } from './renderer-test-plan.mjs'
import { loadRendererTestModule } from './renderer-test-types.mjs'

const rendererUrl = new URL('./renderer.ts', import.meta.url)
const kernelSource = rendererKernelStubNames.filter(name => name !== 'gaussian_box_radii').map(name => name.endsWith('Builder')
  ? `export class ${name} {}`
  : `export function ${name}(){ return new Uint8Array(16) }`).join('\n') +
  '\nexport {compiled_scene_plan_json, gaussian_box_radii} from ' +
  JSON.stringify(new URL('../../generated/design-kernel/design_kernel.js', import.meta.url).href)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('/generated/design-kernel/design_kernel'))
      return { url: 'shadow-basis-test:kernel', shortCircuit: true }
    if (context.parentURL === rendererUrl.href && specifier === '../../geometry')
      return { url: 'shadow-basis-test:geometry', shortCircuit: true }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const url = new URL(specifier, context.parentURL)
      if (!/\.[cm]?[jt]sx?$/.test(url.pathname)) url.pathname += '.ts'
      if (existsSync(url)) return { url: url.href, shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === 'shadow-basis-test:kernel')
      return { format: 'module', shortCircuit: true, source: kernelSource }
    if (url === 'shadow-basis-test:geometry')
      return { format: 'module', shortCircuit: true, source: 'export function inverse(){ throw Error("geometry") }' }
    return loadRendererTestModule(url, context, next)
  },
})
const { GpuRenderer } = await import('./renderer.ts')
hooks.deregister()

const effect = (kind, extra = {}) => ({ id: kind, kind, visible: true, radius: 0,
  x: 0, y: 0, spread: 0, color: '#235fa0', opacity: .5, amount: 0, ...extra })
function node(effects) {
  const rect = { x: -32, y: 48, w: 16, h: 16 }
  return { id: 'leaf', rect, matrix: [2, 0, 0, 2, 7, -3], inverse: [.5, 0, 0, .5, -3.5, 1.5],
    size: [8, 8], fill: { rect, first: 0, count: 3, rule: 'nonzero' },
    fills: [], strokes: [], children: [], mask: false, clip: false, opacity: 1, blend: 'normal', effects }
}
function scene(n) {
  return { version: 8, width: 16, height: 16, output: n.rect, extent: n.rect,
    floatCompositing: true, coherentSamples: true, integratedBlur: true,
    background: '#ffffff', transparent: false, grid: false, view: { x: 0, y: 0, zoom: 2 },
    roots: [n.id], nodes: { [n.id]: n }, vertices: new Float32Array(6) }
}
function recorder() {
  const live = new Set(), pending = new Set(), values = new Map(), passes = []
  let bytes = 0, nextId = 0
  const create = (width, height, channels = 4) => {
    const texture = { width, height, bytes: width * height * channels * 4, resource: {}, id: nextId++ }
    live.add(texture); bytes += texture.bytes
    return texture
  }
  const driver = {
    name: 'webgpu', managed: true, scratchBytes: 0, lost: false, drawCalls: 0, triangles: 0,
    description: 'CPU-only shadow command recorder', canvas: {},
    begin() {}, create,
    clear(target) { assert.ok(live.has(target)); pending.add(target); values.set(target, { clear: true }) },
    pass(target, uniforms, inputs) {
      assert.ok(live.has(target)); assert.ok(!inputs.includes(target))
      for (const input of inputs) assert.ok(live.has(input) && values.has(input))
      const expression = { mode: uniforms[16], inputs: inputs.map(input => values.get(input)) }
      passes.push({ expression, scalar: !!target.scalarCoverage, shadowVariant: uniforms[40] })
      values.set(target, expression)
      pending.add(target)
      for (const input of inputs) pending.add(input)
    },
    async checkpoint() { pending.clear() },
    destroy(texture) {
      assert.ok(!pending.has(texture))
      assert.ok(live.delete(texture)); bytes -= texture.bytes; values.delete(texture)
    },
    dispose() { pending.clear(); for (const texture of [...live]) this.destroy(texture) },
  }
  return { driver, live, values, passes, get bytes() { return bytes } }
}
function setup(effects) {
  const rec = recorder(), renderer = new GpuRenderer(rec.driver, true, false, undefined, false, false, 256)
  const n = node(effects)
  renderer.scene = scene(n)
  const planes = [0, 1, 2, 3].map(sample => {
    const plane = renderer.acquire(n.rect)
    rec.values.set(plane.texture, { sample })
    return plane
  })
  return { rec, renderer, n, planes }
}
function assertPool(renderer) {
  const pooled = [...renderer.free.values()].flat()
  assert.equal(new Set(pooled).size, pooled.length)
  for (const texture of pooled) assert.equal(renderer.busy.has(texture), false)
}
async function dispose(h) {
  await h.rec.driver.checkpoint()
  h.renderer.dispose()
  assert.equal(h.rec.bytes, 0)
  assert.equal(h.rec.live.size, 0)
}
const shadowsOf = (h, mode) => h.rec.passes.filter(pass => pass.expression.mode === mode)

test('one shadow still reads that sample and does not keep a second silhouette', async () => {
  const h = setup([effect('shadow', { x: 4, y: 2 })])
  try {
    const original = h.planes.map(plane => h.rec.values.get(plane.texture))
    const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
    assert.equal(h.rec.passes.filter(pass => pass.expression.mode === 23).length, 1)
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 4)
    for (let i = 0; i < 4; i++) assert.deepEqual(shadows[i].expression.inputs, [original[i], original[i]])
    h.renderer.release(...output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('glass between shadows does not start a new silhouette', async () => {
  const h = setup([effect('shadow'), effect('glass'), effect('shadow', { x: 1 })])
  try {
    const original = h.planes.map(plane => h.rec.values.get(plane.texture))
    const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 8)
    for (let i = 0; i < 4; i++) assert.equal(shadows[i + 4].expression.inputs[1], original[i])
    h.renderer.release(...output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('two drop shadows sample the silhouette from before either shadow', async () => {
  const h = setup([effect('shadow', { x: 4, y: 6 }), effect('shadow', { x: 8, y: 2 })])
  try {
    const original = h.planes.map(plane => h.rec.values.get(plane.texture))
    const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
    const resolves = h.rec.passes.filter(pass => pass.expression.mode === 23)
    assert.equal(resolves.length, 2)
    for (const resolve of resolves) assert.deepEqual(resolve.expression.inputs, original)
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 8)
    for (let i = 0; i < 4; i++) {
      assert.equal(shadows[i + 4].expression.inputs[1], original[i])
      assert.notEqual(shadows[i + 4].expression.inputs[0], original[i])
    }
    h.renderer.release(...output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('two inner shadows read silhouette alpha, then composite onto the running result', async () => {
  const h = setup([effect('inner-shadow'), effect('inner-shadow', { x: 3, y: 1 })])
  try {
    const original = h.planes.map(plane => h.rec.values.get(plane.texture))
    const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 8)
    for (let i = 0; i < 4; i++) assert.deepEqual(shadows[i + 4].expression.inputs, [original[i], original[i]])
    h.renderer.release(...output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('a no-op blur between shadows starts a new chain on the current composite', async () => {
  const h = setup([effect('shadow'), effect('blur'), effect('shadow', { x: 1 })])
  try {
    const original = h.planes.map(plane => h.rec.values.get(plane.texture))
    const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 8)
    for (let i = 0; i < 4; i++) {
      assert.equal(shadows[i].expression.inputs[1], original[i])
      assert.equal(shadows[i + 4].expression.inputs[0], shadows[i + 4].expression.inputs[1])
      assert.notEqual(shadows[i + 4].expression.inputs[1], original[i])
    }
    h.renderer.release(...output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('exact shadow-over still feeds the second drop shadow the pre-shadow alpha', async () => {
  const h = setup([effect('shadow', { x: 4, y: 6 }), effect('shadow', { x: 2, y: 1 })])
  h.rec.driver.exactShadowOver = true
  try {
    const original = h.planes.map(plane => h.rec.values.get(plane.texture))
    const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
    const shadows = shadowsOf(h, 50)
    assert.equal(shadows.length, 8)
    assert.equal(shadowsOf(h, 6).length, 0)
    for (let i = 0; i < 4; i++) {
      assert.equal(shadows[i + 4].expression.inputs[1], original[i])
      assert.notEqual(shadows[i + 4].expression.inputs[0], original[i])
    }
    h.renderer.release(...output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('four isolated solid samples use one shadow corner only with bounded working colors and offsets', async () => {
  const cases = [
    ['outer', () => {}, 1],
    ['inner', h => { h.n.effects[0].kind = 'inner-shadow' }, 1],
    ['image', h => { h.n.fills[0].kind = 'image' }],
    ['group', h => { h.n.children.push('child') }],
    ['tint', h => { h.n.tint = h.n.fills[0] }],
    ['retained', h => { h.renderer.scene.interactionRetained = true }],
    ['dense', h => { h.renderer.scene.densePaint = { sources: { leaf: 0 } } }],
    ['hdr', h => { h.rec.driver.hdr = true }],
    ['extended', h => { h.renderer.scene.colors['#ffffff'][0] = 2 }],
    ['nonfinite', h => { h.renderer.scene.colors['#235fa0'] = [NaN, 0, 0, 1] }],
    ['offset', h => { h.n.effects[0].x = 2 ** 90 }],
  ]
  for (const [name, configure, expected = 0] of cases) {
    const h = setup([effect('shadow', { x: -1.125, y: 2.25 })])
    h.rec.driver.exactShadowOver = true
    h.n.fill.area = { first: 0, count: 1 }
    h.n.fills.push({ kind: 'solid', color: '#ffffff', opacity: .6, visible: true, blend: 'normal' })
    h.renderer.scene.colorManagement = { documentSpace: 'srgb' }
    h.renderer.scene.colors = { '#ffffff': [-0, 1, 1, .75] }
    configure(h)
    try {
      const output = await h.renderer.applySampleEffects(h.n, h.planes, {})
      assert.deepEqual(shadowsOf(h, 50).map(pass => pass.shadowVariant), Array(4).fill(expected), name)
      h.renderer.release(...output)
      assert.equal(h.renderer.busy.size, 0)
      assertPool(h.renderer)
    } finally { await dispose(h) }
  }
})

test('the single-plane painter blurs the pre-shadow layer for every later drop shadow', async () => {
  const h = setup([effect('shadow', { x: 4, y: 2 }), effect('shadow', { x: 1, y: 3 })])
  const backdrop = h.renderer.acquire(h.n.rect)
  h.rec.values.set(backdrop.texture, { backdrop: true })
  h.renderer.release(...h.planes)
  try {
    const output = await h.renderer.node(h.n.id, backdrop)
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 2)
    const silhouette = shadows[0].expression.inputs[1]
    assert.equal(shadows[0].expression.inputs[0], silhouette)
    assert.equal(shadows[1].expression.inputs[1], silhouette)
    assert.notEqual(shadows[1].expression.inputs[0], silhouette)
    h.renderer.release(output, backdrop)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})

test('a single bounded leaf fuses shadow-over and retains the separate passes for other shadow semantics', async () => {
  const cases = [
    { effects: [effect('shadow', { x: .25, y: 2 })], fused: true },
    { effects: [effect('inner-shadow', { x: 3, y: 1 })], fused: true },
    { effects: [effect('shadow', { blend: 'multiply' })] },
    { effects: [effect('shadow', { shadowKnockout: true })] },
    { effects: [effect('shadow'), effect('inner-shadow')] },
    { effects: [effect('shadow')], mask: true },
    { effects: [effect('shadow')], hdr: true },
  ]
  for (const { effects, hdr, mask, fused } of cases) {
    const h = setup(effects)
    h.rec.driver.exactShadowOver = true
    h.rec.driver.hdr = !!hdr
    h.n.mask = !!mask
    const backdrop = h.renderer.acquire(h.n.rect)
    h.rec.values.set(backdrop.texture, { backdrop: true })
    h.renderer.release(...h.planes)
    try {
      const result = await h.renderer.node(h.n.id, backdrop)
      assert.equal(shadowsOf(h, 50).length, fused ? 1 : 0)
      assert.equal(shadowsOf(h, 6).length, fused ? 0 : effects.length)
      h.renderer.release(result, backdrop)
      assert.equal(h.renderer.busy.size, 0)
      assertPool(h.renderer)
    } finally { await dispose(h) }
  }
})

test('small direct shadow boxes retain all six filter axes on scalar f32 targets', async () => {
  for (const [sigma, alphaOnly, hdr, forceGaussian, scalar] of [
    [4, true, false, false, true],
    [4, false, false, false, false],
    [4, true, true, false, false],
    [4, true, false, true, false],
    [32, true, false, false, false],
  ]) {
    const h = setup([])
    const [source, kernel, ...remaining] = h.planes
    h.renderer.scene.integratedBlur = false
    h.rec.driver.scalarAlphaFilter = true
    h.rec.driver.hdr = hdr
    h.rec.driver.createScalarCoverage = (width, height) =>
      Object.assign(h.rec.driver.create(width, height, 1), { scalarCoverage: true })
    h.renderer.filterKernel = () => kernel
    try {
      const result = h.renderer.blur(source, sigma, false, alphaOnly, false, false, false, forceGaussian)
      assert.deepEqual(shadowsOf(h, 22).map(pass => pass.scalar), Array(6).fill(scalar))
      h.renderer.release(result, source, kernel, ...remaining)
      assert.equal(h.renderer.busy.size, 0)
      assertPool(h.renderer)
    } finally { await dispose(h) }
  }
})

test('analytic shadow stages keep filtering the pre-shadow silhouette', async () => {
  const h = setup([effect('shadow'), effect('shadow', { x: 2, y: 1 })])
  const filtered = []
  h.renderer.filterBoxRegion = async input => {
    filtered.push(h.rec.values.get(input.texture))
    return input
  }
  const stage = { output: h.n.rect, filter: { input: h.n.rect, output: h.n.rect, axes: [] } }
  h.n.analyticRegion = { output: h.n.rect, effects: [stage, stage] }
  const layer = h.renderer.acquire(h.n.rect)
  h.rec.values.set(layer.texture, { silhouette: true })
  h.renderer.release(...h.planes)
  try {
    const output = await h.renderer.applyAnalyticEffects(h.n, layer)
    assert.deepEqual(filtered.map(value => value.silhouette), [true, true])
    const shadows = shadowsOf(h, 6)
    assert.equal(shadows.length, 2)
    assert.equal(shadows[1].expression.inputs[1].silhouette, true)
    h.renderer.release(output)
    assert.equal(h.renderer.busy.size, 0)
    assertPool(h.renderer)
  } finally { await dispose(h) }
})
