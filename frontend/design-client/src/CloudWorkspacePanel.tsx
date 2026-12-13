import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { modalKeyDown } from './modal-keyboard'
import { translateProfessional } from './professional-dialog-messages'
import type { RemoteDocument } from './persistence'
import type { CloudWorkspace, CloudWorkspaceStatus } from './cloud-workspace'

export function CloudWorkspacePanel({ workspace, status, documentId, canSync, locale, onOpen, onSync, onClose, onDisconnect }: {
  workspace: CloudWorkspace
  status: CloudWorkspaceStatus
  documentId: string
  canSync: boolean
  locale: 'zh-CN' | 'en'
  onOpen: (record: RemoteDocument) => Promise<boolean>
  onSync: () => Promise<void>
  onClose: () => void
  onDisconnect?: () => Promise<void>
}) {
  const english = locale === 'en'
  const heading = useId(), panel = useRef<HTMLElement>(null)
  const [files, setFiles] = useState<Omit<RemoteDocument, 'document'>[]>([])
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [lifetime] = useState(() => new AbortController())
  const working = useRef(false)
  const title = english ? 'Server workspace' : '服务器工作区'
  const current = status.documentId === documentId ? status : undefined

  useLayoutEffect(() => {
    const previous = document.activeElement, dialog = panel.current
    ;dialog?.focus()
    return () => {
      if (dialog?.contains(document.activeElement) && previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  useEffect(() => {
    if (status.connected) void action(async () => { setFiles(await workspace.list(lifetime.signal)) })
    return () => lifetime.abort()
  }, [workspace])

  async function action(work: () => Promise<void>) {
    if (working.current || lifetime.signal.aborted) return
    working.current = true; setBusy(true); setError('')
    try { await work() }
    catch (value) { if (!lifetime.signal.aborted) setError(value instanceof Error ? value.message : String(value)) }
    finally { working.current = false; if (!lifetime.signal.aborted) setBusy(false) }
  }

  return <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
    <section ref={panel} className="remote-modal dialog-structured workspace-library" role="dialog" aria-modal="true" aria-labelledby={heading}
      aria-busy={busy} tabIndex={-1} onKeyDown={event => modalKeyDown(event, () => { if (!busy) onClose() })}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2 id={heading}>{title}</h2>
          <span className={`dialog-badge ${status.connected ? 'is-success' : ''}`}>{status.connected ? (english ? 'Connected' : '已连接') : (english ? 'Disconnected' : '未连接')}</span>
        </div>
        <button type="button" className="dialog-close-btn" aria-label={english ? 'Close server workspace' : '关闭服务器工作区'} disabled={busy} onClick={onClose}>×</button>
      </header>
      <div className="dialog-body">
        {status.connected && <>
          <div className="dialog-toolbar">
            <button type="button" className="dialog-btn primary" disabled={busy || !canSync} onClick={() => void action(onSync)}>{english ? 'Sync current design' : '同步当前设计'}</button>
            <button type="button" className="dialog-btn secondary" disabled={busy} onClick={() => void action(async () => { setFiles(await workspace.list(lifetime.signal)) })}>{english ? 'Refresh' : '刷新'}</button>
            <button type="button" className="dialog-btn secondary" style={{ marginLeft: 'auto' }} disabled={busy} onClick={() => void action(async () => {
              if (onDisconnect) await onDisconnect()
              else workspace.disconnect()
              setFiles([])
            })}>{english ? 'Disconnect' : '断开'}</button>
          </div>
          {current?.phase === 'saving' && <p className="dialog-status-note" role="status">{english ? 'Syncing to server…' : '正在同步到服务器…'}</p>}
          {current?.phase === 'saved' && <p className="dialog-status-note" role="status">{english ? 'Synced to server' : '已同步到服务器'} · r{current.revision}</p>}
          {files.length ? <div className="dialog-list remote-list">
            {files.map(file => <div className="local-file-row" key={file.id}>
              <button type="button" style={{ flex: 1, textAlign: 'left', border: 0, background: 'transparent', fontWeight: 500, cursor: 'pointer' }} disabled={busy} onClick={() => void action(async () => {
                const remote = await workspace.open(file.id, lifetime.signal)
                if (await onOpen(remote)) onClose()
                else throw new Error(english ? 'The current design was kept.' : '当前设计已保留')
              })}>{file.name}</button>
              <span className="dialog-badge">r{file.revision}</span>
            </div>)}
          </div> : <div className="library-empty"><p>{english ? 'No server designs' : '服务器暂无设计'}</p></div>}
        </>}
        {(error || current?.error) && <p role="alert">{translateProfessional(error || current?.error || '', locale)}</p>}
      </div>
    </section>
  </div>
}
