import { afterEach, expect, test, vi } from 'vitest'
import { resetResourceLimitsForTests, resourceLimits, selectResourceLimits } from './resource-budget'

const MiB = 1024 * 1024
const GiB = 1024 * MiB
const setWindow = (value: unknown) => Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value })

afterEach(() => {
  resetResourceLimitsForTests()
  Reflect.deleteProperty(globalThis, 'window')
})

test('product limits scale with trusted memory and disk with conservative floors and safe caps', () => {
  const small = selectResourceLimits({ memoryBytes: 512 * MiB, diskAvailableBytes: 64 * GiB, diskTotalBytes: 128 * GiB })
  const large = selectResourceLimits({ memoryBytes: 4 * GiB, diskAvailableBytes: 1024 * GiB, diskTotalBytes: 2048 * GiB })
  expect(small.maxDocumentFontTotalBytes).toBe(24 * MiB)
  expect(small.maxFillsPerLayer).toBe(16)
  expect(small.maxVariableModes).toBe(32)
  expect(small.maxCodegenNodes).toBe(200)
  expect(small.maxExportPixels).toBe(64_000_000)
  expect(small.maxAutoRevisions).toBe(64)
  expect(small.maxDocuments).toBe(16_384)
  for (const field of [
    'maxDocumentFonts', 'maxDocumentFontBytes', 'maxDocumentFontTotalBytes', 'maxHostFonts',
    'maxFillsPerLayer', 'maxEffectsPerLayer', 'maxVariableModes', 'maxNodeExportSettings',
    'maxExportScales', 'maxExportPresets', 'maxMeshAxis', 'maxMeshBakeDimension',
    'maxGradientStops', 'maxLayoutGrids', 'maxShapePoints', 'maxTextCodeUnits',
    'maxSmartSelectionLayers', 'maxLiveSelection', 'maxShapeBuilderSources', 'maxGridCells',
    'maxCodegenNodes', 'maxCodegenDepth', 'maxHtmlExportNodes', 'maxSketchLibrarySaveBytes',
    'maxExportSide', 'maxExportPixels', 'maxExportFileBytes', 'maxExportFolderFiles',
    'maxExportFolderTotalBytes', 'maxPdfBookBytes', 'maxAssetZipEntries',
    'maxPdfImportNodes', 'maxPdfImportFonts', 'maxPdfImportTotalFontBytes', 'maxFigImageBytes',
    'maxFigImageDimension', 'maxFigImagePixels', 'maxWebIrNodes',
    'maxFfmpegFrames', 'maxFfmpegFrameBytes', 'maxPluginImageBytes', 'maxSceneNodes',
    'maxCacheTiles', 'maxAutoRevisions', 'maxMilestoneRevisions', 'maxDocuments',
  ] as const) {
    expect(large[field], field).toBeGreaterThan(small[field])
  }
  // Single-asset motion audio is fixed to the 8 MiB base64 / 6 MiB raw contract
  // enforced by Rust animation_audio.rs so saved documents always reopen.
  expect(small.maxMotionAudioBytes).toBe(6 * MiB)
  expect(large.maxMotionAudioBytes).toBe(6 * MiB)
  expect(small.maxPdfBookFrames).toBe(512)
  expect(large.maxPdfBookFrames).toBe(512)
  expect(large.maxFillsPerLayer).toBe(128)
  expect(large.maxVariableModes).toBe(40)
  expect(large.maxCodegenNodes).toBe(1024)
  expect(large.maxExportPixels).toBe(256 * MiB)
})

test('resource limit selector fails closed on malformed host readings and caps extremes', () => {
  for (const memoryBytes of [undefined, 0, MiB - 1, 4 * GiB + 1, 1.5, '536870912'])
    expect(() => selectResourceLimits({ memoryBytes } as never)).toThrow(TypeError)
  for (const diskAvailableBytes of [0, -1, 1.5, '1024'])
    expect(() => selectResourceLimits({ memoryBytes: 512 * MiB, diskAvailableBytes } as never)).toThrow(TypeError)
  expect(() => selectResourceLimits({ memoryBytes: 512 * MiB, diskAvailableBytes: 2 * GiB, diskTotalBytes: GiB })).toThrow(TypeError)
  const huge = selectResourceLimits({ memoryBytes: 4 * GiB, diskAvailableBytes: 1024 * 1024 * GiB, diskTotalBytes: 2048 * 1024 * GiB })
  expect(huge.maxDocuments).toBe(1_000_000)
  expect(huge.maxExportFileBytes).toBe(1024 * MiB)
})

test('the runtime budget comes from the frozen desktop host bridge and ignores later caller changes', () => {
  const bridge = {
    resourceBudget: Object.freeze({ memoryBytes: 4 * GiB, diskAvailableBytes: 1024 * GiB, diskTotalBytes: 2048 * GiB }),
  }
  setWindow({ coreDesktop: bridge })
  expect(resourceLimits().maxDocumentFontTotalBytes).toBe(128 * MiB)
  expect(resourceLimits().maxExportPixels).toBe(256 * MiB)
  // A mutated or replaced bridge cannot change an already pinned process policy.
  setWindow({ coreDesktop: { resourceBudget: { memoryBytes: 512 * MiB, diskAvailableBytes: 64 * GiB } } })
  expect(resourceLimits().maxDocumentFontTotalBytes).toBe(128 * MiB)
})

test('malformed bridge readings fail closed to the conservative memory-derived policy', () => {
  setWindow({ coreDesktop: { resourceBudget: { memoryBytes: -1, diskAvailableBytes: -1 } } })
  const limits = resourceLimits()
  expect(limits.memoryBytes).toBeGreaterThanOrEqual(MiB)
  expect(limits.maxFillsPerLayer).toBeGreaterThanOrEqual(16)
})

test('reading resourceLimits before worker/test bootstrap never prematurely pins documentCapacity', async () => {
  vi.resetModules()
  const freshBudget = await import('./resource-budget')
  const freshCapacity = await import('./document-capacity')
  expect(freshBudget.resourceLimits().maxFillsPerLayer).toBeGreaterThanOrEqual(16)
  // Simulates a worker or test entrypoint pinning its trusted startup budget
  // after module-level imports have already evaluated resourceLimits().
  expect(() => freshCapacity.pinDocumentCapacity(2 * GiB, 'trusted-worker-bootstrap')).not.toThrow()
  expect(freshBudget.resourceLimits().memoryBytes).toBe(2 * GiB)
  expect(freshBudget.resourceLimits().maxFillsPerLayer).toBe(64)
})

test('renderer mirrors exhausted disk and per-document font ceilings', () => {
  for (const diskAvailableBytes of [0, 1, MiB, 128 * GiB]) {
    const limits = selectResourceLimits({ memoryBytes: 4 * GiB, diskAvailableBytes, diskTotalBytes: 256 * GiB })
    expect(limits.maxDocumentFontBytes).toBeLessThanOrEqual(limits.maxDocumentFontTotalBytes)
    expect(limits.maxExportFileBytes).toBeLessThanOrEqual(diskAvailableBytes)
    expect(limits.maxArchiveExportFileBytes).toBeLessThanOrEqual(diskAvailableBytes)
    expect(limits.maxMotionSvgBytes).toBeLessThanOrEqual(diskAvailableBytes)
  }
})
