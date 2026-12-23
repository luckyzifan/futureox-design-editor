import { emptySystem } from './design-system'
import { prepareDocumentForEditing } from './kernel/picking'
import type { DesignDocument } from './model'

export type ClipboardRenderSnapshot = { document: DesignDocument; page: string; selection: string[] }

/** Project only render-relevant source metadata onto the minimal clipboard graph.
 * The serialized packet stays self-contained and minimal; cross-app SVG/PNG
 * export still matches the full document (text layouts, fonts, document title)
 * without laying out unrelated pages or layers. */
export function clipboardRenderSnapshot(
  source: DesignDocument,
  graph: DesignDocument,
  nodeIdMap: ReadonlyMap<string, string>,
  selection: string[],
): ClipboardRenderSnapshot {
  const sourceByExported = new Map<string, string>()
  for (const [sourceId, exportedId] of nodeIdMap) {
    if (sourceId !== exportedId) sourceByExported.set(exportedId, sourceId)
  }
  const snapshot: DesignDocument = {
    ...graph,
    name: source.name,
    ...(graph.fonts ?? source.fonts ? { fonts: graph.fonts ?? source.fonts } : {}),
  }
  const sourceSystem = source.designSystem
  if (sourceSystem) {
    const existing = graph.designSystem
    const next = existing ? { ...existing } : emptySystem()
    const sourceContainers = sourceSystem.sketchContainers
    if (sourceContainers) {
      const existingContainers = (next.sketchContainers ?? {}) as Record<string, unknown>
      const sourceMetadata = sourceContainers.nodeMetadata as Record<string, unknown> | undefined
      const sourceLayouts = sourceContainers.textSourceLayouts as Record<string, unknown> | undefined
      const nodeMetadata = { ...(existingContainers.nodeMetadata as Record<string, unknown> | undefined) }
      const textSourceLayouts = { ...(existingContainers.textSourceLayouts as Record<string, unknown> | undefined) }
      const fontSources = { ...(next.fontSources as Record<string, unknown> | undefined) }
      for (const exportedId of Object.keys(graph.nodes)) {
        const sourceId = sourceByExported.get(exportedId) ?? exportedId
        const metadata = sourceMetadata?.[sourceId]
        if (metadata) nodeMetadata[exportedId] = metadata
        const layout = sourceLayouts?.[sourceId]
        if (layout) textSourceLayouts[exportedId] = layout
        const fontSource = sourceSystem.fontSources?.[sourceId]
        if (fontSource) fontSources[exportedId] = fontSource
      }
      next.sketchContainers = {
        ...existingContainers,
        ...('sketchDocumentColorSpace' in sourceContainers
          ? { sketchDocumentColorSpace: sourceContainers.sketchDocumentColorSpace } : {}),
        ...(Object.keys(nodeMetadata).length ? { nodeMetadata } : {}),
        ...(Object.keys(textSourceLayouts).length ? { textSourceLayouts } : {}),
      }
      if (Object.keys(fontSources).length) next.fontSources = fontSources as typeof next.fontSources
    }
    snapshot.designSystem = next
  }
  const document = prepareDocumentForEditing(snapshot)
  const page = document.pages.find(candidate => selection.every(id => candidate.children.includes(id)))?.id
    ?? document.pages[0].id
  return { document, page, selection: [...selection] }
}
