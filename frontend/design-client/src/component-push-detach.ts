import { cloneValue } from './draft'
import { COMPONENT_PROPERTY_BINDING_PREFIX } from './component-property-variables'
import { componentLibraryOwners } from './design-system'
import { allParents } from './geometry'
import { TEXT_PATH_SOURCE_BINDING } from './text-path-link'
import { VARIANT_BINDING_PREFIX } from './variant-binding-paths'
import type { ComponentProperty, DesignDocument, DesignNode } from './model'

/** Instance-local placement and structure fields that must never be pushed from
 * an instance root onto its main component. */
export const SKIPPED_ROOT_PUSH_FIELDS: ReadonlySet<string> = new Set([
  'transform',
  'visible',
  'locked',
  'constraints',
  'sizing',
  'variableModes',
  'swapComponent',
  'propertyValues',
  'name',
])

const isSkippedRootBindingPath = (path: string) =>
  path === 'visible' ||
  path.startsWith('sizing.') ||
  path.startsWith(VARIANT_BINDING_PREFIX) ||
  path.startsWith(COMPONENT_PROPERTY_BINDING_PREFIX)

/** Separate pushable root bindings (fills/strokes/opacity/radii/size/etc.) from
 * instance-only (`variant.*`/`componentOverrides.*`) and skipped-root (`visible`/`sizing.*`)
 * bindings when pushing instance root overrides onto a main component. */
export function splitPushableRootBindings(
  mainBindings: Record<string, string> | undefined,
  overrideBindings: Record<string, string>,
): { push: Record<string, string>; keepOverride: boolean } {
  const push: Record<string, string> = {}
  let keepOverride = false
  if (mainBindings) {
    for (const [path, varId] of Object.entries(mainBindings)) {
      if (isSkippedRootBindingPath(path)) push[path] = varId
    }
  }
  for (const [path, varId] of Object.entries(overrideBindings)) {
    if (isSkippedRootBindingPath(path)) keepOverride = true
    else push[path] = varId
  }
  return { push, keepOverride }
}

/** Whether `componentId` belongs to a read-only installed external library. */
export function isExternalLibraryComponent(d: DesignDocument, componentId: string): boolean {
  const system = d.designSystem
  const libraries = system?.libraries
  if (!system || !libraries || !Object.keys(libraries).length) return false
  if (componentLibraryOwners(system).has(componentId)) return true
  const libraryPages = new Set(
    Object.values(libraries).flatMap(library => (library.pageId ? [library.pageId] : [])),
  )
  if (!libraryPages.size) return false
  const parents = allParents(d)
  for (let at: string | undefined = componentId; at; at = parents.get(at)) {
    if (libraryPages.has(at)) return true
  }
  return false
}

/** Update a component-set or standalone component property default when pushing
 * instance property overrides without wiping sibling variants' `variantValues`. */
export function promotePushedPropertyDefault(
  d: DesignDocument,
  owningSet: DesignNode | undefined,
  component: NonNullable<DesignNode['component']>,
  mainId: string,
  propId: string,
  value: string | boolean,
  setProps: Record<string, ComponentProperty> | undefined,
): { setProps: Record<string, ComponentProperty> | undefined; componentChanged: boolean } {
  if (owningSet?.componentSetProperties?.[propId]) {
    const next = setProps ?? cloneValue(owningSet.componentSetProperties)
    const prop = next[propId]
    const variantMembers = owningSet.children.filter(cid => !!d.nodes[cid]?.component)
    if (variantMembers.length > 1) {
      const preserved: Record<string, string | boolean> = {}
      for (const memberId of variantMembers) {
        if (memberId === mainId) {
          preserved[memberId] = value
        } else if (prop.variantValues && Object.hasOwn(prop.variantValues, memberId)) {
          preserved[memberId] = prop.variantValues[memberId]
        } else {
          preserved[memberId] = prop.defaultValue
        }
      }
      prop.variantValues = preserved
      if (variantMembers[0] === mainId) {
        prop.defaultValue = value
      }
    } else {
      prop.defaultValue = value
      delete prop.variantValues
    }
    return { setProps: next, componentChanged: false }
  }
  if (component.properties[propId]) {
    component.properties[propId].defaultValue = value
    delete component.properties[propId].variantValues
    return { setProps, componentChanged: true }
  }
  return { setProps, componentChanged: false }
}

function remapSingleNodeInternalRefs(node: DesignNode, sourceToLocal: ReadonlyMap<string, string>) {
  if (!sourceToLocal.size) return
  if (node.connector) {
    for (const side of ['from', 'to'] as const) {
      const ep = node.connector[side]
      if (ep.nodeId) {
        const mapped = sourceToLocal.get(ep.nodeId)
        if (mapped) ep.nodeId = mapped
      }
    }
  }
  for (const paint of node.fills) {
    if (paint.sourceNodeId) {
      const mapped = sourceToLocal.get(paint.sourceNodeId)
      if (mapped) paint.sourceNodeId = mapped
    }
  }
  for (const stroke of node.strokes) {
    if (stroke.paint.sourceNodeId) {
      const mapped = sourceToLocal.get(stroke.paint.sourceNodeId)
      if (mapped) stroke.paint.sourceNodeId = mapped
    }
  }
  const textSource = node.bindings?.[TEXT_PATH_SOURCE_BINDING]
  if (textSource && node.bindings) {
    const mapped = sourceToLocal.get(textSource)
    if (mapped) node.bindings[TEXT_PATH_SOURCE_BINDING] = mapped
  }
}

/** Remap internal connector endpoints, pattern `sourceNodeId`, and text-on-path
 * links inside an instance being detached so detached layers stay bound to
 * their own local nodes instead of pointing back at the master template. */
export function remapDetachedSubtreeReferences(
  d: DesignDocument,
  rootId: string,
  componentId: string,
  descendants: readonly DesignNode[],
  survivingNested: ReadonlySet<string>,
  parents: ReadonlyMap<string, string>,
) {
  const isInsideSurvivingNested = (nodeId: string): boolean => {
    for (let at = parents.get(nodeId); at && at !== rootId; at = parents.get(at)) {
      if (survivingNested.has(at)) return true
    }
    return false
  }
  const outerMap = new Map<string, string>([[componentId, rootId]])
  const outerTargets: DesignNode[] = []
  const root = d.nodes[rootId]
  if (root) outerTargets.push(root)
  const flattenedNestedGroups = new Map<string, { map: Map<string, string>; nodes: DesignNode[] }>()
  for (const n of descendants) {
    if (isInsideSurvivingNested(n.id)) continue
    const origin = n.instanceOrigin
    if (!origin) continue
    let flattenedOwner: string | undefined
    for (let at = parents.get(n.id); at && at !== rootId; at = parents.get(at)) {
      const anc = d.nodes[at]
      if (anc?.instance && !survivingNested.has(at)) {
        flattenedOwner = at
        break
      }
    }
    if (flattenedOwner) {
      let group = flattenedNestedGroups.get(flattenedOwner)
      if (!group) {
        const ownerNode = d.nodes[flattenedOwner]
        const map = new Map<string, string>()
        if (ownerNode?.instance) map.set(ownerNode.instance.componentId, flattenedOwner)
        group = { map, nodes: ownerNode ? [ownerNode] : [] }
        flattenedNestedGroups.set(flattenedOwner, group)
      }
      group.map.set(origin.source, n.id)
      group.nodes.push(n)
    } else {
      outerMap.set(origin.source, n.id)
      if (!survivingNested.has(n.id)) outerTargets.push(n)
    }
  }
  for (const node of outerTargets) remapSingleNodeInternalRefs(node, outerMap)
  for (const group of flattenedNestedGroups.values()) {
    for (const node of group.nodes) remapSingleNodeInternalRefs(node, group.map)
  }
}
