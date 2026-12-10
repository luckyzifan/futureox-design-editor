import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import { baseCompositorModes } from './compositor-modes'
import { SOURCE_IMAGE_LAYER_MODE, SOURCE_LAYER_MODE } from './source-layer'
import { DENSE_PAINT_MODE } from './dense-paint-shader'
import { type GpuScene } from './types'

// CPU-only admission contracts for the concurrent preparation waves. Only the
// GPU boundary is fake: production initialize, prepareScene, registry and
// publication checks always run. The recorded createRenderPipelineAsync
// descriptor multiset must stay identical to the sequential preparation it
// replaced (set equality; interleaving order may differ).

type Descriptor = {
  layout: any
  vertex: { module: any; entryPoint: string }
  fragment: { module: any; entryPoint: string; targets: any[]; constants?: Record<string, number> }
  primitive: { topology: string }
}

const normalize = (d: Descriptor) => JSON.stringify({
  module: d.vertex.module.label,
  vertex: d.vertex.entryPoint,
  entry: d.fragment.entryPoint,
  formats: d.fragment.targets.map((t) => t.format),
  constants: d.fragment.constants,
  layouts: Array.isArray(d.layout?.bindGroupLayouts) ? d.layout.bindGroupLayouts.length : 0,
})

function deviceBoundary(options: { delayMs?: (index: number) => number; reject?: (d: Descriptor) => unknown } = {}) {
  const starts: Descriptor[] = []
  let nextId = 0
  const device: any = {
    features: new Set(),
    limits: { maxTextureDimension2D: 16384, minUniformBufferOffsetAlignment: 256, maxColorAttachments: 4, maxColorAttachmentBytesPerSample: 64 },
    lost: new Promise(() => {}), addEventListener() {},
    createShaderModule: (descriptor: any) => ({ ...descriptor, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: object) => d,
    createPipelineLayout: (d: object) => d,
    async createRenderPipelineAsync(descriptor: Descriptor) {
      const rejection = options.reject?.(descriptor)
      if (rejection !== undefined) throw rejection
      const delay = options.delayMs?.(starts.length) ?? 0
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      starts.push(descriptor)
      return { ...descriptor, boundaryId: ++nextId }
    },
    createBuffer: ({ size }: { size: number }) => ({ size, destroy() {} }),
    createTexture: ({ size, format }: { size: number[]; format: string }) => ({
      width: size[0], height: size[1], format, destroy() {}, createView() { return { texture: {} } },
    }),
    createBindGroup: (d: unknown) => d,
    createCommandEncoder() {
      return {
        beginRenderPass() {
          return { setPipeline() {}, setBindGroup() {}, setScissorRect() {}, setVertexBuffer() {}, draw() {}, end() {} }
        },
        finish: () => ({}),
      }
    },
    pushErrorScope: vi.fn(), popErrorScope: vi.fn(async () => null),
    queue: { writeBuffer: vi.fn(), submit: vi.fn(), onSubmittedWorkDone: async () => {} },
  }
  const context = { configure() {}, getConfiguration: () => ({ toneMapping: { mode: 'standard' } }) }
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 })
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_SRC: 4, COPY_DST: 8 })
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, STORAGE: 2, COPY_SRC: 4, COPY_DST: 8, VERTEX: 16 })
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return context }
  })
  vi.stubGlobal('navigator', { gpu: {
    requestAdapter: async () => ({ features: new Set(), requestDevice: async () => device }),
    getPreferredCanvasFormat: () => 'rgba8unorm',
  } })
  return { device, starts }
}

function startDriver(boundary = deviceBoundary()) {
  const driver = new WebGpuDriver(true, false, true, false)
  const raw = driver as unknown as { initialize(): Promise<void>; pipelines: { buildMs: number } }
  return { driver, raw, boundary, ready: raw.initialize() }
}

const rect = { x: 0, y: 0, w: 8, h: 8 }
function fixtureNode(overrides: Record<string, unknown> = {}) {
  return {
    id: 'node', rect, matrix: [1, 0, 0, 1, 0, 0], inverse: [1, 0, 0, 1, 0, 0],
    size: [8, 8], fill: { first: 0, count: 0, rect, rule: 'nonzero' },
    fills: [], strokes: [], children: [], effects: [], opacity: 1, blend: 'normal', ...overrides,
  }
}
function fixtureScene(nodes: Record<string, unknown>, overrides: Record<string, unknown> = {}): GpuScene {
  return {
    version: 8, width: 8, height: 8, output: rect, extent: rect, floatCompositing: true,
    coherentSamples: false, integratedBlur: true, background: '#ffffff', transparent: false,
    grid: false, view: { x: 0, y: 0, zoom: 1 }, roots: Object.keys(nodes), nodes, vertices: [], ...overrides,
  } as GpuScene
}
const sceneA = () => fixtureScene({ node: fixtureNode() })
const sceneB = () => fixtureScene({ node: fixtureNode({ effects: [
  { kind: 'blur', radius: 8, visible: true }, { kind: 'motion-blur', visible: true },
  { kind: 'texture', visible: true, texture: { noise: false } },
] }) }, { integratedBlur: false, canvasBlurApproximation: true })
const sceneC = () => fixtureScene({ node: fixtureNode({
  fill: { first: 0, count: 4, rect, rule: 'nonzero', area: { fingerprint: 'fixture' } },
}) }, {
  coherentSamples: true, sourceDetailTile: true, displayImageSource: true,
  densePaint: { sources: { s0: 1, s1: 1, s2: 1, s3: 1, s4: 1, s5: 1, s6: 1, s7: 1 } },
  colorManagement: { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 },
})

// Golden descriptor multisets, captured once and asserted set-equal. They pin
// exactly which pipelines a given scene demand admits, regardless of the
// concurrent interleaving of the preparation waves.
const GOLDEN: Record<string, string[]> = {
  sceneA: [
    "{\"module\":\"Analytic solid and gradient batch\",\"vertex\":\"quad\",\"entry\":\"analyticSolidFragment\",\"formats\":[\"rgba32float\"],\"layouts\":2}",
    "{\"module\":\"Instanced sampled solid batch\",\"vertex\":\"solidQuad\",\"entry\":\"solidFragment\",\"formats\":[\"rgba32float\"],\"layouts\":2}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactAlphaResolve\",\"formats\":[\"r32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactCopyCorner\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactImageResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactNormal\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactNormalCorner\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactPresent\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactPresent\",\"formats\":[\"rgba8unorm\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactShadowOver\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactSolidPaintOver\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":17},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":20},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":15},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":19},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":1},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":21},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":23},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":24},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":25},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":26},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":27},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":28},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":29},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":2},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":30},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba8unorm\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba8unorm\"],\"constants\":{\"COMPOSITOR_MODE\":20},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"maskExtrema\",\"formats\":[\"r32float\"],\"constants\":{},\"layouts\":1}",
  ],
  sceneB: [
    "{\"module\":\"Analytic solid and gradient batch\",\"vertex\":\"quad\",\"entry\":\"analyticSolidFragment\",\"formats\":[\"rgba32float\"],\"layouts\":2}",
    "{\"module\":\"Canvas procedural texture\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Canvas separable gaussian\",\"vertex\":\"quad\",\"entry\":\"fragmentRgba\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Canvas separable gaussian\",\"vertex\":\"quad\",\"entry\":\"fragmentScalar\",\"formats\":[\"r32float\"],\"layouts\":1}",
    "{\"module\":\"Canvas spatial blur\",\"vertex\":\"quad\",\"entry\":\"canvasMotionBlur\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Instanced sampled solid batch\",\"vertex\":\"solidQuad\",\"entry\":\"solidFragment\",\"formats\":[\"rgba32float\"],\"layouts\":2}",
    // Modes 74/75 join the display-blur scene through the display pyramid
    // blur policy (identical on the sequential and the parallel preparation).
    "{\"module\":\"Reduced Gaussian display reconstruction\",\"vertex\":\"quad\",\"entry\":\"downsample\",\"formats\":[\"rgba32float\"],\"constants\":{},\"layouts\":1}",
    "{\"module\":\"Reduced Gaussian display reconstruction\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactAlphaResolve\",\"formats\":[\"r32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactCopyCorner\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactImageResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactNormal\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactNormalCorner\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactPresent\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactPresent\",\"formats\":[\"rgba8unorm\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactShadowOver\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactSolidPaintOver\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":17},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":20},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":15},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":19},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":1},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":21},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":23},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":24},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":25},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":26},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":27},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":28},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":29},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":2},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":30},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":61},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":8},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba8unorm\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba8unorm\"],\"constants\":{\"COMPOSITOR_MODE\":20},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"maskExtrema\",\"formats\":[\"r32float\"],\"constants\":{},\"layouts\":1}",
  ],
  sceneC: [
    "{\"module\":\"Analytic solid and gradient batch\",\"vertex\":\"quad\",\"entry\":\"analyticSolidFragment\",\"formats\":[\"rgba32float\"],\"layouts\":2}",
    "{\"module\":\"Instanced sampled solid batch\",\"vertex\":\"solidQuad\",\"entry\":\"solidFragment\",\"formats\":[\"rgba32float\"],\"layouts\":2}",
    "{\"module\":\"Sample-only exact area coverage\",\"vertex\":\"areaQuad\",\"entry\":\"areaSampleFragment\",\"formats\":[\"r32float\"],\"layouts\":1}",
    "{\"module\":\"Sample-only exact area coverage\",\"vertex\":\"areaQuad\",\"entry\":\"areaSampleFragment\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Sample-only exact area coverage\",\"vertex\":\"areaQuad\",\"entry\":\"areaSampleFragment\",\"formats\":[\"rgba8unorm\"],\"layouts\":1}",
    "{\"module\":\"Screen finite image source\",\"vertex\":\"quad\",\"entry\":\"exactImageResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactAlphaResolve\",\"formats\":[\"r32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactCopyCorner\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactImageResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactNormal\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactNormalCorner\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactPresent\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactPresent\",\"formats\":[\"rgba8unorm\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactResolveStep\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactShadowOver\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"exactSolidPaintOver\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":17},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"r32float\"],\"constants\":{\"COMPOSITOR_MODE\":20},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":15},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":19},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":1},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":21},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":23},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":24},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":25},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":26},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":27},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":28},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":29},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":2},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"constants\":{\"COMPOSITOR_MODE\":30},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba8unorm\"],\"constants\":{\"COMPOSITOR_MODE\":12},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba8unorm\"],\"constants\":{\"COMPOSITOR_MODE\":20},\"layouts\":1}",
    "{\"module\":\"Self-developed vector compositor\",\"vertex\":\"quad\",\"entry\":\"maskExtrema\",\"formats\":[\"r32float\"],\"constants\":{},\"layouts\":1}",
    "{\"module\":\"dense-paint\",\"vertex\":\"quad\",\"entry\":\"densePaint\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"dense-paint\",\"vertex\":\"quad\",\"entry\":\"denseSourcePair\",\"formats\":[\"rgba32float\",\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"source-image-layer\",\"vertex\":\"quad\",\"entry\":\"imageLayer\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"source-layer\",\"vertex\":\"quad\",\"entry\":\"fragment\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"module\":\"source-layer\",\"vertex\":\"quad\",\"entry\":\"sourceLayerPair\",\"formats\":[\"rgba32float\",\"rgba32float\"],\"layouts\":1}",
    "{\"vertex\":\"areaQuad\",\"entry\":\"areaFragment\",\"formats\":[\"r32float\"],\"layouts\":1}",
    "{\"vertex\":\"areaQuad\",\"entry\":\"areaFragment\",\"formats\":[\"rgba32float\"],\"layouts\":1}",
    "{\"vertex\":\"areaQuad\",\"entry\":\"areaFragment\",\"formats\":[\"rgba8unorm\"],\"layouts\":1}",
  ],
}

beforeEach(() => {
  vi.stubEnv('VITE_DESIGN_DYNAMIC_UNIFORMS', '0')
  vi.stubEnv('VITE_DESIGN_GPU_TIMINGS', '0')
  vi.stubEnv('VITE_DESIGN_SAMPLE_ONLY_COVERAGE', '0')
  vi.stubEnv('VITE_DESIGN_STATIC_IMAGE_BLUR_CACHE', '0')
  vi.stubEnv('VITE_DESIGN_GAUSSIAN_PREFIX', '0')
  vi.stubEnv('VITE_DESIGN_LAZY_PIPELINES', '1')
  vi.stubEnv('VITE_DESIGN_PIPELINE_IDLE_WARMUP', '0')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

test('golden: plain managed scene descriptor multiset and readiness', async () => {
  const f = startDriver(); await f.ready
  await f.driver.prepareScene(sceneA())
  const actual = f.boundary.starts.map(normalize).sort()
  if (GOLDEN.sceneA.length === 0) console.error('GOLDEN_A ' + JSON.stringify(actual))
  expect(actual).toEqual(GOLDEN.sceneA)
  expect([...(f.driver as any).modePipelines.keys()].sort((a, b) => a - b))
    .toEqual([...baseCompositorModes].sort((a, b) => a - b))
  expect([...(f.driver as any).canvasSpatialPipelines.keys()]).toEqual([])
})

test('golden: display blur scene adds mode 61, spatial blur, gaussian and texture programs', async () => {
  vi.stubEnv('VITE_DESIGN_CANVAS_GAUSSIAN_2PASS', '1')
  vi.stubEnv('VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL', '1')
  const f = startDriver(); await f.ready
  await f.driver.prepareScene(sceneB(), true)
  const actual = f.boundary.starts.map(normalize).sort()
  if (GOLDEN.sceneB.length === 0) console.error('GOLDEN_B ' + JSON.stringify(actual))
  expect(actual).toEqual(GOLDEN.sceneB)
  expect([...(f.driver as any).canvasSpatialPipelines.keys()]).toEqual([61])
  expect([...(f.driver as any).modePipelines.keys()].sort((a, b) => a - b))
    // 74/75 come from the display pyramid blur policy of the blur scene.
    .toEqual([...new Set([...baseCompositorModes, 8, 61, 74, 75])].sort((a, b) => a - b))
  expect((f.driver as any).canvasGaussianRgbaPipeline).toBeDefined()
  expect((f.driver as any).canvasTexturePipeline).toBeDefined()
  const push = f.boundary.device.pushErrorScope as ReturnType<typeof vi.fn>
  const pop = f.boundary.device.popErrorScope as ReturnType<typeof vi.fn>
  expect(push.mock.calls.length).toBe(pop.mock.calls.length)
})

test('golden: optional groups (sample-only, source layers, dense pairs, display image) compile concurrently', async () => {
  vi.stubEnv('VITE_DESIGN_SAMPLE_ONLY_COVERAGE', '1')
  const f = startDriver(); await f.ready
  await f.driver.prepareScene(sceneC(), true)
  const actual = f.boundary.starts.map(normalize).sort()
  if (GOLDEN.sceneC.length === 0) console.error('GOLDEN_C ' + JSON.stringify(actual))
  expect(actual).toEqual(GOLDEN.sceneC)
  expect([...(f.driver as any).modePipelines.keys()].sort((a, b) => a - b))
    .toEqual([...baseCompositorModes, SOURCE_LAYER_MODE, SOURCE_IMAGE_LAYER_MODE, DENSE_PAINT_MODE].sort((a, b) => a - b))
  expect((f.driver as any).sourceLayerPairPipeline).toBeDefined()
  expect((f.driver as any).densePairPipeline).toBeDefined()
  expect(f.driver.densePairsReady).toBe(true)
  expect(f.driver.sourceLayersReady).toBe(true)
  expect((f.driver as any).displayImagePipeline).toBeDefined()
  expect((f.driver as any).sampleOnlyScalarPipeline).toBeDefined()
  expect((f.driver as any).sampleOnlyCoverageEligibleScenes).toBe(1)
})

test('staggered device completion yields the same descriptor multiset and readiness', async () => {
  vi.stubEnv('VITE_DESIGN_SAMPLE_ONLY_COVERAGE', '1')
  const staggered = deviceBoundary({ delayMs: (index) => (index % 4) * 7 })
  const f = startDriver(staggered)
  await f.ready
  await f.driver.prepareScene(sceneC(), true)
  expect(staggered.starts.map(normalize).sort()).toEqual(GOLDEN.sceneC)
  expect([...(f.driver as any).modePipelines.keys()].sort((a, b) => a - b))
    .toEqual([...baseCompositorModes, SOURCE_LAYER_MODE, SOURCE_IMAGE_LAYER_MODE, DENSE_PAINT_MODE].sort((a, b) => a - b))
  expect(f.driver.densePairsReady).toBe(true)
})

test('a rejected scene-demand pipeline rejects prepareScene and defers the mode wave exactly as before', async () => {
  const f = startDriver(deviceBoundary({ reject: (d) =>
    d.fragment.entryPoint === 'exactShadowOver' ? Error('compile failed') : undefined }))
  await f.ready
  await expect(f.driver.prepareScene(sceneA())).rejects.toThrow('compile failed')
  // The mode wave must not have started behind a failed scene demand.
  expect([...(f.driver as any).modePipelines.keys()].sort((a, b) => a - b)).toEqual([12])
  await expect(f.driver.prepareScene(sceneA())).rejects.toThrow('compile failed')
})

test('a rejected mode pipeline rejects prepareScene while sibling modes stay published', async () => {
  const f = startDriver(deviceBoundary({ reject: (d) =>
    d.fragment.constants && (d.fragment.constants as Record<string, number>).COMPOSITOR_MODE === 15
      ? Error('mode 15 failed') : undefined }))
  await f.ready
  await expect(f.driver.prepareScene(sceneA())).rejects.toThrow('mode 15 failed')
  expect([...(f.driver as any).modePipelines.keys()].sort((a, b) => a - b))
    .toEqual(baseCompositorModes.filter((mode) => mode !== 15).sort((a, b) => a - b))
})

test('optional group failure stays absorbed and never fails the scene', async () => {
  vi.stubEnv('VITE_DESIGN_SAMPLE_ONLY_COVERAGE', '1')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const f = startDriver(deviceBoundary({ reject: (d) =>
    d.vertex.module.label === 'source-layer' ? Error('source layer failed') : undefined }))
  await f.ready
  await expect(f.driver.prepareScene(sceneC(), true)).resolves.toBeUndefined()
  expect((f.driver as any).sourceLayersFailed).toBe(true)
  expect(f.driver.sourceLayersReady).toBe(false)
  // Unrelated concurrent groups still publish atomically.
  expect((f.driver as any).modePipelines.has(DENSE_PAINT_MODE)).toBe(true)
  expect((f.driver as any).densePairPipeline).toBeDefined()
  expect((f.driver as any).displayImagePipeline).toBeDefined()
  expect((f.driver as any).sampleOnlyScalarPipeline).toBeDefined()
})
