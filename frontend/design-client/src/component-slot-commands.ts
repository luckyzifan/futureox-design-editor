/** Pure Component Slots workflow commands (`Convert to Slot`, `Convert to Frame`,
 * `Wrap in New Slot`, `Reset Slot`) built strictly on top of `component-slots.ts`
 * and `selection-command.ts` primitives. */
import { rebaseNodeAnimations } from './animation-rebase'
import { assignSlot, declareSlot, isSlotHost, removeSlot } from './component-slots'
import { definitionOwner, templateMap } from './components'
import { migrateContainerAnimationTrack, type ContainerAnimationMigration } from './container-animation-migrate'
import {
  applySelectionWrap,
  configureSelectionWrapper,
  containerContentBounds,
  prepareSelectionWrap,
  selectionCommandAdmission,
} from './commands/selection-command'
import type { Editor } from './engine'
import { allParents, multiply, translate, type ParentMap } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { hasSketchGroupTint } from './layout-guard-helpers'
import { clearNonLayoutSizing } from './layout-sizing'
import { container, node, type DesignDocument, type DesignNode } from './model'
import { unbindNodeBindings } from './node-binding-unbind'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { frameCropPatches } from './selection-properties'

export type SlotCommandId =
  | 'convert-to-slot'
  | 'convert-slot-to-frame'
  | 'wrap-in-new-slot'
  | 'reset-slot'

export type DeclaredSlotRef = {
  componentId: string
  slotId: string
  targetId: string
  name: string
  targetKey: string
}

export type ResetSlotTarget = {
  instanceId: string
  slotId: string
  hostId?: string
}

export type SlotCommandCheck<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; reason: string }

const FORBIDDEN_SLOT_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SLOT_BUDGET = 128

const localeText = (locale: InterfaceLocale, zh: string, en: string): string =>
  ({ 'zh-CN': zh, en })[locale]

function isReadOnlyEditor(editor: Editor): boolean {
  return editor.readOnly || editor.state.busy || editor.interactionActive
}

function sanitizeSlotBaseName(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 112)
  if (!cleaned || FORBIDDEN_SLOT_KEYS.has(cleaned)) return fallback
  return cleaned
}

function allocateUniqueSlotIdentity(
  existing: Readonly<Record<string, { name: string; targetKey: string }>> | undefined,
  preferredName: string,
): { slotId: string; name: string } {
  const slots = existing ?? {}
  const usedNames = new Set(Object.values(slots).map(slot => slot.name))
  const base = sanitizeSlotBaseName(preferredName, 'Slot')
  let candidate = base
  let index = 2
  while (Object.hasOwn(slots, candidate) || usedNames.has(candidate)) {
    candidate = `${base} ${index++}`
  }
  return { slotId: candidate, name: candidate }
}

/** Resolve the declared component slot bound to `targetId`, if any. */
export function findDeclaredSlot(
  doc: DesignDocument,
  targetId: string,
  parents: ParentMap = allParents(doc),
): DeclaredSlotRef | undefined {
  const target = doc.nodes[targetId]
  if (!target || target.instance || target.instanceOrigin) return undefined
  const componentId = definitionOwner(doc, targetId, parents)
  if (!componentId || componentId === targetId) return undefined
  const slots = doc.nodes[componentId]?.component?.slots
  if (!slots) return undefined
  const targets = templateMap(doc, componentId)
  const targetKey = target.componentKey || targetId
  for (const [slotId, slot] of Object.entries(slots)) {
    if (slot.targetKey === targetKey || targets.get(slot.targetKey) === targetId) {
      return { componentId, slotId, targetId, name: slot.name, targetKey: slot.targetKey }
    }
  }
  return undefined
}

function declaredSlotNodeIds(doc: DesignDocument, componentId: string): Set<string> {
  const slots = doc.nodes[componentId]?.component?.slots
  const ids = new Set<string>()
  if (!slots) return ids
  const targets = templateMap(doc, componentId)
  for (const slot of Object.values(slots)) {
    const resolved = targets.get(slot.targetKey)
    if (resolved && doc.nodes[resolved]) ids.add(resolved)
  }
  return ids
}

function hasAncestorInSet(
  doc: DesignDocument,
  startId: string,
  stopId: string,
  parents: ParentMap,
  set: ReadonlySet<string>,
  includeStart: boolean,
): boolean {
  let at: string | undefined = includeStart ? startId : parents.get(startId)
  const seen = new Set<string>()
  while (at && at !== stopId && doc.nodes[at] && !seen.has(at)) {
    seen.add(at)
    if (set.has(at)) return true
    at = parents.get(at)
  }
  return false
}

function hasDescendantInSet(
  doc: DesignDocument,
  rootId: string,
  set: ReadonlySet<string>,
  includeRoot: boolean,
): boolean {
  const pending = includeRoot ? [rootId] : [...(doc.nodes[rootId]?.children ?? [])]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (set.has(id)) return true
    const children = doc.nodes[id]?.children
    if (children) pending.push(...children)
  }
  return false
}

function slotHasAssignedInstance(doc: DesignDocument, componentId: string, slotId: string): boolean {
  return Object.values(doc.nodes).some(
    n => n.instance?.componentId === componentId && Object.hasOwn(n.instance.slotContents ?? {}, slotId),
  )
}

export function canConvertToSlot(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): SlotCommandCheck<{ targetId: string; componentId: string }> {
  if (selection.length !== 1) return { ok: false, reason: 'select-one-container' }
  const targetId = selection[0]
  const target = doc.nodes[targetId]
  if (!target || !container(target) || target.kind === 'section' || target.instance || target.instanceOrigin || target.component || target.componentSet) {
    return { ok: false, reason: 'not-container-in-component' }
  }
  if (target.mask) {
    return { ok: false, reason: 'mask' }
  }
  const componentId = definitionOwner(doc, targetId, parents)
  if (!componentId || componentId === targetId) {
    return { ok: false, reason: 'not-in-component' }
  }
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, targetId, protectedScope) !== null ||
      protectedNodeReason(doc, componentId, protectedScope) !== null) {
    return { ok: false, reason: 'protected-page' }
  }
  if (isEffectivelyLocked(doc, targetId, parents) || isEffectivelyLocked(doc, componentId, parents)) {
    return { ok: false, reason: 'locked' }
  }
  if (findDeclaredSlot(doc, targetId, parents)) {
    return { ok: false, reason: 'already-slot' }
  }
  const comp = doc.nodes[componentId]?.component
  if (!comp) return { ok: false, reason: 'not-in-component' }
  if (Object.keys(comp.slots ?? {}).length >= SLOT_BUDGET) {
    return { ok: false, reason: 'budget-exceeded' }
  }
  const slotNodes = declaredSlotNodeIds(doc, componentId)
  if (hasAncestorInSet(doc, targetId, componentId, parents, slotNodes, false) ||
      hasDescendantInSet(doc, targetId, slotNodes, false)) {
    return { ok: false, reason: 'nested-slot' }
  }
  return { ok: true, targetId, componentId }
}

export function canConvertSelectionToSlot(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || isProtectedPage(editor.state.doc, editor.state.page)) return false
  return canConvertToSlot(editor.state.doc, editor.topSelection(true), editor.parentMap()).ok
}

export function convertSelectionToSlot(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || isProtectedPage(editor.state.doc, editor.state.page) || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const check = canConvertToSlot(doc, editor.topSelection(true), parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  const { targetId, componentId } = check
  const targetNode = doc.nodes[targetId]
  const compSlots = doc.nodes[componentId]?.component?.slots
  const { slotId, name } = allocateUniqueSlotIdentity(compSlots, targetNode?.name ?? 'Slot')
  const result = editor.change('转换为插槽', draft => {
    const target = draft.nodes[targetId]
    if (!target) return
    if (!target.componentKey) target.componentKey = target.id
    declareSlot(draft, targetId, name, slotId)
    if (draft.schemaVersion < 15) draft.schemaVersion = 15 as DesignDocument['schemaVersion']
  }, [targetId])
  return result.status === 'committed'
}

export function canConvertSlotToFrame(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): SlotCommandCheck<DeclaredSlotRef> {
  if (selection.length !== 1) return { ok: false, reason: 'select-one-slot' }
  const declared = findDeclaredSlot(doc, selection[0], parents)
  if (!declared) return { ok: false, reason: 'not-a-slot' }
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, declared.targetId, protectedScope) !== null ||
      protectedNodeReason(doc, declared.componentId, protectedScope) !== null) {
    return { ok: false, reason: 'protected-page' }
  }
  if (isEffectivelyLocked(doc, declared.targetId, parents) || isEffectivelyLocked(doc, declared.componentId, parents)) {
    return { ok: false, reason: 'locked' }
  }
  const target = doc.nodes[declared.targetId]
  if (target?.kind === 'group' && hasSketchGroupTint(target)) {
    return { ok: false, reason: 'group-tint' }
  }
  if (slotHasAssignedInstance(doc, declared.componentId, declared.slotId)) {
    return { ok: false, reason: 'assigned-instances' }
  }
  return { ok: true, ...declared }
}

export function convertSlotToFrame(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || isProtectedPage(editor.state.doc, editor.state.page) || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const check = canConvertSlotToFrame(doc, editor.topSelection(true), parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    } else if (check.reason === 'group-tint') {
      editor.notify('请先移除编组色调，再将编组转换为画框。', { key: 'groupTintConvertBlocked' })
    }
    return false
  }
  const beforeTarget = doc.nodes[check.targetId]
  let cropPatches: Record<string, Partial<DesignNode>> | undefined
  const unboundSizeAxes: ('width' | 'height')[] = []
  let childAnimRebase: [number, number] | undefined
  let groupAnimRebase: ContainerAnimationMigration | undefined
  if (beforeTarget?.kind === 'group' && beforeTarget.children.length) {
    const box = containerContentBounds(doc, check.targetId, parents)
    const nextWidth = Math.max(0.01, box.width)
    const nextHeight = Math.max(0.01, box.height)
    if (nextWidth !== beforeTarget.width) unboundSizeAxes.push('width')
    if (nextHeight !== beforeTarget.height) unboundSizeAxes.push('height')
    if (box.x !== 0 || box.y !== 0) childAnimRebase = [-box.x, -box.y]
    groupAnimRebase = {
      boxShift: { x: box.x, y: box.y },
      beforeTransform: [...beforeTarget.transform],
      nextWidth,
      nextHeight,
    }
    cropPatches = frameCropPatches(doc, check.targetId, {
      transform: multiply(beforeTarget.transform, translate(box.x, box.y)),
      width: nextWidth,
      height: nextHeight,
    })
  }
  const result = editor.change('将插槽转换为画框', draft => {
    removeSlot(draft, check.componentId, check.slotId)
    const comp = draft.nodes[check.componentId]?.component
    if (comp?.slots && !Object.keys(comp.slots).length) delete comp.slots
    const target = draft.nodes[check.targetId]
    if (target && target.kind === 'group') {
      if (cropPatches) {
        for (const [nodeId, patch] of Object.entries(cropPatches)) {
          const item = draft.nodes[nodeId]
          if (item) Object.assign(item, patch)
        }
      }
      if (unboundSizeAxes.length) unbindNodeBindings(target, unboundSizeAxes)
      if (childAnimRebase) {
        rebaseNodeAnimations(draft, target.children, translate(childAnimRebase[0], childAnimRebase[1]))
      }
      target.kind = 'frame'
      delete target.graphic
      migrateContainerAnimationTrack(draft, check.targetId, target, groupAnimRebase)
    }
  }, [check.targetId])
  return result.status === 'committed'
}

export function canWrapInNewSlot(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): SlotCommandCheck<{ componentId: string; roots: string[] }> {
  if (!selection.length) return { ok: false, reason: 'no-selection' }
  const roots = [...new Set(selection)].filter(id => Boolean(doc.nodes[id]))
  if (!roots.length) return { ok: false, reason: 'no-selection' }
  let componentId: string | undefined
  for (const id of roots) {
    const n = doc.nodes[id]
    if (!n || n.instanceOrigin || n.component || n.componentSet || n.kind === 'section' || n.kind === 'slice') {
      return { ok: false, reason: 'invalid-target' }
    }
    const parentId = parents.get(id)
    const owner = parentId ? definitionOwner(doc, parentId, parents) : undefined
    if (!owner || owner === id) return { ok: false, reason: 'not-in-component' }
    if (componentId && componentId !== owner) return { ok: false, reason: 'different-components' }
    componentId = owner
    if (isEffectivelyLocked(doc, id, parents)) return { ok: false, reason: 'locked' }
  }
  if (!componentId) return { ok: false, reason: 'not-in-component' }
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, componentId, protectedScope) !== null ||
      roots.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) {
    return { ok: false, reason: 'protected-page' }
  }
  if (isEffectivelyLocked(doc, componentId, parents)) return { ok: false, reason: 'locked' }
  const comp = doc.nodes[componentId]?.component
  if (!comp) return { ok: false, reason: 'not-in-component' }
  if (Object.keys(comp.slots ?? {}).length >= SLOT_BUDGET) {
    return { ok: false, reason: 'budget-exceeded' }
  }
  const slotNodes = declaredSlotNodeIds(doc, componentId)
  for (const id of roots) {
    if (hasAncestorInSet(doc, id, componentId, parents, slotNodes, false) ||
        hasDescendantInSet(doc, id, slotNodes, true)) {
      return { ok: false, reason: 'nested-slot' }
    }
  }
  const admitted = selectionCommandAdmission(doc, roots, 'wrap', parents)
  if (!admitted.ok) return { ok: false, reason: admitted.code }
  return { ok: true, componentId, roots }
}

export function wrapSelectionInNewSlot(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || isProtectedPage(editor.state.doc, editor.state.page) || !commitPendingEdits(editor)) return false
  const before = editor.state.doc
  const parents = editor.parentMap(before)
  const roots = editor.topSelection(true)
  const check = canWrapInNewSlot(before, roots, parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  const locale = interfacePreference.getSnapshot().locale
  const plan = prepareSelectionWrap(before, check.roots, { fresh: true })
  const wrapper = node('frame', 0, 0, plan.width, plan.height)
  configureSelectionWrapper(wrapper, plan)
  wrapper.fills = []
  wrapper.componentKey = wrapper.id
  const defaultLabel = localeText(locale, '插槽', 'Slot')
  const { slotId, name } = allocateUniqueSlotIdentity(before.nodes[check.componentId]?.component?.slots, defaultLabel)
  wrapper.name = name
  const result = editor.change('包裹到新插槽', draft => {
    applySelectionWrap(draft, plan, wrapper)
    declareSlot(draft, wrapper.id, name, slotId)
    if (draft.schemaVersion < 15) draft.schemaVersion = 15 as DesignDocument['schemaVersion']
  }, [wrapper.id])
  return result.status === 'committed'
}

function findSlotHostId(doc: DesignDocument, instanceId: string, targetKey: string): string | undefined {
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin?.owner === instanceId && candidate.instanceOrigin.key === targetKey) {
      return candidate.id
    }
  }
  return undefined
}

function resolveSingleSlotEntry(
  doc: DesignDocument,
  selectedId: string,
  parents: ParentMap,
): ResetSlotTarget[] {
  const selected = doc.nodes[selectedId]
  if (!selected) return []
  // Case 1: Selected node is an outer component instance with assigned slot entries.
  // If this instance has no assigned slots of its own, continue checking Case 3
  // because it may itself be user-authored slot content inside an outer slot.
  if (selected.instance && !selected.instanceOrigin) {
    const compSlots = doc.nodes[selected.instance.componentId]?.component?.slots ?? {}
    const entries: ResetSlotTarget[] = []
    for (const slotId of Object.keys(selected.instance.slotContents ?? {})) {
      const decl = compSlots[slotId]
      if (!decl) continue
      entries.push({
        instanceId: selected.id,
        slotId,
        hostId: findSlotHostId(doc, selected.id, decl.targetKey),
      })
    }
    if (entries.length) return entries
  }
  // Case 2: Selected node is a slot host inside an instance.
  if (isSlotHost(doc, selectedId) && selected.instanceOrigin) {
    const instanceId = selected.instanceOrigin.owner
    const inst = doc.nodes[instanceId]?.instance
    const compSlots = inst ? doc.nodes[inst.componentId]?.component?.slots : undefined
    if (inst && compSlots) {
      for (const [slotId, decl] of Object.entries(compSlots)) {
        if (decl.targetKey === selected.instanceOrigin.key && Object.hasOwn(inst.slotContents ?? {}, slotId)) {
          return [{ instanceId, slotId, hostId: selectedId }]
        }
      }
    }
  }
  // Case 3: Selected node is authored slot content (or descendant of slot content) inside a slot host.
  const seen = new Set<string>()
  let childId: string | undefined = selectedId
  while (childId && doc.nodes[childId] && !seen.has(childId)) {
    seen.add(childId)
    const parentId = parents.get(childId)
    if (parentId && isSlotHost(doc, parentId)) {
      const host = doc.nodes[parentId]
      const origin = host?.instanceOrigin
      const inst = origin ? doc.nodes[origin.owner]?.instance : undefined
      const compSlots = inst ? doc.nodes[inst.componentId]?.component?.slots : undefined
      if (origin && inst && compSlots) {
        for (const [slotId, decl] of Object.entries(compSlots)) {
          const roots = inst.slotContents?.[slotId]
          if (decl.targetKey === origin.key && Array.isArray(roots) && roots.includes(childId)) {
            return [{ instanceId: origin.owner, slotId, hostId: parentId }]
          }
        }
      }
    }
    childId = parentId
  }
  return []
}

export function canResetSlot(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): SlotCommandCheck<{ targets: ResetSlotTarget[] }> {
  if (!selection.length) return { ok: false, reason: 'no-selection' }
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (selection.some(id => doc.nodes[id] && protectedNodeReason(doc, id, protectedScope) !== null)) {
    return { ok: false, reason: 'protected-page' }
  }
  const deduped = new Map<string, ResetSlotTarget>()
  for (const id of selection) {
    for (const target of resolveSingleSlotEntry(doc, id, parents)) {
      deduped.set(`${target.instanceId}\0${target.slotId}`, target)
    }
  }
  const targets = [...deduped.values()]
  if (!targets.length) return { ok: false, reason: 'no-populated-slot' }
  for (const target of targets) {
    if (protectedNodeReason(doc, target.instanceId, protectedScope) !== null ||
        (target.hostId && protectedNodeReason(doc, target.hostId, protectedScope) !== null)) {
      return { ok: false, reason: 'protected-page' }
    }
    if (isEffectivelyLocked(doc, target.instanceId, parents)) return { ok: false, reason: 'locked' }
    if (target.hostId && isEffectivelyLocked(doc, target.hostId, parents)) return { ok: false, reason: 'locked' }
    const roots = doc.nodes[target.instanceId]?.instance?.slotContents?.[target.slotId] ?? []
    for (const rootId of roots) {
      if (!doc.nodes[rootId]) continue
      if (isEffectivelyLocked(doc, rootId, parents)) {
        return { ok: false, reason: 'locked' }
      }
      for (const descendantId of nodeSubtreeIds(doc, rootId)) {
        if (doc.nodes[descendantId]?.locked) {
          return { ok: false, reason: 'locked' }
        }
      }
    }
  }
  return { ok: true, targets }
}

function nodeSubtreeIds(doc: DesignDocument, rootId: string): Set<string> {
  const result = new Set<string>()
  const pending = [rootId]
  while (pending.length) {
    const id = pending.pop()
    if (!id || result.has(id)) continue
    result.add(id)
    const children = doc.nodes[id]?.children
    if (children) pending.push(...children)
  }
  return result
}

export function resetSelectionSlot(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || isProtectedPage(editor.state.doc, editor.state.page) || !commitPendingEdits(editor)) return false
  const before = editor.state.doc
  const parents = editor.parentMap(before)
  const selection = editor.state.selection
  const check = canResetSlot(before, selection, parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  const releasedSubtrees = new Set<string>()
  for (const target of check.targets) {
    const roots = before.nodes[target.instanceId]?.instance?.slotContents?.[target.slotId] ?? []
    for (const rootId of roots) {
      if (!before.nodes[rootId]) continue
      for (const id of nodeSubtreeIds(before, rootId)) releasedSubtrees.add(id)
    }
  }
  const selectionWasInsideReleased = selection.some(id => releasedSubtrees.has(id))
  const nextSelection = selectionWasInsideReleased
    ? [...new Set(check.targets.map(target => target.hostId ?? target.instanceId))]
    : selection
  const result = editor.change('重置插槽', draft => {
    const touchedInstances = new Set<string>()
    for (const target of check.targets) {
      const releasedRoots = [...(draft.nodes[target.instanceId]?.instance?.slotContents?.[target.slotId] ?? [])]
      // `assignSlot(..., null)` already rebases released root animations from
      // host-local to page world coordinates; do not rebase a second time.
      assignSlot(draft, target.instanceId, target.slotId, null)
      touchedInstances.add(target.instanceId)
      for (const rootId of releasedRoots) {
        const released = draft.nodes[rootId]
        if (!released) continue
        if (released.sizing) {
          const cleaned = clearNonLayoutSizing(released.sizing)
          if (cleaned) released.sizing = cleaned
          if (released.sizing.alignSelf !== null) {
            released.sizing = { ...released.sizing, alignSelf: null }
          }
        }
      }
    }
    for (const instanceId of touchedInstances) {
      const inst = draft.nodes[instanceId]?.instance
      if (inst?.slotContents && !Object.keys(inst.slotContents).length) {
        delete inst.slotContents
      }
    }
  }, nextSelection)
  return result.status === 'committed'
}

export function slotCommandReason(
  command: SlotCommandId,
  editor: Editor,
  locale: InterfaceLocale,
): string | undefined {
  if (isReadOnlyEditor(editor)) {
    return editor.readOnly
      ? localeText(locale, '当前文档处于只读模式，无法修改插槽', 'Document is read-only; slots cannot be edited')
      : localeText(locale, '当前正在执行其他操作，请稍后再试', 'Another operation is in progress')
  }
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) {
    return localeText(locale, '受保护页面或外部只读组件库不可修改', 'Protected pages and external read-only libraries cannot be modified')
  }
  const parents = editor.parentMap(doc)
  const top = editor.topSelection(true)
  if (command === 'convert-to-slot') {
    const check = canConvertToSlot(doc, top, parents)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return localeText(locale, '受保护页面或外部只读组件库不可修改', 'Protected pages and external read-only libraries cannot be modified')
    if (check.reason === 'mask') return localeText(locale, '蒙版容器不能转换为插槽', 'Mask containers cannot be converted to slots')
    if (check.reason === 'locked') return localeText(locale, '所选图层或主组件已锁定', 'The selection or main component is locked')
    if (check.reason === 'already-slot') return localeText(locale, '所选容器已经是插槽', 'The selected container is already a slot')
    if (check.reason === 'nested-slot') return localeText(locale, '不支持嵌套插槽', 'Slots cannot be nested')
    return localeText(locale, '请选择主组件内的单个容器图层', 'Select one container inside a main component')
  }
  if (command === 'convert-slot-to-frame') {
    const check = canConvertSlotToFrame(doc, top, parents)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return localeText(locale, '受保护页面或外部只读组件库不可修改', 'Protected pages and external read-only libraries cannot be modified')
    if (check.reason === 'locked') return localeText(locale, '所选插槽或主组件已锁定', 'The slot or main component is locked')
    if (check.reason === 'assigned-instances') return localeText(locale, '请先重置或分离已填充此插槽的实例', 'Reset or detach instances using this slot first')
    if (check.reason === 'group-tint') return localeText(locale, '请先移除编组色调，再转换为画框', 'Remove group tints before converting to a frame')
    return localeText(locale, '请选择主组件内已声明的插槽', 'Select a declared slot inside a main component')
  }
  if (command === 'wrap-in-new-slot') {
    const check = canWrapInNewSlot(doc, top, parents)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return localeText(locale, '受保护页面或外部只读组件库不可修改', 'Protected pages and external read-only libraries cannot be modified')
    if (check.reason === 'locked') return localeText(locale, '所选图层或主组件已锁定', 'The selection or main component is locked')
    if (check.reason === 'nested-slot') return localeText(locale, '不支持嵌套插槽', 'Slots cannot be nested')
    return localeText(locale, '请选择主组件内的一个或多个子图层', 'Select one or more child layers inside a main component')
  }
  const check = canResetSlot(doc, editor.state.selection, parents)
  if (check.ok) return undefined
  if (check.reason === 'protected-page') return localeText(locale, '受保护页面或外部只读组件库不可修改', 'Protected pages and external read-only libraries cannot be modified')
  if (check.reason === 'locked') return localeText(locale, '所选实例或插槽内容已锁定', 'The selected instance or slot content is locked')
  return localeText(locale, '请选择包含已填充插槽的组件实例、插槽宿主或插槽内容', 'Select an instance, slot host, or slot content with assigned slot contents')
}
