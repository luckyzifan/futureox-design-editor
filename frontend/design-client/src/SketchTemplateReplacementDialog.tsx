import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { applyFrameSizePreset, filterFramePresets } from './frame-presets'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey, menuOverlayOwnsEscape, modalBackdropProps, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { sketchLibraryDisabledForDocument } from './sketch-library-external'
import { sketchLibraryRegistryRevision, subscribeSketchLibraryRegistry } from './sketch-library-registry'
import { replaceSketchTemplateWith, sketchTemplates, sketchTemplateTargetGate } from './sketch-templates'
import './frame-presets.css'
import './sketch-variants.css'

export function SketchTemplateReplacementDialog({
  editor,
  targetId,
  onClose,
}: {
  editor: Editor
  targetId: string
  onClose: () => void
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument)
  const isReadOnly = useEditorReadOnly(editor)
  const readOnly = isReadOnly ? (editor.readOnlyMessage || (en ? 'Read-only' : '只读')) : undefined
  const libraryRevision = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const target = doc.nodes[targetId]
  const graphic = !!target?.graphic
  const mounted = useRef({ page: editor.state.page, selection: editor.state.selection[0], generation: editor.sessionGeneration })
  const needle = query.trim().toLocaleLowerCase()
  const templates = useMemo(() => sketchTemplates(doc, graphic)
    .filter(item => !item.library || !sketchLibraryDisabledForDocument(doc, item.library))
    .filter(item => !needle || `${item.node.name} ${item.node.width} ${item.node.height}`.toLocaleLowerCase().includes(needle)),
  [doc, graphic, needle, libraryRevision])
  const presets = useMemo(() => graphic
    ? []
    : filterFramePresets(query, 'all', uiMode === 'sketch' ? 'sketch' : 'figma'),
  [graphic, query, uiMode])
  const title = en ? 'Choose Template' : '选择模板'
  useModalOwnership(dialog, search)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        isCompositionKey(event) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        menuOverlayOwnsEscape()
      ) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const chooseTemplate = (templateId: string, library?: string) => {
    if (editor.readOnly || (library && sketchLibraryDisabledForDocument(editor.authoredDocument, library))) return
    if (editor.sessionGeneration !== mounted.current.generation || editor.state.page !== mounted.current.page ||
        editor.state.selection[0] !== mounted.current.selection) {
      setError(en ? 'The selection changed. Reopen the template picker.' : '所选图层已变化，请关闭后重新打开')
      return
    }
    const placed = replaceSketchTemplateWith(editor, templateId, targetId)
    if (placed) onClose()
    else setError(en ? 'Choose a matching template for the selected layer.' : '请为所选图层选择匹配的模板')
  }
  const choosePreset = (preset: { name: string; width: number; height: number }) => {
    if (graphic || editor.readOnly) return
    if (editor.sessionGeneration !== mounted.current.generation || editor.state.page !== mounted.current.page ||
        editor.state.selection[0] !== mounted.current.selection) {
      setError(en ? 'The selection changed. Reopen the template picker.' : '所选图层已变化，请关闭后重新打开')
      return
    }
    const result = applyFrameSizePreset(editor, preset, targetId)
    if (result.ok) onClose()
    else setError(en && result.error ? result.error : result.error || (en ? 'Template not applied' : '模板未应用'))
  }
  const invalid = !target || target.kind !== 'frame' ||
    sketchTemplateTargetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap(), targetId) !== 'ready'
  return createPortal(
    <div className="frame-preset-backdrop" {...modalBackdropProps(onClose)} onWheel={event => event.stopPropagation()}>
      <section role="dialog" aria-modal="true" aria-label={title} className="frame-preset-panel template-replacement-panel" ref={dialog}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <strong>{title}</strong>
          <button type="button" className="dialog-close-btn" onClick={onClose}>{en ? 'Close' : '关闭'}</button>
        </header>
        <div className="frame-preset-body">
          <div className="frame-preset-toolbar">
            <input ref={search} aria-label={en ? 'Search templates' : '搜索模板'} placeholder={en ? 'Search templates or sizes' : '搜索模板或尺寸'}
              value={query} onChange={event => setQuery(event.target.value)} />
          </div>
          {invalid && <p role="alert">{en ? 'Select a Frame or Graphic container to replace.' : '请先选择一个画框或图形容器。'}</p>}
          {readOnly && <p role="status">{readOnly}</p>}
          {error && <p role="alert">{error}</p>}
          <section className="sketch-frame-template-list" data-replace-template-list={graphic ? 'graphics' : 'frames'}>
            <h3>{graphic ? (en ? 'Graphic templates' : '图形模板') : (en ? 'Frame templates' : '画框模板')}</h3>
            {templates.map(({ node, library }) => (
              <button key={node.id} type="button" data-template-source={node.id} disabled={invalid || !!readOnly}
                onClick={() => chooseTemplate(node.id, library)}>
                <span>{node.name}</span><small>{node.width} × {node.height}</small>
              </button>
            ))}
            {!templates.length && <p className="sketch-template-empty">{en ? 'No matching templates' : '没有匹配的模板'}</p>}
          </section>
          {!graphic && presets.length > 0 && <section className="sketch-frame-template-list" data-replace-preset-list="true">
            <h3>{en ? 'Device sizes' : '设备尺寸'}</h3>
            {presets.map(preset => (
              <button key={preset.id} type="button" disabled={invalid || !!readOnly} onClick={() => choosePreset(preset)}>
                <span>{preset.name}</span><small>{preset.width} × {preset.height}</small>
              </button>
            ))}
          </section>}
        </div>
      </section>
    </div>,
    document.body,
  )
}
