import { selectedDocument } from './clipboard-core'
import { normalizedClipboardOverrideInteractions } from './clipboard-semantics'
import { emptySystem, effectiveVariableModesForNode, type DesignSystem, type VariableValue } from './design-system'
import { cloneValue } from './draft'
import { blank, uid, validateDocument, type Bounds, type DesignDocument, type DesignNode, type Page } from './model'
import { allParents, apply, bounds as pointBounds, boxPoints, scene, worldMatrix } from './geometry'
import { filename } from './export-names'
import { interfacePreference } from './interface-preference'
import type { Interaction, PrototypeAction } from './prototype'

const EXPORT_MESSAGES = {
  en: {
    pageMissing: 'Page no longer exists',
    patternSourceInvalid: 'Selection pattern source is missing or has an unexportable containment relationship with the selection',
    patternSourceLimit: 'Selection pattern source dependency limit exceeded',
    patternSourceReplaceRoot: 'Selection pattern source cannot replace original selection root layers',
    missingPageCollection: 'Selection is missing a page variable collection',
    missingVariableAlias: 'Selection is missing a variable alias',
  },
  'zh-CN': {
    pageMissing: '页面已不存在',
    patternSourceInvalid: '选区图案源缺失或与选区存在无法独立导出的包含关系',
    patternSourceLimit: '选区图案源依赖数量超限',
    patternSourceReplaceRoot: '选区图案源不能替代原选区根图层',
    missingPageCollection: '选区缺少页面变量集合',
    missingVariableAlias: '选区缺少变量别名',
  },
} as const

function exportMessage(key: keyof typeof EXPORT_MESSAGES['en']): string {
  return EXPORT_MESSAGES[interfacePreference.getSnapshot().locale][key]
}

const layerBindings = [
  'sketchExportFormatFields', 'sketchExportLayerOptions', 'sketchExportIncludedLayerIds',
  'exportGroupContentsOnly', 'sliceBackgroundColor', 'sketchSliceBackgroundColorRaw',
  'sketchModernLayout', 'sketchModernLayoutModeled', 'sketchLegacyConstraints',
  'sketchOmitFrameFillInExport', 'sketchSourceBitmap', 'sketchSourceRoundedFill', 'sketchSourceRoundedFillImplicit', 'sketchTrimTransparentPixels',
  'sketchInferredGroupLayout', 'sketchSmartLayout', 'sketchLayerFlags', 'sketchLayerFromLibraryObjectID',
  'sketchVariantProperties', 'sketchInactiveVariantSpecs', 'sketchSourceFade',
  'sketchPointCornerRadii', 'sketchOpenPath', 'sketchSourceRoundedPath', 'sketchFixedUnpinnedAxes',
  'sketchSourceHotspot', 'sketchFlowOverlay', 'sketchOverlay', 'sketchPluginOrdinaryGroup', 'sketchStack',
] as const
const textBindings = [...layerBindings, 'sketchSourceFonts', 'sketchSourceStyleFontDescriptor', 'sketchSourceOpenTypeRanges', 'sourceWeightAxes'] as const
const symbolBindings = [...layerBindings, 'sketchIncludeBackgroundInInstance', 'sketchOverrideProperties'] as const
type SketchNodeMetadata = Record<string, { bindings?: Record<string, unknown> }>

/** Project the native fields needed to export the selected layers, their component definitions, and pattern sources. */
export function selectedSketchDocument(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  return validateDocument(selectedWithPatternSources(source, nodeIds, name, pageId).document)
}

/** Project the native fields needed for one page, including its background,
 * guides, variable modes and local catalogs. */
export function pageSketchDocument(source: DesignDocument, pageId: string, name: string) {
  const page = source.pages.find(candidate => candidate.id === pageId)
  if (!page) throw new Error(exportMessage('pageMissing'))
  if (!page.children.length) return emptyPageDocument(source, page, name)
  const document = selectedSketchDocument(pageScopedSource(source, page), page.children, name, pageId)
  document.pages[0].name = page.name
  return validateDocument(document)
}

const nodeTargetActions = new Set([
  'navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to',
  'scroll-to', 'set-visibility', 'media',
])

/** A page-scoped export owns only the active page's layers. Drop prototype
 * actions (including instance override interactions) and animation references
 * that would leave that page instead of failing or retaining cross-page links. */
function pageScopedSource(source: DesignDocument, page: Page): DesignDocument {
  const allowed = new Set<string>()
  const pending = [...page.children]
  while (pending.length) {
    const id = pending.pop()!
    if (allowed.has(id)) continue
    allowed.add(id)
    pending.push(...(source.nodes[id]?.children ?? []))
  }
  const clips = new Set((source.animations ?? []).filter(clip => clip.pageId === page.id).map(clip => clip.id))
  const available = (action: PrototypeAction) => {
    if (action.kind === 'play-animation' || action.kind === 'pause-animation' || action.kind === 'stop-animation')
      return !action.clipId || clips.has(action.clipId)
    if (nodeTargetActions.has(action.kind)) return !action.target || allowed.has(action.target)
    if (action.targetNodeId && !allowed.has(action.targetNodeId)) return false
    return true
  }
  const prune = (actions: PrototypeAction[]): PrototypeAction[] => actions.flatMap(action => {
    if (!available(action)) return []
    const next = cloneValue(action)
    const hadBranches = !!action.thenActions?.length || !!action.elseActions?.length ||
      !!action.elseIf?.some(branch => branch.actions.length > 0)
    if (next.thenActions) next.thenActions = prune(next.thenActions)
    if (next.elseIf) {
      const keptBranches = next.elseIf.flatMap(branch => {
        const kept = prune(branch.actions)
        return kept.length ? [{ ...branch, actions: kept }] : []
      })
      if (keptBranches.length) next.elseIf = keptBranches
      else delete next.elseIf
    }
    if (next.elseActions) next.elseActions = prune(next.elseActions)
    if (next.kind === 'if' && hadBranches && !next.thenActions?.length && !next.elseIf?.length && !next.elseActions?.length) return []
    return [next]
  })
  const pruneEvents = (events: readonly Interaction[]): Interaction[] => events.flatMap(event => {
    const actions = prune(event.actions)
    const endActions = event.endActions ? prune(event.endActions) : undefined
    if (!actions.length && !endActions?.length) return []
    const next = { ...cloneValue(event), actions }
    if (endActions?.length) next.endActions = endActions
    else delete next.endActions
    return [next]
  })

  let nextNodes: Record<string, DesignNode> | undefined
  for (const candidate of Object.values(source.nodes)) {
    const instance = candidate.instance
    const overrides = instance?.overrides
    if (!instance || !overrides) continue
    let nextOverrides: Record<string, Record<string, unknown>> | undefined
    const inPage = allowed.has(candidate.id)
    for (const [path, fields] of Object.entries(overrides)) {
      const events = normalizedClipboardOverrideInteractions(fields.prototypeInteractions)
      if (!events) continue
      const kept = inPage ? pruneEvents(events) : []
      if (inPage && JSON.stringify(kept) === JSON.stringify(events)) continue
      nextOverrides ??= { ...overrides }
      const nextFields = { ...fields }
      if (kept.length) {
        nextFields.prototypeInteractions = kept
        nextOverrides[path] = nextFields
      } else {
        delete nextFields.prototypeInteractions
        if (Object.keys(nextFields).length) nextOverrides[path] = nextFields
        else delete nextOverrides[path]
      }
    }
    if (nextOverrides) {
      nextNodes ??= { ...source.nodes }
      nextNodes[candidate.id] = { ...candidate, instance: { ...instance, overrides: nextOverrides } }
    }
  }

  const base = nextNodes ? { ...source, nodes: nextNodes } : source
  if (!base.prototype) return base
  const interactions: NonNullable<DesignDocument['prototype']>['interactions'] = {}
  for (const [id, events] of Object.entries(base.prototype.interactions)) {
    if (!allowed.has(id)) continue
    const kept = pruneEvents(events)
    if (kept.length) interactions[id] = kept
  }
  const startNode = base.prototype.startNode && allowed.has(base.prototype.startNode)
    ? base.prototype.startNode : undefined
  const flows = base.prototype.flows?.filter(flow => allowed.has(flow.startNode))
  if (!startNode && !flows?.length && !Object.keys(interactions).length) {
    const rest = { ...base }
    delete rest.prototype
    return rest
  }
  return {
    ...base,
    prototype: {
      ...(startNode ? { startNode } : {}),
      interactions,
      ...(flows?.length ? { flows: cloneValue(flows) } : {}),
    },
  }
}

function emptyPageDocument(source: DesignDocument, page: Page, name: string) {
  const document = blank(typeof name === 'string' ? filename(name) : 'design')
  document.schemaVersion = source.schemaVersion
  document.colorManagement = cloneValue(source.colorManagement)
  document.rasterProfile = source.rasterProfile
  const target = document.pages[0]
  target.name = page.name
  target.background = page.background
  if (page.guides?.length) target.guides = cloneValue(page.guides)
  const sourceSystem = source.designSystem
  if (page.variableModes && Object.keys(page.variableModes).length && sourceSystem) {
    const system = document.designSystem = emptySystem()
    retainSelectedPageCollections(system, sourceSystem, page.variableModes)
    target.variableModes = cloneValue(page.variableModes)
  }
  if (sourceSystem?.motionTextStyles && Object.keys(sourceSystem.motionTextStyles).length) {
    const system = document.designSystem ??= emptySystem()
    system.motionTextStyles = cloneValue(sourceSystem.motionTextStyles)
  }
  if (source.reviews?.length) {
    const reviews = source.reviews.flatMap(review => {
      if (review.nodeId || review.pageId !== page.id) return []
      return [{ ...cloneValue(review), pageId: target.id }]
    })
    if (reviews.length) {
      document.reviews = reviews
      if (sourceSystem?.annotationCategories?.length) {
        const used = new Set<string>()
        for (const review of reviews) {
          if (review.category && typeof review.category === 'object') used.add(review.category.id)
        }
        const categories = sourceSystem.annotationCategories.filter(category => used.has(category.id))
        if (categories.length) {
          const system = document.designSystem ??= emptySystem()
          system.annotationCategories = cloneValue(categories)
        }
      }
    }
  }
  return validateDocument(document)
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

function collectSourcePatternDependencies(source: DesignDocument, seedIds: readonly string[]): Set<string> {
  const included = new Set<string>()
  const addSubtree = (id: string) => {
    if (included.has(id)) return
    const n = source.nodes[id]
    if (!n) return
    included.add(id)
    for (const childId of n.children) addSubtree(childId)
    if (n.instance?.componentId) addSubtree(n.instance.componentId)
    if (n.instance?.slotContents) {
      for (const slotRoots of Object.values(n.instance.slotContents)) {
        for (const rootId of slotRoots) addSubtree(rootId)
      }
    }
  }
  const refs = new Set<string>()
  const scanPaints = (value: unknown) => {
    if (!Array.isArray(value)) return
    for (const paint of value) {
      if (paint && typeof paint === 'object' && (paint as { kind?: unknown }).kind === 'pattern' &&
          typeof (paint as { sourceNodeId?: unknown }).sourceNodeId === 'string') {
        refs.add((paint as { sourceNodeId: string }).sourceNodeId)
      }
    }
  }
  const scanStrokes = (value: unknown) => {
    if (!Array.isArray(value)) return
    for (const stroke of value) if (stroke && typeof stroke === 'object') scanPaints([(stroke as { paint?: unknown }).paint])
  }
  for (const id of seedIds) addSubtree(id)
  const scanned = new Set<string>()
  const styles = source.designSystem?.styles ?? {}
  for (;;) {
    let added = false
    for (const id of [...included]) {
      if (scanned.has(id)) continue
      scanned.add(id)
      const n = source.nodes[id]
      if (!n) continue
      scanPaints(n.fills); scanStrokes(n.strokes)
      for (const override of Object.values(n.instance?.overrides ?? {})) {
        scanPaints(override.fills); scanStrokes(override.strokes)
      }
      for (const styleId of Object.values(n.styleRefs ?? {})) {
        const style = styles[styleId]
        if (style?.kind === 'paint') scanPaints(style.value)
        if (style?.strokes) scanStrokes(style.strokes)
      }
    }
    for (const refId of refs) {
      if (!included.has(refId) && source.nodes[refId]) {
        addSubtree(refId)
        added = true
      }
    }
    if (!added) break
  }
  return refs
}

/** A hidden dependency changes the pattern pixels. Keep required sources on
 * a separate page, leaving the user-selected page's roots unchanged. */
function selectedWithPatternSources(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  const parents = allParents(source)
  const selectedAncestors = new Set<string>()
  const selectedSubtree = new Set<string>()
  const markSelectedSubtree = (id: string) => {
    if (selectedSubtree.has(id)) return
    const n = source.nodes[id]
    if (!n) return
    selectedSubtree.add(id)
    for (const childId of n.children) markSelectedSubtree(childId)
  }
  for (const root of nodeIds) {
    markSelectedSubtree(root)
    let cursor = parents.get(root)
    while (cursor && source.nodes[cursor] && !selectedAncestors.has(cursor)) {
      selectedAncestors.add(cursor); cursor = parents.get(cursor)
    }
  }
  const roots = new Set(nodeIds), dependencies = new Set<string>()
  const lifted: Record<string, DesignNode> = {}
  const addDependency = (id: string) => {
    const n = source.nodes[id]
    if (!n || selectedAncestors.has(id) || roots.has(id))
      throw new Error(exportMessage('patternSourceInvalid'))
    roots.add(id); dependencies.add(id)
    if (roots.size > 1000) throw new Error(exportMessage('patternSourceLimit'))
    const modes = effectiveVariableModesForNode(source, id, parents)
    const inherited = Object.fromEntries(Object.entries(modes).filter(([collection, mode]) =>
      Object.hasOwn(n.variableModes ?? {}, collection) || mode !== source.designSystem?.activeModes?.[collection]))
    if (Object.keys(inherited).length) lifted[id] = { ...n, variableModes: inherited }
  }
  for (const refId of collectSourcePatternDependencies(source, nodeIds)) {
    if (!selectedSubtree.has(refId) && !roots.has(refId)) addDependency(refId)
  }
  const initialSource = Object.keys(lifted).length ? { ...source, nodes: { ...source.nodes, ...lifted } } : source
  let result = selectedLayerDocument(initialSource, [...roots], name, pageId)
  for (;;) {
    const missing = [...patternSourceRefs(result.document)].filter(id => !result.document.nodes[id])
    if (!missing.length) break
    for (const id of missing) addDependency(id)
    result = selectedLayerDocument(Object.keys(lifted).length ? { ...source, nodes: { ...source.nodes, ...lifted } } : source, [...roots], name, result.sourcePage?.id)
  }
  const originalRoots = new Set(result.document.pages[0].children.filter(id => !dependencies.has(id)))
  const originalNodes = new Set<string>()
  const markOriginal = (id: string) => {
    if (originalNodes.has(id)) return
    const n = result.document.nodes[id]
    if (!n) return
    originalNodes.add(id)
    for (const childId of n.children) markOriginal(childId)
  }
  for (const rootId of originalRoots) markOriginal(rootId)
  if (dependencies.size) {
    const page = result.document.pages[0]
    if (!originalRoots.size) throw new Error(exportMessage('patternSourceReplaceRoot'))
    const extraRoots = page.children.filter(id => !originalRoots.has(id))
    page.children = page.children.filter(id => originalRoots.has(id))
    if (extraRoots.length) result.document.pages.push({ id: uid(), name: 'Pattern sources', children: extraRoots, background: '#f5f5f5' })
  }
  return { ...result, originalNodes }
}

function selectionWorldBoxes(source: DesignDocument, pageId: string, rootIds: readonly string[]): Bounds[] {
  const byId = new Map(scene(source, pageId).map(entry => [entry.id, entry.bounds]))
  const parents = allParents(source)
  const boxes: Bounds[] = []
  for (const id of rootIds) {
    const fromScene = byId.get(id)
    if (fromScene) {
      boxes.push(fromScene)
      continue
    }
    const n = source.nodes[id]
    if (!n) continue
    const m = worldMatrix(source, id, parents)
    boxes.push(pointBounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(p => apply(m, p))))
  }
  return boxes
}

const pointInBounds = (p: { x: number; y: number }, box: Bounds) =>
  p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height

function projectFigDocument(
  source: DesignDocument,
  nodeIds: string[],
  name: string,
  pageId: string | undefined,
  includeAllPageReviews: boolean,
) {
  const { document, remappedSources, originalNodes, sourcePage } = selectedWithPatternSources(source, nodeIds, name, pageId)
  const page = document.pages[0]
  if (sourcePage) {
    if (sourcePage.guides?.length) page.guides = cloneValue(sourcePage.guides)
    if (sourcePage.variableModes && Object.keys(sourcePage.variableModes).length) page.variableModes = cloneValue(sourcePage.variableModes)
  }
  let retainedReviews: DesignDocument['reviews']
  if (source.reviews?.length) {
    const selectedBoxes = !includeAllPageReviews && sourcePage
      ? selectionWorldBoxes(source, sourcePage.id, page.children)
      : undefined
    const reviews = source.reviews.flatMap(review => {
      if (review.nodeId) return originalNodes.has(review.nodeId) ? [{ ...cloneValue(review), pageId: page.id }] : []
      if (!sourcePage || review.pageId !== sourcePage.id) return []
      if (!includeAllPageReviews && !selectedBoxes?.some(box => pointInBounds(review.position, box))) return []
      return [{ ...cloneValue(review), pageId: page.id }]
    })
    if (reviews.length) retainedReviews = document.reviews = reviews
  }
  const sourceSystem = source.designSystem
  if (sourceSystem) {
    const system = document.designSystem ??= emptySystem()
    if (sourceSystem.annotationCategories?.length && retainedReviews?.length) {
      const used = new Set<string>()
      for (const review of retainedReviews) {
        if (review.category && typeof review.category === 'object') used.add(review.category.id)
      }
      const categories = sourceSystem.annotationCategories.filter(category => used.has(category.id))
      if (categories.length) system.annotationCategories = cloneValue(categories)
    }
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
    if (containers?.figDocument && typeof containers.figDocument === 'object' && !Array.isArray(containers.figDocument)) {
      const receipt = containers.figDocument as Record<string, unknown>
      const scoped: Record<string, unknown> = {}
      if (typeof receipt.source === 'string') scoped.source = receipt.source
      if (typeof receipt.colorProfile === 'string') scoped.colorProfile = receipt.colorProfile
      if (sourcePage && Array.isArray(receipt.internalPages) && receipt.internalPages.includes(sourcePage.id)) {
        scoped.internalPages = [page.id]
      }
      if (Object.keys(scoped).length) {
        const target = (system.sketchContainers ??= {})
        target.figDocument = scoped
      }
    }
  }
  return validateDocument(document)
}

/** Selected layers for a native .fig copy: keep every FIG source receipt,
 * text layout, annotation/comment and page-owned FIG setting instead of the
 * Sketch-only binding whitelist. */
export function selectedFigDocument(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  return projectFigDocument(source, nodeIds, name, pageId, false)
}

/** Selected layers for a lossless .fd copy. */
export function selectedFdDocument(source: DesignDocument, nodeIds: string[], name: string, pageId?: string) {
  return projectFigDocument(source, nodeIds, name, pageId, false)
}

/** One page for a lossless .fd copy. */
export function pageFdDocument(source: DesignDocument, pageId: string, name: string) {
  const page = source.pages.find(candidate => candidate.id === pageId)
  if (!page) throw new Error(exportMessage('pageMissing'))
  if (!page.children.length) return emptyPageDocument(source, page, name)
  const document = projectFigDocument(pageScopedSource(source, page), page.children, name, pageId, true)
  document.pages[0].name = page.name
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
      if (!c) throw new Error(exportMessage('missingPageCollection'))
      if (c.extendsCollectionId) addCollection(c.extendsCollectionId)
      for (const [variable, modes] of Object.entries(c.overrides ?? {}))
        if (variables.has(variable)) for (const value of Object.values(modes)) alias(value)
    }
    for (const id of pendingVars) {
      pendingVars.delete(id)
      const v = system.variables[id] ?? source.variables[id]
      if (!v) throw new Error(exportMessage('missingVariableAlias'))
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
  const sourceSystem = source.designSystem
  if (sourcePage) {
    document.pages[0].background = sourcePage.background
    if (sourcePage.guides?.length) document.pages[0].guides = cloneValue(sourcePage.guides)
    if (sourcePage.variableModes && Object.keys(sourcePage.variableModes).length && sourceSystem) {
      const system = document.designSystem ??= emptySystem()
      retainSelectedPageCollections(system, sourceSystem, sourcePage.variableModes)
      document.pages[0].variableModes = cloneValue(sourcePage.variableModes)
    }
  }
  if (sourceSystem?.motionTextStyles && Object.keys(sourceSystem.motionTextStyles).length) {
    const system = document.designSystem ??= emptySystem()
    system.motionTextStyles = cloneValue(sourceSystem.motionTextStyles)
  }
  if (!sourceSystem) return { document: validateDocument(document), remappedSources, sourcePage }
  if (document.designSystem?.sketchContainers) {
    const containers = document.designSystem.sketchContainers
    delete containers.nodeMetadata
    delete containers.textSourceLayouts
    if (!Object.keys(containers).length) delete document.designSystem.sketchContainers
  }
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
