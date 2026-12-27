import { expect, test, vi } from 'vitest'
import { backdropImageBatch, backdropImageLimit, cacheableChildSource } from './interaction-source-cache'
import { GpuRenderer } from './renderer'
import { bindScenePlan } from './scene-index'
import type { Driver, GpuNode, GpuScene } from './types'

function fixture() {
  const rect = { x: 0, y: 0, w: 2048, h: 1024 }
  const image = { id: 'image', children: [], rect, opacity: 1, blend: 'normal', strokes: [],
    fills: [{ kind: 'image', visible: true, image: 'fixture' }],
    effects: [{ kind: 'gaussian-blur', radius: 24, visible: true }] } as unknown as GpuNode
  const scene = { extent: rect, output: rect, nativeInteraction: true, interactionRetained: true,
    interactionLease: {}, interactionWindow: rect, skipInteractionCacheFill: true, coherentSamples: false,
    interactionSelection: ['glass'], roots: ['page'], nodes: {
      page: { children: ['image', 'glass'], id: 'page' }, image,
      glass: { id: 'glass', effects: [{ kind: 'background-blur', visible: true, radius: 10 }] },
    } } as unknown as GpuScene
  bindScenePlan(scene, { version: 1, nodes: Object.keys(scene.nodes), roots: scene.roots,
    parents: [['image', 'page'], ['glass', 'page']], rootFor: [['image', 'page'], ['glass', 'page']],
    features: 2, imageUses: [['image', 0, 0]], unknownEffectSubtrees: [] })
  // Only the terminal pixels are stubbed. The renderer owns source selection,
  // cache accounting, texture references, retirement and admission.
  const driver = { name: 'webgpu', managed: true, captureDisplay: true, displayPyramidBlur: true, destroy: vi.fn(),
    create: (width: number, height: number) => ({ width, height, bytes: width * height * 16, resource: {} }),
  } as unknown as Driver
  const r = new GpuRenderer(driver, true, false) as any
  r.scene = scene
  r.outputFrame = { present: true, readback: false }
  r.interactionRootBatch = {}
  r.node = vi.fn(async () => r.acquire(rect))
  r.copyInteractionSource = vi.fn(() => r.acquire(rect))
  const draw = async () => {
    const result = await r.nodeSource('image', {})
    r.release(result)
    return result.texture
  }
  return { scene, image, driver, r, draw }
}

test('only the Windows managed viewport capture can warm the image', () => {
  const { scene, driver } = fixture()
  const allowed = (patch: Partial<GpuScene> = {}, device: Partial<Driver> = {}) =>
    backdropImageBatch({ ...scene, ...patch }, { ...driver, ...device }, true, false)
  expect(allowed()).toBe(true)
  expect(backdropImageBatch(scene, driver, false, false)).toBe(false)
  expect(backdropImageBatch(scene, driver, true, true)).toBe(false)
  for (const key of ['coherentSamples', 'integratedBlur', 'softwareRaster', 'displayFilters',
    'interactionFixedMask', 'interactionLocalFootprint', 'gestureSoftEffects']) expect(allowed({ [key]: true })).toBe(false)
  for (const key of ['nativeInteraction', 'interactionLease', 'interactionWindow', 'interactionRetained',
    'interactionSelection']) expect(allowed({ [key]: undefined })).toBe(false)
  expect(allowed({ interactionSelection: ['image'] })).toBe(false)
  expect(allowed({ interactionSelection: ['glass', 'image'] })).toBe(false)
  expect(allowed({}, { hdr: true })).toBe(false)
  expect(allowed({}, { managed: false })).toBe(false)
  expect(allowed({}, { captureDisplay: false })).toBe(false)
})

test('disabling the native transient cache also disables Windows backdrop capture reuse', () => {
  const { scene, driver } = fixture()
  vi.stubEnv('VITE_DESIGN_NATIVE_TRANSIENT_CACHE', '0')
  try {
    expect(backdropImageBatch(scene, driver, true, false)).toBe(false)
  } finally { vi.unstubAllEnvs() }
})

test('only an isolated large blurred image qualifies during idle capture', () => {
  const { scene, image } = fixture()
  const can = (patch: Partial<GpuNode>) => cacheableChildSource(scene, image.id, { ...image, ...patch }, true)
  expect(can({})).toBe(true)
  expect(cacheableChildSource(scene, image.id, image, false)).toBe(false)
  expect(can({ fills: [] })).toBe(false)
  expect(can({ effects: [] })).toBe(false)
  expect(can({ effects: [{ ...image.effects[0], radius: 0 }] })).toBe(false)
  expect(can({ children: ['child'] })).toBe(false)
  expect(can({ passthrough: true })).toBe(false)
  expect(can({ previewDynamic: true })).toBe(false)
  expect(can({ mask: true })).toBe(false)
  expect(can({ rect: { ...image.rect, w: 512 } })).toBe(false)
  expect(can({ rect: { ...image.rect, w: 8193 } })).toBe(false)
  expect(can({ effects: [...image.effects, ...scene.nodes.glass.effects] })).toBe(false)
  expect(can({ effects: [{ ...image.effects[0], visible: false }] })).toBe(false)
  expect(can({ fills: [{ ...image.fills[0], visible: false }] })).toBe(false)
})

test('motion and release reuse the same image only while the source and lease match', async () => {
  const { r, draw, scene, image, driver } = fixture()
  await draw()
  const saved = r.interactionRoots.get(image).planes[0].texture
  expect(r.interactionBytes).toBe(saved.bytes)
  scene.queuedClippedMotion = true
  expect(await draw()).toBe(saved)
  scene.skipInteractionCacheFill = false
  scene.queuedClippedMotion = false
  expect(await draw()).toBe(saved)
  expect(r.node).toHaveBeenCalledTimes(1)
  scene.interactionLease = {}
  expect(await draw()).not.toBe(saved)
  expect(driver.destroy).toHaveBeenCalledWith(saved)
  expect(r.node).toHaveBeenCalledTimes(2)
})

test('idle keeps the display filter and cannot publish a partial draw', async () => {
  const { r, draw, image, scene } = fixture()
  const states: boolean[] = []
  r.node.mockImplementation(async () => {
    states.push(r.interactionCapturing)
    return r.acquire(image.rect)
  })
  scene.interactionWindow = { ...image.rect, w: 250 }
  await draw()
  expect(r.interactionBytes).toBe(0)
  scene.interactionWindow = image.rect
  r.node.mockResolvedValueOnce(r.acquire({ ...image.rect, w: 300 }))
  await draw()
  expect(r.interactionBytes).toBe(0)
  await draw()
  expect(states).toEqual([false, false])
  expect(r.interactionRoots.size).toBe(1)
})

test.each(['readback', 'hdr', 'filter', 'origin', 'disabled'] as const)(
  'terminal frames reject a warmed image after a change in %s', async change => {
    const { r, draw, scene, image } = fixture()
    await draw()
    const saved = r.interactionRoots.get(image).planes[0].texture
    scene.skipInteractionCacheFill = false
    if (change === 'readback') r.outputFrame.readback = true
    if (change === 'hdr') r.driver.hdr = true
    if (change === 'filter') r.driver.displayPyramidBlur = false
    if (change === 'origin') image.rect = { ...image.rect, x: 1 }
    if (change === 'disabled') r.outputFrame.present = false
    expect(await draw()).not.toBe(saved)
    expect(r.node).toHaveBeenCalledTimes(2)
  })

test('a different image or a cancelled capture cannot publish the old surface', async () => {
  const { r, scene, draw, image } = fixture()
  await draw()
  const saved = r.interactionRoots.get(image).planes[0].texture
  const replacement = { ...image, fills: [{ ...image.fills[0], image: 'replacement' }] }
  r.scene = { ...scene, nodes: { ...scene.nodes, image: replacement }, queuedClippedMotion: true }
  const index = bindScenePlan(r.scene, { version: 1, nodes: Object.keys(scene.nodes), roots: scene.roots,
    parents: [['image', 'page'], ['glass', 'page']], rootFor: [['image', 'page'], ['glass', 'page']],
    features: 2, imageUses: [['image', 0, 0]], unknownEffectSubtrees: [] })
  r.retireInteractionRoots(index.sources)
  expect(r.interactionBytes).toBe(0)
  expect(await draw()).not.toBe(saved)
  r.scene.queuedClippedMotion = false
  r.node.mockRejectedValueOnce(new Error('cancelled'))
  await expect(draw()).rejects.toThrow('cancelled')
  expect(r.interactionCapturing).toBe(false)
  expect(r.interactionRoots.size).toBe(0)
  expect(r.interactionBytes).toBe(0)
})

test('motion misses, changing sources and full caches do not create speculative copies', async () => {
  const { r, scene, image, draw } = fixture()
  scene.queuedClippedMotion = true
  await draw()
  scene.queuedClippedMotion = false
  r.nativeChanging.add(image.id)
  await draw()
  r.nativeChanging.clear()
  r.interactionBytes = backdropImageLimit
  await draw()
  r.interactionBytes = 0
  r.interactionRootBatch = undefined
  await draw()
  expect(r.copyInteractionSource).not.toHaveBeenCalled()
  expect(r.node).toHaveBeenCalledTimes(4)
  expect(r.interactionRoots.size).toBe(0)
  expect(r.interactionBytes).toBe(0)
})
