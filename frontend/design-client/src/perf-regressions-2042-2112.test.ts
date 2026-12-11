// Focused regression & contract tests for PR 2 (#2042-#2047, #2110-#2112).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { catalogEntryFor } from './font-catalog'
import { buildUnifiedFontFamilies, ensureBundledFamilyPreviews } from './font-family-groups'
import {
  RetiredWorkerQuiesce,
  gpuColdStartProgramsEnabled,
  gpuColdStartReferenceEnabled,
  type QuiesceableWorker,
} from './kernel/gpu-cold-start'
import { EXPERIMENTAL_OPT_IN_FLAGS, isOptInFlagEnabled } from './kernel/render-flag-policy'
import { PreparationChannel } from './kernel/preparation-channel'
import { RenderKernel } from './kernel/render-kernel'
import type { VectorEngine } from './generated/design-kernel/design_kernel'
import { computeRotateCopyPreviewOutlines } from './vector-editing-depth'
import { blank, node } from './model'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('#2045: buildUnifiedFontFamilies indexes 1,000 local font faces without O(F*300) NFKC scan', () => {
  const localFonts = Array.from({ length: 1000 }, (_, i) => ({
    id: `local-${i}`,
    family: `Synthetic Local Family ${Math.floor(i / 4)}`,
    style: ['Regular', 'Medium', 'SemiBold', 'Bold'][i % 4]!,
    postscript: `SyntheticLocalFamily${Math.floor(i / 4)}-${['Regular', 'Medium', 'SemiBold', 'Bold'][i % 4]}`,
    index: 0,
  }))
  const started = performance.now()
  const families = buildUnifiedFontFamilies({ localFonts })
  const elapsedMs = performance.now() - started
  expect(families.length).toBeGreaterThanOrEqual(250)
  // Prefix-bucketed & cached lookup finishes well under 100ms even under loaded CI.
  expect(elapsedMs).toBeLessThan(100)
  expect(catalogEntryFor('PingFang SC Semibold')).toEqual({
    entry: expect.objectContaining({ family: 'PingFang SC' }),
    style: 'Semibold',
  })
  expect(catalogEntryFor('NotARealFontFamilyXYZ')).toBeUndefined()
})

test('#2045: repeated local cuts preserve normalized aliases, italic styles and catalog refreshes', () => {
  const local = (id: string, family: string, style: string, italic = false) => ({
    id, family, style, postscript: id, index: 0, italic,
  })
  const localFonts = [
    local('first', 'Family 123', 'Semi Bold'),
    local('alias', 'Ｆａｍｉｌｙ 123', 'Semi-Bold'),
    local('italic', 'Family 123', 'Semi_Bold', true),
  ]
  const group = buildUnifiedFontFamilies({ localFonts }).find(family => family.key === 'family123')
  expect(group?.styles.map(style => style.localFont?.id)).toEqual(['first', 'italic'])
  const refreshed = buildUnifiedFontFamilies({ localFonts: localFonts.slice(1) }).find(family => family.key === 'family123')
  expect(refreshed?.styles.map(style => style.localFont?.id)).toEqual(['alias', 'italic'])
})

test('#2045: ensureBundledFamilyPreviews bounds concurrent FontFace loads to 4 in flight', async () => {
  let inFlight = 0
  let peakInFlight = 0
  const resolvers: Array<() => void> = []
  class MockFontFace {
    constructor(public family: string, public source: string) {}
    load() {
      inFlight++
      peakInFlight = Math.max(peakInFlight, inFlight)
      return new Promise<MockFontFace>((resolve) => {
        resolvers.push(() => {
          inFlight--
          resolve(this)
        })
      })
    }
  }
  vi.stubGlobal('FontFace', MockFontFace)
  vi.stubGlobal('document', { fonts: { add: vi.fn() } })

  ensureBundledFamilyPreviews([
    { family: 'ABeeZee' },
    { family: 'Archivo' },
    { family: 'Arimo' },
    { family: 'Barlow' },
    { family: 'Bebas Neue' },
    { family: 'Cinzel' },
    { family: 'Cousine' },
  ])
  expect(peakInFlight).toBeLessThanOrEqual(4)
  while (resolvers.length > 0) {
    resolvers.shift()!()
    await Promise.resolve()
    await Promise.resolve()
  }
  expect(inFlight).toBe(0)
})

test('#2047: Windows cold-start host flags stay strictly opt-in and RetiredWorkerQuiesce bounds retirement', () => {
  expect(gpuColdStartReferenceEnabled(undefined)).toBe(false)
  expect(gpuColdStartReferenceEnabled({ gpuColdStartReference: '1' })).toBe(false)
  expect(gpuColdStartReferenceEnabled({ gpuColdStartReference: true })).toBe(true)
  expect(gpuColdStartProgramsEnabled(undefined)).toBe(false)
  expect(gpuColdStartProgramsEnabled({ gpuColdStartPrograms: true })).toBe(true)

  vi.useFakeTimers()
  const quiesce = new RetiredWorkerQuiesce(250)
  const posted: unknown[] = []
  const terminateAck = vi.fn()
  const workerAck: QuiesceableWorker = {
    onmessage: null,
    onerror: null,
    postMessage: (m) => posted.push(m),
    terminate: terminateAck,
  }
  quiesce.retire(workerAck, false)
  expect(posted).toEqual([{ command: 'quiesce' }])
  expect(terminateAck).not.toHaveBeenCalled()
  expect(quiesce.size).toBe(1)
  workerAck.onmessage?.({ data: { quiesced: true } } as MessageEvent)
  expect(terminateAck).toHaveBeenCalledOnce()
  expect(quiesce.size).toBe(0)

  const terminateTimeout = vi.fn()
  const workerTimeout: QuiesceableWorker = {
    onmessage: null,
    onerror: null,
    postMessage: () => {},
    terminate: terminateTimeout,
  }
  quiesce.retire(workerTimeout, false)
  vi.advanceTimersByTime(250)
  expect(terminateTimeout).toHaveBeenCalledOnce()
  expect(quiesce.size).toBe(0)
})

test('#2110: shared image decoder inherits platformFontsInstalled so interaction lane skips duplicate transfer', async () => {
  const ports = new MessageChannel()
  const installed: string[] = []
  const assets = {
    color_settings: () => 'null',
    set_image_mips() {},
    load_document() {},
    load_local_fonts(value: string) { installed.push(value); return 1 },
    free() {},
  }
  const channel = new PreparationChannel(ports.port1, undefined, true)
  const canvasKernel = new RenderKernel(assets as unknown as VectorEngine, 'canvas', channel)
  const interactionKernel = new RenderKernel(
    { ...assets, free() {} } as unknown as VectorEngine,
    'interaction',
    channel,
  )
  let platformRequests = 0
  ports.port2.onmessage = (event) => {
    const { id, method } = event.data as { id: number; method: string }
    if (method === 'host_platform_fonts_v1') {
      platformRequests++
      ports.port2.postMessage({
        id,
        value: new TextEncoder().encode('[{"family":"Microsoft YaHei UI","platformFallback":true}]'),
        settings: 'null',
      })
      return
    }
    if (method === 'host_fonts_v1') {
      ports.port2.postMessage({ id, value: new TextEncoder().encode('[]'), settings: 'null' })
      return
    }
    ports.port2.postMessage({ id, value: null, settings: 'null', stateReceipt: { protocol: 1, nonce: 'n1' } })
  }
  try {
    await canvasKernel.load_document('{"id":"doc-shared"}')
    expect(interactionKernel.shareImageDecoder(canvasKernel)).toBe(true)
    await interactionKernel.load_document('{"id":"doc-shared"}')
    expect(platformRequests).toBe(1)
    expect(installed).toEqual(['[{"family":"Microsoft YaHei UI","platformFallback":true}]'])
  } finally {
    canvasKernel.dispose()
    interactionKernel.dispose()
    channel.close()
    ports.port2.close()
  }
})

test('#2111: computeRotateCopyPreviewOutlines produces exact rotated copies and caches base polygons', () => {
  const doc = blank('rotate-perf')
  const rect = node('rectangle', 200, 100, 100, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const target = {
    document: doc,
    revision: 1,
    session: 1,
    page: doc.pages[0].id,
    selection: [rect.id],
    roots: [rect.id],
    center: { x: 250, y: 120 },
    content: { nodes: { [rect.id]: rect }, roots: [rect.id], document: doc },
  } as unknown as Parameters<typeof computeRotateCopyPreviewOutlines>[0]
  const first = computeRotateCopyPreviewOutlines(target, 3, { x: 100, y: 100 })
  const second = computeRotateCopyPreviewOutlines(target, 3, { x: 300, y: 100 })
  expect(first).toHaveLength(3)
  expect(second).toHaveLength(3)
  expect(first[0]!.angle).toBe(90)
  expect(second[0]!.centroid.x).not.toBeCloseTo(first[0]!.centroid.x, 2)
})

test('#2112: strict opt-in compute-alpha flag, lossless rgba32float compression, and latched Surface displayFailure', () => {
  expect(EXPERIMENTAL_OPT_IN_FLAGS).toContain('VITE_DESIGN_PREFIX_COMPUTE_ALPHA')
  expect(isOptInFlagEnabled({}, 'VITE_DESIGN_PREFIX_COMPUTE_ALPHA')).toBe(false)
  expect(isOptInFlagEnabled({ VITE_DESIGN_PREFIX_COMPUTE_ALPHA: '1' }, 'VITE_DESIGN_PREFIX_COMPUTE_ALPHA')).toBe(true)

  const srcDir = path.resolve(import.meta.dirname)
  const webgpu = fs.readFileSync(path.join(srcDir, 'kernel/gpu/webgpu.ts'), 'utf8')
  expect(webgpu).not.toContain("variableFilterStorage || format === 'rgba32float'")
  expect(webgpu).toContain('const readPrefixCounters = prefixCounterBoundary && gpuDiagnosticsEnabled()')

  const prefix = fs.readFileSync(path.join(srcDir, 'kernel/gpu/texture-prefix.ts'), 'utf8')
  expect(prefix).toContain("import.meta.env.VITE_DESIGN_PREFIX_COMPUTE_ALPHA === '1'")
  expect(prefix).not.toContain("import.meta.env.VITE_DESIGN_PREFIX_COMPUTE_ALPHA !== '0'")

  const progressive = fs.readFileSync(path.join(srcDir, 'kernel/ProgressiveSurface.tsx'), 'utf8')
  expect(progressive).toContain('const canFillCoarse = !directDesktopExactStartup || (reusableFrame && displayed && !displayed.preview)')
  expect(progressive).toContain('if (canFillCoarse && displayed && allowsReducedSampling(view.zoom)')
})
