import { SketchSelect } from './SketchSelect'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'
import type { LibraryPackage } from './design-system'
import { commitPendingEdits } from './pending-edits'
import { libraryRowKey, previewLibraryResources, replaceLibraryInstances, replaceSingleLibraryWithPackage, type LibraryKind } from './sketch-library-replacement'
import { prepareSketchLibraryFile, libraryMessage } from './sketch-library-operations'
import { registerLibrarySource } from './sketch-library-links'
import { useProfessionalDialogText } from './professional-dialog-messages'
import {
  sketchLibraryPackage,
  sketchLibraryRecords,
  sketchLibraryRegistryRevision,
  subscribeSketchLibraryRegistry,
} from './sketch-library-registry'
import './sketch-variants.css'

export type LibrarySession = { base: DesignDocument; selection: string[]; scope?: 'all' | 'selection' }
const messages = {
  missing: ['无对应组件或变体', 'No matching component or variant'],
  ambiguous: ['存在多个匹配项', 'Ambiguous match'],
  unavailable: ['图层或来源不可用', 'Layer or source unavailable'],
  incompatible: ['覆盖或插槽不兼容', 'Incompatible overrides or slots'],
}

export function SingleLibraryReplacement({
  editor,
  base,
  onDone,
  scope = 'all',
  selection = [],
  showFilters = false,
}: {
  editor: Editor
  base: DesignDocument
  onDone?: () => void
  scope?: 'all' | 'selection'
  selection?: string[]
  showFilters?: boolean
}) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const readOnlyFlag = useEditorReadOnly(editor)
  const readOnly = readOnlyFlag ? editor.readOnlyMessage : undefined
  const editorBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const picker = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [kind, setKind] = useState<LibraryKind>('all')
  const [only, setOnly] = useState(scope === 'selection' && selection.length > 0)
  const id = Object.keys(base.designSystem?.libraries ?? {})[0]
  if (!id) return null
  const controlsDisabled = busy || readOnlyFlag || !!readOnly || editorBusy
  const replace = async (file: File) => {
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const prepared = await prepareSketchLibraryFile(editor, file, locale)
      if (editor.readOnlyMessage) throw new Error(editor.readOnlyMessage)
      if (editor.authoredDocument !== base) throw new Error(libraryMessage(locale, '文档已更改，请重新打开替换', 'The document changed. Reopen the replacement.'))
      if (!replaceSingleLibraryWithPackage(editor, base, id, prepared.package, true, {
        kind,
        ...(only && selection.length ? { selection } : {}),
      }))
        throw new Error(libraryMessage(locale, '文档已更改或组件库资源无法替换', 'The document changed or library resources could not be replaced.'))
      registerLibrarySource(editor, prepared.package.id, file, undefined, prepared.package)
      setNotice(tr('组件库已替换'))
      onDone?.()
    } catch (reason) {
      setError(tr(reason instanceof Error ? reason.message : String(reason)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="sketch-library-single-replace">
      <button className="dialog-btn" type="button" disabled={controlsDisabled} aria-haspopup="dialog" onClick={() => {
        if (!editor.readOnly && !editor.state.busy && !editor.interactionActive) picker.current?.click()
      }}>
        {tr('替换组件库文件…')}
      </button>
      <HostFileInput ref={picker} hidden disabled={controlsDisabled} accept=".sketch,.fdlib,.fig,.fd" aria-label={tr('选择替换的组件库文件')}
        onFiles={files => { const file = files[0]; if (file) void replace(file) }} />
      {showFilters && (
        <span className="sketch-library-single-filters">
          <label>
            {en ? 'Component type' : '组件类型'}
            <SketchSelect aria-label={en ? 'Component type' : '组件类型'} disabled={controlsDisabled} value={kind} onChange={event => setKind(event.currentTarget.value as LibraryKind)}>
              <option value="all">{en ? 'All Components' : '所有组件'}</option>
              <option value="symbol">{en ? 'Symbols' : '组件实例'}</option>
              <option value="layer">{en ? 'Layer Styles' : '图层样式'}</option>
              <option value="text">{en ? 'Text Styles' : '文字样式'}</option>
              <option value="color">{en ? 'Color Variables' : '颜色变量'}</option>
            </SketchSelect>
          </label>
          <label>
            {en ? 'Scope' : '替换范围'}
            <SketchSelect aria-label={en ? 'Scope' : '替换范围'} disabled={controlsDisabled} value={only ? 'selection' : 'all'} onChange={event => setOnly(event.currentTarget.value === 'selection')}>
              <option value="all">{en ? 'All Pages' : '整个文档'}</option>
              <option value="selection" disabled={!selection.length}>{en ? 'Selected Layers' : '当前所选图层'}</option>
            </SketchSelect>
          </label>
        </span>
      )}
      {notice && <span role="status">{notice}</span>}
      {readOnly && <span role="status">{readOnly}</span>}
      {error && <span role="alert">{error}</span>}
    </span>
  )
}

export function SketchLibraryReplacement({ editor }: { editor: Editor }) {
  const { uiMode, locale } = useInterfacePreferences()
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const readOnlyFlag = useEditorReadOnly(editor)
  const slice = useEditorPanelSlice(editor, state => ({
    doc: editor.authoredDocument,
    selection: state.selection,
    busy: state.busy,
  }))
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive)
  const readOnly = readOnlyFlag ? editor.readOnlyMessage : undefined
  const [session, setSession] = useState<LibrarySession>()
  const libraries = Object.keys(slice.doc.designSystem?.libraries ?? {})
  const records = sketchLibraryRecords()
  const hasGlobalCandidate = records.some(record => !!sketchLibraryPackage(record.id, record.digest))
  if (uiMode !== 'sketch' || libraries.length < 1) return null
  if (libraries.length < 2 && !hasGlobalCandidate)
    return <SingleLibraryReplacement editor={editor} base={slice.doc} selection={[...slice.selection]}
      scope={slice.selection.length ? 'selection' : 'all'} showFilters />
  const disabled = readOnlyFlag || !!readOnly || slice.busy || interactionActive
  return (
    <>
      <button className="dialog-btn" type="button" aria-haspopup="dialog" disabled={disabled} title={readOnly} onClick={() => {
        if (!editor.readOnly && !editor.state.busy && !editor.interactionActive && commitPendingEdits(editor) && !editor.readOnly)
          setSession({ base: editor.authoredDocument, selection: [...editor.state.selection], scope: 'all' })
      }}>
        {locale === 'en' ? 'Replace Library Components…' : '替换组件库实例…'}
      </button>
      {session && <LibraryPreview {...session} editor={editor} close={() => setSession(undefined)} />}
    </>
  )
}

type ReplacementCandidate = {
  id: string
  name: string
  version: number
  installed: boolean
  pkg?: LibraryPackage
}

function replacementCandidates(base: DesignDocument, records: ReturnType<typeof sketchLibraryRecords>): ReplacementCandidate[] {
  const map = new Map<string, ReplacementCandidate>()
  for (const [id, library] of Object.entries(base.designSystem?.libraries ?? {})) {
    map.set(id.toLowerCase(), { id, name: library.name || id, version: library.version, installed: true })
  }
  for (const record of records) {
    const key = record.id.toLowerCase()
    const current = map.get(key)
    const pkg = sketchLibraryPackage(record.id, record.digest)
    if (!current && !pkg) continue
    map.set(key, {
      id: current?.id ?? record.id,
      name: current?.name || record.name || record.id,
      version: Math.max(current?.version ?? 0, record.version, pkg?.version ?? 0),
      installed: !!current,
      ...(pkg ? { pkg } : {}),
    })
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

type LibraryPreviewProps = LibrarySession & { editor: Editor; close: () => void }

export function LibraryPreview(props: LibraryPreviewProps) {
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const libraryCount = Object.keys(props.base.designSystem?.libraries ?? {}).length
  const candidates = replacementCandidates(props.base, sketchLibraryRecords())
  const hasAlternatives = candidates.some(candidate => !candidate.installed && candidate.pkg) || libraryCount >= 2
  if (libraryCount < 1) return null
  return hasAlternatives ? <MultiLibraryPreview {...props} /> : <SingleLibraryPreview {...props} />
}

function SingleLibraryPreview({ editor, base, selection, scope, close }: LibraryPreviewProps) {
  const { locale, tr } = useProfessionalDialogText()
  const title = libraryMessage(locale, '替换组件库', 'Replace Library')
  const dialog = useRef<HTMLElement>(null), cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  return createPortal(
    <div className="modal-backdrop sketch-library-backdrop" onPointerDown={event => {
      event.stopPropagation()
      if (event.target === event.currentTarget && event.button === 0 && event.isPrimary !== false) close()
    }}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className="remote-modal sketch-library-preview"
        onKeyDown={event => modalKeyDown(event, close)}>
        <h2>{title}</h2>
        <SingleLibraryReplacement editor={editor} base={base} onDone={close} scope={scope} selection={selection} showFilters />
        <div className="remote-actions"><button ref={cancel} type="button" onClick={close}>{tr('取消')}</button></div>
      </section>
    </div>,
    document.body,
  )
}

function MultiLibraryPreview({ editor, base, selection, scope, close }: LibraryPreviewProps) {
  const en = useInterfacePreferences().locale === 'en'
  const label = (zh: string, english: string) => en ? english : zh
  useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRegistryRevision, () => 0)
  const readOnlyFlag = useEditorReadOnly(editor)
  const readOnly = readOnlyFlag ? editor.readOnlyMessage : undefined
  const editorBusy = useSyncExternalStore(editor.subscribe, () => editor.state.busy || editor.interactionActive)
  const controlsDisabled = readOnlyFlag || !!readOnly || editorBusy
  const [kind, setKind] = useState<LibraryKind>(scope ? 'all' : 'symbol')
  const title = scope === 'all' ? label('替换组件库', 'Replace Library')
    : scope === 'selection' ? label('替换所选项目的组件库', 'Replace Library for Selected Items')
      : label('替换组件库实例', 'Replace Library Components')
  const dialog = useRef<HTMLElement>(null), input = useRef<HTMLSelectElement>(null)
  useModalOwnership(dialog, input)
  const records = sketchLibraryRecords()
  const candidates = useMemo(() => replacementCandidates(base, records), [base, records])
  const sources = candidates.filter(candidate => candidate.installed)
  const [from, setFrom] = useState(() => sources.find(candidate => selection.some(id => {
    const n = base.nodes[id]
    const lib = base.designSystem?.libraries[candidate.id]
    return !!(n && lib && (Object.values(lib.nodeMap).includes(n.instance?.componentId ?? '') ||
      Object.values({ ...n.styleRefs, ...n.bindings }).some(key => key.startsWith(candidate.id + '/'))))
  }))?.id ?? sources[0]?.id ?? '')
  const targets = useMemo(() => candidates.filter(candidate => candidate.id.toLowerCase() !== from.toLowerCase() && (candidate.installed || candidate.pkg)), [candidates, from])
  const [to, setTo] = useState(() => targets[0]?.id ?? '')
  const effectiveTo = targets.some(candidate => candidate.id === to) ? to : targets[0]?.id ?? ''
  const [only, setOnly] = useState(scope ? scope === 'selection' : !!selection.length)
  const [preserve, setPreserve] = useState(true)
  const [excluded, setExcluded] = useState(new Set<string>())
  const [error, setError] = useState('')
  const target = candidates.find(candidate => candidate.id === effectiveTo)
  const targetPackage = target && !target.installed ? target.pkg : undefined
  const rows = useMemo(
    () => previewLibraryResources(base, from, effectiveTo, kind, only ? selection : undefined, targetPackage),
    [base, from, effectiveTo, kind, only, selection, targetPackage],
  )
  const selected = rows.filter(row => row.to && !excluded.has(libraryRowKey(row)))
  const options = sources.map(candidate => (
    <option key={candidate.id} value={candidate.id}>
      {candidate.name} · v{candidate.version}
      {sources.some(other => other.id !== candidate.id && other.name === candidate.name) ? ' · ' + candidate.id : ''}
    </option>
  ))
  const targetOptions = targets.map(candidate => (
    <option key={candidate.id} value={candidate.id}>
      {candidate.name} · v{candidate.version}
      {!candidate.installed ? label(' · 本地组件库', ' · Local Library') : ''}
      {targets.some(other => other.id !== candidate.id && other.name === candidate.name) ? ' · ' + candidate.id : ''}
    </option>
  ))
  return createPortal(
    <div className="modal-backdrop sketch-library-backdrop" onPointerDown={e => {
      e.stopPropagation()
      if (e.target === e.currentTarget && e.button === 0 && e.isPrimary !== false) close()
    }}>
      <section role="dialog" aria-label={title} aria-modal="true" tabIndex={-1} ref={dialog}
        className="remote-modal sketch-library-preview" data-testid="sketch-library-replacement-dialog"
        onKeyDown={event => modalKeyDown(event, close)}>
        <h2>{title}</h2>
        <p>{label('只替换已勾选且有唯一匹配的项目。组件库文件保持不变。',
          'Only checked items with one match will change. Library files stay untouched.')}</p>
        <label>{label('组件类型', 'Component type')}
          <SketchSelect aria-label={label('组件类型', 'Component type')} disabled={controlsDisabled} value={kind} onChange={e => setKind(e.currentTarget.value as LibraryKind)}>
            <option value="all">{label('所有组件', 'All Components')}</option>
            <option value="symbol">{label('组件实例', 'Symbols')}</option>
            <option value="layer">{label('图层样式', 'Layer Styles')}</option>
            <option value="text">{label('文字样式', 'Text Styles')}</option>
            <option value="color">{label('颜色变量', 'Color Variables')}</option>
          </SketchSelect>
        </label>
        <label>{label('来源组件库', 'Source Library')}
          <SketchSelect aria-label={label('来源组件库', 'Source Library')} disabled={controlsDisabled} value={from} ref={input} onChange={event => {
            const value = event.currentTarget.value
            setFrom(value)
            const next = candidates.find(candidate => candidate.id !== value && (candidate.installed || candidate.pkg))
            setTo(next?.id ?? '')
            setExcluded(new Set())
          }}>{options}</SketchSelect>
        </label>
        <label>{label('目标组件库', 'Replacement Library')}
          <SketchSelect aria-label={label('目标组件库', 'Replacement Library')} disabled={controlsDisabled} value={effectiveTo} onChange={event => { setTo(event.currentTarget.value); setExcluded(new Set()) }}>
            {targetOptions.length ? targetOptions : <option value="">{label('没有可用的目标组件库', 'No replacement library available')}</option>}
          </SketchSelect>
        </label>
        <label>{label('替换范围', 'Scope')}
          <SketchSelect aria-label={label('替换范围', 'Scope')} disabled={controlsDisabled} value={only ? 'selection' : 'all'} onChange={event => setOnly(event.currentTarget.value === 'selection')}>
            <option value="all">{label('整个文档', 'All Pages')}</option>
            <option value="selection" disabled={!selection.length}>{label('当前所选图层', 'Selected Layers')}</option>
          </SketchSelect>
        </label>
        {(kind === 'symbol' || kind === 'all' && rows.some(r => !r.kind)) && (
          <label className="check-row"><input type="checkbox" disabled={controlsDisabled} checked={preserve} onChange={e => setPreserve(e.target.checked)} />
            {label('保留实例尺寸', 'Preserve dimensions')}</label>
        )}
        <div className="sketch-library-matches">{rows.map(row => {
          const pageName = base.pages.find(p => p.id === row.page)?.name ?? ''
          const nodeName = base.nodes[row.id]?.name ?? ''
          const rowTitle = `${pageName} / ${nodeName}${row.label ? ' · ' + row.label : ''}`
          return <label key={libraryRowKey(row)} data-replace-library-kind={row.kind ?? 'symbol'} data-replace-library-id={row.id} title={rowTitle}>
            <input type="checkbox" disabled={controlsDisabled || !row.to} checked={!!row.to && !excluded.has(libraryRowKey(row))} onChange={e => {
              const copy = new Set(excluded)
              if (e.target.checked) copy.delete(libraryRowKey(row))
              else copy.add(libraryRowKey(row))
              setExcluded(copy)
            }} />
            <span><strong>{pageName} / {nodeName}</strong>
              <small>{row.kind === 'layer' ? label('图层样式', 'Layer Style') + ' · ' : row.kind === 'effect'
                ? label('效果样式', 'Effect Style') + ' · ' : row.kind === 'text'
                  ? label('文字样式', 'Text Style') + ' · ' : row.kind === 'color'
                    ? label('颜色变量', 'Color Variable') + ' · ' : row.kind === 'variable'
                      ? label('变量', 'Variable') + ' · ' : ''}{row.label}</small></span>
            {row.problem && <small role="status">{messages[row.problem][en ? 1 : 0]}</small>}
          </label>
        })}</div>
        <p role="status">{rows.length ? label(`将替换 ${selected.length} 个${kind === 'symbol' ? '实例' : '项目'}，保留 ${rows.length - selected.length} 个${kind === 'symbol' ? '实例' : '项目'}。`,
          `Replace ${selected.length} and keep ${rows.length - selected.length}.`)
          : label('此范围内没有来自该库的项目。', 'No items from this library in the selected scope.')}</p>
        {error && <p role="alert">{error}</p>}
        {readOnly && <p role="status">{readOnly}</p>}
        <div className="remote-actions">
          <button type="button" onClick={close}>{label('取消', 'Cancel')}</button>
          <button className="primary" type="button" disabled={controlsDisabled || !selected.length || !target || (!target.installed && !target.pkg)} onClick={() => {
            if (editor.readOnly || editor.state.busy || editor.interactionActive) return
            if (replaceLibraryInstances(editor, base, from, effectiveTo, selected, only ? selection : undefined, preserve, targetPackage)) close()
            else setError(label('文档已更改或组件无法替换。请重新打开预览。', 'The document changed or the replacement failed. Reopen the preview.'))
          }}>{label('替换', 'Replace')}</button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
