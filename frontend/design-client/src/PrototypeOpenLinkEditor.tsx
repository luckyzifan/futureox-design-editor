import { useEffect, useRef, useState } from 'react'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { isSafePrototypeUrl, normalizeSafePrototypeUrl } from './prototype'

type SelectionAwareEditor = {
  subscribe?: (listener: () => void) => () => void
  state?: { selection?: readonly string[]; page?: string }
  sessionGeneration?: number
}

function editorContextKey(editor: object | undefined): string {
  const candidate = editor as SelectionAwareEditor | undefined
  if (!candidate?.state) return ''
  const selection = Array.isArray(candidate.state.selection) ? candidate.state.selection.join(',') : ''
  return `${candidate.sessionGeneration ?? 0}\u0000${candidate.state.page ?? ''}\u0000${selection}`
}

/** Draft-first URL editor: intermediate empty or incomplete text stays local
 * and never reaches the atomic prototype validator. Blur/Enter/pending-edit
 * boundaries commit only a safe external URL; a rejected commit keeps the
 * draft and reports the error. */
export function PrototypeOpenLinkEditor({ editor, url, openInNewTab, urlLabel, newTabLabel, disabled = false, resetKey, tr, onCommit, onOpenInNewTabChange }: {
  editor?: object
  url: string | undefined
  openInNewTab: boolean | undefined
  urlLabel: string
  newTabLabel: string
  disabled?: boolean
  resetKey?: string | number
  tr: (source: string) => string
  /** Returns an error message when the document rejected the commit. */
  onCommit: (url: string) => string | undefined
  onOpenInNewTabChange: (openInNewTab: boolean) => void
}) {
  const [draft, setDraft] = useState(url ?? '')
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const draftRef = useRef(draft)
  const urlRef = useRef(url ?? '')
  const propUrlRef = useRef(url ?? '')
  const disabledRef = useRef(disabled)
  const skipBlurCommitRef = useRef(false)
  const lastEditorKeyRef = useRef(editorContextKey(editor))
  draftRef.current = draft
  urlRef.current = url ?? ''
  propUrlRef.current = url ?? ''
  disabledRef.current = disabled
  useEffect(() => {
    const next = url ?? ''
    urlRef.current = next
    draftRef.current = next
    lastEditorKeyRef.current = editorContextKey(editor)
    setDraft(next)
    setError('')
    if (editor) pendingEditsChanged(editor)
  }, [editor, url, resetKey])
  useEffect(() => {
    if (!disabled) return
    const next = urlRef.current
    draftRef.current = next
    setDraft(next)
    setError('')
    if (editor) pendingEditsChanged(editor)
  }, [disabled, editor])
  useEffect(() => {
    const candidate = editor as SelectionAwareEditor | undefined
    if (!candidate || typeof candidate.subscribe !== 'function') return
    lastEditorKeyRef.current = editorContextKey(editor)
    return candidate.subscribe(() => {
      const nextKey = editorContextKey(editor)
      if (nextKey === lastEditorKeyRef.current) return
      lastEditorKeyRef.current = nextKey
      const next = propUrlRef.current
      urlRef.current = next
      draftRef.current = next
      setDraft(next)
      setError('')
      pendingEditsChanged(candidate)
    })
  }, [editor])
  const commit = (): boolean => {
    if (disabledRef.current) {
      const next = urlRef.current
      draftRef.current = next
      setDraft(next)
      setError('')
      if (editor) pendingEditsChanged(editor)
      return true
    }
    const normalized = normalizeSafePrototypeUrl(draftRef.current)
    if (!normalized || !isSafePrototypeUrl(normalized)) {
      setError('Invalid external prototype URL or target')
      return false
    }
    if (normalized === urlRef.current) {
      draftRef.current = normalized
      setDraft(normalized)
      setError('')
      if (editor) pendingEditsChanged(editor)
      return true
    }
    const failure = onCommit(normalized)
    if (failure) {
      setError(failure)
      return false
    }
    urlRef.current = normalized
    draftRef.current = normalized
    setDraft(normalized)
    setError('')
    if (editor) pendingEditsChanged(editor)
    return true
  }
  const commitRef = useRef(commit)
  commitRef.current = commit
  useEffect(() => editor ? registerPendingEdit(editor, {
    dirty: () => !disabledRef.current && draftRef.current !== urlRef.current,
    ownsTarget: target => target === inputRef.current,
    commit: () => commitRef.current(),
  }) : undefined, [editor])
  return (
    <div className="prototype-open-link-editor">
      <input
        ref={inputRef}
        type="url"
        data-testid="prototype-open-link-url"
        aria-label={urlLabel}
        placeholder="https://example.com"
        disabled={disabled}
        value={draft}
        aria-invalid={error ? true : undefined}
        onChange={(ev) => {
          if (disabled) return
          const next = ev.target.value
          draftRef.current = next
          setDraft(next)
          if (error) setError('')
          if (editor) pendingEditsChanged(editor)
        }}
        onBlur={() => {
          if (skipBlurCommitRef.current) {
            skipBlurCommitRef.current = false
            return
          }
          if (disabled || draftRef.current === urlRef.current) return
          commit()
        }}
        onKeyDown={(ev) => {
          if (ev.nativeEvent.isComposing || ev.nativeEvent.keyCode === 229) return
          if (ev.key === 'Enter') {
            ev.preventDefault()
            ev.stopPropagation()
            commit()
          } else if (ev.key === 'Escape') {
            ev.preventDefault()
            ev.stopPropagation()
            skipBlurCommitRef.current = true
            draftRef.current = urlRef.current
            setDraft(urlRef.current)
            setError('')
            if (editor) pendingEditsChanged(editor)
            ev.currentTarget.blur()
          }
        }}
      />
      {error && <p role="alert">{tr(error)}</p>}
      <label className="check-row">
        <input
          type="checkbox"
          data-testid="prototype-open-link-new-tab"
          disabled={disabled}
          checked={openInNewTab !== false}
          onChange={(ev) => { if (!disabled) onOpenInNewTabChange(ev.target.checked) }}
        />
        {newTabLabel}
      </label>
    </div>
  )
}
