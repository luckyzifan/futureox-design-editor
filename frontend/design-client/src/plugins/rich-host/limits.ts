import { resourceLimits } from '../../resource-budget'
import {
  SKETCH_MANIFEST_ADMITTED_COMMANDS, SKETCH_MANIFEST_INDEX_BYTES, SKETCH_MANIFEST_INDEX_ENTRIES,
  SKETCH_MANIFEST_SCAN_BYTES,
} from '../../../../design-desktop/src/sketch-manifest-admission.mjs'

const pluginResourceLimits = resourceLimits()
export const PLUGIN_LIMITS = {
  mainBytes: 2 * 1024 * 1024,
  typeSourceBytes: 256 * 1024,
  uiBytes: 512 * 1024,
  /** Host-owned bounded panel budget for local Sketch plugin Resources HTML (#5303). */
  sketchUiBytes: 2 * 1024 * 1024,
  /** Host-owned bounded UI budget strictly for offline-only Dev codegen formatter plugins (#5136). */
  codegenUiBytes: 2 * 1024 * 1024,
  uiFiles: 16,
  manifestBytes: 64 * 1024,
  /** Host-owned bounded scan budget for the original Sketch manifest before subset admission (#5534). */
  sketchManifestScanBytes: SKETCH_MANIFEST_SCAN_BYTES,
  /** Bounded normalized command index entries sent with a Sketch subset bundle. */
  sketchManifestIndexEntries: SKETCH_MANIFEST_INDEX_ENTRIES,
  sketchManifestIndexBytes: SKETCH_MANIFEST_INDEX_BYTES,
  /** Admitted command page budget per Sketch manifest subset. */
  sketchManifestCommands: SKETCH_MANIFEST_ADMITTED_COMMANDS,
  /** Max guest execution slice without successful host progress (#4847, #4851). */
  runtimeMs: 8_000,
  /** Host-owned hard ceiling for one plugin turn even while it makes host progress. */
  runtimeMaxMs: 30 * 60_000,
  timerDelayMs: 2_147_483_647,
  pendingTimers: 64,
  timerCallbacksPerTurn: 128,
  minIntervalMs: 10,
  intervalCallbacksPerRun: 2_000,
  pendingTurns: 64,
  pendingFontCatalogJobs: 64,
  hostCalls: 20_000,
  guestMemoryBytes: 64 * 1024 * 1024,
  guestStackBytes: 1024 * 1024,
  findNodes: 10_000,
  /** Max lightweight node summaries returned by one batched tree read. */
  nodeReadBatch: 512,
  /** Bounded total of unique font family/style entries exposed to plugins. */
  fontCatalogEntries: 4096,
  batchOps: 400,
  messageBytes: 4 * 1024 * 1024,
  payloadBytes: 1_000_000,
  /** Bounded host-owned cap for binary-carrying plugin RPCs (createImage / base64). */
  binaryPayloadBytes: 4 * Math.ceil(pluginResourceLimits.maxPluginImageBytes / 3) + 65_536,
  /** Host-owned single-image byte ceiling for figma.createImage / createImageAsync. */
  imageBytes: pluginResourceLimits.maxPluginImageBytes,
  /** Corresponding base64 character cap for the derived image byte ceiling. */
  imageBase64Chars: 4 * Math.ceil(pluginResourceLimits.maxPluginImageBytes / 3),
  /** Host-owned exportAsync raster base64 transport cap. */
  exportBase64Chars: pluginResourceLimits.maxPluginImageBytes + Math.ceil(pluginResourceLimits.maxPluginImageBytes / 3),
  /** Host-owned cap for figma.base64Encode / base64Decode (aligned with image/export budgets). */
  base64Bytes: pluginResourceLimits.maxPluginImageBytes,
  base64Chars: pluginResourceLimits.maxPluginImageBytes + Math.ceil(pluginResourceLimits.maxPluginImageBytes / 3),
  /** Host-owned fetch response cap for main-script fetch / createImageAsync. */
  fetchResponseBytes: pluginResourceLimits.maxPluginImageBytes,
  gridStyles: 256,
  logLines: 80,
  logChars: 240,
  notifyChars: 500,
  clientStorageBytes: 5 * 1024 * 1024,
  clientStorageKeys: 10_000,
  clientStorageKeyChars: 200,
  pluginDataKeys: 50,
  pluginDataValueChars: 10_000,
  pluginDataKeyChars: 100,
  codegenSections: 20,
  codegenCodeChars: 200_000,
  codegenRefreshRounds: 8,
  zipBytes: pluginResourceLimits.maxPluginZipBytes,
  zipEntries: 4096,
  zipUncompressedBytes: pluginResourceLimits.maxPluginZipBytes,
} as const

export type PluginHostLimitOverrides = {
  imageBytes?: number
  exportBase64Chars?: number
  fetchResponseBytes?: number
  findNodes?: number
  runtimeMs?: number
  runtimeMaxMs?: number
}

export type ResolvedPluginHostLimits = {
  imageBytes: number
  imageBase64Chars: number
  exportBase64Chars: number
  base64Bytes: number
  base64Chars: number
  fetchResponseBytes: number
  findNodes: number
  runtimeMs: number
  runtimeMaxMs: number
}

function narrowCap(requested: number | undefined, hardMax: number): number {
  if (requested === undefined) return hardMax
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) return hardMax
  // Host policy may only narrow caps; never widen beyond PLUGIN_LIMITS.
  return Math.min(hardMax, Math.floor(requested))
}

export function resolvePluginHostLimits(overrides?: PluginHostLimitOverrides): ResolvedPluginHostLimits {
  const imageBytes = narrowCap(overrides?.imageBytes, PLUGIN_LIMITS.imageBytes)
  const imageBase64Chars = Math.min(PLUGIN_LIMITS.imageBase64Chars, 4 * Math.ceil(imageBytes / 3))
  const exportBase64Chars = narrowCap(overrides?.exportBase64Chars, PLUGIN_LIMITS.exportBase64Chars)
  const fetchResponseBytes = narrowCap(overrides?.fetchResponseBytes, PLUGIN_LIMITS.fetchResponseBytes)
  const findNodes = narrowCap(overrides?.findNodes, PLUGIN_LIMITS.findNodes)
  const runtimeMaxMs = narrowCap(overrides?.runtimeMaxMs, PLUGIN_LIMITS.runtimeMaxMs)
  const runtimeMs = Math.min(narrowCap(overrides?.runtimeMs, PLUGIN_LIMITS.runtimeMs), runtimeMaxMs)
  return {
    imageBytes,
    imageBase64Chars,
    exportBase64Chars,
    base64Bytes: PLUGIN_LIMITS.base64Bytes,
    base64Chars: PLUGIN_LIMITS.base64Chars,
    fetchResponseBytes,
    findNodes,
    runtimeMs,
    runtimeMaxMs,
  }
}
