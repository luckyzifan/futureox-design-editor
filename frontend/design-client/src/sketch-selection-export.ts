import { selectedDocument } from './clipboard-core'
import { emptySystem, effectiveVariableModesForNode } from './design-system'
import { cloneValue } from './draft'
import { uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { allParents } from './geometry'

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
  return selectedLayerDocument(source, nodeIds, name).document
}

function patternSourceRefs(document: DesignDocument): Set<string> {
  const refs = new Set<string>()
  const paints = (value: unknown) => {
    if (!Array.isArray(value)) return
    for (const paint of value) if (paint && typeof paint === 'object' &&
      paint.kind === 'pattern' && typeof paint.sourceNodeId === 'string') refs.add(paint.sourceNodeId)
  }
  const strokes = (value: unknown) => {
    if (Array.isArray(value)) for (const stroke of value) if (stroke && typeof stroke === 'object') paints([stroke.paint])
  }
  for (const n of Object.values(document.nodes)) {
    paints(n.fills); strokes(n.strokes)
    for (const override of Object.values(n.instance?.overrides ?? {})) {
      paints(override.fills); strokes(override.strokes)
    }
  }
  for (const style of Object.values(document.designSystem?.styles ?? {})) {
    if (style.kind === 'paint') paints(style.value)
    strokes(style.strokes)
  }
  return refs
}

/** A hidden dependency changes the pattern pixels. Keep required sources on
 * a separate page, leaving the user-selected page's roots unchanged. */
function selectedFigWithPatternSources(source: DesignDocument, nodeIds: string[], name: string) {
  const initial = selectedLayerDocument(source, nodeIds, name)
  const originalNodes = new Set(Object.keys(initial.document.nodes))
  const originalRoots = new Set(initial.document.pages[0].children)
  if ([...patternSourceRefs(initial.document)].every(id => !!initial.document.nodes[id])) return { ...initial, originalNodes }
  let result = initial
  const roots = new Set(nodeIds), dependencies = new Set<string>()
  const parents = allParents(source)
  const selectedAncestors = new Set<string>()
  for (const root of nodeIds) {
    let cursor = parents.get(root)
    while (cursor && source.nodes[cursor] && !selectedAncestors.has(cursor)) {
      selectedAncestors.add(cursor); cursor = parents.get(cursor)
    }
  }
  const lifted: Record<string, DesignNode> = {}
  for (;;) {
    const missing = [...patternSourceRefs(result.document)].filter(id => !result.document.nodes[id])
    if (!missing.length) break
    for (const id of missing) {
      const n = source.nodes[id]
      if (!n || selectedAncestors.has(id) || roots.has(id))
        throw new Error('选区图案源缺失或与选区存在无法独立导出的包含关系')
      roots.add(id); dependencies.add(id)
      if (roots.size > 1000) throw new Error('选区图案源依赖数量超限')
      const modes = effectiveVariableModesForNode(source, id, parents)
      const inherited = Object.fromEntries(Object.entries(modes).filter(([collection, mode]) =>
        Object.hasOwn(n.variableModes ?? {}, collection) || mode !== source.designSystem?.activeModes?.[collection]))
      if (Object.keys(inherited).length) lifted[id] = { ...n, variableModes: inherited }
    }
    result = selectedLayerDocument(Object.keys(lifted).length ? { ...source, nodes: { ...source.nodes, ...lifted } } : source, [...roots], name)
  }
  if (dependencies.size) {
    const page = result.document.pages[0]
    if ([...originalRoots].some(id => !page.children.includes(id))) throw new Error('选区图案源不能替代原选区根图层')
    const extraRoots = page.children.filter(id => !originalRoots.has(id))
    page.children = page.children.filter(id => originalRoots.has(id))
    if (extraRoots.length) result.document.pages.push({ id: uid(), name: 'Pattern sources', children: extraRoots, background: '#f5f5f5' })
  }
  return { ...result, originalNodes }
}

/** Selected layers for a native .fig copy: keep every FIG source receipt,
 * text layout, annotation/comment and page-owned FIG setting instead of the
 * Sketch-only binding whitelist. */
export function selectedFigDocument(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  const { document, remappedSources, originalNodes } = selectedFigWithPatternSources(source, nodeIds, name)
  const page = document.pages[0]
  const sourcePage = source.pages.find(candidate => candidate.id === pageId)
    ?? source.pages.find(candidate => {
      const wanted = new Set(nodeIds)
      const stack = [...candidate.children]
      while (stack.length) {
        const id = stack.pop()!
        if (wanted.has(id)) return true
        const node = source.nodes[id]
        if (node) stack.push(...node.children)
      }
      return false
    })
    ?? source.pages[0]
  if (sourcePage) {
    if (sourcePage.guides?.length) page.guides = cloneValue(sourcePage.guides)
    if (sourcePage.variableModes && Object.keys(sourcePage.variableModes).length) page.variableModes = cloneValue(sourcePage.variableModes)
  }
  if (source.reviews?.length) {
    const reviews = source.reviews.flatMap(review => {
      if (review.nodeId) return originalNodes.has(review.nodeId) ? [{ ...cloneValue(review), pageId: page.id }] : []
      return sourcePage && review.pageId === sourcePage.id ? [{ ...cloneValue(review), pageId: page.id }] : []
    })
    if (reviews.length) document.reviews = reviews
  }
  const sourceSystem = source.designSystem
  if (sourceSystem) {
    const system = document.designSystem ??= emptySystem()
    if (sourceSystem.annotationCategories?.length) system.annotationCategories = cloneValue(sourceSystem.annotationCategories)
    if (sourceSystem.collections && Object.keys(sourceSystem.collections).length) {
      system.collections = cloneValue(sourceSystem.collections)
    }
    if (sourceSystem.activeModes && Object.keys(sourceSystem.activeModes).length) {
      system.activeModes = cloneValue(sourceSystem.activeModes)
    }
    const containers = sourceSystem.sketchContainers
    for (const exportedId of Object.keys(document.nodes)) {
      const sourceIdForMetadata = remappedSources.get(exportedId) ?? exportedId
      const metadata = (containers?.nodeMetadata as SketchNodeMetadata | undefined)?.[sourceIdForMetadata]
      if (metadata) {
        const target = (system.sketchContainers ??= {})
        const nodeMetadata = (target.nodeMetadata ??= {}) as Record<string, unknown>
        nodeMetadata[exportedId] = cloneValue(metadata)
      }
      const layout = (containers?.textSourceLayouts as Record<string, unknown> | undefined)?.[sourceIdForMetadata]
      if (layout) {
        const target = (system.sketchContainers ??= {})
        const textSourceLayouts = (target.textSourceLayouts ??= {}) as Record<string, unknown>
        textSourceLayouts[exportedId] = cloneValue(layout)
      }
      const fontSource = sourceSystem.fontSources?.[sourceIdForMetadata]
      if (fontSource) (system.fontSources ??= {})[exportedId] = cloneValue(fontSource)
    }
    if (containers?.figDocument) {
      const target = (system.sketchContainers ??= {})
      target.figDocument = cloneValue(containers.figDocument)
    }
  }
  return validateDocument(document)
}

function selectedLayerDocument(source: DesignDocument, nodeIds: string[], name: string) {
  const remappedSources = new Map<string, string>()
  const { document } = selectedDocument(source, nodeIds, name, undefined, remappedSources)
  const sourceSystem = source.designSystem
  if (!sourceSystem) return { document, remappedSources }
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
  return { document: validateDocument(document), remappedSources }
}
