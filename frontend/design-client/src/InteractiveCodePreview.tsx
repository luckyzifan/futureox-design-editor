import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { AppSelect } from './AppSelect'
import type { Editor } from './engine'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import {
  applyPreviewLayoutEdit,
  applyPreviewPromptEdit,
  applyPreviewStyleEdit,
  applyPreviewTextEdit,
  CODE_PREVIEW_CHANNEL,
  CODE_PREVIEW_PROTOCOL_VERSION,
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
    pointEdit: 'Point and edit',
    copyLayers: 'Copy as Design Layers',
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
    readOnly: '只读模式下无法复制为设计图层',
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
    readOnly: 'Read-only mode cannot copy as design layers',
    componentUnavailable: 'The current source has no component template to swap',
  },
} as const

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
  const readOnly = Boolean(editor?.readOnly || (uiMode === 'figma' && devMode))
  const [source, setSource] = useState<CodePreviewSource>(initialSource)
  const sourceRef = useRef<CodePreviewSource>(initialSource)
  const versionRef = useRef(0)
  const [selected, setSelected] = useState<PreviewElementSelection | null>(null)
  const selectedRef = useRef<PreviewElementSelection | null>(null)
  const [textDraft, setTextDraft] = useState('')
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
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }, [source])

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
      } catch (error) {
        window.clearTimeout(timer)
        pendingRef.current.delete(requestId)
        setStatus(error instanceof Error ? error.message : String(error))
        resolve(null)
      }
    })
  }, [])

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
    if (readOnly || editor.readOnly) {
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
        throw new Error('The document changed while preparing the preview snapshot')
      }
      await loadCodeConnectMappings(documentId).catch(() => undefined)
      if (!mountedRef.current) return null
      if (editor.state.doc.id !== documentId || editor.sessionGeneration !== session) {
        throw new Error('The document changed while loading local Code Connect mappings')
      }
      const report = pastePreviewDesignLayers(editor, snapshot, {
        name: initialName,
        locale,
      })
      if (mountedRef.current) setStatus(text.copied(report))
      onCopyDesignLayers?.(report, snapshot)
      return report
    } catch (error) {
      if (mountedRef.current) setStatus(text.copyFailed(error instanceof Error ? error.message : String(error)))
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
        if (readOnly || editor.readOnly) return Promise.reject(new Error(text.copyFailed(text.readOnly)))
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
    const selection = selectedRef.current
    if (!selection) return
    try {
      commitSource(edit(), message)
    } catch (error) {
      setStatus(text.editFailed(error instanceof Error ? error.message : String(error)))
    }
  }, [commitSource, text])

  const applyText = (value: string) => {
    setTextDraft(value)
    const selection = selectedRef.current
    if (!selection) return
    applySelectionEdit(() => applyPreviewTextEdit(sourceRef.current, targetFromSelection(selection), value))
  }

  const applyStyle = (property: PreviewStyleProperty, value: string | null) => {
    const selection = selectedRef.current
    if (!selection) return
    applySelectionEdit(() => applyPreviewStyleEdit(sourceRef.current, targetFromSelection(selection), property, value))
  }

  const applyLayout = (layout: Parameters<typeof applyPreviewLayoutEdit>[2]) => {
    const selection = selectedRef.current
    if (!selection) return
    applySelectionEdit(() => applyPreviewLayoutEdit(sourceRef.current, targetFromSelection(selection), layout))
  }

  const applyPrompt = () => {
    const selection = selectedRef.current
    if (!selection) return
    const result = applyPreviewPromptEdit(sourceRef.current, targetFromSelection(selection), prompt)
    if (!result.ok) {
      setStatus(text.editFailed(result.message))
      return
    }
    commitSource(result.source, text.promptApplied(result.applied.join(', ')))
  }

  const swapComponent = (name: string) => {
    const selection = selectedRef.current
    if (!selection || !name) return
    applySelectionEdit(() => swapPreviewElementComponent(sourceRef.current, targetFromSelection(selection), name))
  }

  const handleFileChange = (event: ChangeEvent<HTMLTextAreaElement>, key: 'html' | 'css') => {
    const next = { ...sourceRef.current, [key]: event.target.value }
    try {
      commitSource(next)
    } catch (error) {
      setStatus(text.sourceError(error instanceof Error ? error.message : String(error)))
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
              <input aria-label={text.text} value={textDraft} onChange={(event) => applyText(event.target.value)} />
            </label>
            <label>
              <span>{text.fontFamily}</span>
              <input aria-label={text.fontFamily} defaultValue={styleDefault(selected, 'font-family')} onChange={(event) => applyStyle('font-family', event.target.value.trim() ? event.target.value : null)} />
            </label>
            <label>
              <span>{text.fontSize}</span>
              <input aria-label={text.fontSize} type="number" min="1" max="4096" step="any" defaultValue={styleDefault(selected, 'font-size').replace('px', '')} onChange={(event) => applyStyle('font-size', lengthValue(event.target.value))} />
            </label>
            <label>
              <span>{text.fontWeight}</span>
              <input aria-label={text.fontWeight} type="number" min="1" max="1000" step="1" defaultValue={styleDefault(selected, 'font-weight')} onChange={(event) => applyStyle('font-weight', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.color}</span>
              <input aria-label={text.color} defaultValue={colorInputValue(selected, 'color')} placeholder="#111827" onChange={(event) => applyStyle('color', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.background}</span>
              <input aria-label={text.background} defaultValue={colorInputValue(selected, 'background-color')} placeholder="#ffffff" onChange={(event) => applyStyle('background-color', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.padding}</span>
              <input aria-label={text.padding} defaultValue={styleDefault(selected, 'padding-top')} placeholder="0px" onChange={(event) => applyStyle('padding', event.target.value.trim() || null)} />
            </label>
            <label>
              <span>{text.radius}</span>
              <input aria-label={text.radius} defaultValue={styleDefault(selected, 'border-radius')} placeholder="0px" onChange={(event) => applyStyle('border-radius', lengthValue(event.target.value))} />
            </label>
            <label>
              <span>{text.gap}</span>
              <input aria-label={text.gap} defaultValue={styleDefault(selected, 'gap')} placeholder="8px" onChange={(event) => applyStyle('gap', lengthValue(event.target.value))} />
            </label>
            <label>
              <span>{text.display}</span>
              <AppSelect
                ariaLabel={text.display}
                value={displayValue}
                placeholder={displayValue}
                minMenuWidth={120}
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
              <input aria-label={text.prompt} value={prompt} placeholder={text.promptPlaceholder} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyPrompt() } }} />
            </label>
            <button type="button" aria-label={text.applyPrompt} onClick={applyPrompt}>{text.applyPrompt}</button>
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
          <textarea aria-label={text.htmlSource} spellCheck={false} value={source.html} onChange={(event) => handleFileChange(event, 'html')} />
        </label>
        <label>
          <span>{text.cssSource}</span>
          <textarea aria-label={text.cssSource} spellCheck={false} value={source.css} onChange={(event) => handleFileChange(event, 'css')} />
        </label>
      </div>
    </section>
  )
}
