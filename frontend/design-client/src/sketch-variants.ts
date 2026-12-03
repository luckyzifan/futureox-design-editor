import { allParents, type ParentMap } from './geometry'
import type { DesignDocument } from './model'

/** The toolbar, command bar, and ⌘Y use the same context-sensitive action. */
export function sketchComponentAction(doc: DesignDocument, ids: readonly string[], parents: ParentMap) {
  const [first] = ids
  const set = doc.nodes[first]
  if (ids.length === 1 && set?.componentSet && doc.nodes[set.children[0]]?.component)
    return { kind: 'add', source: set.children[0], enabled: !doc.nodes[set.children[0]].locked } as const
  if (!ids.length || !ids.every(id => doc.nodes[id]?.component))
    return { kind: 'create', enabled: ids.length > 0 && !ids.some(id => doc.nodes[id].kind === 'section') } as const
  const parent = parents.get(first), owner = doc.nodes[parent!]
  const eligible = !owner || owner.kind === 'section' || owner.componentSet === true
  if (ids.length === 1) return { kind: 'add', source: first, enabled: eligible } as const
  return { kind: 'combine', enabled: eligible && !owner?.componentSet && ids.every(id => parents.get(id) === parent) } as const
}

const labels = {
  create: ['创建组件', 'Create Component'],
  add: ['添加变体', 'Add Variant'],
  combine: ['组合为变体', 'Combine as Variants'],
} as const

export function sketchComponentActionLabel(action: ReturnType<typeof sketchComponentAction>, locale: string) {
  return labels[action.kind][locale === 'en' ? 1 : 0]
}

/** Use a shared slash prefix for the component and its remaining path parts
 * for property values. Ambiguous or repeated names get unique placeholders. */
export function sketchVariantNames(names: string[]) {
  const paths = names.map(name => name.split('/').map(piece => piece.trim()))
  let shared = 0
  while (paths[0][shared] && paths.every(path => path[shared] === paths[0][shared])) shared++
  const suffixes = paths.map(path => path.slice(shared))
  const distinct = new Set(suffixes.map(path => JSON.stringify(path))).size === names.length
  const usePaths = shared > 0 && distinct && suffixes.every(path =>
    path.length > 0 && path.length === suffixes[0].length && path.every(Boolean))
  return {
    name: shared ? paths[0].slice(0, shared).join('/') : names[0],
    properties: suffixes.map((path, index) =>
      Object.fromEntries((usePaths ? path : [`Value ${index + 1}`]).map((value, axis) => [`Property ${axis + 1}`, value]))),
  }
}

/** The shared document contract requires unique variant combinations. */
export function nextSketchVariantValue(value: string, taken: Set<string>) {
  if (/^Value \d+$/.test(value)) {
    let index = 1
    while (taken.has(`Value ${index}`)) index++
    return `Value ${index}`
  }
  let next = `${value} Copy`, index = 2
  while (taken.has(next)) next = `${value} Copy ${index++}`
  return next
}

/** Insertion and replacement show one item per set. Keep the source id as
 * the insertion target so existing instances remain linked to their variant. */
export function sketchComponentEntries(doc: DesignDocument, current?: string) {
  const parents = allParents(doc)
  return Object.values(doc.nodes).flatMap(node => {
    if (!node.component || node.instanceOrigin) return []
    const family = doc.nodes[parents.get(node.id)!]
    if (!family?.componentSet) return [{ id: node.id, name: node.name }]
    const source = current && parents.get(current) === family.id ? current : family.children[0]
    return node.id === source ? [{ id: node.id, name: family.name }] : []
  })
}
