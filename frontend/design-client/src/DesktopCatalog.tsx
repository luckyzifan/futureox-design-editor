import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { FolderOpen, RefreshCw } from 'lucide-react'
import { FileMark } from './chrome-icons'
import { dismissModalBackdrop, menuOverlayOwnsEscape, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import type { CatalogDirectory, CatalogFile, CatalogProject, DesktopBridge, DesktopResult } from './desktop'
import { useProfessionalDialogText } from './professional-dialog-messages'

type Catalog = { projects: CatalogProject[]; directories: CatalogDirectory[]; files: CatalogFile[] }
const emptyCatalog: Catalog = { projects: [], directories: [], files: [] }
const DEFAULT_CATALOG_ERROR = '本机项目目录操作未能完成，请重试。'
class CatalogUserError extends Error {}
function checked<T>(result: DesktopResult<T>): (T & { status: 'ok' }) | undefined {
  if (result.status === 'cancelled') return undefined
  if (result.status !== 'ok') throw new CatalogUserError(result.message?.trim() || DEFAULT_CATALOG_ERROR)
  return result
}

/** Metadata browsing never grants disk authority or replaces the active document itself. */
export function DesktopCatalog({ bridge, onOpen, onClose, disabled = false, suspended = false }: {
  bridge: DesktopBridge
  onOpen: (request: { directoryHandle: string; fileId: string }) => Promise<boolean>
  onClose: () => void
  disabled?: boolean
  suspended?: boolean
}) {
  const { tr } = useProfessionalDialogText()
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog)
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [scanned, setScanned] = useState<Record<string, string>>({})
  const generation = useRef(0)
  const active = useRef(false)
  const mounted = useRef(false)
  const backdrop = useRef<HTMLDivElement>(null)
  const pointerDismissed = useRef(false)
  const close = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const current = (ticket: number) => mounted.current && generation.current === ticket
  async function run(action: (ticket: number) => Promise<void>) {
    if (active.current || !mounted.current || disabled) return
    active.current = true
    const ticket = ++generation.current
    setBusy(true); setError(''); setNotice('')
    try { await action(ticket) } catch (cause) {
      if (current(ticket)) setError(cause instanceof CatalogUserError ? cause.message : DEFAULT_CATALOG_ERROR)
    } finally {
      if (current(ticket)) { active.current = false; setBusy(false) }
    }
  }
  async function refresh(ticket: number) {
    const result = checked(await bridge.listCatalog())
    if (!result || !current(ticket)) return
    setCatalog(result)
    setScanned({})
    setSelected((id) => result.directories.some((directory) => directory.id === id) ? id : result.directories[0]?.id || '')
  }
  async function scan(directory: CatalogDirectory, ticket: number) {
    if (!directory.directoryHandle || directory.requiresReselection) throw new CatalogUserError('请通过系统对话框重新选择此目录，以恢复本次会话的访问授权。')
    // Even a failed rescan invalidates this panel's previous open eligibility.
    setScanned((old) => { const next = { ...old }; delete next[directory.id]; return next })
    const result = checked(await bridge.scanCatalogDirectory({ directoryHandle: directory.directoryHandle }))
    if (!result || !current(ticket)) return
    if (result.directoryId !== directory.id) throw new CatalogUserError('扫描响应与所选目录不一致，请重新选择目录。')
    setCatalog((old) => ({ ...old, files: [...old.files.filter((file) => file.directoryId !== directory.id), ...result.files] }))
    setScanned((old) => ({ ...old, [directory.id]: directory.directoryHandle! }))
    setNotice(result.truncated ? '目录扫描已达到上限，仅显示部分设计文件。' : `扫描完成：${result.files.length} 个设计文件`)
  }
  const blocked = busy || disabled
  useModalOwnership(backdrop, close, undefined, !suspended)
  useModalEscape(!suspended && !blocked, () => {
    if (!blocked && !menuOverlayOwnsEscape()) onClose()
  })
  useEffect(() => {
    mounted.current = true
    void run(refresh)
    return () => {
      mounted.current = false; generation.current++; active.current = false
    }
  }, [bridge])
  const directory = catalog.directories.find((item) => item.id === selected)
  const authorized = !!directory?.directoryHandle && !directory.requiresReselection
  const canOpen = authorized && scanned[selected] === directory?.directoryHandle
  const files = catalog.files.filter((file) => file.directoryId === selected)
  const modal = <div ref={backdrop} className="modal-backdrop" hidden={suspended} style={suspended ? { display: 'none' } : undefined}
    onPointerDown={e => {
      e.stopPropagation()
      dismissModalBackdrop(e, onClose, pointerDismissed, blocked || suspended)
    }}
    onClick={e => dismissModalBackdrop(e, onClose, pointerDismissed, blocked || suspended)}>
    <section ref={panel} className="remote-modal dialog-structured desktop-catalog"
      role={suspended ? undefined : 'dialog'} aria-modal={suspended ? undefined : 'true'} aria-labelledby="desktop-catalog-title" aria-busy={busy}
      tabIndex={-1} onKeyDown={(event) => modalKeyDown(event, () => { if (!blocked && !suspended && !menuOverlayOwnsEscape()) onClose() })}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2 id="desktop-catalog-title">{tr('本机项目目录')}</h2>
          {directory && <span className={`dialog-badge ${authorized ? 'is-active' : ''}`}>{directory.displayName}</span>}
        </div>
        <button type="button" ref={close} className="dialog-close-btn" disabled={blocked} aria-label={tr('关闭项目目录')} onClick={onClose}>×</button>
      </header>
      <div className="dialog-body">
        <div className="dialog-toolbar">
          <button type="button" className="dialog-btn primary" disabled={blocked} onClick={() => void run(async (ticket) => {
            const result = checked(await bridge.selectCatalogDirectory())
            if (!result || !current(ticket)) return
            await refresh(ticket)
            if (!current(ticket)) return
            setCatalog((old) => ({
              projects: [...old.projects.filter((item) => item.id !== result.project.id), result.project],
              directories: [...old.directories.filter((item) => item.id !== result.directory.id), result.directory],
              files: old.files,
            }))
            setSelected(result.directory.id)
            await scan(result.directory, ticket)
          })}><FolderOpen size={14} aria-hidden="true" />{tr('选择 / 重新授权目录')}</button>
          <button type="button" className="dialog-btn secondary" disabled={blocked} onClick={() => void run(refresh)}><RefreshCw size={13} aria-hidden="true" />{tr('刷新目录索引')}</button>
        </div>
        {error && <p role="alert">{tr(error)} {tr('目录丢失或授权失效时，请重新选择目录。')}</p>}
        {!catalog.directories.length && !busy && <div className="library-empty"><FolderOpen size={26} aria-hidden="true" /><strong>{tr('添加你的项目文件夹')}</strong><p>{tr('从本机文件夹浏览设计文件。首次访问或授权失效时，重新选择文件夹即可。')}</p></div>}
        {!!catalog.directories.length && <label className="dialog-field"><span>{tr('项目 / 目录')}</span><AppSelect
          ariaLabel={tr('项目目录')}
          value={selected}
          disabled={blocked}
          options={catalog.directories.map((item) => ({
            value: item.id,
            label: `${catalog.projects.find((project) => project.id === item.projectId)?.name || tr('本机项目')} / ${item.displayName}`,
          }))}
          onChange={(next) => { setSelected(next); setError(''); setNotice('') }}
        /></label>}
        {directory && <>
          <div className="dialog-row">
            <strong>{tr('设计文件')} ({files.length})</strong>
            <button type="button" className="dialog-btn secondary" disabled={blocked || !authorized} onClick={() => void run((ticket) => scan(directory, ticket))}><RefreshCw size={13} aria-hidden="true" />{tr('扫描设计文件')}</button>
          </div>
          {!authorized && <p className="dialog-status-note" role="status">{tr('此目录需要重新选择授权。保存的目录记录不能直接访问文件。')}</p>}
          {authorized && !canOpen && <p className="dialog-status-note">{tr('请先扫描目录，核实本次会话中可打开的设计文件。')}</p>}
          {!files.length && !busy && <div className="library-empty"><FileMark kind="fd" size={24} /><strong>{tr('暂无已索引的 .fd 文件')}</strong><p>{tr('扫描文件夹以查看其中的设计文件。')}</p></div>}
          {!!files.length && <div className="dialog-list catalog-file-list">
            {files.map((file) => <div className="local-file-row" key={file.id}>
              <button type="button" style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, border: 0, background: 'transparent', cursor: 'pointer' }} disabled={blocked || !canOpen} onClick={() => void run(async (ticket) => {
                const opened = await onOpen({ directoryHandle: directory.directoryHandle!, fileId: file.id })
                if (!current(ticket)) return
                if (opened) onClose()
                else setNotice('未完成打开，请查看底部文件状态。若目录授权已失效，请重新选择目录；文件变动后请重新扫描。')
              })}><FileMark name={file.relativePath} size={16} /><span className="library-file-name">{file.relativePath}</span></button>
              <span className="library-file-size">{Math.ceil(file.size / 1024)} KiB</span>
            </div>)}
          </div>}
        </>}
        {busy && <p className="dialog-status-note" role="status">{tr('正在处理本机目录…')}</p>}
        {notice && <p className="dialog-status-note" role="status">{tr(notice)}</p>}
      </div>
    </section>
  </div>
  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal
}
