import { recordLocalError } from './local-diagnostics'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActionContextMenu } from './ActionContextMenu'
import { desktopBridge } from './desktop'
import { useInterfacePreferences } from './interface-preference'

type EditableTarget = HTMLInputElement | HTMLTextAreaElement | HTMLElement
type EditableMenuState = {
  point: { x: number; y: number }
  target: EditableTarget
  selection: { start: number; end: number } | null
  range: Range | null
  flags: {
    canUndo: boolean
    canRedo: boolean
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canDelete: boolean
    canSelectAll: boolean
  }
}
type TextCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll'
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

const editableMenuCloseListeners = new Set<() => void>()
let activeEditableMenuTarget: EditableTarget | null = null

function notifyEditableMenuClosed() {
  for (const listener of [...editableMenuCloseListeners]) listener()
}

function closestEditableContextMenu(node: EventTarget | null): Element | null {
  const element = node as {
    closest?: (selector: string) => Element | null
    parentElement?: { closest?: (selector: string) => Element | null } | null
  } | null
  return element?.closest?.('.editable-context-menu') ?? element?.parentElement?.closest?.('.editable-context-menu') ?? null
}

export function isEditableContextMenuBlur(event: {
  target: EventTarget | null
  relatedTarget: EventTarget | null
}): boolean {
  if (closestEditableContextMenu(event.relatedTarget)) return true
  if (activeEditableMenuTarget && event.target &&
      (event.target === activeEditableMenuTarget || activeEditableMenuTarget.contains(event.target as Node))) {
    return typeof document !== 'undefined' && !!document.querySelector('.editable-context-menu')
  }
  return false
}

/**
 * Keep an inline rename field alive while `.editable-context-menu` temporarily
 * borrows keyboard focus. Cancels cleanly when focus returns to `currentTarget`
 * (via command execution, Escape, or clicking the input), and invokes
 * `onAbandon` if the menu closes without returning focus (outside click,
 * outside wheel, Tab, window blur, or resize).
 */
export function deferBlurForEditableContextMenu(
  event: { target: EventTarget | null; relatedTarget: EventTarget | null; currentTarget: EventTarget | null },
  onAbandon: () => void,
): (() => void) | null
export function deferBlurForEditableContextMenu(input: HTMLElement | null, onCommit: () => void): () => void
export function deferBlurForEditableContextMenu(
  eventOrInput: { target: EventTarget | null; relatedTarget: EventTarget | null; currentTarget: EventTarget | null } | HTMLElement | null,
  onAbandon: () => void,
): (() => void) | null {
  if (eventOrInput === null || eventOrInput instanceof HTMLElement) {
    const input = eventOrInput
    const doc = input?.ownerDocument ?? (typeof document === 'undefined' ? null : document)
    if (!doc) return () => {}
    let settled = false
    const cleanup = () => {
      if (settled) return
      settled = true
      doc.removeEventListener('pointerdown', onPointerDown, true)
      doc.removeEventListener('focusin', onFocusIn, true)
    }
    const finish = (target: EventTarget | null) => {
      cleanup()
      if (target !== input) onAbandon()
    }
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.('.editable-context-menu')) return
      finish(event.target)
    }
    const onFocusIn = (event: FocusEvent) => {
      if ((event.target as Element | null)?.closest?.('.editable-context-menu')) return
      finish(event.target)
    }
    doc.addEventListener('pointerdown', onPointerDown, true)
    doc.addEventListener('focusin', onFocusIn, true)
    return cleanup
  }
  if (!isEditableContextMenuBlur(eventOrInput)) return null
  const container = eventOrInput.currentTarget as Element | null
  const doc = container?.ownerDocument ?? (typeof document === 'undefined' ? null : document)
  if (!doc) return () => {}
  let settled = false
  const cleanup = () => {
    if (settled) return
    settled = true
    doc.removeEventListener('focusin', onFocusIn, true)
    doc.removeEventListener('pointerdown', onPointerDown, true)
    editableMenuCloseListeners.delete(onMenuClose)
  }
  const settle = (checkFocus: boolean) => {
    if (settled) return
    if (container && !container.isConnected) {
      cleanup()
      return
    }
    if (checkFocus && container && doc.activeElement && container.contains(doc.activeElement)) {
      cleanup()
      return
    }
    cleanup()
    onAbandon()
  }
  const onFocusIn = (focusEvent: FocusEvent) => {
    const target = focusEvent.target as Node | null
    if (!target || closestEditableContextMenu(target)) return
    if (container?.contains(target)) { cleanup(); return }
    settle(false)
  }
  const onPointerDown = (pointerEvent: PointerEvent) => {
    const target = pointerEvent.target as Node | null
    if (closestEditableContextMenu(target)) return
    if (container?.contains(target)) { cleanup(); return }
    settle(false)
  }
  const onMenuClose = () => {
    queueMicrotask(() => settle(true))
  }
  doc.addEventListener('focusin', onFocusIn, true)
  doc.addEventListener('pointerdown', onPointerDown, true)
  editableMenuCloseListeners.add(onMenuClose)
  return cleanup
}

function editableTarget(target: EventTarget | null): EditableTarget | null {
  if (!(target instanceof Element)) return null
  if (target.closest('[data-canvas-text-editor]')) return null
  const element = target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')
  if (!element) return null
  if (element instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has((element.type || 'text').toLowerCase()) && !element.disabled && !element.readOnly ? element : null
  }
  if (element instanceof HTMLTextAreaElement) return element.disabled || element.readOnly ? null : element
  if (element instanceof HTMLElement && (element.isContentEditable ||
      element.getAttribute('contenteditable') === '' || element.getAttribute('contenteditable') === 'true')) return element
  return null
}

function selectionFor(target: EditableTarget): { start: number; end: number } | null {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    let range: { start: number; end: number } | null = null
    try {
      const start = target.selectionStart, end = target.selectionEnd
      if (typeof start === 'number' && typeof end === 'number') range = { start, end }
    } catch { range = null }
    // Number/email-style inputs keep selectionStart null; treat the whole
    // non-empty value as selectable so cut/copy/delete stay available.
    return range ?? { start: 0, end: target.value.length }
  }
  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  return selection && selection.rangeCount > 0 ? { start: selection.anchorOffset, end: selection.focusOffset } : null
}

function rangeFor(target: EditableTarget): Range | null {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return null
  const selection = typeof window !== 'undefined' ? window.getSelection() : null
  return selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null
}

function commandEnabled(command: TextCommand): boolean {
  try {
    if (typeof document.queryCommandEnabled === 'function') return document.queryCommandEnabled(command) !== false
  } catch { return false }
  return true
}

function supportsTextSelectionRange(target: EditableTarget): boolean {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return false
  try { return typeof target.selectionStart === 'number' } catch { return false }
}

export function EditableContextMenuHost() {
  const { locale } = useInterfacePreferences()
  const [menu, setMenu] = useState<EditableMenuState | null>(null)
  const menuRef = useRef<EditableMenuState | null>(null)
  const hadMenuRef = useRef(false)
  const commandPendingRef = useRef(false)
  menuRef.current = menu
  useEffect(() => {
    if (menu) {
      hadMenuRef.current = true
      activeEditableMenuTarget = menu.target
      return
    }
    if (hadMenuRef.current) {
      hadMenuRef.current = false
      if (!commandPendingRef.current) {
        activeEditableMenuTarget = null
        notifyEditableMenuClosed()
      }
    }
  }, [menu])
  useEffect(() => () => {
    if (hadMenuRef.current || activeEditableMenuTarget === menuRef.current?.target) {
      hadMenuRef.current = false
      commandPendingRef.current = false
      activeEditableMenuTarget = null
      notifyEditableMenuClosed()
    }
  }, [])
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      const target = editableTarget(event.target)
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      // Capture the target selection before focusing or opening the menu;
      // browser focus changes can otherwise collapse a contenteditable range.
      const selection = selectionFor(target)
      const range = rangeFor(target)
      const rangeSupported = supportsTextSelectionRange(target)
      if (document.activeElement !== target) {
        try { target.focus({ preventScroll: true }) } catch { return }
      }
      const hasSelection = !!selection && selection.end !== selection.start
      const nativeTextCommand = typeof desktopBridge()?.performTextCommand === 'function'
      // Evaluate every command flag once for this menu, after the target owns
      // focus. Rendering never queries document state again.
      const flags = {
        canUndo: commandEnabled('undo'),
        canRedo: commandEnabled('redo'),
        canCut: hasSelection,
        canCopy: hasSelection && (!rangeSupported || nativeTextCommand || commandEnabled('copy')),
        canPaste: nativeTextCommand || commandEnabled('paste'),
        canDelete: hasSelection,
        canSelectAll: commandEnabled('selectAll'),
      }
      activeEditableMenuTarget = target
      setMenu({
        point: { x: event.clientX, y: event.clientY },
        target,
        selection,
        range,
        flags,
      })
    }
    document.addEventListener('contextmenu', onContextMenu, false)
    return () => document.removeEventListener('contextmenu', onContextMenu, false)
  }, [])
  const close = useCallback(() => setMenu(null), [])
  if (!menu) return null
  const en = locale === 'en'
  const run = (command: TextCommand) => {
    const state = menu
    commandPendingRef.current = true
    setMenu(null)
    if (!state) {
      commandPendingRef.current = false
      return
    }
    const apply = () => {
      try {
        if (!state.target.isConnected) return
        try { state.target.focus({ preventScroll: true }) } catch { return }
        if (document.activeElement !== state.target) return
        try {
          if (state.target instanceof HTMLInputElement || state.target instanceof HTMLTextAreaElement) {
            if (state.selection && command !== 'undo' && command !== 'redo' && command !== 'selectAll') {
              if (supportsTextSelectionRange(state.target)) {
                state.target.setSelectionRange(state.selection.start, state.selection.end)
              } else {
                state.target.select()
              }
            }
          } else if (state.range) {
            const selection = window.getSelection()
            selection?.removeAllRanges()
            selection?.addRange(state.range.cloneRange())
          }
        } catch { return }
        const desktop = desktopBridge()
        if (desktop?.performTextCommand) {
          void desktop.performTextCommand(command).catch(error => { recordLocalError('desktop', error) })
        } else {
          try { document.execCommand(command) } catch (error) { recordLocalError('desktop', error) }
        }
      } finally {
        commandPendingRef.current = false
        if (menuRef.current === null) {
          activeEditableMenuTarget = null
          notifyEditableMenuClosed()
        }
      }
    }
    queueMicrotask(apply)
  }
  const item = (command: TextCommand, zh: string, english: string, enabled: boolean) =>
    <button type="button" role="menuitem" data-menu-command={command} disabled={!enabled} onClick={() => run(command)}>
      {en ? english : zh}
    </button>
  return <ActionContextMenu className="editable-context-menu" point={menu.point}
    label={en ? 'Edit text' : '编辑文本'} returnFocus={menu.target as HTMLElement} onClose={close}>
    {item('undo', '撤销', 'Undo', menu.flags.canUndo)}
    {item('redo', '重做', 'Redo', menu.flags.canRedo)}
    <div role="separator" />
    {item('cut', '剪切', 'Cut', menu.flags.canCut)}
    {item('copy', '复制', 'Copy', menu.flags.canCopy)}
    {item('paste', '粘贴', 'Paste', menu.flags.canPaste)}
    {item('delete', '删除', 'Delete', menu.flags.canDelete)}
    <div role="separator" />
    {item('selectAll', '全选', 'Select All', menu.flags.canSelectAll)}
  </ActionContextMenu>
}
