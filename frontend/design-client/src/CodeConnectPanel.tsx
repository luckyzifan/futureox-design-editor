import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { dismissModalBackdrop, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { OPEN_PANEL_EVENT } from './command-search-copy'
import {
  CODE_CONNECT_LABELS,
  CODE_CONNECT_LIMITS,
  OPEN_CODE_CONNECT_EVENT,
  codeConnectMappingKey,
  codeConnectSelectionTarget,
  codeConnectStoreVersion,
  codeConnectTargetForNode,
  collectCodeConnectTargets,
  listCodeConnectMappings,
  removeCodeConnectMapping,
  saveCodeConnectMapping,
  subscribeCodeConnectStore,
  type CodeConnectMapping,
  type CodeConnectSaveError,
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
  mappingsCount: (count: number, max: number) => string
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
    mappingsCount: (count, max) => `${count} / ${max}`,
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
    mappingsCount: (count, max) => `${count} / ${max}`,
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
  },
}

function copyFor(locale: string): Copy {
  return COPY[locale as InterfaceLocale] ?? COPY['zh-CN']
}

function roleLabel(text: Copy, role: CodeConnectTarget['role']): string {
  return role === 'instance' ? text.roleInstance : text.roleComponent
}

function errorText(text: Copy, error: CodeConnectSaveError): string {
  switch (error.code) {
    case 'not_found': return text.errorNotFound
    case 'not_a_component': return text.errorNotComponent
    case 'mapping_conflict': return text.errorConflict
    case 'limit_reached': return text.errorLimit
    case 'invalid_field':
      if (error.field === 'label') return text.errorLabel
      if (error.field === 'componentName') return text.errorComponentName
      if (error.field === 'source') return text.errorSource
      if (error.field === 'snippet') return text.errorSnippet
      return text.errorNode
  }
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
  const version = useSyncExternalStore(subscribeCodeConnectStore, codeConnectStoreVersion, () => 0)
  const doc = state.doc
  const mappings = useMemo(() => listCodeConnectMappings(doc.id), [doc.id, version])
  const collected = useMemo(() => collectCodeConnectTargets(doc), [doc])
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
  const listId = useId()
  const errorId = `${listId}-error`
  useModalOwnership(dialogRef, closeRef, returnFocus)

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
  const save = (event: FormEvent) => {
    event.preventDefault()
    const result = saveCodeConnectMapping(doc, {
      nodeId: form.nodeId,
      label: form.label.trim(),
      componentName: form.componentName.trim(),
      source: form.source.trim(),
      snippet: form.snippet.trim() ? form.snippet : undefined,
    }, {
      originalKey: editingKey ?? undefined,
      revision: state.version,
    })
    if (!result.ok) {
      setError(result)
      setStatus('')
      return
    }
    setError(null)
    setStatus(text.saved)
    setEditingKey(null)
    clearForm()
  }
  const remove = (mapping: CodeConnectMapping) => {
    const key = codeConnectMappingKey(mapping.nodeId, mapping.label)
    if (!removeCodeConnectMapping(doc.id, key)) return
    if (editingKey === key) {
      setEditingKey(null)
      clearForm()
    }
    setError(null)
    setStatus(text.removed)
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
            <span className="dialog-badge">{text.badge}</span>
          </div>
          <button ref={closeRef} autoFocus type="button" className="dialog-close-btn"
            aria-label={text.closeLabel} data-testid="code-connect-close" onClick={close}>×</button>
        </header>
        <div className="dialog-body">
          <p className="dialog-status-note" role="note" data-testid="code-connect-session-note">{text.sessionNote}</p>
          {error && <p id={errorId} role="alert" className="dialog-error" data-testid="code-connect-error">{errorText(text, error)}</p>}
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
                  {text.mappingsCount(mappings.length, CODE_CONNECT_LIMITS.maxMappings)}
                </span>
              </h3>
              {mappings.length === 0 ? <p className="code-connect-notice" data-testid="code-connect-mappings-empty">{text.mappingsEmpty}</p> : (
                <ul className="code-connect-list" aria-label={text.mappingsTitle} data-testid="code-connect-mappings">
                  {mappings.map(mapping => {
                    const key = codeConnectMappingKey(mapping.nodeId, mapping.label)
                    return <li key={key} className="code-connect-mapping" data-testid="code-connect-mapping">
                      <span className="code-connect-target-name">{mapping.componentName}</span>
                      <span className="code-connect-meta">
                        <span>{mapping.label}</span>
                        <span>{mappingTargetName(mapping)}</span>
                      </span>
                      <code className="code-connect-source">{mapping.source}</code>
                      {mapping.snippet && <details>
                        <summary>{text.viewSnippet}</summary>
                        <pre className="code-connect-snippet">{mapping.snippet}</pre>
                      </details>}
                      <div className="code-connect-actions">
                        <button type="button" className="dialog-btn" data-testid="code-connect-edit"
                          aria-label={`${text.edit} ${mapping.componentName} (${mapping.label})`}
                          onClick={() => editMapping(mapping)}>{text.edit}</button>
                        <button type="button" className="dialog-btn" data-testid="code-connect-remove"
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
                  <select data-testid="code-connect-target-select" aria-label={text.targetField} value={form.nodeId}
                    aria-invalid={error?.field === 'nodeId' || undefined}
                    aria-describedby={error?.field === 'nodeId' ? errorId : undefined}
                    onChange={event => selectTarget(event.target.value)}>
                    <option value="">{collected.targets.length ? text.chooseTarget : text.noDocTarget}</option>
                    {targetOptions.map(target => <option key={target.nodeId} value={target.nodeId}>
                      {targetOptionLabel(text, target)}
                    </option>)}
                  </select>
                </label>
                <label className="dialog-field">
                  <span>{text.labelField}</span>
                  <input type="text" data-testid="code-connect-label" aria-label={text.labelField}
                    value={form.label} maxLength={CODE_CONNECT_LIMITS.maxLabel} list={`${listId}-labels`}
                    placeholder="React" aria-invalid={error?.field === 'label' || undefined}
                    aria-describedby={error?.field === 'label' ? errorId : `${listId}-label-hint`}
                    onChange={event => { setForm(previous => ({ ...previous, label: event.target.value })); if (error?.field === 'label') setError(null) }} />
                  <datalist id={`${listId}-labels`}>
                    {CODE_CONNECT_LABELS.map(label => <option key={label} value={label} />)}
                  </datalist>
                  <small id={`${listId}-label-hint`}>{text.labelHint}</small>
                </label>
                <label className="dialog-field">
                  <span>{text.componentNameField}</span>
                  <input type="text" data-testid="code-connect-component-name" aria-label={text.componentNameField}
                    value={form.componentName} maxLength={CODE_CONNECT_LIMITS.maxComponentName}
                    placeholder="Button" aria-invalid={error?.field === 'componentName' || undefined}
                    aria-describedby={error?.field === 'componentName' ? errorId : undefined}
                    onChange={event => { setForm(previous => ({ ...previous, componentName: event.target.value })); if (error?.field === 'componentName') setError(null) }} />
                </label>
                <label className="dialog-field">
                  <span>{text.sourceField}</span>
                  <input type="text" data-testid="code-connect-source" aria-label={text.sourceField}
                    value={form.source} maxLength={CODE_CONNECT_LIMITS.maxSource}
                    placeholder={text.sourcePlaceholder} aria-invalid={error?.field === 'source' || undefined}
                    aria-describedby={error?.field === 'source' ? errorId : undefined}
                    onChange={event => { setForm(previous => ({ ...previous, source: event.target.value })); if (error?.field === 'source') setError(null) }} />
                </label>
                <label className="dialog-field">
                  <span>{text.snippetField}</span>
                  <textarea data-testid="code-connect-snippet" aria-label={text.snippetField}
                    value={form.snippet} maxLength={CODE_CONNECT_LIMITS.maxSnippet}
                    aria-invalid={error?.field === 'snippet' || undefined}
                    aria-describedby={error?.field === 'snippet' ? errorId : undefined}
                    onChange={event => { setForm(previous => ({ ...previous, snippet: event.target.value })); if (error?.field === 'snippet') setError(null) }} />
                  <small>{text.snippetHint}</small>
                </label>
                <div className="code-connect-actions">
                  <button type="submit" className="dialog-btn primary" data-testid="code-connect-save">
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
          <span className="dialog-status-note">{text.badge}</span>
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
  const version = useSyncExternalStore(subscribeCodeConnectStore, codeConnectStoreVersion, () => 0)
  const context = useMemo(() => codeConnectSelectionTarget(document, selection), [document, selection])
  const count = useMemo(() => listCodeConnectMappings(document.id).length, [document.id, version])
  return <section aria-label="Code Connect" className="dev-code-connect" data-testid="dev-code-connect">
    <h3>{text.title}</h3>
    <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>
      {context ? text.selectedTarget(context.name, roleLabel(text, context.role)) : text.noSelectedTarget}
    </p>
    <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>{text.entryCount(count)}</p>
    <button ref={triggerRef} type="button" data-testid="dev-code-connect-open" onClick={() => setOpen(true)}>{text.openButton}</button>
    <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>{text.entryHint}</p>
    {open && <CodeConnectDialog editor={editor} initialNodeId={context?.nodeId} locale={locale} returnFocus={triggerRef.current} onClose={() => setOpen(false)} />}
  </section>
}

export function CodeConnectHost({ editor }: { editor: Editor }) {
  const [request, setRequest] = useState<{ token: number; nodeId?: string } | null>(null)
  const token = useRef(0)
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string }>).detail
      const nodeId = typeof detail?.nodeId === 'string' && detail.nodeId.length > 0 && detail.nodeId.length <= CODE_CONNECT_LIMITS.maxNodeId
        ? detail.nodeId : undefined
      token.current += 1
      setRequest({ token: token.current, ...(nodeId ? { nodeId } : {}) })
    }
    const panel = (event: Event) => {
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
  if (!request) return null
  return <CodeConnectDialog key={request.token} editor={editor} initialNodeId={request.nodeId}
    onClose={() => setRequest(null)} />
}
