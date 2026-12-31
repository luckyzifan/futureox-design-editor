import { executeDesignSystemOperation } from '../automation/design-system'
import {
  collectionInheritanceChain,
  componentLibraryOwners,
  effectiveNodeVariableModes,
  type DesignSystem,
  type VariableValue,
} from '../design-system'
import { produceDocumentDraft } from '../document-patch'
import { isProtectedPage, pageDivider } from '../fig-document'
import { allParents } from '../geometry'
import { defaultSizing, defaultTextStyle, LAYOUT_GAP_LIMIT, supportsIndividualStrokes, type DesignDocument, type DesignNode, type Paint, type TextStyle } from '../model'
import { createProtectedNodeScope, protectedNodeReason, type ProtectedNodeScope } from '../protected-node'
import { bindingKindsForProperty, NUMBER_BINDING_PATHS, variableVisibleForBinding, type Variable } from '../variable-editing'
import { lintDesignDocument, parseCssColorUnclamped } from './design-linter'

export const MAX_CHECK_LAYERS = 25_000
export const designCheckCategories = ['colors', 'dimensions', 'typography', 'components'] as const
export type DesignCheckCategory = typeof designCheckCategories[number]

export type DesignCheckChoice = {
  id: string
  name: string
  value: number | string
  exact: boolean
}
type RankedChoice = DesignCheckChoice & { distance: number }
type NumberBucket = { value: number; entries: { id: string; name: string }[] }
type LibraryFinding = 'excluded-library' | 'missing-library' | 'detached-component'
export type DesignCheckRow = {
  id: number
  category: DesignCheckCategory
  kind: 'variable' | 'style' | 'component' | 'contrast'
  field: string
  current: number | string
  reason?: LibraryFinding
  nodeIds: string[]
  choices: readonly DesignCheckChoice[]
  editable: boolean
}
export type DesignCheckOptions = {
  pageId: string
  nodeIds: readonly string[]
  libraries: ReadonlySet<string>
  contrast: 'AA' | 'AAA' | null
}
export type DesignCheckReport =
  | { status: 'ok'; rows: Record<DesignCheckCategory, DesignCheckRow[]>; scanned: number; contrastTruncated: boolean }
  | { status: 'too-many-layers' | 'invalid-selection' }

const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1
const choiceLimit = 5
const typographyPath = (path: string) => path === 'fontSize' || path.startsWith('textStyle.')
const libraryNamespace = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const defaultTypography = defaultTextStyle()
const defaultSizeLimits = defaultSizing()

function numberBound(values: readonly NumberBucket[], target: number, includeEqual = false) {
  let lo = 0, hi = values.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (values[mid].value < target || (includeEqual && values[mid].value === target)) lo = mid + 1
    else hi = mid
  }
  return lo
}

function closestNumbers(values: readonly NumberBucket[], current: number, min: number, max: number) {
  const start = numberBound(values, min), end = numberBound(values, max, true)
  const split = numberBound(values, current)
  let left = Math.min(end, split) - 1, right = Math.max(start, split)
  const candidates: RankedChoice[] = []
  const append = ({ value, entries }: NumberBucket, distance: number) => {
    for (const entry of entries) candidates.push({ ...entry, value, distance, exact: distance < 1e-7 })
  }
  while (candidates.length < choiceLimit && (left >= start || right < end)) {
    const lower = left >= start ? current - values[left].value : Infinity
    const upper = right < end ? values[right].value - current : Infinity
    // Keep both equally close buckets until name and usage have broken ties.
    if (lower <= upper) append(values[left--], lower)
    if (upper <= lower) append(values[right++], upper)
  }
  return candidates
}

function libraryForResource(system: DesignSystem, id: string): string | undefined {
  const slash = id.indexOf('/')
  if (slash < 0) return
  const namespace = id.slice(0, slash)
  if (Object.hasOwn(system.libraries, namespace) || libraryNamespace.test(namespace)) return namespace
}

function libraryFinding(system: DesignSystem, selected: ReadonlySet<string>, id?: string): LibraryFinding | undefined {
  if (!id) return
  if (!Object.hasOwn(system.libraries, id)) return 'missing-library'
  if (!selected.has(id)) return 'excluded-library'
}

function paintCategory(path: string): DesignCheckCategory {
  if (path.endsWith('.color')) return 'colors'
  return typographyPath(path) ? 'typography' : 'dimensions'
}

function effectiveFills(node: DesignNode, system?: DesignSystem): readonly Paint[] {
  const styleId = node.styleRefs?.fills
  if (styleId && system) {
    const style = system.styles[styleId]
    if (style?.kind === 'paint' && Array.isArray(style.value)) return style.value as Paint[]
  }
  return node.fills
}

type NumericField = { path: string; value: number; min: number; max: number }
function numericFields(node: DesignNode, system?: DesignSystem): NumericField[] {
  const paths: NumericField[] = []
  const add = (path: string, value: number | undefined, min: number, max = 1e7) => {
    if (value !== undefined && Number.isFinite(value)) paths.push({ path, value, min, max })
  }
  const hasBinding = (path: string) => Boolean(node.bindings && Object.hasOwn(node.bindings, path))
  const typography = node.textStyle ?? defaultTypography
  const activeLayout = node.layout && node.layout.mode !== 'none' ? node.layout : undefined
  for (const path of NUMBER_BINDING_PATHS) {
    if (typographyPath(path) && node.kind !== 'text') continue
    switch (path) {
      case 'width': case 'height': {
        const axisSizing = node.sizing?.[path]
        if (axisSizing === 'hug' || axisSizing === 'fill' || axisSizing === 'relative') break
        add(path, node[path], Number.MIN_VALUE)
        break
      }
      case 'opacity': add(path, node.opacity, 0, 1); break
      case 'fontSize': add(path, node.fontSize, 1, 4096); break
      case 'cornerRadius': {
        const radius = node.cornerRadius ?? 0
        if (!node.network && (node.kind === 'polygon' || node.kind === 'star') && (radius > 0 || hasBinding(path))) {
          add(path, radius, 0)
        }
        break
      }
      case 'layout.gap':
        if (activeLayout) add(path, activeLayout.gap, -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT)
        break
      case 'layout.lineGap':
        if (activeLayout && (activeLayout.wrap || activeLayout.mode === 'grid' || hasBinding(path))) {
          add(path, activeLayout.lineGap, -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT)
        }
        break
      case 'textStyle.weight': add(path, typography.weight, 1, 1000); break
      case 'textStyle.lineHeight':
        if (!typography.lineHeightAuto || hasBinding(path)) {
          add(path, typography.lineHeightPixels ?? typography.lineHeight, .1, 40960)
        }
        break
      case 'textStyle.letterSpacing':
        if (typography.letterSpacing !== 0 || hasBinding(path)) add(path, typography.letterSpacing, -1000, 1000)
        break
      case 'textStyle.paragraphSpacing': {
        const spacing = typography.paragraphSpacing ?? 0
        if (spacing > 0 || hasBinding(path)) add(path, spacing, 0, 10000)
        break
      }
      case 'textStyle.paragraphIndent': {
        const indent = typography.paragraphIndent ?? 0
        if (indent !== 0 || hasBinding(path)) add(path, indent, -10000, 10000)
        break
      }
      case 'sizing.minWidth':
        if (node.sizing?.minWidth !== undefined && (node.sizing.minWidth > defaultSizeLimits.minWidth || hasBinding(path))) {
          add(path, node.sizing.minWidth, .01, node.sizing.maxWidth)
        }
        break
      case 'sizing.minHeight':
        if (node.sizing?.minHeight !== undefined && (node.sizing.minHeight > defaultSizeLimits.minHeight || hasBinding(path))) {
          add(path, node.sizing.minHeight, .01, node.sizing.maxHeight)
        }
        break
      case 'sizing.maxWidth':
        if (node.sizing?.maxWidth !== undefined && (node.sizing.maxWidth < defaultSizeLimits.maxWidth || hasBinding(path))) {
          add(path, node.sizing.maxWidth, node.sizing.minWidth ?? .01)
        }
        break
      case 'sizing.maxHeight':
        if (node.sizing?.maxHeight !== undefined && (node.sizing.maxHeight < defaultSizeLimits.maxHeight || hasBinding(path))) {
          add(path, node.sizing.maxHeight, node.sizing.minHeight ?? .01)
        }
        break
    }
  }
  activeLayout?.padding.forEach((value, i) => add(`layout.padding.${i}`, value, 0, 1e5))
  if (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section')
    node.radii.forEach((value, i) => {
      const path = `radii.${i}`
      if (value > 0 || hasBinding(path)) add(path, value, 0)
    })
  effectiveFills(node, system).forEach((paint, i) => {
    const path = `fills.${i}.opacity`
    if (paint.visible && (!node.styleRefs?.fills || hasBinding(path))) add(path, paint.opacity, 0, 1)
  })
  node.strokes.forEach((stroke, i) => {
    const path = `strokes.${i}.width`
    if (stroke.visible && (!node.styleRefs?.strokes || hasBinding(path))) add(path, stroke.width, 0, 10000)
  })
  node.strokeWeights?.forEach((value, i) => {
    const path = `strokeWeights.${i}`
    if (value > 0 || hasBinding(path)) add(path, value, 0, 10000)
  })
  return paths
}

function numericSuggestionTolerance(field: string, current: number): number | undefined {
  if (field.startsWith('sizing.')) return undefined
  if (field === 'textStyle.weight') return current === defaultTypography.weight ? 1e-7 : 50
  if (field === 'width' || field === 'height') return Math.max(4, Math.abs(current) * 0.05)
  if (field === 'opacity' || field.endsWith('.opacity')) return 0.1
  if (field === 'fontSize' || field === 'textStyle.lineHeight') return Math.max(2, Math.abs(current) * 0.15)
  if (field === 'textStyle.letterSpacing') return current === 0 ? 1e-7 : Math.max(0.5, Math.abs(current) * 0.25)
  if (field.startsWith('layout.')) return current === 0 ? 1e-7 : Math.max(2, Math.abs(current) * 0.2)
  return current === 0 ? 1e-7 : Math.max(2, Math.abs(current) * 0.25)
}

function colorValue(value: string) {
  return parseCssColorUnclamped(value) ?? undefined
}

function colorDistance(a: string, b: string) {
  if (a === b) return 0
  const left = colorValue(a), right = colorValue(b)
  if (!left || !right) return Infinity
  return (left.r - right.r) ** 2 * .2126 + (left.g - right.g) ** 2 * .7152 +
    (left.b - right.b) ** 2 * .0722 + ((left.a - right.a) * 255) ** 2
}

function correctScope(variable: Variable, path: string, node: DesignNode) {
  if (!variableVisibleForBinding(variable, path.startsWith('layout.padding.') ? 'layout.gap' : path, node.kind)) return false
  if (!path.startsWith('fills.') || !path.endsWith('.color') || !variable.scopes) return true
  const scope = node.kind === 'text' ? 'TEXT_FILL' :
    node.kind === 'frame' || node.kind === 'section' ? 'FRAME_FILL' : 'SHAPE_FILL'
  return variable.scopes.some(value => value === scope || value === 'ALL_FILLS' || value === 'ALL_SCOPES')
}

function textStyleValue(value: unknown): TextStyle & { fontSize?: number } {
  const style = { ...defaultTypography, ...value as Partial<TextStyle & { fontSize?: number }> }
  if (typeof style.fontSize !== 'number' || style.fontSize < 1 || style.fontSize > 4096 || !Number.isFinite(style.fontSize))
    delete style.fontSize
  return style
}

function usageOf(nodes: DesignDocument['nodes']): Map<string, number> {
  const usage = new Map<string, number>()
  for (const node of Object.values(nodes)) {
    if (node.instanceOrigin) continue
    for (const id of [...Object.values(node.bindings ?? {}), ...Object.values(node.styleRefs ?? {})])
      usage.set(id, (usage.get(id) ?? 0) + 1)
  }
  return usage
}

function reviewNodes(doc: DesignDocument, { pageId, nodeIds }: DesignCheckOptions, parents: ReturnType<typeof allParents>) {
  const page = doc.pages.find(value => value.id === pageId)
  if (!page || isProtectedPage(doc, page.id) || pageDivider(page)) return 'invalid-selection' as const
  if (nodeIds.length > MAX_CHECK_LAYERS) return 'too-many-layers' as const
  // Cache the page reached by overlapping selection paths and visit each
  // descendant once, including those under a selected frame or section.
  const owners = new Map<string, string>()
  for (const id of nodeIds) {
    if (!Object.hasOwn(doc.nodes, id)) return 'invalid-selection' as const
    const chain: string[] = []
    const visited = new Set<string>()
    let at: string | undefined = id
    while (at && Object.hasOwn(doc.nodes, at) && !owners.has(at)) {
      if (visited.has(at)) return 'invalid-selection' as const
      visited.add(at)
      chain.push(at)
      at = parents.get(at)
    }
    const owner = at ? (owners.get(at) ?? at) : undefined
    if (owner !== pageId) return 'invalid-selection' as const
    chain.forEach(value => owners.set(value, owner))
  }
  const stack = [...(nodeIds.length ? nodeIds : page.children)].reverse()
  const seen = new Set<string>()
  const nodes: DesignNode[] = []
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    const node = doc.nodes[id]
    if (!node) return 'invalid-selection' as const
    seen.add(id)
    if (seen.size > MAX_CHECK_LAYERS) return 'too-many-layers' as const
    nodes.push(node)
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
  }
  return nodes
}

type ModeScope = {
  readonly parent?: ModeScope
  readonly selections: Record<string, string>
}

function pushModes(parent: ModeScope, selections?: Record<string, string>): ModeScope {
  return selections && Object.keys(selections).length ? { parent, selections } : parent
}

function modeInScope(scope: ModeScope, collectionId: string): string | undefined {
  for (let current: ModeScope | undefined = scope; current; current = current.parent) {
    if (Object.hasOwn(current.selections, collectionId)) return current.selections[collectionId]
  }
  return undefined
}

function uniqueExtendingInSelections(
  system: DesignSystem,
  baseCollectionId: string,
  selections: Record<string, string>,
): string | undefined {
  const baseSelected = Object.hasOwn(selections, baseCollectionId)
  const candidates: Array<{ id: string; chain: string[] }> = []
  for (const cid of Object.keys(selections)) {
    if (cid === baseCollectionId || !Object.hasOwn(system.collections, cid)) continue
    const collection = system.collections[cid]
    if (!collection.extendsCollectionId) continue
    // Document activeModes always contains the base collection. Only an
    // explicit non-default extended document mode takes precedence there,
    // while a scoped page/layer selection (base absent) always applies.
    if (baseSelected && selections[cid] === collection.defaultMode) continue
    try {
      const chain = collectionInheritanceChain(system, cid)
      if (chain.includes(baseCollectionId)) candidates.push({ id: cid, chain })
    } catch {
      return undefined
    }
  }
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0].id
  candidates.sort((a, b) => b.chain.length - a.chain.length)
  const deepest = candidates[0]
  const deepestSet = new Set(deepest.chain)
  return candidates.slice(1).every(other => deepestSet.has(other.id)) ? deepest.id : undefined
}

function extendingCollectionInScope(
  system: DesignSystem,
  baseCollectionId: string,
  scope: ModeScope,
): string | undefined {
  for (let current: ModeScope | undefined = scope; current; current = current.parent) {
    const child = uniqueExtendingInSelections(system, baseCollectionId, current.selections)
    if (child) return child
    if (Object.hasOwn(current.selections, baseCollectionId)) return undefined
  }
  return undefined
}

function resolveScopedVariableValue(
  system: DesignSystem,
  id: string,
  scope: ModeScope,
): string | number | boolean {
  const seen = new Set<string>()
  let currentId = id
  let activeCollectionHint: string | undefined
  for (;;) {
    if (seen.has(currentId) || seen.size >= 64) throw new Error('变量别名循环或超过 64 层')
    seen.add(currentId)
    const variable = system.variables[currentId]
    if (!variable || !Object.hasOwn(system.collections, variable.collection)) {
      throw new Error('变量或集合不存在')
    }
    let resolveCol = variable.collection
    let chain: string[] | undefined
    if (activeCollectionHint !== undefined) {
      const hintChain = collectionInheritanceChain(system, activeCollectionHint)
      if (hintChain.includes(variable.collection)) {
        resolveCol = activeCollectionHint
        chain = hintChain
      } else {
        resolveCol = extendingCollectionInScope(system, variable.collection, scope) ?? variable.collection
      }
    } else {
      resolveCol = extendingCollectionInScope(system, variable.collection, scope) ?? variable.collection
    }
    const startCol = system.collections[resolveCol]
    if (!startCol) throw new Error('变量或集合不存在')
    const requestedMode = modeInScope(scope, resolveCol) ?? startCol.defaultMode
    chain ??= collectionInheritanceChain(system, resolveCol)
    let raw: VariableValue | undefined
    for (let step = 0; step < chain.length; step++) {
      const cid = chain[step]
      const col = system.collections[cid]
      const mode = step === 0
        ? requestedMode
        : col.modes.includes(requestedMode) ? requestedMode : col.defaultMode
      const overrideVal = col.overrides?.[currentId]?.[mode]
      if (overrideVal !== undefined) {
        raw = overrideVal
        break
      }
      if (variable.collection === cid) {
        raw = variable.values[mode]
        break
      }
    }
    if (raw === undefined) throw new Error('变量缺少模式值')
    if (typeof raw !== 'object') return raw
    if (!raw || !('alias' in raw) || typeof raw.alias !== 'string') throw new Error('变量值格式无效')
    const target = system.variables[raw.alias]
    if (!target) throw new Error('变量别名目标不存在')
    if (target.kind !== variable.kind) throw new Error('变量别名类型不匹配')
    activeCollectionHint = resolveCol
    currentId = raw.alias
  }
}

function componentSetModesFor(
  doc: DesignDocument,
  templateId: string,
  parents: ReturnType<typeof allParents>,
): Record<string, string> | undefined {
  let current = parents.get(templateId)
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    seen.add(current)
    const parent = doc.nodes[current]
    if (!parent) return undefined
    if (parent.componentSet) return parent.variableModes
    if (parent.kind !== 'section' || parent.component || parent.instance) return undefined
    current = parents.get(parent.id)
  }
  return undefined
}

type NodeContext = { modes: ModeScope; visible: boolean; unlocked: boolean; editable: boolean }
function contextForNodes(
  doc: DesignDocument,
  parents: ReturnType<typeof allParents>,
  protectedScope: ProtectedNodeScope = createProtectedNodeScope(doc, parents),
) {
  const baseScope: ModeScope = { selections: doc.designSystem?.activeModes ?? {} }
  const base: NodeContext = { modes: baseScope, visible: true, unlocked: true, editable: true }
  const pageBases = new Map<string, NodeContext>()
  for (const page of doc.pages) {
    const pageEditable = !protectedScope.protectedPages.has(page.id) && !pageDivider(page)
    const modes = pushModes(baseScope, page.variableModes)
    if (!pageEditable || modes !== baseScope) {
      pageBases.set(page.id, { modes, visible: true, unlocked: pageEditable, editable: pageEditable })
    }
  }
  const slotRoots = new Set<string>()
  for (const candidate of Object.values(doc.nodes)) {
    const slots = candidate.instance?.slotContents
    if (!slots) continue
    for (const roots of Object.values(slots)) {
      for (const rootId of roots) {
        const rootNode = doc.nodes[rootId]
        if (!rootNode || rootNode.instanceOrigin) continue
        const parent = parents.get(rootId)
        if (parent === candidate.id || (parent && doc.nodes[parent]?.instanceOrigin?.owner === candidate.id)) {
          slotRoots.add(rootId)
        }
      }
    }
  }
  const contexts = new Map<string, NodeContext>()
  return (node: DesignNode): NodeContext => {
    const chain: DesignNode[] = []
    const seen = new Set<string>()
    let at: DesignNode | undefined = node
    let parentId: string | undefined
    while (at && !contexts.has(at.id)) {
      if (seen.has(at.id)) {
        return { modes: baseScope, visible: false, unlocked: false, editable: false }
      }
      seen.add(at.id)
      chain.push(at)
      parentId = parents.get(at.id)
      at = parentId ? doc.nodes[parentId] : undefined
    }
    const cachedContext = at ? contexts.get(at.id) : undefined
    const pageBase = parentId ? pageBases.get(parentId) : undefined
    let context = cachedContext ?? pageBase ?? base
    for (let i = chain.length - 1; i >= 0; i--) {
      const item = chain[i]
      const replacesModes = Boolean(
        item.instance && !item.instanceOrigin &&
        Object.hasOwn(item.instance.overrides.$root ?? {}, 'variableModes'),
      )
      let nextModes = context.modes
      if (item.instance && !item.instanceOrigin && !replacesModes) {
        const template = doc.nodes[item.instance.componentId]
        if (template) {
          nextModes = pushModes(nextModes, componentSetModesFor(doc, template.id, parents))
          nextModes = pushModes(nextModes, template.variableModes)
        }
      }
      nextModes = pushModes(nextModes, effectiveNodeVariableModes(item))
      const itemProtected = protectedScope.libraryOwned?.has(item.id) ?? false
      const unlocked = context.unlocked && !item.locked && !itemProtected
      const editableBase = slotRoots.has(item.id) ? unlocked : (context.editable && unlocked)
      context = {
        modes: nextModes,
        visible: context.visible && item.visible,
        unlocked,
        editable: editableBase && !item.instance && !item.instanceOrigin,
      }
      contexts.set(item.id, context)
    }
    return context
  }
}

export function checkDesigns(doc: DesignDocument, options: DesignCheckOptions): DesignCheckReport {
  const parents = allParents(doc)
  const nodes = reviewNodes(doc, options, parents)
  if (typeof nodes === 'string') return { status: nodes }
  const rows: Record<DesignCheckCategory, DesignCheckRow[]> = { colors: [], dimensions: [], typography: [], components: [] }
  const contextFor = contextForNodes(doc, parents)
  const groups = new Map<string, DesignCheckRow>()
  let nextId = 0
  function record(node: DesignNode, row: Omit<DesignCheckRow, 'id' | 'nodeIds'>) {
    const key = JSON.stringify([row.category, row.kind, row.field, row.current, row.reason, row.editable,
      row.choices.map(option => [option.id, option.value, option.exact])])
    const group = groups.get(key)
    if (group) group.nodeIds.push(node.id)
    else {
      const finding = { ...row, id: nextId++, nodeIds: [node.id] }
      rows[row.category].push(finding)
      groups.set(key, finding)
    }
  }
  let contrastTruncated = false
  if (options.contrast) {
    const result = lintDesignDocument(doc, { pageId: options.pageId, nodeIds: options.nodeIds,
      rules: ['wcag-contrast'], contrast: options.contrast })
    contrastTruncated = result.truncated
    for (const item of result.findings) record(doc.nodes[item.nodeId], { category: 'colors',
      kind: 'contrast', field: 'Contrast', current: item.message, choices: [], editable: false })
  }
  const system = doc.designSystem
  if (!system) return { status: 'ok', rows, scanned: nodes.length, contrastTruncated }
  const activeSystem: DesignSystem = system
  const allowed = (id: string) => !libraryFinding(activeSystem, options.libraries, libraryForResource(activeSystem, id))
  const variableEntries = Object.entries(activeSystem.variables).filter(([id, variable]) =>
    (variable.kind === 'number' || variable.kind === 'color') && allowed(id))
  const textStyles = Object.entries(activeSystem.styles).filter(([id, style]) => style.kind === 'text' && allowed(id))
  const usage = usageOf(doc.nodes), libraries = componentLibraryOwners(activeSystem)
  const localModes = new WeakMap<ModeScope, Map<string, string | number | boolean | undefined>>()
  const cached = new WeakMap<ModeScope, Map<string, DesignCheckChoice[]>>()
  const numberIndexes = new WeakMap<ModeScope, Map<string, NumberBucket[]>>()
  const styleChoices = new Map<string, DesignCheckChoice[]>()
  const detached = activeSystem.sketchContainers?.detachedLibraryComponents as Record<string, string> | undefined
  function rank(candidates: RankedChoice[], field: string) {
    const name = field.split('.').at(-1)!.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(' ')
    const named = (candidate: DesignCheckChoice) => name.every(word => candidate.name.toLowerCase().includes(word)) ? 1 : 0
    return candidates.sort((a, b) => a.distance - b.distance || named(b) - named(a) ||
      (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) || compare(a.name, b.name) || compare(a.id, b.id)).slice(0, choiceLimit)
  }
  function valueFor(id: string, modes: ModeScope): string | number | boolean | undefined {
    let values = localModes.get(modes)
    if (!values) { values = new Map(); localModes.set(modes, values) }
    if (!values.has(id)) {
      try {
        values.set(id, resolveScopedVariableValue(activeSystem, id, modes))
      } catch (error) {
        void error
        values.set(id, undefined)
      }
    }
    return values.get(id)
  }
  function numericIndex(field: string, node: DesignNode, modes: ModeScope, explicitFontWeightOnly = false) {
    let indexes = numberIndexes.get(modes)
    if (!indexes) { indexes = new Map(); numberIndexes.set(modes, indexes) }
    const cacheKey = `${field}\0${node.kind}\0${explicitFontWeightOnly ? 1 : 0}`
    const cachedIndex = indexes.get(cacheKey)
    if (cachedIndex) return cachedIndex
    const buckets = new Map<number, RankedChoice[]>()
    for (const [id, variable] of variableEntries) {
      if (variable.kind !== 'number' || !correctScope(variable, field, node)) continue
      if (explicitFontWeightOnly && !variable.scopes?.includes('FONT_WEIGHT')) continue
      const value = valueFor(id, modes)
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const candidate = { id, name: variable.name, value, distance: 0, exact: true }
      const entries = buckets.get(value)
      if (entries) entries.push(candidate)
      else buckets.set(value, [candidate])
    }
    const result = [...buckets].sort(([a], [b]) => a - b)
      .map(([value, entries]) => ({ value, entries: rank(entries, field).map(({id, name}) => ({ id, name })) }))
    indexes.set(cacheKey, result)
    return result
  }
  for (const node of nodes) {
    const context = contextFor(node)
    if (!context.visible) continue
    const { modes, editable } = context
    if (node.instance || (!node.component && typeof detached?.[node.id] === 'string')) {
      const source = node.instance && doc.nodes[node.instance.componentId]
      const library = source ? libraries.get(source.id) : detached?.[node.id]
      const reason = node.instance ? libraryFinding(system, options.libraries, library) : 'detached-component'
      if (reason) record(node, { category: 'components', kind: 'component', field: 'Source',
        current: library && Object.hasOwn(system.libraries, library) ? system.libraries[library].name : reason,
        reason, choices: [], editable: false })
    }
    if (node.kind === 'slice') continue
    let choicesByField = cached.get(modes)
    if (!choicesByField) { choicesByField = new Map(); cached.set(modes, choicesByField) }
    const addVariable = (field: string, current: number | string, min?: number, max?: number) => {
      const linked = node.bindings?.[field]
      const reason = linked ? libraryFinding(system, options.libraries, libraryForResource(system, linked)) : undefined
      if (linked && !reason) return
      const lineHeight = field === 'textStyle.lineHeight' ? (node.textStyle ?? defaultTypography) : undefined
      const explicitFontWeightOnly = !reason && field === 'textStyle.weight' && current === defaultTypography.weight
      const key = JSON.stringify([field, current, min, max, typeof current === 'string' ? node.kind : null,
        lineHeight ? node.fontSize : null, lineHeight?.lineHeightPixels ?? null, Boolean(reason), explicitFontWeightOnly])
      let choices = choicesByField.get(key)
      if (!choices) {
        const indexed = typeof current === 'number' && !lineHeight
        const candidates = indexed ? closestNumbers(numericIndex(field, node, modes, explicitFontWeightOnly), current, min ?? -Infinity, max ?? Infinity) : []
        if (!indexed) for (const [id, variable] of variableEntries) {
          if (!correctScope(variable, field, node)) continue
          const value = valueFor(id, modes)
          if (value === undefined || typeof value === 'boolean') continue
          let distance = Infinity
          if (typeof current === 'number' && typeof value === 'number' && value >= (min ?? -Infinity) && value <= (max ?? Infinity)) {
            if (lineHeight) {
              const pixels = lineHeight.lineHeightPixels !== undefined || variable.scopes?.includes('LINE_HEIGHT') || value > 10
              distance = Math.abs((pixels ? value : value * node.fontSize) - (lineHeight.lineHeightPixels ?? current * node.fontSize))
            } else distance = Math.abs(value - current)
          }
          if (typeof current === 'string' && typeof value === 'string') distance = colorDistance(current, value)
          if (Number.isFinite(distance)) candidates.push({ id, name: variable.name, distance, value, exact: distance < 1e-7 })
        }
        const tolerance = !reason && typeof current === 'number'
          ? numericSuggestionTolerance(field, lineHeight ? (lineHeight.lineHeightPixels ?? current * node.fontSize) : current)
          : undefined
        const admissible = tolerance === undefined
          ? candidates
          : candidates.filter(candidate => candidate.distance <= tolerance)
        choices = rank(admissible, field)
        choicesByField.set(key, choices)
      }
      if (reason || choices.length) record(node, { category: paintCategory(field), kind: 'variable',
        field, current, reason, choices, editable })
    }
    for (const { path, value, min, max } of numericFields(node, system)) addVariable(path, value, min, max)
    effectiveFills(node, system).forEach((paint, i) => {
      const path = `fills.${i}.color`
      if (paint.visible && paint.kind === 'solid' && (!node.styleRefs?.fills || node.bindings?.[path])) addVariable(path, paint.color)
    })
    node.strokes.forEach((stroke, i) => {
      const path = `strokes.${i}.paint.color`
      if (stroke.visible && stroke.paint.visible && stroke.paint.kind === 'solid' && (!node.styleRefs?.strokes || node.bindings?.[path]))
        addVariable(path, stroke.paint.color)
    })
    for (const [field, id] of Object.entries(node.styleRefs ?? {})) {
      if (field === 'textStyle') continue
      const reason = libraryFinding(system, options.libraries, libraryForResource(system, id))
      if (reason) record(node, { category: 'colors', kind: 'style', field, current: system.styles[id]?.name ?? id,
        reason, choices: [], editable: false })
    }
    if (node.kind !== 'text') continue
    const linked = node.styleRefs?.textStyle
    const reason = linked ? libraryFinding(system, options.libraries, libraryForResource(system, linked)) : undefined
    if (linked && !reason) continue
    const style = node.textStyle ?? defaultTypography
    const line = style.lineHeightPixels ?? style.lineHeight * node.fontSize
    const key = JSON.stringify([style.fontId, node.fontSize, style.weight, line, style.letterSpacing])
    let choices = styleChoices.get(key)
    if (!choices) {
      choices = rank(textStyles.map(([id, item]) => {
        const next = textStyleValue(item.value)
        const nextSize = next.fontSize ?? node.fontSize
        const nextLine = next.lineHeightPixels ?? next.lineHeight * nextSize
        const distance = (next.fontId === style.fontId ? 0 : 20) + Math.abs(nextSize - node.fontSize) +
          Math.abs(next.weight - style.weight) / 100 + Math.abs(nextLine - line) / 4 +
          Math.abs(next.letterSpacing - style.letterSpacing)
        return { id, name: item.name, value: item.name, distance, exact: distance < 1e-7 }
      }), 'textStyle')
      styleChoices.set(key, choices)
    }
    if (reason || choices.length) record(node, { category: 'typography', kind: 'style', field: 'textStyle',
      current: linked ? system.styles[linked]?.name ?? linked : `${style.fontId} · ${node.fontSize}px`,
      reason, choices, editable })
  }
  return { status: 'ok', rows, scanned: nodes.length, contrastTruncated }
}

export type DesignCheckFix = { row: DesignCheckRow; choice: DesignCheckChoice }

export function applyDesignCheckFixes(draft: DesignDocument, fixes: readonly DesignCheckFix[]) {
  if (!fixes.length) return
  const system = draft.designSystem
  if (!system) throw new Error('Design check suggestion is no longer available')
  const parents = allParents(draft)
  const protectedScope = createProtectedNodeScope(draft, parents)
  const contextFor = contextForNodes(draft, parents, protectedScope)
  for (const { row, choice } of fixes) {
    if (!row.editable || !row.choices.includes(choice)) throw new Error('Design check suggestion is no longer available')
    if (row.kind !== 'variable' && !(row.kind === 'style' && row.field === 'textStyle')) {
      throw new Error('Design check suggestion cannot be applied')
    }
    if (row.kind === 'variable') {
      if (!Object.hasOwn(system.variables, choice.id)) {
        throw new Error('Design check suggestion is no longer available')
      }
      const variable = system.variables[choice.id]
      let kinds: ReturnType<typeof bindingKindsForProperty>
      try {
        kinds = bindingKindsForProperty(row.field)
      } catch (error) {
        void error
        throw new Error('Design check suggestion cannot be applied')
      }
      if (!kinds.includes(variable.kind as ReturnType<typeof bindingKindsForProperty>[number])) {
        throw new Error('Design check suggestion cannot be applied')
      }
    } else if (!Object.hasOwn(system.styles, choice.id) || system.styles[choice.id].kind !== 'text') {
      throw new Error('Design check suggestion is no longer available')
    }
    for (const nodeId of row.nodeIds) {
      const node = draft.nodes[nodeId]
      if (!node || protectedNodeReason(draft, nodeId, protectedScope) !== null) {
        throw new Error('Design check targets changed')
      }
      const context = contextFor(node)
      if (!context.visible || !context.editable) throw new Error('Design check targets changed')
      if (row.kind === 'style') {
        if (node.kind !== 'text') throw new Error('Design check targets changed')
      } else {
        const field = row.field
        if (field.startsWith('layout.') && (!node.layout || node.layout.mode === 'none')) throw new Error('Design check targets changed')
        if (field.startsWith('sizing.') && !node.sizing) throw new Error('Design check targets changed')
        if (/^strokes\.(?:[0-9]|1[0-5])\.(?:width|paint\.color)$/.test(field) && !node.strokes[Number(field.split('.')[1])]) {
          throw new Error('Design check targets changed')
        }
        if (/^strokeWeights\.[0-3]$/.test(field) && !supportsIndividualStrokes(node)) {
          throw new Error('Design check targets changed')
        }
        if ((field === 'text' || field.startsWith('textStyle.')) && node.kind !== 'text') {
          throw new Error('Design check targets changed')
        }
        if (field.startsWith('fills.')) {
          const index = Number(field.split('.')[1])
          const styleId = node.styleRefs?.fills
          if (styleId && !Object.hasOwn(system.styles, styleId)) throw new Error('Design check targets changed')
          const style = styleId ? system.styles[styleId] : undefined
          const fills = style?.kind === 'paint' ? style.value : node.fills
          if (!Array.isArray(fills) || !fills[index]) throw new Error('Design check targets changed')
        }
      }
    }
  }
  for (const { row, choice } of fixes) {
    for (const nodeId of row.nodeIds) {
      const node = draft.nodes[nodeId]
      if (row.kind === 'variable') {
        executeDesignSystemOperation(draft, 'variable.bind', { nodeId, path: row.field, variableId: choice.id })
      } else {
        executeDesignSystemOperation(draft, 'style.apply', { nodeId, field: row.field, styleId: choice.id })
        const style = textStyleValue(system.styles[choice.id].value)
        if (node.bindings) {
          let changed = false
          const next: Record<string, string> = {}
          for (const [path, id] of Object.entries(node.bindings)) {
            if (path === 'fontSize' || path.startsWith('textStyle.')) changed = true
            else next[path] = id
          }
          if (changed) {
            if (Object.keys(next).length) node.bindings = next
            else delete node.bindings
          }
        }
        if (style.lineHeightPixels === undefined && node.textStyle) {
          delete node.textStyle.lineHeightPixels
        }
        const size = style.fontSize
        if (size !== undefined && !node.bindings?.fontSize) node.fontSize = size
      }
    }
  }
}

export function draftDesignCheckPreview(doc: DesignDocument, fix: DesignCheckFix) {
  return produceDocumentDraft(doc, draft => applyDesignCheckFixes(draft as DesignDocument, [fix]))
}
