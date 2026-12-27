import { variablePanelLabels } from './variable-panel-labels'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { ArrowLeft, Check, Maximize2, Minimize2, PanelLeft, Plus, Upload, X } from 'lucide-react'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { desktopBridge } from './desktop'
import { DraftInput } from './DraftInput'
import { ColorSwatchPicker } from './ColorInput'
import { PendingEditContext } from './pending-edit-context'
import { gamutMark, paintReadout } from './color-field'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { useFigmaDevMode } from './figma-dev-mode'
import { bindingHeading, collectionModeLabel, copyModeOption, deleteModeLabel, deleteVariableLabel, exportModeLabel, layerModeLabel, modeCapacity, modePageStatus, removalMore, removalReferences, removalTitle, renameModeLabel, translateProfessional, useProfessionalDialogText, variableCountStatus, variableDetailsLabel, variablePageStatus, variableQualifiedLabel } from './professional-dialog-messages'
import { commitPendingEdits, registerPendingEdit } from './pending-edits'
import { variableModeLimit } from './variable-limits'
import {
  clearCollectionOverride,
  createExtendedCollection,
  effectiveNodeVariableModes,
  emptySystem,
  listEffectiveVariablesForCollection,
  MAX_COLLECTION_INHERITANCE_DEPTH,
  setCollectionOverride,
  setEffectiveNodeVariableMode,
  setPageVariableMode,
  setVariableMode,
  variableValue,
  type EffectiveVariableEntry,
  type VariableValue,
} from './design-system'
import {
  MODE_PAGE_SIZE, VARIABLE_PAGE_SIZE, addVariableMode, collectionReferences, createVariable,
  createVariableCollection, deleteVariable, deleteVariableCollection, deleteVariableMode, duplicateVariables,
  forceDeleteVariable, forceDeleteVariableCollection, forceDeleteVariableMode,
  bindingKindsForProperty, materializeVariableCell, modeReferences, parseVariableLiteral, renameVariable, renameVariableCollection,
  renameVariableMode, scopesForKind, setVariableCell, setVariableCodeSyntax, setVariableCollectionHiddenFromPublishing, setVariableDefaultMode, setVariableDescription, setVariableHiddenFromPublishing, setVariableScopes,
  validVariableCode, validVariableDescription, validVariableName, variableGroup,
  variableIndex, variableKinds, variableReferences, variableVisibleForBinding, type Variable, type VariableKind,
} from './variable-editing'
import { downloadVariableModeTokens, exportVariableModeTokens, importVariableModeTokens, type ImportVariableModeOptions } from './variable-tokens'
import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import {
  downloadLibraryTokens,
  downloadLibraryTokensCss,
  exportDocumentTokens,
  exportDocumentTokensCss,
  exportLibraryTokens,
  libraryTokenExportErrorMessage,
} from './library-token-export'
import { clearBindingOverride } from './components'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { syncSketchSwatchTables } from './sketch-swatch'
import { requestOpenAssetInView } from './sketch-text-style'
import './VariablesPanel.css'

type Change = (label: string, edit: (doc: DesignDocument) => void) => boolean
type Removal =
  | { kind: 'variable' | 'collection' | 'mode'; id: string; mode?: string }
  | { kind: 'variables'; ids: string[] }
type ContextMenuState =
  | { kind: 'mode'; mode: string; x: number; y: number }
  | { kind: 'variable'; id: string; x: number; y: number }

function clampContextMenu(x: number, y: number, width = 196, height = 188): { left: number; top: number } {
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768
  return {
    left: Math.max(8, Math.min(x, Math.max(8, vw - width - 8))),
    top: Math.max(8, Math.min(y, Math.max(8, vh - height - 8))),
  }
}

function nextCopyModeName(base: string, existing: readonly string[]): string {
  let candidate = `${base} copy`
  let index = 2
  while (existing.includes(candidate)) candidate = `${base} copy ${index++}`
  return candidate
}

const EMPTY = emptySystem()
const kindNames: Record<VariableKind, [string, string]> = {
  color: ['颜色','Color'], number: ['数值','Number'], boolean: ['布尔','Boolean'], string: ['文字','String'],
  timing: ['时长','Timing'], easing: ['缓动','Easing'],
}
const kindName = (kind: VariableKind, locale: InterfaceLocale) => kindNames[kind][locale === 'en' ? 1 : 0]
const scopeNames: Record<string, [string, string]> = {
  ALL_FILLS: ['全部填充', 'All fills'], FRAME_FILL: ['画板填充', 'Frame fill'], SHAPE_FILL: ['形状填充', 'Shape fill'],
  TEXT_FILL: ['文字填充', 'Text fill'], STROKE_COLOR: ['描边', 'Stroke'], EFFECT_COLOR: ['效果颜色', 'Effect color'],
  TEXT_CONTENT: ['文字内容', 'Text content'], CORNER_RADIUS: ['圆角', 'Corner radius'], WIDTH_HEIGHT: ['宽高', 'Width and height'],
  GAP: ['间距', 'Gap'], STROKE_FLOAT: ['描边粗细', 'Stroke width'], EFFECT_FLOAT: ['效果数值', 'Effect value'],
  OPACITY: ['图层透明度', 'Layer opacity'], COLOR_OPACITY: ['颜色透明度', 'Color opacity'], FONT_WEIGHT: ['字重', 'Font weight'],
  FONT_SIZE: ['字号', 'Font size'], LINE_HEIGHT: ['行高', 'Line height'], LETTER_SPACING: ['字距', 'Letter spacing'],
  PARAGRAPH_SPACING: ['段间距', 'Paragraph spacing'], PARAGRAPH_INDENT: ['段缩进', 'Paragraph indent'],
  FONT_FAMILY: ['字体', 'Font family'], FONT_STYLE: ['字样', 'Font style'],
}
const scopeName = (scope: string, locale: InterfaceLocale) => scopeNames[scope]?.[locale === 'en' ? 1 : 0] || scope
const easingPresets = [
  ['linear','线性','Linear'], ['ease-in','缓入','Ease in'], ['ease-out','缓出','Ease out'],
  ['ease-in-out','缓入缓出','Ease in and out'], ['spring','弹簧','Spring'],
]

const VariableCell = memo(function VariableCell({
  editor, id, variable, mode, candidates, managed, change, run, locale,
  collectionId, inherited, overrideState, effectiveValue, readOnly,
}: {
  editor: Editor; id: string; variable: Variable; mode: string; candidates: [string, Variable][];
  managed: boolean; change: Change; run: Change; locale: InterfaceLocale;
  collectionId: string; inherited?: boolean; overrideState?: 'local' | 'override' | 'inherited'; effectiveValue?: VariableValue
  readOnly?: boolean
}) {
  const tr = (source: string) => translateProfessional(source, locale)
  const value = inherited ? effectiveValue : variable.values[mode]
  const alias = typeof value === 'object' && value !== null ? value.alias : undefined
  const [choosing, setChoosing] = useState(false), [query, setQuery] = useState('')
  const matches = useMemo(() => alias || choosing ? candidates.filter(([key, v]) => key !== id && v.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())) : [], [candidates, id, query, alias, choosing])
  const options = matches.slice(0, 60)
  if (alias && !options.some(([key]) => key === alias)) {
    const selected = candidates.find(([key]) => key === alias)
    if (selected) options.unshift(selected)
  }
  const literalValid = (text: string) => { try { parseVariableLiteral(variable.kind, text, managed); return true } catch { return false } }
  const writeValue = (doc: DesignDocument, next: VariableValue) => {
    if (inherited) {
      const parsed = typeof next === 'object' ? next : parseVariableLiteral(variable.kind, String(next), managed)
      setCollectionOverride(doc, collectionId, id, mode, parsed)
    } else {
      setVariableCell(doc, id, mode, next)
    }
  }
  return <div className="variables-cell" data-override-source={overrideState}>
    <AppSelect
      ariaLabel={variableQualifiedLabel(variable.name, mode, '值类型', locale)}
      disabled={readOnly}
      value={alias || choosing ? 'alias' : 'literal'}
      options={[
        { value: 'literal', label: tr('值') },
        { value: 'alias', label: tr('别名'), disabled: !candidates.some(([key]) => key !== id) },
      ]}
      onChange={next => {
        if (!commitPendingEdits(editor)) return
        if (next === 'literal') {
          if (!alias || change('将变量别名转为值', doc => {
            if (inherited) {
              const s = doc.designSystem!
              const resolved = variableValue(s, id, { ...s.activeModes, [collectionId]: mode }, new Set(), collectionId)
              setCollectionOverride(doc, collectionId, id, mode, resolved)
            } else {
              materializeVariableCell(doc, id, mode)
            }
          })) setChoosing(false)
        } else setChoosing(true)
      }}
    />
    {alias || choosing ? <>
      <input aria-label={variableQualifiedLabel(variable.name, mode, '搜索别名', locale)} disabled={readOnly} placeholder={tr('搜索同类型变量')} value={query} onChange={e => setQuery(e.target.value)} />
      <AppSelect
        ariaLabel={variableQualifiedLabel(variable.name, mode, '别名', locale)}
        disabled={readOnly}
        value={alias || ''}
        options={[
          ...(!alias ? [{ value: '', label: tr('选择同类型变量…'), disabled: true }] : []),
          ...options.map(([key, v]) => {
            const colLabel = editor.state.doc.designSystem?.collections[v.collection]?.name
            return { value: key, label: colLabel ? `${colLabel} / ${v.name}` : v.name }
          }),
        ]}
        onChange={next => {
          if (next && run('设置变量别名', doc => writeValue(doc, { alias: next }))) setChoosing(false)
        }}
      />
      {matches.length > 60 && <small>{tr('显示前 60 项，请搜索缩小范围')}</small>}
    </> : variable.kind === 'boolean' ?
      <AppSelect
        ariaLabel={`${variable.name} ${mode}`}
        disabled={readOnly}
        value={String(value)}
        options={[{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }]}
        onChange={next => run('修改变量值', doc => writeValue(doc, next === 'true'))}
      /> : variable.kind === 'easing' ? <>
        <AppSelect
          ariaLabel={`${variable.name} ${mode}`}
          disabled={readOnly}
          value={easingPresets.some(([key]) => key === value) ? String(value) : 'custom'}
          options={[
            ...easingPresets.map(([key, zh, en]) => ({ value: key, label: locale === 'en' ? en : zh })),
            { value: 'custom', label: variablePanelLabels[locale].customCurve },
          ]}
          onChange={next => {
            const resolved = next === 'custom' ? 'cubic-bezier(0.42, 0, 1, 1)' : next
            run('修改变量值', doc => writeValue(doc, resolved))
          }}
        />
        {!easingPresets.some(([key]) => key === value) && <DraftInput editor={editor} revertOnBlur={false}
          disabled={readOnly}
          aria-label={locale === 'en' ? `${variable.name} ${mode} curve` : `${variable.name} ${mode} 曲线`}
          value={String(value)} normalize={text => text.trim()} validate={literalValid}
          onCommit={text => change('修改变量值', doc => writeValue(doc, text))} />}
      </> : <div className="variable-literal-wrap" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {variable.kind === 'color' && typeof value === 'string' && (() => {
          const colorValue = value.trim() || '#000000'
          return <PendingEditContext.Provider value={editor}>
            <ColorSwatchPicker
              className="variable-color-swatch"
              testId={`variable-color-swatch-${id}-${mode}`}
              label={`${variable.name} ${mode} color`}
              value={colorValue}
              disabled={readOnly}
              onChange={next => change('修改变量值', doc => writeValue(doc, next))}
            />
          </PendingEditContext.Provider>
        })()}
        <DraftInput editor={editor} revertOnBlur={false} disabled={readOnly} aria-label={`${variable.name} ${mode}`} value={variable.kind === 'timing' ? `${value}ms` : variable.kind === 'color' && typeof value === 'string' && !gamutMark(value) && /^color\(/i.test(value.trim()) ? `#${paintReadout(value).toLowerCase()}` : String(value ?? '')} validate={literalValid}
          normalize={text => { if (variable.kind !== 'number') return text; try { return String(parseVariableLiteral('number', text)) } catch { return text } }}
          title={tr(variable.kind === 'number' ? '支持有限小数与科学计数法；Enter 或失焦保存，Esc 取消' : variable.kind === 'color' ? '#RRGGBB 或受支持的 color()；Enter 或失焦保存，Esc 取消' : 'Enter 或失焦保存，Esc 取消')}
          onCommit={text => change('修改变量值', doc => writeValue(doc, parseVariableLiteral(variable.kind, text, managed)))} />
      </div>}
    {inherited && overrideState === 'override' && (
      <button
        type="button"
        aria-label={locale === 'en' ? `Reset ${variable.name} ${mode} override` : `重置 ${variable.name} ${mode} 覆盖`}
        disabled={readOnly}
        style={{ fontSize: 11, padding: '1px 6px', marginTop: 2 }}
        onClick={() => run('重置变量覆盖', doc => { clearCollectionOverride(doc, collectionId, id, mode) })}
      >
        {variablePanelLabels[locale].reset}
      </button>
    )}
  </div>
})

function VariableDescription({ editor, id, value, change, readOnly }: { editor: Editor; id: string; value: string; change: Change; readOnly?: boolean }) {
  const { tr } = useProfessionalDialogText()
  const input = useRef<HTMLTextAreaElement>(null)
  const latest = useRef(value), original = useRef(value)
  useEffect(() => {
    latest.current = value
    original.current = value
    if (input.current && document.activeElement !== input.current) input.current.value = value
  }, [value])
  const finish = (cancel = false) => {
    if (cancel) {
      latest.current = original.current
      if (input.current) input.current.value = original.current
      return true
    }
    if (latest.current === original.current) return true
    if (!validVariableDescription(latest.current.replace(/\r\n/g, '\n'))) return false
    const ok = change('设置变量描述', draft => setVariableDescription(draft, id, latest.current))
    if (ok) original.current = latest.current
    return ok
  }
  const commit = useRef(finish)
  commit.current = finish
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => latest.current !== original.current,
    commit: () => commit.current(),
  }), [editor, id])
  return <textarea ref={input} disabled={readOnly} aria-label={tr('变量描述')} defaultValue={value} rows={3}
    onChange={event => { latest.current = event.target.value }}
    onBlur={() => finish()}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(true); event.currentTarget.blur() }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); if (finish()) event.currentTarget.blur() }
    }} />
}

function VariableDetails({ editor, id, variable, change, onClose, readOnly }: {
  editor: Editor; id: string; variable: Variable; change: Change; onClose: () => void; readOnly?: boolean
}) {
  const { tr, locale } = useProfessionalDialogText()
  const code = (platform: 'WEB' | 'ANDROID' | 'iOS', label: string) => <label key={platform}>{tr(label)}
    <DraftInput editor={editor} disabled={readOnly} aria-label={tr(label)} value={variable.codeSyntax?.[platform] || ''} normalize={value => value.trim()}
      validate={validVariableCode} onCommit={value => change('设置变量代码名', draft => setVariableCodeSyntax(draft, id, platform, value))} />
  </label>
  return <section className="variables-details" aria-label={tr('变量详情')} tabIndex={-1}>
    <strong>{variable.name}</strong>
    <label className="variables-publish-toggle">
      <input type="checkbox" disabled={readOnly} checked={variable.hiddenFromPublishing === true}
        onChange={event => change('设置变量隐藏发布', draft => setVariableHiddenFromPublishing(draft, id, event.target.checked))} />
      {variablePanelLabels[locale].hideFromPublishing}
    </label>
    <label>{tr('描述')}<VariableDescription editor={editor} id={id} value={variable.description || ''} change={change} readOnly={readOnly} /></label>
    {code('WEB', 'Web 代码名')}
    {code('ANDROID', 'Android 代码名')}
    {code('iOS', 'iOS 代码名')}
    <button type="button" onClick={onClose}>{tr('关闭详情')}</button>
  </section>
}

export function VariablesPanel({ editor, onClose, onReturnToCanvas, floating, toggleFloating, dragHandle }: {
  editor: Editor
  onClose?: () => void
  onReturnToCanvas?: () => void
  floating?: boolean
  toggleFloating?: () => void
  dragHandle?: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  }
}) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const figmaDev = useFigmaDevMode() && uiMode === 'figma'
  const en = locale === 'en'
  const { doc, selection } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, selection: panel.selection, page: panel.page, canUndo: editor.canUndo, canRedo: editor.canRedo }),
  )
  const editorReadOnly = useEditorReadOnly(editor)
  const readOnly = editorReadOnly || editor.readOnly || figmaDev
  const system = doc.designSystem || EMPTY
  const dismiss = onClose ?? onReturnToCanvas
  const figma = Boolean(dismiss)
  const isFloating = Boolean(floating)
  const labels = variablePanelLabels[locale]
  const index = useMemo(() => variableIndex(system, figma), [system, figma])
  const [selected, setSelected] = useState(''), [newMode, setNewMode] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [renamingCollectionId, setRenamingCollectionId] = useState<string | null>(null)
  const [renamingDraft, setRenamingDraft] = useState('')
  const [query, setQuery] = useState(''), [kind, setKind] = useState('all'), [rowPage, setRowPage] = useState(0), [modePage, setModePage] = useState(0)
  const [copyFrom, setCopyFrom] = useState<string | null>(null), [error, setError] = useState(''), [removal, setRemoval] = useState<Removal | null>(null)
  const [property, setProperty] = useState('fills.0.color'), [bindingQuery, setBindingQuery] = useState('')
  const [rows, setRows] = useState<{ collection: string; ids: string[]; anchor: string } | null>(null)
  const [detailsId, setDetailsId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [statusNotice, setStatusNotice] = useState('')
  const [importDisplayP3, setImportDisplayP3] = useState<NonNullable<ImportVariableModeOptions['displayP3']>>('error')
  const emptyImportRef = useRef<HTMLInputElement>(null)
  const inlineRenameInputRef = useRef<HTMLInputElement>(null)
  const inlineRenameDoneRef = useRef(false)
  useEffect(() => {
    if (!detailsId) return
    const timer = setTimeout(() => {
      const details = document.querySelector<HTMLElement>('.variables-details')
      if (!details) return
      details.scrollIntoView({ block: 'nearest' })
      details.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [detailsId])
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const removalRef = useRef<HTMLElement>(null)
  const removalCancelRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!contextMenu) return
    contextMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !contextMenuRef.current?.contains(target)) setContextMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setContextMenu(null)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const items = [...(contextMenuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])]
        if (!items.length) return
        event.preventDefault()
        const idx = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : event.key === 'ArrowDown'
              ? (idx + 1 + items.length) % items.length
              : (idx - 1 + items.length) % items.length
        items[next]?.focus({ preventScroll: true })
      }
    }
    const onBlur = () => setContextMenu(null)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [contextMenu])
  const collectionId = Object.hasOwn(system.collections, selected) ? selected : Object.keys(system.collections)[0]
  const collection = system.collections[collectionId]
  const effectiveEntries = useMemo<EffectiveVariableEntry[] | null>(() => {
    if (!collection?.extendsCollectionId) return null
    try {
      return listEffectiveVariablesForCollection(system, collectionId)
    } catch {
      return null
    }
  }, [system, collectionId, collection?.extendsCollectionId])
  const effectiveMap = useMemo(() => {
    if (!effectiveEntries) return null
    return new Map(effectiveEntries.map(entry => [entry.id, entry]))
  }, [effectiveEntries])
  const variables = useMemo<[string, Variable][]>(
    () => effectiveEntries
      ? effectiveEntries.map(entry => [entry.id, entry.variable])
      : (index.byCollection.get(collectionId) || []),
    [effectiveEntries, index, collectionId],
  )
  const parentCollection = collection?.extendsCollectionId ? system.collections[collection.extendsCollectionId] : undefined
  const inheritanceDepth = useMemo(() => {
    if (!collectionId || !collection) return 0
    let depth = 0
    let cur = collection.extendsCollectionId
    const seen = new Set<string>([collectionId])
    while (cur && Object.hasOwn(system.collections, cur) && !seen.has(cur) && depth <= MAX_COLLECTION_INHERITANCE_DEPTH) {
      seen.add(cur)
      depth += 1
      cur = system.collections[cur].extendsCollectionId
    }
    return depth
  }, [system.collections, collectionId, collection])
  const filtered = useMemo(() => variables.filter(([, v]) => (kind === 'all' || v.kind === kind) && v.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())), [variables, kind, query])
  const page = Math.min(rowPage, Math.max(0, Math.ceil(filtered.length / VARIABLE_PAGE_SIZE) - 1))
  const columnPage = Math.min(modePage, Math.max(0, Math.ceil((collection?.modes.length || 0) / MODE_PAGE_SIZE) - 1))
  const visible = filtered.slice(page * VARIABLE_PAGE_SIZE, (page + 1) * VARIABLE_PAGE_SIZE)
  const selectionHere = rows?.collection === collectionId ? rows : null
  const selectedRows = new Set(selectionHere?.ids.filter(id => system.variables[id]?.collection === collectionId))
  const modes = collection?.modes.slice(columnPage * MODE_PAGE_SIZE, (columnPage + 1) * MODE_PAGE_SIZE) || []
  const groups = new Map<string, [string, Variable][]>()
  for (const entry of visible) { const group = variableGroup(entry[1].name); const entries = groups.get(group) || []; entries.push(entry); groups.set(group, entries) }
  const sidebarGroups = useMemo(() => {
    const map = new Map<string, number>()
    for (const [, v] of variables) {
      const group = variableGroup(v.name)
      if (group === '未分组') continue
      map.set(group, (map.get(group) ?? 0) + 1)
    }
    return [...map.entries()]
  }, [variables])
  const change: Change = useCallback((label, edit) => {
    if (readOnly) return false
    const before = editor.state.doc
    editor.change(label, draft => {
      edit(draft)
      syncSketchSwatchTables(draft)
    })
    const failed = editor.state.doc === before && editor.state.message !== label
    setError(failed ? editor.state.message : '')
    return !failed
  }, [editor, readOnly])
  const run: Change = useCallback((label, edit) => commitPendingEdits(editor) && change(label, edit), [editor, change])
  const navigate = (next: () => void) => { if (commitPendingEdits(editor)) { setError(''); setRemoval(null); next() } else setError(editor.state.message) }
  const pickRow = (id: string, event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => navigate(() => {
    const anchor = selectionHere?.anchor ?? id
    const from = filtered.findIndex(([key]) => key === anchor)
    const to = filtered.findIndex(([key]) => key === id)
    if (event.shiftKey && from >= 0) {
      setRows({ collection: collectionId, anchor, ids: filtered.slice(Math.min(from, to), Math.max(from, to) + 1).map(([key]) => key) })
    } else if (event.ctrlKey || event.metaKey) {
      if (selectedRows.has(id)) selectedRows.delete(id); else selectedRows.add(id)
      setRows({ collection: collectionId, anchor: id, ids: [...selectedRows] })
    } else setRows({ collection: collectionId, anchor: id, ids: [id] })
  })
  const revealVariable = (id: string) => {
    const updated = variableIndex(editor.state.doc.designSystem ?? EMPTY, figma).byCollection.get(collectionId)
    const index = Math.max(0, updated?.findIndex(([key]) => key === id) ?? 0)
    setQuery('')
    setKind('all')
    setRowPage(Math.floor(index / VARIABLE_PAGE_SIZE))
  }
  const duplicate = () => {
    if (!selectedRows.size) return
    let copies: string[] = []
    if (run('复制所选变量', draft => { copies = duplicateVariables(draft, collectionId, [...selectedRows], figma) })) {
      setRows({ collection: collectionId, ids: copies, anchor: copies[0] })
      revealVariable(copies[0])
    }
  }
  const duplicateRef = useRef(duplicate)
  duplicateRef.current = duplicate
  const selectedRowCountRef = useRef(selectedRows.size)
  selectedRowCountRef.current = selectedRows.size
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  useEffect(() => {
    if (!renamingCollectionId) return
    if (readOnly || !Object.hasOwn(system.collections, renamingCollectionId)) {
      setRenamingCollectionId(null)
      return
    }
    inlineRenameDoneRef.current = false
    const input = inlineRenameInputRef.current
    if (input) {
      input.focus({ preventScroll: true })
      input.select?.()
    }
  }, [renamingCollectionId, readOnly, system.collections])
  useEffect(() => {
    if (!figma) return
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (readOnlyRef.current) return
      if (event.defaultPrevented || event.key !== 'Enter' || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.keyCode === 229) return
      if (!selectedRowCountRef.current) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      const host = panelRef.current?.closest('#variables-workspace') ?? panelRef.current
      if (target && target !== document.body && target !== document.documentElement && host && !host.contains(target)) return
      if (document.querySelector('#variables-workspace .variables-removal, #variables-workspace .variables-details, .variables-context-menu')) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) duplicateRef.current()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [figma])
  const create = (kind: VariableKind) => {
    let id = ''
    if (run('新建变量', draft => { id = createVariable(draft, collectionId, kind, figma, locale) })) revealVariable(id)
  }
  const nextDefaultCollectionName = () => {
    const existing = new Set(Object.values(system.collections).map(item => item.name))
    const base = figma || en ? 'Collection' : '主题'
    if (!existing.has(base)) return base
    let suffix = 2
    while (existing.has(`${base} ${suffix}`)) suffix += 1
    return `${base} ${suffix}`
  }
  const createCollection = (enterInlineRename = true) => {
    if (readOnly) return
    const initialName = nextDefaultCollectionName()
    let id = ''
    if (run('新建变量集合', d => { id = createVariableCollection(d, initialName, figma, locale) })) {
      setSelected(id)
      setQuery('')
      setRowPage(0)
      setModePage(0)
      setRemoval(null)
      if (enterInlineRename && !sidebarCollapsed) {
        setRenamingDraft(initialName)
        setRenamingCollectionId(id)
      }
    }
  }
  const createInitialVariable = () => {
    if (readOnly) return
    const initialName = nextDefaultCollectionName()
    let cid = ''
    let vid = ''
    if (run('新建变量', d => {
      cid = createVariableCollection(d, initialName, figma, locale)
      vid = createVariable(d, cid, 'color', figma, locale)
    })) {
      setSelected(cid)
      setQuery('')
      setKind('all')
      setRowPage(0)
      setModePage(0)
      setRemoval(null)
      setRenamingCollectionId(null)
      if (vid) setRows({ collection: cid, ids: [vid], anchor: vid })
    }
  }
  const commitInlineCollectionRename = (id: string, draftName: string) => {
    if (inlineRenameDoneRef.current) return
    inlineRenameDoneRef.current = true
    const current = system.collections[id]
    const trimmed = draftName.trim()
    setRenamingCollectionId(null)
    if (!current || readOnly || !trimmed || trimmed === current.name || !validVariableName(trimmed)) return
    change('重命名变量集合', d => renameVariableCollection(d, id, trimmed))
  }
  const handleImportLocalFile = (files: File[], createIfEmpty = false) => {
    if (readOnly) return
    const file = files[0]
    if (!file) return
    if (file.size > 16 * 1024 * 1024) { setError(tr('模式文件不能超过 16 MB')); return }
    void file.text().then(text => {
      if (!collection && createIfEmpty) {
        const stem = file.name.replace(/\.(?:tokens\.)?json$/i, '').trim()
        const initialName = stem && validVariableName(stem) ? stem : nextDefaultCollectionName()
        let createdId = ''
        if (run('导入变量模式', draft => {
          createdId = createVariableCollection(draft, initialName, figma, locale)
          importVariableModeTokens(draft, createdId, text, { displayP3: importDisplayP3 })
        })) {
          setSelected(createdId)
          setQuery('')
          setRowPage(0)
          setModePage(0)
          setRemoval(null)
          setRenamingCollectionId(null)
        }
        return
      }
      if (!collectionId) return
      run('导入变量模式', draft => importVariableModeTokens(draft, collectionId, text, { displayP3: importDisplayP3 }))
    }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))
  }
  const extendCurrentCollection = () => {
    if (!collection) return
    let id = ''
    const childName = locale === 'en' ? `${collection.name} Extended` : `${collection.name} 扩展`
    if (run('创建扩展集合', d => { id = createExtendedCollection(d, collectionId, childName) })) {
      setSelected(id); setQuery(''); setRowPage(0); setModePage(0); setRemoval(null)
    }
  }
  const duplicateMode = (mode: string) => {
    if (!collection || collection.modes.length >= variableModeLimit()) return
    const copyName = nextCopyModeName(mode, collection.modes)
    if (run('复制变量模式', d => {
      addVariableMode(d, collectionId, copyName, mode)
    })) {
      setModePage(Math.floor(collection.modes.length / MODE_PAGE_SIZE))
      setContextMenu(null)
    }
  }
  const copyVariableName = async (varName: string) => {
    setContextMenu(null)
    const clipboard = desktopBridge()?.clipboard
    try {
      if (clipboard) {
        const res = await clipboard.write({ text: varName })
        if (res.status === 'ok') setStatusNotice(locale === 'en' ? `Copied "${varName}"` : `已复制「${varName}」`)
        return
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(varName)
        setStatusNotice(locale === 'en' ? `Copied "${varName}"` : `已复制「${varName}」`)
      }
    } catch {
      setError(variablePanelLabels[locale].clipboardUnavailable)
    }
  }
  const addMode = () => {
    if (!collection || !validVariableName(newMode.trim()) || collection.modes.includes(newMode.trim()) || collection.modes.length >= variableModeLimit()) return
    if (run('新增变量模式', d => addVariableMode(d, collectionId, newMode, copyFrom !== null && collection.modes.includes(copyFrom) ? copyFrom : collection.defaultMode))) {
      setNewMode('')
      setModePage(Math.floor(collection.modes.length / MODE_PAGE_SIZE))
    }
  }
  const requestRemoval = (value: Removal) => {
    if (readOnly) return
    navigate(() => setRemoval(value))
  }
  const exportMode = (mode: string) => {
    try {
      downloadVariableModeTokens(exportVariableModeTokens(editor.state.doc, collectionId, mode))
      setError('')
      setContextMenu(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }
  const exportLibrary = () => {
    try {
      downloadLibraryTokens(exportLibraryTokens(editor.state.doc, collectionId))
      setError('')
    } catch (reason) {
      setError(libraryTokenExportErrorMessage(reason, locale))
    }
  }
  const documentExportScope = () => {
    const libraryIds = Object.keys(system.libraries ?? {}).sort((a, b) => b.length - a.length || a.localeCompare(b))
    const libraryId = libraryIds.find(id => collectionId.startsWith(`${id}/`))
    return libraryId ? { libraryId } : {}
  }
  const exportDocumentBundle = () => {
    try {
      downloadLibraryTokens(exportDocumentTokens(editor.state.doc, documentExportScope()))
      setError('')
    } catch (reason) {
      setError(libraryTokenExportErrorMessage(reason, locale))
    }
  }
  const exportDocumentCss = () => {
    try {
      downloadLibraryTokensCss(exportDocumentTokensCss(editor.state.doc, documentExportScope()))
      setError('')
    } catch (reason) {
      setError(libraryTokenExportErrorMessage(reason, locale))
    }
  }
  const details = detailsId && (system.variables[detailsId]?.collection === collectionId || effectiveMap?.has(detailsId))
    ? system.variables[detailsId]
    : undefined
  const removalExists = removal && (
    removal.kind === 'variables'
      ? removal.ids.some(id => !!system.variables[id])
      : removal.kind === 'variable'
        ? !!system.variables[removal.id]
        : !!system.collections[removal.id] && (removal.kind !== 'mode' || (removal.mode !== undefined && system.collections[removal.id].modes.includes(removal.mode)))
  )
  useEffect(() => {
    if (!removal || !removalExists) return
    removalRef.current?.scrollIntoView?.({ block: 'nearest' })
    removalCancelRef.current?.focus({ preventScroll: true })
  }, [removal, removalExists])
  const references = useMemo(() => {
    if (!removal || !removalExists) return []
    if (removal.kind === 'variables') {
      return removal.ids.flatMap(id => {
        const target = system.variables[id]
        if (!target) return []
        return variableReferences(doc, id, locale).map(ref => `${target.name}: ${ref}`)
      })
    }
    if (removal.kind === 'variable') return variableReferences(doc, removal.id, locale)
    if (removal.kind === 'mode') return removal.mode !== undefined ? modeReferences(doc, removal.id, removal.mode, locale) : []
    return collectionReferences(doc, removal.id, locale)
  }, [doc, removal, removalExists, locale, system.collections, system.variables])
  const removalName = useMemo(() => {
    if (!removal || !removalExists) return ''
    if (removal.kind === 'variables') {
      const names = removal.ids.map(id => system.variables[id]?.name).filter((value): value is string => !!value)
      return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')}… (${names.length})`
    }
    if (removal.kind === 'variable') return system.variables[removal.id]?.name ?? ''
    if (removal.kind === 'mode') return removal.mode ?? ''
    return system.collections[removal.id]?.name ?? ''
  }, [removal, removalExists, system.variables, system.collections])
  const n = doc.nodes[selection[0]]
  const canEditLocalModes = useCallback((targetDoc: DesignDocument, ids: readonly string[], parents?: ParentMap) => {
    if (!ids.length) return false
    const parentMap = parents ?? allParents(targetDoc)
    const protectedScope = createProtectedNodeScope(targetDoc, parentMap)
    return ids.every(
      id =>
        !!targetDoc.nodes[id] &&
        !isEffectivelyLocked(targetDoc, id, parentMap) &&
        protectedNodeReason(targetDoc, id, protectedScope) === null,
    )
  }, [])
  const localModesDisabled = useMemo(
    () => readOnly || isProtectedPage(doc, editor.state.page) || !canEditLocalModes(doc, selection, editor.parentMap(doc)),
    [readOnly, canEditLocalModes, doc, selection, editor],
  )
  const pageModeDisabled = readOnly || isProtectedPage(doc, editor.state.page)
  const bindingKind = selection.length && selection.every(id => doc.nodes[id]?.kind === n?.kind) ? n?.kind : undefined
  const selectedBindings = selection.map(id => doc.nodes[id]?.bindings?.[property] || '')
  const binding = selectedBindings.every(value => value === selectedBindings[0]) ? selectedBindings[0] || '' : '__mixed__'
  const bindingMatches = useMemo(() => {
    let kinds: VariableKind[]
    try { kinds = bindingKindsForProperty(property) } catch { kinds = [] }
    return kinds.flatMap(kind => index.byKind.get(kind) || [])
      .filter(([, variable]) => variableVisibleForBinding(variable, property, bindingKind) && variable.name.toLocaleLowerCase().includes(bindingQuery.toLocaleLowerCase()))
      .sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0]))
  }, [index, property, bindingQuery, bindingKind])
  const bindingOptions = bindingMatches.slice(0, 100)
  if (binding && binding !== '__mixed__' && !bindingOptions.some(([id]) => id === binding)) {
    const selected = system.variables[binding]
    if (selected) bindingOptions.unshift([binding, selected])
  }
  const pageShown = filtered.length ? `${page * VARIABLE_PAGE_SIZE + 1}–${Math.min((page + 1) * VARIABLE_PAGE_SIZE, filtered.length)}` : '0'
  return <div ref={panelRef} className="variables-panel" onKeyDown={event => {
    if (figma && !event.metaKey && !event.ctrlKey) event.stopPropagation()
    const hasBlockingModal = () =>
      !!contextMenu || !!(removal && removalExists) || !!detailsId ||
      [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')]
        .some(el => !panelRef.current || !el.contains(panelRef.current))
    const lowerKey = event.key.toLowerCase()
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      !readOnly &&
      !hasBlockingModal() &&
      !(event.target as Element).closest('input,textarea,select,[contenteditable=true]') &&
      (lowerKey === 'z' || (lowerKey === 'y' && event.ctrlKey && !event.metaKey))
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (lowerKey === 'y' || event.shiftKey) {
        if (editor.canRedo) navigate(() => editor.redo())
      } else if (editor.canUndo) {
        navigate(() => editor.undo())
      }
      return
    }
    if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !event.nativeEvent.isComposing && event.keyCode !== 229 && !hasBlockingModal() &&
        !(event.target as Element).closest('input,textarea,select,[contenteditable=true]') &&
        selectedRows.size && !readOnly) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) duplicate()
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !event.nativeEvent.isComposing && event.keyCode !== 229 && !hasBlockingModal() &&
        !(event.target as Element).closest('input,textarea,select,[contenteditable=true]') &&
        selectedRows.size && !readOnly) {
      event.preventDefault()
      event.stopPropagation()
      const idsToDelete = [...selectedRows].filter(vid => !effectiveMap?.get(vid)?.inherited)
      if (idsToDelete.length === 1) {
        requestRemoval({ kind: 'variable', id: idsToDelete[0] })
      } else if (idsToDelete.length > 1) {
        requestRemoval({ kind: 'variables', ids: idsToDelete })
      }
      return
    }
    if (event.key !== 'Escape') return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (contextMenu) {
      event.preventDefault()
      event.stopPropagation()
      setContextMenu(null)
      return
    }
    if (removal && removalExists) {
      event.preventDefault()
      event.stopPropagation()
      setRemoval(null)
      return
    }
    if (detailsId) {
      event.preventDefault()
      event.stopPropagation()
      setDetailsId(null)
      return
    }
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('input, textarea, select, button[role="combobox"], [contenteditable="true"]')) {
      event.preventDefault()
      event.stopPropagation()
      if (target === searchInputRef.current && query) {
        setQuery('')
        setRowPage(0)
      } else if (target instanceof HTMLElement) {
        target.blur()
      }
      return
    }
    if (dismiss && !event.defaultPrevented) {
      event.preventDefault()
      event.stopPropagation()
      navigate(dismiss)
    }
    if (event.defaultPrevented) event.stopPropagation()
  }}>
    <div className="variables-toolbar">
      <div className="variables-title" data-variables-drag={dragHandle ? '' : undefined}
        onPointerDown={dragHandle?.onPointerDown} onPointerMove={dragHandle?.onPointerMove}
        onPointerUp={dragHandle?.onPointerUp} onPointerCancel={dragHandle?.onPointerCancel}
        onLostPointerCapture={dragHandle?.onLostPointerCapture}>
        <button
          type="button"
          className="variables-sidebar-toggle"
          data-testid="variables-sidebar-toggle"
          aria-pressed={!sidebarCollapsed}
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? labels.showCollectionsSidebar : labels.hideCollectionsSidebar}
          title={sidebarCollapsed ? labels.showCollectionsSidebar : labels.hideCollectionsSidebar}
          onClick={() => setSidebarCollapsed(collapsed => !collapsed)}
        >
          <PanelLeft size={15} aria-hidden="true" />
        </button>
        {!isFloating && onReturnToCanvas && <button type="button" className="variables-return" autoFocus onClick={() => navigate(onReturnToCanvas)}>
          <ArrowLeft size={15} aria-hidden="true" />{labels.backToCanvas}
        </button>}
        <strong>{tr('本地变量')}</strong>
        {!figma && <p>{tr('每次修改均可撤销，并随文档保存。名称使用 / 自动分组。')}</p>}
      </div>
      <div className="variables-history">
        {toggleFloating && <button type="button" className="variables-size-toggle"
          aria-label={floating ? labels.expandVariables : labels.minimizeVariables}
          title={floating ? labels.expandVariables : labels.minimizeVariables}
          onClick={() => navigate(toggleFloating)}>
          {floating ? <Maximize2 size={15} aria-hidden="true" /> : <Minimize2 size={15} aria-hidden="true" />}
        </button>}
        {isFloating && dismiss ? (
          <button
            type="button"
            className="variables-close"
            data-testid="variables-close-btn"
            autoFocus
            aria-label={labels.closeVariables}
            title={labels.closeVariables}
            onClick={() => navigate(dismiss)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        ) : (
          <>
            <button type="button" disabled={readOnly || !editor.canUndo} onClick={() => navigate(() => editor.undo())}>{tr('撤销')}</button>
            <button type="button" disabled={readOnly || !editor.canRedo} onClick={() => navigate(() => editor.redo())}>{tr('重做')}</button>
          </>
        )}
      </div>
    </div>
    {error && <p className="variables-error" role="alert">{tr(error)}</p>}
    {statusNotice && !error && <p role="status" style={{ margin: '4px 0', fontSize: 11 }}>{statusNotice}</p>}
    {removal && removalExists && <section ref={removalRef} tabIndex={-1} role="alertdialog" className="variables-removal" aria-label={tr('删除检查')}>
      <strong>{removalTitle(references.length > 0, removalName || '', locale)}</strong>
      {references.length ? <><p>{removalReferences(references.length, locale)}</p><ul>{references.slice(0, 30).map((ref, i) => <li key={i}>{ref}</li>)}</ul>{references.length > 30 && <p>{removalMore(references.length - 30, locale)}</p>}</> : <p>{removal.kind === 'mode' ? tr('此模式的所有变量值也会移除。') : tr('此资源当前没有引用。')}{locale === 'en' ? ' ' : ''}{tr('删除后可使用撤销恢复。')}</p>}
      <button ref={removalCancelRef} type="button" onClick={() => setRemoval(null)}>{tr('取消删除')}</button>
      <button type="button" disabled={readOnly || references.length > 0} onClick={() => {
        if (run('删除变量资源', d => {
          if (removal.kind === 'variables') {
            for (const vid of removal.ids) if (d.designSystem?.variables[vid]) deleteVariable(d, vid)
          } else if (removal.kind === 'variable') {
            deleteVariable(d, removal.id)
          } else if (removal.kind === 'collection') {
            deleteVariableCollection(d, removal.id)
          } else if (removal.mode !== undefined) {
            deleteVariableMode(d, removal.id, removal.mode)
          }
        })) {
          setRemoval(null)
          if (removal.kind === 'variables') setRows({ collection: collectionId, ids: [], anchor: '' })
        }
      }}>{tr('确认删除')}</button>
      {references.length > 0 && (removal.kind !== 'mode' || (collection && collection.modes.length > 1)) && (
        <button type="button" data-testid="variables-force-delete" disabled={readOnly} onClick={() => {
          if (run('解除引用并删除变量资源', d => {
            if (removal.kind === 'variables') {
              for (const vid of removal.ids) if (d.designSystem?.variables[vid]) forceDeleteVariable(d, vid)
            } else if (removal.kind === 'variable') forceDeleteVariable(d, removal.id)
            else if (removal.kind === 'collection') forceDeleteVariableCollection(d, removal.id)
            else if (removal.mode) forceDeleteVariableMode(d, removal.id, removal.mode)
          })) {
            setRemoval(null)
            if (removal.kind === 'variables') setRows({ collection: collectionId, ids: [], anchor: '' })
          }
        }}>{{ en: 'Unbind & delete', 'zh-CN': '解除引用并删除' }[locale]}</button>
      )}
    </section>}
    <div className="variables-layout" data-sidebar-collapsed={sidebarCollapsed || undefined}>
      {!sidebarCollapsed && <aside aria-label={tr('变量集合')}>
        <div className="variables-collections-header">
          <span className="variables-collections-heading">{labels.collectionsHeading}</span>
          <button
            type="button"
            className="variables-create-collection-btn"
            data-testid="variables-create-collection"
            disabled={readOnly}
            aria-label={labels.createCollection}
            title={labels.createCollection}
            onClick={() => createCollection(true)}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="variables-collections">{Object.entries(system.collections).map(([id, c]) => {
          let count = index.byCollection.get(id)?.length || 0
          if (c.extendsCollectionId) {
            try { count = listEffectiveVariablesForCollection(system, id).length } catch { /* fallback to own count */ }
          }
          if (renamingCollectionId === id && !readOnly) {
            return <input
              key={id}
              ref={inlineRenameInputRef}
              type="text"
              className="variables-collection-inline-rename"
              data-testid="variables-collection-inline-rename"
              aria-label={labels.renameCollectionInline}
              value={renamingDraft}
              onChange={event => setRenamingDraft(event.currentTarget.value)}
              onBlur={() => commitInlineCollectionRename(id, renamingDraft)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.stopPropagation()
                  commitInlineCollectionRename(id, renamingDraft)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  inlineRenameDoneRef.current = true
                  setRenamingCollectionId(null)
                }
              }}
            />
          }
          return <button type="button" key={id} aria-pressed={id === collectionId} data-extends-collection={c.extendsCollectionId || undefined}
            onDoubleClick={() => {
              if (readOnly) return
              setRenamingDraft(c.name)
              setRenamingCollectionId(id)
            }}
            onClick={() => navigate(() => { setSelected(id); setRowPage(0); setModePage(0); setCopyFrom(null); setNewMode(''); setContextMenu(null) })}>
            <span>{c.extendsCollectionId ? `↳ ${c.name}` : c.name}</span><small>{count}</small>
          </button>
        })}</div>
        {variables.length > 0 && <div className="variables-group-sidebar" data-testid="variables-group-sidebar" style={{ marginTop: 8, borderTop: '1px solid var(--workspace-border, #e5e5e5)', paddingTop: 6 }}>
          <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, padding: '2px 6px' }}>{{ en: 'Groups', 'zh-CN': '分组' }[locale]}</div>
          <button type="button" aria-pressed={!query} onClick={() => { setQuery(''); setRowPage(0) }}>
            <span>{{ en: 'All', 'zh-CN': '全部' }[locale]}</span><small>{variables.length}</small>
          </button>
          {sidebarGroups.map(([g, count]) => (
            <button type="button" key={g} aria-pressed={query === `${g}/`} onClick={() => { setQuery(`${g}/`); setRowPage(0) }}>
              <span>{g}</span><small>{count}</small>
            </button>
          ))}
        </div>}
      </aside>}
      <div className="variables-main">
        {!collection ? <div className="variables-empty" data-testid="variables-empty-state">
          <strong>{labels.emptyHeading}</strong>
          <p>{labels.emptyDescription}</p>
          <div className="variables-empty-actions">
            <button
              type="button"
              className="variables-empty-primary"
              data-testid="variables-empty-create"
              disabled={readOnly}
              onClick={createInitialVariable}
            >
              <Plus size={14} aria-hidden="true" />
              {labels.emptyCreate}
            </button>
            <button
              type="button"
              className="variables-empty-import"
              data-testid="variables-empty-import"
              disabled={readOnly}
              onClick={() => emptyImportRef.current?.click()}
            >
              <Upload size={14} aria-hidden="true" />
              {labels.emptyImport}
            </button>
            <HostFileInput
              ref={emptyImportRef}
              className="sr-only"
              tabIndex={-1}
              disabled={readOnly}
              accept=".json,.tokens.json,application/json"
              aria-label={labels.emptyImportInput}
              data-testid="variables-empty-import-input"
              onFiles={files => handleImportLocalFile(files, true)}
            />
          </div>
        </div> : <>
          <div className="variables-collection-title"><DraftInput key={collectionId} editor={editor} disabled={readOnly} aria-label={tr('重命名集合')} value={collection.name} normalize={value => value.trim()} validate={validVariableName} onCommit={value => change('重命名变量集合', d => renameVariableCollection(d, collectionId, value))} />
            <label className="variables-publish-toggle" title={variablePanelLabels[locale].hideCollectionFromPublishedLibraries}>
              <input type="checkbox" disabled={readOnly} aria-label={locale === 'en' ? `Hide collection ${collection.name} from publishing` : `隐藏集合 ${collection.name} 的发布`} checked={collection.hiddenFromPublishing === true}
                onChange={event => change('设置变量集合隐藏发布', d => setVariableCollectionHiddenFromPublishing(d, collectionId, event.target.checked))} />
              {variablePanelLabels[locale].hideFromPublishing}
            </label>
            <button
              type="button"
              data-testid="extend-collection-btn"
              aria-label={variablePanelLabels[locale].createExtendedCollection}
              disabled={readOnly || inheritanceDepth >= MAX_COLLECTION_INHERITANCE_DEPTH}
              onClick={extendCurrentCollection}
            >
              {variablePanelLabels[locale].extend}
            </button>
            <button
              type="button"
              data-testid="export-library-tokens"
              title={tr('导出当前集合全部模式、变量与共享样式令牌')}
              onClick={exportLibrary}
            >
              {tr('导出库令牌')}
            </button>
            <button
              type="button"
              data-testid="export-document-tokens"
              title={tr('导出当前文档或本地库全部集合的多模式变量与文字/图层样式令牌')}
              onClick={exportDocumentBundle}
            >
              {tr('导出全部令牌')}
            </button>
            <button
              type="button"
              data-testid="export-document-token-css"
              title={tr('导出当前文档或本地库全部集合的多模式 CSS 变量')}
              onClick={exportDocumentCss}
            >
              {tr('导出 CSS 令牌')}
            </button>
            <AppSelect<NonNullable<ImportVariableModeOptions['displayP3']>>
              disabled={readOnly}
              triggerTestId="variables-import-display-p3"
              ariaLabel={variablePanelLabels[locale].displayP3Import}
              value={importDisplayP3}
              minMenuWidth={200}
              options={[
                { value: 'error', label: variablePanelLabels[locale].displayP3Reject },
                { value: 'enable-document', label: variablePanelLabels[locale].displayP3EnableDocument },
                { value: 'convert-to-srgb', label: variablePanelLabels[locale].displayP3ConvertSrgb },
              ]}
              onChange={setImportDisplayP3}
            />
            <label className="variables-import" aria-disabled={readOnly || undefined}>
              <span className="variables-import-trigger">{tr('导入模式')}</span>
              <HostFileInput className="sr-only" disabled={readOnly} accept=".json,.tokens.json,application/json" aria-label={tr('导入模式 JSON')} onFiles={files => handleImportLocalFile(files, false)} />
            </label>
            <button type="button" disabled={readOnly} onClick={() => requestRemoval({ kind: 'collection', id: collectionId })}>{tr('删除集合')}</button></div>
          {parentCollection && collection.extendsCollectionId && (
            <div
              className="variables-inheritance-banner"
              data-testid="collection-inheritance-banner"
              style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', fontSize: 11, color: 'var(--variables-muted, #6b7280)' }}
            >
              <span>
                {locale === 'en' ? `Extends: ${parentCollection.name}` : `继承自：${parentCollection.name}`}
              </span>
              <button
                type="button"
                style={{ fontSize: 11, padding: '1px 6px' }}
                onClick={() => navigate(() => { setSelected(collection.extendsCollectionId!); setRowPage(0); setModePage(0) })}
              >
                {variablePanelLabels[locale].openParent}
              </button>
            </div>
          )}
          <div className="variables-mode-bar">
          <div className="variables-mode-settings" title={tr('未指定当前模式时使用默认模式；页面与图层局部模式优先。')}>
            <label>{tr('当前模式')}<AppSelect disabled={readOnly} ariaLabel={collectionModeLabel(collection.name, '当前模式', locale)} value={system.activeModes[collectionId] ?? collection.defaultMode} options={collection.modes.map(mode => ({ value: mode, label: mode }))} onChange={next => run('切换主题', d => setVariableMode(d, collectionId, next))} /></label>
            <label>{variablePanelLabels[locale].pageMode}<AppSelect
              disabled={pageModeDisabled}
              ariaLabel={locale === 'en' ? `${collection.name} page mode` : `${collection.name} 当前页模式`}
              value={doc.pages.find(p => p.id === editor.state.page)?.variableModes?.[collectionId] ?? '__inherit__'}
              options={[
                { value: '__inherit__', label: variablePanelLabels[locale].autoDocument },
                ...collection.modes.map(mode => ({ value: mode, label: mode })),
              ]}
              onChange={next => {
                if (readOnly || isProtectedPage(editor.state.doc, editor.state.page)) return
                const mode = next === '__inherit__' ? undefined : next
                run('设置页面变量模式', d => {
                  if (isProtectedPage(d, editor.state.page)) return
                  setPageVariableMode(d, editor.state.page, collectionId, mode)
                })
              }}
            /></label>
            <label>{tr('默认模式')}<AppSelect disabled={readOnly} ariaLabel={collectionModeLabel(collection.name, '默认模式', locale)} value={collection.defaultMode} options={collection.modes.map(mode => ({ value: mode, label: mode }))} onChange={next => run('设置默认变量模式', d => setVariableDefaultMode(d, collectionId, next))} /></label>
          </div>
          <div className="variables-add-mode"><input aria-label={tr('新增模式名称')} disabled={readOnly} placeholder={tr('新增模式')} value={newMode} onChange={e => setNewMode(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); addMode() } }} />
            <AppSelect disabled={readOnly} ariaLabel={tr('复制模式值来源')} value={copyFrom !== null && collection.modes.includes(copyFrom) ? copyFrom : collection.defaultMode} options={collection.modes.map(mode => ({ value: mode, label: copyModeOption(mode, locale) }))} onChange={next => setCopyFrom(next)} />
            <button type="button" disabled={readOnly || !validVariableName(newMode.trim()) || collection.modes.includes(newMode.trim()) || collection.modes.length >= variableModeLimit()} onClick={addMode}>{tr('添加模式')}</button><small>{modeCapacity(collection.modes.length, locale)}</small></div>
          </div>
          <div className="variables-table-toolbar">
          <div className="variables-search"><input ref={searchInputRef} type="search" aria-label={tr('搜索变量')} placeholder={tr('搜索变量名称或分组')} value={query} onChange={e => navigate(() => { setQuery(e.target.value); setRowPage(0) })} />
            <AppSelect ariaLabel={tr('变量类型筛选')} value={kind} options={[{ value: 'all', label: tr('全部类型') }, ...variableKinds.map(kind => ({ value: kind, label: kindName(kind, locale) }))]} onChange={next => navigate(() => { setKind(next); setRowPage(0) })} />
            <span role="status">{variableCountStatus(filtered.length, variables.length, locale)}</span></div>
          <div className="variables-add">
            {figma ? <AppSelect value="" disabled={readOnly} ariaLabel={variablePanelLabels[locale].createVariable}
              placeholder={locale === 'en' ? '+ Create variable' : '+ 创建变量'}
              options={variableKinds.map(kind => ({ value: kind, label: kindName(kind, locale) }))}
              onChange={next => { if (next) create(next as VariableKind) }} /> : variableKinds.map(kind => <button type="button" disabled={readOnly} key={kind} onClick={() => create(kind)}>+ {kindName(kind, locale)}</button>)}
            <button type="button" disabled={readOnly || !selectedRows.size} aria-keyshortcuts="Shift+Enter"
              onClick={duplicate}>{variablePanelLabels[locale].duplicateSelected}</button>
          </div>
          </div>
          <div className="variables-pager"><span>{modePageStatus(columnPage * MODE_PAGE_SIZE + 1, Math.min((columnPage + 1) * MODE_PAGE_SIZE, collection.modes.length), collection.modes.length, locale)}</span>
            <button type="button" aria-label={tr('上一组模式')} disabled={columnPage === 0} onClick={() => navigate(() => setModePage(columnPage - 1))}>←</button>
            <button type="button" aria-label={tr('下一组模式')} disabled={(columnPage + 1) * MODE_PAGE_SIZE >= collection.modes.length} onClick={() => navigate(() => setModePage(columnPage + 1))}>→</button></div>
          <div className="variables-table-scroll"><table className="variables-table"><thead><tr><th>{tr('名称 / 类型')}</th>{modes.map(mode => <th key={mode} data-mode={mode} onContextMenu={event => {
            event.preventDefault()
            setContextMenu({ kind: 'mode', mode, x: event.clientX, y: event.clientY })
          }}>
            <DraftInput editor={editor} disabled={readOnly} aria-label={renameModeLabel(mode, locale)} value={mode} normalize={value => value.trim()} validate={value => validVariableName(value) && (value === mode || !collection.modes.includes(value))} onCommit={value => change('重命名变量模式', d => {
              renameVariableMode(d, collectionId, mode, value)
            })} />
            <button type="button" aria-label={exportModeLabel(mode, locale)} onClick={() => exportMode(mode)}>{tr('导出模式')}</button>
            <button type="button" disabled={readOnly || collection.modes.length <= 1} aria-label={deleteModeLabel(mode, locale)} onClick={() => requestRemoval({ kind: 'mode', id: collectionId, mode })}>{tr('删除模式')}</button>
          </th>)}<th>{tr('管理')}</th></tr></thead>
          {[...groups].map(([group, entries]) => <tbody key={group}><tr className="variables-group"><th colSpan={modes.length + 2}>{group === '未分组' ? tr('未分组') : group}</th></tr>{entries.map(([id, v]) => {
            const effective = effectiveMap?.get(id)
            const inherited = !!effective?.inherited
            const overridden = !!effective?.overridden
            return <tr key={id} tabIndex={-1} data-variable-id={id} data-inherited={inherited || undefined} data-overridden={overridden || undefined}
            data-selected={selectedRows.has(id)} onContextMenu={event => {
              event.preventDefault()
              setContextMenu({ kind: 'variable', id, x: event.clientX, y: event.clientY })
            }} onClick={event => {
              if (!(event.target as Element).closest('button,input,textarea,select,option')) {
                event.currentTarget.focus({ preventScroll: true })
                pickRow(id, event)
              }
            }}>
            <td><div className="variables-name-cell">
              <button type="button" className="variables-row-picker" aria-pressed={selectedRows.has(id)}
                aria-label={locale === 'en' ? `Select variable ${v.name}` : `选择变量 ${v.name}`} onClick={event => pickRow(id, event)}>
                {selectedRows.has(id) && <Check size={12} aria-hidden="true" />}
              </button>
              <div>{inherited ? (
                <div style={{ fontWeight: 500 }}>{v.name}</div>
              ) : (
                <DraftInput editor={editor} disabled={readOnly} aria-label={tr('变量名称')} value={v.name} normalize={value => value.trim()} validate={validVariableName} onCommit={value => change('命名变量', d => renameVariable(d, id, value))} />
              )}<small>{kindName(v.kind, locale)}</small>
                {inherited && (
                  <span
                    data-testid={`variable-override-badge-${id}`}
                    data-override-state={overridden ? 'overridden' : 'inherited'}
                    style={{
                      display: 'inline-block',
                      fontSize: 10,
                      padding: '1px 5px',
                      marginTop: 2,
                      borderRadius: 4,
                      border: '1px solid var(--workspace-border, #ddd)',
                      background: overridden ? 'var(--workspace-selected, #efebff)' : 'transparent',
                    }}
                  >
                    {overridden
                      ? (variablePanelLabels[locale].overridden)
                      : (variablePanelLabels[locale].inherited)}
                  </span>
                )}
                {!inherited && <label className="variables-publish-toggle variables-row-publish-toggle" title={variablePanelLabels[locale].hideThisVariableFromPublishedLibraries}>
                  <input type="checkbox" disabled={readOnly} aria-label={locale === 'en' ? `Hide variable ${v.name} from publishing` : `隐藏变量 ${v.name} 的发布`} checked={v.hiddenFromPublishing === true}
                    onChange={event => run('设置变量隐藏发布', d => setVariableHiddenFromPublishing(d, id, event.target.checked))} />
                  {variablePanelLabels[locale].hideFromPublishing}
                </label>}
                {!inherited && scopesForKind(v.kind).length > 0 && <details className="variables-scopes">
                  <summary>{variablePanelLabels[locale].scopes}</summary>
                  <label><input type="checkbox" disabled={readOnly} aria-label={locale === 'en' ? `${v.name} All scopes` : `${v.name} 全部范围`} checked={v.scopes === undefined}
                    onChange={event => {
                      if (event.target.checked) run('设置变量范围', d => setVariableScopes(d, id, undefined))
                      else {
                        const all = scopesForKind(v.kind)
                        if (all.length) run('设置变量范围', d => setVariableScopes(d, id, [...all]))
                      }
                    }} />
                    {variablePanelLabels[locale].allScopes}</label>
                  {scopesForKind(v.kind).map(scope => <label key={scope}>
                    <input type="checkbox" disabled={readOnly} aria-label={`${v.name} ${scopeName(scope, locale)}`}
                      checked={v.scopes?.includes(scope) ?? false}
                      onChange={event => {
                        const next = event.target.checked
                          ? [...(v.scopes === undefined ? [] : v.scopes), scope]
                          : (v.scopes || []).filter(item => item !== scope)
                        run('设置变量范围', d => setVariableScopes(d, id, next))
                      }} />{scopeName(scope, locale)}</label>)}
                </details>}
              </div>
            </div></td>
            {modes.map(mode => <td key={mode}><VariableCell editor={editor} readOnly={readOnly} id={id} variable={v} mode={mode} candidates={index.byKind.get(v.kind) || []} managed={!!doc.colorManagement} change={change} run={run} locale={locale} collectionId={collectionId} inherited={inherited} overrideState={effective?.modeSources[mode] ?? 'local'} effectiveValue={effective?.effectiveValues[mode]} /></td>)}
            <td><button type="button" aria-label={variableDetailsLabel(v.name, locale)} onClick={() => setDetailsId(id)}>{tr('详情')}</button>
              {inherited ? (
                overridden && <button
                  type="button"
                  data-testid={`reset-override-${id}`}
                  disabled={readOnly}
                  aria-label={locale === 'en' ? `Reset override ${v.name}` : `重置覆盖 ${v.name}`}
                  onClick={() => run('重置变量覆盖', d => { clearCollectionOverride(d, collectionId, id) })}
                >
                  {variablePanelLabels[locale].resetOverride}
                </button>
              ) : (
                <button type="button" disabled={readOnly} aria-label={deleteVariableLabel(v.name, locale)} onClick={() => requestRemoval({ kind: 'variable', id })}>{tr('删除')}</button>
              )}</td>
          </tr>
          })}</tbody>)}</table></div>
          {!filtered.length && <p className="variables-empty">{variables.length ? tr('没有匹配的变量，请调整搜索或类型筛选。') : tr('集合还没有变量。选择上方类型开始添加。')}</p>}
          {details && detailsId && <VariableDetails editor={editor} readOnly={readOnly} id={detailsId} variable={details} change={change} onClose={() => setDetailsId(null)} />}
          <div className="variables-pager"><span>{variablePageStatus(pageShown, filtered.length, locale)}</span>
            <button type="button" aria-label={tr('上一页变量')} disabled={page === 0} onClick={() => navigate(() => setRowPage(page - 1))}>{tr('上一页')}</button>
            <button type="button" aria-label={tr('下一页变量')} disabled={(page + 1) * VARIABLE_PAGE_SIZE >= filtered.length} onClick={() => navigate(() => setRowPage(page + 1))}>{tr('下一页')}</button></div>
        </>}
      </div>
    </div>
    {n && <section className="variables-bindings"><h3>{bindingHeading(selection.length, n.name, locale)}</h3>
      <div className="variables-local-modes">{Object.entries(system.collections).map(([cid, c]) => {
        const localModes = selection.map(id => effectiveNodeVariableModes(doc.nodes[id])?.[cid])
        const value = localModes.every(mode => mode === localModes[0]) ? localModes[0] === undefined ? 'inherit' : `mode:${localModes[0]}` : 'mixed'
        const options: AppSelectOption[] = [{
          value: 'inherit',
          label: selection.some(id => {
            const selected = doc.nodes[id]
            return selected.instance && !selected.instanceOrigin && Object.hasOwn(selected.instance.overrides.$root || {}, 'variableModes')
          }) ? tr('继承上级模式') : tr('继承上级或组件默认模式'),
        }]
        if (value === 'mixed') options.push({ value: 'mixed', label: tr('多种模式'), disabled: true })
        options.push(...c.modes.map(mode => ({ value: `mode:${mode}`, label: mode })))
        return <label key={cid}>{c.name}<AppSelect disabled={localModesDisabled} ariaLabel={layerModeLabel(c.name, locale)} value={value} options={options} onChange={next => {
          if (readOnly || !canEditLocalModes(editor.state.doc, selection, editor.parentMap(editor.state.doc))) return
          run('设置图层局部模式', d => {
            if (!canEditLocalModes(d, selection)) return
            for (const id of selection) setEffectiveNodeVariableMode(d, id, cid, next === 'inherit' ? undefined : next.slice(5))
          })
        }} /></label>
      })}</div>
      <div className="variables-binding-controls"><AppSelect disabled={localModesDisabled} ariaLabel={tr('绑定属性')} value={property} minMenuWidth={150}
        options={[
          ['fills.0.color', '填充颜色'], ['strokes.0.paint.color', '描边颜色'], ['fills.0.opacity', '填充透明度'], ['width', '宽度'], ['height', '高度'], ['opacity', '图层透明度'],
          ['visible', '图层可见性'], ['text', '文字内容'], ['fontSize', '字号'], ['layout.gap', '自动布局间距'], ['textStyle.weight', '字重'],
        ].map(([path, label]) => ({ value: path, label: tr(label) }))}
        onChange={next => navigate(() => setProperty(next))} /><input aria-label={tr('搜索绑定变量')} placeholder={tr('搜索绑定变量')} disabled={localModesDisabled} value={bindingQuery} onChange={e => setBindingQuery(e.target.value)} /><AppSelect disabled={localModesDisabled} ariaLabel={tr('绑定变量')} value={binding} minMenuWidth={200}
        options={[
          { value: '', label: tr('未绑定') },
          ...(binding === '__mixed__' ? [{ value: '__mixed__', label: tr('多种绑定'), disabled: true }] : []),
          ...bindingOptions.map(([id, v]) => ({ value: id, label: `${system.collections[v.collection]?.name} / ${v.name}` })),
        ]}
        onChange={next => {
          if (localModesDisabled || readOnly || isProtectedPage(editor.state.doc, editor.state.page) || !canEditLocalModes(editor.state.doc, selection, editor.parentMap(editor.state.doc)) || !commitPendingEdits(editor)) return
          const before = editor.state.doc
          editor.updateProperties(selection, (n, draft) => {
            n.bindings = { ...n.bindings }
            if (next) {
              n.bindings[property] = next
              clearBindingOverride(draft, n.id, property)
            } else delete n.bindings[property]
          }, '绑定变量')
          setError(editor.state.doc === before && editor.state.message !== '绑定变量' ? editor.state.message : '')
        }} />{bindingMatches.length > 100 && <small>{tr('显示前 100 项，请搜索缩小范围')}</small>}</div>
    </section>}
    {contextMenu && typeof document !== 'undefined' && createPortal((() => {
      const pos = clampContextMenu(contextMenu.x, contextMenu.y)
      const menuStyle: CSSProperties = {
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        zIndex: 1000,
        minWidth: 172,
        padding: 4,
        display: 'grid',
        gap: 2,
        borderRadius: 8,
        border: '1px solid var(--workspace-border, #ddd)',
        background: 'var(--workspace-panel, #ffffff)',
        color: 'var(--workspace-text, #1c1917)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.18)',
      }
      const itemStyle: CSSProperties = {
        textAlign: 'left',
        padding: '6px 10px',
        border: 0,
        borderRadius: 5,
        background: 'transparent',
        color: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
      }
      if (contextMenu.kind === 'mode') {
        const mode = contextMenu.mode
        return (
          <div
            ref={contextMenuRef}
            className="variables-context-menu"
            role="menu"
            data-testid="variables-mode-context-menu"
            aria-label={locale === 'en' ? `Mode menu ${mode}` : `模式菜单 ${mode}`}
            style={menuStyle}
          >
            <button
              type="button"
              role="menuitem"
              style={itemStyle}
              disabled={readOnly}
              onClick={() => {
                setContextMenu(null)
                const renameAria = renameModeLabel(mode, locale)
                const input = [...(panelRef.current?.querySelectorAll<HTMLInputElement>('th input[aria-label]') ?? [])]
                  .find(el => el.getAttribute('aria-label') === renameAria)
                input?.focus()
                input?.select?.()
              }}
            >
              {variablePanelLabels[locale].renameMode}
            </button>
            <button
              type="button"
              role="menuitem"
              style={itemStyle}
              disabled={readOnly || !collection || collection.modes.length >= variableModeLimit()}
              onClick={() => duplicateMode(mode)}
            >
              {variablePanelLabels[locale].duplicateMode}
            </button>
            <button
              type="button"
              role="menuitem"
              style={itemStyle}
              onClick={() => exportMode(mode)}
            >
              {variablePanelLabels[locale].exportMode}
            </button>
            <button
              type="button"
              role="menuitem"
              style={itemStyle}
              disabled={readOnly || !collection || collection.modes.length <= 1}
              onClick={() => {
                setContextMenu(null)
                requestRemoval({ kind: 'mode', id: collectionId, mode })
              }}
            >
              {variablePanelLabels[locale].deleteMode}
            </button>
          </div>
        )
      }
      const targetVar = system.variables[contextMenu.id]
      if (!targetVar) return null
      const effective = effectiveMap?.get(contextMenu.id)
      const isInherited = !!effective?.inherited
      const isOverridden = !!effective?.overridden
      return (
        <div
          ref={contextMenuRef}
          className="variables-context-menu"
          role="menu"
          data-testid="variables-row-context-menu"
          aria-label={locale === 'en' ? `Variable menu ${targetVar.name}` : `变量菜单 ${targetVar.name}`}
          style={menuStyle}
        >
          <button
            type="button"
            role="menuitem"
            style={itemStyle}
            onClick={() => {
              setContextMenu(null)
              setDetailsId(contextMenu.id)
            }}
          >
            {variablePanelLabels[locale].editDetails}
          </button>
          <button
            type="button"
            role="menuitem"
            style={itemStyle}
            disabled={readOnly || isInherited}
            onClick={() => {
              setContextMenu(null)
              let copies: string[] = []
              if (run('复制所选变量', draft => { copies = duplicateVariables(draft, collectionId, [contextMenu.id], figma) })) {
                setRows({ collection: collectionId, ids: copies, anchor: copies[0] })
                revealVariable(copies[0])
              }
            }}
          >
            {variablePanelLabels[locale].duplicate}
          </button>
          <button
            type="button"
            role="menuitem"
            style={itemStyle}
            onClick={() => void copyVariableName(targetVar.name)}
          >
            {variablePanelLabels[locale].copyVariableName}
          </button>
          {targetVar.kind === 'color' && (
            <button
              type="button"
              role="menuitem"
              style={itemStyle}
              onClick={() => {
                setContextMenu(null)
                requestOpenAssetInView('color', contextMenu.id)
              }}
            >
              {en ? 'Show in Assets View' : '在资源视图中显示'}
            </button>
          )}
          {isInherited && isOverridden && (
            <button
              type="button"
              role="menuitem"
              style={itemStyle}
              disabled={readOnly}
              onClick={() => {
                setContextMenu(null)
                run('重置变量覆盖', draft => { clearCollectionOverride(draft, collectionId, contextMenu.id) })
              }}
            >
              {locale === 'en' ? 'Reset Override' : '重置覆盖'}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            style={itemStyle}
            disabled={readOnly || isInherited}
            onClick={() => {
              setContextMenu(null)
              const idsToDelete = selectedRows.has(contextMenu.id) && selectedRows.size > 1
                ? [...selectedRows].filter(vid => !effectiveMap?.get(vid)?.inherited)
                : []
              if (idsToDelete.length > 1) {
                requestRemoval({ kind: 'variables', ids: idsToDelete })
              } else {
                requestRemoval({ kind: 'variable', id: contextMenu.id })
              }
            }}
          >
            {variablePanelLabels[locale].delete}
          </button>
        </div>
      )
    })(), document.body)}
  </div>
}
