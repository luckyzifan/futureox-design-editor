import type { DesignDocument, Page } from './model'

/** A screen-only page background projection. The authored document remains
 * the owner of nodes, pages and prepared bytes. */
export type PaperPageProjection = Readonly<{
  source: DesignDocument
  pages: readonly Page[]
  background: string
}>

const projections = new WeakMap<DesignDocument, PaperPageProjection>()

export function registerPaperPageProjection(
  projected: DesignDocument,
  source: DesignDocument,
  pages: readonly Page[],
  background: string,
) {
  projections.set(projected, { source, pages, background })
}

export function paperPageProjection(document: DesignDocument): PaperPageProjection | undefined {
  return projections.get(document)
}

/** Derive the exact JSON for a single-page paper projection from its authored
 * prepared JSON without serializing the full document again. */
export function projectPreparedPageBackground(json: string, page: Page, background: string): string | undefined {
  if (page.background === background) return json
  const pageJson = JSON.stringify(page)
  const start = json.indexOf(pageJson)
  if (start < 0 || json.indexOf(pageJson, start + pageJson.length) >= 0) return
  const oldField = `"background":${JSON.stringify(page.background)}`
  const relative = pageJson.indexOf(oldField)
  if (relative < 0 || pageJson.indexOf(oldField, relative + oldField.length) >= 0) return
  const at = start + relative
  return `${json.slice(0, at)}"background":${JSON.stringify(background)}${json.slice(at + oldField.length)}`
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
