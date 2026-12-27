import { HostFileInput } from './HostFileInput'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import { useFigmaDevMode } from './figma-dev-mode'
import { ImportOwner } from './import-ownership'
import { useInterfacePreferences } from './interface-preference'
import { isCompositionKey } from './modal-keyboard'
import { commitPendingEdits, pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { installLibrary, uninstallLibrary } from './design-system'
import {
  isSketchDocumentLibraryDisabled,
  renameSketchDocument,
  setSketchDocumentType,
  sketchDocumentType,
  type SketchDocumentType,
} from './sketch-document-settings'
import {
  markSketchDocumentLibraryEnabled,
  detachAndUninstallLibrary,
  importSketchLibraryFile,
  libraryIsReferenced,
  libraryMessage,
} from './sketch-library-operations'
import {
  builtinSketchLibraryRecords,
  sketchLibraryPackage,
  sketchLibraryRecords,
  subscribeSketchLibraryRegistry,
  type SketchLibraryRecord,
} from './sketch-library-registry'

const EMPTY_RECORDS: readonly SketchLibraryRecord[] = []

function DocumentNameField({ editor, locale, readOnly }: { editor: Editor; locale: 'zh-CN' | 'en'; readOnly: boolean }) {
  const en = locale === 'en'
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument, () => editor.authoredDocument)
  const editorBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy, () => editor.state.busy)
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const effectiveReadOnly = readOnly || editorReadOnly
  const fieldDisabled = effectiveReadOnly || editorBusy || interactionActive
  const [name, setName] = useState(doc.name)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef(doc.name)
  const docNameRef = useRef(doc.name)
  const composingRef = useRef(false)
  const committingRef = useRef(false)
  const isDirty = useCallback(
    () => composingRef.current || nameRef.current !== docNameRef.current,
    [],
  )
  useEffect(() => {
    docNameRef.current = doc.name
    nameRef.current = doc.name
    composingRef.current = false
    setName(doc.name)
    setError('')
    pendingEditsChanged(editor)
  }, [doc.id, doc.name, editor])
  const commit = (): boolean => {
    if (!isDirty()) return true
    if (composingRef.current) return false
    if (effectiveReadOnly || editor.readOnly) {
      setError(en ? 'This document is read-only.' : '当前文档为只读，无法重命名文档。')
      return false
    }
    const trimmed = nameRef.current.trim()
    if (!trimmed) {
      setError(en ? 'Document name cannot be empty.' : '文档名称不能为空。')
      return false
    }
    if (trimmed === docNameRef.current) {
      nameRef.current = trimmed
      setName(trimmed)
      setError('')
      pendingEditsChanged(editor)
      return true
    }
    committingRef.current = true
    let renamed = false
    try {
      renamed = renameSketchDocument(editor, trimmed)
    } finally {
      committingRef.current = false
    }
    if (!renamed) {
      setError(en ? 'Could not rename the document.' : '无法重命名文档。')
      return false
    }
    docNameRef.current = trimmed
    nameRef.current = trimmed
    setName(trimmed)
    setError('')
    pendingEditsChanged(editor)
    return true
  }
  const commitRef = useRef(commit)
  commitRef.current = commit
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => !committingRef.current && isDirty(),
    ownsTarget: target => target === inputRef.current,
    commit: () => commitRef.current(),
  }), [editor, isDirty])
  return (
    <form className="dialog-card" onSubmit={event => { event.preventDefault(); void commit() }}>
      <label className="dialog-row" htmlFor="document-settings-name">
        {en ? 'Document name' : '文档名称'}
      </label>
      <input
        ref={inputRef}
        id="document-settings-name"
        data-testid="document-settings-name"
        aria-label={en ? 'Document name' : '文档名称'}
        value={name}
        maxLength={200}
        disabled={fieldDisabled}
        onChange={event => {
          const next = event.currentTarget.value
          nameRef.current = next
          setName(next)
          setError('')
          pendingEditsChanged(editor)
        }}
        onCompositionStart={() => {
          composingRef.current = true
          pendingEditsChanged(editor)
        }}
        onCompositionEnd={event => {
          composingRef.current = false
          const next = event.currentTarget.value
          nameRef.current = next
          setName(next)
          pendingEditsChanged(editor)
        }}
        onKeyDown={event => {
          if (composingRef.current || isCompositionKey(event.nativeEvent)) return
          if (event.key === 'Escape' && isDirty()) {
            event.preventDefault()
            event.stopPropagation()
            nameRef.current = docNameRef.current
            setName(docNameRef.current)
            setError('')
            pendingEditsChanged(editor)
          }
        }}
      />
      <div className="dialog-footer-end">
        <button type="submit" className="dialog-btn primary" disabled={fieldDisabled || !name.trim() || name.trim() === doc.name}>
          {en ? 'Rename' : '重命名'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

export function DocumentGeneralSettings({ editor }: { editor: Editor }) {
  const { locale } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const en = locale === 'en'
  const state = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const readOnly = editorReadOnly || (uiMode === 'figma' && devMode)
  const type = sketchDocumentType(state.doc)
  const [error, setError] = useState('')
  const changeType = (next: SketchDocumentType) => {
    if (readOnly || editor.readOnly) {
      setError(en ? 'This document is read-only.' : '当前文档为只读，无法更改文档类型。')
      return
    }
    if (editor.state.busy || editor.interactionActive) return
    if (!commitPendingEdits(editor)) return
    if (next === type) return
    if (!setSketchDocumentType(editor, next)) {
      setError(en ? 'Could not change the document type.' : '无法更改文档类型。')
      return
    }
    setError('')
  }
  return (
    <div data-testid="document-settings-general-panel">
      <DocumentNameField editor={editor} locale={locale} readOnly={readOnly} />
      <fieldset className="dialog-card" data-testid="document-settings-type">
        <legend className="dialog-card-title">{en ? 'Document type' : '文档类型'}</legend>
        {([
          ['standard', en ? 'Standard' : '标准文档', en ? 'A regular design document.' : '常规设计文档。'],
          ['library', en ? 'Library' : '组件库', en ? 'Make components and styles reusable in other documents.' : '让组件和样式可在其他文档中复用。'],
          ['template', en ? 'Template' : '模板', en ? 'Use this document as a starting point for new designs.' : '将此文档作为新设计的起点。'],
        ] as const).map(([value, label, help]) => (
          <label className="check-row" key={value}>
            <input
              type="radio"
              name="document-settings-type"
              value={value}
              data-testid={`document-settings-type-${value}`}
              checked={type === value}
              disabled={readOnly || state.busy || interactionActive}
              onChange={() => changeType(value)}
            />
            <span><strong>{label}</strong> · {help}</span>
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
      </fieldset>
      <p className="dialog-status-note">
        {en
          ? 'Document type and enabled libraries are saved with the document.'
          : '文档类型与启用的组件库会随文档一起保存。'}
      </p>
    </div>
  )
}

type Entry = {
  id: string
  name: string
  version: number
  record?: SketchLibraryRecord
  installed: boolean
  installedVersion?: number
}

export function SketchDocumentLibraries({ editor }: { editor: Editor }) {
  const { locale } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const en = locale === 'en'
  const doc = useSyncExternalStore(editor.subscribe, () => editor.authoredDocument, () => editor.authoredDocument)
  const editorBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy, () => editor.state.busy)
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const readOnly = editorReadOnly || (uiMode === 'figma' && devMode)
  const records = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRecords, () => EMPTY_RECORDS)
  const picker = useRef<HTMLInputElement>(null)
  const imports = useState(() => new ImportOwner())[0]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dragActive, setDragActive] = useState(false)
  useEffect(() => {
    imports.activate()
    return () => imports.dispose()
  }, [imports, editor])
  useEffect(() => {
    const input = picker.current
    const onCancel = () => { imports.invalidate(); setBusy(false) }
    input?.addEventListener('cancel', onCancel)
    return () => input?.removeEventListener('cancel', onCancel)
  }, [imports])
  const installed = doc.designSystem?.libraries ?? {}
  const entries = useMemo(() => {
    const map = new Map<string, Entry>()
    for (const record of [...builtinSketchLibraryRecords(), ...records]) {
      const key = record.id.toLowerCase()
      const library = Object.entries(installed).find(([id]) => id.toLowerCase() === key)?.[1]
      map.set(key, {
        id: record.id,
        name: library?.name || record.name || record.id,
        version: Math.max(record.version, library?.version ?? record.version),
        record,
        installed: !!library,
        ...(library ? { installedVersion: library.version } : {}),
      })
    }
    for (const [id, library] of Object.entries(installed)) {
      const key = id.toLowerCase()
      if (map.has(key)) continue
      map.set(key, {
        id,
        name: library.name || id,
        version: library.version,
        installed: true,
        installedVersion: library.version,
      })
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }, [installed, records])

  const toggle = (entry: Entry, enabled: boolean) => {
    setError('')
    setNotice('')
    if (readOnly || editor.readOnly) {
      setError(en ? 'This document is read-only.' : '当前文档为只读，无法修改组件库。')
      return
    }
    if (busy || editor.state.busy || editor.interactionActive) return
    if (!commitPendingEdits(editor)) return
    if (enabled) {
      const pkg = entry.record ? sketchLibraryPackage(entry.record.id, entry.record.digest) : undefined
      if (entry.installed) {
        const result = editor.change(en ? 'Enable Document Library' : '启用文档组件库', draft => {
          markSketchDocumentLibraryEnabled(draft, entry.id)
        })
        if (result.status !== 'committed') {
          if (result.status === 'rejected') {
            setError(result.message || (en ? 'Could not enable the library.' : '无法启用组件库。'))
          }
          return
        }
        setNotice(en ? 'Library enabled for this document' : '已为此文档启用组件库')
        return
      }
      if (!pkg) {
        setError(libraryMessage(locale, '该组件库缺少可用的本地文件或包。', 'This library has no local package available.'))
        return
      }
      try {
        const result = editor.change(en ? 'Enable Document Library' : '启用文档组件库', draft => {
          markSketchDocumentLibraryEnabled(draft, entry.id)
          installLibrary(draft, pkg)
        })
        if (result.status !== 'committed') {
          if (result.status === 'rejected') {
            setError(result.message || (en ? 'Could not enable the library.' : '无法启用组件库。'))
          }
          return
        }
        setNotice(en ? 'Library enabled for this document' : '已为此文档启用组件库')
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
      return
    }
    if (!entry.installed) {
      const result = editor.change(en ? 'Disable Document Library' : '停用文档组件库', draft => {
        markSketchDocumentLibraryEnabled(draft, entry.id, false)
      })
      if (result.status !== 'committed') {
        if (result.status === 'rejected') {
          setError(result.message || (en ? 'Could not disable the library.' : '无法停用组件库。'))
        }
      }
      return
    }
    const library = Object.entries(installed).find(([id]) => id.toLowerCase() === entry.id.toLowerCase())
    const id = library?.[0] ?? entry.id
    if (!libraryIsReferenced(doc, id)) {
      try {
        const result = editor.change(en ? 'Disable Document Library' : '停用文档组件库', draft => {
          markSketchDocumentLibraryEnabled(draft, id, false)
          uninstallLibrary(draft, id)
        })
        if (result.status !== 'committed') {
          if (result.status === 'rejected') {
            setError(result.message || (en ? 'Could not disable the library.' : '无法停用组件库。'))
          }
          return
        }
        setNotice(en ? 'Library disabled for this document' : '已为此文档停用组件库')
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      }
      return
    }
    if (!detachAndUninstallLibrary(editor, doc, id, locale, {
      markDocumentDisabled: true,
      historyLabel: en ? 'Disable Document Library' : '停用文档组件库',
    })) {
      setError(en ? 'Could not disable the library while it is referenced.' : '组件库仍被引用，无法停用。')
      return
    }
    setNotice(en ? 'Library disabled for this document' : '已为此文档停用组件库')
  }

  const addFile = async (file: File) => {
    if (readOnly || editor.readOnly) {
      setError(en ? 'This document is read-only.' : '当前文档为只读，无法添加组件库。')
      return
    }
    if (busy || editor.state.busy || editor.interactionActive) return
    if (!commitPendingEdits(editor)) return
    const request = imports.begin(editor)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await importSketchLibraryFile(editor, file, locale, request)
      if (!request.isCurrent()) return
      setNotice(en ? 'Library added to this document' : '已向此文档添加组件库')
    } catch (reason) {
      if (!request.isCurrent()) return
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      request.finish()
      if (request.isLatest()) setBusy(false)
    }
  }

  return (
    <section className="sketch-document-libraries" data-testid="document-libraries-panel" aria-label={en ? 'Document Libraries' : '文档组件库'}
      data-drag-active={!readOnly && dragActive || undefined}
      onDragOver={event => { if (!readOnly && !editor.readOnly && event.dataTransfer?.types?.includes('Files')) { event.preventDefault(); setDragActive(true) } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false) }}
      onDrop={event => {
        event.preventDefault()
        setDragActive(false)
        if (readOnly || editor.readOnly || busy || editor.state.busy || editor.interactionActive) return
        if (!commitPendingEdits(editor)) return
        const files = [...(event.dataTransfer?.files ?? [])]
        const file = files.find(item => /\.sketch$/i.test(item.name)) ?? files[0]
        if (file && !busy) { imports.invalidate(); void addFile(file) }
      }}>
      <div className="dialog-toolbar">
        <button type="button" className="dialog-btn" disabled={readOnly || busy || editorBusy || interactionActive} onClick={() => {
          if (readOnly || busy || editor.state.busy || editor.interactionActive) return
          if (!commitPendingEdits(editor)) return
          picker.current?.click()
        }}>
          {en ? 'Add Local Library…' : '添加本地组件库…'}
        </button>
        <HostFileInput
          ref={picker}
          hidden
          disabled={readOnly || busy || editorBusy || interactionActive}
          data-testid="document-libraries-file-input"
          accept=".sketch,.fdlib,.fig,.fd"
          aria-label={en ? 'Choose a library file' : '选择组件库文件'}
          onFiles={files => { const file = files[0]; if (file) void addFile(file) }}
        />
      </div>
      <p className="dialog-status-note">{libraryMessage(locale, '可拖入本地 .sketch 组件库文件以添加。', 'Drop a local .sketch library file here to add it.')}</p>
      {error && <p role="alert" className="dialog-status-note">{error}</p>}
      {notice && <p role="status" className="dialog-status-note">{notice}</p>}
      {!entries.length && (
        <p className="dialog-status-note">
          {en ? 'No local libraries are available yet. Add a .sketch library file to use it in this document.' : '还没有可用的本地组件库。添加 .sketch 组件库文件后可在此文档中启用。'}
        </p>
      )}
      {entries.length > 0 && (
        <div className="dialog-list">
          {entries.map(entry => {
            const enabled = entry.installed && !isSketchDocumentLibraryDisabled(doc, entry.id)
            const canEnable = entry.installed || (!!entry.record && !!sketchLibraryPackage(entry.record.id, entry.record.digest))
            return (
              <label className="check-row sketch-document-library-row" key={entry.id} data-document-library-id={entry.id}>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={readOnly || busy || editorBusy || interactionActive || (!enabled && !canEnable)}
                  aria-label={`${en ? 'Enable in this document' : '在此文档中启用'} ${entry.name}`}
                  onChange={event => toggle(entry, event.currentTarget.checked)}
                />
                <span>
                  <strong>{entry.name}</strong>
                  {' · v'}
                  {entry.installedVersion ?? entry.version}
                  {entry.record ? '' : en ? ' · Embedded' : ' · 内嵌'}
                </span>
              </label>
            )
          })}
        </div>
      )}
      <p className="dialog-status-note">
        {en
          ? 'Document Libraries are enabled only for this document. They work like app-level libraries without enabling them everywhere.'
          : '文档组件库仅在当前文档中启用；它们与全局组件库一样可浏览和插入，但不会影响其他文档。'}
      </p>
    </section>
  )
}
