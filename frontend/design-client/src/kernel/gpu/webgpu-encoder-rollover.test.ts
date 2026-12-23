import { expect, test } from 'vitest'
import { WebGpuDriver } from './webgpu'
import {
  WebGpuInteractiveShaders,
  type ByteBoxScanPipelines,
  type InteractiveBindingCache,
} from './webgpu-interactive-shaders'
import type { RenderBundleCache } from './render-bundle-cache'
import type { Texture } from './types'

function fakeEncoder(name: string, calls: string[]): GPUCommandEncoder {
  const pass = {
    setPipeline() {},
    setBindGroup() {},
    setScissorRect() {},
    dispatchWorkgroups() {},
    draw() {},
    end() {},
  }
  return {
    beginComputePass() { calls.push(`${name}:compute`); return pass },
    beginRenderPass() { calls.push(`${name}:render`); return pass },
  } as unknown as GPUCommandEncoder
}

function replaceGlobal(key: string, value: unknown) {
  const globals = globalThis as unknown as Record<string, unknown>
  const had = Object.prototype.hasOwnProperty.call(globals, key)
  const previous = globals[key]
  Object.defineProperty(globals, key, { configurable: true, writable: true, value })
  return () => {
    if (had) Object.defineProperty(globals, key, { configurable: true, writable: true, value: previous })
    else delete globals[key]
  }
}

test('byte-box pass resolves the current encoder after uniform arena rollover', () => {
  const restoreCanvas = replaceGlobal('OffscreenCanvas', class {
    width = 1
    height = 1
  })
  try {
    const calls: string[] = []
  const stale = fakeEncoder('stale', calls)
  const fresh = fakeEncoder('fresh', calls)
  const u = new Float32Array(256)
  u.set([-49, 4, 255, 131, -49, 4, 255, 131])
  u[16] = 22
  u.set([54, 0, 0, 2], 36)
  const source = {
    resource: { format: 'rgba8unorm' },
    width: 255, height: 131, bytes: 255 * 131 * 4,
  } as unknown as Texture
  const target = {
    resource: { format: 'rgba8unorm' },
    width: 255, height: 131, bytes: 255 * 131 * 4,
    variableFilterStorage: true as const,
  } as unknown as Texture
  const pipeline = {} as GPUComputePipeline
  const layout = {} as GPUBindGroupLayout
  const scan = {
    pipeline, layout,
    tiled: { pipeline, layout },
    tiledBlocks: { pipeline, layout },
  } as unknown as ByteBoxScanPipelines
  const shaders = new WebGpuInteractiveShaders()
  shaders.byteBoxRequested = true
  shaders.byteBoxScan = scan
  const driver = new WebGpuDriver(false)
  const raw = driver as unknown as {
    encoder: GPUCommandEncoder
    uniform: (u: Float32Array) => { buffer: GPUBuffer; offset: number; size: number }
  }
  Object.assign(raw, {
    device: { createBindGroup: (descriptor: unknown) => descriptor } as unknown as GPUDevice,
    encoder: stale,
    textures: new Set([source, target]),
    interactiveShaders: shaders,
    bindingCache: {
      groupCreates: 0,
      view: () => ({} as GPUTextureView),
      group: (_key: readonly unknown[], _offset: number, create: () => GPUBindGroup) => create(),
    } as InteractiveBindingCache,
    uniform: () => {
      raw.encoder = fresh
      return { buffer: {} as GPUBuffer, offset: 0, size: 1024 }
    },
  })

    driver.pass(target, u, [source, source])

    expect(calls).toEqual(['fresh:compute'])
  } finally {
    restoreCanvas()
  }
})

test('hardware-linear dispatch resolves the current encoder after uniform arena rollover', () => {
  const restoreShaderStage = replaceGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 })
  try {
    const calls: string[] = []
  const stale = fakeEncoder('stale', calls)
  const fresh = fakeEncoder('fresh', calls)
  let current = stale
  const shaders = new WebGpuInteractiveShaders()
  shaders.hardwareLinearResampleModes.add(74)
  const u = new Float32Array(256)
  u[16] = 74
  const source = {
    resource: { format: 'rgba8unorm' },
    width: 80, height: 7, bytes: 80 * 7 * 4,
  } as unknown as Texture
  const target = {
    resource: { format: 'rgba8unorm' },
    width: 80, height: 7, bytes: 80 * 7 * 4,
  } as unknown as Texture
  const bindingCache: InteractiveBindingCache = {
    groupCreates: 0,
    view: () => ({} as GPUTextureView),
    group: (_key, _offset, create) => create(),
  }
  const device = {
    createBindGroupLayout: (descriptor: unknown) => descriptor,
    createSampler: (descriptor: unknown) => descriptor,
    createBindGroup: (descriptor: unknown) => descriptor,
  } as unknown as GPUDevice
  const renderBundles = { executeFullscreenQuad() {} } as unknown as RenderBundleCache

  const result = shaders.tryDispatchHardwareLinear({
    encoder: () => current,
    device,
    layerFormat: 'rgba8unorm',
    dynamicUniformBindings: false,
    hdr: false,
    disposed: false,
    lost: false,
    bindingCache,
    renderBundles,
    renderBundlesEnabled: false,
    modePipelines: new Map([[74, {} as GPURenderPipeline]]),
    uniform: () => {
      current = fresh
      return { buffer: {} as GPUBuffer, offset: 0, size: 1024 }
    },
    noteUnsubmittedTexture: () => {},
    noteDraw: () => {},
    u,
    pairSource: source,
    target,
    channels: 15,
    region: undefined,
    sourceWindow: undefined,
    displayFilter: false,
    filter: undefined,
  })

    expect(result).toBe('resample')
    expect(calls).toEqual(['fresh:render'])
  } finally {
    restoreShaderStage()
  }
})
