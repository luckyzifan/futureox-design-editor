import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { DesignDocument } from './model'
import { DEV_MEASURES_EXTENSION, parseDevMeasuresPayload, readDevMeasures, writeDevMeasures } from './dev-measures'

export const FIG_DEV_MEASURES_META_KEY = 'futureox_dev_measures'

/** Futureox-specific `.fig` metadata retains Dev Mode measurements that the
 * Figma wire format has no field for. Native Figma ignores this meta key. The
 * archive bytes stay untouched when no measurements exist. */
export function injectFigDevMeasures(bytes: Uint8Array, document: DesignDocument): Uint8Array {
  const validPages = new Set(document.pages.map(page => page.id))
  const measures = readDevMeasures(document).filter(item => validPages.has(item.pageId))
  if (!measures.length) return bytes
  try {
    const files = unzipSync(bytes)
    if (!files['canvas.fig']) return bytes
    let meta: Record<string, unknown> = {}
    if (files['meta.json']) {
      const parsed = JSON.parse(strFromU8(files['meta.json']))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bytes
      meta = parsed as Record<string, unknown>
    }
    meta[FIG_DEV_MEASURES_META_KEY] = {
      version: 1,
      items: measures.map(item => ({
        id: item.id,
        pageId: item.pageId,
        from: { x: item.from.x, y: item.from.y },
        to: { x: item.to.x, y: item.to.y },
      })),
    }
    files['meta.json'] = strToU8(JSON.stringify(meta))
    return zipSync(files, { level: 0 })
  } catch {
    return bytes
  }
}

export function figDevMeasuresFromMeta(meta: Record<string, unknown> | undefined) {
  return parseDevMeasuresPayload(meta?.[FIG_DEV_MEASURES_META_KEY])
}

export { DEV_MEASURES_EXTENSION }

/** Apply retained Futureox FIG metadata to a freshly imported document. */
export function applyFigDevMeasures(doc: DesignDocument, meta: Record<string, unknown> | undefined, futureoxArchive: boolean) {
  if (!futureoxArchive) return
  const measures = figDevMeasuresFromMeta(meta)
  if (measures.length) writeDevMeasures(doc, measures)
}
