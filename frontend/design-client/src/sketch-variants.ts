import type { Editor } from './engine'
import { internalPageIds, isProtectedPage } from './fig-document'
import { interfacePreference } from './interface-preference'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { interactivePath } from './selection-hierarchy'
import { allParents, type ParentMap } from './geometry'
import { uid, type DesignDocument, type DesignNode } from './model'
import { isSketchHotspot } from './sketch-hotspot'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { renameVariantAxisBindingPaths } from './variant-binding-paths'
import { validVariantAxisName, validVariantValue } from './variant-names'

export const SKETCH_VARIANT_PROPERTIES = 'sketchVariantProperties'
export const SKETCH_INACTIVE_SPECS = 'sketchInactiveVariantSpecs'

export function dormantVariantSet(doc: DesignDocument, node: DesignNode) {
  return node.kind === 'section' && !node.componentSet && readSketchNodeBinding(doc, node, SKETCH_INACTIVE_SPECS) !== undefined
}

/** A Sketch set can organize its sources in ordinary nested sections.
 * Never cross a different component, instance or other group boundary. */
export function variantOwner(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)) {
  let current = parents.get(id)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) break
    if (parent.componentSet || dormantVariantSet(doc, parent)) return parent
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    current = parents.get(parent.id)
  }
}

export type SketchAssetVariantInfo = { set: DesignNode; members: string[]; defaultId: string }

/** Variant metadata for a component source or variant-set asset. The first
 * component member in set order is the default variant, matching insertion. */
export function sketchAssetVariants(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)): SketchAssetVariantInfo | undefined {
  const node = doc.nodes[id]
  const set = node?.componentSet ? node : variantOwner(doc, id, parents)
  if (!set?.componentSet) return
  const members = variantMembers(doc, set).filter(memberId => {
    const member = doc.nodes[memberId]
    return !!member?.component && !member.instanceOrigin
  })
  if (!members.length) return
  return { set, members, defaultId: members[0] }
}

export function variantMembers(doc: DesignDocument, set: DesignNode): string[] {
  const members: string[] = []
  const queue = [...set.children].reverse()
  const visited = new Set<string>()
  while (queue.length) {
    const id = queue.pop()!
    if (visited.has(id)) throw new Error('Repeated node in variant set')
    visited.add(id)
    const node = doc.nodes[id]
    if (node?.kind === 'section' && !node.component && !node.componentSet && !node.instance) {
      for (let i = node.children.length - 1; i >= 0; i--) queue.push(node.children[i])
    } else {
      members.push(id)
    }
  }
  return members
}


function insideComponentDefinition(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].component) return true
  }
  return false
}

function hiddenNonLibraryPageIds(doc: DesignDocument): Set<string> {
  const hidden = new Set(internalPageIds(doc))
  const libraryPages = new Set(
    Object.values(doc.designSystem?.libraries ?? {}).flatMap(library => library.pageId ? [library.pageId] : []),
  )
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
    for (const id of Object.keys(auxiliary)) {
      if (!libraryPages.has(id)) hidden.add(id)
    }
  }
  return hidden
}

function pageOfNode(doc: DesignDocument, id: string, parents: ParentMap): string | undefined {
  let current = id
  const seen = new Set<string>()
  while (parents.has(current) && !seen.has(current)) {
    seen.add(current)
    const next = parents.get(current)
    if (!next) break
    current = next
  }
  if (doc.pages.some(page => page.id === current)) return current
  return doc.pages.find(page => page.children.includes(current))?.id
}

function canBecomeComponent(doc: DesignDocument, root: string) {
  const stack = [root], visited = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (!id || visited.has(id)) return false
    visited.add(id)
    const layer = doc.nodes[id]
    if (!layer || layer.component || layer.componentSet || layer.kind === 'section') return false
    if (!layer.instance) for (const child of layer.children) stack.push(child)
  }
  return true
}

/** The toolbar, command bar, and ⌘Y use the same context-sensitive action. */
export function sketchComponentAction(doc: DesignDocument, ids: readonly string[], parents: ParentMap) {
  const protectedScope = createProtectedNodeScope(doc, parents)
  const blocked = (id: string) =>
    isEffectivelyLocked(doc, id, parents) || isEffectivelyHidden(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null
  const [first] = ids
  const set = doc.nodes[first]
  if (ids.length === 1 && set?.componentSet) {
    const source = variantMembers(doc, set).find(id => doc.nodes[id]?.component && !blocked(id))
    return { kind: 'add', source, enabled: !!source && !blocked(set.id) && !blocked(source) } as const
  }
  if (!ids.length || !ids.every(id => doc.nodes[id]?.component))
    return {
      kind: 'create',
      enabled: ids.length > 0 && !ids.some(id => {
        const n = doc.nodes[id]
        return !n || blocked(id) || n.kind === 'section' || n.kind === 'slice' || isSketchHotspot(doc, n) ||
          !!n.instanceOrigin || insideComponentDefinition(doc, id, parents) || !canBecomeComponent(doc, id)
      }),
    } as const
  const parent = parents.get(first), owner = doc.nodes[parent!]
  const family = variantOwner(doc, first, parents)
  const eligible = (!family || (family.componentSet === true && !blocked(family.id))) &&
    (!owner || ((owner.kind === 'section' || owner.componentSet === true) && !blocked(owner.id))) &&
    ids.every(id => !blocked(id))
  if (ids.length === 1) return { kind: 'add', source: first, enabled: eligible } as const
  return { kind: 'combine', enabled: eligible && !family && ids.every(id => parents.get(id) === parent) } as const
}

const labels = {
  create: ['创建组件', 'Create Component'],
  add: ['添加变体', 'Add Variant'],
  combine: ['组合为变体', 'Combine as Variants'],
} as const

export function sketchComponentActionLabel(action: ReturnType<typeof sketchComponentAction>, locale: string) {
  return labels[action.kind][/^en(?:$|[-_])/i.test(locale) ? 1 : 0]
}

/** Use a shared slash prefix for the component and its remaining path parts
 * for property values. Ambiguous or repeated names get unique placeholders. */
export function sketchVariantNames(names: string[], english: boolean) {
  const fallback = english ? 'Component' : '组件'
  if (!names.length) return { name: fallback, properties: [] }
  const paths = names.map(name => name.split('/').map(piece => piece.trim()))
  let shared = 0
  while (paths[0][shared] && paths.every(path => path[shared] === paths[0][shared])) shared++
  const suffixes = paths.map(path => path.slice(shared))
  const distinct = new Set(suffixes.map(path => JSON.stringify(path))).size === names.length
  const usePaths = shared > 0 && distinct && suffixes.every(path =>
    path.length > 0 && path.length === suffixes[0].length && path.every(Boolean))
  const fallbackPrimary = paths.find(path => path.some(Boolean))?.filter(Boolean).join('/') || fallback
  return {
    name: shared ? paths[0].slice(0, shared).join('/') : fallbackPrimary,
    properties: suffixes.map((path, index) =>
      Object.fromEntries((usePaths ? path : [`${english ? 'Value' : '值'} ${index + 1}`]).map((value, axis) => [`${english ? 'Property' : '属性'} ${axis + 1}`, value]))),
  }
}

/** The shared document contract requires unique variant combinations. */
export function nextSketchVariantValue(value: string, taken: Set<string>) {
  const placeholder = /^(Value|值) \d+$/.exec(value)
  if (placeholder) {
    let index = 1
    while (taken.has(`${placeholder[1]} ${index}`)) index++
    return `${placeholder[1]} ${index}`
  }
  const base = `${value} ${variantLabels[interfacePreference.getSnapshot().locale].copy}`
  let next = base, index = 2
  while (taken.has(next)) next = `${base} ${index++}`
  return next
}

function componentMember(doc: DesignDocument, id: string | undefined) {
  const node = id ? doc.nodes[id] : undefined
  return node?.component && !node.instanceOrigin ? node : undefined
}

/** Insertion and replacement show one item per set. Keep the source id as
 * the insertion target so existing instances remain linked to their variant.
 * A set whose first child is a label or other non-component still names a
 * real variant, otherwise the whole family disappears from the asset view. */
export function sketchComponentEntries(doc: DesignDocument, current?: string, parents: ParentMap = allParents(doc)) {
  const hiddenPages = hiddenNonLibraryPageIds(doc)
  const firsts = new Map<string, string>()
  return Object.values(doc.nodes).flatMap(node => {
    if (!node.component || node.instanceOrigin) return []
    const pageId = pageOfNode(doc, node.id, parents)
    if (pageId && hiddenPages.has(pageId)) return []
    const family = variantOwner(doc, node.id, parents)
    if (!family?.componentSet) return [{ id: node.id, name: node.name }]
    let source = firsts.get(family.id)
    if (!source) {
      const members = variantMembers(doc, family)
      const currentMember = componentMember(doc, current) && variantOwner(doc, current!, parents)?.id === family.id ? current : undefined
      source = currentMember || members.find(id => componentMember(doc, id)) || members[0]
      if (source) firsts.set(family.id, source)
    }
    return source && node.id === source ? [{ id: node.id, name: family.name }] : []
  })
}

/** The assets card id for a component source, variant member or variant set.
 * Sketch shows one card per variant set; callers that selected a specific
 * variant still reveal the family's representative card. */
export function sketchAssetComponentId(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)) {
  const node = doc.nodes[id]
  if (!node) return undefined
  const target = node.componentSet
    ? variantMembers(doc, node).find(member => componentMember(doc, member))
    : id
  if (!target) return undefined
  const pageId = pageOfNode(doc, target, parents)
  if (pageId && hiddenNonLibraryPageIds(doc).has(pageId)) return undefined
  const family = variantOwner(doc, target, parents)
  for (const entry of sketchComponentEntries(doc, undefined, parents)) {
    if (entry.id === target) return entry.id
    if (family?.componentSet && variantOwner(doc, entry.id, parents)?.id === family.id) return entry.id
  }
  return componentMember(doc, target) ? target : undefined
}

/** Local symbols for the assets view. Sketch shows one card per variant set:
 * the representative carries the set name and variant values, while the
 * remaining variants stay reachable through the component inspector. Library
 * pages and foreign masters stay out of the local list; a user-page master is
 * local even if a library map happens to mention its id. */
export function sketchSymbolItems(doc: DesignDocument, parents: ParentMap = allParents(doc)) {
  const system = doc.designSystem
  const libraryRoots = new Set(Object.values(system?.libraries ?? {}).flatMap(library => library.componentIds))
  const foreign = (id: string) => {
    const node = doc.nodes[id]
    if (!node) return true
    if (libraryRoots.has(id)) return true
    const metadata = system?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, unknown> }> | undefined
    const marker = node.bindings?.sketchForeignLibraryID ?? metadata?.[id]?.bindings?.sketchForeignLibraryID
    if (typeof marker === 'string' && marker) return true
    const page = pageOfNode(doc, id, parents)
    return !!page && isProtectedPage(doc, page)
  }
  return sketchComponentEntries(doc, undefined, parents).flatMap(item => {
    const node = doc.nodes[item.id]
    if (!node?.component || node.instanceOrigin || foreign(item.id)) return []
    return [{ id: item.id, name: item.name, detail: Object.values(node.component.variants).join(' / ') }]
  })
}

/** Rename one variant value across the whole set (canvas pills and menus).
 * Catalog choices keep their native UUIDs while every member using the old
 * value changes atomically in one history entry. */
const variantLabels = {
  en: { copy: 'Copy', rename: 'Rename Variant Value', change: 'Change Variant Value', axis: 'Rename Variant Property' },
  'zh-CN': { copy: '副本', rename: '重命名变体值', change: '修改变体值', axis: '重命名变体属性' },
}

export const newSketchVariantValue = (name: string) => ({
  _class: 'variantPropertyValue', do_objectID: uid().toUpperCase(), name,
})

// Preserve native IDs and additional imported fields. Missing metadata is
// optional, but damaged metadata must never be replaced with a new catalog.
function editableCatalog(doc: DesignDocument, set: DesignNode): Axis[] | null | undefined {
  const raw = readSketchNodeBinding(doc, set, SKETCH_VARIANT_PROPERTIES)
  if (raw === undefined) return undefined
  try {
    const rows: unknown = JSON.parse(raw)
    if (!Array.isArray(rows)) return null
    const names = new Set<string>()
    for (const entry of rows) {
      if (!validVariantAxisName(entry?.name) || names.has(entry.name)) return null
      names.add(entry.name)
      if (entry.values === undefined) continue
      if (!Array.isArray(entry.values)) return null
      const values = new Set<string>()
      for (const value of entry.values) {
        if (!validVariantValue(value?.name) || values.has(value.name)) return null
        values.add(value.name)
      }
    }
    return rows
  } catch { return null }
}

export function renameSketchVariantValue(editor: Editor, setId: string, axis: string, from: string, to: string) {
  if (editor.readOnly || editor.state.busy || !commitPendingEdits(editor)) return false
  const { doc, page } = editor.state, parents = editor.parentMap(), set = doc.nodes[setId]
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (editor.readOnly || editor.state.busy || isProtectedPage(doc, page) || !set?.componentSet ||
      protectedNodeReason(doc, setId, protectedScope) !== null ||
      isEffectivelyLocked(doc, setId, parents) ||
      !interactivePath(doc, page, setId, false, parents).length) return false
  if (!validVariantValue(to)) return false
  const members = variantMembers(doc, set)
  if (!members.length) return false
  if (members.some(id =>
    protectedNodeReason(doc, id, protectedScope) !== null ||
    isEffectivelyLocked(doc, id, parents) ||
    !interactivePath(doc, page, id, false, parents).length,
  )) return false
  const memberComponents = members.map(id => doc.nodes[id]?.component)
  if (memberComponents.some(component => !component || !Object.hasOwn(component.variants, axis))) return false
  const catalog = editableCatalog(doc, set)
  if (catalog === null) return false
  const catalogValues = catalog?.find(entry => entry.name === axis)?.values
  if (catalog) {
    if (!catalogValues?.some(value => value.name === from)) return false
  } else if (!memberComponents.some(component => component?.variants[axis] === from)) {
    return false
  }
  if (from === to) return true
  if (memberComponents.some(component => component?.variants[axis] === to)) return false
  if (catalogValues?.some(value => value.name === to)) return false
  const result = editor.change(variantLabels[interfacePreference.getSnapshot().locale].rename, draft => {
    const owner = draft.nodes[setId]
    const nextCatalog = catalog?.map(property => {
      const propertyValues = property.values
      if (property.name !== axis || !propertyValues) return property
      return { ...property, values: propertyValues.map(value => value.name === from ? { ...value, name: to } : value) }
    })
    if (nextCatalog) setSketchNodeBinding(draft, owner, SKETCH_VARIANT_PROPERTIES, JSON.stringify(nextCatalog))
    for (const id of members) {
      const member = draft.nodes[id]
      const component = member?.component
      if (!component || component.variants[axis] !== from) continue
      component.variants[axis] = to
      const keys = variantAxisOrder(draft, owner, component.variants)
      member.name = keys.map(key => component.variants[key]).join('/')
    }
  })
  return result?.status === 'committed' || result?.status === 'unchanged'
}

export function setSketchVariantValue(editor: Editor, id: string, axis: string, value: string) {
  if (editor.readOnly || editor.state.busy || !commitPendingEdits(editor)) return false
  const { doc, page } = editor.state, parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (editor.readOnly || editor.state.busy || isProtectedPage(doc, page) ||
      !validVariantValue(value) || !doc.nodes[id]?.component || !Object.hasOwn(doc.nodes[id].component!.variants, axis) ||
      protectedNodeReason(doc, id, protectedScope) !== null ||
      isEffectivelyLocked(doc, id, parents) ||
      !interactivePath(doc, page, id, false, parents).length) return false
  const owner = variantOwner(doc, id, parents)
  const catalog = owner ? editableCatalog(doc, owner) : undefined
  if (catalog === null) return false
  if (owner) {
    const variants = { ...doc.nodes[id].component?.variants, [axis]: value }
    if (variantMembers(doc, owner).some(other => {
      if (other === id) return false
      const tuple = doc.nodes[other]?.component?.variants
      return tuple && Object.keys(tuple).length === Object.keys(variants).length &&
        Object.entries(variants).every(([key, item]) => tuple[key] === item)
    })) return false
    if (catalog) {
      const entry = catalog.find(property => property.name === axis)
      if (!entry) return false
      const values = entry.values ??= []
      if (!values.some(item => item.name === value)) values.push(newSketchVariantValue(value))
    }
  }
  const result = editor.change(variantLabels[interfacePreference.getSnapshot().locale].change, draft => {
    if (owner && catalog) setSketchNodeBinding(draft, draft.nodes[owner.id], SKETCH_VARIANT_PROPERTIES, JSON.stringify(catalog))
    const node = draft.nodes[id]
    node.component!.variants[axis] = value
    const set = variantOwner(draft,id,parents)
    const props = node.component!.variants
    const keys = set ? variantAxisOrder(draft,set,props) : Object.keys(props)
    node.name = keys.map(key=>props[key]).join('/')
  })
  return result?.status === 'committed' || result?.status === 'unchanged'
}

/** Rename one axis across all members, keeping order, values and instance IDs. */
export function renameSketchVariantAxis(editor: Editor, setId: string, axis: string, next: string) {
  if (editor.readOnly || editor.state.busy || !commitPendingEdits(editor)) return false
  const { doc, page } = editor.state, parents = editor.parentMap(), owner = doc.nodes[setId]
  const protectedScope = createProtectedNodeScope(doc, parents)
  const members = owner?.componentSet ? variantMembers(doc, owner) : []
  if (editor.readOnly || editor.state.busy || isProtectedPage(doc, page) ||
      !owner?.componentSet || !validVariantAxisName(next) ||
      protectedNodeReason(doc, setId, protectedScope) !== null ||
      isEffectivelyLocked(doc, setId, parents) ||
      !interactivePath(doc, page, setId, false, parents).length || members.some(id =>
        protectedNodeReason(doc, id, protectedScope) !== null ||
        isEffectivelyLocked(doc, id, parents) ||
        !interactivePath(doc, page, id, false, parents).length ||
        !doc.nodes[id]?.component ||
        !Object.hasOwn(doc.nodes[id].component?.variants ?? {}, axis) ||
        Object.hasOwn(doc.nodes[id].component?.variants ?? {}, next))) return false
  if (!members.length) return false
  const catalog = editableCatalog(doc, owner)
  if (catalog === null) return false
  if (catalog) {
    const previous = catalog.find(entry => entry.name === axis)
    if (!previous || catalog.some(entry => entry.name === next)) return false
    previous.name = next
  }
  const result = editor.change(variantLabels[interfacePreference.getSnapshot().locale].axis, draft => {
    if (catalog) setSketchNodeBinding(draft, draft.nodes[setId], SKETCH_VARIANT_PROPERTIES, JSON.stringify(catalog))
    const figmaOrder = figmaAxisOrder(draft, draft.nodes[setId])
    if (figmaOrder.includes(axis)) {
      setVariantAxisOrder(draft, draft.nodes[setId], figmaOrder.map(name => (name === axis ? next : name)))
    }
    for (const id of members) {
      const component = draft.nodes[id].component!
      component.variants = Object.fromEntries(Object.entries(component.variants).map(([name, value]) =>
        [name === axis ? next : name, value]))
    }
    renameVariantAxisBindingPaths(draft, setId, axis, next)
  })
  return result?.status === 'committed' || result?.status === 'unchanged'
}

/** A variant's display name describes its property values. Its set still
 * owns the component name. The Figma rename command is unchanged. */
export function sketchLayerRenameBlocked(doc: DesignDocument, id: string, parents: ParentMap = allParents(doc)) {
  return !!doc.nodes[id]?.component && !!variantOwner(doc, id, parents)
}

export function allowSketchLayerRename(editor:Editor,ids:readonly string[]) {
  const {uiMode,locale}=interfacePreference.getSnapshot()
  if (uiMode !== 'sketch') return true
  const doc=editor.state.doc
  if (!ids.some(id=>sketchLayerRenameBlocked(doc,id,editor.parentMap(doc)))) return true
  editor.notify(locale==='en' ? 'Change the variant properties in the Inspector to rename this variant.'
    : '请在检查器中更改变体属性，以修改变体名称。')
  return false
}

export function toggleVariantValues(choices:readonly string[]) {
  if (choices.length!==2) return
  const normalized=choices.map(value=>value.trim().toLowerCase())
  for (const [yes,no] of [['on','off'],['true','false'],['yes','no'],['sí','no'],['是','否'],['开','关'],['真','假']]) {
    if (normalized.includes(yes) && normalized.includes(no))
      return {on:choices[normalized.indexOf(yes)],off:choices[normalized.indexOf(no)]}
  }
}

type Axis = {name:string; values?:{name:string}[]}
function catalog(doc:DesignDocument,set:DesignNode):Axis[] {
  const raw=readSketchNodeBinding(doc,set,SKETCH_VARIANT_PROPERTIES)
  if (!raw) return []
  try {
    const entries=JSON.parse(raw)
    return Array.isArray(entries) ? entries.filter(p=>typeof p?.name==='string') : []
  } catch {return []}
}

export const FIGMA_VARIANT_AXIS_ORDER = 'figmaVariantAxisOrder'

function figmaAxisOrder(doc: DesignDocument, set: DesignNode): string[] {
  const raw = readSketchNodeBinding(doc, set, FIGMA_VARIANT_AXIS_ORDER)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

export function setVariantAxisOrder(doc: DesignDocument, set: DesignNode, order: readonly string[]) {
  setSketchNodeBinding(doc, set, FIGMA_VARIANT_AXIS_ORDER, JSON.stringify(order))
}

export function variantAxisOrder(doc:DesignDocument,set:DesignNode,props:Record<string,string>) {
  const catalogOrder = catalog(doc,set).map(p=>p.name)
  const order=(catalogOrder.length ? catalogOrder : figmaAxisOrder(doc,set)).filter(name=>Object.hasOwn(props,name))
  return [...new Set([...order,...Object.keys(props)])]
}

export function sketchVariantChoices(doc:DesignDocument,set:DesignNode,axis:string,live:readonly string[]) {
  const values=catalog(doc,set).find(p=>p.name===axis)?.values
  const names=Array.isArray(values)?values.flatMap(v=>typeof v?.name==='string'?[v.name]:[]):[]
  return [...new Set([...names,...live])]
}
