/** Deterministic, conservative geometry inference. A preview is data, never an edit.
 * Work is bounded to 1,000 inspected nodes; each sibling list is sorted once per
 * candidate axis. Existing hierarchy is retained instead of guessing semantics. */
import { rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { referenceHash } from './automation/context'
import { SelectionCommandError } from './commands/selection-command'
import { cloneValue } from './draft'
import { allParents, multiply, translate } from './geometry'
import { hasDirectMaskChild, hasSketchGroupTint } from './layout-guard-helpers'
import { container, defaultLayout, defaultSizing, type AutoLayout, type DesignDocument, type DesignNode } from './model'
import { unbindNodeProperties } from './node-bindings'
import { slotRootAssignment } from './node-edit-guards'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { frameCropPatches } from './selection-properties'
import { utf8ByteLength } from './shared/encoding'
import { isSketchHotspot } from './sketch-hotspot'
import { deleteSketchNodeBinding, sketchOrdinaryGroupBinding } from './sketch-node-bindings'

export const LAYOUT_SUGGESTION_LIMIT = 1000
const EPS = 1e-9
/** Optional view metadata; never part of document changes or fingerprint input. */
export type LayoutSuggestionText =
  | { key: 'horizontal' | 'vertical' | 'grid' | 'nested' | 'wrapped' | 'preserve-coordinates' | 'independent-containers' | 'wrapped-compatible' | 'grid-versus-wrap' | 'ancestor-excluded' }
  | { key: 'subtree-excluded' | 'explicit-edit-required' | 'ambiguous-geometry'; frameName: string }
  | { key: 'frame-layout'; frameName: string; mode: AutoLayout['mode']; gap: number; align: AutoLayout['align'] }
export type LayoutSuggestionChange = { frameId: string; layout: AutoLayout; order: string[] }
export type LayoutSuggestion = { id: string; label: string; confidence: number; explanation: string[]; changes: LayoutSuggestionChange[]; display?: { label: LayoutSuggestionText; explanation: LayoutSuggestionText[] } }
export type LayoutSuggestionPreview = { frameId: string; fingerprint: string; revision?: number; inspectedNodes: number; suggestions: LayoutSuggestion[]; warnings: string[]; warningDisplay?: LayoutSuggestionText[] }
const near = (a: number, b: number) => Math.abs(a - b) <= EPS
const uniform = (values: number[]) => values.length === 0 || values.every(v => near(v, values[0]))
const fixed = (n: DesignNode) => (!n.sizing || (n.sizing.width === 'fixed' && n.sizing.height === 'fixed'))
const axisAligned = (n: DesignNode) => n.transform.slice(0, 4).every((v, i) => v === (i === 0 || i === 3 ? 1 : 0))
const NON_GEOMETRY_BINDING_EXACT = new Set([
  'opacity', 'visible', 'text', 'fontSize', 'cornerRadius', 'layout', 'layoutGrid',
])
const NON_GEOMETRY_BINDING_PREFIX =
  /^(?:fills|strokes|strokeWeights|effects|radii|textStyle|textRuns|layout|layoutGrid|layoutGrids|componentOverrides|componentVariants)\./
const hasBoundLayoutRule = (n: DesignNode) =>
  Object.keys(n.bindings || {}).some(path => path === 'layout' || path.startsWith('layout.'))
const hasBoundLayoutGeometry = (n: DesignNode) =>
  Object.keys(n.bindings || {}).some(path =>
    !NON_GEOMETRY_BINDING_EXACT.has(path) &&
    !NON_GEOMETRY_BINDING_PREFIX.test(path) &&
    !path.startsWith('fig') &&
    !path.startsWith('sketch'),
  )
const hasSpecialChildSizing = (n: DesignNode) =>
  !!n.sizing && (
    n.sizing.alignSelf != null ||
    n.sizing.justifySelf != null ||
    (n.sizing.columnSpan ?? 1) !== 1 ||
    (n.sizing.rowSpan ?? 1) !== 1 ||
    n.sizing.columnStart != null ||
    n.sizing.rowStart != null
  )
type LayoutBox = { x: number; y: number; width: number; height: number }
type BoxReader = (n: DesignNode) => LayoutBox
const nodeBox: BoxReader = n => ({ x: n.transform[4], y: n.transform[5], width: n.width, height: n.height })
function boundsOf(nodes: DesignNode[], boxOf: BoxReader = nodeBox) {
  return nodes.reduce((b, n) => {
    const box = boxOf(n)
    return {
      x: Math.min(b.x, box.x),
      y: Math.min(b.y, box.y),
      right: Math.max(b.right, box.x + box.width),
      bottom: Math.max(b.bottom, box.y + box.height),
    }
  }, { x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity })
}
function padding(frame: DesignNode, nodes: DesignNode[], boxOf: BoxReader = nodeBox): AutoLayout['padding'] | undefined {
  const b = boundsOf(nodes, boxOf)
  if (frame.kind === 'group') {
    const width = b.right - b.x, height = b.bottom - b.y
    return [b.x, b.y, width, height].every(Number.isFinite) && width > 0 && height > 0 && width <= 1e7 && height <= 1e7
      ? [0, 0, 0, 0]
      : undefined
  }
  const values: AutoLayout['padding'] = [b.y, frame.width - b.right, frame.height - b.bottom, b.x]
  return values.every(v => Number.isFinite(v) && v >= 0 && v <= 1e5) ? values : undefined
}
function stack(frame: DesignNode, children: DesignNode[], axis: 0 | 1, boxOf: BoxReader): LayoutSuggestionChange | undefined {
  const coord = (n: DesignNode, ax: number) => ax === 0 ? boxOf(n).x : boxOf(n).y
  const extent = (n: DesignNode, ax: number) => ax === 0 ? boxOf(n).width : boxOf(n).height
  const order = [...children].sort((a, b) => coord(a, axis) - coord(b, axis) || a.id.localeCompare(b.id))
  const gaps = order.slice(1).map((n, i) => coord(n, axis) - coord(order[i], axis) - extent(order[i], axis))
  if (!uniform(gaps) || gaps.some(g => g < 0 || g > 1e5)) return
  const cross = 1 - axis
  const align = (['start', 'center', 'end'] as const).find((_, i) => uniform(order.map(n => coord(n, cross) + extent(n, cross) * i / 2)))
  const pad = padding(frame, order, boxOf)
  if (!align || !pad) return
  return { frameId: frame.id, order: order.map(n => n.id), layout: { ...defaultLayout(), mode: axis === 0 ? 'horizontal' : 'vertical', gap: gaps[0] ?? 0, lineGap: 0, padding: pad, align } }
}
function grid(frame: DesignNode, children: DesignNode[], boxOf: BoxReader): LayoutSuggestionChange | undefined {
  // Rectangular regular grids only. Sparse, overlapping or spanning grids need
  // a human choice of topology and are deliberately not silently repacked.
  const order = [...children].sort((a, b) => boxOf(a).y - boxOf(b).y || boxOf(a).x - boxOf(b).x || a.id.localeCompare(b.id))
  if (!uniform(order.map(n => boxOf(n).width)) || !uniform(order.map(n => boxOf(n).height))) return
  const rows: DesignNode[][] = []
  for (const n of order) {
    if (!rows.length || !near(boxOf(rows[rows.length - 1][0]).y, boxOf(n).y)) rows.push([])
    rows[rows.length - 1].push(n)
  }
  const cols = rows[0].length
  if (rows.length < 2 || rows.length > 64 || cols < 2 || cols > 64 || rows.some(row => row.length !== cols)) return
  const xs = rows[0].map(n => boxOf(n).x)
  if (rows.some(row => row.some((n, i) => !near(boxOf(n).x, xs[i])))) return
  const itemW = boxOf(order[0]).width, itemH = boxOf(order[0]).height
  const gaps = xs.slice(1).map((x, i) => x - xs[i] - itemW)
  const ys = rows.map(row => boxOf(row[0]).y), lineGaps = ys.slice(1).map((y, i) => y - ys[i] - itemH)
  const pad = padding(frame, order, boxOf)
  if (!pad || !uniform(gaps) || !uniform(lineGaps) || [...gaps, ...lineGaps].some(v => v < 0 || v > 1e5)) return
  const tracks = itemW >= 0 && itemW <= 1e5 && itemH >= 0 && itemH <= 1e5
    ? {
        gridColumns: Array.from({ length: cols }, () => ({ mode: 'fixed' as const, value: itemW })),
        gridRows: Array.from({ length: rows.length }, () => ({ mode: 'fixed' as const, value: itemH })),
      }
    : {}
  return { frameId: frame.id, order: rows.flat().map(n => n.id), layout: { ...defaultLayout(), mode: 'grid', columns: cols, gap: gaps[0], lineGap: lineGaps[0], padding: pad, ...tracks } }
}
function inspect(doc: DesignDocument, frameId: string): DesignNode[] {
  const root = doc.nodes[frameId]
  if (!root || !container(root)) throw new Error('Select an existing frame or group to preview layout')
  if (root.kind === 'section') throw new SelectionCommandError('invalid_parent', 'Sections do not support Auto Layout')
  const result: DesignNode[] = [], seen = new Set<string>(), pending = [frameId]
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) throw new Error('Repeated or cyclic layout hierarchy')
    seen.add(id)
    if (seen.size > LAYOUT_SUGGESTION_LIMIT) throw new Error(`Layout suggestion is limited to ${LAYOUT_SUGGESTION_LIMIT} nodes`)
    const n = doc.nodes[id]
    if (!n) throw new Error('Missing layout child')
    if (![...n.transform, n.width, n.height].every(Number.isFinite) || n.width <= 0 || n.height <= 0) throw new Error('Invalid layout geometry')
    result.push(n)
    if (seen.size + pending.length + n.children.length > LAYOUT_SUGGESTION_LIMIT) throw new Error(`Layout suggestion is limited to ${LAYOUT_SUGGESTION_LIMIT} nodes`)
    pending.push(...n.children)
  }
  const protectedReason = protectedNodeReason(doc, frameId, createProtectedNodeScope(doc))
  if (protectedReason === 'library' || protectedReason === 'page') {
    throw new SelectionCommandError(
      'protected_page',
      protectedReason === 'library'
        ? 'External library components cannot be modified by layout suggestions'
        : 'Protected pages cannot be modified by layout suggestions',
    )
  }
  return result
}
export function previewLayoutSuggestion(doc: DesignDocument, frameId: string): LayoutSuggestionPreview {
  const nodes = inspect(doc, frameId), warnings: string[] = [], warningDisplay: LayoutSuggestionText[] = [], changes: LayoutSuggestionChange[] = []
  // SHA-256 covers the complete subtree without echoing text, fonts or image
  // payloads into the preview. Dispatcher/UI revision guards are also mandatory.
  const snapshot = JSON.stringify(nodes)
  if (snapshot.length > 8 * 1024 * 1024 || utf8ByteLength(snapshot) > 8 * 1024 * 1024) throw new Error('Layout preview exceeds the 8 MiB fingerprint budget')
  const fingerprint = referenceHash(snapshot)
  const parents = allParents(doc), ancestors = new Set<string>()
  let currentId = frameId
  for (let id = parents.get(currentId); id && doc.nodes[id]; id = parents.get(currentId)) {
    if (ancestors.has(id)) throw new Error('Cyclic layout ancestry')
    ancestors.add(id)
    const slotOwner = slotRootAssignment(doc, currentId, id)
    if (slotOwner) {
      let bridge: string | undefined = id
      while (bridge && doc.nodes[bridge]) {
        const bridgeNode: DesignNode = doc.nodes[bridge]
        if (bridgeNode.locked || !bridgeNode.visible) {
          return { frameId, fingerprint, inspectedNodes: nodes.length, suggestions: [], warnings: ['Locked, hidden or component ancestor: subtree left unchanged'], warningDisplay: [{ key: 'ancestor-excluded' }] }
        }
        if (bridge === slotOwner.ownerId) break
        bridge = parents.get(bridge)
        if (bridge) {
          if (ancestors.has(bridge)) throw new Error('Cyclic layout ancestry')
          ancestors.add(bridge)
        }
      }
      currentId = slotOwner.ownerId
      continue
    }
    const ancestor = doc.nodes[id]
    if (ancestor.locked || !ancestor.visible || ancestor.instance || ancestor.component || ancestor.componentSet || ancestor.instanceOrigin)
      return { frameId, fingerprint, inspectedNodes: nodes.length, suggestions: [], warnings: ['Locked, hidden or component ancestor: subtree left unchanged'], warningDisplay: [{ key: 'ancestor-excluded' }] }
    currentId = id
  }
  const excluded = new Set<string>()
  const warningById = new Map<string, { text: string; display: LayoutSuggestionText }>()
  for (const frame of nodes) {
    if (excluded.has(frame.id) || frame.locked || !frame.visible || frame.instance || frame.component || frame.componentSet || frame.instanceOrigin) {
      frame.children.forEach(id => excluded.add(id))
      if (container(frame)) {
        warningById.set(frame.id, {
          text: `${frame.name}: locked, hidden or component subtree left unchanged`,
          display: { key: 'subtree-excluded', frameName: frame.name },
        })
      }
    }
  }
  const candidateById = new Map<string, LayoutSuggestionChange>()
  const materializedBoxById = new Map<string, LayoutBox>()
  const boxOf: BoxReader = n => materializedBoxById.get(n.id) ?? nodeBox(n)
  let rootGrid: LayoutSuggestionChange | undefined
  // Evaluate containers bottom-up so converted child groups contribute their
  // materialized content bounds when inferring parent containers.
  for (let i = nodes.length - 1; i >= 0; i--) {
    const frame = nodes[i]
    if (excluded.has(frame.id) || frame.locked || !frame.visible || frame.instance || frame.component || frame.componentSet || frame.instanceOrigin) continue
    if (!container(frame) || frame.children.length < 2) continue
    if (frame.kind === 'section') {
      warningById.set(frame.id, { text: `${frame.name}: sections do not support Auto Layout`, display: { key: 'explicit-edit-required', frameName: frame.name } }); continue
    }
    if (frame.mask || frame.booleanOperation || hasDirectMaskChild(doc, frame) || hasSketchGroupTint(frame)) {
      warningById.set(frame.id, { text: `${frame.name}: masked children or group tint require explicit layout editing`, display: { key: 'explicit-edit-required', frameName: frame.name } }); continue
    }
    if (hasBoundLayoutGeometry(frame) || hasBoundLayoutRule(frame) || frame.board || frame.connector || frame.textPath || (frame.kind === 'group' && frame.repeat)) {
      warningById.set(frame.id, { text: `${frame.name}: bound or dependent layout geometry requires explicit layout editing`, display: { key: 'explicit-edit-required', frameName: frame.name } }); continue
    }
    if (frame.layout && frame.layout.mode !== 'none') continue
    const children = frame.children
      .map(id => doc.nodes[id])
      .filter(n => n.visible && !n.sizing?.absolute && n.kind !== 'slice' && !isSketchHotspot(doc, n))
    if (children.length < 2) continue
    if (!fixed(frame) || (frame.kind === 'group' && !axisAligned(frame)) || children.some(n => n.locked || !fixed(n) || !axisAligned(n) || hasSpecialChildSizing(n) || hasBoundLayoutGeometry(n) || n.board || n.connector || n.textPath)) {
      warningById.set(frame.id, { text: `${frame.name}: locked, transformed or responsive children require explicit layout editing`, display: { key: 'explicit-edit-required', frameName: frame.name } }); continue
    }
    const candidate = stack(frame, children, 0, boxOf) ?? stack(frame, children, 1, boxOf) ?? grid(frame, children, boxOf)
    if (!candidate) {
      warningById.set(frame.id, { text: `${frame.name}: irregular spacing, overlap or ambiguous geometry; no automatic rearrangement`, display: { key: 'ambiguous-geometry', frameName: frame.name } }); continue
    }
    if (frame.kind === 'group') {
      const b = boundsOf(children, boxOf)
      materializedBoxById.set(frame.id, {
        x: frame.transform[4] + b.x,
        y: frame.transform[5] + b.y,
        width: Math.max(0.01, b.right - b.x),
        height: Math.max(0.01, b.bottom - b.y),
      })
    }
    if (candidate.layout.mode === 'grid' && frame.id === frameId) rootGrid = candidate
    candidateById.set(frame.id, candidate)
  }
  for (const frame of nodes) {
    const warning = warningById.get(frame.id)
    if (warning) { warnings.push(warning.text); warningDisplay.push(warning.display) }
    const candidate = candidateById.get(frame.id)
    if (candidate) changes.push(candidate)
  }
  const suggestions: LayoutSuggestion[] = changes.length ? [{ id: 'preserve-geometry', label: changes.length > 1 ? 'Nested layouts' : changes[0].layout.mode, confidence: 1, explanation: ['Regular geometry matches to numerical precision; coordinates and sizes are preserved.', 'Existing nested containers are inferred independently; hidden and absolute children retain their slots.', ...changes.map(c => `${doc.nodes[c.frameId].name}: ${c.layout.mode}, gap ${c.layout.gap}, alignment ${c.layout.align}`)], changes }] : []
  if (rootGrid) suggestions.push({ id: 'wrapped-rows', label: 'Wrapped rows', confidence: 0.85, explanation: ['The same regular geometry also fits wrapped horizontal rows.', 'Choose grid for stable columns, or wrap for flow that adapts to available width.'], changes: changes.map(c => {
    if (c !== rootGrid) return c
    const { gridColumns: _gridColumns, gridRows: _gridRows, ...baseLayout } = c.layout
    return { ...c, layout: { ...baseLayout, mode: 'horizontal', wrap: true, columns: 1 } }
  }) })
  // Attach display descriptors only after inference has produced unchanged raw API data.
  for (const suggestion of suggestions) {
    suggestion.display = suggestion.id === 'wrapped-rows'
      ? { label: { key: 'wrapped' }, explanation: [{ key: 'wrapped-compatible' }, { key: 'grid-versus-wrap' }] }
      : { label: { key: changes.length > 1 ? 'nested' : changes[0].layout.mode as 'horizontal' | 'vertical' | 'grid' }, explanation: [
        { key: 'preserve-coordinates' }, { key: 'independent-containers' },
        ...changes.map(c => ({ key: 'frame-layout' as const, frameName: doc.nodes[c.frameId].name, mode: c.layout.mode, gap: c.layout.gap, align: c.layout.align })),
      ] }
  }
  return { frameId, fingerprint, inspectedNodes: nodes.length, suggestions, warnings, warningDisplay }
}
/** Never trusts client-provided patches. Recompute and compare the preview before
 * applying a named candidate inside the caller's single native undo boundary. */
export function applyLayoutSuggestion(doc: DesignDocument, frameId: string, fingerprint: string, suggestionId: string): string[] {
  const preview = previewLayoutSuggestion(doc, frameId)
  if (preview.fingerprint !== fingerprint) throw new Error('Layout preview is stale; preview again before applying')
  const selected = preview.suggestions.find(s => s.id === suggestionId)
  if (!selected) throw new Error('Unknown or unavailable layout suggestion')
  // Apply deepest containers first so converted child groups materialize their
  // real content bounds before any enclosing group materializes its own box.
  for (let i = selected.changes.length - 1; i >= 0; i--) {
    const change = selected.changes[i]
    const frame = doc.nodes[change.frameId], flow = new Set(change.order)
    if (frame.kind === 'section') throw new SelectionCommandError('invalid_parent', 'Sections do not support Auto Layout')
    if (frame.mask || frame.booleanOperation) throw new SelectionCommandError('unsupported_layout_topology', 'Boolean and mask containers cannot be converted to Auto Layout')
    if (hasDirectMaskChild(doc, frame)) throw new SelectionCommandError('unsupported_layout_topology', 'Containers with masked children cannot be flattened into Auto Layout')
    if (hasSketchGroupTint(frame)) throw new SelectionCommandError('unsupported_layout_topology', 'Remove the group tints before converting this group to a frame.')
    if (hasBoundLayoutGeometry(frame) || hasBoundLayoutRule(frame) || frame.board || frame.connector || frame.textPath || (frame.kind === 'group' && (frame.repeat || !axisAligned(frame)))) {
      throw new SelectionCommandError('unsupported_layout_topology', 'Bound or dependent layout geometry is not supported by this command')
    }
    const beforeGroup = frame.kind === 'group' ? cloneValue(frame) : undefined
    if (frame.kind === 'group') {
      const flowNodes = change.order.map(id => doc.nodes[id]).filter((n): n is DesignNode => !!n)
      if (flowNodes.length) {
        const b = boundsOf(flowNodes, nodeBox)
        const nextWidth = Math.max(0.01, b.right - b.x)
        const nextHeight = Math.max(0.01, b.bottom - b.y)
        const prevWidth = frame.width, prevHeight = frame.height
        const rebased = frameCropPatches(doc, frame.id, {
          transform: multiply(frame.transform, translate(b.x, b.y)),
          width: nextWidth,
          height: nextHeight,
        })
        for (const [nodeId, patch] of Object.entries(rebased)) Object.assign(doc.nodes[nodeId], patch)
        const changedAxes: ('width' | 'height')[] = []
        if (nextWidth !== prevWidth) changedAxes.push('width')
        if (nextHeight !== prevHeight) changedAxes.push('height')
        if (changedAxes.length) unbindNodeProperties(frame, changedAxes)
        if (b.x !== 0 || b.y !== 0) rebaseNodeAnimations(doc, frame.children, translate(-b.x, -b.y))
      }
      if (frame.blend === 'pass-through') frame.blend = 'normal'
    }
    frame.kind = 'frame'
    frame.layout = change.layout
    deleteSketchNodeBinding(doc, frame, sketchOrdinaryGroupBinding)
    if ((change.layout.gridColumns?.length || change.layout.gridRows?.length) && doc.schemaVersion < 38) {
      doc.schemaVersion = 38
    }
    for (const childId of frame.children) {
      const child = doc.nodes[childId]
      if (child && isSketchHotspot(doc, child) && !child.sizing?.absolute) {
        child.sizing = { ...defaultSizing(), ...child.sizing, absolute: true }
      }
    }
    if (beforeGroup) {
      rebaseNodeLocalGeometryAnimations(doc, beforeGroup, frame, { syncNetwork: false })
      for (const clip of doc.animations ?? []) {
        for (const track of clip.tracks) {
          if (track.nodeId !== frame.id) continue
          for (const kf of track.keyframes) kf.value.kind = 'frame'
          for (const kf of track.authoredKeyframes ?? []) kf.value.kind = 'frame'
        }
      }
    }
    let at = 0
    frame.children = frame.children.map(id => flow.has(id) ? change.order[at++] : id)
  }
  return selected.changes.map(c => c.frameId)
}
