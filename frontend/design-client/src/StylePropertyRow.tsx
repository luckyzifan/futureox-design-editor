import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronRight, ChevronDown, GripVertical, Layers2 } from 'lucide-react'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Effect } from './model'
import { commitPendingEdits } from './pending-edits'
import type { StyleField, StyleItem } from './style-stack'
import { moveEffectRowInSlots, movePaintRow } from './paint-row-clipboard'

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
  over: (event: DragEvent) => void
  drop: (event: DragEvent) => void
  end: () => void
}

const styleDragType = 'application/x-futureox-style-row'

export function useSketchStyleReorder(editor: Editor) {
  const active = useRef<{ document: DesignDocument; session: number; nodeId: string; itemId: string;
    field: StyleField; group?: string } | null>(null)
  const groupKey = (group?: Effect['kind'] | readonly Effect['kind'][]) =>
    group === undefined ? undefined : typeof group === 'string' ? group : [...group].sort().join('|')
  return (node: DesignNode, field: StyleField, itemId: string, group?: Effect['kind'] | readonly Effect['kind'][], beforeEdit?: () => void): StyleDrag => {
    const currentGroup = groupKey(group)
    const matches = () => {
      const picked = active.current, state = editor.state
      return picked && picked.session === editor.sessionGeneration && picked.document === state.doc &&
        picked.nodeId === node.id && picked.field === field && picked.group === currentGroup &&
        state.selection.length === 1 && state.selection[0] === node.id && !state.busy && !editor.interactionActive
        ? picked : null
    }
    return {
      start(event) {
        if (!commitPendingEdits(editor) || editor.state.doc.nodes[node.id] !== node || editor.state.busy ||
            editor.interactionActive || editor.state.selection.length !== 1 || editor.state.selection[0] !== node.id ||
            isEffectivelyLocked(editor.state.doc, node.id, editor.parentMap())) {
          event.preventDefault()
          return
        }
        active.current = { document: editor.state.doc, session: editor.sessionGeneration, nodeId: node.id, itemId, field, group: currentGroup }
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(styleDragType, 'move')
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
        active.current = null
        if (picked.itemId === itemId || !commitPendingEdits(editor) || editor.state.doc !== picked.document) return
        beforeEdit?.()
        if (editor.state.doc !== picked.document) return
        editor.updateProperties([node.id], draft => {
          const list: StyleItem[] = draft[field]
          const kinds = group === undefined ? undefined
            : typeof group === 'string' ? [group] : group
          const indexes = list.flatMap((entry, index) => kinds === undefined ||
            ('kind' in entry && kinds.includes(entry.kind as Effect['kind'])) ? [index] : [])
          const ordered = indexes.map(index => list[index])
          const from = ordered.findIndex(entry => entry.id === picked.itemId)
          const to = ordered.findIndex(entry => entry.id === itemId)
          if (from < 0 || to < 0) return
          if (field !== 'effects') {
            // Keep index-addressed variable bindings attached to their paint
            // row while the Sketch drag gesture reorders the same stack.
            movePaintRow(draft, field, indexes[from], indexes[to])
            return
          }
          // Effects are index-addressed too; remap bindings while reordering only
          // the matching section slots so unrelated effects keep their place.
          moveEffectRowInSlots(draft, indexes, from, to)
        }, '排列样式')
      },
      end() { active.current = null },
    }
  }
}

export function StylePropertyRow({ sketch, figmaFlat, label, effect, check, actions, extra, children, drag, dragLabel, blendTooltip }: {
  sketch: boolean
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
  return <div className="sketch-style-row" onDragOver={drag?.over} onDrop={drag?.drop}>
    <div className="sketch-style-header">
      {drag && <span draggable className="sketch-style-grip" title={dragLabel} aria-label={dragLabel}
        role="img" onDragStart={drag.start} onDragEnd={drag.end}><GripVertical size={14} aria-hidden /></span>}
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
    </div>
    {extra ? children : <div className="sketch-style-details" id={details} hidden={!open}>{children}</div>}
  </div>
}
