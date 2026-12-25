import { usePropertyText } from './property-interface-messages'
import { AppSuggestionInput } from './AppSuggestionInput'
import { createInputDiagnostics, InputFamily, InputPhase } from './input-diagnostics'
import { modalOwnsKeyboard } from './modal-keyboard'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type InputHTMLAttributes, type MutableRefObject } from 'react'
import type { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'

/** Deferred document field: preserve invalid/conflicting drafts and veto lifecycle boundaries. */
export function DraftInput({ value, onCommit, validate = () => true, normalize = (value) => value,
  editor: explicitEditor, diagnosticFamily = InputFamily.generic, selectOnMount, resetRef, revertOnInvalid = false, revertOnBlur = false, forwardHistoryKeys = false, suggestions, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string
  onCommit: (value: string) => void
  validate?: (value: string) => boolean
  normalize?: (value: string) => string
  editor?: Editor
  diagnosticFamily?: number
  /** Optional app-owned suggestion values; never rendered as a native datalist. */
  suggestions?: readonly string[]
  /** Select the whole value once the field is mounted, for fields that replace it. */
  selectOnMount?: boolean
  /** Revert invalid or rejected edits back to `value` on Enter/blur instead of staying dirty. */
  revertOnInvalid?: boolean
  /** Numeric fields can discard invalid drafts on blur while explicit Enter retains the error. */
  revertOnBlur?: boolean
  /** Imperative clean-draft reset for callers that apply a draft outside Enter/blur (e.g. ArrowUp/Down). */
  resetRef?: MutableRefObject<(() => void) | null>
  /** Document numeric field: hand a clean draft's ⌘Z/⇧⌘Z to the document
      command stack like single-value number fields (#5381); a typed draft
      keeps native text undo ownership. */
  forwardHistoryKeys?: boolean
}) {
  const { tr } = usePropertyText()
  const inherited = useContext(PendingEditContext), editor = explicitEditor || inherited
  const diagnostic = useMemo(() => createInputDiagnostics(editor, diagnosticFamily), [editor, diagnosticFamily])
  useEffect(() => () => diagnostic.dispose(), [diagnostic])
  const [draft, setDraft] = useState(value)
  const input = useRef<HTMLInputElement>(null), latest = useRef(value), original = useRef(value)
  const menuBlurCleanup = useRef<(() => void) | null>(null)
  const cancelMenuBlur = useCallback(() => {
    menuBlurCleanup.current?.()
    menuBlurCleanup.current = null
  }, [])
  useEffect(() => cancelMenuBlur, [cancelMenuBlur])
  useEffect(() => {
    if (input.current?.validity.customError) input.current.setCustomValidity(tr('输入无效或属性已变化；输入已保留，请修正或按 Esc 取消'))
  }, [tr])
  const composing = useRef(false), session = useRef(editor?.sessionGeneration)
  const renderedSession = editor?.sessionGeneration
  const dirty = useCallback(() => composing.current || latest.current !== original.current, [])
  const startDraft = () => {
    if (!dirty()) session.current = renderedSession
  }
  const changed = () => { if (editor) pendingEditsChanged(editor) }
  const revertDraft = () => {
    original.current = value
    latest.current = value
    setDraft(value)
    session.current = editor?.sessionGeneration
    input.current?.setCustomValidity('')
    changed()
  }
  const finish = (revertInvalid = revertOnInvalid) => {
    if (!dirty()) return true
    if (composing.current) return false
    diagnostic.start()
    const next = normalize(latest.current)
    if (!validate(next) || value !== original.current || (editor && session.current !== editor.sessionGeneration)) {
      diagnostic.valid(false)
      if (revertInvalid) {
        diagnostic.cancel()
        revertDraft()
        return true
      }
      input.current?.setCustomValidity(tr('输入无效或属性已变化；输入已保留，请修正或按 Esc 取消'))
      input.current?.reportValidity()
      return false
    }
    diagnostic.valid(true)
    const changedValue = next !== original.current
    if (changedValue) {
      const before = editor?.state.doc
      if (editor) editor.lastChangeOutcome = 'idle'
      onCommit(next)
      if (editor && before === editor.state.doc) {
        if (editor.lastChangeOutcome === 'unchanged') {
          diagnostic.finish(false, true)
          revertDraft()
          return true
        }
        if (revertOnInvalid) {
          diagnostic.finish(false, false)
          revertDraft()
          return true
        }
        diagnostic.finish(false, false); return false
      }
    }
    diagnostic.finish(changedValue, !!editor || !changedValue)
    original.current = next; latest.current = next; setDraft(next)
    input.current?.setCustomValidity(''); changed()
    return true
  }
  const commit = useRef(finish); commit.current = finish
  const reset = () => {
    composing.current = false
    original.current = value
    latest.current = value
    setDraft(value)
    if (input.current) {
      input.current.value = value
      input.current.setCustomValidity('')
    }
    session.current = editor?.sessionGeneration
    changed()
  }
  const resetCallback = useRef(reset); resetCallback.current = reset
  useLayoutEffect(() => {
    if (!resetRef) return
    resetRef.current = () => resetCallback.current()
    return () => { resetRef.current = null }
  }, [resetRef])
  // `autoFocus` on the input has already run (children commit first). A focus
  // handler is not enough here: a window without focus never dispatches focus
  // events, while typed text still reaches the field.
  useLayoutEffect(() => { if (selectOnMount) input.current?.select() }, [selectOnMount])
  useEffect(() => editor ? registerPendingEdit(editor, {
    dirty,
    ownsTarget: forwardHistoryKeys ? (target) => target === input.current : undefined,
    revertOnBlur,
    commit: () => commit.current(),
  }) : undefined, [editor, dirty, forwardHistoryKeys, revertOnBlur])
  useEffect(() => {
    if (!dirty()) { original.current = value; latest.current = value; setDraft(value); session.current = editor?.sessionGeneration }
  }, [value, dirty, editor?.state.doc, editor?.sessionGeneration])
  return <AppSuggestionInput {...props} ref={input} suggestions={suggestions ?? []} value={draft} data-document-number={editor && forwardHistoryKeys ? '' : undefined}
    aria-invalid={dirty() ? !validate(normalize(draft)) : (draft !== '' && !validate(normalize(draft)))}
    onFocus={(event) => { cancelMenuBlur(); startDraft(); diagnostic.event(InputPhase.focus); props.onFocus?.(event) }}
    onChange={(event) => { startDraft(); diagnostic.start(); latest.current = event.currentTarget.value; setDraft(latest.current); event.currentTarget.setCustomValidity(''); changed() }}
    onCompositionStart={() => { startDraft(); diagnostic.start(); diagnostic.event(InputPhase.compositionStart); composing.current = true; changed() }}
    onCompositionEnd={(event) => { diagnostic.event(InputPhase.compositionEnd); composing.current = false; latest.current = event.currentTarget.value; setDraft(latest.current); changed() }}
    onBlur={(event) => {
      diagnostic.event(InputPhase.blur)
      const related = event.relatedTarget as Element | null
      if (related?.closest?.('.editable-context-menu')) {
        cancelMenuBlur()
        const finishAfterMenu = (away: EventTarget | null) => {
          const target = away as Element | null
          if (target === input.current) { cancelMenuBlur(); return }
          cancelMenuBlur()
          commit.current(revertOnInvalid || revertOnBlur)
        }
        const onPointerDown = (down: PointerEvent) => {
          if ((down.target as Element | null)?.closest?.('.editable-context-menu')) return
          finishAfterMenu(down.target)
        }
        const onFocusIn = (event: FocusEvent) => {
          if ((event.target as Element | null)?.closest?.('.editable-context-menu')) return
          finishAfterMenu(event.target)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('focusin', onFocusIn, true)
        menuBlurCleanup.current = () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('focusin', onFocusIn, true)
        }
        return
      }
      cancelMenuBlur()
      finish(revertOnInvalid || revertOnBlur)
    }}
    onKeyDown={(event) => {
      props.onKeyDown?.(event)
      if (event.defaultPrevented || composing.current || event.nativeEvent.isComposing) return
      if (forwardHistoryKeys && editor && !dirty() && !event.altKey && event.ctrlKey !== event.metaKey &&
          event.key.toLowerCase() === 'z' && !modalOwnsKeyboard(event.currentTarget) &&
          !editor.interactionActive && !editor.state.busy) {
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) editor.redo()
        else editor.undo()
        return
      }
      if (event.key === 'Enter' && finish()) event.currentTarget.blur()
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); diagnostic.cancel(); original.current = value; latest.current = value; setDraft(value); session.current = editor?.sessionGeneration
        event.currentTarget.setCustomValidity(''); changed()
        event.currentTarget.blur()
      }
    }}
  />
}
