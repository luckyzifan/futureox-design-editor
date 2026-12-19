import { documentCapacity } from '../document-capacity'
import { applyDocumentPatch, type DocumentPatch } from '../document-patch'
import type { DesignDocument } from '../model'
import { parseDocumentJson, serializeDocumentJson } from '../document-compact-json'

type Source = { json: string; patches: string[]; patchBytes: number }
/** Full-content proof, never document IDs or hashes. Keep only a bounded
 * ordered journal between forks; no parsed 19k-node JS scene stays resident. */
export class PreparationSnapshots {
  private sources = new Map<string, Source>()
  private mips = new Map<string, boolean>()
  private epochs = new Map<string, number>()
  private static get maxSourceCodeUnits() { return documentCapacity().documentBytes }
  private static readonly maxPatches = 256
  // UTF-16 storage upper bound. Overflow revokes reuse, never document updates.
  private static readonly maxPatchBytes = 4 * 1024 * 1024
  initialize(lane: string, mips: boolean) { if (lane === 'canvas' || lane === 'interaction') this.mips.set(lane, mips) }
  imageMips(lane: string) { return this.mips.get(lane) === true }
  loaded(lane: string, json: string) {
    this.invalidate(lane)
    if (lane === 'canvas' && typeof json === 'string' && json.length <= PreparationSnapshots.maxSourceCodeUnits)
      this.sources.set(lane, { json, patches: [], patchBytes: 0 })
  }
  invalidate(lane: string) {
    if (lane !== 'canvas' && lane !== 'interaction') return
    this.sources.delete(lane); this.epochs.set(lane, (this.epochs.get(lane) ?? 0) + 1)
  }
  /** Revoke before the kernel call; publish the journal only after success. */
  beginPatch(lane: string, json: string): () => void {
    const source = this.sources.get(lane)
    this.invalidate(lane)
    if (lane !== 'canvas' || !source || typeof json !== 'string' ||
      source.patches.length >= PreparationSnapshots.maxPatches ||
      source.patchBytes + json.length * 2 > PreparationSnapshots.maxPatchBytes) return () => {}
    const epoch = this.epochs.get(lane)
    let committed = false
    return () => {
      if (committed || this.epochs.get(lane) !== epoch) return
      committed = true
      this.sources.set(lane, { json: source.json, patches: [...source.patches, json], patchBytes: source.patchBytes + json.length * 2 })
    }
  }
  canFork(lane: string, json: string) {
    if (lane !== 'interaction' || typeof json !== 'string' || !this.mips.has('canvas') ||
      !this.mips.has(lane) || this.mips.get('canvas') !== this.mips.get(lane)) return false
    const source = this.sources.get('canvas')
    if (!source) return false
    try {
      if (source.patches.length) {
        // Production loads compact canonical JSON while older callers/tests may
        // still supply full canonical JSON. Preserve exact-source proof for
        // either canonical spelling and never normalize signed zero or unknown
        // noncanonical bytes silently.
        let document = parseDocumentJson(source.json) as DesignDocument
        let fullSource = false
        if (!document?.nodes || serializeDocumentJson(document) !== source.json) {
          const raw = JSON.parse(source.json) as DesignDocument
          if (!raw || typeof raw !== 'object' || !raw.nodes || JSON.stringify(raw) !== source.json) { this.invalidate('canvas'); return false }
          document = raw
          fullSource = true
        }
        const rawEntries = source.patches.map(value => JSON.parse(value) as Record<string, unknown>)
        if (rawEntries.some((entry, index) => !entry || typeof entry !== 'object' || Array.isArray(entry) ||
            JSON.stringify(entry) !== source.patches[index])) {
          this.invalidate('canvas'); return false
        }
        const expandCompact = (doc: DesignDocument, entry: Record<string, unknown>): DocumentPatch | null => {
          const keys = Object.keys(entry)
          if (keys.length === 1 && keys[0] === 'transforms') {
            const transforms = entry.transforms
            if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms)) return null
            const rows = Object.entries(transforms as Record<string, unknown>)
            if (!rows.length) return null
            const nodes = Object.create(null) as DocumentPatch['nodes']
            for (const [id, matrix] of rows) {
              if (!Object.hasOwn(doc.nodes, id) || !Array.isArray(matrix) || matrix.length !== 6 ||
                  !matrix.every(v => typeof v === 'number' && Number.isFinite(v))) return null
              nodes[id] = { ...doc.nodes[id], transform: matrix as import('../model').Matrix }
            }
            return { nodes, fields: {} }
          }
          if (!entry.nodes || !entry.fields || keys.some(k => k !== 'nodes' && k !== 'fields')) return null
          return entry as unknown as DocumentPatch
        }
        // Existing-node replacements commute except for their last value.
        // Preserve every structural/field edit in order; never coalesce adds,
        // deletes or field removal/reinsertion (JSON property order matters).
        if (rawEntries.every(entry => entry.nodes && entry.fields && Object.keys(entry).length <= 2 &&
          Object.keys(entry.fields as object).length === 0 &&
          Object.entries(entry.nodes as DocumentPatch['nodes']).every(([id, node]) => node !== null && Object.hasOwn(document.nodes, id)))) {
          const nodes = Object.create(null) as DocumentPatch['nodes']
          for (const entry of rawEntries) Object.assign(nodes, entry.nodes)
          document = applyDocumentPatch(document, { nodes, fields: {} })
        } else {
          for (const entry of rawEntries) {
            const patch = expandCompact(document, entry)
            if (!patch) { this.invalidate('canvas'); return false }
            document = applyDocumentPatch(document, patch)
          }
        }
        const current = fullSource ? JSON.stringify(document) : serializeDocumentJson(document)
        if (current.length > PreparationSnapshots.maxSourceCodeUnits) { this.invalidate('canvas'); return false }
        // Release the parsed scene and journal after this call. Retain only
        // one exact source string, including on a mismatched interaction query.
        const matches = current === json
        this.sources.set('canvas', { json: matches ? json : current, patches: [], patchBytes: 0 })
        return matches
      }
      return source.json === json
    } catch { this.invalidate('canvas'); return false }
  }
}
