import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { History, RefreshCw, Search, Trash2 } from 'lucide-react'
import { FileMark } from './chrome-icons'
import type { DesktopSession } from './desktop-session'
import type { WorkspaceDocument } from './desktop'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { formatLocalTimestamp, libraryHistoryTitle, libraryVersionLine, useProfessionalDialogText } from './professional-dialog-messages'

const PAGE_SIZE = 50

type LibraryCursor = { updatedAt: number; id: string }
type TrashConfirm = { kind: 'empty' } | { kind: 'purge'; document: WorkspaceDocument }

export function WorkspaceLibrary({ session, onClose }: { session: DesktopSession; onClose: () => void }) {
  const { locale, tr } = useProfessionalDialogText()
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([])
  const [history, setHistory] = useState<{ document: WorkspaceDocument; revisions: WorkspaceDocument[]; nextBeforeRevision?: number } | null>(null)
  const [query, setQuery] = useState(''), [trash, setTrash] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false), [cursor, setCursor] = useState<LibraryCursor | undefined>(undefined)
  const [confirm, setConfirm] = useState<TrashConfirm | null>(null)
  const backdrop = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null), search = useRef<HTMLInputElement>(null), heading = useId()
  const pointerDismissed = useRef(false)
  const confirmPointerDismissed = useRef(false)
  const confirmDialog = useRef<HTMLElement>(null), confirmCancel = useRef<HTMLButtonElement>(null), confirmTitle = useId(), confirmBody = useId()
  const confirmReturn = useRef<HTMLElement | null>(null)
  const visibleDocuments = documents.filter(d => d.deleted === trash && d.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const canPurge = typeof session.purgeWorkspaceFile === 'function'
  const canEmptyTrash = typeof session.emptyWorkspaceTrash === 'function'
  useModalOwnership(backdrop, search, undefined, !confirm)
  useModalOwnership(confirmDialog, confirmCancel, confirmReturn.current, !!confirm)
  useModalEscape(!busy && !confirm, onClose)
  useModalEscape(!busy && !!confirm, () => setConfirm(null))

  async function readPage(activeTrash = trash, before?: LibraryCursor) {
    const result = await session.listWorkspace(activeTrash, PAGE_SIZE, before, activeTrash)
    if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '读取已取消' : result.message)
    const more = result.hasMore === true
    const next = more && typeof result.nextBeforeUpdatedAt === 'number' && typeof result.nextBeforeId === 'string'
      ? { updatedAt: result.nextBeforeUpdatedAt, id: result.nextBeforeId }
      : undefined
    if (more && !next) throw new Error('本地文档列表分页游标无效')
    return { documents: result.documents, hasMore: more, cursor: next }
  }

  useEffect(() => {
    let alive = true
    setDocuments([]); setHasMore(false); setCursor(undefined); setHistory(null); setError('')
    session.listWorkspace(trash, PAGE_SIZE, undefined, trash).then(r => {
      if (!alive) return
      if (r.status === 'ok') {
        const more = r.hasMore === true
        const next = more && typeof r.nextBeforeUpdatedAt === 'number' && typeof r.nextBeforeId === 'string'
          ? { updatedAt: r.nextBeforeUpdatedAt, id: r.nextBeforeId }
          : undefined
        if (more && !next) { setError('本地文档列表分页游标无效'); return }
        setDocuments(r.documents); setHasMore(more); setCursor(next)
      } else if (r.status !== 'cancelled') setError(r.message)
    }).catch(e => { if (alive) setError(String(e)) })
    return () => { alive = false }
  }, [session, trash])

  async function action(work: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError('')
    try { await work() } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }

  async function refreshCurrent() {
    const page = await readPage()
    setDocuments(page.documents); setHasMore(page.hasMore); setCursor(page.cursor)
  }

  async function loadMore() {
    if (!cursor || !hasMore) return
    const page = await readPage(trash, cursor)
    setDocuments(previous => {
      const seen = new Set(previous.map(item => item.id))
      return [...previous, ...page.documents.filter(item => !seen.has(item.id))]
    })
    setHasMore(page.hasMore); setCursor(page.cursor)
  }

  const confirmTitleText = tr('确认永久删除')
  const confirmBodyText = confirm?.kind === 'empty'
    ? tr('永久删除回收站中的全部设计？此操作无法撤销。')
    : tr('永久删除该设计及其历史记录？此操作无法撤销。')

  const modal = <div ref={backdrop} className="modal-backdrop"
    onPointerDown={e => {
      e.stopPropagation()
      dismissModalBackdrop(e, onClose, pointerDismissed, busy || !!confirm)
    }}
    onClick={e => dismissModalBackdrop(e, onClose, pointerDismissed, busy || !!confirm)}>
    <section ref={panel} className="remote-modal dialog-structured workspace-library" role="dialog" aria-modal="true" aria-labelledby={heading} aria-busy={busy}
      tabIndex={-1} onKeyDown={event => modalKeyDown(event, () => { if (!busy && !confirm) onClose() })}>
      <header className="dialog-header">
        <div className="dialog-header-title">
          <h2 id={heading}>{tr('本机文档库')}</h2>
          <span className="dialog-badge">{visibleDocuments.length}</span>
        </div>
        <button type="button" className="dialog-close-btn" aria-label={tr('关闭本机文档库')} disabled={busy} onClick={onClose}>×</button>
      </header>
      <div className="dialog-body">
        <div className="dialog-toolbar">
          <label className="library-search"><Search size={14} aria-hidden="true" /><input ref={search} disabled={busy} aria-label={tr('搜索本机设计')} placeholder={tr('搜索设计名称')} value={query} onChange={e => setQuery(e.target.value)} /></label>
          <button type="button" className="secondary" aria-pressed={trash} disabled={busy} onClick={() => {
            setDocuments([]); setHasMore(false); setCursor(undefined); setHistory(null); setError('')
            setTrash(v => !v)
          }}><Trash2 size={14} aria-hidden="true" />{trash ? tr('全部设计') : tr('回收站')}</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void action(refreshCurrent)}><RefreshCw size={14} aria-hidden="true" />{tr('刷新')}</button>
          {trash && <button type="button" className="danger" data-destructive="true" data-testid="library-empty-trash" disabled={busy || !documents.length || !canEmptyTrash} onClick={event => {
            confirmReturn.current = event.currentTarget
            setConfirm({ kind: 'empty' })
          }}><Trash2 size={14} aria-hidden="true" />{tr('清空回收站')}</button>}
        </div>
        {error && <p role="alert">{tr(error)}</p>}
        <div className="library-section-heading" style={{ padding: '2px 0' }}>
          <strong>{trash ? tr('回收站') : tr('最近的设计')}</strong>
          <span>{busy ? tr('正在处理…') : tr('设计与历史版本保存在本机，断网也可继续编辑。')}</span>
        </div>
        <div className={visibleDocuments.length ? 'dialog-list remote-list' : 'remote-list'}>
          {visibleDocuments.map(d => <div className="local-file-row" key={d.id}>
            <button type="button" style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10, border: 0, background: 'transparent', cursor: 'pointer' }} disabled={busy || d.deleted} onClick={() => void action(async () => { if (await session.openWorkspace(d.id)) onClose(); else throw new Error(session.status.error || '当前设计已保留') })}>
              <span className="library-file-icon"><FileMark name={d.name} size={20} /></span><span className="library-file-name"><b>{d.name}</b><small>{libraryVersionLine(d.revision, formatLocalTimestamp(d.updatedAt, locale), locale)}</small></span>
            </button>
            {!d.deleted && <button type="button" className="dialog-btn library-row-action" disabled={busy} onClick={() => void action(async () => {
              const r = await session.listRevisions(d.id)
              if (r.status !== 'ok') throw new Error(r.status === 'cancelled' ? '已取消' : r.message)
              setHistory({ document: d, revisions: r.revisions, nextBeforeRevision: r.hasMore ? r.nextBeforeRevision : undefined })
            })}><History size={13} aria-hidden="true" />{tr('历史版本')}</button>}
            <button type="button" className="dialog-btn library-row-action" disabled={busy || d.id === session.activeDocumentId} title={d.id === session.activeDocumentId ? tr('正在编辑的设计') : undefined} onClick={() => void action(async () => {
              const r = await session.trashWorkspace(d, !d.deleted)
              if (r.status !== 'ok') throw new Error(r.status === 'cancelled' ? '已取消' : r.message)
              await refreshCurrent()
            })}>{d.deleted ? tr('恢复') : tr('移入回收站')}</button>
            {d.deleted && canPurge && <button type="button" className="dialog-btn library-row-action danger" data-destructive="true" disabled={busy} onClick={event => {
              confirmReturn.current = event.currentTarget
              setConfirm({ kind: 'purge', document: d })
            }}>{tr('永久删除')}</button>}
          </div>)}
          {!visibleDocuments.length && <div className="library-empty">{query ? <Search size={26} aria-hidden="true" /> : trash ? <Trash2 size={26} aria-hidden="true" /> : <FileMark size={26} kind="fd" />}<strong>{query ? tr('没有匹配的设计') : trash ? tr('回收站为空') : tr('你的设计从这里开始')}</strong><p>{query ? tr('试试其他名称，或清空搜索。') : trash ? tr('移入回收站的设计可以在这里恢复。') : tr('编辑设计后会自动保存到这里。')}</p></div>}
        </div>
        {hasMore && <div className="library-load-more"><button type="button" className="secondary" data-testid="library-load-more" disabled={busy} onClick={() => void action(loadMore)}>{tr('加载更多')}</button></div>}
        {history && !history.document.deleted && <section className="dialog-card library-history" style={{ marginTop: 4 }} aria-label={tr('文档历史版本')}>
          <h3>{libraryHistoryTitle(history.document.name, locale)}</h3>
          <p className="dialog-status-note">{tr('恢复会创建新版本，保留现有历史。')}</p>
          {history.revisions.map(r => <div className="local-file-row" key={r.revision}><span>{libraryVersionLine(r.revision, formatLocalTimestamp(r.updatedAt, locale), locale)}</span>
            <button type="button" className="dialog-btn" disabled={busy || r.revision === history.document.revision} onClick={() => void action(async () => {
              if (await session.restoreWorkspace(history.document.id, r.revision, history.document.revision)) onClose()
              else throw new Error(session.status.error || '当前设计已保留')
            })}>{tr('恢复此版本')}</button></div>)}
          {history.nextBeforeRevision !== undefined && <button type="button" className="dialog-btn" disabled={busy} onClick={() => void action(async () => {
            const r = await session.listRevisions(history.document.id, history.nextBeforeRevision)
            if (r.status !== 'ok') throw new Error(r.status === 'cancelled' ? '已取消' : r.message)
            setHistory({ ...history, revisions: [...history.revisions, ...r.revisions], nextBeforeRevision: r.hasMore ? r.nextBeforeRevision : undefined })
          })}>{tr('加载更早版本')}</button>}
        </section>}
      </div>
    </section>
    {confirm && createPortal(<div className="modal-backdrop" data-library-trash-confirm="true" role="presentation"
      onPointerDown={event => {
        event.stopPropagation()
        dismissModalBackdrop(event, () => setConfirm(null), confirmPointerDismissed, busy)
      }}
      onClick={event => dismissModalBackdrop(event, () => setConfirm(null), confirmPointerDismissed, busy)}>
      <section ref={confirmDialog} className="remote-modal dialog-compact-alert" role="alertdialog" aria-modal="true"
        aria-labelledby={confirmTitle} aria-describedby={confirmBody} tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, () => { if (!busy) setConfirm(null) })}>
        <h2 id={confirmTitle}>{confirmTitleText}</h2>
        <p id={confirmBody}>{confirmBodyText}</p>
        <div className="remote-actions">
          <button ref={confirmCancel} type="button" disabled={busy} onClick={() => setConfirm(null)}>{tr('取消')}</button>
          <button type="button" className="danger" data-testid="library-confirm-purge" disabled={busy} onClick={() => {
            const choice = confirm
            setConfirm(null)
            void action(async () => {
              if (choice.kind === 'empty') {
                const result = await session.emptyWorkspaceTrash()
                if (result.purged < 0) throw new Error('本机文档库响应无效')
                if (history) setHistory(null)
                await refreshCurrent()
                return
              }
              const result = await session.purgeWorkspaceFile(choice.document)
              if (result.status === 'cancelled') return
              if (result.status !== 'ok') throw new Error(result.message)
              if (history?.document.id === choice.document.id) setHistory(null)
              await refreshCurrent()
            })
          }}>{tr('永久删除')}</button>
        </div>
      </section>
    </div>, document.body)}
  </div>
  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal
}
