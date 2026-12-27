import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import { AppSelect } from './AppSelect'
import { NumberField } from './fields'
import type { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import {
  applyPreviewLayoutEdit,
  applyPreviewPromptEdit,
  applyPreviewStyleEdit,
  applyPreviewTextEdit,
  CODE_PREVIEW_CHANNEL,
  CODE_PREVIEW_PROTOCOL_VERSION,
  CodePreviewError,
  collectPreviewComponentNames,
  INTERACTIVE_PREVIEW_SANDBOX,
  parsePreviewBridgeMessage,
  sandboxedInteractivePreview,
  snapshotFromPreviewSource,
  swapPreviewElementComponent,
  type CodePreviewSource,
  type PreviewElementSelection,
  type PreviewElementTarget,
  type PreviewLayerSnapshot,
  type PreviewStyleProperty,
} from './code-preview-source'
import { loadCodeConnectMappings } from './code-connect'
import { registerCodePreviewSession } from './code-preview-session'
import {
  pastePreviewDesignLayers,
  type PastePreviewDesignLayersReport,
} from './preview-design-layers'
import './code-preview.css'

const TEXT = {
  'zh-CN': {
    title: '交互式代码预览',
    close: '关闭交互预览',
    frameTitle: '沙箱交互代码预览',
    pointEdit: '点选即改',
    copyLayers: '复制为设计图层',
    selected: '已选元素',
    noSelection: '点击预览中的元素即可直接修改样式、文案或组件。',
    text: '文字',
    fontFamily: '字体',
    fontSize: '字号',
    fontWeight: '字重',
    color: '文字颜色',
    background: '背景色',
    padding: '内边距',
    radius: '圆角',
    gap: '间距',
    direction: '布局方向',
    display: '显示方式',
    component: '替换组件',
    componentPlaceholder: '选择组件…',
    row: '横向',
    column: '纵向',
    prompt: '局部修改提示',
    promptPlaceholder: '例如：背景改为 #2563eb，字号 20，圆角 12px',
    applyPrompt: '应用提示',
    htmlSource: 'HTML 源码',
    cssSource: 'CSS 源码',
    copied: (report: PastePreviewDesignLayersReport) =>
      `已粘贴 ${report.layerCount} 个图层（自动布局 ${report.autoLayoutCount}、文字 ${report.textCount}、矢量 ${report.vectorCount}、阴影 ${report.shadowCount}；变量绑定 ${report.boundVariables}；Code Connect 实例 ${report.codeConnectInstances.length}）`,
    copyFailed: (message: string) => `复制为设计图层失败：${message}`,
    promptApplied: (applied: string) => `已应用：${applied}`,
    editFailed: (message: string) => `无法应用修改：${message}`,
    sourceError: (message: string) => `预览源码无效：${message}`,
    noEditor: '当前没有可粘贴的设计文档',
    readOnly: '只读模式或受保护页面无法复制为设计图层',
    readOnlyNotice: '当前为只读模式、开发模式或受保护页面，仅可预览，无法修改代码或复制为设计图层。',
    protectedPage: '受保护页面为只读，无法粘贴预览图层',
    documentChanged: '准备预览快照期间文档已变化，请重试',
    snapshotUnavailable: '无法读取实时预览快照，请重试',
    genericCopyError: '未能将预览内容转换为设计图层',
    genericEditError: '未能应用此次预览修改',
    genericSourceError: '预览源码包含不受支持或无效内容',
    errorCodes: {
      source_too_large: '预览源码超过本地大小上限',
      invalid_source: '预览源码格式无效',
      unsafe_source: '沙箱预览不允许脚本、内联事件或外部不安全链接',
      element_missing: '已选元素已不存在于当前预览源码中',
      invalid_style_property: '不支持该样式属性',
      invalid_style_value: '样式值无效或包含不安全语法',
      text_too_large: '文字内容超过本地长度上限',
      invalid_text: '文字包含无效控制字符',
      non_text_element: '该元素不支持编辑文本内容',
      invalid_component: '组件名称无效',
      unknown_component: '当前源码中没有匹配的组件模板',
      invalid_prompt: '修改提示为空或包含无效字符',
      unsupported_prompt: '本地提示编辑器暂无法解析该指令',
      preview_unavailable: '预览桥接脚本暂不可用',
    } as Readonly<Record<string, string>>,
    componentUnavailable: '当前源码没有可替换的组件模板',
  },
  en: {
    title: 'Interactive code preview',
    close: 'Close interactive preview',
    frameTitle: 'Sandboxed interactive code preview',
    pointEdit: 'Point and edit',
    copyLayers: 'Copy as Design Layers',
    selected: 'Selected element',
    noSelection: 'Click any element in the preview to edit its styles, copy or component.',
    text: 'Text',
    fontFamily: 'Font family',
    fontSize: 'Font size',
    fontWeight: 'Font weight',
    color: 'Text color',
    background: 'Background',
    padding: 'Padding',
    radius: 'Radius',
    gap: 'Gap',
    direction: 'Layout direction',
    display: 'Display',
    component: 'Swap component',
    componentPlaceholder: 'Choose a component…',
    row: 'Row',
    column: 'Column',
    prompt: 'Local edit prompt',
    promptPlaceholder: 'For example: background to #2563eb, font size 20, radius 12px',
    applyPrompt: 'Apply prompt',
    htmlSource: 'HTML source',
    cssSource: 'CSS source',
    copied: (report: PastePreviewDesignLayersReport) =>
      `Pasted ${report.layerCount} layers (auto layout ${report.autoLayoutCount}, text ${report.textCount}, vectors ${report.vectorCount}, shadows ${report.shadowCount}; bound variables ${report.boundVariables}; Code Connect instances ${report.codeConnectInstances.length})`,
    copyFailed: (message: string) => `Copy as Design Layers failed: ${message}`,
    promptApplied: (applied: string) => `Applied: ${applied}`,
    editFailed: (message: string) => `Could not apply edit: ${message}`,
    sourceError: (message: string) => `Invalid preview source: ${message}`,
    noEditor: 'No editable design document is available for pasting',
    readOnly: 'Read-only mode or protected pages cannot copy as design layers',
    readOnlyNotice: 'Preview is read-only in read-only mode, Dev Mode, or on a protected page.',
    protectedPage: 'Protected pages are read-only and cannot receive pasted preview layers',
    documentChanged: 'The document changed while preparing the preview snapshot; try again',
    snapshotUnavailable: 'Could not read the live preview snapshot; try again',
    genericCopyError: 'Preview content could not be converted to design layers',
    genericEditError: 'Could not apply this preview edit',
    genericSourceError: 'Preview source contains invalid or unsupported markup',
    errorCodes: {
      source_too_large: 'Preview source exceeds the local size limit',
      invalid_source: 'Preview source format is invalid',
      unsafe_source: 'Sandboxed preview does not allow scripts, inline handlers, or unsafe URLs',
      element_missing: 'The selected element is no longer present in the preview source',
      invalid_style_property: 'Unsupported style property',
      invalid_style_value: 'Style value is invalid or contains unsafe syntax',
      text_too_large: 'Text content exceeds the local length limit',
      invalid_text: 'Text contains invalid control characters',
      non_text_element: 'This element does not support text editing',
      invalid_component: 'Component name is invalid',
      unknown_component: 'No matching component template was found in the preview source',
      invalid_prompt: 'Prompt is empty or contains invalid characters',
      unsupported_prompt: 'The local prompt editor could not interpret this instruction',
      preview_unavailable: 'Preview bridge script is unavailable',
    } as Readonly<Record<string, string>>,
    componentUnavailable: 'The current source has no component template to swap',
  },
} as const

type PreviewTextCatalog = (typeof TEXT)[InterfaceLocale]

const NOOP_SUBSCRIBE = () => () => {}
const NOOP_SNAPSHOT = () => null

function parseNumericStyle(raw: string, fallback: number, min: number, max: number): number {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === 'bold' || trimmed === 'bolder') return 700
  if (trimmed === 'normal' || trimmed === 'lighter') return 400
  const parsed = Number.parseFloat(trimmed.replace(/px$/i, ''))
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

function localizedPreviewError(error: unknown, text: PreviewTextCatalog, fallback: string): string {
  if (error instanceof CodePreviewError && Object.hasOwn(text.errorCodes, error.code)) {
    return text.errorCodes[error.code]
  }
  return fallback
}

export type InteractiveCodePreviewProps = {
  readonly editor?: Editor
  readonly initialSource: CodePreviewSource
  readonly initialName?: string
  readonly locale?: InterfaceLocale
  readonly onSourceChange?: (source: CodePreviewSource) => void
  readonly onCopyDesignLayers?: (report: PastePreviewDesignLayersReport, snapshot: PreviewLayerSnapshot) => void
  readonly onClose?: () => void
  readonly embedded?: boolean
}

function targetFromSelection(selection: PreviewElementSelection): PreviewElementTarget {
  return {
    ...(selection.nodeId ? { nodeId: selection.nodeId } : {}),
    ...(selection.elementId ? { elementId: selection.elementId } : {}),
    ...(selection.path.length ? { path: selection.path } : {}),
  }
}

function lengthValue(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  return /^-?(?:\d+|\d*\.\d+)$/.test(value) ? `${value}px` : value
}

function styleDefault(selection: PreviewElementSelection, property: string): string {
  return selection.style[property] ?? ''
}

function colorInputValue(selection: PreviewElementSelection, property: string): string {
  const raw = selection.style[property] ?? ''
  const rgb = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\s*\)$/.exec(raw)
  if (!rgb) return /^#[0-9a-f]{6}$/i.test(raw) ? raw : ''
  return `#${[rgb[1], rgb[2], rgb[3]].map((value) => Number(value).toString(16).padStart(2, '0')).join('')}`
}

type PendingSnapshot = {
  readonly version: number
  readonly resolve: (snapshot: PreviewLayerSnapshot | null) => void
  readonly timer: number
}

export function InteractiveCodePreview({
  editor,
  initialSource,
  initialName,
  locale = 'zh-CN',
  onSourceChange,
  onCopyDesignLayers,
  onClose,
  embedded = false,
}: InteractiveCodePreviewProps) {
  const text = TEXT[locale]
  const devMode = useFigmaDevMode()
  const { uiMode } = useInterfacePreferences()
  const editorState = useSyncExternalStore(
    editor ? editor.subscribe : NOOP_SUBSCRIBE,
    editor ? editor.snapshot : NOOP_SNAPSHOT,
  )
  const protectedPage = Boolean(editor && editorState && isProtectedPage(editorState.doc, editorState.page))
  const readOnly = Boolean(editor?.readOnly || protectedPage || (uiMode === 'figma' && devMode))
  const [source, setSource] = useState<CodePreviewSource>(initialSource)
  const sourceRef = useRef<CodePreviewSource>(initialSource)
  const versionRef = useRef(0)
  const [selected, setSelected] = useState<PreviewElementSelection | null>(null)
  const selectedRef = useRef<PreviewElementSelection | null>(null)
  const [textDraft, setTextDraft] = useState('')
  const [fontSizeValue, setFontSizeValue] = useState(16)
  const [fontWeightValue, setFontWeightValue] = useState(400)
  const [displayValue, setDisplayValue] = useState('block')
  const [directionValue, setDirectionValue] = useState<'row' | 'column'>('row')
  const [componentValue, setComponentValue] = useState('')
  const [prompt, setPrompt] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const readyRef = useRef(false)
  const snapshotRef = useRef<{ version: number; snapshot: PreviewLayerSnapshot } | null>(null)
  const pendingRef = useRef(new Map<number, PendingSnapshot>())
  const requestIdRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      for (const pending of pendingRef.current.values()) window.clearTimeout(pending.timer)
      pendingRef.current.clear()
    }
  }, [])

  const preview = useMemo(() => {
    try {
      const built = sandboxedInteractivePreview(source)
      return { srcDoc: built.srcDoc, sandbox: built.sandbox, error: '' }
    } catch (error) {
      return {
        srcDoc: null,
        sandbox: INTERACTIVE_PREVIEW_SANDBOX,
        error: localizedPreviewError(error, text, text.genericSourceError),
      }
    }
  }, [source, text])

  const components = useMemo(() => collectPreviewComponentNames(source), [source])

  const commitSource = useCallback((next: CodePreviewSource, message = '') => {
    sourceRef.current = next
    versionRef.current += 1
    readyRef.current = false
    snapshotRef.current = null
    setSource(next)
    setStatus(message)
    onSourceChange?.(next)
  }, [onSourceChange])

  const requestSnapshot = useCallback((timeoutMs: number): Promise<PreviewLayerSnapshot | null> => {
    const frame = iframeRef.current
    const contentWindow = frame?.contentWindow
    if (!contentWindow || !readyRef.current || typeof window === 'undefined') return Promise.resolve(null)
    const requestId = ++requestIdRef.current
    const version = versionRef.current
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        pendingRef.current.delete(requestId)
        resolve(null)
      }, timeoutMs)
      pendingRef.current.set(requestId, { version, resolve, timer })
      try {
        contentWindow.postMessage({
          channel: CODE_PREVIEW_CHANNEL,
          version: CODE_PREVIEW_PROTOCOL_VERSION,
          type: 'request-snapshot',
          requestId,
        }, '*')
      } catch {
        window.clearTimeout(timer)
        pendingRef.current.delete(requestId)
        setStatus(text.snapshotUnavailable)
        resolve(null)
      }
    })
  }, [text])

  const resolveSnapshotForCopy = useCallback(async (): Promise<PreviewLayerSnapshot> => {
    if (readyRef.current) {
      const live = await requestSnapshot(400)
      if (live) return live
    }
    const cached = snapshotRef.current
    if (cached && cached.version === versionRef.current) return cached.snapshot
    return snapshotFromPreviewSource(sourceRef.current)
  }, [requestSnapshot])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current
      if (!frame || event.source !== frame.contentWindow) return
      const message = parsePreviewBridgeMessage(event.data)
      if (!message) return
      if (message.type === 'ready') {
        readyRef.current = true
        void requestSnapshot(600).then((snapshot) => {
          if (!snapshot || !mountedRef.current) return
          snapshotRef.current = { version: versionRef.current, snapshot }
        })
        return
      }
      if (message.type === 'select') {
        selectedRef.current = message.selection
        setSelected(message.selection)
        setTextDraft(message.selection.text)
        setFontSizeValue(parseNumericStyle(styleDefault(message.selection, 'font-size'), 16, 1, 4096))
        setFontWeightValue(Math.round(parseNumericStyle(styleDefault(message.selection, 'font-weight'), 400, 1, 1000)))
        setDisplayValue(styleDefault(message.selection, 'display') || 'block')
        setDirectionValue(styleDefault(message.selection, 'flex-direction') === 'column' ? 'column' : 'row')
        setComponentValue(message.selection.component || '')
        setStatus('')
        return
      }
      if (message.type === 'snapshot') {
        const pending = pendingRef.current.get(message.requestId)
        if (!pending) return
        clearTimeout(pending.timer)
        pendingRef.current.delete(message.requestId)
        if (pending.version === versionRef.current) snapshotRef.current = { version: pending.version, snapshot: message.snapshot }
        pending.resolve(message.snapshot)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [requestSnapshot])

  const copyDesignLayers = useCallback(async (): Promise<PastePreviewDesignLayersReport | null> => {
    if (!editor) {
      setStatus(text.noEditor)
      return null
    }
    if (readOnly || editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) {
      setStatus(text.readOnly)
      return null
    }
    if (busy) return null
    setBusy(true)
    try {
      const documentId = editor.state.doc.id
      const session = editor.sessionGeneration
      const snapshot = await resolveSnapshotForCopy()
      if (!mountedRef.current) return null
      if (editor.state.doc.id !== documentId || editor.sessionGeneration !== session) {
        if (mountedRef.current) setStatus(text.copyFailed(text.documentChanged))
        return null
      }
      await loadCodeConnectMappings(documentId).catch(() => undefined)
      if (!mountedRef.current) return null
      if (editor.state.doc.id !== documentId || editor.sessionGeneration !== session) {
        if (mountedRef.current) setStatus(text.copyFailed(text.documentChanged))
        return null
      }
      if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) {
        if (mountedRef.current) setStatus(text.readOnly)
        return null
      }
      const report = pastePreviewDesignLayers(editor, snapshot, {
        name: initialName,
        locale,
      })
      if (mountedRef.current) setStatus(text.copied(report))
      onCopyDesignLayers?.(report, snapshot)
      return report
    } catch (error) {
      if (mountedRef.current) setStatus(text.copyFailed(localizedPreviewError(error, text, text.genericCopyError)))
      return null
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [busy, editor, initialName, locale, onCopyDesignLayers, readOnly, resolveSnapshotForCopy, text])

  useEffect(() => {
    if (!editor) return
    return registerCodePreviewSession(editor, {
      ...(initialName ? { name: initialName } : {}),
      getSource: () => sourceRef.current,
      getSnapshot: () => resolveSnapshotForCopy(),
      copyAsDesignLayers: () => {
        if (readOnly || editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) {
          return Promise.reject(new Error(text.copyFailed(text.readOnly)))
        }
        const result = copyDesignLayers()
        if (!result) throw new Error(text.copyFailed(text.noEditor))
        return result.then((report) => {
          if (!report) throw new Error(text.copyFailed(text.noEditor))
          return report
        })
      },
    })
  }, [copyDesignLayers, editor, initialName, readOnly, resolveSnapshotForCopy, text])

  const applySelectionEdit = useCallback((edit: () => CodePreviewSource, message = '') => {
    if (readOnly) {
      setStatus(text.readOnly)
      return
    }
    const selection = selectedRef.current
    if (!selection) return
    try {
      commitSource(edit(), message)
    } catch (error) {
      setStatus(text.editFailed(localizedPreviewError(error, text, text.genericEditError)))
    }
  }, [commitSource, readOnly, text])

  const applyText = (value: string) => {
    if (readOnly) return
    setTextDraft(value)
    const selection = selectedRef.current
    if (!selection) return
    applySelectionEdit(() => applyPreviewTextEdit(sourceRef.current, targetFromSelection(selection), value))
  }

  const applyStyle = (property: PreviewStyleProperty, value: string | null) => {
    if (readOnly) return
    const selection = selectedRef.current
    if (!selection) return
    applySelectionEdit(() => applyPreviewStyleEdit(sourceRef.current, targetFromSelection(selection), property, value))
  }

  const applyLayout = (layout: Parameters<typeof applyPreviewLayoutEdit>[2]) => {
    if (readOnly) return
    const selection = selectedRef.current
    if (!selection) return
    applySelectionEdit(() => applyPreviewLayoutEdit(sourceRef.current, targetFromSelection(selection), layout))
  }

  const applyPrompt = () => {
    if (readOnly) {
      setStatus(text.readOnly)
      return
    }
    const selection = selectedRef.current
    if (!selection) return
    const result = applyPreviewPromptEdit(sourceRef.current, targetFromSelection(selection), prompt)
    if (!result.ok) {
      const reason = Object.hasOwn(text.errorCodes, result.code) ? text.errorCodes[result.code] : text.genericEditError
      setStatus(text.editFailed(reason))
      return
    }
    commitSource(result.source, text.promptApplied(result.applied.join(', ')))
  }

  const swapComponent = (name: string) => {
    if (readOnly) return
    const selection = selectedRef.current
    if (!selection || !name) return
    applySelectionEdit(() => swapPreviewElementComponent(sourceRef.current, targetFromSelection(selection), name))
  }

  const handleFileChange = (event: ChangeEvent<HTMLTextAreaElement>, key: 'html' | 'css') => {
    if (readOnly) return
    const next = { ...sourceRef.current, [key]: event.target.value }
    try {
      commitSource(next)
    } catch (error) {
      setStatus(text.sourceError(localizedPreviewError(error, text, text.genericSourceError)))
    }
  }

  const selectionKey = selected ? `${selected.nodeId}\u0000${selected.elementId}\u0000${selected.path.join('.')}` : ''
  return (
    <section className={embedded ? 'code-preview-panel is-embedded' : 'code-preview-panel'} data-testid="interactive-code-preview" aria-label={text.title}>
      <header className="code-preview-header">
        <strong>{text.title}</strong>
        <div className="code-preview-header-actions">
          <span className="code-preview-badge">{text.pointEdit}</span>
          <button type="button" data-testid="copy-as-design-layers" aria-label={text.copyLayers} disabled={busy || !editor || readOnly} onClick={() => void copyDesignLayers()}>
            {text.copyLayers}
          </button>
          {onClose && <button type="button" className="dialog-close-btn" aria-label={text.close} onClick={onClose}>{text.close}</button>}
        </div>
      </header>
      {readOnly && <p role="note" className="code-preview-hint" data-testid="code-preview-readonly-notice">{text.readOnlyNotice}</p>}
      {preview.error && <p role="alert" className="code-preview-error">{text.sourceError(preview.error)}</p>}
      {status && <p role="status" className="code-preview-status">{status}</p>}
      {selected && (
        <div className="code-preview-toolbar" data-testid="point-and-edit-toolbar" key={selectionKey}>
          <div className="code-preview-toolbar-title">
            <strong>{text.selected}: {selected.name || selected.tag}</strong>
            <code>{selected.tag}{selected.component ? ` · ${selected.component}` : ''}</code>
          </div>
          <div className="code-preview-fields">
            <label>
              <span>{text.text}</span>
              <input aria-label={text.text} disabled={readOnly} readOnly={readOnly} value={textDraft} onChange={(event) => applyText(event.target.value)} />
            </label>
            <label>
              <span>{text.fontFamily}</span>
              <input aria-label={text.fontFamily} disabled={readOnly} readOnly={readOnly} defaultValue={styleDefault(selected, 'font-family')} onChange={(event) => applyStyle('font-family', event.target.value.trim() ? event.target.value : null)} />
            </label>
            <NumberField
              label={text.fontSize}
              value={fontSizeValue}
              min={1}
              max={4096}
              step={1}
              unit="length"
              disabled={readOnly}
              onChange={(next) => { setFontSizeValue(next); applyStyle('font-size', `${next}px`) }}
            />
            <NumberField
              label={text.fontWeight}
              value={fontWeightValue}
              min={1}
              max={1000}
              step={100}
              unit="number"
              disabled={readOnly}
              onChange={(next) => { const rounded = Math.round(next); setFontWeightValue(rounded); applyStyle('font-weight', String(rounded)) }}
            />
            <label>
              <span>{text.color}</span>
              <input aria-label={text.color} disabled={readOnly} readOnly={readOnly} defaultValue={colorInputValue(selected, 'color')} placeholder="#111827" onChange={(event) => applyStyle('color', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.background}</span>
              <input aria-label={text.background} disabled={readOnly} readOnly={readOnly} defaultValue={colorInputValue(selected, 'background-color')} placeholder="#ffffff" onChange={(event) => applyStyle('background-color', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.padding}</span>
              <input aria-label={text.padding} disabled={readOnly} readOnly={readOnly} defaultValue={styleDefault(selected, 'padding-top')} placeholder="0px" onChange={(event) => applyStyle('padding', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.radius}</span>
              <input aria-label={text.radius} disabled={readOnly} readOnly={readOnly} defaultValue={styleDefault(selected, 'border-radius')} placeholder="0px" onChange={(event) => applyStyle('border-radius', lengthValue(event.target.value))} />
            </label>
            <label>
              <span>{text.gap}</span>
              <input aria-label={text.gap} disabled={readOnly} readOnly={readOnly} defaultValue={styleDefault(selected, 'gap')} placeholder="8px" onChange={(event) => applyStyle('gap', lengthValue(event.target.value))} />
            </label>
            <label>
              <span>{text.display}</span>
              <AppSelect
                ariaLabel={text.display}
                value={displayValue}
                placeholder={displayValue}
                minMenuWidth={120}
                disabled={readOnly}
                options={['block', 'flex', 'grid', 'inline-block', 'inline-flex', 'none'].map((value) => ({ value, label: value }))}
                onChange={(value) => { setDisplayValue(value); applyStyle('display', value) }}
              />
            </label>
            <label>
              <span>{text.direction}</span>
              <AppSelect<'row' | 'column'>
                ariaLabel={text.direction}
                value={directionValue}
                minMenuWidth={120}
                disabled={readOnly}
                options={[
                  { value: 'row', label: text.row },
                  { value: 'column', label: text.column },
                ]}
                onChange={(value) => { setDirectionValue(value); applyLayout({ display: 'flex', direction: value }) }}
              />
            </label>
            {components.length > 0 && (
              <label>
                <span>{text.component}</span>
                <AppSelect
                  ariaLabel={text.component}
                  value={componentValue}
                  placeholder={text.componentPlaceholder}
                  minMenuWidth={120}
                  disabled={readOnly}
                  options={[
                    { value: '', label: text.componentPlaceholder },
                    ...components.map((name) => ({ value: name, label: name })),
                  ]}
                  onChange={(value) => { setComponentValue(value); swapComponent(value) }}
                />
              </label>
            )}
          </div>
          <div className="code-preview-prompt">
            <label>
              <span>{text.prompt}</span>
              <input aria-label={text.prompt} disabled={readOnly} readOnly={readOnly} value={prompt} placeholder={text.promptPlaceholder} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyPrompt() } }} />
            </label>
            <button type="button" aria-label={text.applyPrompt} disabled={readOnly} onClick={applyPrompt}>{text.applyPrompt}</button>
          </div>
        </div>
      )}
      {!selected && <p className="code-preview-hint">{text.noSelection}</p>}
      {preview.srcDoc && (
        <iframe
          ref={iframeRef}
          data-testid="code-preview-frame"
          title={text.frameTitle}
          sandbox={preview.sandbox}
          referrerPolicy="no-referrer"
          srcDoc={preview.srcDoc}
          className="code-preview-frame"
        />
      )}
      <div className="code-preview-source">
        <label>
          <span>{text.htmlSource}</span>
          <textarea aria-label={text.htmlSource} spellCheck={false} disabled={readOnly} readOnly={readOnly} value={source.html} onChange={(event) => handleFileChange(event, 'html')} />
        </label>
        <label>
          <span>{text.cssSource}</span>
          <textarea aria-label={text.cssSource} spellCheck={false} disabled={readOnly} readOnly={readOnly} value={source.css} onChange={(event) => handleFileChange(event, 'css')} />
        </label>
      </div>
    </section>
  )
}
