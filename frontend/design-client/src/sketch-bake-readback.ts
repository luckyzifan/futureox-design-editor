import { hydrateDocumentValue, serializeDocumentJson } from './document-compact-json'
import { validateKernelDocument } from './kernel/module'
import { uid, validateDocument, type DesignDocument } from './model'
import { prepareSketchLayers } from './sketch-import-ids'
import { assertImportInputBytes } from './import-input-policy'

/** Check the bytes that are actually about to be delivered. In particular a
 * baked instance can reintroduce a vector override on an imported network.
 * Run the same Sketch decoder and TS/Rust admission in the export worker.
 * This is a structural gate, not a render or a full-fidelity guarantee. */
export function verifyBakedSketch(archive: Uint8Array, decode: (bytes: Uint8Array) => { document: DesignDocument }) {
  try {
    assertImportInputBytes(archive.byteLength)
    const { document } = hydrateDocumentValue(decode(archive))
    prepareSketchLayers(document)
    document.id = uid()
    validateDocument(document)
    validateKernelDocument(serializeDocumentJson(document))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('one authoritative vector representation')) {
      throw Error('Sketch baked copy has conflicting vector representations')
    }
    throw Error('Sketch baked copy failed readback validation')
  }
}
