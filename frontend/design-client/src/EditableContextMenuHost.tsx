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
  canEdit: boolean
  canCopy: boolean
  canPaste: boolean
}
type TextCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll'
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

function editableTarget(target: EventTarget | null): EditableTarget | null {
  if (!(target instanceof Element)) return null
  if (target.closest('[data-canvas-text-editor]')) return null
  const element = target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')
  if (!element) return null
  if (element instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has((element.type || 'text').toLowerCase()) && !element.disabled && !element.readOnly ? element : null
  }
  if (element instanceof HTMLTextAreaElement) return element.disabled || element.readOnly ? null : element
  if (element instanceof HTMLElement && element.isContentEditable) return element
  return null
}

function selectionFor(target: EditableTarget): { start: number; end: number } | null {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart, end = target.selectionEnd
    return typeof start === 'number' && typeof end === 'number' ? { start, end } : null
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

export function EditableContextMenuHost() {
  const { locale } = useInterfacePreferences()
  const [menu, setMenu] = useState<EditableMenuState | null>(null)
  const menuRef = useRef<EditableMenuState | null>(null)
  menuRef.current = menu
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      const target = editableTarget(event.target)
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      const selection = selectionFor(target)
      const hasSelection = !!selection && selection.end !== selection.start
      const range = rangeFor(target)
      setMenu({
        point: { x: event.clientX, y: event.clientY },
        target,
        selection,
        range,
        canEdit: commandEnabled('cut') || hasSelection,
        canCopy: hasSelection && commandEnabled('copy'),
        canPaste: commandEnabled('paste'),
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
    setMenu(null)
    if (!state) return
    const apply = () => {
      if (!state.target.isConnected) return
      try { state.target.focus({ preventScroll: true }) } catch { return }
      if (document.activeElement !== state.target) return
      try {
        if (state.target instanceof HTMLInputElement || state.target instanceof HTMLTextAreaElement) {
          if (state.selection && command !== 'undo' && command !== 'redo' && command !== 'paste' && command !== 'selectAll') {
            state.target.setSelectionRange(state.selection.start, state.selection.end)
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
    }
    queueMicrotask(apply)
  }
  const item = (command: TextCommand, zh: string, english: string, enabled: boolean) =>
    <button type="button" role="menuitem" data-menu-command={command} disabled={!enabled} onClick={() => run(command)}>
      {en ? english : zh}
    </button>
  const hasSelection = !!menu.selection && menu.selection.end !== menu.selection.start
  return <ActionContextMenu className="editable-context-menu" point={menu.point}
    label={en ? 'Edit text' : '编辑文本'} returnFocus={menu.target as HTMLElement} onClose={close}>
    {item('undo', '撤销', 'Undo', commandEnabled('undo'))}
    {item('redo', '重做', 'Redo', commandEnabled('redo'))}
    <div role="separator" />
    {item('cut', '剪切', 'Cut', hasSelection && menu.canEdit)}
    {item('copy', '复制', 'Copy', menu.canCopy)}
    {item('paste', '粘贴', 'Paste', menu.canPaste)}
    {item('delete', '删除', 'Delete', hasSelection && menu.canEdit)}
    <div role="separator" />
    {item('selectAll', '全选', 'Select All', commandEnabled('selectAll'))}
  </ActionContextMenu>
}
