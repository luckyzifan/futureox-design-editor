import type { DesignDocument, Page } from './model'

/** A screen-only page background projection. The authored document remains
 * the owner of nodes, pages and prepared bytes. */
export type PaperPageProjection = Readonly<{
  source: DesignDocument
  pages: readonly Page[]
  background: string
  /** Display-only node projection (effects), not a prepared-JSON page swap. */
  nodesProjected?: boolean
}>

const projections = new WeakMap<DesignDocument, PaperPageProjection>()

export function registerPaperPageProjection(
  projected: DesignDocument,
  source: DesignDocument,
  pages: readonly Page[],
  background: string,
  nodesProjected = false,
) {
  projections.set(projected, { source, pages, background, ...(nodesProjected ? { nodesProjected: true } : {}) })
}

export function paperPageProjection(document: DesignDocument): PaperPageProjection | undefined {
  return projections.get(document)
}

/** Derive the exact JSON for a whole-document paper projection by replacing
 * only the top-level `"pages":[...]` array once instead of serializing the
 * full document graph again. Fails closed (`undefined`) if `"pages":[...]`
 * is not uniquely located. */
export function projectPreparedPageBackgrounds(
  json: string,
  sourcePages: readonly Page[],
  projectedPages: readonly Page[],
): string | undefined {
  if (sourcePages === projectedPages) return json
  const oldPagesJson = `"pages":${JSON.stringify(sourcePages)}`
  const start = json.indexOf(oldPagesJson)
  if (start < 0 || json.indexOf(oldPagesJson, start + oldPagesJson.length) >= 0) return
  const newPagesJson = `"pages":${JSON.stringify(projectedPages)}`
  return `${json.slice(0, start)}${newPagesJson}${json.slice(start + oldPagesJson.length)}`
}
