import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from '../AppSelect'
import type { Editor } from '../engine'
import { useFigmaDevMode } from '../figma-dev-mode'
import { useInterfacePreferences } from '../interface-preference'
import { aiWriteBlocked } from './write-access'
import { useEditorReadOnly } from '../editor-selectors'
import { isCompositionKey, modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import {
  createFirstDraft,
  firstDraftCopy,
  firstDraftLibraries,
  type FirstDraftScreen,
  type FirstDraftTheme,
} from './first-draft'
import {
  closeFirstDraft,
  firstDraftOpen,
  firstDraftSnapshot,
  subscribeFirstDraft,
} from './first-draft-session'

export function FirstDraftDialog({ editor, onClose }: { editor: Editor; onClose(): void }) {
  const { locale, uiMode } = useInterfacePreferences()
  const figmaDev = useFigmaDevMode()
  const copy = firstDraftCopy(locale)
  const modal = useRef<HTMLElement>(null)
  const subjectInput = useRef<HTMLInputElement>(null)
  const [subject, setSubject] = useState('')
  const [screen, setScreen] = useState<FirstDraftScreen>('landing')
  const [theme, setTheme] = useState<FirstDraftTheme>('clean')
  const [libraryId, setLibraryId] = useState('local-basic')
  const [error, setError] = useState('')
  useModalEscape(true, onClose)
  useEditorReadOnly(editor)
  useModalOwnership(modal, subjectInput)
  const currentDoc = useSyncExternalStore(editor.subscribe, () => editor.state, () => editor.state).doc
  const libraries = useMemo(() => firstDraftLibraries(editor, locale), [editor, locale, currentDoc])
  const selectedLibrary = libraries.some(option => option.id === libraryId)
    ? libraryId
    : (libraries[0]?.id ?? 'local-basic')
  const readOnlyReason = uiMode === 'figma' && figmaDev
    ? copy.devModeReadOnly
    : aiWriteBlocked(editor)
      ? copy.readOnly
      : ''
  const busy = editor.state.busy || editor.interactionActive
  const submit = () => {
    if (!subject.trim()) { setError(copy.subjectRequired); return }
    if (readOnlyReason) { setError(readOnlyReason); return }
    if (busy) { setError(copy.createFailed); return }
    const id = createFirstDraft(editor, { subject, screen, theme, libraryId: selectedLibrary }, locale)
    if (!id) { setError(editor.readOnly ? copy.readOnly : copy.createFailed); return }
    onClose()
  }
  return createPortal(
    <div className="first-draft-backdrop" role="presentation"
      {...modalBackdropProps(onClose)}>
      <section ref={modal} className="first-draft-dialog" role="dialog" aria-modal="true"
        aria-label={copy.title} data-testid="first-draft-dialog" tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <div>
            <h2>{copy.title}</h2>
            <p>{copy.localOnly}</p>
          </div>
          <button type="button" aria-label={copy.close} onClick={onClose}>×</button>
        </header>
        <form onSubmit={event => { event.preventDefault(); submit() }}>
          <label>
            <span>{copy.subject}</span>
            <input ref={subjectInput} type="text" aria-label={copy.subject} placeholder={copy.subjectPlaceholder}
              maxLength={120} value={subject}
              onChange={event => { setSubject(event.target.value); setError('') }}
              onKeyDown={event => {
                if (event.key === 'Enter' && isCompositionKey(event.nativeEvent)) event.preventDefault()
              }} />
          </label>
          <label>
            <span>{copy.screen}</span>
            <AppSelect<FirstDraftScreen>
              value={screen}
              ariaLabel={copy.screen}
              triggerTestId="first-draft-screen"
              menuTestId="first-draft-screen-menu"
              minMenuWidth={240}
              options={copy.screens}
              onChange={setScreen}
            />
          </label>
          <label>
            <span>{copy.theme}</span>
            <AppSelect<FirstDraftTheme>
              value={theme}
              ariaLabel={copy.theme}
              triggerTestId="first-draft-theme"
              menuTestId="first-draft-theme-menu"
              minMenuWidth={200}
              options={copy.themes}
              onChange={setTheme}
            />
          </label>
          <label>
            <span>{copy.library}</span>
            <AppSelect<string>
              value={selectedLibrary}
              ariaLabel={copy.library}
              triggerTestId="first-draft-library"
              menuTestId="first-draft-library-menu"
              minMenuWidth={240}
              options={libraries.map(option => ({ value: option.id, label: `${option.name} · ${option.detail}` }))}
              onChange={setLibraryId}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          {!error && readOnlyReason && <p role="alert">{readOnlyReason}</p>}
          <footer>
            <button type="button" onClick={onClose}>{copy.cancel}</button>
            <button type="submit" className="primary" disabled={busy || Boolean(readOnlyReason)}>{copy.create}</button>
          </footer>
        </form>
      </section>
    </div>,
    document.body,
  )
}

/** Mounted with CommandSearch so ⌘K can open the local-only structured draft form. */
export function FirstDraftHost({ editor }: { editor: Editor }) {
  useSyncExternalStore(subscribeFirstDraft, firstDraftSnapshot, () => 0)
  const open = firstDraftOpen()
  if (!open) return null
  return <FirstDraftDialog editor={editor} onClose={closeFirstDraft} />
}
