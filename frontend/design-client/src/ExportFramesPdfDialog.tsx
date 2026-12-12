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

  // The first frame list picks the initial selection from the canvas. After
  // that, an empty checked set is a user decision: changing page order must
  // not silently reselect every frame and re-enable export.
  const selectionTouched = useRef(false)
  const [checkedIds, setCheckedIds] = useState<string[]>(() => {
    const selectedSet = new Set(s.selection)
    const direct = frames.filter(frame => selectedSet.has(frame.id)).map(frame => frame.id)
    return direct.length > 0 ? direct : frames.map(frame => frame.id)
  })
  const selectAllRef = useRef<HTMLButtonElement>(null)
  const clearRef = useRef<HTMLButtonElement>(null)
  const focusAfterSelection = useRef<'select-all' | 'clear' | null>(null)

  useEffect(() => {
    const valid = new Set(frames.map(frame => frame.id))
    setCheckedIds(prev => {
      const kept = prev.filter(id => valid.has(id))
      if (selectionTouched.current) return kept
      return kept.length > 0 ? kept : frames.map(frame => frame.id)
    })
  }, [frames])

  // Clear/Select all disable the button that was activated. Move focus to the
  // adjacent control after its enabled state commits, so Escape and Tab keep
  // working instead of falling to the document body.
  useEffect(() => {
    const target = focusAfterSelection.current
    if (!target) return
    focusAfterSelection.current = null
    const next = target === 'select-all' ? selectAllRef.current : clearRef.current
    if (next && !next.disabled) next.focus({ preventScroll: true })
    else if (!closeButton.current?.disabled) closeButton.current?.focus({ preventScroll: true })
  }, [checkedIds, frames])

  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  const selectedCount = useMemo(() => {
    const set = new Set(checkedIds)
    return frames.filter(frame => set.has(frame.id)).length
  }, [frames, checkedIds])

  async function runExport() {
    if (busy || !selectedCount) return
    if (!commitExportEdits(editor)) return
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setStatus(tx('正在合成多页 PDF…', 'Generating multi-page PDF…'))
    try {
      const chosen = new Set(checkedIds)
      const orderedIds = frames.filter(frame => chosen.has(frame.id)).map(frame => frame.id)
      const result = await exportFramesToPdfBook(editor.state.doc, {
        frameIds: orderedIds,
        pageId: scope === 'current-page' ? editor.state.page : undefined,
        order,
        includePageBackground,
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
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={includePageBackground}
                onChange={event => setIncludePageBackground(event.target.checked)}
              />
              <span>{tx('透明画框衬底页面背景色', 'Fill transparent frames with page background')}</span>
            </label>
          </fieldset>

          <fieldset className="dialog-card" disabled={busy}>
            <div className="dialog-row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <strong style={{ fontSize: 12 }}>
                {tx(`画框列表（已选 ${selectedCount} / ${frames.length}）`, `Frames (${selectedCount} / ${frames.length} selected)`)}
              </strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  ref={selectAllRef}
                  type="button"
                  className="dialog-btn"
                  disabled={!frames.length || selectedCount === frames.length}
                  onClick={() => {
                    selectionTouched.current = true
                    focusAfterSelection.current = 'clear'
                    setCheckedIds(frames.map(frame => frame.id))
                  }}
                >
                  {tx('全选', 'Select all')}
                </button>
                <button
                  ref={clearRef}
                  type="button"
                  className="dialog-btn"
                  disabled={!selectedCount}
                  onClick={() => {
                    selectionTouched.current = true
                    focusAfterSelection.current = 'select-all'
                    setCheckedIds([])
                  }}
                >
                  {tx('清空', 'Clear')}
                </button>
              </div>
            </div>

            {frames.length === 0 ? (
              <p className="dialog-status-note" role="note">
                {tx('当前范围内没有可见的顶层画框。请先创建画框（F）再导出多页 PDF。', 'No visible top-level frames in this scope. Create frames (F) first to export a multi-page PDF.')}
              </p>
            ) : (
              <div
                role="group"
                aria-label={tx('待导出画框', 'Frames to export')}
                style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                {frames.map((frame, index) => {
                  const checked = checkedIds.includes(frame.id)
                  return (
                    <label
                      key={frame.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 6,
                        background: 'var(--workspace-field)',
                        fontSize: 12,
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={event => {
                            selectionTouched.current = true
                            setCheckedIds(prev =>
                              event.target.checked
                                ? [...prev, frame.id]
                                : prev.filter(id => id !== frame.id),
                            )
                          }}
                        />
                        <span style={{ color: 'var(--workspace-muted)', fontVariantNumeric: 'tabular-nums' }}>
                          {index + 1}.
                        </span>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {scope === 'all-pages' ? `${frame.pageName} / ${frame.name}` : frame.name}
                        </span>
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none', fontSize: 11, color: 'var(--workspace-muted)' }}>
                        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {frame.width} × {frame.height} pt
                        </span>
                        <span className="dialog-badge">
                          {frame.vectorIssues.length === 0
                            ? tx('矢量', 'Vector')
                            : tx('精确位图', 'Exact raster')}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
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
              disabled={busy || selectedCount === 0}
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
