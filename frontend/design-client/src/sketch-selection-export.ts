import { selectedDocument } from './clipboard-core'
import { emptySystem } from './design-system'
import { cloneValue } from './draft'
import { validateDocument, type DesignDocument } from './model'

const layerBindings = [
  'sketchExportFormatFields', 'sketchOmitFrameFillInExport', 'sketchSourceBitmap', 'sketchTrimTransparentPixels',
] as const
const textBindings = [...layerBindings, 'sketchSourceFonts', 'sketchSourceStyleFontDescriptor'] as const
type SketchNodeMetadata = Record<string, { bindings?: Record<string, unknown> }>

/** Project the native fields needed to export the selected layers and their component definitions. */
export function selectedSketchDocument(source: DesignDocument, nodeIds: string[], name: string) {
  const remappedSources = new Map<string, string>()
  const { document } = selectedDocument(source, nodeIds, name, undefined, remappedSources)
  const sourceSystem = source.designSystem
  if (!sourceSystem) return document
  const sourceMetadata = sourceSystem.sketchContainers?.nodeMetadata as SketchNodeMetadata | undefined
  for (const [id, exported] of Object.entries(document.nodes)) {
    const sourceId = remappedSources.get(id) ?? id
    const original = source.nodes[sourceId]
    if (!original) continue
    const isText = exported.kind === 'text' && original.kind === 'text'
    const sourceFont = isText ? sourceSystem.fontSources?.[sourceId] : undefined
    const bindings: Record<string, string> = {}
    for (const key of isText ? textBindings : layerBindings) {
      const value = sourceMetadata?.[sourceId]?.bindings?.[key]
      if (typeof value === 'string') bindings[key] = value
    }
    const hasBindings = Object.keys(bindings).length > 0
    if (!sourceFont && !hasBindings) continue
    const system = document.designSystem ??= emptySystem()
    if (sourceFont) (system.fontSources ??= {})[id] = cloneValue(sourceFont)
    if (hasBindings) {
      const containers = system.sketchContainers ??= {}
      const metadata = (containers.nodeMetadata ??= {}) as SketchNodeMetadata
      const entry = metadata[id] ??= {}
      entry.bindings = { ...entry.bindings, ...bindings }
    }
  }
  return validateDocument(document)
}
