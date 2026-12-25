import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import { usePropertyText } from './property-interface-messages'
import { shortcutPlatform } from './shortcut-profiles'
import type { StyleField } from './style-stack'

/** A focusable inspector paint row: pointer drag reorders the stack (one undo
 * step on drop) and ⌘C/⌘V/⌘D/⌫ act on the single focused paint, never the layer. */
export function PaintRowShell({ field, index, count, itemId, selected, clipboard = true, onSelect, onReorder, onCopy, onPaste, onDuplicate, onDelete, onUndo, onRedo, children }: {
  field: StyleField
  index: number
  count: number
  itemId: string
  selected: boolean
  clipboard?: boolean
  onSelect: (id: string) => void
  onReorder: (from: number, to: number) => void
  onCopy: () => void
  onPaste: () => void
  onDuplicate: () => void
  onDelete: () => void
  onUndo: () => void
  onRedo: () => void
  children: ReactNode
}) {
  const { tr } = usePropertyText()
  const drop = useRef<number | null>(null), dragging = useRef<number | null>(null), pointer = useRef<number | null>(null), outside = useRef(false)
  const rows = (handle: HTMLElement) => [...(handle.closest('.inspector') ?? document)
    .querySelectorAll<HTMLElement>(`[data-paint-row][data-paint-field="${field}"]`)]
  const paintDrop = (handle: HTMLElement, slot: number | null) => {
    const list = rows(handle)
    for (const row of list) { row.removeAttribute('data-paint-drop'); row.removeAttribute('data-paint-dragging') }
    if (slot === null) return
    for (const row of list) row.removeAttribute('data-paint-drop')
    if (slot < list.length) list[slot].setAttribute('data-paint-drop', 'before')
    else if (list.length) list[list.length - 1].setAttribute('data-paint-drop', 'after')
  }
  const finish = (handle: HTMLElement, cancel: boolean) => {
    const from = dragging.current, slot = drop.current, remove = outside.current
    dragging.current = null; drop.current = null; pointer.current = null; outside.current = false
    paintDrop(handle, null)
    if (cancel || from === null) return
    if (remove) { onDelete(); return }
    if (slot === null) return
    const to = slot > from ? slot - 1 : slot
    if (to !== from) onReorder(from, to)
  }
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0 || count < 2) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    dragging.current = index
    drop.current = index
    outside.current = false
    pointer.current = event.pointerId
    handle.setPointerCapture?.(event.pointerId)
    paintDrop(handle, index)
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    if (pointer.current !== event.pointerId || dragging.current === null) return
    const inspector = event.currentTarget.closest('.inspector')?.getBoundingClientRect()
    const outsideViewport = event.clientX < 0 || event.clientY < 0 ||
      event.clientX > window.innerWidth || event.clientY > window.innerHeight
    if (outsideViewport || (inspector && inspector.width > 0 && inspector.height > 0 &&
        (event.clientX < inspector.left || event.clientX > inspector.right ||
         event.clientY < inspector.top || event.clientY > inspector.bottom))) {
      outside.current = true; drop.current = null
      paintDrop(event.currentTarget, null)
      return
    }
    outside.current = false
    const list = rows(event.currentTarget)
    let slot = list.length
    for (let at = 0; at < list.length; at++) {
      const rect = list[at].getBoundingClientRect()
      if (event.clientY < rect.top + rect.height / 2) { slot = at; break }
    }
    drop.current = slot
    for (const row of list) row.removeAttribute('data-paint-drop')
    for (const row of list) row.removeAttribute('data-paint-dragging')
    list[dragging.current]?.setAttribute('data-paint-dragging', '')
    if (slot < list.length) list[slot].setAttribute('data-paint-drop', 'before')
    else if (list.length) list[list.length - 1].setAttribute('data-paint-drop', 'after')
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const editable = (event.target as Element | null)?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')
    if (editable) return
    const primary = shortcutPlatform() === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    const command = primary && !event.altKey ? event.key.toLowerCase() : ''
    if (command === 'z' && !event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) onRedo()
      else onUndo()
      return
    }
    const rowCommand = primary && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : ''
    const handled = rowCommand === 'c' || rowCommand === 'v' || rowCommand === 'd' ||
      (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === 'Backspace' || event.key === 'Delete'))
    if (!handled) return
    event.preventDefault()
    event.stopPropagation()
    if (rowCommand === 'c' && clipboard) onCopy()
    else if (rowCommand === 'v' && clipboard) onPaste()
    else if (rowCommand === 'd') onDuplicate()
    else if (!rowCommand) onDelete()
  }
  return <div className="paint-row-shell" data-paint-row="" data-paint-field={field} data-paint-index={index} data-paint-id={itemId}
    data-paint-selected={selected || undefined} tabIndex={0}
    onFocusCapture={() => onSelect(itemId)}
    onPointerDown={event => {
      if (!(event.target as Element | null)?.closest?.('input,button,select,textarea,[contenteditable]')) onSelect(itemId)
    }}
    onKeyDown={key}>
    <button type="button" className="paint-row-drag-handle" tabIndex={-1} aria-label={tr('拖动排序')} title={tr('拖动调整叠放顺序')}
      disabled={count < 2} onPointerDown={start} onPointerMove={move}
      onPointerUp={event => finish(event.currentTarget, false)}
      onPointerCancel={event => finish(event.currentTarget, true)}
      onLostPointerCapture={event => { if (pointer.current === event.pointerId) finish(event.currentTarget, true) }}>
      <GripVertical size={12} aria-hidden="true" />
    </button>
    {children}
  </div>
}