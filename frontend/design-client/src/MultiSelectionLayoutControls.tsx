import { Fragment, type ReactNode } from 'react'
import { usePropertyText } from './property-interface-messages'
import { propertyUnitReader } from './property-units'
import { MenuSelect, type MenuSelectOption } from './MenuSelect'
import { MixedNumberField } from './MixedNumberField'
import { DraftInput } from './DraftInput'
import { NumberField } from './fields'
import { propertyExpression } from './numeric-expression'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import {
  defaultSizing, type AutoLayout, type ConstraintAnchor, type DesignDocument, type DesignNode, type Sizing,
} from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { commonValue } from './selection-properties'
import { safeAlignment, setAbsolutePositioning, setLayoutProperties } from './layout-properties'
import { canAutoPinChild, isSketchEdgePinned, nextConstraint, setSketchAxisPin, setSketchEdgePin, syncSketchUnpinnedAxes } from './layout-constraints'
import { setSketchReservesSpace, sketchReservesSpace } from './sketch-container-sizing'
import { setSketchFrameAdjustsContent, sketchFrameAdjustsContent } from './sketch-frame-resize'
import { dispatchEditorCommand } from './editor-commands'
import {
  applyLayoutMode, applyLayoutWrap, applyNodeSizing, notifySizingFixed, sketchRelativeRatio,
  type SizingAxis, type SizingNotice,
} from './layout-sizing'
import { clearNodeBindings } from './node-binding-cleanup'

const packed = ['start', 'center', 'end'] as const
const alignments = [['start', '起点'], ['center', '居中'], ['end', '终点'], ['stretch', '拉伸']] as const
const figmaPacked = (value: string) => value === 'center' ? 'unsafe-center' : value === 'end' ? 'unsafe-end' : 'start'
const SKETCH_PIN_GROUP_LABEL = { en: 'Pinning', 'zh-CN': '固定' } as const

type BoundKey = 'minWidth' | 'minHeight' | 'maxWidth' | 'maxHeight'

function hasCustomSizingBounds(sizing: readonly Sizing[]): boolean {
  return sizing.some(item =>
    item.minWidth !== 0.01 || item.minHeight !== 0.01 || item.maxWidth !== 1e7 || item.maxHeight !== 1e7)
}

function multiLayoutFlags(
  doc: DesignDocument,
  nodes: readonly DesignNode[],
  parents: ReadonlyMap<string, string>,
  sketch: boolean,
) {
  const parentOf = (node: DesignNode) => doc.nodes[parents.get(node.id) ?? '']
  const flowChild = (node: DesignNode) => {
    const parent = parentOf(node)
    return !!parent?.layout && parent.layout.mode !== 'none'
  }
  const sizing = nodes.map(node => ({ ...defaultSizing(), ...node.sizing }))
  const hasAutoLayoutFlow = nodes.some(node => flowChild(node) && !node.sizing?.absolute)
  const hasSelfAutoLayout = nodes.some(node => !!node.layout && node.layout.mode !== 'none')
  const hasCustomSizingMode = sizing.some(item => item.width !== 'fixed' || item.height !== 'fixed')
  const hasCustomBounds = hasCustomSizingBounds(sizing)
  const showResponsiveSizing = hasAutoLayoutFlow || hasSelfAutoLayout || hasCustomSizingMode || hasCustomBounds
  const gridChild = nodes.length > 0 && nodes.every(node => !node.sizing?.absolute && parentOf(node)?.layout?.mode === 'grid')
  const showIgnoreLayout = nodes.some(flowChild)
  const preserveSpaceNodes = nodes.filter(node => {
    const parent = parentOf(node)
    return sketch && !!parent?.layout && parent.layout.mode !== 'none' && parent.layout.mode !== 'grid'
  })
  const allActive = nodes.length > 0 && nodes.every(node => !!node.layout && node.layout.mode !== 'none')
  const allFrames = nodes.length > 0 && nodes.every(node => node.kind === 'frame')
  const allSketchFrames = sketch && nodes.length > 0 && nodes.every(node => node.kind === 'frame' && !node.graphic)
  return {
    parentOf,
    flowChild,
    sizing,
    hasCustomBounds,
    showResponsiveSizing,
    gridChild,
    showIgnoreLayout,
    preserveSpaceNodes,
    allActive,
    allFrames,
    allSketchFrames,
  }
}

export function hasMultiSelectionLayoutControls(
  doc: DesignDocument,
  nodes: readonly DesignNode[],
  parents: ReadonlyMap<string, string>,
  sketch = false,
): boolean {
  if (!nodes.length) return false
  const flags = multiLayoutFlags(doc, nodes, parents, sketch)
  return (
    flags.showResponsiveSizing ||
    flags.gridChild ||
    flags.showIgnoreLayout ||
    flags.preserveSpaceNodes.length > 0 ||
    flags.allActive ||
    flags.allFrames ||
    flags.allSketchFrames
  )
}

/** Shared Figma constraints / Sketch pinning controls for multi-selection,
 * rendered inside the Position section to match Figma 126 & Sketch 2026. */
export function MultiSelectionConstraintsControls({
  editor,
  nodes,
  sketch = false,
}: {
  editor: Editor
  nodes: DesignNode[]
  sketch?: boolean
}) {
  const { locale, tr } = usePropertyText()
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const ids = nodes.map(node => node.id)
  const anyLocked = nodes.some(node => isEffectivelyLocked(doc, node.id, parents))
  const anyProtected = isProtectedPage(doc, editor.state.page) ||
    nodes.some(node => protectedNodeReason(doc, node.id, protectedScope) !== null)
  const busy = editor.readOnly || editor.state.busy || editor.interactionActive || anyLocked || anyProtected
  const parentOf = (node: DesignNode) => doc.nodes[parents.get(node.id) ?? '']
  const constraintsAvailable = nodes.length > 0 && nodes.every(node => {
    const parent = parentOf(node)
    if (!parent || parent.graphic || isEffectivelyLocked(doc, parent.id, parents) || isEffectivelyLocked(doc, node.id, parents)) return false
    if (sketch) {
      if (parent.kind !== 'frame' && parent.kind !== 'group') return false
      if (parent.instance || parent.instanceOrigin) return false
      return !parent.layout || parent.layout.mode === 'none' || !!node.sizing?.absolute
    }
    if (parent.kind !== 'frame') return false
    return !parent.layout || parent.layout.mode === 'none' || !!node.sizing?.absolute
  })
  if (!constraintsAvailable) return null
  const commit = (label: string, edit: (target: DesignNode, draft: DesignDocument) => void) => {
    if (busy) return
    editor.updateProperties(ids, (target, draft) => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (ids.some(id => isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null)) return
      edit(target, draft)
    }, label)
  }
  const parentIds = nodes.map(node => parents.get(node.id))
  const commonParentId = parentIds.length > 0 && parentIds.every(id => id === parentIds[0]) ? parentIds[0] : undefined
  const commonParent = commonParentId ? doc.nodes[commonParentId] : undefined
  const showConstraintBox = !sketch && !!commonParent && commonParent.kind === 'frame' && !commonParent.graphic
  const horizontalAnchor = commonValue(nodes.map(node => node.constraints?.horizontal ?? 'start'))
  const verticalAnchor = commonValue(nodes.map(node => node.constraints?.vertical ?? 'start'))
  const sketchAutoPinAvailable = nodes.some(node => {
    const parent = parentOf(node)
    return !!parent && canAutoPinChild(parent, node)
  })
  const hAnchorNames = { start: '左侧', center: '居中', end: '右侧', stretch: '左右拉伸', scale: '比例缩放' } as const
  const vAnchorNames = { start: '顶部', center: '居中', end: '底部', stretch: '上下拉伸', scale: '比例缩放' } as const
  const hAnchorText = horizontalAnchor ? tr(hAnchorNames[horizontalAnchor]) : tr('混合')
  const vAnchorText = verticalAnchor ? tr(vAnchorNames[verticalAnchor]) : tr('混合')
  const editConstraints = (edit: (target: DesignNode, parent: DesignNode | undefined) => void) => {
    commit('修改约束', (target, draft) => {
      const parent = draft.nodes[parents.get(target.id) ?? '']
      edit(target, parent)
      if (parent) {
        target.constraints = {
          horizontal: 'start', vertical: 'start', ...target.constraints,
          referenceWidth: parent.width, referenceHeight: parent.height,
        }
        if (sketch) syncSketchUnpinnedAxes(target)
      }
    })
  }
  const setEdgeConstraint = (axis: 'horizontal' | 'vertical', edge: 'start' | 'end', shiftKey: boolean) => {
    editConstraints(target => {
      const current = target.constraints?.[axis] ?? 'start'
      target.constraints = {
        horizontal: 'start', vertical: 'start', ...target.constraints,
        [axis]: nextConstraint(current, edge, shiftKey),
      }
    })
  }
  const constraintSelect = (axis: 'horizontal' | 'vertical', index: number) => {
    const value = commonValue(nodes.map(node => node.constraints?.[axis] ?? 'start'))
    const options: MenuSelectOption<ConstraintAnchor | ''>[] = [
      ...(value === undefined ? [{ value: '' as const, label: tr('混合'), disabled: true }] : []),
      { value: 'start', label: tr(index ? '顶部' : '左侧') },
      { value: 'center', label: tr('居中') },
      { value: 'end', label: tr(index ? '底部' : '右侧') },
      { value: 'stretch', label: tr(index ? '上下拉伸' : '左右拉伸') },
      { value: 'scale', label: tr('比例缩放') },
    ]
    return <MenuSelect<ConstraintAnchor | ''> label={tr(index ? '垂直约束' : '水平约束')}
      value={value ?? ''} options={options} disabled={busy}
      onChange={constraint => {
        if (!constraint) return
        editConstraints(target => {
          target.constraints = {
            horizontal: 'start', vertical: 'start', ...target.constraints, [axis]: constraint,
          }
        })
      }} />
  }
  const constraintSelects = <div className="figma-constraints-selects">
    {(['horizontal', 'vertical'] as const).map((axis, index) => <Fragment key={axis}>{constraintSelect(axis, index)}</Fragment>)}
  </div>
  if (sketch) {
    return <div className="constraint-box sketch-constraint-box" role="group" aria-label={SKETCH_PIN_GROUP_LABEL[locale]}>
      {([
        ['top', 'vertical', 'start', '顶部'],
        ['left', 'horizontal', 'start', '左侧'],
        ['right', 'horizontal', 'end', '右侧'],
        ['bottom', 'vertical', 'end', '底部'],
      ] as const).map(([edge, axis, anchor, label]) => {
        const opposite = anchor === 'start' ? 'end' : 'start'
        const allPinned = nodes.every(node => isSketchEdgePinned(node.constraints?.[axis], anchor))
        const somePinned = nodes.some(node => isSketchEdgePinned(node.constraints?.[axis], anchor))
        const allOppositePinned = nodes.every(node => isSketchEdgePinned(node.constraints?.[axis], opposite))
        const pressed: boolean | 'mixed' = allPinned ? true : somePinned ? 'mixed' : false
        return <button key={edge} type="button" className={`constraint-edge edge-${edge}`} aria-label={tr(label)}
          title={tr('按住 Option 修改此轴的固定')}
          aria-pressed={pressed}
          disabled={busy}
          onClick={event => {
            if (event.altKey) {
              const targetAnchor: ConstraintAnchor = allPinned ? 'scale' : allOppositePinned ? anchor : 'stretch'
              commit('修改约束', target => setSketchAxisPin(target, axis, targetAnchor))
            } else {
              const targetPinned = !allPinned
              commit('修改约束', target => setSketchEdgePin(target, axis, anchor, targetPinned))
            }
          }} />
      })}
      <button type="button" className="constraint-edge edge-center" aria-label={tr('自动固定选区')}
        title={tr('自动固定选区')} disabled={busy || !sketchAutoPinAvailable}
        onClick={() => void dispatchEditorCommand(editor, 'auto-pin-selection')}><span aria-hidden="true">A</span></button>
    </div>
  }
  const allHCenter = nodes.every(node => (node.constraints?.horizontal ?? 'start') === 'center')
  const someHCenter = nodes.some(node => (node.constraints?.horizontal ?? 'start') === 'center')
  const allVCenter = nodes.every(node => (node.constraints?.vertical ?? 'start') === 'center')
  const someVCenter = nodes.some(node => (node.constraints?.vertical ?? 'start') === 'center')
  const hCenterPressed: boolean | 'mixed' = allHCenter ? true : someHCenter ? 'mixed' : false
  const vCenterPressed: boolean | 'mixed' = allVCenter ? true : someVCenter ? 'mixed' : false
  const centerPressed: boolean | 'mixed' = allHCenter && allVCenter ? true : (someHCenter || someVCenter ? 'mixed' : false)
  return <details className="figma-constraints-disclosure" open>
    <summary className="figma-constraints-summary">
      <span>{tr('父画板尺寸约束')}</span>
      <span className="figma-constraints-badge">{hAnchorText} · {vAnchorText}</span>
    </summary>
    {showConstraintBox ? <div className="figma-constraints-body">
      <div className="constraint-box" role="group" aria-label={tr('父画板尺寸约束')}>
        {([
          ['top', 'vertical', 'start', tr('顶部')],
          ['left', 'horizontal', 'start', tr('左侧')],
          ['right', 'horizontal', 'end', tr('右侧')],
          ['bottom', 'vertical', 'end', tr('底部')],
        ] as const).map(([edge, axis, anchor, label]) => {
          const allEdgeActive = nodes.every(node => {
            const value = node.constraints?.[axis] ?? 'start'
            return value === anchor || value === 'stretch'
          })
          const someEdgeActive = nodes.some(node => {
            const value = node.constraints?.[axis] ?? 'start'
            return value === anchor || value === 'stretch'
          })
          const pressed: boolean | 'mixed' = allEdgeActive ? true : someEdgeActive ? 'mixed' : false
          return <button key={edge} type="button" className={`constraint-edge edge-${edge}`} aria-label={label}
            aria-pressed={pressed}
            title={tr('按住 Shift 同时约束对边')}
            disabled={busy}
            onClick={event => setEdgeConstraint(axis, anchor, event.shiftKey)} />
        })}
        <button type="button" className="constraint-center-axis edge-center-horizontal"
          data-testid="constraint-center-horizontal" aria-label={tr('水平居中')}
          aria-pressed={hCenterPressed} disabled={busy}
          onClick={() => editConstraints(target => {
            target.constraints = { vertical: 'start', ...target.constraints, horizontal: 'center' }
          })} />
        <button type="button" className="constraint-center-axis edge-center-vertical"
          data-testid="constraint-center-vertical" aria-label={tr('垂直居中')}
          aria-pressed={vCenterPressed} disabled={busy}
          onClick={() => editConstraints(target => {
            target.constraints = { horizontal: 'start', ...target.constraints, vertical: 'center' }
          })} />
        <button type="button" className="constraint-edge edge-center" aria-label={tr('居中')}
          aria-pressed={centerPressed}
          data-center-horizontal={horizontalAnchor === 'center' ? 'true' : undefined}
          data-center-vertical={verticalAnchor === 'center' ? 'true' : undefined}
          disabled={busy}
          onClick={() => editConstraints(target => {
            target.constraints = { ...target.constraints, horizontal: 'center', vertical: 'center' }
          })} />
      </div>
      {constraintSelects}
    </div> : constraintSelects}
  </details>
}

/** Figma multi-selection layout controls: bulk sizing/bounds, flow item
 * toggles/constraints and shared Auto Layout container properties. Every
 * change is one editor.updateProperties transaction so undo is atomic. */
export function MultiSelectionLayoutControls({
  editor,
  nodes,
  sketch = false,
  includeConstraints = true,
}: {
  editor: Editor
  nodes: DesignNode[]
  sketch?: boolean
  includeConstraints?: boolean
}) {
  const { locale, tr } = usePropertyText()
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const readUnits = propertyUnitReader(doc, parents)
  const ids = nodes.map(node => node.id)
  const anyLocked = nodes.some(node => isEffectivelyLocked(doc, node.id, parents))
  const anyProtected = isProtectedPage(doc, editor.state.page) ||
    nodes.some(node => protectedNodeReason(doc, node.id, protectedScope) !== null)
  const busy = editor.readOnly || editor.state.busy || editor.interactionActive || anyLocked || anyProtected
  const {
    parentOf,
    flowChild,
    sizing,
    hasCustomBounds,
    showResponsiveSizing,
    gridChild,
    showIgnoreLayout,
    preserveSpaceNodes,
    allActive,
    allFrames,
    allSketchFrames,
  } = multiLayoutFlags(doc, nodes, parents, sketch)
  const commit = (label: string, edit: (target: DesignNode, draft: DesignDocument) => SizingNotice | SizingNotice[] | void) => {
    if (busy) return
    const notices: SizingNotice[] = []
    editor.updateProperties(ids, (target, draft) => {
      if (isProtectedPage(draft, editor.state.page)) return
      const draftParents = allParents(draft)
      const draftScope = createProtectedNodeScope(draft, draftParents)
      if (ids.some(id => isEffectivelyLocked(draft, id, draftParents) || protectedNodeReason(draft, id, draftScope) !== null)) return
      const result = edit(target, draft)
      if (result) notices.push(...(Array.isArray(result) ? result : [result]))
    }, label)
    notifySizingFixed(editor, notices[0])
  }
  const gridJustifyCommon = gridChild ? commonValue(nodes.map(node => node.sizing?.justifySelf ?? 'auto')) : undefined
  const gridAlignCommon = gridChild ? commonValue(nodes.map(node => node.sizing?.alignSelf ?? 'auto')) : undefined
  const gridColumnStarts = nodes.map(node => node.sizing?.columnStart === undefined ? '' : String(node.sizing.columnStart))
  const gridRowStarts = nodes.map(node => node.sizing?.rowStart === undefined ? '' : String(node.sizing.rowStart))
  const gridColumnStart = gridChild ? commonValue(gridColumnStarts) : undefined
  const gridRowStart = gridChild ? commonValue(gridRowStarts) : undefined
  const gridColumnSpan = gridChild ? commonValue(nodes.map(node => node.sizing?.columnSpan ?? 1)) : undefined
  const gridRowSpan = gridChild ? commonValue(nodes.map(node => node.sizing?.rowSpan ?? 1)) : undefined
  const canHug = nodes.every(node => node.kind === 'text' || (!!node.layout && node.layout.mode !== 'none'))
  const canFill = nodes.every(node => flowChild(node) && !node.sizing?.absolute)
  const hasRelative = (axis: SizingAxis) => sizing.some(item => item[axis] === 'relative')
  const modeOf = (axis: SizingAxis) => commonValue(sizing.map(item => item[axis]))
  const relativePossible = sketch && nodes.every(node => {
    if (node.sizing?.absolute) return false
    const parent = parentOf(node)
    return !!parent && !parent.graphic && !parent.instance && !parent.instanceOrigin &&
      (parent.kind === 'frame' || parent.layout?.mode === 'horizontal' || parent.layout?.mode === 'vertical')
  })
  const setMode = (axis: SizingAxis, mode: string) => {
    if (!['fixed', 'hug', 'fill', 'relative'].includes(mode)) return
    if (mode === 'relative' && !relativePossible) return
    commit('修改响应式尺寸', (target, draft) => {
      if (mode !== 'relative') {
        return applyNodeSizing(draft, target, { [axis]: mode } as Partial<Sizing>, {
          figma: !sketch, parentId: parents.get(target.id),
        })
      }
      const ratioKey = axis === 'width' ? 'widthRatio' : 'heightRatio'
      const existing = target.sizing?.[axis] === 'relative' ? target.sizing[ratioKey] : undefined
      const ratio = typeof existing === 'number' && Number.isFinite(existing)
        ? existing
        : sketchRelativeRatio(draft, target, axis, parents.get(target.id))
      if (ratio === undefined) return
      return applyNodeSizing(draft, target, { [axis]: mode, [ratioKey]: ratio } as Partial<Sizing>, {
        figma: false, parentId: parents.get(target.id),
      })
    })
  }
  const modeOptions = (axis: SizingAxis): MenuSelectOption<string>[] => {
    const mode = modeOf(axis)
    const options: MenuSelectOption<string>[] = []
    if (mode === undefined) options.push({ value: '', label: tr('混合'), disabled: true })
    options.push({ value: 'fixed', label: tr('固定') })
    options.push({ value: 'hug', label: tr('内容自适应'), disabled: !canHug })
    options.push({ value: 'fill', label: tr('填满容器'), disabled: !canFill })
    if (mode === 'relative' || hasRelative(axis) || (sketch && relativePossible)) {
      options.push({ value: 'relative', label: tr('相对尺寸 (%)'), disabled: sketch ? !relativePossible : true })
    }
    return options
  }
  const boundField = (key: BoundKey, label: string, caption: string): ReactNode => {
    const isWidth = key === 'minWidth' || key === 'maxWidth'
    const values = sizing.map(item => item[key])
    const native = commonValue(values)
    const first = nodes[0]
    const firstUnits = first ? readUnits(first.id) : undefined
    const scale = isWidth ? firstUnits?.x ?? 1 : firstUnits?.y ?? 1
    const isMin = key === 'minWidth' || key === 'minHeight'
    const text = native === undefined ? '' : isMin
      ? (native <= 0.01 ? '' : String(Number((native * scale).toFixed(2))))
      : (native >= 1e7 ? '' : String(Number((native * scale).toFixed(2))))
    const mixed = native === undefined
    return <label className="number-field mixed-field">
      <span title={label}>{caption}</span>
      <DraftInput editor={editor} aria-label={label} type="text" inputMode="decimal" disabled={busy} value={text}
        placeholder={mixed ? tr('混合') : '—'}
        validate={value => value.trim() === '' || (Number.isFinite(Number(value)) && Number(value) / scale >= 0.01 && Number(value) / scale <= 1e7)}
        onCommit={value => {
          const trimmed = value.trim()
          commit('修改响应式尺寸', (target, draft) => {
            clearNodeBindings(target, [`sizing.${key}`])
            const unit = readUnits(target.id)
            const targetScale = isWidth ? unit.x : unit.y
            const nextValue = trimmed === '' ? (isMin ? 0.01 : 1e7) : Number(trimmed) / targetScale
            const clamped = Math.max(0.01, Math.min(1e7, nextValue))
            return applyNodeSizing(draft, target, { [key]: clamped } as Partial<Sizing>, {
              figma: !sketch, parentId: parents.get(target.id),
            })
          })
        }} />
    </label>
  }
  const adjustContentCommon = allSketchFrames
    ? commonValue(nodes.map(node => sketchFrameAdjustsContent(doc, node)))
    : undefined
  const adjustContentDisabled = busy || nodes.some(node => !!node.instance || !!node.instanceOrigin)
  const ignoreLayout = commonValue(nodes.map(node => !!node.sizing?.absolute))
  const preserveSpaceCommon = commonValue(preserveSpaceNodes.map(node => sketchReservesSpace(doc, node)))
  const preserveSpaceDisabled = busy || preserveSpaceNodes.some(node =>
    !!node.sizing?.absolute || !!node.instanceOrigin || isEffectivelyLocked(doc, node.id, parents))
  const horizontalPadding = commonValue(nodes.flatMap(node => {
    const padding = node.layout?.padding ?? [0, 0, 0, 0]
    const units = readUnits(node.id)
    return [padding[1] * units.x, padding[3] * units.x]
  }))
  const verticalPadding = commonValue(nodes.flatMap(node => {
    const padding = node.layout?.padding ?? [0, 0, 0, 0]
    const units = readUnits(node.id)
    return [padding[0] * units.y, padding[2] * units.y]
  }))
  const gapValues = nodes.map(node => {
    const layout = node.layout
    if (!layout) return 0
    const units = readUnits(node.id)
    return layout.gap * (layout.mode === 'vertical' ? units.y : units.x)
  })
  const gapValue = commonValue(gapValues)
  const modes = nodes.map(node => node.layout?.mode)
  const hasGrid = modes.includes('grid')
  const autoGapFlags = nodes.map(node =>
    !!node.layout && node.layout.mode !== 'grid' && safeAlignment(node.layout.justify).startsWith('space-'),
  )
  const autoGapAll = autoGapFlags.length > 0 && autoGapFlags.every(Boolean)
  const autoGapSome = autoGapFlags.some(Boolean)
  const visualHorizontal = (layout: AutoLayout | undefined) => {
    if (!layout) return 'start'
    const justify = safeAlignment(layout.justify ?? 'start')
    const align = safeAlignment(layout.align ?? 'start')
    if (layout.mode === 'vertical') return align
    return justify.startsWith('space-') ? 'space' : justify
  }
  const visualVertical = (layout: AutoLayout | undefined) => {
    if (!layout) return 'start'
    const justify = safeAlignment(layout.justify ?? 'start')
    const align = safeAlignment(layout.align ?? 'start')
    if (layout.mode === 'vertical') return justify.startsWith('space-') ? 'space' : justify
    return align
  }
  const visualColCommon = commonValue(nodes.map(node => visualHorizontal(node.layout)))
  const visualRowCommon = commonValue(nodes.map(node => visualVertical(node.layout)))
  const wrapAllowed = modes.every(mode => mode === 'horizontal' || mode === 'vertical')
  const wrapCommon = wrapAllowed ? commonValue(nodes.map(node => !!node.layout?.wrap)) : false
  const clipCommon = commonValue(nodes.map(node => !!node.clip))
  const modeCommon = commonValue(modes)
  const commitGapValue = (gap: number) => commit('修改自动布局', target => {
    if (!target.layout) return
    clearNodeBindings(target, ['layout.gap'])
    const units = readUnits(target.id)
    const scale = target.layout.mode === 'vertical' ? units.y : units.x
    const isSpaceBetween = target.layout.mode !== 'grid' && safeAlignment(target.layout.justify).startsWith('space-')
    setLayoutProperties(target, isSpaceBetween ? { gap: gap / scale, justify: 'start' } : { gap: gap / scale }, sketch)
  })
  const commitAutoGapMode = () => commit('修改自动布局', target => {
    if (!target.layout || target.layout.mode === 'grid') return
    setLayoutProperties(target, { justify: 'space-between' }, sketch)
  })
  const setAlignment = (row: typeof packed[number], col: typeof packed[number]) =>
    commit('修改自动布局', target => {
      const layout = target.layout
      if (!layout) return
      const vertical = layout.mode === 'vertical'
      const justify = vertical ? row : col
      const align = vertical ? col : row
      const autoGap = safeAlignment(layout.justify).startsWith('space-')
      if (autoGap) setLayoutProperties(target, { align: figmaPacked(align) }, sketch)
      else setLayoutProperties(target, { justify: figmaPacked(justify), align: figmaPacked(align) }, sketch)
    })
  const sizingModes = <div className="field-grid figma-sizing-modes">
    {(['width', 'height'] as const).map(axis => <Fragment key={axis}>
      <label className="labeled-select figma-sizing-mode-field" data-axis={axis}>
        <span>{axis === 'width' ? 'W' : 'H'}</span>
        <MenuSelect<string> label={tr(axis === 'width' ? '宽度模式' : '高度模式')} disabled={busy} value={modeOf(axis) ?? ''}
          options={modeOptions(axis)} onChange={mode => setMode(axis, mode)} />
      </label>
    </Fragment>)}
  </div>
  const sizingBounds = <details className="figma-minmax-disclosure" open={hasCustomBounds || undefined}>
    <summary>{tr('最小 / 最大尺寸')}</summary>
    <div className="field-grid">
      {boundField('minWidth', tr('最小宽度'), locale === 'en' ? 'Min W' : '最小宽')}
      {boundField('minHeight', tr('最小高度'), locale === 'en' ? 'Min H' : '最小高')}
      {boundField('maxWidth', tr('最大宽度'), locale === 'en' ? 'Max W' : '最大宽')}
      {boundField('maxHeight', tr('最大高度'), locale === 'en' ? 'Max H' : '最大高')}
    </div>
  </details>
  const gridAlignOptions = (value: string | undefined): MenuSelectOption<string>[] => [
    ...(value === undefined ? [{ value: '', label: tr('混合'), disabled: true }] : []),
    { value: 'auto', label: tr('跟随容器') },
    ...alignments.map(([key, label]) => ({ value: key, label: tr(label) })),
  ]
  const setGridCellAlign = (axis: 'horizontal' | 'vertical', value: string) => {
    commit('修改网格单元格对齐', (target, draft) => applyNodeSizing(draft, target, axis === 'horizontal'
      ? { justifySelf: value === 'auto' ? undefined : value as Sizing['justifySelf'] }
      : { alignSelf: value === 'auto' ? undefined : value as Sizing['alignSelf'] }, {
      figma: !sketch, parentId: parents.get(target.id),
    }))
  }
  const gridControls = gridChild && <>
    <div className="field-grid" data-testid="grid-cell-alignment">
      <label className="labeled-select">
        {tr('水平对齐')}
        <MenuSelect
          label={tr('水平单元格对齐')}
          disabled={busy}
          value={gridJustifyCommon ?? ''}
          options={gridAlignOptions(gridJustifyCommon)}
          onChange={justifySelf => setGridCellAlign('horizontal', justifySelf)}
        />
      </label>
      <label className="labeled-select">
        {tr('垂直对齐')}
        <MenuSelect
          label={tr('垂直单元格对齐')}
          disabled={busy}
          value={gridAlignCommon ?? ''}
          options={gridAlignOptions(gridAlignCommon)}
          onChange={alignSelf => setGridCellAlign('vertical', alignSelf)}
        />
      </label>
    </div>
    <div className="field-grid" data-testid="grid-child-placement">
      <label className="number-field">
        <span title={tr('起始列')}>{tr('起始列')}</span>
        <DraftInput
          editor={editor}
          aria-label={tr('起始列')}
          disabled={busy}
          type="number"
          min={1}
          max={64}
          placeholder={gridColumnStart === undefined ? tr('混合') : tr('自动')}
          value={gridColumnStart ?? ''}
          validate={text => text.trim() === '' || (Number.isInteger(Number(text)) && Number(text) >= 1 && Number(text) <= 64)}
          onCommit={text => commit('修改网格起始列', (target, draft) => applyNodeSizing(draft, target, {
            columnStart: text.trim() === '' ? undefined : Number(text),
          }, { figma: !sketch, parentId: parents.get(target.id) }))}
        />
      </label>
      <label className="number-field">
        <span title={tr('起始行')}>{tr('起始行')}</span>
        <DraftInput
          editor={editor}
          aria-label={tr('起始行')}
          disabled={busy}
          type="number"
          min={1}
          max={256}
          placeholder={gridRowStart === undefined ? tr('混合') : tr('自动')}
          value={gridRowStart ?? ''}
          validate={text => text.trim() === '' || (Number.isInteger(Number(text)) && Number(text) >= 1 && Number(text) <= 256)}
          onCommit={text => commit('修改网格起始行', (target, draft) => applyNodeSizing(draft, target, {
            rowStart: text.trim() === '' ? undefined : Number(text),
          }, { figma: !sketch, parentId: parents.get(target.id) }))}
        />
      </label>
      <MixedNumberField historyLabel="跨列" diagnosticFamily={2} unit="number"
        label={tr('跨列')} disabled={busy} value={gridColumnSpan} min={1} max={64}
        onChange={span => commit('修改网格跨列', (target, draft) => applyNodeSizing(draft, target, {
          columnSpan: Math.max(1, Math.min(64, Math.round(span))),
        }, { figma: !sketch, parentId: parents.get(target.id) }))}
      />
      <MixedNumberField historyLabel="跨行" diagnosticFamily={2} unit="number"
        label={tr('跨行')} disabled={busy} value={gridRowSpan} min={1} max={64}
        onChange={span => commit('修改网格跨行', (target, draft) => applyNodeSizing(draft, target, {
          rowSpan: Math.max(1, Math.min(64, Math.round(span))),
        }, { figma: !sketch, parentId: parents.get(target.id) }))}
      />
    </div>
  </>
  return <>
    {showResponsiveSizing && sizingModes}
    {showResponsiveSizing && sizingBounds}
    {gridControls}
    {showIgnoreLayout && <label className="check-row">
      <input type="checkbox" aria-label={tr('忽略自动布局')}
        ref={element => { if (element) element.indeterminate = ignoreLayout === undefined }}
        aria-checked={ignoreLayout === undefined ? 'mixed' : !!ignoreLayout}
        checked={ignoreLayout === true} disabled={busy}
        onChange={event => {
          const absolute = event.target.checked
          commit('修改响应式尺寸', (target, draft) => {
            const parent = draft.nodes[parents.get(target.id) ?? '']
            if (!parent?.layout || parent.layout.mode === 'none') return
            setAbsolutePositioning(target, absolute)
          })
        }} />
      <span>{tr('忽略自动布局')}</span>
    </label>}
    {preserveSpaceNodes.length > 0 && <label className="check-row sketch-stack-switch">
      <input type="checkbox" role="switch" aria-label={tr('隐藏时保留空间')}
        ref={element => { if (element) element.indeterminate = preserveSpaceCommon === undefined }}
        aria-checked={preserveSpaceCommon === undefined ? 'mixed' : !!preserveSpaceCommon}
        checked={preserveSpaceCommon === true} disabled={preserveSpaceDisabled}
        onChange={event => {
          const enabled = event.currentTarget.checked
          commit('隐藏时保留空间', (target, draft) => {
            const parent = draft.nodes[parents.get(target.id) ?? '']
            if (!parent?.layout || parent.layout.mode === 'none' || parent.layout.mode === 'grid') return
            setSketchReservesSpace(draft, target, enabled)
          })
        }} />
      <span>{tr('隐藏时保留空间')}</span>
    </label>}
    {includeConstraints && <MultiSelectionConstraintsControls editor={editor} nodes={nodes} sketch={sketch} />}
    {allActive && <>
      <label className="labeled-select">{tr('布局方向')}
        <MenuSelect<string> label={tr('布局方向')} disabled={busy} value={modeCommon ?? ''}
          options={[
            ...(modeCommon === undefined ? [{ value: '', label: tr('混合'), disabled: true }] : []),
            { value: 'horizontal', label: tr('横向') },
            { value: 'vertical', label: tr('纵向') },
            ...(!sketch ? [{ value: 'grid', label: tr('网格') }] : []),
          ]}
          onChange={mode => {
            if (!mode || (sketch && mode === 'grid')) return
            commit('修改自动布局', (target, draft) => {
              if (target.layout) return applyLayoutMode(target, mode as AutoLayout['mode'], sketch, draft)
            })
          }} />
      </label>
      <div className="figma-autolayout-align-gap">
        <div className="align-pad" role="group" aria-label={tr('对齐')}>
          {packed.flatMap(row => packed.map(col => {
            const horizontalLabel = tr(col === 'start' ? '左侧' : col === 'end' ? '右侧' : '居中')
            const verticalLabel = tr(row === 'start' ? '顶部' : row === 'end' ? '底部' : '居中')
            const colMatches = visualColCommon === 'space' ? col === 'center' : visualColCommon === col
            const rowMatches = visualRowCommon === 'space' ? row === 'center' : visualRowCommon === row
            const pressed = colMatches && rowMatches
            return <button key={`${row}-${col}`} type="button" disabled={busy} aria-pressed={pressed}
              aria-label={`${horizontalLabel} ${verticalLabel}`} onClick={() => setAlignment(row, col)}
              onDoubleClick={event => {
                if (busy || hasGrid) return
                event.stopPropagation()
                commit('修改自动布局', target => {
                  if (!target.layout) return
                  setLayoutProperties(target, { justify: autoGapAll ? 'start' : 'space-between' }, sketch)
                })
              }} />
          }))}
        </div>
        <div className="figma-autolayout-gaps">
          {autoGapAll ? (
            <NumberField
              key="auto-gap"
              historyLabel="项目间距"
              diagnosticFamily={2}
              unit="length"
              label={tr('项目间距')}
              disabled={busy}
              value={gapValue ?? gapValues[0] ?? 0}
              displayText="Auto"
              commitEqualValue
              resolveInput={!hasGrid ? (text, original) => /^(?:auto|自动)$/i.test(text.trim())
                ? { value: original, unitChanged: true, commit: commitAutoGapMode }
                : undefined : undefined}
              onChange={commitGapValue}
            />
          ) : (
            <MixedNumberField
              key="fixed-gap"
              historyLabel="项目间距"
              diagnosticFamily={2}
              unit="length"
              label={tr('项目间距')}
              disabled={busy}
              value={autoGapSome ? undefined : gapValue}
              bases={gapValues}
              resolveExpression={!hasGrid ? (text, base) => /^(?:auto|自动)$/i.test(text.trim()) ? base : undefined : undefined}
              onExpression={!hasGrid ? text => {
                if (/^(?:auto|自动)$/i.test(text.trim())) {
                  commitAutoGapMode()
                  return
                }
                commit('修改自动布局', target => {
                  if (!target.layout) return
                  clearNodeBindings(target, ['layout.gap'])
                  const units = readUnits(target.id)
                  const scale = target.layout.mode === 'vertical' ? units.y : units.x
                  const nextGap = propertyExpression(text, target.layout.gap * scale, 'length')
                  const isSpaceBetween = target.layout.mode !== 'grid' && safeAlignment(target.layout.justify).startsWith('space-')
                  setLayoutProperties(target, isSpaceBetween ? { gap: nextGap / scale, justify: 'start' } : { gap: nextGap / scale }, sketch)
                })
              } : undefined}
              onChange={commitGapValue}
            />
          )}
        </div>
      </div>
      <div className="field-grid">
        <MixedNumberField historyLabel="水平内边距" diagnosticFamily={2} unit="length"
          label={tr('水平内边距')} disabled={busy} value={horizontalPadding} min={0} max={1e5} clampMinimum
          onChange={padding => commit('修改自动布局', target => {
            if (!target.layout) return
            clearNodeBindings(target, ['layout.padding.1', 'layout.padding.3'])
            const units = readUnits(target.id)
            const value = Math.max(0, padding / units.x)
            const [top, , bottom] = target.layout.padding
            setLayoutProperties(target, { padding: [top, value, bottom, value] }, sketch)
          })} />
        <MixedNumberField historyLabel="垂直内边距" diagnosticFamily={2} unit="length"
          label={tr('垂直内边距')} disabled={busy} value={verticalPadding} min={0} max={1e5} clampMinimum
          onChange={padding => commit('修改自动布局', target => {
            if (!target.layout) return
            clearNodeBindings(target, ['layout.padding.0', 'layout.padding.2'])
            const units = readUnits(target.id)
            const value = Math.max(0, padding / units.y)
            const [, right, , left] = target.layout.padding
            setLayoutProperties(target, { padding: [value, right, value, left] }, sketch)
          })} />
      </div>
      <label className="check-row">
        <input type="checkbox" aria-label={tr('自动换行')}
          ref={element => { if (element) element.indeterminate = wrapCommon === undefined && wrapAllowed }}
          aria-checked={wrapCommon === undefined && wrapAllowed ? 'mixed' : wrapCommon === true}
          checked={wrapCommon === true} disabled={busy || !wrapAllowed}
          onChange={event => commit('修改自动布局', target => applyLayoutWrap(target, event.target.checked, !sketch))} />
        <span>{tr('自动换行')}</span>
      </label>
    </>}
    {allFrames && <label className="check-row">
      <input type="checkbox" aria-label={tr('裁剪超出内容')}
        ref={element => { if (element) element.indeterminate = clipCommon === undefined }}
        aria-checked={clipCommon === undefined ? 'mixed' : !!clipCommon}
        checked={clipCommon === true} disabled={busy}
        onChange={event => {
          const clip = event.target.checked
          commit('裁剪超出内容', target => { target.clip = clip })
        }} />
      <span>{tr('裁剪超出内容')}</span>
    </label>}
    {allSketchFrames && <label className="check-row geometry-adjust-content">
      <input type="checkbox" aria-label={tr('调整大小时调整内容')}
        ref={element => { if (element) element.indeterminate = adjustContentCommon === undefined }}
        aria-checked={adjustContentCommon === undefined ? 'mixed' : !!adjustContentCommon}
        checked={adjustContentCommon === true} disabled={adjustContentDisabled}
        onChange={event => {
          const adjusts = event.target.checked
          commit('调整大小时调整内容', (target, draft) => {
            setSketchFrameAdjustsContent(draft, target, adjusts)
          })
        }} />
      <span>{tr('调整大小时调整内容')}</span>
    </label>}
  </>
}
