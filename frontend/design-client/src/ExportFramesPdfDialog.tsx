import { zipSync } from 'fflate'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { desktopBridge } from './desktop'
import { desktopPet } from './desktop-pet'
import { withDesktopProgress } from './desktop-progress'
import type { Editor } from './engine'
import {
  collectExportablePdfFrames,
  exportFramesToPdfBook,
  exportFramesToPdfFiles,
  FRAME_PDF_SCALES,
  maxPdfBookFrames,
  sortExportablePdfFrames,
  type FramePdfBlock,
  type FramePdfColorProfile,
  type FramePdfOrder,
  type FramePdfQuality,
} from './export-frames-pdf'
import { commitExportEdits } from './export-ownership'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { download } from './persistence'
import './export-frames-pdf.css'

const BLOCK_LABELS: Record<FramePdfBlock, readonly [string, string]> = {
  bounds: ['页尺寸须在 1–14400 pt 之间', 'Page size must be between 1 and 14,400 pt'],
  'title-bounds': ['加上 28 pt 标题栏后页高超过 14400 pt，请取消勾选「包含画框标题」或缩小画框高度', 'Page height with the 28 pt frame title exceeds 14,400 pt; uncheck "Include frame titles" or reduce frame height'],
  'extended-srgb': ['PDF 无法保留扩展 sRGB，请导出 PNG', 'PDF cannot preserve extended sRGB. Export PNG instead.'],
  'linear-hdr': ['PDF 无法保留线性 HDR 合成，请导出 PNG', 'PDF cannot preserve linear HDR compositing. Export PNG instead.'],
  inspection: ['无法确认此画框可导出 PDF', 'Could not verify that this frame can be exported to PDF'],
  'raster-scale': ['位图回退超过 8192 px 边长或 8388608 像素，请降低分辨率', 'Raster fallback exceeds 8,192 px per side or 8,388,608 pixels; choose a lower resolution'],
}

export function ExportFramesPdfDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
  const { locale, sketchFrameOrder } = useInterfacePreferences()
  const tx = (zh: string, en: string) => locale === 'en' ? en : zh
  const desktop = desktopBridge()

  const [scope, setScope] = useState<'current-page' | 'all-pages'>('current-page')
  const [automaticOrder, setAutomaticOrder] = useState<FramePdfOrder>(() => sketchFrameOrder === 'rtl' ? 'reading-row-rtl' : 'reading-row')
  const [manualOrder, setManualOrder] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const [output, setOutput] = useState<'book' | 'separate'>('book')
  const [quality, setQuality] = useState<FramePdfQuality>('high')
  const [colorProfile, setColorProfile] = useState<FramePdfColorProfile>(() =>
    s.doc.colorManagement?.documentSpace === 'display-p3' || s.doc.colorManagement?.compositingSpace === 'display-p3'
      ? 'display-p3'
      : 'srgb',
  )
  const [includePageBackground, setIncludePageBackground] = useState(false)
  const [includeFrameTitles, setIncludeFrameTitles] = useState(false)
  const [renderAsBitmaps, setRenderAsBitmaps] = useState(false)
  const [includeComments, setIncludeComments] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [dropTarget, setDropTarget] = useState<string>()
  const drag = useRef<{ frameId: string; pointerId: number; target: HTMLButtonElement } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const restoreExportFocus = useRef(false)
  const selectAll = useRef<HTMLButtonElement>(null)
  const clear = useRef<HTMLButtonElement>(null)
  const focusAfterSelection = useRef<'select-all' | 'clear' | null>(null)
  const selectionTouched = useRef(false)
  const previousScope = useRef(scope)
  useModalOwnership(backdrop, closeButton)

  const pageId = scope === 'current-page' ? s.page : undefined
  const qualityScale = FRAME_PDF_SCALES[quality]
  const candidates = useMemo(
    () => collectExportablePdfFrames(s.doc, { pageId, rasterScale: qualityScale, renderAsBitmaps, includeFrameTitles }),
    [s.doc, pageId, qualityScale, renderAsBitmaps, includeFrameTitles],
  )
  const frames = useMemo(() => {
    const sorted = automaticOrder === 'reading-row' ? candidates : sortExportablePdfFrames(candidates, automaticOrder)
    if (!manualOrder) return sorted
    const rank = new Map(manualOrder.map((id, index) => [id, index]))
    return [...sorted].sort((a, b) => (rank.get(a.id) ?? manualOrder.length) - (rank.get(b.id) ?? manualOrder.length))
  }, [candidates, automaticOrder, manualOrder])
  const eligible = useMemo(() => new Set(candidates.filter(frame => !frame.blocked).map(frame => frame.id)), [candidates])
  const needle = query.trim().normalize('NFC').toLowerCase()
  const visible = useMemo(() => frames.filter(frame =>
    !needle || [frame.name, frame.pageName].some(name => name.normalize('NFC').toLowerCase().includes(needle)),
  ), [frames, needle])
  const visibleEligible = visible.filter(frame => eligible.has(frame.id))
  const [checkedIds, setCheckedIds] = useState(() => {
    const direct = s.selection.filter(id => eligible.has(id))
    return new Set(direct.length ? direct : eligible)
  })
  const maxBookFrames = maxPdfBookFrames()
  const selectedCount = [...checkedIds].filter(id => eligible.has(id)).length
  const visibleSelected = visibleEligible.filter(frame => checkedIds.has(frame.id)).length

  useEffect(() => {
    if (previousScope.current !== scope) {
      previousScope.current = scope
      setManualOrder(null)
      selectionTouched.current = false
      setCheckedIds(new Set(eligible))
      return
    }
    setCheckedIds(previous => {
      const kept = [...previous].filter(id => eligible.has(id))
      if (kept.length === previous.size && (kept.length || selectionTouched.current)) return previous
      return new Set(kept.length || selectionTouched.current ? kept : eligible)
    })
  }, [eligible, scope])

  // A filter or bulk action can disable the focused button.
  useEffect(() => {
    const target = focusAfterSelection.current
    if (!target) return
    focusAfterSelection.current = null
    const button = target === 'select-all' ? selectAll.current : clear.current
    if (button && !button.disabled) button.focus({ preventScroll: true })
    else closeButton.current?.focus({ preventScroll: true })
  }, [checkedIds])

  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  useEffect(() => {
    if (busy || !restoreExportFocus.current) return
    restoreExportFocus.current = false
    const modal = backdrop.current
    if (!modal || modal.contains(modal.ownerDocument.activeElement)) return
    const submit = submitButton.current
    const target = submit && !submit.disabled ? submit : closeButton.current
    target?.focus({ preventScroll: true })
  }, [busy])

  function checkFrames(ids: readonly string[], enabled: boolean) {
    selectionTouched.current = true
    setCheckedIds(previous => {
      const next = new Set(previous)
      for (const id of ids) {
        if (enabled) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  function moveFrame(source: string, target?: string) {
    if (!target || source === target || !eligible.has(source)) return
    const ids = frames.map(frame => frame.id)
    const from = ids.indexOf(source)
    const to = ids.indexOf(target)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, source)
    setManualOrder(ids)
    setStatus('')
  }

  function frameAtPoint(event: PointerEvent) {
    const row = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[data-pdf-frame-id]')
    return row && list.current?.contains(row) ? row.dataset.pdfFrameId : undefined
  }

  function dragScrollContainer(element: HTMLElement): HTMLElement {
    let current: HTMLElement | null = element
    while (current && current !== element.ownerDocument.body) {
      const overflowY = current.ownerDocument.defaultView?.getComputedStyle(current).overflowY
      if ((overflowY === 'auto' || overflowY === 'scroll') && current.scrollHeight > current.clientHeight + 1) {
        return current
      }
      current = current.parentElement
    }
    return element.closest<HTMLElement>('.dialog-body') ?? element
  }

  const clearDrag = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    setDropTarget(undefined)
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId)
      }
    } catch (error) {
      void error
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    window.addEventListener('blur', clearDrag)
    return () => {
      window.removeEventListener('blur', clearDrag)
      clearDrag()
    }
  }, [clearDrag])

  useEffect(() => {
    if (busy) clearDrag()
  }, [busy, clearDrag])

  function finishDrag(event: PointerEvent, drop = false) {
    const active = drag.current
    if (active?.pointerId !== event.pointerId) return
    drag.current = null
    setDropTarget(undefined)
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId)
      }
    } catch (error) {
      void error
    }
    if (drop && !busy) moveFrame(active.frameId, frameAtPoint(event))
  }

  const handleCancel = () => {
    clearDrag()
    const controller = abortRef.current
    abortRef.current = null
    controller?.abort()
    setBusy(false)
    setStatus('')
    onClose()
  }

  async function runExport() {
    if (abortRef.current || !selectedCount || selectedCount > maxBookFrames || !commitExportEdits(editor)) return
    const controller = new AbortController()
    const { doc, page } = editor.state
    const session = editor.sessionGeneration
    const unsubscribe = editor.subscribe(() => {
      if (editor.sessionGeneration !== session || editor.state.doc !== doc || editor.state.page !== page) controller.abort()
    })
    abortRef.current = controller
    restoreExportFocus.current = true
    setBusy(true)
    setStatus(tx('正在生成 PDF…', 'Generating PDF…'))
    try {
      const options = {
        frameIds: frames.filter(frame => eligible.has(frame.id) && checkedIds.has(frame.id)).map(frame => frame.id),
        pageId,
        order: manualOrder ? undefined : automaticOrder,
        includePageBackground,
        includeFrameTitles,
        renderAsBitmaps,
        includeComments,
        rasterScale: FRAME_PDF_SCALES[quality],
        colorProfile,
        signal: controller.signal,
      }
      let delivered: string
      let rasterCount: number
      if (output === 'book') {
        const result = await withDesktopProgress(() => exportFramesToPdfBook(doc, options), 0.2, controller.signal)
        controller.signal.throwIfAborted()
        if (abortRef.current !== controller) return
        rasterCount = result.rasterFallbackCount
        delivered = result.name
        if (desktop) {
          if (!desktop.exportProductFile) throw new Error(tx('桌面 PDF 保存入口不可用。', 'Desktop PDF saving is unavailable.'))
          const bytes = new Uint8Array(await result.blob.arrayBuffer())
          controller.signal.throwIfAborted()
          if (abortRef.current !== controller) return
          const saved = await desktop.exportProductFile({ kind: 'pdf', filename: result.name, bytes })
          if (abortRef.current !== controller) return
          if (saved.status === 'cancelled') { setStatus(''); return }
          if (saved.status !== 'ok') throw new Error(saved.message)
          delivered = saved.displayName
        } else {
          download(result.name, result.blob)
        }
      } else {
        const result = await withDesktopProgress(() => exportFramesToPdfFiles(doc, options), 0.2, controller.signal)
        controller.signal.throwIfAborted()
        if (abortRef.current !== controller) return
        rasterCount = result.rasterFallbackCount
        if (desktop) {
          if (!desktop.exportPdfSet) throw new Error(tx('桌面 PDF 文件夹保存入口不可用。', 'Desktop PDF folder saving is unavailable.'))
          const saved = await desktop.exportPdfSet({ filename: result.filename, files: result.files })
          if (abortRef.current !== controller) return
          if (saved.status === 'cancelled') { setStatus(''); return }
          if (saved.status !== 'ok') throw new Error(saved.message)
          delivered = saved.displayName
        } else {
          delivered = result.filename.replace(/\.pdf$/, '-PDFs.zip')
          const entries = Object.fromEntries(result.files.map(file => [file.filename, file.bytes]))
          const archive = zipSync(entries, { level: 0, mtime: new Date('1980-01-01T00:00:00Z') })
          download(delivered, new Blob([new Uint8Array(archive)], { type: 'application/zip' }))
        }
      }
      if (abortRef.current !== controller) return
      desktopPet.event('export')
      const rasterScale = FRAME_PDF_SCALES[quality]
      const zhCount = output === 'book' ? `${selectedCount} 页` : `${selectedCount} 个 PDF 文件`
      const zhRaster = rasterCount ? `，${rasterCount} 项使用 ${rasterScale}× 位图` : ''
      const zhNotice = `已导出 ${delivered}（${zhCount}${zhRaster}）`
      editor.notify(zhNotice, {
        key: 'pdfFramesExported',
        delivered,
        output,
        count: selectedCount,
        rasterCount,
        rasterScale,
      })
      onClose()
    } catch (error) {
      if (abortRef.current !== controller) return
      setStatus(controller.signal.aborted
        ? tx('文档已切换，请重新导出。', 'The document changed. Export again.')
        : error instanceof Error ? error.message : tx('PDF 导出失败。', 'PDF export failed.'))
    } finally {
      unsubscribe()
      if (abortRef.current === controller) {
        abortRef.current = null
        setBusy(false)
      }
    }
  }

  const dialog = (
    <div
      ref={backdrop}
      className="modal-backdrop"
      onPointerDown={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) handleCancel()
      }}
    >
      <section
        className="remote-modal dialog-structured export-frames-pdf-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tx('将画框导出为 PDF', 'Export frames to PDF')}
        tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, handleCancel)}
      >
        <header className="dialog-header">
          <div className="dialog-header-title">
            <h2>{tx('将画框导出为 PDF', 'Export frames to PDF')}</h2>
          </div>
          <button
            ref={closeButton}
            type="button"
            className="dialog-close-btn"
            aria-label={tx('关闭多页 PDF 导出', 'Close multi-page PDF export')}
            onClick={handleCancel}
          >
            ×
          </button>
        </header>

        <div className="dialog-body">
          <fieldset className="dialog-card" disabled={busy}>
            <div className="dialog-grid-2">
              <div className="dialog-field">
                <span>{tx('范围', 'Scope')}</span>
                <AppSelect
                  ariaLabel={tx('导出画框范围', 'Frame export scope')}
                  value={scope}
                  disabled={busy}
                  triggerTestId="export-frames-pdf-scope"
                  menuTestId="export-frames-pdf-scope-menu"
                  options={[
                    { value: 'current-page', label: tx('当前页面画框', 'Current page frames') },
                    { value: 'all-pages', label: tx('文档全部页面画框', 'All pages in document') },
                  ]}
                  onChange={value => {
                    setScope(value)
                    setManualOrder(null)
                    setStatus('')
                  }}
                />
              </div>
              <div className="dialog-field">
                <span>{tx('页面顺序', 'Page order')}</span>
                <AppSelect
                  ariaLabel={tx('PDF 页面顺序', 'PDF page order')}
                  value={manualOrder ? 'manual' : automaticOrder}
                  disabled={busy}
                  triggerTestId="export-frames-pdf-order"
                  menuTestId="export-frames-pdf-order-menu"
                  options={[
                    { value: 'reading-row', label: tx('从左到右、从上到下', 'Left to right, top to bottom') },
                    ...(sketchFrameOrder === 'rtl' || automaticOrder === 'reading-row-rtl'
                      ? [{ value: 'reading-row-rtl', label: tx('从右到左、从上到下', 'Right to left, top to bottom') }] : []),
                    { value: 'reading-column', label: tx('从上到下、从左到右', 'Top to bottom, left to right') },
                    { value: 'layer-order', label: tx('图层列表顺序', 'Layer list order') },
                    { value: 'reverse-layer-order', label: tx('图层列表逆序', 'Reverse layer order') },
                    { value: 'manual', label: tx('手动排序', 'Manual order') },
                  ]}
                  onChange={value => {
                    if (value === 'manual') setManualOrder(frames.map(frame => frame.id))
                    else {
                      setAutomaticOrder(value as FramePdfOrder)
                      setManualOrder(null)
                    }
                    setStatus('')
                  }}
                />
              </div>
              <div className="dialog-field">
                <span>{tx('保存为', 'Save as')}</span>
                <AppSelect
                  ariaLabel={tx('保存为', 'Save as')}
                  value={output}
                  disabled={busy}
                  triggerTestId="export-frames-pdf-output"
                  menuTestId="export-frames-pdf-output-menu"
                  options={[
                    { value: 'book', label: tx('单个多页 PDF', 'One multi-page PDF') },
                    { value: 'separate', label: desktop
                      ? tx('独立 PDF（保存到新文件夹）', 'Separate PDFs in a new folder')
                      : tx('独立 PDF（ZIP 下载）', 'Separate PDFs in a ZIP') },
                  ]}
                  onChange={value => {
                    setOutput(value)
                    setStatus('')
                  }}
                />
              </div>
              <div className="dialog-field">
                <span>{tx('位图回退分辨率', 'Raster fallback resolution')}</span>
                <AppSelect
                  ariaLabel={tx('位图回退分辨率', 'Raster fallback resolution')}
                  value={quality}
                  disabled={busy}
                  triggerTestId="export-frames-pdf-quality"
                  menuTestId="export-frames-pdf-quality-menu"
                  options={[
                    { value: 'high', label: tx('高（2×）', 'High (2×)') },
                    { value: 'medium', label: tx('中（1.5×）', 'Medium (1.5×)') },
                    { value: 'low', label: tx('低（1×）', 'Low (1×)') },
                  ]}
                  onChange={value => {
                    setQuality(value as FramePdfQuality)
                    setStatus('')
                  }}
                />
              </div>
              <div className="dialog-field">
                <span>{tx('色彩配置', 'Color profile')}</span>
                <AppSelect<FramePdfColorProfile>
                  ariaLabel={tx('色彩配置', 'Color profile')}
                  value={colorProfile}
                  disabled={busy}
                  triggerTestId="export-frames-pdf-color-profile"
                  menuTestId="export-frames-pdf-color-profile-menu"
                  options={[
                    { value: 'srgb', label: 'sRGB' },
                    { value: 'display-p3', label: 'Display P3' },
                  ]}
                  onChange={value => {
                    setColorProfile(value)
                    setStatus('')
                  }}
                />
              </div>
            </div>

            <label className="pdf-background">
              <input type="checkbox" checked={includePageBackground}
                onChange={event => setIncludePageBackground(event.target.checked)} />
              {tx('透明画框衬底页面背景色', 'Fill transparent frames with page background')}
            </label>
            <label className="pdf-option">
              <input type="checkbox" data-testid="export-frames-pdf-titles" checked={includeFrameTitles}
                aria-label={tx('包含画框标题', 'Include frame titles')}
                onChange={event => setIncludeFrameTitles(event.target.checked)} />
              {tx('包含画框标题', 'Include frame titles')}
            </label>
            <label className="pdf-option">
              <input type="checkbox" data-testid="export-frames-pdf-bitmaps" checked={renderAsBitmaps}
                aria-label={tx('栅格化为位图', 'Render as bitmaps')}
                onChange={event => setRenderAsBitmaps(event.target.checked)} />
              {tx('栅格化为位图', 'Render as bitmaps')}
            </label>
            <label className="pdf-option">
              <input type="checkbox" data-testid="export-frames-pdf-comments" checked={includeComments}
                aria-label={tx('包含评论', 'Include comments')}
                onChange={event => setIncludeComments(event.target.checked)} />
              {tx('包含评论', 'Include comments')}
            </label>
          </fieldset>

          <fieldset className="dialog-card" disabled={busy}>
            <label className="dialog-field">
              <span>{tx('搜索画框或页面', 'Search frames or pages')}</span>
              <input type="search" value={query} onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Escape' && query && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault()
                    event.stopPropagation()
                    setQuery('')
                  }
                }} />
            </label>
            <div className="pdf-list-toolbar">
              <span role="status" aria-live="polite">
                {tx(`匹配 ${visible.length} / ${frames.length}，已选 ${selectedCount}`, `${visible.length} of ${frames.length} matched · ${selectedCount} selected`)}
              </span>
              <div>
                <button
                  ref={selectAll}
                  type="button"
                  className="dialog-btn"
                  disabled={visibleSelected === visibleEligible.length}
                  onClick={() => {
                    focusAfterSelection.current = 'clear'
                    checkFrames(visibleEligible.map(frame => frame.id), true)
                  }}
                >
                  {needle ? tx('选择匹配项', 'Select matches') : tx('全选', 'Select all')}
                </button>
                <button
                  ref={clear}
                  type="button"
                  className="dialog-btn"
                  disabled={!visibleSelected}
                  onClick={() => {
                    focusAfterSelection.current = 'select-all'
                    checkFrames(visibleEligible.map(frame => frame.id), false)
                  }}
                >
                  {needle ? tx('清除匹配项', 'Clear matches') : tx('清空', 'Clear')}
                </button>
              </div>
            </div>

            {visible.length === 0 ? (
              <p className="dialog-status-note">
                {frames.length
                  ? tx('没有匹配的画框。', 'No frames match this search.')
                  : tx('当前范围内没有可见的顶层画框。', 'No visible top-level frames in this scope.')}
              </p>
            ) : (
              <div
                ref={list}
                className="pdf-frames-list"
                role="group"
                aria-label={tx('待导出画框', 'Frames to export')}
                onPointerMove={event => {
                  const active = drag.current
                  if (active?.pointerId !== event.pointerId) return
                  const scroller = dragScrollContainer(event.currentTarget)
                  const bounds = scroller.getBoundingClientRect()
                  if (event.clientX >= bounds.left && event.clientX <= bounds.right) {
                    if (event.clientY < bounds.top + 16) scroller.scrollTop -= 12
                    else if (event.clientY > bounds.bottom - 16) scroller.scrollTop += 12
                  }
                  const target = frameAtPoint(event)
                  setDropTarget(target === active.frameId ? undefined : target)
                }}
                onPointerUp={event => finishDrag(event, true)}
                onPointerCancel={finishDrag}
                onLostPointerCapture={finishDrag}
              >
                {visible.map((frame, index) => (
                  <div
                    className="pdf-frame-row"
                    key={frame.id}
                    data-pdf-frame-id={frame.id}
                    data-drop-target={dropTarget === frame.id || undefined}
                  >
                    <label className="pdf-frame-name">
                      <input
                        type="checkbox"
                        disabled={!!frame.blocked}
                        aria-label={frame.name}
                        checked={eligible.has(frame.id) && checkedIds.has(frame.id)}
                        onChange={event => checkFrames([frame.id], event.target.checked)}
                      />
                      <span>
                        <strong>{frame.name}</strong>
                        {scope === 'all-pages' && <small>{frame.pageName}</small>}
                      </span>
                    </label>
                    <span className="pdf-frame-metadata">
                      <span>{frame.width} × {frame.height} pt</span>
                      <span className="dialog-badge">
                        {frame.blocked ? tx('不可导出', 'Unavailable') : frame.vectorIssues.length || frame.rasterFallback
                          ? tx('位图', 'Raster') : tx('矢量', 'Vector')}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="dialog-btn pdf-reorder"
                      data-testid="pdf-frame-reorder"
                      disabled={!!frame.blocked || visible.length < 2}
                      title={tx('拖动排序，或用 ↑ / ↓ 移动', 'Drag to reorder, or press ↑ / ↓ to move')}
                      aria-label={tx(`调整 ${frame.name} 的顺序，使用方向键`, `Reorder ${frame.name} with the arrow keys`)}
                      onPointerDown={event => {
                        if (busy || drag.current || event.button !== 0 || !event.isPrimary) return
                        event.currentTarget.setPointerCapture?.(event.pointerId)
                        drag.current = { frameId: frame.id, pointerId: event.pointerId, target: event.currentTarget }
                      }}
                      onLostPointerCapture={event => finishDrag(event)}
                      onLostPointerCaptureCapture={event => finishDrag(event)}
                      onKeyDown={event => {
                        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                        event.preventDefault()
                        moveFrame(frame.id, visible[index + (event.key === 'ArrowUp' ? -1 : 1)]?.id)
                      }}
                    >
                      <span aria-hidden="true">⠿</span>
                    </button>
                    {frame.blocked && (
                      <p className="pdf-frame-block">
                        {tx(...BLOCK_LABELS[frame.blocked])}
                        {frame.blocked === 'raster-scale' && frame.maxRasterScale !== undefined
                          ? tx(`（≤ ${frame.maxRasterScale}×）`, ` (≤ ${frame.maxRasterScale}×)`)
                          : ''}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </fieldset>
        </div>

        <footer className="dialog-footer">
          <p className="dialog-status-note pdf-status" role="status" aria-live="polite">
            {selectedCount > maxBookFrames
              ? tx(`每次最多可导出 ${maxBookFrames} 个画框。`, `Select up to ${maxBookFrames} frames per export.`)
              : status}
          </p>
          <div className="dialog-footer-end">
            <button type="button" className="dialog-btn" onClick={handleCancel}>
              {tx('取消', 'Cancel')}
            </button>
            <button
              ref={submitButton}
              type="button"
              className="dialog-btn primary"
              data-testid="export-frames-pdf-submit"
              disabled={busy || !selectedCount || selectedCount > maxBookFrames}
              onClick={() => void runExport()}
            >
              {output === 'book'
                ? tx(`导出 ${selectedCount} 页 PDF…`, `Export ${selectedCount}-page PDF…`)
                : tx(`保存 ${selectedCount} 个 PDF…`, `Save ${selectedCount} PDFs…`)}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
  return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog
}
