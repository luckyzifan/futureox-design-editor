import { serializeDocumentJson } from '../document-compact-json'
import { assertDocumentJson } from '../document-capacity'
import { encodeDocumentJsonBinary, encodeDocumentJsonFig } from '../kernel/binfmt'
import { kernelModuleReady } from '../kernel/module'
import { validateDocument, type DesignDocument } from '../model'
import { bytesToBase64 } from '../shared/encoding'
import { EXPORT_LIMITS } from './export'
import { encodeSketchSnapshot } from './sketch'
import { AutomationError, type AutomationContext, type AutomationExtension } from './types'

const formats = ['fd', 'sketch', 'fig'] as const
type Format = typeof formats[number]
const encoder = new TextEncoder()

function encodeFile(format: Format, document: DesignDocument, json: string) {
  if (format === 'sketch') {
    const { bytes, warnings } = encodeSketchSnapshot(document, json)
    return { bytes, warnings }
  }
  if (format === 'fd') return { bytes: encodeDocumentJsonBinary(json), warnings: [] }
  try {
    // Same strict Rust encoder as the File menu. No relaxed retry or page
    // projection, even if one of the other requested files already encoded.
    const { bytes, fidelityNotes, omittedPresetFormats } = encodeDocumentJsonFig(json)
    return { bytes, warnings: [
      { code: 'FIG_COMPATIBILITY', message: 'Editable FIG conversion. Keep the FD original for native semantics. Verify fonts and appearance in the target application.' },
      ...fidelityNotes.map(message => ({ code: 'FIG_FIDELITY_NOTE', message })),
      ...omittedPresetFormats.map(message => ({ code: 'FIG_OMITTED_PRESET_FORMAT', message })),
    ] }
  } catch {
    throw new AutomationError('unsupported_fidelity', 'Strict FIG export failed. No files were published. Review the document in the desktop FIG export dialog.')
  }
}

/** One fenced authored snapshot, one JSON serialization and a single aggregate
 * transfer budget. The adapter publishes all siblings in one cache transaction. */
export type DesignFilesJob = {
  document: DesignDocument
  params: Record<string, unknown>
  context: Pick<AutomationContext, 'revision' | 'session'>
}

export function exportDesignFiles(document: DesignDocument, params: Record<string, unknown>, context: DesignFilesJob['context']) {
  if (!kernelModuleReady()) throw new AutomationError('kernel_not_ready', 'Wait for the editor to finish loading')
  validateDocument(document)
  const json = serializeDocumentJson(document)
  assertDocumentJson(json)
  const receipt = { format: 'futureox.design-files.v1', sourceDocumentId: document.id, session: context.session, revision: context.revision }
  let remaining = EXPORT_LIMITS.nativeBytes - encoder.encode(JSON.stringify({ ...receipt, files: [] })).length
  const files = (params.formats as Format[]).map(format => {
    const { bytes, warnings } = encodeFile(format, document, json)
    if (!bytes.byteLength) throw new AutomationError('invalid_document', 'The shared codec returned an empty file')
    const entry = {
      format, filename: 'design.' + format, bytes: bytes.byteLength, encoding: 'base64',
      mimeType: format === 'fd' ? 'application/vnd.futureox-desgin' : 'application/zip',
      lossless: format === 'fd', warnings,
    }
    // JSON never escapes the base64 alphabet. Count the empty value and
    // one array separator conservatively before allocating the encoded text.
    remaining -= encoder.encode(JSON.stringify({ ...entry, base64: '' })).length + 1 + Math.ceil(bytes.byteLength / 3) * 4
    if (remaining < 0) throw new AutomationError('response_limit', 'Combined export exceeds the 32 MiB transport budget. Request fewer formats or use the desktop file exporter.')
    return { ...entry, base64: bytesToBase64(bytes) }
  })
  return { ...receipt, files }
}

export const designFilesExport: AutomationExtension = {
  name: 'document.exportFiles', mutates: false,
  description: 'Export the same committed document revision to one or more editable .fd, .sketch or .fig files. Use FD for native preservation. Inspect per-file warnings for Sketch and strict FIG. Returns snapshot resource links together or fails the entire request. No filesystem access.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['formats'],
    properties: { formats: { type: 'array', minItems: 1, maxItems: formats.length, uniqueItems: true, items: { type: 'string', enum: formats } } },
  },
  execute: exportDesignFiles,
}
