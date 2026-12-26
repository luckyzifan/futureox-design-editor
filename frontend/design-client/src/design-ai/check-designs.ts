import { executeDesignSystemOperation } from '../automation/design-system'
import { componentLibraryOwners, effectiveNodeVariableModes, variableValue, type DesignSystem } from '../design-system'
import { produceDocumentDraft } from '../document-patch'
import { allParents } from '../geometry'
import { defaultSizing, defaultTextStyle, LAYOUT_GAP_LIMIT, type DesignDocument, type DesignNode, type Paint, type TextStyle } from '../model'
import { NUMBER_BINDING_PATHS, variableVisibleForBinding, type Variable } from '../variable-editing'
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
      case 'textStyle.lineHeight': add(path, typography.lineHeightPixels ?? typography.lineHeight, .1, 40960); break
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
  if (!page || nodeIds.length > MAX_CHECK_LAYERS) return page ? 'too-many-layers' as const : 'invalid-selection' as const
  // Cache the page reached by overlapping selection paths and visit each
  // descendant once, including those under a selected frame or section.
  const owners = new Map<string, string>()
  for (const id of nodeIds) {
    if (!Object.hasOwn(doc.nodes, id)) return 'invalid-selection' as const
    const chain: string[] = []
    let at = id
    while (doc.nodes[at] && !owners.has(at)) {
      chain.push(at)
      at = parents.get(at)!
    }
    const owner = owners.get(at) ?? at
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

type NodeContext = { modes: Record<string, string>; visible: boolean; editable: boolean }
function contextForNodes(doc: DesignDocument, parents: ReturnType<typeof allParents>) {
  const activeModes = doc.designSystem?.activeModes ?? {}
  const base: NodeContext = { modes: activeModes, visible: true, editable: true }
  const pageBases = new Map<string, NodeContext>()
  for (const page of doc.pages) {
    if (page.variableModes && Object.keys(page.variableModes).length) {
      pageBases.set(page.id, { modes: { ...activeModes, ...page.variableModes }, visible: true, editable: true })
    }
  }
  const contexts = new Map<string, NodeContext>()
  return (node: DesignNode): NodeContext => {
    const chain: DesignNode[] = []
    let at: DesignNode | undefined = node
    let parentId: string | undefined
    while (at && !contexts.has(at.id)) {
      chain.push(at)
      parentId = parents.get(at.id)
      at = parentId ? doc.nodes[parentId] : undefined
    }
    const cachedContext = at ? contexts.get(at.id) : undefined
    const pageBase = parentId ? pageBases.get(parentId) : undefined
    let context = cachedContext ?? pageBase ?? base
    for (let i = chain.length - 1; i >= 0; i--) {
      const item = chain[i]
      const replacesModes = item.instance && !item.instanceOrigin &&
        Object.hasOwn(item.instance.overrides.$root ?? {}, 'variableModes')
      const templateModes = item.instance && !item.instanceOrigin && !replacesModes
        ? doc.nodes[item.instance.componentId]?.variableModes : undefined
      const local = effectiveNodeVariableModes(item)
      context = {
        modes: local || templateModes ? { ...context.modes, ...templateModes, ...local } : context.modes,
        visible: context.visible && item.visible,
        editable: context.editable && !item.locked && !item.instance && !item.instanceOrigin,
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
  const allowed = (id: string) => !libraryFinding(system, options.libraries, libraryForResource(system, id))
  const variableEntries = Object.entries(system.variables).filter(([id, variable]) =>
    (variable.kind === 'number' || variable.kind === 'color') && allowed(id))
  const textStyles = Object.entries(system.styles).filter(([id, style]) => style.kind === 'text' && allowed(id))
  const usage = usageOf(doc.nodes), libraries = componentLibraryOwners(system)
  const localModes = new WeakMap<Record<string, string>, Map<string, string | number | boolean>>()
  const cached = new WeakMap<Record<string, string>, Map<string, DesignCheckChoice[]>>()
  const numberIndexes = new WeakMap<Record<string, string>, Map<string, NumberBucket[]>>()
  const styleChoices = new Map<string, DesignCheckChoice[]>()
  const detached = system.sketchContainers?.detachedLibraryComponents as Record<string, string> | undefined
  function rank(candidates: RankedChoice[], field: string) {
    const name = field.split('.').at(-1)!.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(' ')
    const named = (candidate: DesignCheckChoice) => name.every(word => candidate.name.toLowerCase().includes(word)) ? 1 : 0
    return candidates.sort((a, b) => a.distance - b.distance || named(b) - named(a) ||
      (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0) || compare(a.name, b.name) || compare(a.id, b.id)).slice(0, choiceLimit)
  }
  function valueFor(id: string, modes: Record<string, string>) {
    let values = localModes.get(modes)
    if (!values) { values = new Map(); localModes.set(modes, values) }
    if (!values.has(id)) values.set(id, variableValue(system!, id, modes))
    return values.get(id)!
  }
  function numericIndex(field: string, node: DesignNode, modes: Record<string, string>, explicitFontWeightOnly = false) {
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
          if (typeof value === 'boolean') continue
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
  const system = draft.designSystem
  const contextFor = contextForNodes(draft, allParents(draft))
  for (const { row, choice } of fixes) {
    if (!system || !row.editable || !row.choices.includes(choice)) throw new Error('Design check suggestion is no longer available')
    for (const nodeId of row.nodeIds) {
      const node = draft.nodes[nodeId]
      const context = node && contextFor(node)
      if (!context?.visible || !context.editable) throw new Error('Design check targets changed')
      if (row.kind === 'variable') {
        executeDesignSystemOperation(draft, 'variable.bind', { nodeId, path: row.field, variableId: choice.id })
      } else if (row.kind === 'style' && row.field === 'textStyle') {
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
      } else throw new Error('Design check suggestion cannot be applied')
    }
  }
}

export function draftDesignCheckPreview(doc: DesignDocument, fix: DesignCheckFix) {
  return produceDocumentDraft(doc, draft => applyDesignCheckFixes(draft as DesignDocument, [fix]))
}
