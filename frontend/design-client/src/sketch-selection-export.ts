import { selectedDocument } from './clipboard-core'
import { emptySystem, type DesignSystem, type VariableValue } from './design-system'
import { cloneValue } from './draft'
import { validateDocument, type DesignDocument, type Page } from './model'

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

/** Selected layers for a native .fig copy: keep every FIG source receipt,
 * text layout, annotation/comment and page-owned FIG setting instead of the
 * Sketch-only binding whitelist. */
export function selectedFigDocument(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  const { document, remappedSources, sourcePage } = selectedLayerDocument(source, nodeIds, name, pageId)
  const page = document.pages[0]
  if (sourcePage) {
    if (sourcePage.guides?.length) page.guides = cloneValue(sourcePage.guides)
    if (sourcePage.variableModes && Object.keys(sourcePage.variableModes).length) page.variableModes = cloneValue(sourcePage.variableModes)
  }
  if (source.reviews?.length) {
    const reviews = source.reviews.flatMap(review => {
      if (review.nodeId) return document.nodes[review.nodeId] ? [{ ...cloneValue(review), pageId: page.id }] : []
      return sourcePage && review.pageId === sourcePage.id ? [{ ...cloneValue(review), pageId: page.id }] : []
    })
    if (reviews.length) document.reviews = reviews
  }
  const sourceSystem = source.designSystem
  if (sourceSystem) {
    const system = document.designSystem ??= emptySystem()
    if (sourceSystem.annotationCategories?.length) system.annotationCategories = cloneValue(sourceSystem.annotationCategories)
    retainSelectedPageCollections(system, sourceSystem, sourcePage?.variableModes)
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

function selectionSourcePage(source: DesignDocument, nodeIds: string[], pageId?: string): Page | undefined {
  const explicit = source.pages.find(candidate => candidate.id === pageId)
  if (explicit) return explicit
  const wanted = new Set(nodeIds)
  return source.pages.find(candidate => {
    const stack = [...candidate.children]
    while (stack.length) {
      const id = stack.pop()!
      if (wanted.has(id)) return true
      const node = source.nodes[id]
      if (node) stack.push(...node.children)
    }
    return false
  }) ?? source.pages[0]
}

/** Selected nodes already supplied their design dependencies. Page-local
 * modes add only their collections, inheritance and aliases needed for the
 * selected variables; importing all source collections scopes too much. */
function retainSelectedPageCollections(system: DesignSystem, source: DesignSystem, pageModes?: Record<string,string>) {
  const variables = new Set(Object.keys(system.variables))
  const collections = new Set([...Object.keys(system.collections), ...Object.keys(pageModes ?? {})])
  const pendingVars = new Set(variables), pendingCols = new Set(collections)
  const addVariable = (id: string) => {
    if (!variables.has(id)) { variables.add(id); pendingVars.add(id) }
  }
  const addCollection = (id: string) => {
    if (!collections.has(id)) { collections.add(id); pendingCols.add(id) }
  }
  const alias = (value: VariableValue) => {
    if (typeof value === 'object' && value !== null) addVariable(value.alias)
  }
  const overrideAliases = (collectionId: string, variableId: string) => {
    for (const value of Object.values(source.collections[collectionId]?.overrides?.[variableId] ?? {})) alias(value)
  }
  while (pendingVars.size || pendingCols.size) {
    for (const id of pendingCols) {
      pendingCols.delete(id)
      const c = source.collections[id] ?? system.collections[id]
      if (!c) throw new Error('选区缺少页面变量集合')
      if (c.extendsCollectionId) addCollection(c.extendsCollectionId)
      for (const [variable, modes] of Object.entries(c.overrides ?? {}))
        if (variables.has(variable)) for (const value of Object.values(modes)) alias(value)
    }
    for (const id of pendingVars) {
      pendingVars.delete(id)
      const v = system.variables[id] ?? source.variables[id]
      if (!v) throw new Error('选区缺少变量别名')
      addCollection(v.collection)
      for (const value of Object.values(v.values)) alias(value)
      for (const cid of collections) overrideAliases(cid, id)
    }
  }
  system.variables = Object.fromEntries([...variables].map(id => [id, cloneValue(system.variables[id] ?? source.variables[id])]))
  system.collections = Object.fromEntries([...collections].map(id => {
    const c = cloneValue(system.collections[id] ?? source.collections[id])
    if (c.overrides) {
      const overrides = Object.fromEntries(Object.entries(c.overrides).filter(([variable]) => variables.has(variable)))
      if (Object.keys(overrides).length) c.overrides = overrides
      else delete c.overrides
    }
    return [id, c]
  }))
  system.activeModes = Object.fromEntries([...collections].map(id => [
    id, system.activeModes[id] ?? source.activeModes[id] ?? system.collections[id].defaultMode,
  ]))
}

function selectedLayerDocument(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  const remappedSources = new Map<string, string>()
  const { document } = selectedDocument(source, nodeIds, name, undefined, remappedSources)
  const sourcePage = selectionSourcePage(source, nodeIds, pageId)
  if (sourcePage) document.pages[0].background = sourcePage.background
  const sourceSystem = source.designSystem
  if (!sourceSystem) return { document, remappedSources, sourcePage }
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
  return { document: validateDocument(document), remappedSources, sourcePage }
}
