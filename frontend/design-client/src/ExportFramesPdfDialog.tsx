import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { desktopPet } from './desktop-pet'
import type { Editor } from './engine'
import {
  collectExportablePdfFrames,
  exportFramesToPdfBook,
  type FramePdfOrder,
} from './export-frames-pdf'
import { commitExportEdits } from './export-ownership'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { download } from './persistence'

const CHECKBOX_STYLE = { width: 14, height: 14, flex: 'none', margin: 0 } as const

/** Figma's Export Frames to PDF quality presets: raster-sampled pages use
 * 3×/2×/1× pages. Vector pages are unaffected by this sampling ratio. */
type FramePdfQuality = 'high' | 'medium' | 'low'
const QUALITY_SCALE: Record<FramePdfQuality, number> = { high: 3, medium: 2, low: 1 }

const BLOCKING_COLOR_ISSUES = ['扩展 sRGB 预览', '线性光广色域/HDR 合成']

export function ExportFramesPdfDialog({
  editor,
  onClose,
}: {
  editor: Editor
  onClose: () => void
}) {
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
  const { locale } = useInterfacePreferences()
  const tx = (zh: string, en: string) => (locale === 'en' ? en : zh)

  const [scope, setScope] = useState<'current-page' | 'all-pages'>('current-page')
  const [order, setOrder] = useState<FramePdfOrder>('reading-row')
  const [includePageBackground, setIncludePageBackground] = useState(false)
  const [quality, setQuality] = useState<FramePdfQuality>('medium')
  const [query, setQuery] = useState('')
  const [manualOrder, setManualOrder] = useState<string[] | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [sdrFallback, setSdrFallback] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, closeButton)

  const frames = useMemo(
    () =>
      collectExportablePdfFrames(s.doc, {
        pageId: scope === 'current-page' ? s.page : undefined,
        order,
      }),
    [s.doc, s.page, scope, order],
  )

  const [checkedIds, setCheckedIds] = useState<string[]>(() => {
    const selectedSet = new Set(s.selection)
    const direct = frames.filter(frame => selectedSet.has(frame.id)).map(frame => frame.id)
    return direct.length > 0 ? direct : frames.map(frame => frame.id)
  })

  useEffect(() => {
    const valid = new Set(frames.map(frame => frame.id))
    setCheckedIds(prev => {
      const kept = prev.filter(id => valid.has(id))
      return kept.length > 0 ? kept : frames.map(frame => frame.id)
    })
  }, [frames])

  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  // The sort dropdown resets a manual drag order; dragging below records one.
  useEffect(() => { setManualOrder(null) }, [order])

  const needle = query.trim().toLocaleLowerCase()
  const matchingFrames = useMemo(
    () => needle
      ? frames.filter(frame => `${frame.pageName}\n${frame.name}`.toLocaleLowerCase().includes(needle))
      : frames,
    [frames, needle],
  )
  const displayFrames = useMemo(() => {
    if (!manualOrder) return matchingFrames
    const rank = new Map(manualOrder.map((id, index) => [id, index]))
    return [...matchingFrames].sort((a, b) =>
      (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER))
  }, [matchingFrames, manualOrder])

  const selectedCount = useMemo(() => {
    const set = new Set(checkedIds)
    return frames.filter(frame => set.has(frame.id)).length
  }, [frames, checkedIds])

  const dragFrame = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return
    const ids = displayFrames.map(frame => frame.id)
    const from = ids.indexOf(sourceId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    ids.splice(to, 0, ids.splice(from, 1)[0])
    setManualOrder(ids)
    setStatus('')
  }

  // Blocking color is a property of every checked frame, including rows the
  // search box currently hides; the export must not fail after submit.
  const selectedBlocking = frames.some(frame =>
    checkedIds.includes(frame.id) &&
    frame.vectorIssues.some(issue => BLOCKING_COLOR_ISSUES.includes(issue)))

  async function runExport() {
    if (busy || !selectedCount || (selectedBlocking && !sdrFallback)) return
    if (!commitExportEdits(editor)) return
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setStatus(tx('正在合成多页 PDF…', 'Generating multi-page PDF…'))
    try {
      const chosen = new Set(checkedIds)
      // The search field only narrows the visible rows; every checked frame
      // still exports. A manual drag order wins over the sort dropdown.
      const rank = new Map((manualOrder ?? []).map((id, index) => [id, index]))
      const orderedIds = [...frames]
        .sort((a, b) => manualOrder
          ? (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER)
          : 0)
        .filter(frame => chosen.has(frame.id))
        .map(frame => frame.id)
      const result = await exportFramesToPdfBook(editor.state.doc, {
        frameIds: orderedIds,
        pageId: scope === 'current-page' ? editor.state.page : undefined,
        // A manual drag order is the page order; do not re-sort it.
        order: manualOrder ? undefined : order,
        includePageBackground,
        rasterScale: QUALITY_SCALE[quality],
        sdrRasterFallback: sdrFallback,
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      download(result.name, result.blob)
      desktopPet.event('export')
      setStatus(
        result.rasterFallbackCount > 0
          ? tx(
              `已导出 ${result.name}（共 ${result.pageCount} 页：${result.vectorCount} 页矢量，${result.rasterFallbackCount} 页含位图效果回退）`,
              `Exported ${result.name} (${result.pageCount} pages: ${result.vectorCount} vector, ${result.rasterFallbackCount} exact raster fallback).`,
            )
          : tx(
              `已导出 ${result.name}（共 ${result.pageCount} 页矢量 PDF）`,
              `Exported ${result.name} (${result.pageCount}-page vector PDF).`,
            ),
      )
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatus(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setBusy(false)
      }
    }
  }

  return (
    <div
      ref={backdrop}
      className="modal-backdrop"
      onPointerDown={event => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <section
        className="remote-modal dialog-structured export-frames-pdf-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tx('将画框导出为 PDF', 'Export frames to PDF')}
        tabIndex={-1}
        style={{ width: 'min(540px, 94vw)', maxHeight: 'min(680px, 90vh)' }}
        onKeyDown={event => modalKeyDown(event, () => { if (!busy) onClose() })}
      >
        <header className="dialog-header">
          <div className="dialog-header-title">
            <h2>{tx('将画框导出为 PDF', 'Export frames to PDF')}</h2>
          </div>
          <button
            ref={closeButton}
            type="button"
            className="dialog-close-btn"
            disabled={busy}
            aria-label={tx('关闭多页 PDF 导出', 'Close multi-page PDF export')}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="dialog-body">
          <fieldset className="dialog-card" disabled={busy}>
            <div className="dialog-grid-2">
              <label className="dialog-field">
                <span>{tx('范围', 'Scope')}</span>
                <select
                  aria-label={tx('导出画框范围', 'Frame export scope')}
                  value={scope}
                  onChange={event => {
                    setScope(event.target.value as 'current-page' | 'all-pages')
                    setStatus('')
                  }}
                >
                  <option value="current-page">{tx('当前页面画框', 'Current page frames')}</option>
                  <option value="all-pages">{tx('文档全部页面画框', 'All pages in document')}</option>
                </select>
              </label>

              <label className="dialog-field">
                <span>{tx('页面顺序', 'Page order')}</span>
                <select
                  aria-label={tx('PDF 页面顺序', 'PDF page order')}
                  value={order}
                  onChange={event => {
                    setOrder(event.target.value as FramePdfOrder)
                    setStatus('')
                  }}
                >
                  <option value="reading-row">{tx('从左到右、从上到下', 'Left to right, top to bottom')}</option>
                  <option value="reading-column">{tx('从上到下、从左到右', 'Top to bottom, left to right')}</option>
                  <option value="layer-order">{tx('图层列表顺序', 'Layer list order')}</option>
                  <option value="reverse-layer-order">{tx('图层列表逆序', 'Reverse layer order')}</option>
                </select>
              </label>

              <label className="dialog-field">
                <span>{tx('图像质量', 'Image quality')}</span>
                <select
                  aria-label={tx('PDF 图像质量', 'PDF image quality')}
                  value={quality}
                  onChange={event => {
                    setQuality(event.target.value as FramePdfQuality)
                    setStatus('')
                  }}
                >
                  <option value="high">{tx('高（3× 采样）', 'High (3× sampling)')}</option>
                  <option value="medium">{tx('中（2× 采样）', 'Medium (2× sampling)')}</option>
                  <option value="low">{tx('低（1× 采样）', 'Low (1× sampling)')}</option>
                </select>
              </label>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                style={CHECKBOX_STYLE}
                checked={includePageBackground}
                onChange={event => setIncludePageBackground(event.target.checked)}
              />
              <span style={{ flex: 1, minWidth: 0 }}>{tx('透明画框衬底页面背景色', 'Fill transparent frames with page background')}</span>
            </label>
          </fieldset>

          <fieldset className="dialog-card" disabled={busy}>
            <div className="dialog-row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <strong style={{ fontSize: 12 }}>
                {needle
                  ? tx(`画框列表（已选 ${selectedCount} / ${frames.length}，匹配 ${matchingFrames.length}）`,
                    `Frames (${selectedCount} / ${frames.length} selected, ${matchingFrames.length} matching)`)
                  : tx(`画框列表（已选 ${selectedCount} / ${frames.length}）`, `Frames (${selectedCount} / ${frames.length} selected)`)}
              </strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="dialog-btn"
                  disabled={!displayFrames.length || displayFrames.every(frame => checkedIds.includes(frame.id))}
                  onClick={() => setCheckedIds(prev => [...new Set([...prev, ...displayFrames.map(frame => frame.id)])])}
                >
                  {tx('全选', 'Select all')}
                </button>
                <button
                  type="button"
                  className="dialog-btn"
                  disabled={!displayFrames.some(frame => checkedIds.includes(frame.id))}
                  onClick={() => {
                    const visible = new Set(displayFrames.map(frame => frame.id))
                    setCheckedIds(prev => prev.filter(id => !visible.has(id)))
                  }}
                >
                  {tx('清空', 'Clear')}
                </button>
              </div>
            </div>

            <input
              type="search"
              aria-label={tx('搜索画框', 'Search frames')}
              placeholder={tx('搜索画框名称或页面…', 'Search frame name or page…')}
              value={query}
              disabled={busy}
              onChange={event => { setQuery(event.target.value); setStatus('') }}
              style={{ width: '100%', boxSizing: 'border-box', marginBottom: 6 }}
            />

            {frames.length === 0 ? (
              <p className="dialog-status-note" role="note">
                {tx('当前范围内没有可见的顶层画框。请先创建画框（F）再导出多页 PDF。', 'No visible top-level frames in this scope. Create frames (F) first to export a multi-page PDF.')}
              </p>
            ) : displayFrames.length === 0 ? (
              <p className="dialog-status-note" role="note">
                {tx('没有满足搜索条件的画框。', 'No frames match this search.')}
              </p>
            ) : (
              <div
                role="group"
                aria-label={tx('待导出画框', 'Frames to export')}
                style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                {displayFrames.map((frame, index) => {
                  const checked = checkedIds.includes(frame.id)
                  const blocking = frame.vectorIssues.some(issue => BLOCKING_COLOR_ISSUES.includes(issue))
                  const raster = blocking || frame.rotated || frame.vectorIssues.length > 0
                  const badge = blocking
                    ? tx('需 SDR 降级', 'SDR fallback')
                    : raster ? tx('精确位图', 'Exact raster') : tx('矢量', 'Vector')
                  return (
                    <label
                      key={frame.id}
                      draggable={!busy}
                      onDragStart={event => {
                        setDragId(frame.id)
                        event.dataTransfer.effectAllowed = 'move'
                      }}
                      onDragOver={event => {
                        if (dragId && dragId !== frame.id) event.preventDefault()
                      }}
                      onDrop={event => {
                        event.preventDefault()
                        if (dragId) dragFrame(dragId, frame.id)
                        setDragId(null)
                      }}
                      onDragEnd={() => setDragId(null)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 6,
                        background: 'var(--workspace-field)',
                        fontSize: 12,
                        cursor: busy ? 'default' : 'grab',
                        outline: dragId === frame.id ? '1px solid var(--workspace-accent, #0d99ff)' : 'none',
                      }}
                    >
                      <span aria-hidden style={{ flex: 'none', color: 'var(--workspace-muted)', letterSpacing: -1 }}>⠿</span>
                      <input
                        type="checkbox"
                        style={CHECKBOX_STYLE}
                        checked={checked}
                        onChange={event => {
                          setCheckedIds(prev =>
                            event.target.checked
                              ? [...prev, frame.id]
                              : prev.filter(id => id !== frame.id),
                          )
                        }}
                      />
                      <span style={{ flex: 'none', color: 'var(--workspace-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        {index + 1}.
                      </span>
                      <span
                        title={scope === 'all-pages' ? `${frame.pageName} / ${frame.name}` : frame.name}
                        style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {scope === 'all-pages' ? `${frame.pageName} / ${frame.name}` : frame.name}
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none', fontSize: 11, color: 'var(--workspace-muted)' }}>
                        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {frame.width} × {frame.height} pt
                        </span>
                        <span className="dialog-badge" title={frame.vectorIssues.join(', ') || undefined}>
                          {badge}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            )}

            {selectedBlocking && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12 }}>
                <input
                  type="checkbox"
                  style={CHECKBOX_STYLE}
                  checked={sdrFallback}
                  onChange={event => { setSdrFallback(event.target.checked); setStatus('') }}
                />
                <span style={{ flex: 1, minWidth: 0 }}>
                  {tx('将扩展 sRGB / 线性 HDR 画框降级为 SDR 位图（8 位，色彩会裁切）',
                    'Fall back extended sRGB / linear HDR frames to SDR bitmaps (8-bit, colors clip)')}
                </span>
              </label>
            )}
          </fieldset>
        </div>

        <footer className="dialog-footer">
          <p className="dialog-status-note" role="status" aria-live="polite" style={{ flex: 1 }}>
            {status}
          </p>
          <div className="dialog-footer-end">
            <button type="button" className="dialog-btn" disabled={busy} onClick={onClose}>
              {tx('取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="dialog-btn primary"
              data-testid="export-frames-pdf-submit"
              disabled={busy || selectedCount === 0 || (selectedBlocking && !sdrFallback)}
              onClick={() => void runExport()}
            >
              {tx(`导出 ${selectedCount} 页 PDF…`, `Export ${selectedCount}-page PDF…`)}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}
