import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ChevronRight, ChevronDown, GripVertical, Layers2 } from 'lucide-react'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import { isCompositionKey } from './modal-keyboard'
import type { DesignDocument, DesignNode, Effect } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import type { StyleField, StyleItem } from './style-stack'
import { moveEffectRowInSlots, movePaintRow, removeEffectRowById, removePaintRowById } from './paint-row-clipboard'

export function useSketchStyleOptions(sketch: boolean) {
  const [option, setOption] = useState(false)
  useEffect(() => {
    if (!sketch) return
    const sync = (event: KeyboardEvent) => setOption(event.altKey && !event.getModifierState('AltGraph'))
    const reset = () => setOption(false)
    window.addEventListener('keydown', sync, true)
    window.addEventListener('keyup', sync, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', sync, true)
      window.removeEventListener('keyup', sync, true)
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [sketch])
  return sketch && option
}

export type StyleDrag = {
  start: (event: DragEvent) => void
  drag: (event: DragEvent) => void
  over: (event: DragEvent) => void
  drop: (event: DragEvent) => void
  end: (event: DragEvent) => void
  keyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void
}

export function isDragOutsideBounds(
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  point: { x: number; y: number } | null,
  margin = 8,
): boolean {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false
  return (
    point.x < rect.left - margin ||
    point.x > rect.right + margin ||
    point.y < rect.top - margin ||
    point.y > rect.bottom + margin
  )
}

const styleDragType = 'application/x-futureox-style-row'

type ReorderGroup = Effect['kind'] | readonly Effect['kind'][]
const reorderGroupKey = (group?: ReorderGroup): string => {
  if (group === undefined) return ''
  if (typeof group === 'string') return group
  return [...group].sort().join('\u0000')
}

export function useSketchStyleReorder(editor: Editor) {
  const active = useRef<{
    document: DesignDocument
    session: number
    nodeId: string
    itemId: string
    field: StyleField
    group: string
    beforeEdit?: () => void
    inspector: HTMLElement | null
    rowEl: HTMLElement | null
    droppedInside: boolean
    lastPoint: { x: number; y: number } | null
    cleanup?: () => void
  } | null>(null)
  useEffect(() => () => {
    active.current?.cleanup?.()
    active.current = null
  }, [])
  return (node: DesignNode, field: StyleField, itemId: string, group?: ReorderGroup, beforeEdit?: () => void): StyleDrag => {
    const groupKey = reorderGroupKey(group)
    const isProtectedTarget = (doc: DesignDocument, pageId: string, targetNodeId: string) => {
      const parents = editor.parentMap(doc)
      return isProtectedPage(doc, pageId) ||
        protectedNodeReason(doc, targetNodeId, createProtectedNodeScope(doc, parents)) !== null
    }
    const canMutateTarget = (doc: DesignDocument, pageId: string, targetNodeId: string) =>
      !editor.readOnly &&
      !editor.state.busy &&
      !editor.interactionActive &&
      editor.state.selection.length === 1 &&
      editor.state.selection[0] === targetNodeId &&
      !isEffectivelyLocked(doc, targetNodeId, editor.parentMap(doc)) &&
      !isProtectedTarget(doc, pageId, targetNodeId)
    const matches = () => {
      const picked = active.current, state = editor.state
      return picked && picked.session === editor.sessionGeneration && picked.document === state.doc &&
        picked.nodeId === node.id && picked.field === field && picked.group === groupKey &&
        canMutateTarget(state.doc, state.page, node.id)
        ? picked : null
    }
    const updateArmedIndicator = (picked: NonNullable<typeof active.current>, point: { x: number; y: number } | null) => {
      const rect = picked.inspector?.getBoundingClientRect()
      const armed = !!rect && rect.width > 0 && rect.height > 0 && isDragOutsideBounds(rect, point)
      if (picked.rowEl) {
        if (armed) picked.rowEl.dataset.dragDeleteArmed = 'true'
        else delete picked.rowEl.dataset.dragDeleteArmed
      }
    }
    return {
      start(event) {
        if (editor.readOnly || !commitPendingEdits(editor) || editor.state.doc.nodes[node.id] !== node ||
            !canMutateTarget(editor.state.doc, editor.state.page, node.id)) {
          event.preventDefault()
          return
        }
        active.current?.cleanup?.()
        const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
        const rowEl = target?.closest<HTMLElement>('.sketch-style-row') ?? null
        const inspector = target?.closest<HTMLElement>('.inspector, .properties-workspace') ?? null
        const onWindowDragOver = (dragOverEvent: globalThis.DragEvent) => {
          const picked = active.current
          if (!picked) return
          if (dragOverEvent.clientX !== 0 || dragOverEvent.clientY !== 0) {
            picked.lastPoint = { x: dragOverEvent.clientX, y: dragOverEvent.clientY }
            updateArmedIndicator(picked, picked.lastPoint)
          }
        }
        const onWindowBlur = () => {
          const picked = active.current
          active.current = null
          picked?.cleanup?.()
        }
        window.addEventListener('dragover', onWindowDragOver, true)
        window.addEventListener('blur', onWindowBlur)
        active.current = {
          document: editor.state.doc,
          session: editor.sessionGeneration,
          nodeId: node.id,
          itemId,
          field,
          group: groupKey,
          beforeEdit,
          inspector,
          rowEl,
          droppedInside: false,
          lastPoint: null,
          cleanup: () => {
            window.removeEventListener('dragover', onWindowDragOver, true)
            window.removeEventListener('blur', onWindowBlur)
            if (rowEl) delete rowEl.dataset.dragDeleteArmed
          },
        }
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(styleDragType, 'move')
      },
      drag(event) {
        const picked = active.current
        if (!picked) return
        if (event.clientX !== 0 || event.clientY !== 0) {
          picked.lastPoint = { x: event.clientX, y: event.clientY }
          updateArmedIndicator(picked, picked.lastPoint)
        }
      },
      over(event) {
        if (!event.dataTransfer.types.includes(styleDragType) || !matches()) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      },
      drop(event) {
        const picked = matches()
        if (!picked || event.dataTransfer.getData(styleDragType) !== 'move') return
        event.preventDefault()
        event.stopPropagation()
        picked.droppedInside = true
        picked.cleanup?.()
        active.current = null
        if (picked.itemId === itemId || !commitPendingEdits(editor) || editor.state.doc !== picked.document ||
            !canMutateTarget(editor.state.doc, editor.state.page, node.id)) return
        beforeEdit?.()
        if (editor.state.doc !== picked.document) return
        editor.updateProperties([node.id], (draft, doc) => {
          const list: StyleItem[] = draft[field]
          const kinds = picked.group ? picked.group.split('\u0000') : undefined
          const indexes = list.flatMap((entry, index) => kinds === undefined ||
            ('kind' in entry && kinds.includes(entry.kind)) ? [index] : [])
          const ordered = indexes.map(index => list[index])
          const from = ordered.findIndex(entry => entry.id === picked.itemId)
          const to = ordered.findIndex(entry => entry.id === itemId)
          if (from < 0 || to < 0) return
          if (field !== 'effects') {
            // Keep index-addressed variable bindings attached to their paint
            // row while the Sketch drag gesture reorders the same stack.
            movePaintRow(draft, field, indexes[from], indexes[to], doc)
            return
          }
          // Effects are index-addressed too; remap bindings while reordering only
          // the matching section slots so unrelated effects keep their place.
          moveEffectRowInSlots(draft, indexes, from, to)
        }, '排列样式')
      },
      end(event) {
        const picked = active.current
        active.current = null
        if (!picked) return
        picked.cleanup?.()
        if (picked.droppedInside) return
        const releasePoint = (event.clientX !== 0 || event.clientY !== 0)
          ? { x: event.clientX, y: event.clientY }
          : picked.lastPoint
        const rect = picked.inspector?.getBoundingClientRect()
        if (!rect || rect.width <= 0 || rect.height <= 0 || !isDragOutsideBounds(rect, releasePoint)) return
        if (
          picked.session !== editor.sessionGeneration ||
          editor.state.doc !== picked.document ||
          !canMutateTarget(editor.state.doc, editor.state.page, picked.nodeId) ||
          !commitPendingEdits(editor) ||
          editor.state.doc !== picked.document
        ) {
          return
        }
        picked.beforeEdit?.()
        if (editor.state.doc !== picked.document) return
        editor.updateProperties([picked.nodeId], (draft, doc) => {
          if (picked.field === 'effects') removeEffectRowById(draft, picked.itemId)
          else removePaintRowById(draft, picked.field, picked.itemId, doc)
        }, '拖出删除样式')
      },
      keyDown(event) {
        if (event.defaultPrevented || isCompositionKey(event.nativeEvent) ||
            event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        const isUp = event.key === 'ArrowUp'
        const isDown = event.key === 'ArrowDown'
        const isDelete = event.key === 'Backspace' || event.key === 'Delete'
        if (!isUp && !isDown && !isDelete) return
        event.preventDefault()
        event.stopPropagation()
        if (!canMutateTarget(editor.state.doc, editor.state.page, node.id) ||
            !commitPendingEdits(editor) ||
            !canMutateTarget(editor.state.doc, editor.state.page, node.id)) return
        const baseDoc = editor.state.doc
        beforeEdit?.()
        if (editor.state.doc !== baseDoc) return
        if (isDelete) {
          editor.updateProperties([node.id], (draft, doc) => {
            if (field === 'effects') removeEffectRowById(draft, itemId)
            else removePaintRowById(draft, field, itemId, doc)
          }, '删除样式')
          return
        }
        const delta = isUp ? -1 : 1
        editor.updateProperties([node.id], (draft, doc) => {
          const list: StyleItem[] = draft[field]
          const kinds = groupKey ? groupKey.split('\u0000') : undefined
          const indexes = list.flatMap((entry, index) => kinds === undefined ||
            ('kind' in entry && kinds.includes(entry.kind)) ? [index] : [])
          const ordered = indexes.map(index => list[index])
          const from = ordered.findIndex(entry => entry.id === itemId)
          const to = from + delta
          if (from < 0 || to < 0 || to >= ordered.length) return
          if (field !== 'effects') {
            movePaintRow(draft, field, indexes[from], indexes[to], doc)
            return
          }
          moveEffectRowInSlots(draft, indexes, from, to)
        }, '排列样式')
      },
    }
  }
}

export function StylePropertyRow({ sketch, sketchCompact, figmaFlat, label, effect, check, actions, extra, children, drag, dragLabel, blendTooltip }: {
  sketch: boolean
  sketchCompact?: boolean
  figmaFlat?: boolean
  label: string
  effect?: boolean
  check: ReactNode
  actions: ReactNode
  extra?: ReactNode
  children: ReactNode
  drag?: StyleDrag
  dragLabel?: string
  blendTooltip?: string
}) {
  const [open, setOpen] = useState(true)
  const details = useId()
  if (!sketch && figmaFlat) {
    return (
      <div className="property-card figma-paint-item" data-style-label={label}>
        {children}
        <div className="figma-paint-row-actions">{extra}{actions}</div>
      </div>
    )
  }
  if (!sketch) return <div className="property-card">
    <div className="property-title">
      {effect ? <b>{label}</b> : <span>{label}</span>}
      {extra}{actions}
    </div>
    {children}
  </div>
  return <div className={sketchCompact ? 'sketch-style-row sketch-style-row-compact' : 'sketch-style-row'}
    data-sketch-compact={sketchCompact ? 'true' : undefined}
    data-style-label={sketchCompact ? label : undefined}
    onDragOver={drag?.over} onDrop={drag?.drop}>
    {!sketchCompact && <div className="sketch-style-header">
      {drag && <span draggable tabIndex={0} className="sketch-style-grip" title={dragLabel} aria-label={dragLabel}
        role="button" onDragStart={drag.start} onDrag={drag.drag} onDragEnd={drag.end} onKeyDown={drag.keyDown}><GripVertical size={14} aria-hidden /></span>}
      {check}
      {extra ? <span>{label}</span> : <button type="button" className="sketch-style-disclosure" aria-expanded={open}
        aria-controls={details} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {label}
      </button>}
      {blendTooltip && <span className="sketch-style-blend-badge" role="img" title={blendTooltip} aria-label={blendTooltip}>
        <Layers2 size={12} aria-hidden />
      </span>}
      {extra}{actions}
    </div>}
    <div className={sketchCompact ? 'sketch-style-compact-line' : 'sketch-style-details'}
      id={sketchCompact ? undefined : details} hidden={!sketchCompact && !extra && !open}>
      {sketchCompact && drag && <span draggable tabIndex={0} className="sketch-style-grip" title={dragLabel} aria-label={dragLabel}
        role="button" onDragStart={drag.start} onDrag={drag.drag} onDragEnd={drag.end} onKeyDown={drag.keyDown}><GripVertical size={12} aria-hidden /></span>}
      {sketchCompact && check}
      <div className={sketchCompact ? 'sketch-style-compact-content' : 'sketch-style-details-content'}>{children}</div>
      {sketchCompact && blendTooltip && <span className="sketch-style-blend-badge" role="img" title={blendTooltip} aria-label={blendTooltip}>
        <Layers2 size={12} aria-hidden />
      </span>}
      {sketchCompact && actions}
    </div>
    {sketchCompact && extra}
  </div>
}
