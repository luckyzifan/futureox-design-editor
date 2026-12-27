import { Inflate, strFromU8 } from 'fflate'
import { invalidPluginManifestJson, PluginApiError } from './errors'
import { imageContentId } from './images'
import { PLUGIN_LIMITS } from './limits'
import {
  assertPluginSource, missingPluginSource, parsePluginManifest, pluginBundleFromSources, pluginEntryFlavor,
  pluginEntrySourcePaths, pluginSourceUnsupported, pluginUiLimitBytes, pluginUiPaths, pluginUiSourcePaths, type PluginBundle,
} from './manifest'
import { buildSketchPluginBundle, isSketchBundleSourceFile, isSketchPluginManifest, type SketchBundleLoadOptions } from './sketch-plugin'
import type { SketchCaseRepairOptions } from './sketch-script-case-repair'
import { admitSketchBundleResource, createSketchDebugSourceMapBudget, sketchBundleResourceName } from './sketch-resources'
import { selectPluginManifestPath } from './manifest-selection'
import { crc32Update } from '../../shared/checksums'

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50
const INFLATE_CHUNK_BYTES = 512

const UNSAFE_ZIP_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])
const ZIP_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/

function safeZipPath(name: string): string | null {
  if (!name || ZIP_CONTROL_CHAR_RE.test(name)) return null
  const path = name.replaceAll('\\', '/').replace(/^\.\//, '')
  if (!path || path.startsWith('/') || path.includes(':')) return null
  const parts = path.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || UNSAFE_ZIP_SEGMENTS.has(part))) return null
  return parts.join('/')
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65557)
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) !== EOCD_SIG) continue
    const commentLen = view.getUint16(offset + 20, true)
    if (offset + 22 + commentLen === bytes.byteLength) return offset
  }
  return -1
}

/** Stream-inflate one ZIP entry without trusting header originalSize.
 * Enforces both remaining cumulative byte limit and CRC32/header exactness. */
function inflateEntryBounded(
  compressed: Uint8Array,
  expectedOriginalSize: number,
  expectedCrc: number,
  remainingBudget: number,
): Uint8Array {
  const chunks: Uint8Array[] = []
  let produced = 0
  let crc = 0
  let finished = false
  let overflow = false
  const inflater = new Inflate((chunk, final) => {
    if (chunk.byteLength > 0) {
      produced += chunk.byteLength
      if (produced > remainingBudget) {
        overflow = true
        throw new PluginApiError('plugin_too_large', 'Plugin archive expands too far')
      }
      crc = crc32Update(crc, chunk)
      chunks.push(chunk.slice())
    }
    if (final) finished = true
  })
  try {
    if (compressed.byteLength === 0) {
      inflater.push(compressed, true)
    } else {
      for (let off = 0; off < compressed.byteLength; off += INFLATE_CHUNK_BYTES) {
        const end = Math.min(off + INFLATE_CHUNK_BYTES, compressed.byteLength)
        inflater.push(compressed.subarray(off, end), end === compressed.byteLength)
      }
    }
  } catch (error) {
    if (overflow || error instanceof PluginApiError) {
      throw error instanceof PluginApiError ? error : new PluginApiError('plugin_too_large', 'Plugin archive expands too far')
    }
    throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
  }
  if (!finished) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive entry is truncated')
  }
  if (produced !== expectedOriginalSize || crc !== expectedCrc) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive header size or checksum mismatch')
  }
  const out = new Uint8Array(produced)
  let pos = 0
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  return out
}

/** Parse and extract a ZIP archive enforcing streaming actual decompressed byte
 * limits rather than trusting Central Directory / Local Header originalSize. */
export function extractZipBounded(bytes: Uint8Array): Map<string, Uint8Array> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new PluginApiError('invalid_plugin', 'Choose a .zip or .figma plugin archive')
  }
  if (bytes.byteLength < 22) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
  }
  if (bytes.byteLength > PLUGIN_LIMITS.zipBytes) {
    throw new PluginApiError('plugin_too_large', 'Plugin archive is too large')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEocdOffset(bytes, view)
  if (eocdOffset < 0) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
  }
  const diskNo = view.getUint16(eocdOffset + 4, true)
  const cdDisk = view.getUint16(eocdOffset + 6, true)
  const diskEntries = view.getUint16(eocdOffset + 8, true)
  const entryCount = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  if (
    diskNo !== 0 ||
    cdDisk !== 0 ||
    diskEntries !== entryCount ||
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive format is unsupported')
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
  }
  const files = new Map<string, Uint8Array>()
  let cursor = cdOffset
  const cdEnd = cdOffset + cdSize
  let totalUncompressed = 0
  let fileEntries = 0
  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== CD_SIG) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const crc = view.getUint32(cursor + 16, true)
    const compSize = view.getUint32(cursor + 20, true)
    const origSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    if (cursor + 46 + nameLen + extraLen + commentLen > cdEnd) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
    }
    const cdNameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen)
    const rawName = strFromU8(cdNameBytes)
    cursor += 46 + nameLen + extraLen + commentLen
    // Windows archivers use backslash directory separators. Normalize before
    // directory detection and safety checks.
    const normalizedName = rawName.replace(/\\/g, '/')
    if (normalizedName.endsWith('/')) continue
    // Finder adds AppleDouble `._*` resource forks and `__MACOSX/` metadata.
    // They are binary sidecars, not plugin source.
    if (normalizedName.split('/').some(part => part === '__MACOSX' || part.startsWith('._')))
      continue
    if ((flags & 1) !== 0) {
      throw new PluginApiError('invalid_plugin', 'Encrypted plugin archives are not supported')
    }
    if (compSize === 0xffffffff || origSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new PluginApiError('invalid_plugin', 'ZIP64 plugin archives are not supported')
    }
    const path = safeZipPath(normalizedName)
    if (!path || path === '__proto__' || files.has(path)) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive contains an unsafe or duplicate path')
    }
    fileEntries += 1
    if (fileEntries > PLUGIN_LIMITS.zipEntries) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive has too many files')
    }
    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== LFH_SIG) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
    }
    const lfhFlags = view.getUint16(localOffset + 6, true)
    const lfhMethod = view.getUint16(localOffset + 8, true)
    const lfhNameLen = view.getUint16(localOffset + 26, true)
    const lfhExtraLen = view.getUint16(localOffset + 28, true)
    const lfhNameStart = localOffset + 30
    const dataStart = lfhNameStart + lfhNameLen + lfhExtraLen
    const dataEnd = dataStart + compSize
    if (dataStart > cdOffset || dataEnd > cdOffset || dataEnd < dataStart) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
    }
    if (lfhMethod !== method || lfhFlags !== flags || lfhNameLen !== nameLen) {
      throw new PluginApiError('invalid_plugin', 'Plugin archive header mismatch')
    }
    for (let i = 0; i < nameLen; i++) {
      if (bytes[lfhNameStart + i] !== cdNameBytes[i]) {
        throw new PluginApiError('invalid_plugin', 'Plugin archive header mismatch')
      }
    }
    const remaining = PLUGIN_LIMITS.zipUncompressedBytes - totalUncompressed
    const payload = bytes.subarray(dataStart, dataEnd)
    let data: Uint8Array
    if (method === 0) {
      // STORED: never trust declared originalSize; enforce actual stored byte length first.
      if (compSize > remaining) {
        throw new PluginApiError('plugin_too_large', 'Plugin archive expands too far')
      }
      if (origSize !== compSize) {
        throw new PluginApiError('invalid_plugin', 'Plugin archive header size mismatch')
      }
      if (crc32Update(0, payload) !== crc) {
        throw new PluginApiError('invalid_plugin', 'Plugin archive checksum mismatch')
      }
      data = payload.slice()
    } else if (method === 8) {
      // DEFLATE: stream inflate in tiny chunks with hard actual-output cap.
      data = inflateEntryBounded(payload, origSize, crc, remaining)
    } else {
      throw new PluginApiError('invalid_plugin', 'Plugin archive uses an unsupported compression method')
    }
    totalUncompressed += data.byteLength
    if (totalUncompressed > PLUGIN_LIMITS.zipUncompressedBytes) {
      throw new PluginApiError('plugin_too_large', 'Plugin archive expands too far')
    }
    files.set(path, data)
  }
  if (cursor !== cdEnd) {
    throw new PluginApiError('invalid_plugin', 'Plugin archive is not a valid zip')
  }
  return files
}

function textFile(data: Uint8Array, label: string) {
  if (data.byteLength > PLUGIN_LIMITS.mainBytes && label.endsWith('.js'))
    throw new PluginApiError('plugin_too_large', `${label} is too large`)
  if (data.includes(0)) throw new PluginApiError('invalid_plugin', `${label} must be text`)
  // A UTF-8 BOM is legal in JSON and JavaScript; do not make it a syntax error.
  return strFromU8(data).replace(/^\uFEFF/, '')
}

type CompileTypeScript = (source: string) => Promise<string>

/** Read one Figma plugin folder from a .zip or .figma archive the user picked.
 * Other files in the archive are ignored. Paths that leave the folder reject. */
export type PluginZipLoadOptions = SketchBundleLoadOptions & SketchCaseRepairOptions

export function pluginBundleFromZip(bytes: Uint8Array, options?: PluginZipLoadOptions): PluginBundle
export function pluginBundleFromZip(bytes: Uint8Array, compile: CompileTypeScript, options?: PluginZipLoadOptions): Promise<PluginBundle>
export function pluginBundleFromZip(
  bytes: Uint8Array,
  compileOrOptions?: CompileTypeScript | PluginZipLoadOptions,
  maybeOptions?: PluginZipLoadOptions,
): PluginBundle | Promise<PluginBundle> {
  const compile = typeof compileOrOptions === 'function' ? compileOrOptions : undefined
  const options = typeof compileOrOptions === 'function' ? maybeOptions : compileOrOptions
  return compile ? Promise.resolve().then(() => decodeArchive(bytes, compile, options)) : decodeArchive(bytes, undefined, options)
}

function decodeArchive(bytes: Uint8Array, compile?: CompileTypeScript, options?: PluginZipLoadOptions): PluginBundle | Promise<PluginBundle> {
  const files = extractZipBounded(bytes)
  const archiveFingerprint = imageContentId(bytes)
  const manifestPath = selectPluginManifestPath(files.keys())
  if (!manifestPath) throw new PluginApiError('invalid_manifest', 'The archive must contain one manifest.json')
  const manifestBytes = files.get(manifestPath)
  if (!manifestBytes) throw new PluginApiError('invalid_manifest', 'The archive must contain one manifest.json')
  if (manifestBytes.byteLength > PLUGIN_LIMITS.sketchManifestScanBytes)
    throw new PluginApiError('plugin_too_large', 'manifest.json is too large')
  const root = manifestPath.slice(0, -'manifest.json'.length)
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(textFile(manifestBytes, 'manifest.json'))
  } catch (error) {
    if (error instanceof PluginApiError) throw error
    throw invalidPluginManifestJson(manifestPath)
  }
  if (isSketchPluginManifest(rawManifest, manifestPath)) {
    const sketchFiles = new Map<string, string>()
    const sketchResources = new Map<string, Uint8Array>()
    const debugSourceMaps = createSketchDebugSourceMapBudget()
    for (const [fullPath, data] of files) {
      const resource = sketchBundleResourceName(manifestPath, fullPath)
      if (resource) {
        if (debugSourceMaps.tryExclude(resource, data)) continue
        admitSketchBundleResource(sketchResources, resource, data.byteLength)
        sketchResources.set(resource, data)
        continue
      }
      if (!fullPath.startsWith(root) || fullPath === manifestPath) continue
      const rel = fullPath.slice(root.length)
      if (!isSketchBundleSourceFile(rel)) continue
      sketchFiles.set(rel, textFile(data, rel))
    }
    const sketchBundle = buildSketchPluginBundle(rawManifest, sketchFiles, sketchResources, {
      originalManifestBytes: manifestBytes.byteLength,
      ...options,
    })
    return { ...sketchBundle, sketchResources: sketchBundle.sketchResources ?? sketchResources, storageScope: `zip:${archiveFingerprint}:${sketchBundle.manifest.id}` }
  }
  if (manifestBytes.byteLength > PLUGIN_LIMITS.manifestBytes)
    throw new PluginApiError('plugin_too_large', 'manifest.json is too large')
  const read = (relative: string, limit: number, kind?: 'ui') => {
    const data = files.get(`${root}${relative}`)
    if (!data) throw missingPluginSource(manifest, relative)
    if (data.byteLength > limit) {
      throw new PluginApiError(
        'plugin_too_large',
        kind === 'ui'
          ? `${relative} is too large (${data.byteLength} bytes; the local plugin UI panel limit is ${limit} bytes)`
          : `${relative} is too large (${data.byteLength} bytes; the limit is ${limit} bytes)`,
      )
    }
    return textFile(data, relative)
  }
  const manifest = parsePluginManifest(rawManifest)
  const built = files.has(root + manifest.main)
  const entryPath = built ? manifest.main : pluginEntrySourcePaths(manifest.main).find(path => files.has(root + path))
  if (!entryPath) throw missingPluginSource(manifest, manifest.main)
  const flavor = pluginEntryFlavor(entryPath)
  if (flavor === 'tsx') throw pluginSourceUnsupported(entryPath, 'tsx')
  if (flavor === 'typescript' && !compile) throw pluginSourceUnsupported(entryPath, 'compiler')
  const source = read(entryPath, flavor === 'javascript' ? PLUGIN_LIMITS.mainBytes : PLUGIN_LIMITS.typeSourceBytes)
  const sources = new Map<string, string>()
  let remaining = pluginUiLimitBytes(manifest)
  for (const declared of pluginUiPaths(manifest)) {
    const uiPath = pluginUiSourcePaths(declared).find(path => files.has(root + path))
    if (!uiPath) throw missingPluginSource(manifest, declared)
    const ui = read(uiPath, remaining, 'ui')
    remaining -= assertPluginSource(ui, uiPath, remaining)
    sources.set(declared, ui)
  }
  const finish = (script: string): PluginBundle => {
    sources.set(manifest.main, script)
    const builtBundle = pluginBundleFromSources(manifest, sources)
    return { ...builtBundle, storageScope: `zip:${archiveFingerprint}:${manifest.id}` }
  }
  if (flavor === 'javascript') return finish(source)
  return compile!(source).then(finish)
}
