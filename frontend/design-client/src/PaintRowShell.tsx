import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import { isCompositionKey } from './modal-keyboard'
import { usePropertyText } from './property-interface-messages'
import { shortcutPlatform } from './shortcut-profiles'
import type { StyleField } from './style-stack'

/** A focusable inspector paint row: pointer drag reorders the stack (one undo
 * step on drop) and ⌘C/⌘V/⌘D/⌫ act on the single focused paint, never the layer. */
export function PaintRowShell({ field, index, count, itemId, selected, clipboard = true, disabled = false, onSelect, onReorder, onCopy, onPaste, onDuplicate, onDelete, onUndo, onRedo, children }: {
  field: StyleField
  index: number
  count: number
  itemId: string
  selected: boolean
  clipboard?: boolean
  disabled?: boolean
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
  const handleRef = useRef<HTMLButtonElement>(null)
  const drop = useRef<number | null>(null), dragging = useRef<number | null>(null), pointer = useRef<number | null>(null), outside = useRef(false)
  const stopCancel = useRef<(() => void) | null>(null)
  useEffect(() => () => { stopCancel.current?.(); stopCancel.current = null }, [])
  const rows = (handle: HTMLElement) => [...(handle.closest('.inspector') ?? document)
    .querySelectorAll<HTMLElement>(`[data-paint-row][data-paint-field="${field}"]`)]
  const modelIndexOf = (row: HTMLElement | undefined, fallback: number) => {
    const raw = row?.getAttribute('data-paint-index')
    const parsed = raw === null || raw === undefined ? Number.NaN : Number(raw)
    return Number.isInteger(parsed) ? parsed : fallback
  }
  const paintDrop = (handle: HTMLElement, slot: number | null, activeDom?: number | null) => {
    const list = rows(handle)
    for (const row of list) { row.removeAttribute('data-paint-drop'); row.removeAttribute('data-paint-dragging') }
    if (activeDom !== undefined && activeDom !== null) list[activeDom]?.setAttribute('data-paint-dragging', '')
    if (slot === null) return
    if (slot < list.length) list[slot].setAttribute('data-paint-drop', 'before')
    else if (list.length) list[list.length - 1].setAttribute('data-paint-drop', 'after')
  }
  const finish = (handle: HTMLElement, cancel: boolean) => {
    stopCancel.current?.()
    stopCancel.current = null
    const fromDom = dragging.current, slot = drop.current, remove = outside.current, pid = pointer.current
    dragging.current = null; drop.current = null; pointer.current = null; outside.current = false
    if (pid !== null && (typeof handle.hasPointerCapture !== 'function' || handle.hasPointerCapture(pid))) {
      try {
        handle.releasePointerCapture?.(pid)
      } catch (error) {
        void error
      }
    }
    paintDrop(handle, null)
    if (cancel || disabled || fromDom === null) return
    if (remove) { onDelete(); return }
    if (slot === null) return
    const toDom = slot > fromDom ? slot - 1 : slot
    if (toDom === fromDom) return
    const list = rows(handle)
    const fromModel = modelIndexOf(list[fromDom], index)
    const toModel = modelIndexOf(list[toDom], toDom)
    if (toModel !== fromModel) onReorder(fromModel, toModel)
  }
  useEffect(() => {
    if (disabled && dragging.current !== null && handleRef.current) {
      finish(handleRef.current, true)
    }
  }, [disabled])
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    if (disabled || event.isPrimary === false || event.button !== 0 || count < 2) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    const list = rows(handle)
    const currentRow = handle.closest<HTMLElement>('[data-paint-row]')
    const fromDom = currentRow ? list.indexOf(currentRow) : list.findIndex(row => modelIndexOf(row, -1) === index)
    if (fromDom < 0) return
    stopCancel.current?.()
    dragging.current = fromDom
    drop.current = fromDom
    outside.current = false
    pointer.current = event.pointerId
    try {
      handle.setPointerCapture?.(event.pointerId)
    } catch (error) {
      void error
    }
    const onCancelKey = (keyEvent: globalThis.KeyboardEvent) => {
      if (keyEvent.key !== 'Escape' || isCompositionKey(keyEvent)) return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      finish(handle, true)
    }
    const onBlur = () => finish(handle, true)
    window.addEventListener('keydown', onCancelKey, true)
    window.addEventListener('blur', onBlur)
    stopCancel.current = () => {
      window.removeEventListener('keydown', onCancelKey, true)
      window.removeEventListener('blur', onBlur)
    }
    paintDrop(handle, fromDom, fromDom)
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
    paintDrop(event.currentTarget, slot, dragging.current)
  }
  const handleDragHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || count < 2 || event.defaultPrevented || isCompositionKey(event.nativeEvent) ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    event.stopPropagation()
    const delta = event.key === 'ArrowUp' ? -1 : 1
    const handle = event.currentTarget
    const list = rows(handle)
    const currentRow = handle.closest<HTMLElement>('[data-paint-row]')
    const fromDom = currentRow ? list.indexOf(currentRow) : list.findIndex(row => modelIndexOf(row, -1) === index)
    if (fromDom >= 0) {
      const toDom = fromDom + delta
      if (toDom < 0 || toDom >= list.length) return
      const fromModel = modelIndexOf(list[fromDom], index)
      const toModel = modelIndexOf(list[toDom], toDom)
      if (toModel !== fromModel) onReorder(fromModel, toModel)
      return
    }
    const target = index + delta
    if (target >= 0 && target < count) onReorder(index, target)
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
    const editable = (event.target as Element | null)?.closest?.('input,textarea,[contenteditable]:not([contenteditable="false"])')
    if (editable) return
    const primary = shortcutPlatform() === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    const command = primary && !event.altKey ? event.key.toLowerCase() : ''
    if (command === 'z' && !event.altKey) {
      if (disabled) return
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) onRedo()
      else onUndo()
      return
    }
    const rowCommand = primary && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : ''
    const isCopy = clipboard && rowCommand === 'c'
    const isPaste = clipboard && !disabled && rowCommand === 'v'
    const isDuplicate = !disabled && rowCommand === 'd'
    const isDelete = !disabled && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === 'Backspace' || event.key === 'Delete')
    if (!isCopy && !isPaste && !isDuplicate && !isDelete) return
    event.preventDefault()
    event.stopPropagation()
    if (isCopy) onCopy()
    else if (isPaste) onPaste()
    else if (isDuplicate) onDuplicate()
    else if (isDelete) onDelete()
  }
  return <div className="paint-row-shell" data-paint-row="" data-paint-field={field} data-paint-index={index} data-paint-id={itemId}
    data-paint-selected={selected || undefined} tabIndex={0}
    onFocusCapture={() => onSelect(itemId)}
    onPointerDown={event => {
      if (!(event.target as Element | null)?.closest?.('input,button,select,textarea,[contenteditable]')) onSelect(itemId)
    }}
    onKeyDown={key}>
    <button ref={handleRef} type="button" className="paint-row-drag-handle" aria-label={tr('拖动排序')} title={tr('拖动调整叠放顺序')}
      disabled={disabled || count < 2} onPointerDown={start} onPointerMove={move}
      onKeyDown={handleDragHandleKeyDown}
      onPointerUp={event => { if (pointer.current === event.pointerId) finish(event.currentTarget, false) }}
      onPointerCancel={event => { if (pointer.current === event.pointerId) finish(event.currentTarget, true) }}
      onLostPointerCapture={event => { if (pointer.current === event.pointerId) finish(event.currentTarget, true) }}>
      <GripVertical size={12} aria-hidden="true" />
    </button>
    {children}
  </div>
}
