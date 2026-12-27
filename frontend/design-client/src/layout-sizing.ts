import { cloneValue } from './draft'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { readSketchNodeBinding } from './sketch-node-bindings'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { applyWholeTextStyle } from './text'
import { defaultLayout, defaultSizing, type AutoLayout, type DesignDocument, type DesignNode, type Sizing } from './model'
import { setLayoutProperties, switchToGridLayout } from './layout-properties'

export type SizingAxis = 'width' | 'height'
export type SizingNotice = { axis: SizingAxis; layerId: string; layerName: string }
export type SizingEditOptions = { figma?: boolean; parentId?: string; wrapText?: boolean }

/** Remaining main-axis space a Relative child references after padding, gaps
 * and fixed/fill siblings; cross-axis percentages keep the padded capacity. */
export function relativeBase(doc: DesignDocument, parent: DesignNode, node: DesignNode, axis: SizingAxis): number {
  const layout = parent.layout
  if (!layout || layout.mode === 'none' || node.sizing?.absolute) return parent[axis]
  const padding = axis === 'width'
    ? layout.padding[1] + layout.padding[3]
    : layout.padding[0] + layout.padding[2]
  const capacity = parent[axis] - padding
  const mainAxis = layout.mode === 'horizontal' ? 'width' : layout.mode === 'vertical' ? 'height' : undefined
  if (!mainAxis || mainAxis !== axis || readSketchNodeBinding(doc, parent, 'sketchStack') !== 'true') return capacity
  const siblings = parent.children
    .filter(id => id !== node.id)
    .map(id => doc.nodes[id])
    .filter((sibling): sibling is DesignNode => !!sibling && sibling.visible && !sibling.sizing?.absolute && sibling.kind !== 'slice')
  const flowCount = siblings.length + (parent.children.includes(node.id) ? 1 : 0)
  let remaining = capacity - layout.gap * Math.max(0, flowCount - 1)
  for (const sibling of siblings) {
    const mode = sibling.sizing?.[axis]
    if (mode === 'relative') continue
    if (mode === 'fill') {
      remaining -= axis === 'width'
        ? (sibling.sizing?.minWidth ?? 0.01)
        : (sibling.sizing?.minHeight ?? 0.01)
    } else remaining -= sibling[axis]
  }
  return remaining
}

/** Convert a fixed child axis to Sketch's relative percentage without changing
 * its current resolved size. */
export function sketchRelativeRatio(
  doc: DesignDocument,
  node: DesignNode,
  axis: SizingAxis,
  parentId: string | undefined,
): number | undefined {
  const parent = parentId ? doc.nodes[parentId] : undefined
  if (!parent) return undefined
  const capacity = relativeBase(doc, parent, node, axis)
  if (!(capacity > 0) || !Number.isFinite(capacity)) return undefined
  const ratio = node[axis] / capacity
  return Number.isFinite(ratio) && ratio >= 0 && ratio <= 100 ? ratio : undefined
}

export function relativeSizingForParent(doc: DesignDocument, node: DesignNode, parent: DesignNode | undefined, saved: Sizing): Sizing {
  const next: Sizing = { ...defaultSizing(), ...saved, absolute: false }
  const hasLayout = !!parent?.layout && parent.layout.mode !== 'none'
  for (const axis of ['width', 'height'] as const) {
    const ratioKey = axis === 'width' ? 'widthRatio' : 'heightRatio'
    if (saved[axis] === 'relative') {
      const base = parent ? relativeBase(doc, parent, node, axis) : 0
      const ratio = base > 0 && Number.isFinite(base) ? node[axis] / base : NaN
      if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 100) next[ratioKey] = ratio
      else {
        next[axis] = 'fixed'
        delete next[ratioKey]
      }
    } else {
      if (!hasLayout && next[axis] === 'fill') next[axis] = 'fixed'
      delete next[ratioKey]
    }
  }
  return next
}

/** One shared sizing contract for LayoutPanel, Inspector, MultiSelection and
 * Canvas Alt+double-click. Text width changes sync wrap, and in Figma a flow
 * child set to Fill switches a Hug parent axis to Fixed in the same edit. */
export function applyNodeSizing(
  doc: DesignDocument,
  node: DesignNode,
  patch: Partial<Sizing>,
  options: SizingEditOptions = {},
): SizingNotice | undefined {
  const next = { ...defaultSizing(), ...node.sizing, ...patch }
  // Explicit `undefined` clears a grid placement/alignment override by
  // removing the key instead of serializing a divergent null sentinel.
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete (next as unknown as Record<string, unknown>)[key]
  }
  // Preserve explicit clears across separate grid edits. Ordinary sizing
  // keeps native null defaults for lossless file round trips.
  for (const key of ['alignSelf', 'justifySelf'] as const) {
    if (node.sizing && !Object.hasOwn(node.sizing, key) && !Object.hasOwn(patch, key)) Reflect.deleteProperty(next, key)
  }
  // Switching to absolute positioning detaches the node from flow/grid tracks:
  // pin flow-only axes to fixed and clear grid placement consistently with absoluteSizing().
  if (next.absolute) {
    if (next.width === 'fill' || next.width === 'relative') next.width = 'fixed'
    if (next.height === 'fill' || next.height === 'relative') next.height = 'fixed'
    clearGridPlacement(next)
  }
  // Any non-relative axis must not keep an orphan ratio that later locks the
  // schema floor, alters Sketch export, or overrides authored sizing (#4620).
  if (next.width !== 'relative') delete next.widthRatio
  if (next.height !== 'relative') delete next.heightRatio
  if (node.kind === 'text' && (patch.width !== undefined || (next.absolute && node.sizing?.width !== next.width)) && options.wrapText !== false) {
    applyWholeTextStyle(node, { wrap: next.width !== 'hug' })
  }
  node.sizing = next
  if (!options.figma || next.absolute) return undefined
  const parent = options.parentId ? doc.nodes[options.parentId] : undefined
  if (!parent?.layout || parent.layout.mode === 'none') return undefined
  let notice: SizingNotice | undefined
  for (const axis of ['width', 'height'] as const) {
    if (patch[axis] !== 'fill' || parent.sizing?.[axis] !== 'hug') continue
    const parentSizing = { ...defaultSizing(), ...parent.sizing, [axis]: 'fixed' }
    if (axis === 'width') delete parentSizing.widthRatio
    else delete parentSizing.heightRatio
    parent.sizing = parentSizing
    notice ??= { axis, layerId: parent.id, layerName: parent.name }
  }
  return notice
}

/** Both Figma flow directions support Wrap; pin the newly constrained axis. */
export function applyLayoutMode(
  node: DesignNode,
  mode: AutoLayout['mode'],
  sketch = false,
  doc?: DesignDocument,
): SizingNotice | undefined {
  const previousMode = node.layout?.mode
  if (mode === 'grid') {
    setLayoutProperties(node, { mode: 'grid' }, sketch)
    if (node.layout && doc) {
      const children = node.children
        .map(id => doc.nodes[id])
        .filter((child): child is DesignNode => !!child)
      switchToGridLayout(node.layout, previousMode, children)
    }
  } else {
    setLayoutProperties(node, { mode }, sketch)
  }
  if (sketch || !node.layout) return undefined
  if (mode === 'horizontal' || mode === 'vertical') return node.layout.wrap ? applyLayoutWrap(node, true) : undefined
  return applyLayoutWrap(node, false)
}

/** Enabling Wrap on a Hug container in Figma pins its main axis to Fixed. */
export function applyLayoutWrap(node: DesignNode, wrap: boolean, figma = true): SizingNotice | undefined {
  if (!figma) {
    const patch: Partial<AutoLayout> = wrap
      ? {
          wrap: true,
          ...(node.layout?.align === 'stretch' ? { align: 'start' } : {}),
        }
      : { wrap: false, alignContent: undefined, sketchWrapAlignment: undefined }
    setLayoutProperties(node, patch, true)
    return undefined
  }
  if (!wrap) {
    node.layout = { ...defaultLayout(), ...node.layout, wrap: false }
    delete node.layout.alignContent
    delete node.layout.sketchWrapAlignment
    return undefined
  }
  const mode = node.layout?.mode
  if (mode !== 'horizontal' && mode !== 'vertical') return undefined
  const axis = mode === 'vertical' ? 'height' : 'width'
  setLayoutProperties(node, { wrap: true }, false)
  if (node.sizing?.[axis] !== 'hug') return undefined
  const sizing = { ...defaultSizing(), ...node.sizing, [axis]: 'fixed' as const }
  if (axis === 'width') delete sizing.widthRatio
  else delete sizing.heightRatio
  node.sizing = sizing
  return { axis, layerId: node.id, layerName: node.name }
}

export function notifySizingFixed(editor: Editor, notice: SizingNotice | undefined) {
  if (!notice) return
  const axis = notice.axis === 'width' ? '宽度' : '高度'
  editor.notify(`${axis}已设为固定：${notice.layerName}`, {
    key: 'sizingSetToFixed', axis: notice.axis, layerName: notice.layerName,
  })
}

const RESPONSIVE_SIZING_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '修改响应式尺寸',
  en: 'Change Responsive Sizing',
}

/** Canvas Alt/Option+double-click edge/corner Fill for an in-flow child.
 * Setting both width and height from a corner handle commits atomically. */
export function fillFlowAxes(
  editor: Editor,
  id: string,
  parentId: string,
  axes: readonly SizingAxis[],
  figma: boolean,
) {
  if (!axes.length) return
  const patch: Partial<Sizing> = {}
  for (const axis of axes) patch[axis] = 'fill'
  const notices: SizingNotice[] = []
  const { locale } = interfacePreference.getSnapshot()
  editor.updateProperties([id], (node, doc) => {
    const notice = applyNodeSizing(doc, node, patch, { figma, parentId })
    if (notice) notices.push(notice)
  }, RESPONSIVE_SIZING_LABEL[locale])
  notifySizingFixed(editor, notices[0])
}

/** Canvas Alt/Option+double-click edge Fill for an in-flow child. */
export function fillFlowAxis(editor: Editor, id: string, parentId: string, axis: SizingAxis, figma: boolean) {
  fillFlowAxes(editor, id, parentId, [axis], figma)
}

function fixedSizing(sizing: DesignNode['sizing']): Sizing {
  const next: Sizing = { ...(sizing ?? defaultSizing()) }
  if (next.width === 'fill' || next.width === 'relative') {
    next.width = 'fixed'
    delete next.widthRatio
  }
  if (next.height === 'fill' || next.height === 'relative') {
    next.height = 'fixed'
    delete next.heightRatio
  }
  next.absolute = false
  return next
}

/** Remove grid-only child placement overrides in place. Spans fall back to
 * defaultSizing()'s single track; explicit starts and inline alignment are
 * deleted. Returns whether anything changed. */
export function clearGridPlacement(sizing: Sizing): boolean {
  let changed = false
  if ('columnStart' in sizing) {
    delete sizing.columnStart
    changed = true
  }
  if ('rowStart' in sizing) {
    delete sizing.rowStart
    changed = true
  }
  if ('justifySelf' in sizing) {
    delete sizing.justifySelf
    changed = true
  }
  if (sizing.columnSpan !== undefined && sizing.columnSpan !== 1) {
    sizing.columnSpan = 1
    changed = true
  }
  if (sizing.rowSpan !== undefined && sizing.rowSpan !== 1) {
    sizing.rowSpan = 1
    changed = true
  }
  return changed
}

/** Clear flow-only modes, absolute pinning, orphan ratios and grid placement
 * when a layer no longer lives in an active layout parent. Returns null when
 * already clean. */
export function clearNonLayoutSizing(sizing: DesignNode['sizing']): Sizing | null {
  if (!sizing) return null
  const next: Sizing = { ...sizing }
  let changed = false
  if (next.width === 'fill' || next.width === 'relative') {
    next.width = 'fixed'
    changed = true
  }
  if (next.height === 'fill' || next.height === 'relative') {
    next.height = 'fixed'
    changed = true
  }
  if (next.widthRatio !== undefined) {
    delete next.widthRatio
    changed = true
  }
  if (next.heightRatio !== undefined) {
    delete next.heightRatio
    changed = true
  }
  if (next.absolute) {
    next.absolute = false
    changed = true
  }
  if (clearGridPlacement(next)) changed = true
  return changed ? next : null
}

export function absoluteSizing(sizing: DesignNode['sizing']): Sizing {
  const next = fixedSizing(sizing)
  next.absolute = true
  clearGridPlacement(next)
  return next
}

/** Rebase stale constraint reference frames and strip incompatible layout/grid
 * placement fields when pasted roots enter a destination container (#7094). */
export function reconcilePastedRoots(
  doc: DesignDocument,
  placed: readonly string[],
  destinationNode: DesignNode | undefined,
  cleanSizing: boolean,
): void {
  const layoutMode = destinationNode?.layout?.mode
  const destinationHasLayout = !!layoutMode && layoutMode !== 'none'
  for (const id of placed) {
    const n = doc.nodes[id]
    if (!n) continue
    if (n.constraints) {
      n.constraints = { ...n.constraints, referenceWidth: null, referenceHeight: null }
    }
    if (!cleanSizing || !n.sizing) continue
    if (!destinationHasLayout) {
      const sizing = clearNonLayoutSizing(n.sizing)
      if (sizing) n.sizing = sizing
    } else if (layoutMode !== 'grid') {
      const next: Sizing = { ...n.sizing }
      if (clearGridPlacement(next)) n.sizing = next
    }
  }
}

/** Transfer parent-level layout sizing from combined component variants onto
 * the new non-layout component set section, and strip non-layout sizing from
 * the reparented member variants (#7018). */
export function hoistVariantSetLayoutSizing(
  parentNode: DesignNode | undefined,
  set: DesignNode,
  members: readonly DesignNode[],
) {
  const parentFlows = !!parentNode?.layout && parentNode.layout.mode !== 'none'
  if (parentFlows && members.length > 0) {
    const allAbsolute = members.every(member => !!member.sizing?.absolute)
    if (allAbsolute) {
      const next = absoluteSizing(set.sizing)
      clearGridPlacement(next)
      set.sizing = next
      if (members.length === 1 && members[0].constraints) {
        set.constraints = { ...members[0].constraints }
      }
    } else if (parentNode.layout?.mode === 'grid') {
      const flowMembers = members.filter(member => !member.sizing?.absolute)
      if (flowMembers.length > 0) {
        const safeSpan = (value: number | undefined): number =>
          typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1
        const maxColSpan = Math.max(1, ...flowMembers.map(member => safeSpan(member.sizing?.columnSpan)))
        const maxRowSpan = Math.max(1, ...flowMembers.map(member => safeSpan(member.sizing?.rowSpan)))
        const allFillW = flowMembers.every(member => member.sizing?.width === 'fill')
        const allFillH = flowMembers.every(member => member.sizing?.height === 'fill')
        const single = flowMembers.length === 1 ? flowMembers[0].sizing : undefined
        const validColStart = typeof single?.columnStart === 'number' && Number.isFinite(single.columnStart) && single.columnStart >= 1
          ? Math.floor(single.columnStart) : undefined
        const validRowStart = typeof single?.rowStart === 'number' && Number.isFinite(single.rowStart) && single.rowStart >= 1
          ? Math.floor(single.rowStart) : undefined
        if (
          allFillW ||
          allFillH ||
          maxColSpan > 1 ||
          maxRowSpan > 1 ||
          validColStart !== undefined ||
          validRowStart !== undefined ||
          single?.alignSelf !== undefined ||
          single?.justifySelf !== undefined
        ) {
          const next: Sizing = {
            ...defaultSizing(),
            width: allFillW ? 'fill' : 'fixed',
            height: allFillH ? 'fill' : 'fixed',
            columnSpan: maxColSpan,
            rowSpan: maxRowSpan,
          }
          if (validColStart !== undefined) next.columnStart = validColStart
          if (validRowStart !== undefined) next.rowStart = validRowStart
          if (single?.alignSelf !== undefined) next.alignSelf = single.alignSelf
          if (single?.justifySelf !== undefined) next.justifySelf = single.justifySelf
          set.sizing = next
        }
      }
    } else {
      const flowMembers = members.filter(member => !member.sizing?.absolute)
      if (flowMembers.length === 1 && flowMembers[0].sizing) {
        const source = flowMembers[0].sizing
        const next: Sizing = { ...defaultSizing() }
        let changed = false
        if (source.width === 'fill' || source.width === 'relative') {
          next.width = source.width
          if (source.width === 'relative' && source.widthRatio !== undefined) next.widthRatio = source.widthRatio
          changed = true
        }
        if (source.height === 'fill' || source.height === 'relative') {
          next.height = source.height
          if (source.height === 'relative' && source.heightRatio !== undefined) next.heightRatio = source.heightRatio
          changed = true
        }
        if (source.alignSelf) {
          next.alignSelf = source.alignSelf
          changed = true
        }
        if (changed) set.sizing = next
      }
    }
  }
  for (const member of members) {
    if (member.sizing) {
      const cleaned = clearNonLayoutSizing(member.sizing)
      if (cleaned) member.sizing = cleaned
    }
    if (member.constraints) {
      member.constraints = { ...member.constraints, referenceWidth: null, referenceHeight: null }
    }
  }
}

/** Lift outer auto-layout/grid child semantics (absolute, constraints, Fill,
 * alignment, and grid spans/starts) onto a newly created wrapper container and
 * strip stale outer-parent sizing from the wrapped children (#6975). */
export function reconcileWrappedSizing(
  doc: DesignDocument,
  parentId: string,
  wrapper: DesignNode,
  ids: readonly string[],
  directParents?: ReadonlyMap<string, string>,
): void {
  const parentNode = doc.nodes[parentId]
  const parentFlows = !!parentNode?.layout && parentNode.layout.mode !== 'none'
  const parentIsGrid = parentNode?.layout?.mode === 'grid'
  const wrapperFlows = !!wrapper.layout && wrapper.layout.mode !== 'none'
  const allAbsolute = parentFlows && ids.length > 0 && ids.every(id => !!doc.nodes[id]?.sizing?.absolute)
  let liftedAlignSelfId: string | undefined

  if (parentFlows) {
    if (allAbsolute) {
      wrapper.sizing = wrapperFlows
        ? { ...defaultSizing(), ...wrapper.sizing, absolute: true }
        : absoluteSizing(wrapper.sizing)
      if (ids.length === 1) {
        const single = doc.nodes[ids[0]]
        const direct = !directParents || directParents.get(ids[0]) === parentId
        if (single && direct && single.constraints && !wrapper.constraints) {
          wrapper.constraints = cloneValue(single.constraints)
        }
      }
    } else if (ids.length === 1) {
      const single = doc.nodes[ids[0]]
      const direct = !directParents || directParents.get(ids[0]) === parentId
      const s = single && direct ? single.sizing : undefined
      if (s) {
        let lifted = false
        const next: Sizing = { ...defaultSizing(), ...wrapper.sizing }
        if (s.width === 'fill' || s.width === 'relative') {
          next.width = s.width
          if (s.width === 'relative' && s.widthRatio !== undefined) next.widthRatio = s.widthRatio
          else delete next.widthRatio
          lifted = true
        }
        if (s.height === 'fill' || s.height === 'relative') {
          next.height = s.height
          if (s.height === 'relative' && s.heightRatio !== undefined) next.heightRatio = s.heightRatio
          else delete next.heightRatio
          lifted = true
        }
        if (s.alignSelf !== undefined && s.alignSelf !== null) {
          next.alignSelf = s.alignSelf
          liftedAlignSelfId = single.id
          lifted = true
        }
        if (parentIsGrid) {
          if (s.columnSpan > 1) { next.columnSpan = s.columnSpan; lifted = true }
          if (s.rowSpan > 1) { next.rowSpan = s.rowSpan; lifted = true }
          if (s.columnStart !== undefined) { next.columnStart = s.columnStart; lifted = true }
          if (s.rowStart !== undefined) { next.rowStart = s.rowStart; lifted = true }
          if (s.justifySelf !== undefined && s.justifySelf !== null) { next.justifySelf = s.justifySelf; lifted = true }
        }
        if (lifted) wrapper.sizing = next
      }
    }
  }

  for (const id of ids) {
    const child = doc.nodes[id]
    if (!child?.sizing) continue
    if (!wrapperFlows) {
      const cleaned = clearNonLayoutSizing(child.sizing)
      if (cleaned) child.sizing = cleaned
    } else {
      const next: Sizing = { ...child.sizing }
      let changed = false
      if (next.absolute) {
        next.absolute = false
        changed = true
      }
      if (clearGridPlacement(next)) changed = true
      if (id === liftedAlignSelfId && next.alignSelf !== null) {
        next.alignSelf = null
        changed = true
      }
      if (wrapper.sizing?.width === 'hug' && (next.width === 'fill' || next.width === 'relative')) {
        next.width = 'fixed'
        delete next.widthRatio
        changed = true
      }
      if (wrapper.sizing?.height === 'hug' && (next.height === 'fill' || next.height === 'relative')) {
        next.height = 'fixed'
        delete next.heightRatio
        changed = true
      }
      if (changed) child.sizing = next
    }
  }
}

/** Non-layout containers that support Sketch relative child sizing:
 * frames and ordinary (non-boolean, non-graphic) groups (#7396). */
function supportsFreeRelativeParent(parent: DesignNode | undefined): boolean {
  if (!parent || parent.graphic) return false
  if (parent.kind === 'frame') return true
  return parent.kind === 'group' && !parent.booleanOperation
}

/** Restore temporarily parked flow sizing only where the destination parent
 * can consume it. A free canvas parent requires fixed dimensions, while an
 * absolute drop inside an auto-layout parent pins fixed axes plus `absolute`. */
export function restoreCanvasDropSizing(
  doc: DesignDocument,
  restore: ReadonlyMap<string, DesignNode['sizing']>,
  placed: readonly string[],
  absolute: boolean,
) {
  const absoluteIds = absolute ? new Set(placed) : undefined
  const parents = allParents(doc)
  for (const id of new Set([...restore.keys(), ...placed])) {
    const node = doc.nodes[id]
    if (!node) continue
    const parent = doc.nodes[parents.get(id) ?? '']
    const hasLayout = !!parent?.layout && parent.layout.mode !== 'none'
    const saved = restore.get(id)
    if (!hasLayout) {
      if (!restore.has(id)) {
        // A free canvas cannot consume flow, absolute, orphan-ratio, or grid
        // placement sizing; strip incompatible fields even without parked state.
        if (node.sizing) {
          if (supportsFreeRelativeParent(parent) && (node.sizing.width === 'relative' || node.sizing.height === 'relative')) {
            const next = relativeSizingForParent(doc, node, parent, node.sizing)
            clearGridPlacement(next)
            node.sizing = next
          } else {
            const cleaned = clearNonLayoutSizing(node.sizing)
            if (cleaned) node.sizing = cleaned
          }
        }
        continue
      }
      if (saved) {
        if (supportsFreeRelativeParent(parent) && (saved.width === 'relative' || saved.height === 'relative')) {
          const next = relativeSizingForParent(doc, node, parent, saved)
          clearGridPlacement(next)
          node.sizing = next
        } else {
          const fixed = fixedSizing(saved)
          node.sizing = clearNonLayoutSizing(fixed) ?? fixed
        }
      } else delete node.sizing
      continue
    }
    if (absoluteIds?.has(id) || node.kind === 'slice') {
      node.sizing = absoluteSizing(saved ?? node.sizing)
      continue
    }
    if (restore.has(id)) {
      if (saved) {
        const next = relativeSizingForParent(doc, node, parent, saved)
        if (parent.layout?.mode === 'grid') node.sizing = next
        else {
          clearGridPlacement(next)
          node.sizing = next
        }
      }
      else delete node.sizing
    }
  }
}
