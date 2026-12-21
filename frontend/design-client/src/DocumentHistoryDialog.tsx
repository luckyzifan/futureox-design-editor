import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { confirmRestoreBody, diffHeading, formatLocalTimestamp, historyStorageIntro, historyVersionLine, previewPageLabel, readOnlyPreviewTitle, revisionActionLabel, translateChangeKind, translateDiffField, translateGeneratedDiffValue, useProfessionalDialogText } from './professional-dialog-messages'
import type { DesignDocument } from './model'
import type { DesktopSession } from './desktop-session'
import { createDocumentHistory, type HistoryEntry } from './document-history'
import { diffDocuments, diffSelectedNodes, changeLabels, type DocumentChange } from './document-diff'
import { scene } from './geometry'
import { userPages } from './fig-document'
import { KernelSurface } from './kernel/Surface'
import { useInterfacePreferences } from './interface-preference'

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
  onLocalAdopt,
  onOpenCopy,
  beforeLocalRestore,
  onClose,
}: {
  session?: DesktopSession | null
  documentId: string
  documentName: string
  currentDocument?: DesignDocument
  selection?: readonly string[]
  unsaved: boolean
  initialCreateMilestone?: boolean
  beforeLocalRestore?: () => (() => boolean)
  onLocalAdopt: (record: { document: DesignDocument; revision: number }) => Promise<boolean> | boolean
  onOpenCopy?: (record: { document: DesignDocument; revision: number; updatedAt: number }) => Promise<boolean> | boolean
  onClose: () => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const tx = (zh: string, enText: string) => (en ? enText : zh)
  const history = useMemo(() => createDocumentHistory(session), [session])
  const [page, setPage] = useState<{
    entries: HistoryEntry[]
    hasMore: boolean
    nextBeforeRevision?: number
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const [diff, setDiff] = useState<DiffState | null>(null)
  const [diffView, setDiffView] = useState<'list' | 'side-by-side' | 'overlay'>('list')
  const [overlaySplit, setOverlaySplit] = useState(50)
  const [compareFrom, setCompareFrom] = useState<number | ''>('')
  const [compareTo, setCompareTo] = useState<number | ''>('')
  const [milestonesOnly, setMilestonesOnly] = useState(false)
  const [creatingMilestone, setCreatingMilestone] = useState(Boolean(initialCreateMilestone))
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
  useModalOwnership(backdrop, closeButton)
  useModalOwnership(confirmation, pendingCancelButton, undefined, pending !== null)
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss
  useEffect(() => {
    if (initialCreateMilestone) setCreatingMilestone(true)
  }, [initialCreateMilestone])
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
      dismissRef.current()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [preview])
  const desktop = history.route === 'desktop'
  const headRevision = page?.entries[0]?.revision
  const visibleEntries = useMemo(
    () => (page?.entries ?? []).filter(entry => !milestonesOnly || Boolean(entry.isMilestone || entry.milestoneTitle)),
    [page, milestonesOnly],
  )
  const compareOptions = useMemo(
    () => (page?.entries ?? []).map(entry => ({
      value: String(entry.revision),
      label: `r${entry.revision}${entry.milestoneTitle ? ` · ${entry.milestoneTitle}` : ''}`,
    })),
    [page],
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
  async function reloadList() {
    const result = await history.list(documentId)
    setPage(result)
    if (result.entries.length >= 2) {
      setCompareTo(result.entries[0].revision)
      setCompareFrom(result.entries[1].revision)
    } else if (result.entries.length === 1) {
      setCompareTo(result.entries[0].revision)
      setCompareFrom('')
    }
  }
  useEffect(() => {
    let alive = true
    history
      .list(documentId)
      .then((result) => {
        if (!alive) return
        setPage(result)
        if (result.entries.length >= 2) {
          setCompareTo(result.entries[0].revision)
          setCompareFrom(result.entries[1].revision)
        } else if (result.entries.length === 1) {
          setCompareTo(result.entries[0].revision)
          setCompareFrom('')
        }
      })
      .catch((e) => {
        if (alive) setError(String(e))
      })
    return () => {
      alive = false
    }
  }, [documentId, history])

  async function compareSelection() {
    if (!history.loadNodes || !compareFrom || !compareTo || compareFrom === compareTo) return
    const ids = [...selection]
    // Sequence reads so a low-memory host only needs one reply reservation.
    const before = await history.loadNodes(documentId, compareFrom, ids)
    const after = before && await history.loadNodes(documentId, compareTo, ids)
    if (!before || !after) throw Error(tx('所选图层未同时出现在两个版本中，请使用完整版本对比。', 'Some selected layers are missing from one revision. Compare both revisions in full.'))
    setDiffView('list')
    setDiff({ selected: true, from: compareFrom, to: compareTo, changes: diffSelectedNodes(before, after) })
  }

  async function compareRevisions(fromRev: number, toRev: number) {
    if (fromRev === toRev) throw new Error(tx('请选择两个不同的版本进行比较', 'Choose two different revisions to compare'))
    const before = await history.load(documentId, fromRev)
    if (!before) throw new Error('版本已不存在，请刷新列表')
    const after = await history.load(documentId, toRev)
    if (!after) throw new Error('版本已不存在，请刷新列表')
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
    if (!history.duplicateRevision) throw new Error(tx('当前存储通道暂不支持从此版本创建副本', 'Branching a copy is unavailable on this storage route'))
    const copyName = `${documentName} (r${revision} ${tx('副本', 'Copy')})`.slice(0, 200)
    const created = await history.duplicateRevision(documentId, revision, copyName)
    setNotice(tx(`已将版本 r${revision} 另存为新设计「${created.document.name}」。`, `Saved revision r${revision} as new design “${created.document.name}”.`))
    if (onOpenCopy) {
      await onOpenCopy(created)
    }
  }

  function requestRestore(revision: number) {
    if (busyRef.current || pending !== null || headRevision === undefined) return
    // The desktop session runs its own leave dialog before restoring; only the
    // browser path needs an in-panel confirmation for unsaved edits.
    if (!desktop && unsaved) {
      setPending({ revision, documentId, head: headRevision })
      return
    }
    void guarded(() => performRestore(revision))
  }
  async function performRestore(revision: number) {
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

  return (
    <div ref={backdrop} className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) dismiss() }} onKeyDown={event => modalKeyDown(event, dismiss)}>
      <section className="remote-modal dialog-structured workspace-library" data-ui-mode={uiMode} role="dialog" aria-modal="true" aria-label={tr('历史版本')} tabIndex={-1}>
        <header className="dialog-header">
          <div className="dialog-header-title">
            <h2>{tr('历史版本')}</h2>
            <span className="dialog-badge" title={documentName}>
              <span className="dialog-badge-text">{documentName}</span>
            </span>
          </div>
          {canCreateMilestone && (
            <button
              type="button"
              className="dialog-btn primary"
              disabled={busy}
              onClick={() => {
                setCreatingMilestone(v => !v)
                setError('')
                setNotice('')
              }}
            >
              {tx('创建版本…', 'Save named version…')}
            </button>
          )}
          <button
            type="button"
            className="dialog-btn"
            disabled={busy}
            onClick={() =>
              void guarded(async () => {
                await reloadList()
                setPreview(null)
                setDiff(null)
                setPending(null)
                setNotice('')
              })
            }
          >
            {tr('刷新')}
          </button>
          <button ref={closeButton} type="button" className="dialog-close-btn" aria-label={tr('关闭历史版本')} disabled={busy} onClick={dismiss}>
            ×
          </button>
        </header>
        <div className="dialog-body">
          <p className="dialog-status-note">
            {historyStorageIntro(documentName, desktop, locale)}
            {desktop
              ? ` ${tx('本地 SQLite 自动保留最近 50 个自动保存版本，并独立保留命名里程碑。', 'Local SQLite retains the latest 50 automatic snapshots while preserving named milestones.')}`
              : ` ${tr('浏览器本地保留最近 50 个已保存版本。')}`}
          </p>
          {error && <p role="alert">{tr(error)}</p>}
          {notice && <p className="dialog-status-note" role="status">{notice}</p>}
          {creatingMilestone && canCreateMilestone && (
            <form
              className="dialog-card"
              aria-label={tx('创建命名版本', 'Create named version')}
              onSubmit={e => {
                e.preventDefault()
                const cleanTitle = milestoneTitle.trim()
                if (!cleanTitle || !currentDocument || !history.createMilestone) return
                void guarded(async () => {
                  await history.createMilestone!(currentDocument, headRevision, cleanTitle, milestoneNote.trim() || undefined)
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
          {page && page.entries.length >= 2 && (
            <div className="dialog-card" aria-label={tx('任意两版对比', 'Compare any two versions')}>
              <div className="dialog-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <span>{tx('基线 A', 'Base A')}</span>
                  <AppSelect
                    ariaLabel={tx('比较基线版本 A', 'Compare base revision A')}
                    disabled={busy}
                    value={compareFrom === '' ? '' : String(compareFrom)}
                    options={compareOptions}
                    onChange={next => setCompareFrom(next ? Number(next) : '')}
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <span>{tx('目标 B', 'Target B')}</span>
                  <AppSelect
                    ariaLabel={tx('比较目标版本 B', 'Compare target revision B')}
                    disabled={busy}
                    value={compareTo === '' ? '' : String(compareTo)}
                    options={compareOptions}
                    onChange={next => setCompareTo(next ? Number(next) : '')}
                  />
                </label>
                <button
                  type="button"
                  className="dialog-btn"
                  disabled={busy || compareFrom === '' || compareTo === '' || compareFrom === compareTo}
                  onClick={() => void guarded(() => compareRevisions(Number(compareFrom), Number(compareTo)))}
                >
                  {tx('对比所选版本', 'Compare A vs B')}
                </button>
                {history.loadNodes && selection.length > 0 && selection.length <= 128 && (
                  <button type="button" className="dialog-btn"
                    disabled={busy || !compareFrom || !compareTo || compareFrom === compareTo}
                    onClick={() => void guarded(compareSelection)}>
                    {tx('只对比所选图层属性', 'Compare selected layer properties')}
                  </button>
                )}
                <label style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={milestonesOnly}
                    onChange={e => setMilestonesOnly(e.target.checked)}
                  />
                  {tx('仅显示命名版本', 'Named versions only')}
                </label>
              </div>
            </div>
          )}
          {pending !== null && (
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
          <section className={visibleEntries.length ? 'dialog-list remote-list' : 'remote-list'} aria-label={tr('历史版本列表')} aria-hidden={pending !== null || undefined}>
            {visibleEntries.map((entry) => {
              const allIndex = page ? page.entries.findIndex(item => item.revision === entry.revision) : -1
              const previous = allIndex >= 0 && page ? page.entries[allIndex + 1] : undefined
              const isMilestone = Boolean(entry.isMilestone || entry.milestoneTitle)
              const editingThis = editingRevision === entry.revision
              const versionText = historyVersionLine(
                entry.revision,
                entry.milestoneTitle || entry.summary,
                formatLocalTimestamp(entry.createdAt, locale),
                locale,
              )
              return (
                <div className="local-file-row history-version-entry" key={entry.revision}>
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
                  <div className="history-version-actions">
                  <button
                    type="button"
                    className="dialog-btn"
                    disabled={busy}
                    aria-label={revisionActionLabel('预览版本', entry.revision, locale)}
                    onClick={() =>
                      void guarded(async () => {
                        const snapshot = await history.load(documentId, entry.revision)
                        if (!snapshot) throw new Error(`历史版本 r${entry.revision} 已不存在，请刷新列表`)
                        setPreview({ document: snapshot.document, revision: entry.revision })
                      })
                    }
                  >
                    {tr('预览')}
                  </button>
                  <button
                    type="button"
                    className="dialog-btn"
                    disabled={busy || !previous}
                    aria-label={revisionActionLabel('比较版本', entry.revision, locale)}
                    onClick={() => void guarded(() => compareRevisions(previous!.revision, entry.revision))}
                  >
                    {tr('与上一版本比较')}
                  </button>
                  {canLabelRevision && (
                    <button
                      type="button"
                      className="dialog-btn"
                      disabled={busy}
                      aria-label={tx(`编辑版本 ${entry.revision} 备注`, `Edit note for revision ${entry.revision}`)}
                      onClick={() => {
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
                      disabled={busy}
                      aria-label={tx(`从版本 ${entry.revision} 另存为新设计`, `Save revision ${entry.revision} as copy`)}
                      onClick={() => void guarded(() => saveAsCopy(entry.revision))}
                    >
                      {tx('另存为新设计', 'Save as copy')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="dialog-btn primary"
                    disabled={busy || pending !== null || (entry.revision === headRevision && !unsaved)}
                    aria-label={revisionActionLabel('恢复版本', entry.revision, locale)}
                    onClick={() => requestRestore(entry.revision)}
                  >
                    {tr('恢复此版本')}
                  </button>
                  </div>
                  {editingThis && (
                    <form
                      style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}
                      onSubmit={e => {
                        e.preventDefault()
                        if (!history.labelRevision) return
                        void guarded(async () => {
                          await history.labelRevision!(documentId, entry.revision, editTitle.trim(), editNote.trim() || undefined)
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
                        <button type="submit" className="dialog-btn primary" disabled={busy}>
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
                    const older = await history.list(documentId, page.nextBeforeRevision)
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
                </div>}
                <button type="button" className="dialog-btn" onClick={() => setDiff(null)}>{tr('关闭差异')}</button>
              </div>
              {diffView === 'list' && (
                <>
                  {!diff.changes.length ? <p className="dialog-status-note">{tr('没有内容变化')}</p> : (
                    <ul style={{ margin: 0, padding: '6px 10px 6px 22px', maxHeight: 200, overflow: 'auto', background: 'var(--workspace-field)', borderRadius: 6, fontSize: 11 }}>
                      {diff.changes.slice(0, 500).map((change, index) => <li key={index} style={{ paddingBlock: 2 }}>
                        <strong>{translateChangeKind(changeLabels[change.kind], locale)}</strong> · {change.name} · {translateDiffField(change.field, locale)}
                        {change.before !== undefined && <>{locale === 'en' ? ': ' : '：'}{translateGeneratedDiffValue(change.field, change.before, locale)} → {translateGeneratedDiffValue(change.field, change.after, locale)}</>}
                      </li>)}
                    </ul>
                  )}
                  {diff.changes.length > 500 && <p className="dialog-status-note">{tr('仅显示前 500 项变化，请分版本查看。')}</p>}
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
          onExit={() => setPreview(null)}
          locale={locale}
          onSaveAsCopy={canDuplicateRevision ? () => {
            const rev = preview.revision
            setPreview(null)
            void guarded(() => saveAsCopy(rev))
          } : undefined}
          onRestore={() => {
            const revision = preview.revision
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

/** Side-by-side or split-curtain overlay visual comparison between two historical snapshots. */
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
  mode: 'side-by-side' | 'overlay'
  splitPercent: number
  onSplitChange: (value: number) => void
  locale: 'zh-CN' | 'en'
}) {
  const en = locale === 'en'
  const fromPage = fromDoc.pages[0]
  const toPage = toDoc.pages.find(p => p.id === fromPage?.id) ?? toDoc.pages[0]
  if (!fromPage || !toPage) return null
  const frameA = computePageFrame(fromDoc, fromPage.id)
  const frameB = computePageFrame(toDoc, toPage.id)
  const unionX = Math.min(frameA.x, frameB.x)
  const unionY = Math.min(frameA.y, frameB.y)
  const unionW = Math.max(1, Math.max(frameA.x + frameA.width, frameB.x + frameB.width) - unionX)
  const unionH = Math.max(1, Math.max(frameA.y + frameA.height, frameB.y + frameB.height) - unionY)
  const maxW = mode === 'side-by-side' ? 320 : 560
  const maxH = 260
  const zoom = Math.min(1, maxW / unionW, maxH / unionH)
  const width = Math.max(1, Math.ceil(unionW * zoom))
  const height = Math.max(1, Math.ceil(unionH * zoom))
  const view = { x: -unionX * zoom, y: -unionY * zoom, zoom }

  if (mode === 'side-by-side') {
    return (
      <div data-testid="history-visual-side-by-side" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <div>
          <p className="dialog-status-note" style={{ margin: '0 0 4px' }}>{en ? `Base r${from}` : `基线 r${from}`}</p>
          <div style={{ width, height, overflow: 'hidden', background: '#fff', borderRadius: 4, border: '1px solid var(--workspace-border)' }}>
            <KernelSurface document={fromDoc} pageId={fromPage.id} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
          </div>
        </div>
        <div>
          <p className="dialog-status-note" style={{ margin: '0 0 4px' }}>{en ? `Target r${to}` : `目标 r${to}`}</p>
          <div style={{ width, height, overflow: 'hidden', background: '#fff', borderRadius: 4, border: '1px solid var(--workspace-border)' }}>
            <KernelSurface document={toDoc} pageId={toPage.id} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div data-testid="history-visual-overlay" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
      <div style={{ position: 'relative', width, height, overflow: 'hidden', background: '#fff', borderRadius: 4, border: '1px solid var(--workspace-border)' }}>
        <div style={{ position: 'absolute', inset: 0 }}>
          <KernelSurface document={toDoc} pageId={toPage.id} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
        </div>
        <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}>
          <KernelSurface document={fromDoc} pageId={fromPage.id} width={width} height={height} view={view} grid={false} suppressLoadingPlaceholder gpuFallbackOnBusy />
        </div>
      </div>
    </div>
  )
}

/** Read-only snapshot preview: renders through the shared kernel surface, never the editor. */
function RevisionPreview({
  document,
  revision,
  busy,
  locale,
  onExit,
  onSaveAsCopy,
  onRestore,
}: {
  document: DesignDocument
  revision: number
  busy: boolean
  locale: 'zh-CN' | 'en'
  onExit: () => void
  onSaveAsCopy?: () => void
  onRestore: () => void
}) {
  const { tr } = useProfessionalDialogText()
  const visiblePages = useMemo(() => userPages(document), [document])
  const [pageId, setPageId] = useState(visiblePages[0]?.id ?? document.pages[0]?.id ?? '')
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, closeButton)
  const active = visiblePages.find((p) => p.id === pageId) ?? visiblePages[0] ?? document.pages[0]
  const frame = useMemo(() => computePageFrame(document, active.id), [document, active.id])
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
                aria-pressed={p.id === active.id}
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
          <button type="button" disabled={busy} onClick={onRestore}>
            {tr('恢复此版本')}
          </button>
          <button ref={closeButton} type="button" onClick={onExit}>
            {tr('退出预览')}
          </button>
        </header>
        <div data-history-preview-frame style={{ overflow: 'auto', width, height, position: 'relative', background: '#fff', margin: '0 auto' }}>
          <KernelSurface
            document={document}
            pageId={active.id}
            width={width}
            height={height}
            view={{ x: -frame.x * zoom, y: -frame.y * zoom, zoom }}
            grid={false}
            suppressLoadingPlaceholder
            gpuFallbackOnBusy
          />
        </div>
      </div>
    </div>
  )
}
