import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MoreHorizontal, Plus, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { AppSelect } from './AppSelect'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { confirmRestoreBody, diffHeading, formatLocalTimestamp, historyStorageIntro, historyVersionLine, previewPageLabel, readOnlyPreviewTitle, revisionActionLabel, translateChangeKind, translateDiffField, translateGeneratedDiffValue, useProfessionalDialogText } from './professional-dialog-messages'
import type { DesignDocument } from './model'
import type { DesktopSession } from './desktop-session'
import { createDocumentHistory, type HistoryEntry } from './document-history'
import { diffDocuments, diffSelectedNodes, changeLabels, type DocumentChange } from './document-diff'
import { scene } from './geometry'
import { userPages } from './fig-document'
import { renderHistoryPixelDiff, type PixelDiffSummary } from './history-pixel-diff'
import { KernelSurface } from './kernel/Surface'
import { useInterfacePreferences } from './interface-preference'
import { resourceLimits } from './resource-budget'
import { AiCheckpointHistoryList } from './design-ai/AiCheckpointViews'
import type { AiCheckpoint } from './design-ai/ai-checkpoints'

const DIFF_PAGE_SIZE = 200

type DiffState = {
  from: number
  to: number
  changes: DocumentChange[]
} & ({ selected: true } | { selected: false; fromDoc: DesignDocument; toDoc: DesignDocument })

/**
 * The local revision history panel. The list, named milestones, arbitrary
 * 2-version diff (attribute + visual side-by-side / overlay), branch copy,
 * read-only snapshot preview, and restore all go through the single
 * document-history API (desktop SQLite or browser IndexedDB).
 */
export function DocumentHistoryDialog({
  session,
  documentId,
  documentName,
  currentDocument,
  selection = [],
  unsaved,
  initialCreateMilestone = false,
  initialCompare = false,
  readOnly: readOnlyProp,
  onLocalAdopt,
  onOpenCopy,
  beforeLocalRestore,
  onRollbackAiCheckpoint,
  onClose,
}: {
  session?: DesktopSession | null
  documentId: string
  documentName: string
  currentDocument?: DesignDocument
  selection?: readonly string[]
  unsaved: boolean
  initialCreateMilestone?: boolean
  initialCompare?: boolean
  readOnly?: boolean
  beforeLocalRestore?: () => (() => boolean)
  onRollbackAiCheckpoint?: (checkpoint: AiCheckpoint) => boolean | { ok: boolean; error?: string } | Promise<boolean | { ok: boolean; error?: string }>
  onLocalAdopt: (record: { document: DesignDocument; revision: number }) => Promise<boolean> | boolean
  onOpenCopy?: (record: { document: DesignDocument; revision: number; updatedAt: number }) => Promise<boolean> | boolean
  onClose: () => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const tx = (zh: string, enText: string) => (en ? enText : zh)
  const history = useMemo(() => createDocumentHistory(session), [session])
  const desktop = history.route === 'desktop'
  const readOnly = readOnlyProp === true || (desktop && (
    session?.status?.fileReadonly === true
    || session?.status?.workspaceObserver === true
    || session?.isReadOnlyDocument?.(documentId) === true
  ))
  const [page, setPage] = useState<{
    entries: HistoryEntry[]
    hasMore: boolean
    nextBeforeRevision?: number
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const documentIdRef = useRef(documentId)
  documentIdRef.current = documentId
  const prevDocumentIdRef = useRef(documentId)
  const initialCreateMilestoneRef = useRef(Boolean(initialCreateMilestone))
  initialCreateMilestoneRef.current = Boolean(initialCreateMilestone)
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const headRevisionRef = useRef<number | undefined>(undefined)
  const [headRevision, setHeadRevision] = useState<number | undefined>(undefined)
  const [diff, setDiff] = useState<DiffState | null>(null)
  const [diffView, setDiffView] = useState<'list' | 'side-by-side' | 'overlay' | 'pixel'>('list')
  const [diffPage, setDiffPage] = useState(0)
  const [overlaySplit, setOverlaySplit] = useState(50)
  const [compareFrom, setCompareFrom] = useState<number | ''>('')
  const [compareTo, setCompareTo] = useState<number | ''>('')
  const [milestonesOnly, setMilestonesOnly] = useState(false)
  const [creatingMilestone, setCreatingMilestone] = useState(Boolean(initialCreateMilestone) && !readOnly)
  const initialCompareRef = useRef(Boolean(initialCompare))
  const [milestoneTitle, setMilestoneTitle] = useState('')
  const [milestoneNote, setMilestoneNote] = useState('')
  const [editingRevision, setEditingRevision] = useState<number | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editNote, setEditNote] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ document: DesignDocument; revision: number } | null>(null)
  const [pending, setPending] = useState<{ revision: number; documentId: string; head: number } | null>(null)
  const confirmation = useRef<HTMLDivElement>(null)
  const descriptionId = useId()
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const pendingCancelButton = useRef<HTMLButtonElement>(null)
  const dismiss = () => {
    if (busyRef.current) return
    if (pending !== null) {
      setPending(null)
      return
    }
    onClose()
  }
  const cancelInlineForm = () => {
    if (busyRef.current || pending !== null) return false
    if (creatingMilestone) {
      setCreatingMilestone(false)
      return true
    }
    if (editingRevision !== null) {
      setEditingRevision(null)
      return true
    }
    return false
  }
  const figmaDock = uiMode === 'figma'
  useModalOwnership(backdrop, closeButton, undefined, !figmaDock)
  useLayoutEffect(() => {
    if (!figmaDock) return
    const active = typeof document !== 'undefined' ? document.activeElement : null
    const opener = active instanceof HTMLElement && active !== document.body ? active : null
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      if (opener?.isConnected && opener !== document.body && !opener.closest('[inert]')) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [figmaDock])
  useModalOwnership(confirmation, pendingCancelButton, undefined, pending !== null)
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss
  const cancelInlineFormRef = useRef(cancelInlineForm)
  cancelInlineFormRef.current = cancelInlineForm
  useEffect(() => {
    if (initialCreateMilestone && !readOnly) setCreatingMilestone(true)
  }, [initialCreateMilestone, readOnly])
  useEffect(() => {
    if (!readOnly) return
    setCreatingMilestone(false)
    setEditingRevision(null)
    setPending(null)
  }, [readOnly])
  const prevCreatingRef = useRef(creatingMilestone)
  const prevEditingRef = useRef(editingRevision)
  useEffect(() => {
    const formClosed = (prevCreatingRef.current && !creatingMilestone)
      || (prevEditingRef.current !== null && editingRevision === null)
    prevCreatingRef.current = creatingMilestone
    prevEditingRef.current = editingRevision
    if (formClosed && backdrop.current && !backdrop.current.contains(document.activeElement)) {
      closeButton.current?.focus({ preventScroll: true })
    }
  }, [creatingMilestone, editingRevision])
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (preview) return
      if (document.querySelector('.app-select-menu, .menu-select-menu')) return
      event.preventDefault()
      if (!cancelInlineFormRef.current()) dismissRef.current()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [preview])
  const visibleEntries = useMemo(
    () => (page?.entries ?? []).filter(entry => !milestonesOnly || Boolean(entry.isMilestone || entry.milestoneTitle)),
    [page, milestonesOnly],
  )
  const previousByRevision = useMemo(() => {
    const previous = new Map<number, HistoryEntry>()
    for (let index = 0; index < visibleEntries.length - 1; index++)
      previous.set(visibleEntries[index].revision, visibleEntries[index + 1])
    return previous
  }, [visibleEntries])
  const compareOptions = useMemo(
    () => visibleEntries.map(entry => ({
      value: String(entry.revision),
      label: `r${entry.revision}${entry.milestoneTitle ? ` · ${entry.milestoneTitle}` : ''}`,
    })),
    [visibleEntries],
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function guarded(work: () => Promise<void>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      if (mountedRef.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }
  function selectedCompareEntries(result: { entries: HistoryEntry[] }) {
    return result.entries.filter(entry => !milestonesOnly || Boolean(entry.isMilestone || entry.milestoneTitle))
  }
  function syncCompareDefaults(entries: HistoryEntry[]) {
    if (entries.length >= 2) {
      setCompareTo(entries[0].revision)
      setCompareFrom(entries[1].revision)
    } else if (entries.length === 1) {
      setCompareTo(entries[0].revision)
      setCompareFrom('')
    } else {
      setCompareTo('')
      setCompareFrom('')
    }
  }
  function listHistory(beforeRevision?: number) {
    return milestonesOnly
      ? history.list(documentId, beforeRevision, true)
      : beforeRevision === undefined
        ? history.list(documentId)
        : history.list(documentId, beforeRevision)
  }
  function updateHeadRevision(revision: number | undefined) {
    headRevisionRef.current = revision
    setHeadRevision(revision)
  }
  async function loadHistoryPage(beforeRevision?: number) {
    if (!milestonesOnly) {
      const result = await listHistory(beforeRevision)
      return { result, headLoaded: beforeRevision === undefined, head: result.entries[0]?.revision }
    }
    const [result, headPage] = await Promise.all([
      listHistory(beforeRevision),
      beforeRevision === undefined ? history.list(documentId) : Promise.resolve(null),
    ])
    return { result, headLoaded: headPage !== null, head: headPage?.entries[0]?.revision }
  }
  async function reloadList() {
    const { result, headLoaded, head } = await loadHistoryPage()
    if (headLoaded) updateHeadRevision(head)
    setPage(result)
    syncCompareDefaults(selectedCompareEntries(result))
  }
  useEffect(() => {
    if (prevDocumentIdRef.current === documentId) return
    prevDocumentIdRef.current = documentId
    setPage(null)
    updateHeadRevision(undefined)
    setDiff(null)
    setDiffView('list')
    setDiffPage(0)
    setCompareFrom('')
    setCompareTo('')
    setPreview(null)
    setPending(null)
    setEditingRevision(null)
    setEditTitle('')
    setEditNote('')
    setCreatingMilestone(initialCreateMilestoneRef.current && !readOnlyRef.current)
    setMilestoneTitle('')
    setMilestoneNote('')
    setError('')
    setNotice('')
  }, [documentId])
  useEffect(() => {
    let alive = true
    loadHistoryPage()
      .then(({ result, headLoaded, head }) => {
        if (!alive) return
        if (headLoaded) updateHeadRevision(head)
        setPage(result)
        setDiffPage(0)
        syncCompareDefaults(selectedCompareEntries(result))
        if (initialCompareRef.current) {
          initialCompareRef.current = false
          const entries = selectedCompareEntries(result)
          if (entries.length >= 2) {
            void guarded(() => compareRevisions(entries[1].revision, entries[0].revision))
          } else {
            setNotice(tx('至少需要两个已保存版本才能比较更改。', 'At least two saved versions are needed to compare changes.'))
          }
        }
      })
      .catch((e) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
    }
  }, [documentId, history, milestonesOnly])

  async function compareSelection() {
    if (!history.loadNodes || !activeCompareFrom || !activeCompareTo || activeCompareFrom === activeCompareTo) return
    const requestDocId = documentId
    const fromRev = activeCompareFrom
    const toRev = activeCompareTo
    const ids = [...selection]
    // Sequence reads so a low-memory host only needs one reply reservation.
    const before = await history.loadNodes(requestDocId, fromRev, ids)
    const after = before && await history.loadNodes(requestDocId, toRev, ids)
    if (!mountedRef.current || documentIdRef.current !== requestDocId) return
    if (!before || !after) throw Error(tx('所选图层未同时出现在两个版本中，请使用完整版本对比。', 'Some selected layers are missing from one revision. Compare both revisions in full.'))
    setDiffView('list')
    setDiffPage(0)
    setDiff({ selected: true, from: fromRev, to: toRev, changes: diffSelectedNodes(before, after) })
  }

  async function compareRevisions(fromRev: number, toRev: number) {
    if (fromRev === toRev) throw new Error(tx('请选择两个不同的版本进行比较', 'Choose two different revisions to compare'))
    const requestDocId = documentId
    const before = await history.load(requestDocId, fromRev)
    if (!mountedRef.current || documentIdRef.current !== requestDocId) return
    if (!before) throw new Error('版本已不存在，请刷新列表')
    const after = await history.load(requestDocId, toRev)
    if (!mountedRef.current || documentIdRef.current !== requestDocId) return
    if (!after) throw new Error('版本已不存在，请刷新列表')
    setDiffView('list')
    setDiffPage(0)
    setDiff({
      selected: false,
      from: before.revision,
      to: after.revision,
      fromDoc: before.document,
      toDoc: after.document,
      changes: diffDocuments(before.document, after.document),
    })
    setCompareFrom(before.revision)
    setCompareTo(after.revision)
  }

  async function saveAsCopy(revision: number) {
    if (readOnly) throw new Error(tx('当前文件为只读或已锁定，不能创建副本', 'This file is read-only or locked; a copy cannot be created'))
    if (!history.duplicateRevision) throw new Error(tx('当前存储通道暂不支持从此版本创建副本', 'Branching a copy is unavailable on this storage route'))
    const copyName = `${documentName} (r${revision} ${tx('副本', 'Copy')})`.slice(0, 200)
    const created = await history.duplicateRevision(documentId, revision, copyName)
    setNotice(tx(`已将版本 r${revision} 另存为新设计「${created.document.name}」。`, `Saved revision r${revision} as new design “${created.document.name}”.`))
    if (onOpenCopy) {
      await onOpenCopy(created)
    }
  }

  function requestRestore(revision: number) {
    if (busyRef.current || pending !== null || headRevision === undefined || readOnly) return
    if (revision === headRevision) return
    // The desktop session runs its own leave dialog before restoring; only the
    // browser path needs an in-panel confirmation for unsaved edits.
    if (!desktop && unsaved) {
      setPending({ revision, documentId, head: headRevision })
      return
    }
    void guarded(() => performRestore(revision))
  }
  async function performRestore(revision: number) {
    if (readOnly) throw new Error(tx('当前文件为只读或已锁定，不能恢复历史版本', 'This file is read-only or locked; a version cannot be restored'))
    const isCurrent = !desktop ? beforeLocalRestore?.() : undefined
    const result = await history.restore(documentId, revision, headRevision)
    if (!result) {
      if (desktop && session?.status?.error) throw new Error(session.status.error)
      return
    }
    if (!result.adopted && ((isCurrent && !isCurrent()) || !(await onLocalAdopt(result))))
      throw new Error('历史版本已恢复到本机存储；当前画布已保留，可重新打开查看')
    onClose()
  }

  const canCreateMilestone = Boolean(history.createMilestone && currentDocument)
  const canLabelRevision = Boolean(history.labelRevision)
  const canDuplicateRevision = Boolean(history.duplicateRevision)
  const activeCompareFrom = compareFrom !== '' && visibleEntries.some(entry => entry.revision === compareFrom) ? compareFrom : ''
  const activeCompareTo = compareTo !== '' && visibleEntries.some(entry => entry.revision === compareTo) ? compareTo : ''
  const diffPageCount = diff ? Math.max(1, Math.ceil(diff.changes.length / DIFF_PAGE_SIZE)) : 1
  const currentDiffPage = Math.min(diffPage, diffPageCount - 1)

  const handleRefresh = () =>
    void guarded(async () => {
      await reloadList()
      session?.clearHistoryConflict?.()
      setError('')
      setPreview(null)
      setDiff(null)
      setPending(null)
      setNotice('')
    })

  const handleToggleCreateMilestone = () => {
    if (readOnly) return
    setCreatingMilestone(v => !v)
    setError('')
    setNotice('')
  }

  const closeEntryMenu = (element?: HTMLButtonElement | null) => {
    const details = element?.closest?.('details')
    if (details) details.open = false
  }

  const openEntryPreview = (revision: number) =>
    void guarded(async () => {
      const requestDocId = documentId
      const snapshot = await history.load(requestDocId, revision)
      if (!mountedRef.current || documentIdRef.current !== requestDocId) return
      if (!snapshot) throw new Error(`历史版本 r${revision} 已不存在，请刷新列表`)
      setPreview({ document: snapshot.document, revision })
    })

  const renderEntryActions = (entry: HistoryEntry, previous: HistoryEntry | undefined, isMilestone: boolean, editingThis: boolean) => (
    <div className={figmaDock ? 'history-version-actions history-entry-menu' : 'history-version-actions'}>
      <button
        type="button"
        className="dialog-btn"
        disabled={busy}
        aria-label={revisionActionLabel('预览版本', entry.revision, locale)}
        onClick={event => {
          closeEntryMenu(event?.currentTarget)
          openEntryPreview(entry.revision)
        }}
      >
        {tr('预览')}
      </button>
      <button
        type="button"
        className="dialog-btn"
        disabled={busy || !previous}
        aria-label={revisionActionLabel('比较版本', entry.revision, locale)}
        onClick={event => {
          closeEntryMenu(event?.currentTarget)
          if (previous) void guarded(() => compareRevisions(previous.revision, entry.revision))
        }}
      >
        {tr('与上一版本比较')}
      </button>
      {canLabelRevision && (
        <button
          type="button"
          className="dialog-btn"
          disabled={busy || readOnly}
          title={readOnly ? tx('只读模式下不可修改版本备注', 'Editing version notes is unavailable in read-only mode') : undefined}
          aria-label={tx(`编辑版本 ${entry.revision} 备注`, `Edit note for revision ${entry.revision}`)}
          onClick={event => {
            if (readOnly) return
            closeEntryMenu(event?.currentTarget)
            if (editingThis) {
              setEditingRevision(null)
            } else {
              setEditingRevision(entry.revision)
              setEditTitle(entry.milestoneTitle || entry.summary || '')
              setEditNote(entry.milestoneNote || '')
            }
          }}
        >
          {isMilestone ? tx('编辑备注', 'Edit note') : tx('命名版本', 'Name')}
        </button>
      )}
      {canDuplicateRevision && (
        <button
          type="button"
          className="dialog-btn"
          disabled={busy || readOnly}
          title={readOnly ? tx('只读模式下不可另存副本', 'Saving a copy is unavailable in read-only mode') : undefined}
          aria-label={tx(`从版本 ${entry.revision} 另存为新设计`, `Save revision ${entry.revision} as copy`)}
          onClick={event => {
            if (readOnly) return
            closeEntryMenu(event?.currentTarget)
            void guarded(() => saveAsCopy(entry.revision))
          }}
        >
          {tx('另存为新设计', 'Save as copy')}
        </button>
      )}
      <button
        type="button"
        className="dialog-btn primary"
        disabled={busy || pending !== null || entry.revision === headRevision || readOnly}
        title={entry.revision === headRevision ? tr('已是当前版本') : readOnly ? tx('只读模式下不可恢复历史版本', 'Restoring a version is unavailable in read-only mode') : undefined}
        aria-label={revisionActionLabel('恢复版本', entry.revision, locale)}
        onClick={event => {
          closeEntryMenu(event?.currentTarget)
          requestRestore(entry.revision)
        }}
      >
        {tr('恢复此版本')}
      </button>
    </div>
  )

  return (
    <div
      ref={backdrop}
      className={figmaDock ? 'history-dock-host' : 'modal-backdrop'}
      data-history-dock={figmaDock ? 'figma' : undefined}
      onPointerDown={figmaDock ? undefined : e => { if (e.target === e.currentTarget) dismiss() }}
      onKeyDown={event => modalKeyDown(event, () => { if (!cancelInlineForm()) dismiss() })}
    >
      <section
        className={figmaDock ? 'history-dock-panel dialog-structured' : 'remote-modal dialog-structured workspace-library'}
        data-ui-mode={uiMode}
        data-history-dock={figmaDock ? 'figma' : undefined}
        role="dialog"
        aria-modal={figmaDock ? 'false' : 'true'}
        aria-label={tr('历史版本')}
        tabIndex={-1}
      >
        <header className={figmaDock ? 'dialog-header history-dock-header' : 'dialog-header'}>
          <div className="dialog-header-title">
            <h2>{tr('历史版本')}</h2>
            {figmaDock ? (
              <span className="sr-only" title={documentName}>{documentName}</span>
            ) : (
              <span className="dialog-badge" title={documentName}>
                <span className="dialog-badge-text">{documentName}</span>
              </span>
            )}
          </div>
          {figmaDock ? (
            <div className="history-dock-header-actions">
              <button
                type="button"
                className={milestonesOnly ? 'dialog-icon-btn is-active' : 'dialog-icon-btn'}
                data-testid="history-dock-filter-btn"
                aria-pressed={milestonesOnly}
                aria-label={tx('筛选命名版本', 'Filter named versions')}
                title={tx('仅显示命名版本', 'Named versions only')}
                disabled={busy}
                onClick={() => { setMilestonesOnly(v => !v); setDiff(null) }}
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
              </button>
              {canCreateMilestone && (
                <button
                  type="button"
                  className={creatingMilestone ? 'dialog-icon-btn is-active' : 'dialog-icon-btn'}
                  data-testid="history-dock-create-btn"
                  disabled={busy || readOnly}
                  title={readOnly ? tx('只读模式下不可创建版本', 'Creating versions is unavailable in read-only mode') : tx('创建版本…', 'Save named version…')}
                  aria-label={tx('创建版本…', 'Save named version…')}
                  onClick={handleToggleCreateMilestone}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span className="sr-only">{tx('创建版本…', 'Save named version…')}</span>
                </button>
              )}
              <button
                type="button"
                className="dialog-icon-btn"
                data-testid="history-dock-refresh-btn"
                disabled={busy}
                title={tr('刷新')}
                aria-label={tr('刷新')}
                onClick={handleRefresh}
              >
                <RefreshCw size={13} aria-hidden="true" />
                <span className="sr-only">{tr('刷新')}</span>
              </button>
              <button ref={closeButton} type="button" className="dialog-close-btn" aria-label={tr('关闭历史版本')} disabled={busy} onClick={dismiss}>
                ×
              </button>
            </div>
          ) : (
            <>
              {canCreateMilestone && (
                <button
                  type="button"
                  className="dialog-btn primary"
                  disabled={busy || readOnly}
                  title={readOnly ? tx('只读模式下不可创建版本', 'Creating versions is unavailable in read-only mode') : undefined}
                  onClick={handleToggleCreateMilestone}
                >
                  {tx('创建版本…', 'Save named version…')}
                </button>
              )}
              <button type="button" className="dialog-btn" disabled={busy} onClick={handleRefresh}>
                {tr('刷新')}
              </button>
              <button ref={closeButton} type="button" className="dialog-close-btn" aria-label={tr('关闭历史版本')} disabled={busy} onClick={dismiss}>
                ×
              </button>
            </>
          )}
        </header>
        <div className="dialog-body">
          {figmaDock ? (
            <p className="dialog-status-note history-dock-hint" title={documentName}>
              {tx('编辑时按 ⌘ + ⌥ + S 添加到版本历史。', 'Press ⌘ + ⌥ + S to add to version history while editing.')}
            </p>
          ) : (
            <p className="dialog-status-note">
              {historyStorageIntro(documentName, desktop, locale)}
              {desktop
                ? ` ${tx('本地 SQLite 自动保留最近 50 个自动保存版本，并独立保留命名里程碑。', 'Local SQLite retains the latest 50 automatic snapshots while preserving named milestones.')}`
                : ` ${tr('浏览器本地保留最近 50 个已保存版本。')}`}
            </p>
          )}
          {readOnly && <p className="dialog-status-note" role="status" data-history-readonly="true">{tx('当前文件为只读或已锁定，版本历史仅支持查看与预览。', 'This file is read-only or locked; version history is limited to viewing and preview.')}</p>}
          <AiCheckpointHistoryList
            documentId={documentId}
            allowRestore={!readOnly && Boolean(onRollbackAiCheckpoint)}
            showEmpty={false}
            onRestore={onRollbackAiCheckpoint}
          />
          {error && <p role="alert">{tr(error)}</p>}
          {notice && <p className="dialog-status-note" role="status">{notice}</p>}
          {creatingMilestone && canCreateMilestone && !readOnly && (
            <form
              className="dialog-card"
              aria-label={tx('创建命名版本', 'Create named version')}
              onSubmit={e => {
                e.preventDefault()
                const cleanTitle = milestoneTitle.trim()
                const createMilestone = history.createMilestone
                if (readOnly || !cleanTitle || !currentDocument || !createMilestone) return
                void guarded(async () => {
                  const created = await createMilestone(currentDocument, headRevision, cleanTitle, milestoneNote.trim() || undefined)
                  if (created && typeof created.revision === 'number') updateHeadRevision(created.revision)
                  setMilestoneTitle('')
                  setMilestoneNote('')
                  setCreatingMilestone(false)
                  setNotice(tx(`已创建命名版本「${cleanTitle}」。`, `Saved named version “${cleanTitle}”.`))
                  await reloadList()
                })
              }}
            >
              <strong className="dialog-card-title">{tx('创建命名版本（里程碑）', 'Save named milestone')}</strong>
              <label className="dialog-field">
                <span>{tx('版本标题', 'Version title')}</span>
                <input
                  type="text"
                  maxLength={200}
                  aria-label={tx('版本标题', 'Version title')}
                  placeholder={tx('例如：v1.0 设计评审基线', 'e.g. v1.0 Design Review Baseline')}
                  value={milestoneTitle}
                  onChange={e => setMilestoneTitle(e.target.value)}
                />
              </label>
              <label className="dialog-field">
                <span>{tx('版本说明（可选）', 'Description (optional)')}</span>
                <textarea
                  rows={2}
                  maxLength={2000}
                  aria-label={tx('版本说明', 'Version description')}
                  placeholder={tx('记录本次里程碑的主要变更或评审结论…', 'Describe the key changes in this milestone…')}
                  value={milestoneNote}
                  onChange={e => setMilestoneNote(e.target.value)}
                />
              </label>
              <div className="remote-actions">
                <button type="button" className="dialog-btn" disabled={busy} onClick={() => setCreatingMilestone(false)}>
                  {tx('取消', 'Cancel')}
                </button>
                <button type="submit" className="dialog-btn primary" disabled={busy || !milestoneTitle.trim()}>
                  {tx('保存命名版本', 'Save version')}
                </button>
              </div>
            </form>
          )}
          {page && (
            <div className={figmaDock ? 'history-dock-controls' : 'dialog-card'} aria-label={tx('任意两版对比', 'Compare any two versions')}>
              <div className={visibleEntries.length >= 2 ? 'dialog-row history-compare-row' : 'history-filter-row'} style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {visibleEntries.length >= 2 && (
                  <>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                      <span>{tx('基线 A', 'Base A')}</span>
                      <AppSelect
                        ariaLabel={tx('比较基线版本 A', 'Compare base revision A')}
                        disabled={busy}
                        value={activeCompareFrom === '' ? '' : String(activeCompareFrom)}
                        options={compareOptions}
                        onChange={next => setCompareFrom(next ? Number(next) : '')}
                      />
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                      <span>{tx('目标 B', 'Target B')}</span>
                      <AppSelect
                        ariaLabel={tx('比较目标版本 B', 'Compare target revision B')}
                        disabled={busy}
                        value={activeCompareTo === '' ? '' : String(activeCompareTo)}
                        options={compareOptions}
                        onChange={next => setCompareTo(next ? Number(next) : '')}
                      />
                    </label>
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={busy || activeCompareFrom === '' || activeCompareTo === '' || activeCompareFrom === activeCompareTo}
                      onClick={() => void guarded(() => compareRevisions(Number(activeCompareFrom), Number(activeCompareTo)))}
                    >
                      {tx('对比所选版本', 'Compare A vs B')}
                    </button>
                    {history.loadNodes && selection.length > 0 && selection.length <= resourceLimits().maxHistorySelectionLayers && (
                      <button type="button" className="dialog-btn"
                        disabled={busy || !activeCompareFrom || !activeCompareTo || activeCompareFrom === activeCompareTo}
                        onClick={() => void guarded(compareSelection)}>
                        {tx('只对比所选图层属性', 'Compare selected layer properties')}
                      </button>
                    )}
                  </>
                )}
                <label
                  className="sketch-check-row history-named-only-toggle"
                  style={{
                    marginLeft: !figmaDock && visibleEntries.length >= 2 ? 'auto' : 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'flex-start',
                    width: 'auto',
                    gap: 6,
                    fontSize: 12,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={milestonesOnly}
                    onChange={e => { setMilestonesOnly(e.target.checked); setDiff(null) }}
                  />
                  <span>{tx('仅显示命名版本', 'Named versions only')}</span>
                </label>
              </div>
            </div>
          )}
          {pending !== null && !readOnly && (
            <div ref={confirmation} className="dialog-card" role="alertdialog" aria-modal="true"
              aria-label={tr('确认恢复历史版本')} aria-describedby={descriptionId}
              onKeyDown={event => modalKeyDown(event, dismiss)}>
              <p id={descriptionId}>{confirmRestoreBody(pending.revision, locale)}</p>
              <div className="remote-actions">
                <button ref={pendingCancelButton} type="button" className="dialog-btn" disabled={busy} onClick={() => setPending(null)}>{tr('保留修改，取消恢复')}</button>
                <button
                  type="button"
                  disabled={busy}
                  className="dialog-btn primary"
                  onClick={() => {
                    setPending(null)
                    if (pending.documentId !== documentId || pending.head !== headRevision) {
                      setError(tx('版本已变化，请刷新后重新选择。', 'The version changed. Refresh and choose a version again.'))
                      return
                    }
                    void guarded(() => performRestore(pending.revision))
                  }}
                >
                  {tr('丢弃修改并恢复')}
                </button>
              </div>
            </div>
          )}
          <section className={visibleEntries.length ? (figmaDock ? 'dialog-list remote-list history-timeline-list' : 'dialog-list remote-list') : 'remote-list'} aria-label={tr('历史版本列表')} aria-hidden={pending !== null || undefined}>
            {visibleEntries.map((entry) => {
              const previous = previousByRevision.get(entry.revision)
              const isMilestone = Boolean(entry.isMilestone || entry.milestoneTitle)
              const editingThis = editingRevision === entry.revision
              const versionText = historyVersionLine(
                entry.revision,
                entry.milestoneTitle || entry.summary,
                formatLocalTimestamp(entry.createdAt, locale),
                locale,
              )
              return (
                <div className={figmaDock ? 'local-file-row history-version-entry history-timeline-entry' : 'local-file-row history-version-entry'} key={entry.revision}>
                  {figmaDock && (
                    <span
                      className={isMilestone || entry.revision === headRevision ? 'history-timeline-dot is-milestone' : 'history-timeline-dot'}
                      aria-hidden="true"
                    />
                  )}
                  <div className="history-version-main">
                    <div className="history-version-heading">
                      {isMilestone && (
                        <span className="dialog-badge" data-milestone-badge="true">
                          {tx('里程碑', 'Milestone')}
                        </span>
                      )}
                      <span className="history-version-line" title={versionText} style={{ fontWeight: entry.revision === headRevision || isMilestone ? 600 : 400 }}>
                        {versionText}
                      </span>
                    </div>
                    {entry.milestoneNote && (
                      <p className="dialog-status-note" style={{ margin: '2px 0 0', fontSize: 11 }}>
                        {entry.milestoneNote}
                      </p>
                    )}
                  </div>
                  {figmaDock ? (
                    <details className="history-entry-more" data-history-entry-menu={entry.revision}>
                      <summary
                        className="dialog-icon-btn history-entry-more-trigger"
                        aria-label={tx(`版本 ${entry.revision} 更多操作`, `More actions for version ${entry.revision}`)}
                        title={tx('更多操作', 'More actions')}
                      >
                        <MoreHorizontal size={14} aria-hidden="true" />
                      </summary>
                      {renderEntryActions(entry, previous, isMilestone, editingThis)}
                    </details>
                  ) : (
                    renderEntryActions(entry, previous, isMilestone, editingThis)
                  )}
                  {editingThis && !readOnly && (
                    <form
                      style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}
                      onSubmit={e => {
                        e.preventDefault()
                        const labelRevision = history.labelRevision
                        if (readOnly || !labelRevision) return
                        void guarded(async () => {
                          await labelRevision(documentId, entry.revision, editTitle.trim(), editNote.trim() || undefined)
                          setEditingRevision(null)
                          await reloadList()
                        })
                      }}
                    >
                      <input
                        type="text"
                        maxLength={200}
                        aria-label={tx('修改版本标题', 'Edit milestone title')}
                        placeholder={tx('留空则取消命名里程碑', 'Leave blank to remove milestone label')}
                        value={editTitle}
                        onChange={e => setEditTitle(e.target.value)}
                      />
                      <input
                        type="text"
                        maxLength={2000}
                        aria-label={tx('修改版本说明', 'Edit milestone description')}
                        placeholder={tx('可选说明…', 'Optional note…')}
                        value={editNote}
                        onChange={e => setEditNote(e.target.value)}
                      />
                      <div className="remote-actions">
                        <button type="button" className="dialog-btn" disabled={busy} onClick={() => setEditingRevision(null)}>
                          {tx('取消', 'Cancel')}
                        </button>
                        <button type="submit" className="dialog-btn primary" disabled={busy || readOnly}>
                          {tx('保存备注', 'Save note')}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )
            })}
            {page && !visibleEntries.length && (
              <div className="library-empty">
                <p>
                  {milestonesOnly
                    ? tx('还没有命名版本；点击上方「创建版本…」或在列表中为历史版本添加名称。', 'No named versions yet. Use “Save named version…” or name any revision in the list.')
                    : tr('此设计还没有保存过历史版本；保存后会自动记录。')}
                </p>
              </div>
            )}
          </section>
          {page?.hasMore && page.nextBeforeRevision !== undefined && (
            <div>
              <button
                type="button"
                className="dialog-btn"
                disabled={busy}
                onClick={() =>
                  void guarded(async () => {
                    const older = await listHistory(page.nextBeforeRevision)
                    setPage({
                      entries: [...page.entries, ...older.entries],
                      hasMore: older.hasMore,
                      nextBeforeRevision: older.hasMore ? older.nextBeforeRevision : undefined,
                    })
                  })
                }
              >
                {tr('加载更早版本')}
              </button>
            </div>
          )}
          {diff && (
            <section className="dialog-card" aria-label={tr('版本差异')}>
              <div className="dialog-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <strong className="dialog-card-title">{diffHeading(diff.from, diff.to, diff.changes.length, locale)}</strong>
                {diff.selected ? <span>{tx('仅所选图层属性', 'Selected layer properties only')}</span> :
                <div role="group" aria-label={tx('差异视图模式', 'Diff view mode')} style={{ display: 'inline-flex', gap: 4 }}>
                  <button
                    type="button"
                    className={diffView === 'list' ? 'dialog-btn primary' : 'dialog-btn'}
                    aria-pressed={diffView === 'list'}
                    onClick={() => setDiffView('list')}
                  >
                    {tx('属性差异', 'Properties')}
                  </button>
                  <button
                    type="button"
                    className={diffView === 'side-by-side' ? 'dialog-btn primary' : 'dialog-btn'}
                    aria-pressed={diffView === 'side-by-side'}
                    onClick={() => setDiffView('side-by-side')}
                  >
                    {tx('并排对比', 'Side by side')}
                  </button>
                  <button
                    type="button"
                    className={diffView === 'overlay' ? 'dialog-btn primary' : 'dialog-btn'}
                    aria-pressed={diffView === 'overlay'}
                    onClick={() => setDiffView('overlay')}
                  >
                    {tx('叠层对比', 'Overlay')}
                  </button>
                  <button
                    type="button"
                    className={diffView === 'pixel' ? 'dialog-btn primary' : 'dialog-btn'}
                    aria-pressed={diffView === 'pixel'}
                    onClick={() => setDiffView('pixel')}
                  >
                    {tx('像素差异', 'Pixel diff')}
                  </button>
                </div>}
                <button type="button" className="dialog-btn" onClick={() => setDiff(null)}>{tr('关闭差异')}</button>
              </div>
              {diffView === 'list' && (
                <>
                  {!diff.changes.length ? <p className="dialog-status-note">{tr('没有内容变化')}</p> : (
                    <>
                      <ul style={{ margin: 0, padding: '6px 10px 6px 22px', maxHeight: 200, overflow: 'auto', background: 'var(--workspace-field)', borderRadius: 6, fontSize: 11 }}>
                        {diff.changes.slice(currentDiffPage * DIFF_PAGE_SIZE, (currentDiffPage + 1) * DIFF_PAGE_SIZE).map((change, index) => <li key={currentDiffPage * DIFF_PAGE_SIZE + index} style={{ paddingBlock: 2 }}>
                          <strong>{translateChangeKind(changeLabels[change.kind], locale)}</strong> · {change.name} · {translateDiffField(change.field, locale)}
                          {change.before !== undefined && <>{locale === 'en' ? ': ' : '：'}{translateGeneratedDiffValue(change.field, change.before, locale)} → {translateGeneratedDiffValue(change.field, change.after, locale)}</>}
                        </li>)}
                      </ul>
                      {diff.changes.length > DIFF_PAGE_SIZE && (
                        <div className="dialog-row" style={{ alignItems: 'center', gap: 8 }}>
                          <button type="button" className="dialog-btn" disabled={currentDiffPage <= 0} onClick={() => setDiffPage(Math.max(0, currentDiffPage - 1))}>
                            {tx('上一页', 'Previous')}
                          </button>
                          <span className="dialog-status-note">
                            {tx(`第 ${currentDiffPage + 1} / ${diffPageCount} 页·共 ${diff.changes.length} 项`, `Page ${currentDiffPage + 1} of ${diffPageCount} · ${diff.changes.length} changes`)}
                          </span>
                          <button type="button" className="dialog-btn" disabled={(currentDiffPage + 1) * DIFF_PAGE_SIZE >= diff.changes.length} onClick={() => setDiffPage(Math.min(diffPageCount - 1, currentDiffPage + 1))}>
                            {tx('下一页', 'Next')}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  <p className="dialog-status-note">{tr('按稳定图层 ID 比较已保存快照；资源内容不展开。恢复与撤销编辑独立，会建立新的保存版本。')}</p>
                </>
              )}
              {!diff.selected && diffView !== 'list' && (
                <VisualRevisionCompare
                  from={diff.from}
                  to={diff.to}
                  fromDoc={diff.fromDoc}
                  toDoc={diff.toDoc}
                  mode={diffView}
                  splitPercent={overlaySplit}
                  onSplitChange={setOverlaySplit}
                  locale={locale}
                />
              )}
            </section>
          )}
        </div>
      </section>
      {preview && (
        <RevisionPreview
          document={preview.document}
          revision={preview.revision}
          busy={busy}
          isCurrentHead={preview.revision === headRevision}
          readOnly={readOnly}
          onExit={() => setPreview(null)}
          locale={locale}
          onSaveAsCopy={canDuplicateRevision && !readOnly ? () => {
            const rev = preview.revision
            setPreview(null)
            void guarded(() => saveAsCopy(rev))
          } : undefined}
          onRestore={() => {
            const revision = preview.revision
            if (revision === headRevision || readOnly) return
            setPreview(null)
            requestRestore(revision)
          }}
        />
      )}
    </div>
  )
}

function computePageFrame(document: DesignDocument, pageId: string) {
  const bounds = scene(document, pageId).map((entry) => entry.bounds)
  if (!bounds.length) return { x: 0, y: 0, width: 800, height: 600 }
  const x = Math.min(...bounds.map((b) => b.x))
  const y = Math.min(...bounds.map((b) => b.y))
  return {
    x,
    y,
    width: Math.max(1, Math.max(...bounds.map((b) => b.x + b.width)) - x),
    height: Math.max(1, Math.max(...bounds.map((b) => b.y + b.height)) - y),
  }
}

/** Side-by-side, split-curtain overlay or pixel-diff visual comparison between two historical snapshots. */
function VisualRevisionCompare({
  from,
  to,
  fromDoc,
  toDoc,
  mode,
  splitPercent,
  onSplitChange,
  locale,
}: {
  from: number
  to: number
  fromDoc: DesignDocument
  toDoc: DesignDocument
  mode: 'side-by-side' | 'overlay' | 'pixel'
  splitPercent: number
  onSplitChange: (value: number) => void
  locale: 'zh-CN' | 'en'
}) {
  const en = locale === 'en'
  const pages = useMemo(() => {
    const visible: { id: string; name: string }[] = []
    const seen = new Set<string>()
    for (const page of userPages(fromDoc)) {
      if (seen.has(page.id)) continue
      seen.add(page.id)
      visible.push({ id: page.id, name: page.name })
    }
    for (const page of userPages(toDoc)) {
      if (seen.has(page.id)) continue
      seen.add(page.id)
      visible.push({ id: page.id, name: page.name })
    }
    return visible
  }, [fromDoc, toDoc])
  const [pageId, setPageId] = useState(() => pages[0]?.id ?? '')
  const activePageId = pages.some(page => page.id === pageId) ? pageId : pages[0]?.id ?? ''
  const fromPageId = activePageId && fromDoc.pages.some(page => page.id === activePageId) ? activePageId : undefined
  const toPageId = activePageId && toDoc.pages.some(page => page.id === activePageId) ? activePageId : undefined
  const fromFrame = useMemo(
    () => (fromPageId ? computePageFrame(fromDoc, fromPageId) : null),
    [fromDoc, fromPageId],
  )
  const toFrame = useMemo(
    () => (toPageId ? computePageFrame(toDoc, toPageId) : null),
    [toDoc, toPageId],
  )
  const geometry = useMemo(() => {
    const frameA = fromFrame ?? { x: 0, y: 0, width: 800, height: 600 }
    const frameB = toFrame ?? { x: 0, y: 0, width: 800, height: 600 }
    const unionX = Math.min(frameA.x, frameB.x)
    const unionY = Math.min(frameA.y, frameB.y)
    const unionW = Math.max(1, Math.max(frameA.x + frameA.width, frameB.x + frameB.width) - unionX)
    const unionH = Math.max(1, Math.max(frameA.y + frameA.height, frameB.y + frameB.height) - unionY)
    const maxW = mode === 'side-by-side' ? 320 : 560
    const maxH = 260
    const zoom = Math.min(1, maxW / unionW, maxH / unionH)
    return {
      unionX,
      unionY,
      unionW,
      unionH,
      zoom,
      width: Math.max(1, Math.ceil(unionW * zoom)),
      height: Math.max(1, Math.ceil(unionH * zoom)),
      view: { x: -unionX * zoom, y: -unionY * zoom, zoom },
    }
  }, [fromFrame, toFrame, mode])
  const [pixelDiff, setPixelDiff] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error'
    result?: PixelDiffSummary
    message?: string
  }>({ status: 'idle' })
  useEffect(() => {
    if (mode !== 'pixel') return
    if (!fromPageId || !toPageId) {
      setPixelDiff({ status: 'error', message: '' })
      return
    }
    const controller = new AbortController()
    setPixelDiff({ status: 'loading' })
    void renderHistoryPixelDiff({
      before: fromDoc,
      after: toDoc,
      pageId: activePageId,
      bounds: { x: geometry.unionX, y: geometry.unionY, width: geometry.unionW, height: geometry.unionH },
      scale: geometry.zoom,
      signal: controller.signal,
    }).then((result) => {
      if (!controller.signal.aborted) setPixelDiff({ status: 'ready', result })
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setPixelDiff({ status: 'error', message: error instanceof Error ? error.message : String(error) })
    })
    return () => controller.abort()
  }, [mode, fromDoc, toDoc, activePageId, fromPageId, toPageId, geometry])

  if (!pages.length) return null
  const { width, height, view } = geometry
  const surfaceFrame = {
    position: 'relative' as const,
    width,
    height,
    overflow: 'hidden' as const,
    background: 'var(--workspace-canvas)',
    borderRadius: 4,
    border: '1px solid var(--workspace-border)',
  }
  const missingPage = (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 8, textAlign: 'center', fontSize: 11, color: 'var(--workspace-muted)' }}>
      {en ? 'This page is not present in this version' : '此版本中不包含此页面'}
    </div>
  )
  const pageSwitcher = pages.length > 1 && (
    <div role="group" aria-label={en ? 'Compare page' : '对比页面'} style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
      {pages.map(page => (
        <button
          key={page.id}
          type="button"
          className={page.id === activePageId ? 'dialog-btn primary' : 'dialog-btn'}
          aria-pressed={page.id === activePageId}
          aria-label={en ? `Compare page ${page.name}` : `对比页面 ${page.name}`}
          onClick={() => setPageId(page.id)}
        >
          {page.name}
        </button>
      ))}
    </div>
  )

  if (mode === 'side-by-side') {
    return (
      <div data-testid="history-visual-side-by-side" style={{ display: 'flex', flexDirection: 'column', gap: 6, position: 'relative', minWidth: 0 }}>
        {pageSwitcher}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, position: 'relative', minWidth: 0 }}>
          <div style={{ minWidth: 0 }}>
            <p className="dialog-status-note" style={{ margin: '0 0 4px' }}>{en ? `Base r${from}` : `基线 r${from}`}</p>
            <div style={{ ...surfaceFrame, position: 'relative' }}>
              {fromPageId
                ? <KernelSurface document={fromDoc} pageId={fromPageId} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
                : missingPage}
            </div>
          </div>
          <div style={{ minWidth: 0 }}>
            <p className="dialog-status-note" style={{ margin: '0 0 4px' }}>{en ? `Target r${to}` : `目标 r${to}`}</p>
            <div style={{ ...surfaceFrame, position: 'relative' }}>
              {toPageId
                ? <KernelSurface document={toDoc} pageId={toPageId} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
                : missingPage}
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (mode === 'pixel') {
    return (
      <div data-testid="history-visual-pixel-diff" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {pageSwitcher}
        <div style={surfaceFrame}>
          {pixelDiff.status === 'ready' && pixelDiff.result
            ? <img data-testid="history-pixel-diff-image" src={pixelDiff.result.dataUrl} width={pixelDiff.result.width} height={pixelDiff.result.height}
                alt={en ? 'Pixel differences between revisions' : '两个版本之间的像素差异'} style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} />
            : <div role={pixelDiff.status === 'error' ? 'alert' : 'status'} style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 8, textAlign: 'center', fontSize: 11, color: 'var(--workspace-muted)' }}>
                {pixelDiff.status === 'error'
                  ? (pixelDiff.message || (en ? 'Pixel comparison is unavailable for this page' : '此页面无法生成像素差异'))
                  : (en ? 'Rendering pixel differences…' : '正在生成像素差异…')}
              </div>}
        </div>
        {pixelDiff.status === 'ready' && pixelDiff.result && (
          <p className="dialog-status-note" style={{ margin: 0 }}>
            {en
              ? `${pixelDiff.result.changedPixels} of ${pixelDiff.result.totalPixels} pixels differ`
              : `共有 ${pixelDiff.result.changedPixels} / ${pixelDiff.result.totalPixels} 个像素不同`}
          </p>
        )}
      </div>
    )
  }

  return (
    <div data-testid="history-visual-overlay" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {pageSwitcher}
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
        <span>{en ? `Split r${from} / r${to}: ${splitPercent}%` : `滑块对比 r${from} / r${to}：${splitPercent}%`}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={splitPercent}
          aria-label={en ? 'Visual comparison slider' : '视觉叠层对比滑块'}
          onChange={e => onSplitChange(Number(e.target.value))}
          style={{ flex: 1 }}
        />
      </label>
      <div style={surfaceFrame}>
        {fromPageId && toPageId ? (
          <>
            <div style={{ position: 'absolute', inset: 0 }}>
              <KernelSurface document={toDoc} pageId={toPageId} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
            </div>
            <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}>
              <KernelSurface document={fromDoc} pageId={fromPageId} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
            </div>
          </>
        ) : missingPage}
      </div>
    </div>
  )
}

/** Read-only snapshot preview: renders through the shared kernel surface, never the editor. */
function RevisionPreview({
  document,
  revision,
  busy,
  isCurrentHead,
  readOnly,
  locale,
  onExit,
  onSaveAsCopy,
  onRestore,
}: {
  document: DesignDocument
  revision: number
  busy: boolean
  isCurrentHead?: boolean
  readOnly?: boolean
  locale: 'zh-CN' | 'en'
  onExit: () => void
  onSaveAsCopy?: () => void
  onRestore: () => void
}) {
  const { tr } = useProfessionalDialogText()
  const headRestoreDisabled = Boolean(isCurrentHead)
  const restoreDisabled = headRestoreDisabled || Boolean(readOnly)
  const visiblePages = useMemo(() => userPages(document), [document])
  const [pageId, setPageId] = useState(visiblePages[0]?.id ?? document.pages[0]?.id ?? '')
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, closeButton)
  const active = visiblePages.find((p) => p.id === pageId) ?? visiblePages[0] ?? document.pages[0]
  const activeId = active?.id
  const frame = useMemo(
    () => (activeId ? computePageFrame(document, activeId) : { x: 0, y: 0, width: 800, height: 600 }),
    [document, activeId],
  )
  const zoom = Math.min(1, 960 / frame.width, 600 / frame.height),
    width = Math.ceil(frame.width * zoom),
    height = Math.ceil(frame.height * zoom)
  return (
    <div ref={backdrop} className="feature-backdrop"
      onPointerDown={event => { if (event.target === event.currentTarget && !busy) onExit() }}
      onKeyDown={event => modalKeyDown(event, () => { if (!busy) onExit() })}>
      <div className="prototype-player" data-history-preview role="dialog" aria-modal="true" aria-label={tr('历史版本只读预览')} tabIndex={-1}>
        <header>
          <strong>
            {readOnlyPreviewTitle(revision, document.name, locale)}
          </strong>
          {visiblePages.length > 1 &&
            visiblePages.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={p.id === activeId}
                aria-label={previewPageLabel(p.name, locale)}
                onClick={() => setPageId(p.id)}
              >
                {p.name}
              </button>
            ))}
          {onSaveAsCopy && (
            <button type="button" disabled={busy} onClick={onSaveAsCopy}>
              {locale === 'en' ? 'Save as copy' : '从此版本另存为新设计'}
            </button>
          )}
          {headRestoreDisabled && (
            <span className="dialog-status-note" data-current-version-note="true">{tr('已是当前版本')}</span>
          )}
          {readOnly && !headRestoreDisabled && (
            <span className="dialog-status-note" data-history-preview-readonly="true">{tr('只读模式下不可恢复历史版本')}</span>
          )}
          <button
            type="button"
            disabled={busy || restoreDisabled}
            title={headRestoreDisabled ? tr('已是当前版本') : readOnly ? tr('只读模式下不可恢复历史版本') : undefined}
            onClick={onRestore}
          >
            {tr('恢复此版本')}
          </button>
          <button ref={closeButton} type="button" onClick={onExit}>
            {tr('退出预览')}
          </button>
        </header>
        <div data-history-preview-frame style={{ overflow: 'auto', width, height, position: 'relative', background: 'var(--workspace-canvas)', margin: '0 auto' }}>
          {activeId ? (
            <KernelSurface
              document={document}
              pageId={activeId}
              width={width}
              height={height}
              view={{ x: -frame.x * zoom, y: -frame.y * zoom, zoom }}
              grid={false}
              suppressLoadingPlaceholder
              gpuFallbackOnBusy
            />
          ) : (
            <p role="status" data-testid="history-preview-empty" className="dialog-status-note" style={{ padding: 24, textAlign: 'center' }}>
              {tr('此历史快照不包含可预览的页面。')}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
