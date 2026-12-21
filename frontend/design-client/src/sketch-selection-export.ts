import { selectedDocument } from './clipboard-core'
import { emptySystem } from './design-system'
import { cloneValue } from './draft'
import { validateDocument, type DesignDocument } from './model'

const layerBindings = [
  'sketchExportFormatFields', 'sketchExportLayerOptions', 'sketchExportIncludedLayerIds',
  'exportGroupContentsOnly', 'sliceBackgroundColor', 'sketchSliceBackgroundColorRaw',
  'sketchModernLayout', 'sketchModernLayoutModeled', 'sketchLegacyConstraints',
  'sketchOmitFrameFillInExport', 'sketchSourceBitmap', 'sketchSourceRoundedFill', 'sketchSourceRoundedFillImplicit', 'sketchTrimTransparentPixels',
  'sketchInferredGroupLayout', 'sketchSmartLayout', 'sketchLayerFlags', 'sketchLayerFromLibraryObjectID',
  'sketchVariantProperties', 'sketchInactiveVariantSpecs', 'sketchSourceFade',
] as const
const textBindings = [...layerBindings, 'sketchSourceFonts', 'sketchSourceStyleFontDescriptor', 'sketchSourceOpenTypeRanges', 'sourceWeightAxes'] as const
const symbolBindings = [...layerBindings, 'sketchIncludeBackgroundInInstance', 'sketchOverrideProperties'] as const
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
    const native = sourceMetadata?.[sourceId]?.bindings
    const keys = exported.component ? symbolBindings : isText ? textBindings : layerBindings
    for (const key of keys) {
      const value = native?.[key]
      if (typeof value === 'string') bindings[key] = value
    }
    if (id !== sourceId) {
      // A separately selected template child and the cloned definition can both be present.
      bindings.sketchLayerFromLibraryObjectID ??= sourceId
    } else if (exported.component && typeof native?.symbolID === 'string') {
      bindings.symbolID = native.symbolID
    }
    if (bindings.sketchOverrideProperties && remappedSources.size) bindings.sketchRemapOverrideProperties = 'true'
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
