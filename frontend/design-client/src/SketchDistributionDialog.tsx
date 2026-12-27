import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { bindSketchDistributionDialog, type SketchDistributionChoice, type SketchDistributionRequest } from './sketch-distribution'

export function SketchDistributionDialog({ editor }: { editor: Editor }) {
  const { uiMode } = useInterfacePreferences()
  const active = useRef<SketchDistributionRequest | null>(null)
  const previousMode = useRef(uiMode)
  const [request, setRequest] = useState<SketchDistributionRequest | null>(null)
  useEffect(() => {
    const unbind = bindSketchDistributionDialog(editor, next => {
      active.current?.cancel()
      active.current = next
      setRequest(next)
    })
    return () => {
      unbind()
      active.current?.cancel()
      active.current = null
    }
  }, [editor])
  useEffect(() => {
    const prev = previousMode.current
    previousMode.current = uiMode
    if (prev === 'sketch' && uiMode !== 'sketch' && active.current) {
      const stale = active.current
      active.current = null
      setRequest(null)
      stale.cancel()
    }
  }, [uiMode])
  if (!request) return null
  const finish = (choice?: SketchDistributionChoice, remember = false) => {
    if (active.current !== request) return
    const apply = !!choice && !editor.readOnly && request.isCurrent()
    active.current = null
    setRequest(current => current === request ? null : current)
    if (apply && choice) request.apply(choice,remember)
    else request.cancel()
  }
  return <DistributionChoices editor={editor} request={request} finish={finish} />
}

function DistributionChoices({ editor, request, finish }: {
  editor: Editor
  request: SketchDistributionRequest
  finish: (choice?: SketchDistributionChoice, remember?: boolean) => void
}) {
  const { locale } = useInterfacePreferences()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const dialog = useRef<HTMLElement>(null), first = useRef<HTMLButtonElement>(null)
  const [remember, setRemember] = useState(false)
  const description = useId()
  // Re-rendered by editor commits so `request.isCurrent()` recomputes. Its
  // outcome depends on document/selection/session state only, never the
  // camera, so panelSnapshot (view-free) keeps the exact same answers while
  // pan/zoom frames stop re-rendering this modal.
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  useModalOwnership(dialog, first)
  const readOnly = useEditorReadOnly(editor)
  const current = !readOnly && request.isCurrent()
  const close = () => finish()
  const choose = (choice: SketchDistributionChoice) => finish(choice, remember)

  return createPortal(<div className="modal-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget && event.button === 0 && event.isPrimary !== false) { event.preventDefault(); close() }
  }}>
    <section ref={dialog} tabIndex={-1} className="remote-modal dialog-compact-alert" role="dialog" aria-modal="true"
      aria-label={label('分布位置', 'Distribution placement')} aria-describedby={description}
      onKeyDown={event => modalKeyDown(event, close)}>
      <h2>{label('分布位置', 'Distribution placement')}</h2>
      <p id={description}>{current
        ? label('贴合整像素会使间距略有不同。选择子像素可保持精确等距。', 'Use whole pixels with slightly different gaps, or use subpixels to keep equal spacing.')
        : label('选区或设置已变化，请重新分布。', 'The selection or settings changed. Distribute again.')}</p>
      <label className="sketch-check-row">
        <input type="checkbox" checked={remember} disabled={!current} onChange={event => setRemember(event.currentTarget.checked)} />
        {label('记住此选择（设置 > 图层）', 'Remember this choice (Settings > Layers)')}
      </label>
      <div className="remote-actions">
        <button ref={first} type="button" onClick={close}>{label('取消', 'Cancel')}</button>
        <button type="button" disabled={!current} onClick={() => choose('pixels')}>{label('按整像素分布', 'Distribute Unevenly')}</button>
        <button type="button" className="primary" disabled={!current} onClick={() => choose('subpixels')}>{label('放到子像素', 'Place on Sub-pixels')}</button>
      </div>
    </section>
  </div>, document.body)
}
