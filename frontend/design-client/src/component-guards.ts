/** Shared editability, uniqueness, cycle, property-value, and variant-hoisting
 * guards for `components.ts` so every mutation fails closed before writing. */
import type { ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { uid, type ComponentProperty, type DesignDocument } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { localizedRuntimeError } from './runtime-error-i18n'
import { utf8ByteLength } from './shared/encoding'

const MAX_COMPONENT_PROPERTY_TEXT_BYTES = 400_000
const MAX_COMPONENT_CYCLE_DEPTH = 32

/** Reject edits targeting protected/external library pages, external library
 * nodes, or directly/ancestrally locked layers. */
export function assertEditableComponentNodes(
  d: DesignDocument,
  ids: readonly string[],
  parents: ParentMap,
  page?: string,
): void {
  const scope = createProtectedNodeScope(d, parents)
  if (page && scope.protectedPages.has(page)) {
    throw new Error('外部只读组件库页面不能修改')
  }
  for (const id of ids) {
    if (protectedNodeReason(d, id, scope) !== null) {
      throw new Error('外部只读组件库内容不能修改')
    }
    if (isEffectivelyLocked(d, id, parents)) {
      throw localizedRuntimeError('图层已锁定')
    }
  }
}

/** Reject duplicate node IDs, missing nodes, or selections containing both an
 * ancestor and its descendant (which would create duplicate/cyclic children). */
export function assertUniqueNonNestedIds(
  d: DesignDocument,
  ids: readonly string[],
  parents: ParentMap,
): void {
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) throw new Error('所选图层包含重复项')
    if (!Object.hasOwn(d.nodes, id)) throw new Error('所选图层不存在')
    seen.add(id)
  }
  for (const id of ids) {
    const visited = new Set<string>()
    for (let at = parents.get(id); at && !visited.has(at); at = parents.get(at)) {
      visited.add(at)
      if (seen.has(at)) throw new Error('不能同时选择父容器及其子图层')
    }
  }
}

/** Validate a component property default or instance property value against the
 * Rust kernel's exact `property_value` contract before mutating the document. */
export function assertValidComponentPropertyValue(
  d: DesignDocument,
  kind: ComponentProperty['kind'],
  value: unknown,
): void {
  if (kind === 'text') {
    if (typeof value !== 'string' || utf8ByteLength(value) > MAX_COMPONENT_PROPERTY_TEXT_BYTES) {
      throw new Error('文本属性值无效')
    }
    return
  }
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') {
      throw new Error('布尔属性值无效')
    }
    return
  }
  if (kind === 'instance-swap') {
    if (typeof value !== 'string' || !Object.hasOwn(d.nodes, value) || !d.nodes[value]?.component) {
      throw new Error('实例替换目标组件不存在')
    }
    return
  }
  throw new Error('组件属性类型无效')
}

type EffectivePropsFn = (
  d: DesignDocument,
  componentId: string,
  parents?: ParentMap,
) => Record<string, ComponentProperty>

/** Return true if adding a dependency edge `ownerComponentId -> targetComponentId`
 * would introduce a direct or transitive component cycle (mirroring Rust's
 * `validate_component_cycles` reachability graph). */
export function wouldCreateComponentCycle(
  d: DesignDocument,
  ownerComponentId: string,
  targetComponentId: string,
  parents: ParentMap,
  effectiveProps: EffectivePropsFn,
): boolean {
  if (ownerComponentId === targetComponentId) return true
  const visited = new Set<string>()

  const isMainComponent = (id: unknown): id is string =>
    typeof id === 'string' && Object.hasOwn(d.nodes, id) && Boolean(d.nodes[id]?.component)

  const collectComponentRefs = (compId: string): string[] => {
    const refs = new Set<string>()
    const root = Object.hasOwn(d.nodes, compId) ? d.nodes[compId] : undefined
    if (!root?.component) return []
    const stack = [...root.children]
    const seenNodes = new Set<string>([compId])
    while (stack.length) {
      const nodeId = stack.pop()
      if (!nodeId || seenNodes.has(nodeId) || !Object.hasOwn(d.nodes, nodeId)) continue
      seenNodes.add(nodeId)
      const cur = d.nodes[nodeId]
      if (!cur || cur.instanceOrigin) continue
      if (cur.instance) {
        if (isMainComponent(cur.instance.componentId)) refs.add(cur.instance.componentId)
        for (const fields of Object.values(cur.instance.overrides ?? {})) {
          if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
          if (isMainComponent(fields.swapComponent)) refs.add(fields.swapComponent)
          const nestedValues = fields.propertyValues
          if (nestedValues && typeof nestedValues === 'object' && !Array.isArray(nestedValues)) {
            for (const val of Object.values(nestedValues as Record<string, unknown>)) {
              if (isMainComponent(val)) refs.add(val)
            }
          }
        }
        for (const val of Object.values(cur.instance.propertyValues ?? {})) {
          if (isMainComponent(val)) refs.add(val)
        }
        continue
      }
      for (const childId of cur.children) stack.push(childId)
    }
    const props = effectiveProps(d, compId, parents)
    for (const prop of Object.values(props)) {
      if (prop.kind !== 'instance-swap') continue
      if (isMainComponent(prop.defaultValue)) refs.add(prop.defaultValue)
      if (prop.variantValues) {
        for (const val of Object.values(prop.variantValues)) {
          if (isMainComponent(val)) refs.add(val)
        }
      }
    }
    return [...refs]
  }

  const reachesOwner = (compId: string, depth: number): boolean => {
    if (compId === ownerComponentId) return true
    if (depth >= MAX_COMPONENT_CYCLE_DEPTH) return true
    if (visited.has(compId)) return false
    visited.add(compId)
    for (const next of collectComponentRefs(compId)) {
      if (reachesOwner(next, depth + 1)) return true
    }
    return false
  }

  return reachesOwner(targetComponentId, 0)
}

/** Promote member component properties onto a newly combined component set,
 * preserving distinct per-variant defaults in `variantValues` instead of
 * overwriting non-first variants with the first member's default (#7726). */
export function hoistVariantSetProperties(
  d: DesignDocument,
  ids: readonly string[],
  stampKeys: (d: DesignDocument, root: string) => void,
): { hoisted: Record<string, ComponentProperty>; propIdRemap: Map<string, Map<string, string>> } {
  const hoisted: Record<string, ComponentProperty> = {}
  const propIdRemap = new Map<string, Map<string, string>>()
  const keyByNameKind = new Map<string, string>()
  const memberDefaults = new Map<string, Map<string, string | boolean>>()
  for (const id of ids) {
    const member = d.nodes[id]
    const ownProps = member?.component?.properties
    if (!ownProps || !Object.keys(ownProps).length) continue
    stampKeys(d, id)
    const remap = new Map<string, string>()
    for (const [oldPropId, prop] of Object.entries(ownProps)) {
      const sig = `${prop.kind}\0${prop.name}`
      let setPropId = keyByNameKind.get(sig)
      if (!setPropId) {
        setPropId = Object.hasOwn(hoisted, oldPropId) ? uid() : oldPropId
        keyByNameKind.set(sig, setPropId)
        hoisted[setPropId] = {
          name: prop.name,
          kind: prop.kind,
          targetKey: prop.targetKey,
          ...(prop.preferredValues?.length ? { preferredValues: [...prop.preferredValues] } : {}),
          variantTargets: {},
          defaultValue: prop.defaultValue,
        }
      }
      let perMember = memberDefaults.get(setPropId)
      if (!perMember) {
        perMember = new Map()
        memberDefaults.set(setPropId, perMember)
      }
      perMember.set(id, prop.defaultValue)
      if (!prop.unbound && prop.targetKey) {
        const targets = (hoisted[setPropId].variantTargets ??= {})
        targets[id] = [prop.targetKey, ...(prop.alsoTargets ?? [])]
      }
      if (prop.preferredValues?.length) {
        const merged = new Set([...(hoisted[setPropId].preferredValues ?? []), ...prop.preferredValues])
        hoisted[setPropId].preferredValues = [...merged]
      }
      remap.set(oldPropId, setPropId)
    }
    if (member.component) member.component.properties = {}
    propIdRemap.set(id, remap)
  }
  for (const [setPropId, perMember] of memberDefaults) {
    const setProp = hoisted[setPropId]
    if (!setProp) continue
    const hasDistinctDefaults = [...perMember.values()].some(val => !Object.is(val, setProp.defaultValue))
    if (hasDistinctDefaults) {
      const variantValues: Record<string, string | boolean> = {}
      for (const [memberId, val] of perMember) variantValues[memberId] = val
      setProp.variantValues = variantValues
    }
  }
  return { hoisted, propIdRemap }
}

/** Validate `defineComponentProperty` / `defineComponentSetProperty` inputs
 * (lock/protected state, non-empty name, type/target check, own-family check,
 * and transitive cycle guard) before mutating component properties. */
export function assertComponentPropertyDefinition(
  d: DesignDocument,
  ownerId: string,
  memberIds: readonly string[],
  ownFamilyId: string | undefined,
  kind: ComponentProperty['kind'],
  name: string,
  defaultValue: string | boolean,
  parents: ParentMap,
  familyOf: (d: DesignDocument, id: string, parents?: ParentMap) => { id: string } | undefined,
  effectiveProps: EffectivePropsFn,
): string {
  assertEditableComponentNodes(d, [ownerId], parents)
  const trimmedName = name.trim()
  if (!trimmedName) throw new Error('请输入属性名称')
  assertValidComponentPropertyValue(d, kind, defaultValue)
  if (kind === 'instance-swap') {
    const only = typeof defaultValue === 'string' && Object.hasOwn(d.nodes, defaultValue) ? d.nodes[defaultValue] : undefined
    if (!only?.component) throw new Error('实例替换默认组件不存在')
    const sameFamily = ownFamilyId ? familyOf(d, only.id, parents)?.id === ownFamilyId : false
    if (memberIds.includes(only.id) || sameFamily) {
      throw new Error(ownFamilyId && memberIds.length > 1 ? '实例替换默认组件不能来自当前组件集' : '实例替换默认组件不能来自当前组件')
    }
    if (memberIds.some(memberId => wouldCreateComponentCycle(d, memberId, only.id, parents, effectiveProps))) {
      throw new Error('Cyclic component dependency')
    }
  }
  return trimmedName
}

/** Reject a component swap or instance-swap property assignment when its
 * enclosing definition would gain a direct or transitive cycle. */
export function assertInstanceNotCyclic(
  d: DesignDocument,
  instanceId: string,
  targetComponentId: string,
  parents: ParentMap,
  definitionOwnerFn: (d: DesignDocument, id: string, parents?: ParentMap) => string | undefined,
  effectiveProps: EffectivePropsFn,
): void {
  const n = Object.hasOwn(d.nodes, instanceId) ? d.nodes[instanceId] : undefined
  const defOwner = definitionOwnerFn(d, n?.instanceOrigin ? n.instanceOrigin.owner : instanceId, parents)
  if (defOwner && wouldCreateComponentCycle(d, defOwner, targetComponentId, parents, effectiveProps)) {
    throw new Error('Cyclic component dependency')
  }
}

