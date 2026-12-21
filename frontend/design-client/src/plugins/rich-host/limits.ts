export const PLUGIN_LIMITS = {
  mainBytes: 2 * 1024 * 1024,
  typeSourceBytes: 256 * 1024,
  uiBytes: 512 * 1024,
  uiFiles: 16,
  manifestBytes: 64 * 1024,
  /** Max guest execution slice without successful host progress (#4847, #4851). */
  runtimeMs: 8_000,
  /** Host-owned hard ceiling for one plugin turn even while it makes host progress. */
  runtimeMaxMs: 30 * 60_000,
  timerDelayMs: 5_000,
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
  /** Bounded total of unique font family/style entries exposed to plugins. */
  fontCatalogEntries: 4096,
  batchOps: 400,
  messageBytes: 4 * 1024 * 1024,
  payloadBytes: 1_000_000,
  /** Bounded host-owned cap for binary-carrying plugin RPCs (createImage / base64). */
  binaryPayloadBytes: 12 * 1024 * 1024 + 65_536,
  /** Host-owned single-image byte ceiling for figma.createImage / createImageAsync (8 MiB raw). */
  imageBytes: 8 * 1024 * 1024,
  /** Corresponding base64 character cap for 8 MiB raw image bytes. */
  imageBase64Chars: 4 * Math.ceil((8 * 1024 * 1024) / 3),
  /** Host-owned exportAsync raster base64 transport cap (12 MiB base64 chars, ~9 MiB raw). */
  exportBase64Chars: 12 * 1024 * 1024,
  /** Host-owned cap for figma.base64Encode / base64Decode (aligned with image/export budgets). */
  base64Bytes: 8 * 1024 * 1024,
  base64Chars: 12 * 1024 * 1024,
  /** Host-owned fetch response cap for main-script fetch / createImageAsync (8 MiB). */
  fetchResponseBytes: 8 * 1024 * 1024,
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
  zipBytes: 16 * 1024 * 1024,
  zipEntries: 4096,
  zipUncompressedBytes: 16 * 1024 * 1024,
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
