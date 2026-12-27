import { resourceLimits } from './resource-budget'
import { collectFlattenTargets } from './shape-builder'
import { copyFlattenStyleMetadata, evaluateBooleanContainer, flattenEditableNetworks, flattenMixedOperands, pickFlattenStyleDonor } from './commands/flatten-command'
import { remapReplacedNodeReferences } from './commands/node-replacement-refs'
import { runOutlineCommand } from './commands/outline-command'
import { bakePaintsForTarget, bakeStrokesForTarget } from './commands/paint-bake'
import { isSlotHost } from './component-slots'
import { type DesignNode, type Point, container, defaultSizing, localizedGeneratedName, node } from './model'
import { cloneValue } from './draft'
import { allParents, worldMatrix, multiply, tryInverse, bounds, contoursToNetwork } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { replaceSlotRoots } from './node-edit-guards'
import { cleanupDeletedNodeMetadata } from './pattern-source-cleanup'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { isSketchHotspot } from './sketch-hotspot'
import { pruneDeletedSliceIncludedLayerIds } from './slice-ref-maintenance'
import type { Editor } from './engine'

export class GeometryCancelled extends Error {}

type GeometryActions = {
  editor: Editor
  disposed: () => boolean
  runGeometry: (payload: unknown) => Promise<Point[][][]>
}

const GEOMETRY_TEXT: Record<
  InterfaceLocale,
  {
    readOnly: string
    locked: string
    flattenSameParent: string
    flattenUnsupported: string
    flattenNoShapes: string
    flattenLimit: (limit: number) => string
    flattenBusy: string
    flattenLabel: string
    flattenDocChanged: string
    flattenNoOutline: string
    divideNoOutline: string
    geometryInvalidTransform: string
    geometrySameParent: string
    geometrySelection: string
    geometryRepeatUnsupported: string
    geometryMaskUnsupported: string
    geometryBusy: string
    geometryLabel: string
    geometryDocChanged: string
  }
> = {
  'zh-CN': {
    readOnly: '当前文档为只读',
    locked: '所选图层已锁定',
    flattenSameParent: '展平需要选择同一容器内的图层',
    flattenUnsupported: '切片和组件不能展平',
    flattenNoShapes: '没有可展平的形状',
    flattenLimit: limit => `一次最多展平 ${limit} 个形状`,
    flattenBusy: '正在展平…',
    flattenLabel: '展平',
    flattenDocChanged: '文档已发生变化，请重新展平',
    flattenNoOutline: '展平没有产生轮廓',
    divideNoOutline: '分割没有产生轮廓',
    geometryInvalidTransform: '父级变换不可逆，无法执行几何运算',
    geometrySameParent: '几何运算需要选择同一容器内的图层',
    geometrySelection: '请选择形状或矢量图层',
    geometryRepeatUnsupported: '布尔操作内部的重复需先显式展开',
    geometryMaskUnsupported: '请先将蒙版内容转换为独立矢量',
    geometryBusy: '正在计算几何…',
    geometryLabel: '矢量几何运算',
    geometryDocChanged: '文档已发生变化，请重新执行几何操作',
  },
  en: {
    readOnly: 'Read-only document cannot be modified.',
    locked: 'Locked layers cannot be modified by geometry operations.',
    flattenSameParent: 'Select layers in the same container to flatten them.',
    flattenUnsupported: 'Slices and components cannot be flattened.',
    flattenNoShapes: 'Select a shape to flatten.',
    flattenLimit: limit => `Flatten up to ${limit} shapes at a time.`,
    flattenBusy: 'Flattening…',
    flattenLabel: 'Flatten',
    flattenDocChanged: 'Document changed; please flatten again.',
    flattenNoOutline: 'Flattening produced no outline.',
    divideNoOutline: 'Divide produced no outlines.',
    geometryInvalidTransform: 'Parent transform is singular and cannot be used for geometry operations.',
    geometrySameParent: 'Select layers in the same container for this operation.',
    geometrySelection: 'Select a shape or vector layer.',
    geometryRepeatUnsupported: 'Bake repeated layers before running boolean or divide operations.',
    geometryMaskUnsupported: 'Convert masked layers to independent vectors first.',
    geometryBusy: 'Calculating geometry…',
    geometryLabel: 'Vector Operation',
    geometryDocChanged: 'Document changed; please run the geometry operation again.',
  },
}

/** Bake the selection into one vector. A single boolean uses its own
 * operation (including per-subpath booleanOperandOperation overrides and
 * nested booleans). A boolean mixed with other layers is baked first, then unioned. */
export async function flattenSelection({ editor, disposed, runGeometry }: GeometryActions, stack: 'back' | 'front' = 'back') {
  if (disposed() || editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  if (disposed() || editor.state.busy || editor.interactionActive) return
  const { locale } = interfacePreference.getSnapshot()
  const text = GEOMETRY_TEXT[locale]
  if (editor.readOnly) {
    editor.notify(text.readOnly, { key: 'geometryReadOnly' })
    return
  }
  const doc = editor.state.doc
  const parents = allParents(doc)
  if (
    editor.selectionSplitsLocked() ||
    editor.state.selection.some(id => doc.nodes[id] && isEffectivelyLocked(doc, id, parents))
  ) {
    editor.notify(text.locked, { key: 'geometryLocked' })
    return
  }
  const ids = editor.topSelection()
  if (!ids.length) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (isProtectedPage(doc, editor.state.page) || ids.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) {
    editor.notify(text.readOnly, { key: 'geometryReadOnly' })
    return
  }
  const parent = parents.get(ids[0])
  if (!parent || ids.some(id => parents.get(id) !== parent)) {
    editor.notify(text.flattenSameParent, { key: 'flattenSameParent' })
    return
  }
  if (ids.some(id => {
    const n = doc.nodes[id]
    return !n || n.kind === 'slice' || !!n.instance || !!n.instanceOrigin || !!n.component || !!n.componentSet || isSketchHotspot(doc, n)
  })) {
    editor.notify(text.flattenUnsupported, { key: 'flattenUnsupported' })
    return
  }
  const siblings = doc.nodes[parent]?.children || doc.pages.find(page => page.id === parent)?.children
  if (!siblings) return
  const ordered = [...ids].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  const { sources, consumed, preserved, preservedSet, preservedTransforms, only } = collectFlattenTargets(doc, ordered, parent, parents)
  const mixed = consumed.length > 1 && consumed.some(id => !!doc.nodes[id].booleanOperation)
  const maxSources = resourceLimits().maxShapeBuilderSources
  if (!sources.length || !consumed.length || sources.length > maxSources) {
    editor.notify(
      sources.length > maxSources ? text.flattenLimit(maxSources) : text.flattenNoShapes,
      sources.length > maxSources ? { key: 'flattenLimit', limit: maxSources } : { key: 'flattenNoShapes' },
    )
    return
  }
  const named = doc.nodes[consumed[consumed.length - 1]]
  const front = doc.nodes[sources[sources.length - 1]]
  const before = doc
  const epoch = editor.sessionGeneration
  const current = () => !disposed() && editor.sessionGeneration === epoch
  editor.set({ busy: true, message: text.flattenBusy })
  try {
    if (!current()) return
    const singleBoolean = !mixed && !!only?.booleanOperation && only.children.length > 0
    let contours: Point[][] = []
    let fillRule: 'nonzero' | 'evenodd' = 'evenodd'
    if (!mixed && !singleBoolean) {
      const flattened = flattenEditableNetworks(doc, sources, parent, parents, named, front)
      if ('message' in flattened) { editor.notify(flattened.message); return }
      const vector = flattened.vector
      const position = siblings.indexOf(stack === 'front' ? named.id : consumed[0])
      editor.change(text.flattenLabel, next => {
        if ((vector.mask || vector.fills.some(p => p.transform != null) || vector.strokes.some(s => s.paint.transform != null)) && next.schemaVersion < 4) {
          next.schemaVersion = 4
        }
        const removedIds = new Set<string>()
        const removeTree = (id: string) => {
          if (preservedSet.has(id)) return
          for (const child of [...(next.nodes[id]?.children || [])]) removeTree(child)
          removedIds.add(id)
          delete next.nodes[id]
        }
        const list = next.nodes[parent]?.children || next.pages.find(page => page.id === parent)?.children
        if (!list) return
        next.nodes[vector.id] = vector
        for (const pid of preserved) {
          const pnode = next.nodes[pid]
          const t = preservedTransforms.get(pid)
          if (pnode && t) pnode.transform = t
        }
        list.splice(Math.max(position, 0), 0, vector.id, ...preserved)
        if (isSlotHost(next, parent)) {
          replaceSlotRoots(next, parent, consumed, [vector.id, ...preserved])
        }
        if (consumed.length === 1) {
          remapReplacedNodeReferences(next, consumed[0], vector.id, {
            remapAnimations: true,
            sourceNode: before.nodes[consumed[0]],
          })
        }
        for (const id of consumed) {
          const at = list.indexOf(id)
          if (at >= 0) list.splice(at, 1)
          removeTree(id)
        }
        if (consumed.length > 1) {
          pruneDeletedSliceIncludedLayerIds(next, removedIds, before)
        }
        cleanupDeletedNodeMetadata(next, removedIds)
      }, [vector.id])
      return
    }
    if (singleBoolean && only) {
      const evaluated = await evaluateBooleanContainer(
        doc,
        only,
        parents,
        payload => runGeometry(payload),
        parent,
        { skipLocked: true },
      )
      if (!current()) return
      contours = evaluated.rings
      fillRule = evaluated.fillRule
    } else {
      const inputs = await flattenMixedOperands(
        doc,
        consumed,
        parents,
        payload => runGeometry(payload),
        parent,
        { skipLocked: true },
      )
      if (!current()) return
      if (!inputs.length || inputs.length > maxSources) {
        editor.notify(
          inputs.length > maxSources ? text.flattenLimit(maxSources) : text.flattenNoShapes,
          inputs.length > maxSources ? { key: 'flattenLimit', limit: maxSources } : { key: 'flattenNoShapes' },
        )
        return
      }
      const results = await runGeometry({ operation: 'union', nodes: inputs })
      contours = results[0] || []
    }
    if (!current()) return
    if (editor.state.doc !== before) throw new Error(text.flattenDocChanged)
    if (!contours.length) {
      editor.notify(text.flattenNoOutline, { key: 'flattenNoOutline' })
      return
    }
    const box = bounds(contours.flat())
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) {
      editor.notify(text.flattenNoOutline, { key: 'flattenNoOutline' })
      return
    }
    const vector = node('vector', box.x, box.y, Math.max(0.01, box.width), Math.max(0.01, box.height))
    vector.name = named.name
    vector.network = contoursToNetwork(contours.map(ring => ring.map(point => ({ x: point.x - box.x, y: point.y - box.y }))))
    vector.network.fillRule = fillRule
    // A live boolean owns its appearance: subtracting a blue hole from a red
    // base must stay red, and a hollow stroked Figma boolean must stay hollow.
    // For an ordinary mixed selection, prefer top-most visible fills/strokes.
    const styled = only?.booleanOperation && only.children.length ? only : undefined
    const fillDonor = styled
      ? (styled.fills.some(f => f.visible) || styled.strokes.some(s => s.visible && s.paint.visible) ? styled : pickFlattenStyleDonor(doc, sources, named, front, 'fill', styled))
      : pickFlattenStyleDonor(doc, sources, named, front, 'fill')
    const strokeDonor = styled
      ? (styled.strokes.some(s => s.visible && s.paint.visible) || styled.fills.some(f => f.visible) ? styled : pickFlattenStyleDonor(doc, sources, named, front, 'stroke', styled))
      : pickFlattenStyleDonor(doc, sources, named, front, 'stroke')
    vector.fills = bakePaintsForTarget(doc, parent, parents, fillDonor, fillDonor.fills, vector)
    vector.strokes = bakeStrokesForTarget(doc, parent, parents, strokeDonor, strokeDonor.strokes, vector)
    vector.opacity = named.opacity
    vector.blend = named.blend
    vector.effects = cloneValue(named.effects)
    copyFlattenStyleMetadata(vector, named, fillDonor, strokeDonor)
    const position = siblings.indexOf(stack === 'front' ? named.id : consumed[0])
    editor.change(text.flattenLabel, next => {
      if ((vector.mask || vector.fills.some(p => p.transform != null) || vector.strokes.some(s => s.paint.transform != null)) && next.schemaVersion < 4) {
        next.schemaVersion = 4
      }
      const removedIds = new Set<string>()
      const removeTree = (id: string) => {
        if (preservedSet.has(id)) return
        for (const child of [...(next.nodes[id]?.children || [])]) removeTree(child)
        removedIds.add(id)
        delete next.nodes[id]
      }
      const list = next.nodes[parent]?.children || next.pages.find(page => page.id === parent)?.children
      if (!list) return
      // Insert at the original sibling slot before removing the selected
      // layers, as with a selection wrapper.
      next.nodes[vector.id] = vector
      for (const pid of preserved) {
        const pnode = next.nodes[pid]
        const t = preservedTransforms.get(pid)
        if (pnode && t) pnode.transform = t
      }
      list.splice(Math.max(position, 0), 0, vector.id, ...preserved)
      if (isSlotHost(next, parent)) {
        replaceSlotRoots(next, parent, consumed, [vector.id, ...preserved])
      }
      if (consumed.length === 1) {
        remapReplacedNodeReferences(next, consumed[0], vector.id, {
          remapAnimations: true,
          sourceNode: before.nodes[consumed[0]],
        })
      }
      for (const id of consumed) {
        const at = list.indexOf(id)
        if (at >= 0) list.splice(at, 1)
        removeTree(id)
      }
      if (consumed.length > 1) {
        pruneDeletedSliceIncludedLayerIds(next, removedIds, before)
      }
      cleanupDeletedNodeMetadata(next, removedIds)
    }, [vector.id])
  } catch (error) {
    if (current()) editor.notify(error instanceof Error ? error.message : String(error))
  } finally {
    if (current()) editor.set({ busy: false })
  }
}
export async function applyGeometry(
  { editor, disposed, runGeometry }: GeometryActions,
  operation: NonNullable<DesignNode['booleanOperation']> | 'outline' | 'divide',
  options?: { convertPrimitives?: boolean },
) {
  if (disposed()) return
  if (operation !== 'outline' && operation !== 'divide') {
    if (editor.state.busy || editor.interactionActive) return
    if (!commitPendingEdits(editor)) return
    if (disposed() || editor.state.busy || editor.interactionActive) return
    editor.group(false, operation)
    return
  }
  if (editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  if (disposed() || editor.state.busy || editor.interactionActive) return
  const { locale } = interfacePreference.getSnapshot()
  const text = GEOMETRY_TEXT[locale]
  if (editor.readOnly) {
    editor.notify(text.readOnly, { key: 'geometryReadOnly' })
    return
  }
  const initialDoc = editor.state.doc
  const initialParents = allParents(initialDoc)
  const initialProtectedScope = createProtectedNodeScope(initialDoc, initialParents)
  if (
    editor.selectionSplitsLocked() ||
    editor.state.selection.some(id => initialDoc.nodes[id] && isEffectivelyLocked(initialDoc, id, initialParents))
  ) {
    editor.notify(text.locked, { key: 'geometryLocked' })
    return
  }
  if (
    isProtectedPage(initialDoc, editor.state.page) ||
    editor.state.selection.some(id => initialDoc.nodes[id] && protectedNodeReason(initialDoc, id, initialProtectedScope) !== null)
  ) {
    editor.notify(text.readOnly, { key: 'geometryReadOnly' })
    return
  }
  if (operation === 'outline') {
    await runOutlineCommand({
      doc: () => editor.state.doc,
      selection: () => editor.topSelection(),
      page: () => editor.state.page,
      disposed: () => disposed(),
      epoch: () => editor.sessionGeneration,
      busy: message => editor.set({ busy: true, message: message === '正在计算几何…' ? text.geometryBusy : message }),
      idle: () => editor.set({ busy: false }),
      notify: message => editor.notify(message),
      runGeometry: payload => runGeometry(payload),
      commit: (label, mutate, selection) => {
        editor.change(label === '矢量几何运算' ? text.geometryLabel : label, draft => { mutate(draft) }, selection)
      },
    }, options)
    return
  }
  const ids = editor.topSelection(),
    d = editor.state.doc
  if (ids.length < 2) return
  const parents = allParents(d),
    parent = parents.get(ids[0])
  if (!parent || ids.some((id) => !parents.get(id))) return
  if (ids.some((id) => parents.get(id) !== parent)) {
    editor.notify(text.geometrySameParent, { key: 'geometrySameParent' })
    return
  }
  if (ids.some((id) => isEffectivelyLocked(d, id, parents))) {
    editor.notify(text.locked, { key: 'geometryLocked' })
    return
  }
  if (ids.some((id) => {
    const n = d.nodes[id]
    return !n || isEffectivelyHidden(d, id, parents) || container(n) || n.kind === 'text' || n.kind === 'slice' ||
      !!n.connector || !!n.instance || !!n.instanceOrigin || !!n.component || !!n.componentSet || isSketchHotspot(d, n)
  })) {
    editor.notify(text.geometrySelection, { key: 'geometrySelection' })
    return
  }
  if (ids.some((id) => !!d.nodes[id]?.repeat)) {
    editor.notify(text.geometryRepeatUnsupported, { key: 'geometryRepeatUnsupported' })
    return
  }
  if (ids.some((id) => !!d.nodes[id]?.mask || !!d.nodes[id]?.maskType)) {
    editor.notify(text.geometryMaskUnsupported, { key: 'geometryMaskUnsupported' })
    return
  }
  const siblings = d.nodes[parent]?.children || d.pages.find((p) => p.id === parent)?.children
  if (!siblings) return
  ids.sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  const position = Math.min(...ids.map((id) => siblings.indexOf(id)))
  const parentMatrix = worldMatrix(d, parent, parents)
  const invParentMatrix = tryInverse(parentMatrix)
  if (!invParentMatrix) {
    editor.notify(text.geometryInvalidTransform, { key: 'geometryInvalidTransform' })
    return
  }
  const parentNode = d.nodes[parent]
  const inLayoutParent = !!parentNode?.layout && parentNode.layout.mode !== 'none'
  const donor = d.nodes[ids[0]]
  const before = d, epoch = editor.sessionGeneration
  const current = () => !disposed() && editor.sessionGeneration === epoch
  editor.set({ busy: true, message: text.geometryBusy })
  try {
    if (!current()) return
    const payload = {
      operation,
      nodes: ids.map((id) => ({ ...d.nodes[id], transform: worldMatrix(d, id, parents) })),
    }
    const results = await runGeometry(payload)
    if (!current()) return
    if (editor.state.doc !== before) throw new Error(text.geometryDocChanged)
    const replacements: DesignNode[] = []
    for (const result of results) {
      if (!result.length) continue
      const box = bounds(result.flat())
      if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) continue
      const n = node('vector', box.x, box.y, Math.max(0.01, box.width), Math.max(0.01, box.height))
      n.name = localizedGeneratedName(locale, '构建区域', 'Shape')
      n.network = contoursToNetwork(result.map((ps) => ps.map((p) => ({ x: p.x - box.x, y: p.y - box.y }))))
      const localTransform = multiply(invParentMatrix, n.transform)
      if (!localTransform.every(Number.isFinite)) continue
      n.transform = localTransform
      n.fills = bakePaintsForTarget(d, parent, parents, donor, donor.fills, n)
      n.strokes = bakeStrokesForTarget(d, parent, parents, donor, donor.strokes, n)
      n.opacity = donor.opacity
      n.blend = donor.blend
      n.effects = cloneValue(donor.effects)
      if (inLayoutParent && donor.sizing?.absolute) {
        n.sizing = { ...defaultSizing(), absolute: true }
      }
      replacements.push(n)
    }
    if (!replacements.length) {
      editor.notify(text.divideNoOutline, { key: 'divideNoOutline' })
      return
    }
    editor.change(
      text.geometryLabel,
      (next) => {
        if (
          replacements.some(r => r.fills.some(p => p.transform != null) || r.strokes.some(s => s.paint.transform != null)) &&
          next.schemaVersion < 4
        ) {
          next.schemaVersion = 4
        }
        const nextParents = allParents(next)
        const list = next.nodes[parent]?.children || next.pages.find((p) => p.id === parent)?.children
        if (!list) return
        for (const n of replacements) next.nodes[n.id] = n
        list.splice(Math.max(position, 0), 0, ...replacements.map((n) => n.id))
        if (isSlotHost(next, parent)) {
          replaceSlotRoots(next, parent, ids, replacements.map((n) => n.id))
        }
        const removedIds = new Set<string>()
        for (const id of ids) {
          const idParent = nextParents.get(id)
          const idList = idParent ? (next.nodes[idParent]?.children || next.pages.find((p) => p.id === idParent)?.children) : undefined
          const at = idList ? idList.indexOf(id) : -1
          if (idList && at >= 0) idList.splice(at, 1)
          removedIds.add(id)
          delete next.nodes[id]
        }
        pruneDeletedSliceIncludedLayerIds(next, removedIds, before)
        cleanupDeletedNodeMetadata(next, removedIds)
      },
      replacements.map((n) => n.id),
    )
  } catch (e) {
    if (current() && !(e instanceof GeometryCancelled)) {
      editor.notify(e instanceof Error ? e.message : String(e))
    }
  } finally {
    if (current()) editor.set({ busy: false })
  }
}
