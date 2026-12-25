import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { pageOfNode } from './canvas-navigation'
import type { Editor } from './engine'
import { MAX_TEXT_CODE_UNITS, type DesignNode } from './model'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { translateProfessional } from './professional-dialog-messages'
import { MarkdownView } from './design-ai/MarkdownView'
import { isSpecification, MAX_SPECIFICATION_NAME_LENGTH, specificationMarkdownFileName, specificationText } from './specifications'
import { interactivePath } from './selection-hierarchy'
import { download } from './persistence'
import './specification-dialog.css'

export type SpecificationSession = {
  mode?: 'edit' | 'insert'
  node: DesignNode
  session: number
  documentId: string
  page: string
}

export function SpecificationDialog({ editor, session, onClose }: {
  editor: Editor
  session: SpecificationSession
  onClose: () => void
}) {
  const { locale, uiMode } = useInterfacePreferences(), copy = specificationText[locale]
  const devMode = useFigmaDevMode()
  const snapshot = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
  const readOnly = editor.readOnly || (uiMode === 'figma' && devMode)
  const readOnlyMessage = editor.readOnlyMessage ? translateProfessional(editor.readOnlyMessage, locale) : copy.readOnly
  const [name, setName] = useState(session.node.name)
  const [markdown, setMarkdown] = useState(session.node.text)
  const [failure, setFailure] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const preview = useDeferredValue(markdown)
  const titleId = useId(), source = useRef<HTMLTextAreaElement>(null), backdrop = useRef<HTMLDivElement>(null)
  const keepEditingBtn = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, source)
  const isInsert = session.mode === 'insert'
  const isDirty = name !== session.node.name || markdown !== session.node.text
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (editor.sessionGeneration !== session.session || snapshot.doc.id !== session.documentId) {
      closeRef.current()
    }
  }, [editor.sessionGeneration, snapshot.doc.id, session.session, session.documentId])
  useEffect(() => {
    if (confirmDiscard) keepEditingBtn.current?.focus({ preventScroll: true })
  }, [confirmDiscard])
  const requestClose = useCallback(() => {
    if (isDirty) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }, [isDirty, onClose])
  const handleEscape = useCallback(() => {
    if (confirmDiscard) {
      setConfirmDiscard(false)
      source.current?.focus({ preventScroll: true })
      return
    }
    requestClose()
  }, [confirmDiscard, requestClose])
  const knownNodeIds = useMemo(() => new Set(Object.keys(snapshot.doc.nodes)), [snapshot.doc])
  const selectCanvasNode = useCallback((nodeId: string) => {
    const doc = editor.state.doc
    if (!doc.nodes[nodeId]) {
      editor.notify(copy.missingLayer)
      return
    }
    const ownerPage = pageOfNode(doc, nodeId)
    if (ownerPage && ownerPage !== editor.state.page) editor.switchPage(ownerPage)
    editor.select([nodeId])
    editor.requestReveal([nodeId])
  }, [copy.missingLayer, editor])
  const isStale = () => {
    const { doc } = editor.state, id = session.node.id
    if (editor.sessionGeneration !== session.session || doc.id !== session.documentId ||
        !doc.pages.some(entry => entry.id === session.page)) return true
    if (isInsert) return Boolean(doc.nodes[id])
    const current = doc.nodes[id]
    return !isSpecification(current) ||
      current.name !== session.node.name || current.text !== session.node.text ||
      !interactivePath(doc, session.page, id, false, editor.parentMap(doc)).length
  }
  const tooLong = markdown.length > MAX_TEXT_CODE_UNITS
  const nameTooLong = name.trim().length > MAX_SPECIFICATION_NAME_LENGTH
  const save = () => {
    if (readOnly || editor.readOnly) { setFailure(readOnlyMessage); return }
    if (tooLong || nameTooLong) return
    if (isStale() || editor.state.busy || editor.interactionActive) { setFailure(copy.stale); return }
    if (editor.state.page !== session.page) {
      const switched = editor.switchPage(session.page)
      if (!switched || editor.sessionGeneration !== session.session || editor.state.doc.id !== session.documentId ||
          editor.state.page !== session.page || isStale() || editor.state.busy || editor.interactionActive) {
        setFailure(copy.stale)
        return
      }
    }
    const nextName = name.trim() || copy.untitled
    if (isInsert) {
      const created = structuredClone(session.node)
      created.name = nextName
      created.text = markdown
      const outcome = editor.change('插入规格文档', document => {
        const targetPage = document.pages.find(entry => entry.id === session.page)
        if (!targetPage || document.nodes[created.id]) throw new Error(copy.stale)
        document.nodes[created.id] = created
        targetPage.children.push(created.id)
        if (document.schemaVersion < 10) document.schemaVersion = 10
      }, [created.id])
      if (outcome.status === 'committed') onClose()
      else setFailure(outcome.status === 'rejected' ? outcome.message : copy.stale)
      return
    }
    const id = session.node.id
    const outcome = editor.change('编辑规格文档', document => {
      const target = document.nodes[id]
      if (!isSpecification(target)) throw new Error(copy.stale)
      target.name = nextName
      target.text = markdown
      // Existing text styles stay intact, while stale run ranges cannot span a
      // replacement Markdown source of a different length.
      if (markdown !== session.node.text) delete target.textRuns
    })
    if (outcome.status === 'committed' || outcome.status === 'unchanged') onClose()
    else setFailure(outcome.status === 'rejected' ? outcome.message : copy.stale)
  }
  return <div className="specification-backdrop" ref={backdrop}
    onPointerDown={event => { if (event.target === event.currentTarget) requestClose() }}>
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="specification-editor"
      tabIndex={-1} onKeyDown={event => modalKeyDown(event, handleEscape)}>
      <header>
        <h2 id={titleId}>{isInsert ? copy.insert : copy.edit}</h2>
        <button type="button" className="dialog-close-btn" aria-label={copy.cancel} onClick={requestClose}><X size={15} /></button>
        <label>{copy.name}<input maxLength={MAX_SPECIFICATION_NAME_LENGTH} value={name} disabled={readOnly}
          onChange={event => { setName(event.currentTarget.value); setFailure(''); setConfirmDiscard(false) }} /></label>
      </header>
      {readOnly && <p role="status" className="dialog-status-note" data-testid="specification-readonly-notice">{readOnlyMessage}</p>}
      <div className="specification-panes">
        <label>{copy.source}<textarea ref={source} aria-label={copy.source} value={markdown} disabled={readOnly}
          onChange={event => { setMarkdown(event.currentTarget.value); setFailure(''); setConfirmDiscard(false) }} /></label>
        <section aria-label={copy.preview}><h3>{copy.preview}</h3>
          <div className="specification-preview">
            <MarkdownView text={preview} knownNodeIds={knownNodeIds} onSelectNode={selectCanvasNode} />
          </div>
        </section>
      </div>
      {(failure || tooLong || nameTooLong) && (
        <p role="alert">{tooLong ? copy.tooLong : nameTooLong ? copy.nameTooLong : failure}</p>
      )}
      {confirmDiscard && (
        <div className="specification-discard-confirm" role="alertdialog" aria-label={copy.discardTitle} data-testid="specification-discard-confirm">
          <span>{copy.discardPrompt}</span>
          <div className="specification-discard-actions">
            <button ref={keepEditingBtn} type="button" onClick={() => { setConfirmDiscard(false); source.current?.focus({ preventScroll: true }) }}>{copy.keepEditing}</button>
            <button type="button" className="danger" onClick={onClose}>{copy.discard}</button>
          </div>
        </div>
      )}
      <footer>
        <button type="button" disabled={!markdown.length} onClick={() => download(specificationMarkdownFileName(name, copy.untitled),
          new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))}>{copy.export}</button>
        <button type="button" onClick={requestClose}>{copy.cancel}</button>
        <button type="button" className="primary" disabled={readOnly || tooLong || nameTooLong} onClick={save}>{copy.save}</button>
      </footer>
    </section>
  </div>
}
