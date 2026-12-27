import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AppSelect } from '../AppSelect'
import { ColorSwatchPicker } from '../ColorInput'
import type { Editor } from '../engine'
import { desktopBridge, type DesktopBridge } from '../desktop'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import {
  codeConnectStoreVersion,
  listCodeConnectMappings,
  loadCodeConnectMappings,
  subscribeCodeConnectStore,
} from '../code-connect'
import { findNodePageId } from './design-changes'
import {
  applyVisualTokenEdits,
  canvasNodeForLocalComponent,
  linkLocalComponentsToCodeConnect,
  localComponentForCanvasNode,
  scanLocalCodebase,
  validateVisualTokenValue,
  type LocalCodeFile,
} from './local-codebase'

type EditableCodeFile = LocalCodeFile & { fileId?: string }

const EDITOR_COPY = {
  'zh-CN': {
    empty: '选择本地代码目录后，这里会显示组件清单、样式令牌和可视化预览；编辑令牌即可生成源码补丁。',
    components: '本地组件',
    tokens: '可视令牌',
    source: '源码预览',
    noComponent: '未检测到组件，显示原始文件预览。',
    preview: '双向预览',
    previewHint: '令牌改动实时更新下方预览与源码；通过 Code Connect 映射可与画布组件互相定位。',
    canvasLinked: (name: string) => `已通过 Code Connect 关联画布组件：${name}`,
    canvasUnlinked: '当前组件尚未建立 Code Connect 映射；仍可编辑本地令牌并保存。',
    canvasNodeMissing: '关联的画布图层已不存在。',
    syncFromCanvas: '从画布选区同步',
    locateCanvas: '在画布中定位',
    save: '保存修改回本地文件',
    saving: '保存中…',
    saved: (count: number) => `已保存 ${count} 个本地文件。`,
    saveHostRequired: '当前目录没有写入授权，已改为下载修改后的文件。',
    saveFailed: '保存失败：',
    copy: '复制源码',
    copied: '已复制源码。',
    copyFailed: '复制失败：',
    copyCancelled: '已取消',
    clipboardUnavailable: '当前环境不支持剪贴板写入。',
    dirty: (count: number) => `${count} 个文件有未保存修改`,
    clean: '与已载入源码一致',
    tokenInvalid: '令牌值无效（不能包含 ; { } < > 或 url()）',
    tokenNotFound: '未找到匹配的源码令牌。',
    contentTooLarge: '修改后的源码文件超过 512 KiB 大小上限，已取消本次修改。',
    color: '颜色',
    length: '尺寸',
    font: '字体',
    other: '其他',
    files: (count: number) => `${count} 个文件`,
    truncated: '已按上限截断',
  },
  en: {
    empty: 'Choose a local code folder to inspect components, design tokens, and a visual preview. Edit tokens to produce source patches.',
    components: 'Local components',
    tokens: 'Visual tokens',
    source: 'Source preview',
    noComponent: 'No component detected; showing the raw file preview.',
    preview: 'Bidirectional preview',
    previewHint: 'Token edits update the preview and source live; Code Connect mappings navigate between local components and canvas layers.',
    canvasLinked: (name: string) => `Linked to canvas component through Code Connect: ${name}`,
    canvasUnlinked: 'This component has no Code Connect mapping yet; local token edits still save normally.',
    canvasNodeMissing: 'The linked canvas layer no longer exists.',
    syncFromCanvas: 'Sync canvas selection',
    locateCanvas: 'Locate on canvas',
    save: 'Save changes to local files',
    saving: 'Saving…',
    saved: (count: number) => `Saved ${count} local file${count === 1 ? '' : 's'}.`,
    saveHostRequired: 'This folder has no host write grant; downloading patched files instead.',
    saveFailed: 'Save failed: ',
    copy: 'Copy source',
    copied: 'Source copied.',
    copyFailed: 'Copy failed: ',
    copyCancelled: 'cancelled',
    clipboardUnavailable: 'Clipboard write is unavailable.',
    dirty: (count: number) => `${count} unsaved file${count === 1 ? '' : 's'}`,
    clean: 'Matches loaded source',
    tokenInvalid: 'Token value is invalid (no ; { } < > or url()).',
    tokenNotFound: 'No matching source token was found.',
    contentTooLarge: 'The edited source file exceeds the 512 KiB size limit.',
    color: 'Color',
    length: 'Size',
    font: 'Font',
    other: 'Other',
    files: (count: number) => `${count} files`,
    truncated: 'truncated at limit',
  },
} as const

const noopSubscribe = () => () => {}

function useLiveCanvasNode(editor: Editor | undefined): string {
  const subscribe = editor ? editor.subscribe : noopSubscribe
  const getSnapshot = useCallback(() => editor ? editor.state.selection[0] ?? '' : '', [editor])
  return useSyncExternalStore(subscribe, getSnapshot, () => '')
}

function previewTokenValue(value: string | undefined, fallback: string): string {
  if (!value || !validateVisualTokenValue(value)) return fallback
  return value.trim()
}

function downloadPatchedFile(file: LocalCodeFile) {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const blob = new Blob([file.content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.path.split('/').pop() || 'source.txt'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function LocalCodebaseVisualEditor({
  rootName,
  files,
  baselineFiles,
  hostHandle,
  editor,
  desktop,
  onFilesChange,
  onSaved,
  onNotify,
}: {
  rootName: string
  files: readonly EditableCodeFile[]
  baselineFiles?: readonly LocalCodeFile[]
  hostHandle?: string | null
  editor?: Editor
  desktop?: DesktopBridge | null
  onFilesChange: (files: EditableCodeFile[]) => void
  onSaved?: (savedFiles: readonly EditableCodeFile[]) => void
  onNotify?: (tone: 'status' | 'error', text: string) => void
}) {
  const [selectedComponentKey, setSelectedComponentKey] = useState('')
  const [selectedToken, setSelectedToken] = useState('')
  const [tokenDraft, setTokenDraft] = useState('')
  const [tokenError, setTokenError] = useState('')
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const [savedBaselineOverrides, setSavedBaselineOverrides] = useState<ReadonlyMap<string, string>>(() => new Map())
  useEffect(() => {
    setSavedBaselineOverrides(new Map())
  }, [baselineFiles, rootName])
  const { locale } = useProfessionalDialogText()
  const copy = EDITOR_COPY[locale]
  const bridge = desktop ?? desktopBridge()
  const storeVersion = useSyncExternalStore(subscribeCodeConnectStore, codeConnectStoreVersion, () => 0)
  const liveCanvasNodeId = useLiveCanvasNode(editor)
  const manifest = useMemo(() => scanLocalCodebase(files, { rootName }), [files, rootName])
  const mappings = useMemo(() => {
    void storeVersion
    return editor ? listCodeConnectMappings(editor.state.doc.id) : []
  }, [editor, storeVersion])
  useEffect(() => {
    if (!editor) return
    void loadCodeConnectMappings(editor.state.doc.id).catch(() => undefined)
  }, [editor])
  const links = useMemo(() => linkLocalComponentsToCodeConnect(manifest, mappings), [manifest, mappings])
  const selectedComponent = manifest.components.find(component => `${component.path}:${component.name}` === selectedComponentKey) ?? manifest.components[0]
  useEffect(() => {
    const linked = localComponentForCanvasNode(manifest, links, liveCanvasNodeId)
    if (linked) setSelectedComponentKey(`${linked.path}:${linked.name}`)
  }, [liveCanvasNodeId, links, manifest])
  const palette = useMemo(() => ({
    colors: manifest.tokens.filter(token => token.kind === 'color'),
    lengths: manifest.tokens.filter(token => token.kind === 'length'),
    fonts: manifest.tokens.filter(token => token.kind === 'font'),
    other: manifest.tokens.filter(token => token.kind === 'other'),
  }), [manifest.tokens])
  const activeToken = manifest.tokens.find(token => token.name === selectedToken) ?? palette.colors[0] ?? palette.lengths[0] ?? manifest.tokens[0]
  useEffect(() => {
    if (activeToken) {
      setSelectedToken(activeToken.name)
      setTokenDraft(activeToken.value)
      setTokenError('')
    }
  }, [activeToken?.name, activeToken?.value])
  const selectedFile = selectedComponent
    ? files.find(file => file.path === selectedComponent.path)
    : files[0]
  const linkedCanvasNode = canvasNodeForLocalComponent(links, selectedComponent)
  const linkedCanvasName = linkedCanvasNode && editor ? editor.state.doc.nodes[linkedCanvasNode]?.name || linkedCanvasNode : ''
  const baselineByPath = useMemo(() => {
    const map = new Map((baselineFiles ?? files).map(file => [file.path, file.content]))
    for (const [path, content] of savedBaselineOverrides) map.set(path, content)
    return map
  }, [baselineFiles, files, savedBaselineOverrides])
  const dirtyFiles = files.filter(file => baselineByPath.get(file.path) !== file.content)

  const commitToken = (nextValue: string) => {
    setTokenDraft(nextValue)
    if (!activeToken) return
    if (!validateVisualTokenValue(nextValue)) {
      setTokenError(copy.tokenInvalid)
      return
    }
    const result = applyVisualTokenEdits(files, [{ kind: 'token', tokenName: activeToken.name, value: nextValue }])
    if (!result.ok) {
      setTokenError(
        result.code === 'token_not_found'
          ? copy.tokenNotFound
          : result.code === 'content_too_large'
            ? copy.contentTooLarge
            : copy.tokenInvalid,
      )
      return
    }
    const byPath = new Map(result.files.map(file => [file.path, file]))
    onFilesChange(files.map(file => byPath.get(file.path) ?? file))
    setTokenError('')
  }

  const syncFromCanvas = () => {
    if (!editor) return
    const selectedNodeId = liveCanvasNodeId
    const linked = localComponentForCanvasNode(manifest, links, selectedNodeId)
    if (linked) {
      setSelectedComponentKey(`${linked.path}:${linked.name}`)
      setStatus(copy.canvasLinked(editor.state.doc.nodes[selectedNodeId ?? '']?.name || selectedNodeId || ''))
    } else {
      setStatus(copy.canvasUnlinked)
    }
  }

  const locateOnCanvas = () => {
    if (!editor || !linkedCanvasNode) return
    const target = editor.state.doc.nodes[linkedCanvasNode]
    if (!target) {
      setStatus(copy.canvasNodeMissing)
      return
    }
    const pageId = findNodePageId(editor, linkedCanvasNode)
    if (pageId && editor.state.page !== pageId && editor.state.doc.pages.some(page => page.id === pageId)) {
      editor.switchPage(pageId)
    }
    editor.select([linkedCanvasNode])
    if (typeof editor.requestReveal === 'function') editor.requestReveal([linkedCanvasNode])
    setStatus(copy.canvasLinked(target.name || linkedCanvasNode))
  }

  const saveEdits = async () => {
    if (savingRef.current || !dirtyFiles.length) return
    if (hostHandle && bridge?.localCodebase) {
      savingRef.current = true
      setSaving(true)
      try {
        const written: EditableCodeFile[] = []
        for (const file of dirtyFiles) {
          if (!file.fileId) continue
          const result = await bridge.localCodebase.write({ handle: hostHandle, fileId: file.fileId, content: file.content })
          if (result.status !== 'ok') {
            if (written.length > 0) {
              if (mountedRef.current) {
                setSavedBaselineOverrides(prev => {
                  const next = new Map(prev)
                  for (const item of written) next.set(item.path, item.content)
                  return next
                })
              }
              onSaved?.(written)
            }
            const message = result.status === 'error' ? result.message : 'cancelled'
            if (mountedRef.current) setStatus(copy.saveFailed + message)
            onNotify?.('error', message)
            return
          }
          written.push(file)
        }
        if (written.length > 0) {
          if (mountedRef.current) {
            setSavedBaselineOverrides(prev => {
              const next = new Map(prev)
              for (const item of written) next.set(item.path, item.content)
              return next
            })
          }
          onSaved?.(written)
        }
        if (mountedRef.current) setStatus(copy.saved(written.length))
        onNotify?.('status', copy.saved(written.length))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (mountedRef.current) setStatus(copy.saveFailed + message)
        onNotify?.('error', message)
      } finally {
        savingRef.current = false
        if (mountedRef.current) setSaving(false)
      }
      return
    }
    for (const file of dirtyFiles) downloadPatchedFile(file)
    setStatus(copy.saveHostRequired)
    onNotify?.('status', copy.saveHostRequired)
  }

  const copySource = async () => {
    if (!selectedFile) return
    try {
      const clipboard = bridge?.clipboard
      if (clipboard) {
        const result = await clipboard.write({ text: selectedFile.content })
        if (!mountedRef.current) return
        if (result.status !== 'ok') {
          const message = result.status === 'error' ? result.message : copy.copyCancelled
          setStatus(copy.copyFailed + message)
          onNotify?.('error', message)
          return
        }
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(selectedFile.content)
        if (!mountedRef.current) return
      } else {
        setStatus(copy.copyFailed + copy.clipboardUnavailable)
        onNotify?.('error', copy.clipboardUnavailable)
        return
      }
      setStatus(copy.copied)
    } catch (error) {
      if (!mountedRef.current) return
      const message = error instanceof Error ? error.message : String(error)
      setStatus(copy.copyFailed + message)
      onNotify?.('error', message)
    }
  }

  if (!files.length) {
    return <p className="nomi-empty-note" data-testid="local-codebase-empty">{copy.empty}</p>
  }

  return (
    <div className="local-codebase-editor" data-testid="local-codebase-editor">
      <div className="local-codebase-summary">
        <strong>{rootName}</strong>
        {manifest.packageName && <span>{manifest.packageName}{manifest.packageVersion ? `@${manifest.packageVersion}` : ''}</span>}
        <span>{copy.files(files.length)}</span>
        {manifest.truncated && <span>{copy.truncated}</span>}
        <span className={dirtyFiles.length ? 'is-dirty' : ''}>{dirtyFiles.length ? copy.dirty(dirtyFiles.length) : copy.clean}</span>
        <div className="local-codebase-actions">
          {editor && <button type="button" className="agent-connection-action" onClick={syncFromCanvas}>{copy.syncFromCanvas}</button>}
          <button type="button" className="agent-connection-action" onClick={() => void copySource()}>{copy.copy}</button>
          <button type="button" className="agent-connection-action" disabled={saving || !dirtyFiles.length} onClick={() => void saveEdits()}>
            {saving ? copy.saving : copy.save}
          </button>
        </div>
      </div>
      {status && <p role="status" className="nomi-muted-small">{status}</p>}
      <div className="local-codebase-grid">
        <section className="local-codebase-panel" aria-label={copy.components}>
          <h4>{copy.components} ({manifest.components.length})</h4>
          {manifest.components.length === 0 && <p className="nomi-empty-note">{copy.noComponent}</p>}
          <ul className="local-codebase-component-list">
            {manifest.components.slice(0, 48).map(component => {
              const key = `${component.path}:${component.name}`
              const active = selectedComponent ? key === `${selectedComponent.path}:${selectedComponent.name}` : false
              return (
                <li key={key}>
                  <button
                    type="button"
                    className={`local-codebase-component${active ? ' is-active' : ''}`}
                    data-testid="local-codebase-component"
                    data-component-name={component.name}
                    onClick={() => setSelectedComponentKey(key)}
                  >
                    <strong>{component.name}</strong>
                    <span>{component.path}</span>
                    {component.props.length > 0 && <span className="nomi-muted-small">{component.props.slice(0, 6).join(', ')}</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
        <section className="local-codebase-panel" aria-label={copy.tokens}>
          <h4>{copy.tokens} ({manifest.tokens.length})</h4>
          {activeToken ? (
            <div className="local-codebase-token-editor">
              <label>
                <span>{activeToken.name}</span>
                <AppSelect<string>
                  ariaLabel={copy.tokens}
                  triggerTestId="local-codebase-token-select"
                  menuTestId="local-codebase-token-menu"
                  value={activeToken.name}
                  options={[
                    ...palette.colors.map(token => ({ value: token.name, label: token.name, group: copy.color })),
                    ...palette.lengths.map(token => ({ value: token.name, label: token.name, group: copy.length })),
                    ...palette.fonts.map(token => ({ value: token.name, label: token.name, group: copy.font })),
                    ...palette.other.map(token => ({ value: token.name, label: token.name, group: copy.other })),
                  ]}
                  onChange={nextName => {
                    const next = manifest.tokens.find(token => token.name === nextName)
                    if (next) {
                      setSelectedToken(next.name)
                      setTokenDraft(next.value)
                      setTokenError('')
                    }
                  }}
                />
              </label>
              <div className="local-codebase-token-value">
                {activeToken.kind === 'color' && /^#[0-9a-fA-F]{6}$/.test(tokenDraft) && (
                  <ColorSwatchPicker
                    label={`${activeToken.name} ${copy.color}`}
                    testId="local-codebase-token-color"
                    value={tokenDraft}
                    commitPending={false}
                    onChange={commitToken}
                  />
                )}
                <input
                  aria-label={`${activeToken.name} value`}
                  data-testid="local-codebase-token-value"
                  value={tokenDraft}
                  onChange={event => commitToken(event.target.value)}
                />
              </div>
              {tokenError && <p role="alert" className="design-agent-failure">{tokenError}</p>}
              <div className="local-codebase-preview" data-testid="local-codebase-preview">
                <div
                  className="local-codebase-preview-card"
                  style={{
                    background: previewTokenValue(palette.colors[0]?.value, '#ffffff'),
                    color: previewTokenValue(palette.colors[1]?.value, '#111111'),
                    borderRadius: previewTokenValue(palette.lengths.find(token => /radius/.test(token.name))?.value, '12px'),
                    padding: previewTokenValue(palette.lengths.find(token => /padding|space/.test(token.name))?.value, '16px'),
                    fontFamily: previewTokenValue(palette.fonts[0]?.value, 'system-ui, sans-serif'),
                  }}
                >
                  <strong>{selectedComponent?.name || rootName}</strong>
                  <span>{copy.previewHint}</span>
                </div>
              </div>
              <div className="local-codebase-preview-nav">
                <span className="nomi-muted-small">{linkedCanvasName ? copy.canvasLinked(linkedCanvasName) : copy.canvasUnlinked}</span>
                {editor && linkedCanvasNode && (
                  <button type="button" className="agent-connection-action" onClick={locateOnCanvas}>{copy.locateCanvas}</button>
                )}
              </div>
            </div>
          ) : (
            <p className="nomi-empty-note">{copy.previewHint}</p>
          )}
        </section>
        <section className="local-codebase-panel" aria-label={copy.source}>
          <h4>{copy.source}{selectedComponent ? ` · ${selectedComponent.name}` : ''}</h4>
          <pre className="local-codebase-source" data-testid="local-codebase-source">{selectedFile?.content ?? ''}</pre>
        </section>
      </div>
    </div>
  )
}
