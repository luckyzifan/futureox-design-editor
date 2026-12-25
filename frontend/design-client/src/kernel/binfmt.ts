/**
 * Kernel binfmt persistence codec.
 *
 * The versioned binary document format (magic + truncated SHA-256 checksum,
 * deduplicated string table, varint tags) is the durable form for local
 * saves. Encoding is pure over the validated document JSON; decoding fails
 * explicitly on checksum or format errors instead of yielding partial files.
 */
import { forma_decode_json, forma_encode_json, export_fig_report_json } from '../generated/design-kernel/design_kernel'
import { kernelModuleReady } from './module'
import { parseDocumentJson, serializeDocumentJson } from '../document-compact-json'
import type { DesignDocument } from '../model'
import { injectFigDevMeasures } from '../fig-dev-measures'
import { parseFigExportAffectedLayers } from '../fig-export-attribution'

export const BINARY_DOCUMENT_FORMAT = 2

/** Encode a validated document into kernel binfmt bytes.
 * `JSON.stringify` canonicalizes signed zero before the kernel sees it.
 * A JSON string that still contains `-0.0` keeps that sign in the file. */
export function encodeDocumentBinary(document: DesignDocument): Uint8Array {
  if (!kernelModuleReady()) throw new Error('二进制文档内核尚未就绪')
  return forma_encode_json(serializeDocumentJson(document))
}

export function encodeDocumentJsonBinary(json: string): Uint8Array {
  if (!kernelModuleReady()) throw new Error('二进制文档内核尚未就绪')
  return forma_encode_json(json)
}

/** Preserve the authored value tree; callers admit it without model-normalizing
 * optional nulls, unknown extension fields, or floating-point values. */
export function decodeDocumentBinary(bytes: Uint8Array): unknown {
  if (!kernelModuleReady()) throw new Error('二进制文档内核尚未就绪')
  return parseDocumentJson(forma_decode_json(bytes))
}

/** Strict whole-document FIG. Thumbnails are optional, so headless
 * operations need no file or network access to the default font. */
export function encodeDocumentJsonFig(json: string) {
  if (!kernelModuleReady()) throw new Error('二进制文档内核尚未就绪')
  const [rawBytes, omittedPresetFormats, fidelityNotes, affectedLayers] = export_fig_report_json(json, undefined, undefined)
  if (!(rawBytes instanceof Uint8Array) || !Array.isArray(omittedPresetFormats) || !Array.isArray(fidelityNotes) ||
      omittedPresetFormats.some(item => typeof item !== 'string') || fidelityNotes.some(item => typeof item !== 'string'))
    throw new Error('Invalid FIG export report')
  const affected = affectedLayers === undefined ? [] : parseFigExportAffectedLayers(affectedLayers)
  let bytes = rawBytes
  if (json.includes('design.futureox/dev-measures')) {
    try {
      bytes = injectFigDevMeasures(rawBytes, JSON.parse(json) as DesignDocument)
    } catch {
      // The strict encoder above validated the document; malformed metadata keeps the raw archive.
      bytes = rawBytes
    }
  }
  return { bytes, omittedPresetFormats: omittedPresetFormats as string[], fidelityNotes: fidelityNotes as string[], affectedLayers: affected }
}
