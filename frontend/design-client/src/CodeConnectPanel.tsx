import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { AppSuggestionInput } from './AppSuggestionInput'
import { useEditorReadOnlyMessage } from './editor-selectors'
import type { Editor } from './engine'
import { figmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import type { DesignDocument } from './model'
import { interfacePreference, useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { dismissModalBackdrop, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { OPEN_PANEL_EVENT } from './command-search-copy'
import {
  CODE_CONNECT_LABELS,
  CODE_CONNECT_LIMITS,
  OPEN_CODE_CONNECT_EVENT,
  codeConnectHostAvailable,
  codeConnectMappingKey,
  codeConnectMappingReferenceStatus,
  codeConnectSelectionTarget,
  codeConnectStoreVersion,
  codeConnectTargetForNode,
  collectCodeConnectTargets,
  listCodeConnectMappings,
  loadCodeConnectMappings,
  removeCodeConnectMapping,
  removeCodeConnectMappingPersisted,
  resolveCodeConnectMappingsForNode,
  saveCodeConnectMapping,
  saveCodeConnectMappingPersisted,
  subscribeCodeConnectStore,
  type CodeConnectDraft,
  type CodeConnectMapping,
  type CodeConnectSaveError,
  type CodeConnectSaveResult,
  type CodeConnectTarget,
} from './code-connect'
import './code-connect.css'

type Copy = {
  title: string
  badge: string
  closeLabel: string
  closeButton: string
  sessionNote: string
  targetsTitle: string
  targetsShown: (shown: number, total: number) => string
  targetsEmpty: string
  chooseTarget: string
  targetField: string
  labelField: string
  labelHint: string
  componentNameField: string
  sourceField: string
  sourcePlaceholder: string
  snippetField: string
  snippetHint: string
  addTitle: string
  editTitle: string
  addButton: string
  saveButton: string
  cancelEdit: string
  mappingsTitle: string
  mappingsCount: (count: number, max: number, stale?: number) => string
  mappingsEmpty: string
  edit: string
  remove: string
  viewSnippet: string
  saved: string
  removed: string
  roleComponent: string
  roleInstance: string
  noDocTarget: string
  selectedTarget: (name: string, role: string) => string
  noSelectedTarget: string
  entryCount: (count: number) => string
  entryHint: string
  openButton: string
  errorNode: string
  errorNotFound: string
  errorNotComponent: string
  errorLabel: string
  errorComponentName: string
  errorSource: string
  errorSnippet: string
  errorConflict: string
  errorLimit: string
  persistentErrorLimit: string
  errorStorage: string
  staleMapping: string
  persistentBadge: string
  persistentSessionNote: string
  persistentMappingsEmpty: string
  persistentSaved: string
  persistentRemoved: string
  persistentEntryCount: (count: number) => string
  persistentEntryHint: string
  inheritedFromComponent: string
  inheritedFromComponentSet: string
}

const COPY: Record<InterfaceLocale, Copy> = {
  'zh-CN': {
    title: 'Code Connect',
    badge: '会话本地',
    closeLabel: '关闭 Code Connect',
    closeButton: '关闭',
    sessionNote: '代码连接（Code Connect）映射仅保存在本次应用会话内存中，并按当前文档隔离；重启应用后不会保留，也不会发送到 Figma 云服务或任何网络服务。设计文档本身不会被修改。',
    targetsTitle: '文档中的组件和实例',
    targetsShown: (shown, total) => `显示前 ${shown} 个，共 ${total} 个组件/实例`,
    targetsEmpty: '当前文档中没有主组件或实例。',
    chooseTarget: '选择组件或实例…',
    targetField: '组件 / 实例',
    labelField: '框架 / 标签',
    labelHint: '例如 React、Vue；也可以输入自定义标签。',
    componentNameField: '代码组件名称',
    sourceField: '导入 / 源码',
    sourcePlaceholder: "import { Button } from './Button' 或 src/Button.tsx",
    snippetField: '代码片段（可选）',
    snippetHint: '最多 65536 个字符。',
    addTitle: '添加本地映射',
    editTitle: '编辑本地映射',
    addButton: '添加映射',
    saveButton: '保存更改',
    cancelEdit: '取消编辑',
    mappingsTitle: '本地映射',
    mappingsCount: (count, max, stale = 0) => (stale > 0 ? `${count} / ${max}（含 ${stale} 条已失效）` : `${count} / ${max}`),
    mappingsEmpty: '此文档还没有会话本地的 Code Connect 映射。',
    edit: '编辑',
    remove: '移除',
    viewSnippet: '查看代码片段',
    saved: '已保存在此会话中。',
    removed: '已从本次会话移除。',
    roleComponent: '主组件',
    roleInstance: '实例',
    noDocTarget: '没有可映射的组件或实例',
    selectedTarget: (name, role) => `当前选中：${name}（${role}）`,
    noSelectedTarget: '未选中主组件或实例',
    entryCount: count => `此文档有 ${count} 条会话本地映射`,
    entryHint: '仅保存在本次应用会话；不会修改设计文档或连接 Figma 云服务。',
    openButton: '打开 Code Connect',
    errorNode: '请选择有效的组件或实例。',
    errorNotFound: '该组件或实例已不在当前文档中。',
    errorNotComponent: '只有主组件或实例可以创建 Code Connect 映射。',
    errorLabel: '框架 / 标签不能为空，且最多 128 个字符。',
    errorComponentName: '代码组件名称不能为空，且最多 512 个字符。',
    errorSource: '导入 / 源码不能为空，且最多 2048 个字符。',
    errorSnippet: '代码片段最多 65536 个字符。',
    errorConflict: '该组件/实例和标签已有映射。请编辑现有映射，或更换标签。',
    errorLimit: `此文档的会话映射已达上限（${CODE_CONNECT_LIMITS.maxMappings} 条）。`,
    persistentErrorLimit: `此文档的本机映射已达上限（${CODE_CONNECT_LIMITS.maxMappings} 条）。`,
    errorStorage: '无法读取或写入本机 Code Connect 存储，请检查本机存储状态后重试。',
    staleMapping: '已失效：目标组件已删除或已更改。',
    persistentBadge: '本机持久',
    persistentSessionNote: '代码连接（Code Connect）映射保存在本机资料中，重启应用后仍会保留，并与本机 MCP 工具共享；不会发送到 Figma 云服务或任何网络服务。设计文档本身不会被修改。',
    persistentMappingsEmpty: '此文档还没有本机保存的 Code Connect 映射。',
    persistentSaved: '已保存在本机。',
    persistentRemoved: '已从本机映射中移除。',
    persistentEntryCount: count => `此文档有 ${count} 条本机 Code Connect 映射`,
    persistentEntryHint: '保存在本机并与本机 MCP 工具共享；不会修改设计文档或连接 Figma 云服务。',
    inheritedFromComponent: '继承自主组件',
    inheritedFromComponentSet: '继承自父组件集',
  },
  en: {
    title: 'Code Connect',
    badge: 'Session-local',
    closeLabel: 'Close Code Connect',
    closeButton: 'Close',
    sessionNote: 'Code Connect mappings live only in this app session for this document. They are not kept across app restarts, are not sent to Figma cloud services or any network, and the design document is not modified.',
    targetsTitle: 'Components and instances in this document',
    targetsShown: (shown, total) => `Showing ${shown} of ${total} component/instance nodes`,
    targetsEmpty: 'No main components or instances in this document.',
    chooseTarget: 'Choose a component or instance…',
    targetField: 'Component / instance',
    labelField: 'Framework / label',
    labelHint: 'For example React or Vue; custom labels are allowed.',
    componentNameField: 'Code component name',
    sourceField: 'Import / source',
    sourcePlaceholder: "import { Button } from './Button' or src/Button.tsx",
    snippetField: 'Code snippet (optional)',
    snippetHint: 'Up to 65,536 characters.',
    addTitle: 'Add local mapping',
    editTitle: 'Edit local mapping',
    addButton: 'Add mapping',
    saveButton: 'Save changes',
    cancelEdit: 'Cancel edit',
    mappingsTitle: 'Local mappings',
    mappingsCount: (count, max, stale = 0) => (stale > 0 ? `${count} / ${max} (${stale} stale)` : `${count} / ${max}`),
    mappingsEmpty: 'This document has no session-local Code Connect mappings yet.',
    edit: 'Edit',
    remove: 'Remove',
    viewSnippet: 'View snippet',
    saved: 'Saved for this session.',
    removed: 'Removed from this session.',
    roleComponent: 'Component',
    roleInstance: 'Instance',
    noDocTarget: 'No component or instance available',
    selectedTarget: (name, role) => `Selected: ${name} (${role})`,
    noSelectedTarget: 'No main component or instance selected',
    entryCount: count => `This document has ${count} session-local mapping${count === 1 ? '' : 's'}`,
    entryHint: 'Session-local only; never modifies the design document or contacts Figma cloud services.',
    openButton: 'Open Code Connect',
    errorNode: 'Choose a valid component or instance.',
    errorNotFound: 'That component or instance is no longer in this document.',
    errorNotComponent: 'Only a main component or instance can have a Code Connect mapping.',
    errorLabel: 'Framework / label is required and must be at most 128 characters.',
    errorComponentName: 'Code component name is required and must be at most 512 characters.',
    errorSource: 'Import / source is required and must be at most 2048 characters.',
    errorSnippet: 'Code snippet must be at most 65,536 characters.',
    errorConflict: 'A mapping already exists for this component/instance and label. Edit it or choose another label.',
    errorLimit: `This document has reached the session limit of ${CODE_CONNECT_LIMITS.maxMappings} mappings.`,
    persistentErrorLimit: `This document has reached the local limit of ${CODE_CONNECT_LIMITS.maxMappings} mappings.`,
    errorStorage: 'Code Connect mappings could not be read from or saved to the local store. Check local storage and try again.',
    staleMapping: 'Stale: the target component was removed or changed.',
    persistentBadge: 'Local persistent',
    persistentSessionNote: 'Code Connect mappings are stored locally on this device, persist across app restarts, and are shared with local MCP tools. They are not sent to Figma cloud services or any network, and the design document is not modified.',
    persistentMappingsEmpty: 'This document has no locally saved Code Connect mappings yet.',
    persistentSaved: 'Saved locally.',
    persistentRemoved: 'Removed from local mappings.',
    persistentEntryCount: count => `This document has ${count} local Code Connect mapping${count === 1 ? '' : 's'}`,
    persistentEntryHint: 'Stored locally and shared with local MCP tools; never modifies the design document or contacts Figma cloud services.',
    inheritedFromComponent: 'Inherited from component',
    inheritedFromComponentSet: 'Inherited from component set',
  },
}

function copyFor(locale: string): Copy {
  return COPY[locale as InterfaceLocale] ?? COPY['zh-CN']
}

function roleLabel(text: Copy, role: CodeConnectTarget['role']): string {
  return role === 'instance' ? text.roleInstance : text.roleComponent
}

function errorText(text: Copy, error: CodeConnectSaveError, persistent: boolean): string {
  switch (error.code) {
    case 'not_found': return text.errorNotFound
    case 'not_a_component': return text.errorNotComponent
    case 'mapping_conflict': return text.errorConflict
    case 'limit_reached': return persistent ? text.persistentErrorLimit : text.errorLimit
    case 'storage_error': return text.errorStorage
    case 'invalid_field':
      if (error.field === 'label') return text.errorLabel
      if (error.field === 'componentName') return text.errorComponentName
      if (error.field === 'source') return text.errorSource
      if (error.field === 'snippet') return text.errorSnippet
      return text.errorNode
  }
}

function useDocumentCodeConnect(document: DesignDocument) {
  const host = codeConnectHostAvailable()
  const version = useSyncExternalStore(subscribeCodeConnectStore, codeConnectStoreVersion, () => 0)
  const [loadError, setLoadError] = useState(false)
  useEffect(() => {
    if (!host) {
      setLoadError(false)
      return
    }
    let cancelled = false
    setLoadError(false)
    void loadCodeConnectMappings(document.id).catch(() => {
      if (!cancelled) setLoadError(true)
    })
    return () => { cancelled = true }
  }, [document.id, host])
  const mappings = useMemo(() => listCodeConnectMappings(document.id), [document.id, version])
  return { host, mappings, loadError }
}

type FormState = {
  nodeId: string
  label: string
  componentName: string
  source: string
  snippet: string
}

function initialTargetId(document: DesignDocument, selection: readonly string[], initialNodeId?: string): string {
  if (typeof initialNodeId === 'string') {
    const explicit = codeConnectTargetForNode(document, initialNodeId)
    if (explicit) return explicit.nodeId
  }
  const selected = codeConnectSelectionTarget(document, selection)
  if (selected) return selected.nodeId
  return collectCodeConnectTargets(document, 1).targets[0]?.nodeId ?? ''
}

function targetOptionLabel(text: Copy, target: CodeConnectTarget): string {
  return `${target.name} · ${roleLabel(text, target.role)} · ${target.nodeId}`
}

const FIGMA_DEV_ONLY_MESSAGE = '开发模式只能查看，不能修改文档'

function isCodeConnectWriteBlocked(readOnlyMessage: string | undefined, devMode: boolean): boolean {
  return !!readOnlyMessage && !(devMode && readOnlyMessage === FIGMA_DEV_ONLY_MESSAGE)
}

export function CodeConnectDialog({ editor, initialNodeId, onClose, locale: localeOverride, returnFocus }: {
  editor: Editor
  initialNodeId?: string
  onClose: () => void
  locale?: string
  returnFocus?: HTMLElement | null
}) {
  const preferences = useInterfacePreferences()
  const text = copyFor(localeOverride ?? preferences.locale)
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const readOnlyMessage = useEditorReadOnlyMessage(editor)
  const devMode = useFigmaDevMode()
  const readOnlyBlocked = isCodeConnectWriteBlocked(readOnlyMessage, devMode)
  const doc = state.doc
  const { host, mappings, loadError } = useDocumentCodeConnect(doc)
  const collected = useMemo(() => collectCodeConnectTargets(doc), [doc])
  const mappingViews = useMemo(() => mappings.map(mapping => ({
    mapping,
    reference: codeConnectMappingReferenceStatus(doc, mapping),
  })), [mappings, doc])
  const totalMappingCount = mappingViews.length
  const staleMappingCount = mappingViews.filter(view => !view.reference.valid).length
  const [form, setForm] = useState<FormState>(() => ({
    nodeId: initialTargetId(editor.state.doc, editor.state.selection, initialNodeId),
    label: '',
    componentName: '',
    source: '',
    snippet: '',
  }))
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [error, setError] = useState<CodeConnectSaveError | null>(null)
  const [status, setStatus] = useState('')
  const dialogRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const pointerDismissed = useRef(false)
  const mountedRef = useRef(true)
  const docIdRef = useRef(doc.id)
  const prevDocIdRef = useRef(doc.id)
  docIdRef.current = doc.id
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    if (prevDocIdRef.current === doc.id) return
    prevDocIdRef.current = doc.id
    setEditingKey(null)
    setError(null)
    setStatus('')
    setForm({
      nodeId: initialTargetId(editor.state.doc, editor.state.selection),
      label: '',
      componentName: '',
      source: '',
      snippet: '',
    })
  }, [doc.id, editor])
  useEffect(() => {
    if (readOnlyBlocked && editingKey) {
      setEditingKey(null)
      setError(null)
    }
  }, [readOnlyBlocked, editingKey])
  const listId = useId()
  const errorId = `${listId}-error`
  useModalOwnership(dialogRef, closeRef, returnFocus)
  const badge = host ? text.persistentBadge : text.badge
  const shownError = error ?? (loadError ? { ok: false as const, code: 'storage_error' as const } : null)

  const selectedTarget = form.nodeId ? codeConnectTargetForNode(doc, form.nodeId) : null
  const targetOptions = useMemo(() => {
    const options = [...collected.targets]
    if (selectedTarget && !options.some(item => item.nodeId === selectedTarget.nodeId)) options.unshift(selectedTarget)
    return options
  }, [collected.targets, selectedTarget])

  const close = () => onClose()
  const clearForm = (targetId = form.nodeId) => setForm({ nodeId: targetId, label: '', componentName: '', source: '', snippet: '' })
  const selectTarget = (targetId: string) => {
    setForm(previous => ({ ...previous, nodeId: targetId }))
    if (!editingKey) setError(null)
  }
  const editMapping = (mapping: CodeConnectMapping) => {
    if (readOnlyBlocked || isCodeConnectWriteBlocked(editor.readOnlyMessage, figmaDevMode())) return
    setEditingKey(codeConnectMappingKey(mapping.nodeId, mapping.label))
    setForm({
      nodeId: mapping.nodeId,
      label: mapping.label,
      componentName: mapping.componentName,
      source: mapping.source,
      snippet: mapping.snippet,
    })
    setError(null)
    setStatus('')
  }
  const cancelEdit = () => {
    setEditingKey(null)
    setError(null)
    setStatus('')
    clearForm()
  }
  const applySaveResult = (result: CodeConnectSaveResult) => {
    if (!result.ok) {
      setError(result)
      setStatus('')
      return
    }
    setError(null)
    setStatus(host ? text.persistentSaved : text.saved)
    setEditingKey(null)
    clearForm()
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    if (readOnlyBlocked || isCodeConnectWriteBlocked(editor.readOnlyMessage, figmaDevMode())) return
    const draft: CodeConnectDraft = {
      nodeId: form.nodeId,
      label: form.label.trim(),
      componentName: form.componentName.trim(),
      source: form.source.trim(),
      snippet: form.snippet.trim() ? form.snippet : undefined,
    }
    const options = { originalKey: editingKey ?? undefined, revision: state.version }
    if (!host) {
      applySaveResult(saveCodeConnectMapping(doc, draft, options))
      return
    }
    const documentId = doc.id
    const current = () => mountedRef.current && docIdRef.current === documentId
    void saveCodeConnectMappingPersisted(doc, draft, options).then(result => {
      if (current()) applySaveResult(result)
    }, () => {
      if (current()) applySaveResult({ ok: false, code: 'storage_error' })
    })
  }
  const applyRemoveResult = (key: string, removed: boolean) => {
    if (!removed) return
    if (editingKey === key) {
      setEditingKey(null)
      clearForm()
    }
    setError(null)
    setStatus(host ? text.persistentRemoved : text.removed)
  }
  const remove = (mapping: CodeConnectMapping) => {
    if (readOnlyBlocked || isCodeConnectWriteBlocked(editor.readOnlyMessage, figmaDevMode())) return
    const key = codeConnectMappingKey(mapping.nodeId, mapping.label)
    if (!host) {
      applyRemoveResult(key, removeCodeConnectMapping(doc.id, key))
      return
    }
    const documentId = doc.id
    const current = () => mountedRef.current && docIdRef.current === documentId
    void removeCodeConnectMappingPersisted(documentId, key).then(removed => {
      if (current()) applyRemoveResult(key, removed)
    }, () => {
      if (!current()) return
      setError({ ok: false, code: 'storage_error' })
      setStatus('')
    })
  }
  const mappingTargetName = (mapping: CodeConnectMapping) => {
    const target = codeConnectTargetForNode(doc, mapping.nodeId)
    return target ? `${target.name} (${roleLabel(text, target.role)})` : mapping.nodeId
  }

  return createPortal(
    <div className="modal-backdrop" onPointerDown={event => dismissModalBackdrop(event, close, pointerDismissed)}>
      <section ref={dialogRef} tabIndex={-1} className="remote-modal dialog-structured code-connect-dialog"
        role="dialog" aria-modal="true" aria-label={text.title} data-testid="code-connect-dialog"
        onKeyDown={event => modalKeyDown(event, close)}>
        <header className="dialog-header">
          <div className="dialog-header-title">
            <h2>{text.title}</h2>
            <span className="dialog-badge">{badge}</span>
          </div>
          <button ref={closeRef} autoFocus type="button" className="dialog-close-btn"
            aria-label={text.closeLabel} data-testid="code-connect-close" onClick={close}>×</button>
        </header>
        <div className="dialog-body">
          <p className="dialog-status-note" role="note" data-testid="code-connect-session-note">
            {host ? text.persistentSessionNote : text.sessionNote}
          </p>
          {shownError && <p id={errorId} role="alert" className="dialog-error" data-testid="code-connect-error">{errorText(text, shownError, host)}</p>}
          {status && <p role="status" data-testid="code-connect-status">{status}</p>}
          <div className="code-connect-layout">
            <div className="code-connect-column">
              <h3 className="code-connect-section-title">{text.targetsTitle}</h3>
              {collected.targets.length === 0 ? <p className="code-connect-notice" data-testid="code-connect-targets-empty">{text.targetsEmpty}</p> : <>
                {collected.truncated && <p className="code-connect-table-note" data-testid="code-connect-targets-truncated">
                  {text.targetsShown(collected.targets.length, collected.total)}
                </p>}
                <ul className="code-connect-list code-connect-targets" aria-label={text.targetsTitle} data-testid="code-connect-targets">
                  {targetOptions.map(target => <li key={target.nodeId}>
                    <button type="button" className="code-connect-target" data-testid="code-connect-target"
                      aria-pressed={form.nodeId === target.nodeId} onClick={() => selectTarget(target.nodeId)}>
                      <span className="code-connect-target-name">{target.name}</span>
                      <span className="code-connect-meta">
                        <span>{roleLabel(text, target.role)}</span>
                        <span className="code-connect-id">{target.nodeId}</span>
                      </span>
                    </button>
                  </li>)}
                </ul>
              </>}
              <h3 className="code-connect-section-title">
                {text.mappingsTitle} <span className="code-connect-table-note" data-testid="code-connect-mapping-count">
                  {text.mappingsCount(totalMappingCount, CODE_CONNECT_LIMITS.maxMappings, staleMappingCount)}
                </span>
              </h3>
              {mappingViews.length === 0 ? <p className="code-connect-notice" data-testid="code-connect-mappings-empty">
                {host ? text.persistentMappingsEmpty : text.mappingsEmpty}
              </p> : (
                <ul className="code-connect-list" aria-label={text.mappingsTitle} data-testid="code-connect-mappings">
                  {mappingViews.map(({ mapping, reference }) => {
                    const key = codeConnectMappingKey(mapping.nodeId, mapping.label)
                    const stale = !reference.valid
                    return <li key={key} className={`code-connect-mapping${stale ? ' code-connect-mapping-stale' : ''}`}
                      data-testid="code-connect-mapping" data-stale={stale ? 'true' : undefined}>
                      <span className="code-connect-target-name">{mapping.componentName}</span>
                      <span className="code-connect-meta">
                        <span>{mapping.label}</span>
                        <span>{mappingTargetName(mapping)}</span>
                      </span>
                      {stale && <span className="code-connect-stale" data-testid="code-connect-mapping-stale">{text.staleMapping}</span>}
                      <code className="code-connect-source">{mapping.source}</code>
                      {mapping.snippet && <details>
                        <summary>{text.viewSnippet}</summary>
                        <pre className="code-connect-snippet">{mapping.snippet}</pre>
                      </details>}
                      <div className="code-connect-actions">
                        <button type="button" className="dialog-btn" data-testid="code-connect-edit" disabled={readOnlyBlocked || stale}
                          aria-label={`${text.edit} ${mapping.componentName} (${mapping.label})`}
                          onClick={() => editMapping(mapping)}>{text.edit}</button>
                        <button type="button" className="dialog-btn" data-testid="code-connect-remove" disabled={readOnlyBlocked}
                          aria-label={`${text.remove} ${mapping.componentName} (${mapping.label})`}
                          onClick={() => remove(mapping)}>{text.remove}</button>
                      </div>
                    </li>
                  })}
                </ul>
              )}
            </div>
            <div className="code-connect-column">
              <form className="code-connect-form" data-testid="code-connect-form" noValidate onSubmit={save}>
                <h3 className="code-connect-section-title">{editingKey ? text.editTitle : text.addTitle}</h3>
                <label className="dialog-field">
                  <span>{text.targetField}</span>
                  <AppSelect
                    triggerTestId="code-connect-target-select"
                    ariaLabel={text.targetField}
                    disabled={readOnlyBlocked}
                    ariaInvalid={error?.field === 'nodeId' || undefined}
                    ariaDescribedBy={error?.field === 'nodeId' ? errorId : undefined}
                    value={form.nodeId}
                    options={[
                      { value: '', label: collected.targets.length ? text.chooseTarget : text.noDocTarget },
                      ...targetOptions.map(target => ({ value: target.nodeId, label: targetOptionLabel(text, target) })),
                    ]}
                    onChange={selectTarget}
                  />
                </label>
                <label className="dialog-field">
                  <span>{text.labelField}</span>
                  <AppSuggestionInput type="text" data-testid="code-connect-label" aria-label={text.labelField}
                    disabled={readOnlyBlocked}
                    suggestions={CODE_CONNECT_LABELS}
                    value={form.label} maxLength={CODE_CONNECT_LIMITS.maxLabel}
                    placeholder="React" aria-invalid={error?.field === 'label' || undefined}
                    aria-describedby={error?.field === 'label' ? errorId : `${listId}-label-hint`}
                    onChange={event => { setForm(previous => ({ ...previous, label: event.target.value })); if (error?.field === 'label') setError(null) }} />
                  <small id={`${listId}-label-hint`}>{text.labelHint}</small>
                </label>
                <label className="dialog-field">
                  <span>{text.componentNameField}</span>
                  <input type="text" data-testid="code-connect-component-name" aria-label={text.componentNameField}
                    disabled={readOnlyBlocked}
                    value={form.componentName} maxLength={CODE_CONNECT_LIMITS.maxComponentName}
                    placeholder="Button" aria-invalid={error?.field === 'componentName' || undefined}
                    aria-describedby={error?.field === 'componentName' ? errorId : undefined}
                    onChange={event => { setForm(previous => ({ ...previous, componentName: event.target.value })); if (error?.field === 'componentName') setError(null) }} />
                </label>
                <label className="dialog-field">
                  <span>{text.sourceField}</span>
                  <input type="text" data-testid="code-connect-source" aria-label={text.sourceField}
                    disabled={readOnlyBlocked}
                    value={form.source} maxLength={CODE_CONNECT_LIMITS.maxSource}
                    placeholder={text.sourcePlaceholder} aria-invalid={error?.field === 'source' || undefined}
                    aria-describedby={error?.field === 'source' ? errorId : undefined}
                    onChange={event => { setForm(previous => ({ ...previous, source: event.target.value })); if (error?.field === 'source') setError(null) }} />
                </label>
                <label className="dialog-field">
                  <span>{text.snippetField}</span>
                  <textarea data-testid="code-connect-snippet" aria-label={text.snippetField}
                    disabled={readOnlyBlocked}
                    value={form.snippet} maxLength={CODE_CONNECT_LIMITS.maxSnippet}
                    aria-invalid={error?.field === 'snippet' || undefined}
                    aria-describedby={error?.field === 'snippet' ? errorId : undefined}
                    onChange={event => { setForm(previous => ({ ...previous, snippet: event.target.value })); if (error?.field === 'snippet') setError(null) }} />
                  <small>{text.snippetHint}</small>
                </label>
                <div className="code-connect-actions">
                  <button type="submit" className="dialog-btn primary" data-testid="code-connect-save" disabled={readOnlyBlocked}>
                    {editingKey ? text.saveButton : text.addButton}
                  </button>
                  {editingKey && <button type="button" className="dialog-btn" data-testid="code-connect-cancel-edit" onClick={cancelEdit}>
                    {text.cancelEdit}
                  </button>}
                </div>
              </form>
            </div>
          </div>
        </div>
        <footer className="dialog-footer">
          <span className="dialog-status-note">{badge}</span>
          <div className="dialog-footer-end">
            <button type="button" className="dialog-btn" onClick={close}>{text.closeButton}</button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  )
}

export function DevCodeConnectEntry({ editor, document, selection, locale }: {
  editor: Editor
  document: DesignDocument
  selection: readonly string[]
  locale: string
}) {
  const text = copyFor(locale)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { host, mappings } = useDocumentCodeConnect(document)
  const context = useMemo(() => codeConnectSelectionTarget(document, selection), [document, selection])
  const resolvedMappings = useMemo(
    () => (context ? resolveCodeConnectMappingsForNode(document, context.nodeId, mappings) : []),
    [context, document, mappings],
  )
  const count = useMemo(() => mappings.filter(mapping => codeConnectMappingReferenceStatus(document, mapping).valid).length, [mappings, document])
  return <section aria-label="Code Connect" className="dev-code-connect" data-testid="dev-code-connect">
    <h3>{text.title}</h3>
    <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>
      {context ? text.selectedTarget(context.name, roleLabel(text, context.role)) : text.noSelectedTarget}
    </p>
    {resolvedMappings.length > 0 && <ul className="code-connect-list" data-testid="dev-code-connect-resolved" style={{ margin: '4px 0' }}>
      {resolvedMappings.map(({ mapping, inheritedFrom }) => <li key={codeConnectMappingKey(mapping.nodeId, mapping.label)} data-testid="dev-code-connect-resolved-item" data-inherited-from={inheritedFrom}>
        <span className="code-connect-target-name">{mapping.componentName}</span>
        <span className="code-connect-meta">
          <span>{mapping.label}</span>
          {inheritedFrom && <span>{inheritedFrom === 'componentSet' ? text.inheritedFromComponentSet : text.inheritedFromComponent}</span>}
        </span>
        <code className="code-connect-source">{mapping.source}</code>
      </li>)}
    </ul>}
    <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>
      {host ? text.persistentEntryCount(count) : text.entryCount(count)}
    </p>
    <button ref={triggerRef} type="button" data-testid="dev-code-connect-open" onClick={() => setOpen(true)}>{text.openButton}</button>
    <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>{host ? text.persistentEntryHint : text.entryHint}</p>
    {open && <CodeConnectDialog editor={editor} initialNodeId={context?.nodeId} locale={locale} returnFocus={triggerRef.current} onClose={() => setOpen(false)} />}
  </section>
}

export function CodeConnectHost({ editor }: { editor: Editor }) {
  const { uiMode } = useInterfacePreferences()
  const [request, setRequest] = useState<{ token: number; nodeId?: string } | null>(null)
  const token = useRef(0)
  useEffect(() => {
    const open = (event: Event) => {
      if (interfacePreference.getSnapshot().uiMode !== 'figma') return
      const detail = (event as CustomEvent<{ nodeId?: string }>).detail
      const nodeId = typeof detail?.nodeId === 'string' && detail.nodeId.length > 0 && detail.nodeId.length <= CODE_CONNECT_LIMITS.maxNodeId
        ? detail.nodeId : undefined
      token.current += 1
      setRequest({ token: token.current, ...(nodeId ? { nodeId } : {}) })
    }
    const panel = (event: Event) => {
      if (interfacePreference.getSnapshot().uiMode !== 'figma') return
      if ((event as CustomEvent<{ panel?: string }>).detail?.panel !== 'code-connect') return
      token.current += 1
      setRequest({ token: token.current })
    }
    window.addEventListener(OPEN_CODE_CONNECT_EVENT, open)
    window.addEventListener(OPEN_PANEL_EVENT, panel)
    return () => {
      window.removeEventListener(OPEN_CODE_CONNECT_EVENT, open)
      window.removeEventListener(OPEN_PANEL_EVENT, panel)
    }
  }, [])
  useEffect(() => {
    if (uiMode !== 'figma') setRequest(null)
  }, [uiMode])
  if (!request || uiMode !== 'figma') return null
  return <CodeConnectDialog key={request.token} editor={editor} initialNodeId={request.nodeId}
    onClose={() => setRequest(null)} />
}
