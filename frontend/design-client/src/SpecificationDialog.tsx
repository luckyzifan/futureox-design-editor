import { useDeferredValue, useId, useRef, useState } from 'react'
import type { Editor } from './engine'
import { MAX_TEXT_CODE_UNITS, type DesignNode } from './model'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { MarkdownView } from './design-ai/MarkdownView'
import { isSpecification, specificationText } from './specifications'
import { interactivePath } from './selection-hierarchy'
import { download } from './persistence'
import { filename } from './export-names'
import './specification-dialog.css'

export type SpecificationSession = {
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
  const { locale } = useInterfacePreferences(), copy = specificationText[locale]
  const [name, setName] = useState(session.node.name)
  const [markdown, setMarkdown] = useState(session.node.text)
  const [failure, setFailure] = useState('')
  const preview = useDeferredValue(markdown)
  const titleId = useId(), source = useRef<HTMLTextAreaElement>(null), backdrop = useRef<HTMLDivElement>(null)
  useModalOwnership(backdrop, source)
  const save = () => {
    if (isStale() || editor.state.busy || editor.interactionActive) { setFailure(copy.stale); return }
    const id = session.node.id
    const outcome = editor.change('编辑规格文档', document => {
      const target = document.nodes[id]
      if (!isSpecification(target)) throw new Error(copy.stale)
      target.name = name.trim() || copy.untitled
      target.text = markdown
      // Existing text styles stay intact, while stale run ranges cannot span a
      // replacement Markdown source of a different length.
      if (markdown !== session.node.text) delete target.textRuns
    })
    if (outcome.status === 'committed' || outcome.status === 'unchanged') onClose()
    else setFailure(outcome.status === 'rejected' ? outcome.message : copy.stale)
  }
  const isStale = () => {
    const { doc, page } = editor.state, id = session.node.id
    const current = doc.nodes[id]
    return editor.sessionGeneration !== session.session || doc.id !== session.documentId ||
      page !== session.page || !isSpecification(current) ||
      current.name !== session.node.name || current.text !== session.node.text ||
      !interactivePath(doc, page, id, false, editor.parentMap(doc)).length
  }
  const tooLong = markdown.length > MAX_TEXT_CODE_UNITS
  return <div className="specification-backdrop" ref={backdrop}>
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="specification-editor"
      tabIndex={-1} onKeyDown={event => modalKeyDown(event, onClose)}>
      <header>
        <h2 id={titleId}>{copy.edit}</h2>
        <label>{copy.name}<input value={name} onChange={event => setName(event.currentTarget.value)} /></label>
      </header>
      <div className="specification-panes">
        <label>{copy.source}<textarea ref={source} aria-label={copy.source} value={markdown}
          onChange={event => { setMarkdown(event.currentTarget.value); setFailure('') }} /></label>
        <section aria-label={copy.preview}><h3>{copy.preview}</h3>
          <div className="specification-preview"><MarkdownView text={preview} /></div>
        </section>
      </div>
      {(failure || tooLong) && <p role="alert">{tooLong ? copy.tooLong : failure}</p>}
      <footer>
        <button type="button" disabled={!markdown.length} onClick={() => download(`${filename(name.trim() || copy.untitled)}.md`,
          new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))}>{copy.export}</button>
        <button type="button" onClick={onClose}>{copy.cancel}</button>
        <button type="button" disabled={tooLong} onClick={save}>{copy.save}</button>
      </footer>
    </section>
  </div>
}
