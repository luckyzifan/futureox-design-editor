import { useEffect, useRef, useState } from 'react'
import type { Editor } from '../engine'
import { createEditorDesignAutomation } from '../automation'
import { modalKeyDown } from '../modal-keyboard'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import { loadPluginFromFileList, loadPluginFromAddress } from './loader'
import { PluginHost, type PluginBundle } from './host'

interface LogEntry { level: 'info' | 'warn' | 'error'; message: string; at: number }
const MAX_LOGS = 300

/** 插件容器对话框：加载（本地 zip / 目录 / GitHub）→ 运行 → 观察日志与插件 UI。
 *
 * 插件以当前文档的共享 automation 权限运行（与 AI/MCP 同一提交边界）；
 * main 代码与 UI 分别运行在两个 sandbox iframe 中，与编辑器源隔离。
 */
export function PluginDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const { locale, tr } = useProfessionalDialogText()
  const [bundle, setBundle] = useState<PluginBundle | null>(null)
  const [originInput, setOriginInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [uiSpec, setUiSpec] = useState<{ width: number; height: number; visible: boolean } | null>(null)
  const hostRef = useRef<PluginHost | null>(null)
  const uiAreaRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => () => { hostRef.current?.dispose(); hostRef.current = null }, [])

  const appendLog = (level: LogEntry['level'], message: string) =>
    setLogs(previous => [...previous.slice(-(MAX_LOGS - 1)), { level, message, at: Date.now() }])

  const stop = () => {
    hostRef.current?.dispose()
    hostRef.current = null
    setRunning(false)
    setUiSpec(null)
  }

  async function loadFromInput(kind: 'github' | 'zip' | 'folder', files?: FileList | null) {
    setError('')
    setLoading(true)
    try {
      let next: PluginBundle
      if (kind === 'github') next = await loadPluginFromAddress(originInput)
      else if (kind === 'zip' && files?.[0]) {
        const bytes = new Uint8Array(await files[0].arrayBuffer())
        next = await import('./loader').then(module => module.loadPluginFromZipBytes(bytes, files[0].name))
      } else if (files) next = await loadPluginFromFileList(files, 'local-folder')
      else throw new Error(tr('未选择文件'))
      stop()
      setBundle(next)
      setLogs([])
      appendLog('info', locale === 'en'
        ? `Loaded plugin “${next.manifest.name}” (manifest v${next.manifest.manifestVersion}${next.manifest.version ? ` · ${next.manifest.version}` : ''}) from ${next.origin}`
        : `已载入插件「${next.manifest.name}」（manifest v${next.manifest.manifestVersion}${next.manifest.version ? ` · ${next.manifest.version}` : ''}）来源：${next.origin}`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setLoading(false)
    }
  }

  function run() {
    if (!bundle || !uiAreaRef.current) return
    setError('')
    stop()
    const api = createEditorDesignAutomation(editor)
    try {
      const host = new PluginHost(bundle, {
        editor,
        api,
        container: uiAreaRef.current!,
        events: {
          onLog: (level, message) => appendLog(level, message),
          onUi: update => {
            setUiSpec(previous => ({
              width: update.width ?? previous?.width ?? 300,
              height: update.height ?? previous?.height ?? 200,
              visible: update.visible ?? previous?.visible ?? true,
            }))
            const frame = host.uiFrameElement
            if (frame) {
              if (update.width) frame.style.width = `${update.width}px`
              if (update.height) frame.style.height = `${update.height}px`
              if (update.visible !== undefined) frame.style.display = update.visible ? 'block' : 'none'
            }
          },
          onNotify: message => editor.notify(message),
          onClose: message => { if (message) editor.notify(message) },
        },
      })
      hostRef.current = host
      setRunning(true)
      appendLog('info', locale === 'en'
        ? `Plugin “${bundle.manifest.name}” is running. Actions are committed through the shared editing API.`
        : `插件「${bundle.manifest.name}」已启动；操作通过共享编辑 API 提交。`)
    } catch (failure) {
      api.dispose()
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) { stop(); onClose() } }}>
    <section className="remote-modal dialog-structured" role="dialog" aria-modal="true" aria-label={tr('插件容器')}
      style={{ width: 'min(580px, 95vw)', maxHeight: 'min(680px, 90vh)' }}
      onKeyDown={event => modalKeyDown(event, () => { stop(); onClose() })}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2>{tr('插件容器')}</h2>
          {running && <span className="dialog-badge is-active" role="status">{tr('运行中')}</span>}
        </div>
        <button autoFocus type="button" className="dialog-close-btn" aria-label={tr('关闭插件面板')} onClick={() => { stop(); onClose() }}>×</button>
      </header>
      <div className="dialog-body">
        {error && <p role="alert">{error}</p>}
        <fieldset className="dialog-card" disabled={loading}>
          <legend>{tr('加载插件')}</legend>
          <div className="dialog-row">
            <input style={{ flex: 1, minWidth: 0 }} value={originInput} onChange={event => setOriginInput(event.target.value)}
              placeholder={tr('GitHub 仓库地址或 .zip 直链')} aria-label={tr('插件仓库地址')} />
            <button type="button" className="dialog-btn" onClick={() => void loadFromInput('github')}>{tr('从 GitHub 载入')}</button>
          </div>
          <div className="dialog-grid-2">
            <label className="dialog-field"><span>{tr('插件压缩包 (.zip)')}</span><input type="file" accept=".zip" disabled={loading} onChange={event => { void loadFromInput('zip', event.currentTarget.files); event.currentTarget.value = '' }} /></label>
            <label className="dialog-field"><span>{tr('插件目录')}</span><input type="file" disabled={loading}
              {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
              multiple onChange={event => { void loadFromInput('folder', event.currentTarget.files); event.currentTarget.value = '' }} /></label>
          </div>
        </fieldset>
        {bundle && <fieldset className="dialog-card">
          <legend>{bundle.manifest.name}{bundle.manifest.version ? ` · ${bundle.manifest.version}` : ''}</legend>
          <div className="dialog-row">
            <span className="dialog-status-note">manifest v{bundle.manifest.manifestVersion} · {bundle.manifest.ui ? tr('带界面') : tr('无界面')}</span>
            {!running ? <button type="button" className="dialog-btn primary" onClick={run}>{tr('运行插件')}</button> : <button type="button" className="dialog-btn" onClick={stop}>{tr('停止插件')}</button>}
          </div>
          <div ref={uiAreaRef} style={{ marginTop: 6, display: running && uiSpec ? 'block' : 'none' }} aria-label={tr('插件界面区域')} />
        </fieldset>}
        <details className="dialog-details" open={logs.length > 0}>
          <summary>{tr(`插件日志 (${logs.length})`)}</summary>
          <div className="dialog-details-body">
            {logs.length === 0 ? <p role="status">{tr('暂无日志')}</p> : <div style={{ maxHeight: 160, overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11 }}>
              {logs.map((entry, index) => <p key={index} style={{
                margin: 0, whiteSpace: 'pre-wrap',
                color: entry.level === 'error' ? '#b91c1c' : entry.level === 'warn' ? '#92400e' : 'inherit',
              }}>{new Date(entry.at).toLocaleTimeString()} [{entry.level}] {entry.message}</p>)}
            </div>}
          </div>
        </details>
      </div>
    </section>
  </div>
}
