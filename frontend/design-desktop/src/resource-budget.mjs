// Trusted host-side local volume sample for the renderer's dynamic resource
// budget. The renderer cannot supply or widen it; only startup arguments carry
// the sampled bytes and malformed values fail closed before a bridge exists.
import { statfsSync } from 'node:fs'
import { homedir } from 'node:os'
import { DOCUMENT_MEMORY_BYTES } from './document-capacity.mjs'

const MAX_BYTES = Number.MAX_SAFE_INTEGER
const KIB = 1024
const MIB = 1024 * KIB
const GIB = 1024 * MIB
const clamp = (minimum, value, maximum) => Math.max(minimum, Math.min(maximum, Math.floor(value)))

export function parseHostDiskArguments(diskAvailable, diskTotal) {
  if (diskAvailable === undefined && diskTotal === undefined) return undefined
  if (diskAvailable === undefined || diskTotal === undefined) throw new TypeError('Incomplete trusted host disk budget')
  const parse = value => {
    if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new TypeError('Invalid trusted host disk budget')
    const bytes = Number(value)
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_BYTES) throw new TypeError('Invalid trusted host disk budget')
    return bytes
  }
  const availableBytes = diskAvailable === '0' ? 0 : parse(diskAvailable)
  const totalBytes = parse(diskTotal)
  if (availableBytes > totalBytes) throw new TypeError('Invalid trusted host disk budget')
  return Object.freeze({ availableBytes, totalBytes })
}

export function sampleHostDiskBudget(root = homedir()) {
  try {
    const stats = statfsSync(root)
    const blockSize = Number(stats.bsize)
    const available = Number(stats.bavail) * blockSize
    const total = Number(stats.blocks) * blockSize
    if (!Number.isSafeInteger(blockSize) || blockSize <= 0 || !Number.isSafeInteger(available) ||
        !Number.isSafeInteger(total) || available < 0 || total <= 0 || total < available || total > MAX_BYTES)
      return undefined
    return Object.freeze({ availableBytes: available, totalBytes: total })
  } catch {
    return undefined
  }
}

/** Mirror of the renderer selector for host-side export, retention and media
 * admission. Inputs are trusted host readings only. */
export function selectHostResourceLimits({ memoryBytes, diskAvailableBytes, diskTotalBytes } = {}) {
  if (!Number.isSafeInteger(memoryBytes) || memoryBytes < MIB || memoryBytes > 4 * GIB)
    throw new TypeError('Invalid trusted resource memory budget')
  const available = diskAvailableBytes === undefined
    ? Math.min(1024 * GIB, Math.max(8 * GIB, memoryBytes * 32))
    : diskAvailableBytes
  const total = diskTotalBytes === undefined ? available : diskTotalBytes
  if (!Number.isSafeInteger(available) || available < 0 || !Number.isSafeInteger(total) || total <= 0 || total < available)
    throw new TypeError('Invalid trusted resource disk capacity')
  const M = memoryBytes
  const D = available
  const mem = (base, divisor, cap) => clamp(base, M / divisor, cap)
  const disk = (base, divisor, cap) => clamp(base, D / divisor, cap)
  const both = (base, memDivisor, diskDivisor, cap) =>
    Math.min(D, clamp(base, Math.min(M / memDivisor, D / diskDivisor), cap))
  const maxDocumentFontTotalBytes = mem(24 * MIB, 32, 1024 * MIB)
  const maxExportFileBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxArchiveExportFileBytes = both(512 * MIB, 1, 16, 8 * GIB)
  const maxExportFolderTotalBytes = both(128 * MIB, 2, 32, 4 * GIB)
  const maxPdfBookBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxProductAssetZipBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxMotionBytes = both(64 * MIB, 4, 64, 4 * GIB)
  const maxMotionVideoBytes = both(128 * MIB, 2, 32, 8 * GIB)
  const maxFfmpegOutputBytes = both(64 * MIB, 4, 16, 4 * GIB)
  const maxDragExportTotalBytes = both(64 * MIB, 8, 128, 1024 * MIB)
  return Object.freeze({
    memoryBytes: M,
    diskAvailableBytes: D,
    diskTotalBytes: total,
    maxDocumentFonts: mem(32, 32 * MIB, 512),
    maxDocumentFontBytes: Math.min(maxDocumentFontTotalBytes, mem(20 * MIB, 24, 256 * MIB)),
    maxDocumentFontTotalBytes,
    maxClipboardPacketBytes: mem(32 * MIB, 8, 512 * MIB),
    maxExportFileBytes,
    maxArchiveExportFileBytes,
    maxExportFolderFiles: disk(256, 64 * MIB, 100_000),
    maxExportFolderTotalBytes,
    maxDragExportFiles: mem(16, 32 * MIB, 256),
    maxDragExportTotalBytes,
    // Matches Rust `pdf_export::MAX_BOOK_PAGES`.
    maxPdfBookFrames: 512,
    maxPdfBookBytes,
    maxAssetZipEntries: disk(2001, 1 * MIB, 2_000_000),
    maxProductFdBytes: maxArchiveExportFileBytes,
    maxProductHtmlZipBytes: Math.min(D, mem(8 * MIB, 64, 512 * MIB)),
    maxProductAssetZipBytes,
    maxProductPdfBytes: maxPdfBookBytes,
    maxMotionBytes,
    maxMotionSvgBytes: Math.min(D, mem(16 * MIB, 32, 1024 * MIB)),
    maxMotionVideoBytes,
    maxPdfSetFiles: 512,
    maxRecentDocuments: disk(10, 4 * GIB, 256),
    maxSketchHistoryEntries: mem(32, 64 * MIB, 512),
    maxSketchHistoryBytes: Math.min(D, mem(64 * MIB, 8, 1024 * MIB)),
    // Keep the single-asset motion audio budget aligned with the 8 MiB base64
    // limit in Rust `animation_audio.rs` (6 MiB raw) and the renderer selector.
    maxMotionAudioBytes: Math.min(D, 6 * MIB),
    maxDecodedAudioBytes: mem(256 * MIB, 2, 2 * GIB),
    maxFfmpegFrames: mem(300, 8 * MIB, 20_000),
    maxFfmpegFrameBytes: mem(8 * MIB, 32, 512 * MIB),
    maxFfmpegOutputBytes,
    maxPluginImageBytes: mem(8 * MIB, 32, 512 * MIB),
    maxPluginZipBytes: mem(16 * MIB, 32, 1024 * MIB),
  })
}

export function hostResourceLimits() {
  const hostDiskSample = sampleHostDiskBudget()
  return selectHostResourceLimits({
    memoryBytes: DOCUMENT_MEMORY_BYTES,
    ...(hostDiskSample === undefined ? {} : {
      diskAvailableBytes: hostDiskSample.availableBytes,
      diskTotalBytes: hostDiskSample.totalBytes,
    }),
  })
}
