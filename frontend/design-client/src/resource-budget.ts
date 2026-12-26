/** Host-owned dynamic resource budget for product limits.
 *
 * Every limit derives from the trusted startup memory allowance and the local
 * volume capacity supplied by the desktop host. No document, plugin, renderer
 * setting or RPC argument can widen these values: bootstrap reads the frozen
 * bridge once, validation fails closed to the conservative baseline, and the
 * process-wide policy never changes after startup.
 */
import { peekDocumentCapacity } from './document-capacity'

const KIB = 1024
const MIB = 1024 * KIB
const GIB = 1024 * MIB

/** Persisted document/FIG mode count, mirrored by the Rust kernel. */
export const MAX_DOCUMENT_VARIABLE_MODES = 40

export type ResourceBudgetInput = Readonly<{
  memoryBytes: number
  diskAvailableBytes?: number
  diskTotalBytes?: number
  gpuWorkingBudgetMiB?: number
}>

export type ResourceLimits = Readonly<{
  memoryBytes: number
  diskAvailableBytes: number
  diskTotalBytes: number
  maxDocumentFonts: number
  maxDocumentFontBytes: number
  maxDocumentFontTotalBytes: number
  maxHostFonts: number
  maxHostFontBytes: number
  maxHostFontPayloadBytes: number
  maxHostFontWireBytes: number
  maxPlatformFontPayloadBytes: number
  maxPlatformFontWireBytes: number
  maxFillsPerLayer: number
  maxStrokesPerLayer: number
  maxEffectsPerLayer: number
  maxVariableModes: number
  maxNodeExportSettings: number
  maxExportScales: number
  maxExportPresets: number
  maxExportPresetItems: number
  maxExportPresetsBytes: number
  maxMeshAxis: number
  maxMeshBakeDimension: number
  maxGradientStops: number
  maxBlurStops: number
  maxLayoutGrids: number
  maxShapePoints: number
  maxTextCodeUnits: number
  maxSmartSelectionLayers: number
  maxLiveSelection: number
  maxBatchPasteRoots: number
  maxPropertyTargets: number
  maxClipboardPacketBytes: number
  maxShapeBuilderSources: number
  maxGridCells: number
  maxBooleanOperands: number
  maxAutoRevisions: number
  maxMilestoneRevisions: number
  maxDocuments: number
  sqliteMmapBytes: number
  sqliteCacheBytes: number
  deltaHeadCacheBytes: number
  headsCacheBytes: number
  maxHomeFolders: number
  maxHomePinned: number
  maxHomeStarred: number
  maxHomeThumbnails: number
  maxHomeFolderEntries: number
  maxHomeFormats: number
  maxHomeThumbnailBytes: number
  maxRecentDocuments: number
  maxHistoryDiffEntries: number
  maxHistorySelectionLayers: number
  maxSketchHistoryEntries: number
  maxSketchHistoryBytes: number
  maxCodegenNodes: number
  maxCodegenDepth: number
  maxHtmlExportNodes: number
  maxSketchLibrarySaveBytes: number
  maxExportSide: number
  maxExportPixels: number
  maxRasterBatchPixels: number
  maxPreviewPixels: number
  maxPreviewResponseBytes: number
  maxAutomationNativeBytes: number
  maxExportFileBytes: number
  maxArchiveExportFileBytes: number
  maxExportFolderFiles: number
  maxExportFolderTotalBytes: number
  maxDragExportFiles: number
  maxDragExportTotalBytes: number
  maxPdfBookFrames: number
  maxPdfBookBytes: number
  maxAssetZipEntries: number
  maxProductFdBytes: number
  maxProductHtmlZipBytes: number
  maxProductAssetZipBytes: number
  maxProductPdfBytes: number
  maxMotionBytes: number
  maxMotionSvgBytes: number
  maxMotionVideoBytes: number
  maxPdfSetFiles: number
  maxPdfImportNodes: number
  maxPdfImportFonts: number
  maxPdfImportFontBytes: number
  maxPdfImportTotalFontBytes: number
  maxPdfImportDctBytes: number
  maxFigImageBytes: number
  maxFigImageDimension: number
  maxFigImagePixels: number
  maxWebIrNodes: number
  maxWebIrDataUriBytes: number
  maxWebIrTextChars: number
  maxMotionAudioBytes: number
  maxDecodedAudioBytes: number
  maxFfmpegFrames: number
  maxFfmpegFrameBytes: number
  maxFfmpegOutputBytes: number
  maxPluginImageBytes: number
  maxPluginZipBytes: number
  maxSceneNodes: number
  maxCacheTiles: number
  maxGpuCommands: number
}>

const clamp = (minimum: number, value: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, Math.floor(value)))

function positiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Pure selector, unit-testable without any host bridge. Memory scales edit
 * and working-set counts; disk capacity scales durable retention and export
 * staging. Both enter only through trusted host readings. */
export function selectResourceLimits(input: ResourceBudgetInput): ResourceLimits {
  const memoryBytes = input?.memoryBytes
  if (!positiveSafeInteger(memoryBytes) || memoryBytes < MIB || memoryBytes > 4 * GIB)
    throw new TypeError('Invalid trusted resource memory budget')
  const diskAvailable = input.diskAvailableBytes === undefined
    ? Math.min(1024 * GIB, Math.max(8 * GIB, memoryBytes * 32))
    : input.diskAvailableBytes
  if (diskAvailable !== 0 && !positiveSafeInteger(diskAvailable)) throw new TypeError('Invalid trusted resource disk availability')
  const diskTotal = input.diskTotalBytes === undefined ? diskAvailable : input.diskTotalBytes
  if (!positiveSafeInteger(diskTotal) || diskTotal < diskAvailable)
    throw new TypeError('Invalid trusted resource disk capacity')
  const M = memoryBytes
  const D = diskAvailable
  const H = diskTotal
  void H
  const mem = (base: number, divisor: number, cap: number) => clamp(base, M / divisor, cap)
  const disk = (base: number, divisor: number, cap: number) => clamp(base, D / divisor, cap)
  const both = (base: number, memDivisor: number, diskDivisor: number, cap: number) =>
    Math.min(D, clamp(base, Math.min(M / memDivisor, D / diskDivisor), cap))

  const maxDocumentFontTotalBytes = mem(24 * MIB, 32, 1024 * MIB)
  const maxDocumentFontBytes = Math.min(maxDocumentFontTotalBytes, mem(20 * MIB, 24, 256 * MIB))
  const maxHostFontPayloadBytes = mem(64 * MIB, 8, 1024 * MIB)
  const maxHostFontWireBytes = clamp(48 * MIB, maxHostFontPayloadBytes * 2, 2 * GIB)
  const maxPlatformFontPayloadBytes = mem(92 * MIB, 16, 1024 * MIB)
  const maxPlatformFontWireBytes = clamp(128 * MIB, maxPlatformFontPayloadBytes * 2, 2 * GIB)
  const maxExportPixels = clamp(64_000_000, Math.min(M / 16, D / 256), 1_000_000_000)
  const maxExportFileBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxArchiveExportFileBytes = both(512 * MIB, 1, 16, 8 * GIB)
  const maxExportFolderTotalBytes = both(128 * MIB, 2, 32, 4 * GIB)
  const maxPdfBookBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxProductAssetZipBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxMotionBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxMotionVideoBytes = both(128 * MIB, 2, 32, 8 * GIB)
  const maxFfmpegOutputBytes = both(64 * MIB, 4, 16, 4 * GIB)
  const maxSketchLibrarySaveBytes = clamp(32 * MIB, Math.min(D / 16, M / 2), 4 * GIB)
  const maxDragExportTotalBytes = both(64 * MIB, 8, 128, 1024 * MIB)
  const maxHostFonts = mem(16, 64 * MIB, 256)
  const maxFillsPerLayer = mem(16, 32 * MIB, 512)
  const maxEffectsPerLayer = mem(16, 32 * MIB, 512)
  const maxExportPresets = mem(32, 64 * MIB, 512)
  const maxExportPresetItems = mem(16, 128 * MIB, 256)
  const maxExportPresetsBytes = mem(64 * KIB, 512, 16 * MIB)
  const maxMeshAxis = clamp(8, Math.sqrt(M / (8 * MIB)), 32)
  const maxGradientStops = mem(64, 16 * MIB, 1024)
  const maxLayoutGrids = mem(16, 128 * MIB, 128)
  const maxShapePoints = mem(128, 16 * MIB, 2048)
  const maxTextCodeUnits = mem(100_000, 4 * KIB, 2_000_000)
  const maxSmartSelectionLayers = mem(256, 2 * MIB, 8192)
  const maxLiveSelection = mem(64, 8 * MIB, 2048)
  const maxGridCells = mem(256, 2 * MIB, 4096)
  const maxAutoRevisions = disk(50, 1024 * MIB, 10_000)
  const maxMilestoneRevisions = disk(100, 512 * MIB, 5000)
  const maxDocuments = disk(10_000, 4 * MIB, 1_000_000)
  const sqliteMmapBytes = mem(256 * MIB, 8, 2 * GIB)
  const sqliteCacheBytes = mem(32 * MIB, 32, 512 * MIB)
  const deltaHeadCacheBytes = mem(128 * MIB, 8, 1024 * MIB)
  const maxHomeFolders = disk(32, 2 * GIB, 2048)
  const maxHomePinned = disk(64, 1 * GIB, 4096)
  const maxHomeStarred = disk(500, 256 * MIB, 100_000)
  const maxHomeThumbnails = mem(24, 32 * MIB, 512)
  const maxHomeFolderEntries = mem(256, 4 * MIB, 4096)
  const maxHomeFormats = disk(2000, 16 * MIB, 200_000)
  const maxHomeThumbnailBytes = mem(256 * KIB, 2048, 4 * MIB)
  const maxRecentDocuments = disk(10, 4 * GIB, 256)
  const maxHistoryDiffEntries = mem(500, 4 * MIB, 10_000)
  const maxHistorySelectionLayers = mem(128, 16 * MIB, 2048)
  const maxSketchHistoryEntries = mem(32, 64 * MIB, 512)
  const maxSketchHistoryBytes = mem(64 * MIB, 8, 1024 * MIB)
  const maxCodegenNodes = mem(200, 4 * MIB, 100_000)
  const maxCodegenDepth = mem(16, 64 * MIB, 64)
  const maxHtmlExportNodes = mem(500, 2 * MIB, 100_000)
  const maxExportSide = mem(16384, 128 * KIB, 65536)
  const maxPreviewPixels = mem(16 * MIB, 128, 256 * MIB)
  const maxExportFolderFiles = disk(256, 64 * MIB, 100_000)
  const maxDragExportFiles = mem(16, 32 * MIB, 256)
  // Matches Rust `pdf_export::MAX_BOOK_PAGES`: PDF frame books are capped at
  // 512 pages at every host size so preflight never admits a book the kernel
  // rejects after rasterizing its fallback pages.
  const maxPdfBookFrames = 512
  const maxAssetZipEntries = disk(2001, 1 * MIB, 2_000_000)
  const maxProductHtmlZipBytes = Math.min(D, mem(8 * MIB, 64, 512 * MIB))
  const maxMotionSvgBytes = Math.min(D, mem(16 * MIB, 32, 1024 * MIB))
  const maxPdfImportNodes = mem(40_000, 32 * KIB, 2_000_000)
  const maxPdfImportFonts = mem(31, 64 * MIB, 512)
  const maxPdfImportTotalFontBytes = mem(22 * MIB, 32, 1024 * MIB)
  const maxPdfImportDctBytes = mem(9 * MIB, 64, 512 * MIB)
  const maxFigImageBytes = mem(12 * MIB, 32, 64 * MIB)
  const maxFigImageDimension = clamp(8192, 8192 * Math.sqrt(M / (512 * MIB)), 32768)
  const maxFigImagePixels = mem(16_777_216, 16, 268_435_456)
  const maxWebIrNodes = mem(10_000, 64 * KIB, 1_000_000)
  // Shared single-asset motion audio contract: 6 MiB raw encodes to the 8 MiB
  // base64 character ceiling enforced by Rust `animation_audio.rs` and mirrored
  // by `motion-tracks.ts`, so a saved asset cannot poison document reopening.
  const maxMotionAudioBytes = 6 * MIB
  const maxDecodedAudioBytes = mem(256 * MIB, 2, 2 * GIB)
  const maxFfmpegFrames = mem(300, 8 * MIB, 20_000)
  const maxFfmpegFrameBytes = mem(8 * MIB, 32, 512 * MIB)
  const maxPluginImageBytes = mem(8 * MIB, 32, 512 * MIB)
  const maxPluginZipBytes = mem(16 * MIB, 32, 1024 * MIB)
  const maxSceneNodes = mem(20_000, 128 * KIB, 2_000_000)
  const maxCacheTiles = mem(512, 1 * MIB, 16384)
  const maxGpuCommands = mem(262_144, 16 * KIB, 4_000_000)

  return Object.freeze({
    memoryBytes: M,
    diskAvailableBytes: D,
    diskTotalBytes: H,
    maxDocumentFonts: mem(32, 32 * MIB, 512),
    maxDocumentFontBytes,
    maxDocumentFontTotalBytes,
    maxHostFonts,
    maxHostFontBytes: maxDocumentFontBytes,
    maxHostFontPayloadBytes,
    maxHostFontWireBytes,
    maxPlatformFontPayloadBytes,
    maxPlatformFontWireBytes,
    maxFillsPerLayer,
    maxStrokesPerLayer: maxFillsPerLayer,
    maxEffectsPerLayer,
    maxVariableModes: mem(32, 40 * MIB, MAX_DOCUMENT_VARIABLE_MODES),
    maxNodeExportSettings: mem(16, 64 * MIB, 256),
    maxExportScales: mem(16, 64 * MIB, 256),
    maxExportPresets,
    maxExportPresetItems,
    maxExportPresetsBytes,
    maxMeshAxis,
    maxMeshBakeDimension: mem(2048, 512 * KIB, 8192),
    maxGradientStops,
    maxBlurStops: maxGradientStops,
    maxLayoutGrids,
    maxShapePoints,
    maxTextCodeUnits,
    maxSmartSelectionLayers,
    maxLiveSelection,
    maxBatchPasteRoots: maxLiveSelection,
    maxPropertyTargets: maxLiveSelection,
    maxClipboardPacketBytes: mem(32 * MIB, 8, 512 * MIB),
    maxShapeBuilderSources: mem(64, 8 * MIB, 2048),
    maxGridCells,
    maxBooleanOperands: mem(64, 8 * MIB, 2048),
    maxAutoRevisions,
    maxMilestoneRevisions,
    maxDocuments,
    sqliteMmapBytes,
    sqliteCacheBytes,
    deltaHeadCacheBytes,
    headsCacheBytes: mem(4 * MIB, 64, 64 * MIB),
    maxHomeFolders,
    maxHomePinned,
    maxHomeStarred,
    maxHomeThumbnails,
    maxHomeFolderEntries,
    maxHomeFormats,
    maxHomeThumbnailBytes,
    maxRecentDocuments,
    maxHistoryDiffEntries,
    maxHistorySelectionLayers,
    maxSketchHistoryEntries,
    maxSketchHistoryBytes,
    maxCodegenNodes,
    maxCodegenDepth,
    maxHtmlExportNodes,
    maxSketchLibrarySaveBytes,
    maxExportSide,
    maxExportPixels,
    maxRasterBatchPixels: maxExportPixels,
    maxPreviewPixels,
    maxPreviewResponseBytes: mem(8 * MIB, 64, 512 * MIB),
    maxAutomationNativeBytes: mem(32 * MIB - 64 * KIB, 8, 2 * GIB),
    maxExportFileBytes,
    maxArchiveExportFileBytes,
    maxExportFolderFiles,
    maxExportFolderTotalBytes,
    maxDragExportFiles,
    maxDragExportTotalBytes,
    maxPdfBookFrames,
    maxPdfBookBytes,
    maxAssetZipEntries,
    maxProductFdBytes: maxArchiveExportFileBytes,
    maxProductHtmlZipBytes,
    maxProductAssetZipBytes,
    maxProductPdfBytes: maxPdfBookBytes,
    maxMotionBytes,
    maxMotionSvgBytes,
    maxMotionVideoBytes,
    maxPdfSetFiles: maxPdfBookFrames,
    maxPdfImportNodes,
    maxPdfImportFonts,
    maxPdfImportFontBytes: maxDocumentFontBytes,
    maxPdfImportTotalFontBytes,
    maxPdfImportDctBytes,
    maxFigImageBytes,
    maxFigImageDimension,
    maxFigImagePixels,
    maxWebIrNodes,
    maxWebIrDataUriBytes: maxFigImageBytes,
    maxWebIrTextChars: maxTextCodeUnits,
    maxMotionAudioBytes,
    maxDecodedAudioBytes,
    maxFfmpegFrames,
    maxFfmpegFrameBytes,
    maxFfmpegOutputBytes,
    maxPluginImageBytes,
    maxPluginZipBytes,
    maxSceneNodes,
    maxCacheTiles,
    maxGpuCommands,
  })
}

let pinned: ResourceLimits | undefined

function bridgeBudget(): ResourceBudgetInput | undefined {
  if (typeof window === 'undefined') return undefined
  const bridge = (window as typeof window & {
    coreDesktop?: { resourceBudget?: Partial<ResourceBudgetInput>; documentCapacity?: { memoryBytes?: unknown } }
  }).coreDesktop
  if (!bridge) return undefined
  const memoryBytes = bridge.resourceBudget?.memoryBytes ?? bridge.documentCapacity?.memoryBytes
  if (memoryBytes === undefined) return undefined
  return {
    memoryBytes: memoryBytes as number,
    ...(bridge.resourceBudget?.diskAvailableBytes === undefined ? {} : { diskAvailableBytes: bridge.resourceBudget.diskAvailableBytes as number }),
    ...(bridge.resourceBudget?.diskTotalBytes === undefined ? {} : { diskTotalBytes: bridge.resourceBudget.diskTotalBytes as number }),
  }
}

/** The single process-wide startup policy. A malformed host reading fails
 * closed to the documented baseline derived from the pinned memory allowance.
 * Never pins `document-capacity` prematurely before worker/test bootstrap. */
export function resourceLimits(): ResourceLimits {
  if (pinned) return pinned
  const bridge = bridgeBudget()
  if (bridge) {
    try { return pinned = selectResourceLimits(bridge) }
    catch { return pinned = selectResourceLimits({ memoryBytes: peekDocumentCapacity().capacity.memoryBytes }) }
  }
  const current = peekDocumentCapacity()
  const result = selectResourceLimits({ memoryBytes: current.capacity.memoryBytes })
  return current.pinned ? (pinned = result) : result
}

export function resetResourceLimitsForTests(): void {
  pinned = undefined
}
