import type { DesignDocument, Page } from './model'

/** A screen-only page background projection. The authored document remains
 * the owner of nodes, pages and prepared bytes. */
export type PaperPageProjection = Readonly<{
  source: DesignDocument
  pageId: string
  page: Page
  background: string
}>

const projections = new WeakMap<DesignDocument, PaperPageProjection>()

export function registerPaperPageProjection(projected: DesignDocument, source: DesignDocument, page: Page, background: string) {
  projections.set(projected, { source, pageId: page.id, page, background })
}

export function paperPageProjection(document: DesignDocument): PaperPageProjection | undefined {
  return projections.get(document)
}

/** Derive the exact JSON for a paper projection from its authored prepared
 * JSON without serializing the full document again. The validated JSON is a
 * plain JSON.stringify output, so only the target page's background value
 * changes; any unexpected layout falls back to ordinary serialization. */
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
