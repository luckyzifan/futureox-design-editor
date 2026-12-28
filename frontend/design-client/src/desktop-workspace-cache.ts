import type { WorkspaceDocument } from './desktop'
import { utf8Bytes } from './document-capacity'
import { immutableDocument, documentNodeValues, projectedNodeCount } from './immutable-document'
import type { DesignDocument } from './model'
import { retainImmutableDocument, type retainPreparedDocument } from './prepared-document'
import { hasMaterializedDocumentJson, retainDocumentText, type DocumentText } from './resident-document-encoder'
import type { WorkspacePageEntry, WorkspacePageText } from './workspace-pager'

export const WORKSPACE_CACHE_BYTES = 32 * 1024 * 1024
export const WORKSPACE_CACHE_ENTRIES = 8
export const WORKSPACE_SWAP_BYTES = 16 * 1024 * 1024
export const WORKSPACE_SWAP_ENTRIES = 24
// A tab switch may revisit any of several open tabs. Keep the same bounded
// entry count as the disk startup-artifact cache (each preview is <= 1 MiB).
export const WORKSPACE_PREVIEW_ENTRIES = 8

/** A Blob owns its bytes outside the JS string; decoding is asynchronous
 * and the expanded text belongs only to the active admission. */
export function readOnlyWorkspaceBlob(blob: Blob, swapSource?: WorkspacePageText['swapSource']): WorkspacePageText {
  return { bytes: blob.size, read: async () => ({ json: await blob.text() }), swapSource }
}

export function immutableDocumentMemoryBytes(document: DesignDocument, utf8Limit?: number): number {
  let bytes = Math.max(1024, projectedNodeCount(document) * 512)
  // Image paints may contain only short fd-raster references.
  const rasterAssets = document.designSystem?.rasterAssets
  if (rasterAssets) {
    for (const uri of Object.values(rasterAssets)) {
      if (typeof uri === 'string') bytes += uri.length
    }
  }
  if (document.fonts) {
    for (const font of Object.values(document.fonts)) {
      if (typeof font?.data === 'string') bytes += font.data.length
    }
  }
  const addPaints = (paints: readonly { image?: unknown }[] | undefined) => {
    if (!Array.isArray(paints)) return
    for (const paint of paints) {
      if (typeof paint?.image === 'string') bytes += paint.image.length
    }
  }
  for (const node of documentNodeValues(document)) {
    addPaints((node as { fills?: readonly { image?: unknown }[] }).fills)
    const strokes = (node as { strokes?: readonly { paint?: { image?: unknown } }[] }).strokes
    if (Array.isArray(strokes)) {
      for (const stroke of strokes) {
        if (typeof stroke?.paint?.image === 'string') bytes += stroke.paint.image.length
      }
    }
  }
  if (utf8Limit !== undefined && utf8Limit > 0) return Math.min(bytes, utf8Limit)
  return bytes
}

export function compactWorkspaceSize(text: DocumentText, plainBytes: number): number | undefined {
  // Eight small entries fit without another copy. UTF-8 takes at least one
  // byte per UTF-16 code unit. Do not allocate a losing or oversized Blob.
  if (text.documentDeflate || plainBytes <= WORKSPACE_CACHE_BYTES / WORKSPACE_CACHE_ENTRIES ||
      plainBytes > WORKSPACE_CACHE_BYTES * 2 || typeof Blob === 'undefined' || !Blob.prototype.text) return
  const json = text.json
  if (json.charCodeAt(0) === 0xfeff || /[\uD800-\uDFFF]/u.test(json)) return
  const bytes = utf8Bytes(json)
  if (bytes < plainBytes && bytes <= WORKSPACE_CACHE_BYTES) return bytes
}

function snapshotForEncoding(encoding: DocumentText): WorkspacePageText {
  const text = retainDocumentText(encoding)
  if (encoding.documentDeflate) return { ...text, swapSource: { kind: 'zlib', bytes: encoding.documentDeflate } }
  return encoding.json ? { ...text, swapSource: { kind: 'json', json: encoding.json } } : text
}

export function buildWorkspacePageEntry(
  opened: WorkspaceDocument,
  encoding: DocumentText,
  encodeDocument: (document: DesignDocument) => Promise<DocumentText>,
  prepared?: ReturnType<typeof retainPreparedDocument>,
  retained?: WorkspacePageText,
): WorkspacePageEntry<ReturnType<typeof retainPreparedDocument>> | undefined {
  // A retained snapshot already owns its representation. Attaching a fresh
  // JSON swap source would also pin the expanded text of a Blob or page-in.
  let snapshot: WorkspacePageText = retained ?? snapshotForEncoding(encoding)
  if (prepared && immutableDocument(prepared.document)) {
    const jsonText = prepared.validatedJson ?? (hasMaterializedDocumentJson(encoding) ? (encoding.json || undefined) : undefined)
    const smallTextBudget = WORKSPACE_CACHE_BYTES / WORKSPACE_CACHE_ENTRIES
    const keptJson = prepared.validatedJson && prepared.validatedJson.length * 2 <= smallTextBudget
      ? prepared.validatedJson
      : undefined
    // UTF-8 consumes at least one byte per UTF-16 code unit, including
    // unpaired surrogates. If the model is already the smaller operand the
    // exact minimum is known without encoding the saved document again.
    const estimate = immutableDocumentMemoryBytes(prepared.document)
    const modelBytes = jsonText && jsonText.length < estimate ? Math.min(estimate, utf8Bytes(jsonText)) : estimate
    const effectivePrepared = keptJson !== undefined
      ? prepared
      : retainImmutableDocument(prepared.document, undefined, modelBytes)
    if (effectivePrepared) {
      const baseBytes = modelBytes + (keptJson?.length ?? 0) * 2
      if (baseBytes > 0 && baseBytes <= WORKSPACE_CACHE_BYTES) {
        let bytes = baseBytes
        if (keptJson !== undefined && snapshot.swapSource?.kind === 'json' && snapshot.swapSource.json === keptJson) {
          // Retain the very same string as the prepared document and charge it once.
          snapshot = snapshotForEncoding({ json: keptJson })
        } else if (snapshot.bytes > 0 && snapshot.bytes <= WORKSPACE_CACHE_BYTES - baseBytes) {
          bytes += snapshot.bytes
        } else {
          // Keep the model usable without capturing an over-budget source in
          // either read() or swapSource. Eviction can fall back to SQLite.
          snapshot = keptJson !== undefined
            ? retainDocumentText({ json: keptJson })
            : { bytes: 0, read: () => encodeDocument(effectivePrepared.document) }
        }
        return {
          revision: opened.revision,
          name: opened.name,
          hash: opened.hash,
          updatedAt: opened.updatedAt,
          snapshot,
          prepared: effectivePrepared,
          bytes,
        }
      }
    }
    prepared = undefined
  }
  if (snapshot.bytes + (prepared?.bytes || 0) > WORKSPACE_CACHE_BYTES) prepared = undefined
  const compactBytes = !prepared && !retained ? compactWorkspaceSize(encoding, snapshot.bytes) : undefined
  const bytes = (compactBytes ?? snapshot.bytes) + (prepared?.bytes || 0)
  if (!bytes || bytes > WORKSPACE_CACHE_BYTES) return undefined
  // Blob compaction exists specifically to release the UTF-16 JS string; never pin encoding.json alongside it.
  if (compactBytes !== undefined) snapshot = readOnlyWorkspaceBlob(new Blob([encoding.json]))
  return {
    revision: opened.revision,
    name: opened.name,
    hash: opened.hash,
    updatedAt: opened.updatedAt,
    snapshot,
    prepared,
    bytes,
  }
}
