import { NumericDraftControl } from './NumericDraftControl'
import { createPortal } from 'react-dom'
import { recordLocalError } from './local-diagnostics'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { desktopBridge } from './desktop'
import { withDesktopProgress } from './desktop-progress'
import type { Editor } from './engine'
import { commitExportEdits } from './export-ownership'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { bytesToDataUrl, readBlobBytes, utf8ByteLength } from './shared/encoding'
import { AppSelect, type AppSelectOption } from './AppSelect'
import {
  buildPrintableHtmlDocument,
  collectPrintableSheets,
  loadPageSetup,
  normalizePageSetup,
  pageDimensionsMm,
  pageSetupNumericDrafts,
  PAPER_SIZES_MM,
  runWebPrintFallback,
  savePageSetup,
  toDesktopPrintRequest,
  type PageSetupConfig,
  type PrintMarginPreset,
  type PrintOrientation,
  type PrintPaperPreset,
  type PrintScaleMode,
  type PrintScope,
  type RenderedPrintSheet,
} from './print-setup'

async function blobToDataUrl(blob: Blob): Promise<string> {
  return bytesToDataUrl(await readBlobBytes(blob), blob.type || 'image/png')
}

/** Thumbnail cards are ~100 CSS px wide. Rasterizing a full 2x print sheet
 * for each card would repeat the expensive document load/render before the
 * user even asks to print, so previews use a bounded long edge. */
const PRINT_PREVIEW_MAX_EDGE = 512
/** Mirrors the host's validated printable-document limit. */
const PRINT_HTML_BYTE_LIMIT = 32 * 1024 * 1024

function printPreviewScale(plan: ReturnType<typeof collectPrintableSheets>[number]): number {
  // Whole-page plans report placeholder dimensions; one page is already plenty
  // for a thumbnail and can be large, so use half design scale.
  if (plan.id.startsWith('page:')) return 0.5
  const edge = Math.max(plan.width, plan.height)
  if (!Number.isFinite(edge) || edge <= 0) return 1
  return Math.min(2, Math.max(0.05, PRINT_PREVIEW_MAX_EDGE / edge))
}

function createPrintRequestId(): string {
  const source = typeof crypto !== 'undefined' ? crypto : undefined
  if (source && typeof source.randomUUID === 'function') return source.randomUUID()
  return `print_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

export type PrintDialogMode = 'page-setup' | 'print'

export function PrintDialog({
  editor,
  initialMode = 'print',
  onClose,
  onModeChange,
  renderSheet,
}: {
  editor: Editor
  initialMode?: PrintDialogMode
  onClose: () => void
  onModeChange?: (mode: PrintDialogMode) => void
  renderSheet?: (
    plan: ReturnType<typeof collectPrintableSheets>[number],
    signal: AbortSignal,
  ) => Promise<RenderedPrintSheet>
}) {
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
  const { locale, uiMode } = useInterfacePreferences()
  const tx = (zh: string, en: string) => (locale === 'en' ? en : zh)

  const [mode, setMode] = useState<PrintDialogMode>(initialMode)
  useEffect(() => { setMode(initialMode) }, [initialMode])
  const [setup, setSetup] = useState<PageSetupConfig>(() => loadPageSetup())
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>(() => pageSetupNumericDrafts(setup))
  const [scope, setScope] = useState<PrintScope>(() => {
    const frames = collectPrintableSheets(s.doc, s.page, s.selection, 'page-frames', uiMode === 'figma')
    if (frames.length > 0) return 'page-frames'
    if (s.selection.length > 0) return 'selection'
    return 'current-page'
  })
  const [busy, setBusy] = useState(false)
  const [printers, setPrinters] = useState<Array<{ name: string; isDefault?: boolean }>>([])
  const [printerName, setPrinterName] = useState('')
  const [status, setStatus] = useState('')
  const [previews, setPreviews] = useState<RenderedPrintSheet[]>([])
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [previewNonce, setPreviewNonce] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  const hostRequestRef = useRef<string | null>(null)
  const webCleanupRef = useRef<(() => void) | null>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useModalOwnership(backdrop, closeButton)

  const plans = useMemo(
    () => collectPrintableSheets(s.doc, s.page, s.selection, scope, uiMode === 'figma'),
    [s.doc, s.page, s.selection, scope, uiMode],
  )
  const dims = useMemo(() => pageDimensionsMm(setup), [setup])
  const desktop = desktopBridge()

  useEffect(() => {
    if (mode !== 'print' || !desktop?.listPrinters) return
    let active = true
    void desktop.listPrinters().then(result => {
      if (!active || result.status !== 'ok') return
      const list = Array.isArray(result.printers) ? result.printers : []
      setPrinters(list)
      setPrinterName(current => current || list.find(item => item.isDefault)?.name || list[0]?.name || '')
    }).catch(error => { recordLocalError('desktop', error) })
    return () => { active = false }
  }, [desktop, mode])

  useEffect(() => () => {
    abortRef.current?.abort()
    abortRef.current = null
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    const requestId = hostRequestRef.current
    hostRequestRef.current = null
    if (requestId) void desktopBridge()?.cancelPrintDocument?.(requestId).catch(error => { recordLocalError('desktop', error) })
    webCleanupRef.current?.()
    webCleanupRef.current = null
  }, [])

  const applySetup = useCallback((next: PageSetupConfig) => {
    setSetup(next)
    setNumericDrafts(pageSetupNumericDrafts(next))
  }, [])
  const updateSetup = useCallback((patch: Partial<PageSetupConfig>) => {
    const next = normalizePageSetup({ ...setup, ...patch })
    const nextDrafts = pageSetupNumericDrafts(next)
    const touchedKeys = new Set<string>()
    if ('customWidthMm' in patch || ('paperSize' in patch && patch.paperSize !== setup.paperSize)) touchedKeys.add('customWidthMm')
    if ('customHeightMm' in patch || ('paperSize' in patch && patch.paperSize !== setup.paperSize)) touchedKeys.add('customHeightMm')
    if ('scalePercent' in patch || ('scaleMode' in patch && patch.scaleMode !== setup.scaleMode)) touchedKeys.add('scalePercent')
    if ('marginsMm' in patch || ('marginPreset' in patch && patch.marginPreset !== setup.marginPreset)) {
      touchedKeys.add('margin-top')
      touchedKeys.add('margin-right')
      touchedKeys.add('margin-bottom')
      touchedKeys.add('margin-left')
    }
    if (next.customWidthMm !== setup.customWidthMm) touchedKeys.add('customWidthMm')
    if (next.customHeightMm !== setup.customHeightMm) touchedKeys.add('customHeightMm')
    if (next.scalePercent !== setup.scalePercent) touchedKeys.add('scalePercent')
    for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
      if (next.marginsMm[edge] !== setup.marginsMm[edge]) touchedKeys.add(`margin-${edge}`)
    }
    setSetup(next)
    if (touchedKeys.size > 0) {
      setNumericDrafts(prev => {
        const updated = { ...prev }
        for (const key of touchedKeys) updated[key] = nextDrafts[key]
        return updated
      })
    }
    setStatus('')
  }, [setup])
  const collectDraftSetup = (): PageSetupConfig => {
    const valueOf = (key: string, fallback: number) => {
      const draft = numericDrafts[key]
      if (draft === undefined) return fallback
      const trimmed = draft.trim()
      const parsed = trimmed === '' ? NaN : Number(trimmed)
      return Number.isFinite(parsed) ? parsed : fallback
    }
    return normalizePageSetup({
      ...setup,
      customWidthMm: valueOf('customWidthMm', setup.customWidthMm),
      customHeightMm: valueOf('customHeightMm', setup.customHeightMm),
      scalePercent: valueOf('scalePercent', setup.scalePercent),
      marginsMm: {
        top: valueOf('margin-top', setup.marginsMm.top),
        right: valueOf('margin-right', setup.marginsMm.right),
        bottom: valueOf('margin-bottom', setup.marginsMm.bottom),
        left: valueOf('margin-left', setup.marginsMm.left),
      },
    })
  }
  const switchMode = (next: PrintDialogMode) => {
    applySetup(collectDraftSetup())
    setMode(next)
    onModeChange?.(next)
  }

  const commitNumericDraft = (
    key: string,
    raw: string,
    apply: (value: number, current: PageSetupConfig) => Partial<PageSetupConfig>,
    read: (next: PageSetupConfig) => number,
  ) => {
    const trimmed = raw.trim()
    const value = trimmed === '' ? NaN : Number(trimmed)
    if (!Number.isFinite(value)) {
      setNumericDrafts(prev => ({ ...prev, [key]: String(read(setup)) }))
      return
    }
    const next = normalizePageSetup({ ...setup, ...apply(value, setup) })
    const nextDrafts = pageSetupNumericDrafts(next)
    setSetup(next)
    setNumericDrafts(prev => {
      const updated = { ...prev, [key]: nextDrafts[key] ?? String(read(next)) }
      for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
        if (next.marginsMm[edge] !== setup.marginsMm[edge]) updated[`margin-${edge}`] = nextDrafts[`margin-${edge}`]
      }
      return updated
    })
    setStatus('')
  }
  const numericKeyDown = (commit: (raw: string) => void) => (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key !== 'Enter') return
    event.preventDefault()
    commit(event.currentTarget.value)
  }

  const renderAllSheets = useCallback(async (
    signal: AbortSignal,
    onProgress?: (ratio: number) => void,
    options: {
      scale?: number | 'preview'
      onSheet?: (sheet: RenderedPrintSheet) => void
      transparentBackground?: boolean
    } = {},
  ): Promise<RenderedPrintSheet[]> => {
    if (!plans.length) throw new Error(tx('当前范围没有可打印内容', 'No printable content in the selected scope.'))
    const rendered: RenderedPrintSheet[] = []
    const deliver = (sheet: RenderedPrintSheet, index: number) => {
      rendered.push(sheet)
      options.onSheet?.(sheet)
      onProgress?.(0.1 + (0.7 * (index + 1)) / plans.length)
    }
    if (renderSheet) {
      for (const [index, plan] of plans.entries()) {
        if (signal.aborted) throw new Error(tx('打印已取消', 'Printing cancelled'))
        const sheet = await renderSheet(plan, signal)
        if (signal.aborted) throw new Error(tx('打印已取消', 'Printing cancelled'))
        deliver(sheet, index)
      }
      return rendered
    }
    const { createExportSession } = await import('./export')
    if (signal.aborted) throw new Error(tx('打印已取消', 'Printing cancelled'))
    const colorOutput = s.doc.colorManagement
      ? { space: 'srgb' as const, toneMap: 'clip' as const, bitDepth: 8 as const }
      : undefined
    // One session per run reuses the worker's loaded document across sheets.
    // A fresh KernelClient per sheet would resend the full document N times.
    const session = createExportSession(s.doc, signal)
    try {
      for (const [index, plan] of plans.entries()) {
        if (signal.aborted) throw new Error(tx('打印已取消', 'Printing cancelled'))
        // Exact CPU/vector rendering, never a low-res canvas capture. Preview
        // cards use a bounded edge; actual printing keeps 2x print density.
        const scale = options.scale === 'preview' ? printPreviewScale(plan) : options.scale ?? 2
        // Unchecked "Print backgrounds" must also omit frame/artboard fills
        // from the rendered sheet raster, not only the HTML page background.
        const exportTarget = options.transparentBackground
          ? { ...plan.target, transparentBackground: true }
          : plan.target
        const asset = await session.exportImage(
          plan.pageId,
          'png',
          scale,
          colorOutput,
          exportTarget,
        )
        if (signal.aborted) throw new Error(tx('打印已取消', 'Printing cancelled'))
        if (!asset.blob.size) throw new Error(tx(`无法渲染「${plan.title}」`, `Could not render "${plan.title}".`))
        const dataUrl = await blobToDataUrl(asset.blob)
        const logicalWidth = asset.width && scale > 0 ? asset.width / scale : plan.width
        const logicalHeight = asset.height && scale > 0 ? asset.height / scale : plan.height
        deliver({
          id: plan.id,
          title: plan.title,
          pageName: plan.pageName,
          dataUrl,
          width: logicalWidth,
          height: logicalHeight,
        }, index)
      }
      return rendered
    } finally {
      session.dispose()
    }
  }, [plans, renderSheet, s.doc, locale])

  // Artboard thumbnails are part of the print preview, not a separate action:
  // render them as soon as the print range is known so the cards never show an
  // unexplained blank placeholder. Failures are reported instead of leaving a
  // blank page that looks printable.
  useEffect(() => {
    if (mode !== 'print' || !plans.length) {
      previewAbortRef.current?.abort()
      previewAbortRef.current = null
      setPreviewBusy(false)
      setPreviewError('')
      if (!plans.length) setPreviews([])
      return
    }
    previewAbortRef.current?.abort()
    const controller = new AbortController()
    previewAbortRef.current = controller
    let alive = true
    setPreviewBusy(true)
    setPreviewError('')
    setPreviews([])
    void (async () => {
      try {
        await renderAllSheets(controller.signal, undefined, {
          scale: 'preview',
          transparentBackground: !setup.printBackground,
          onSheet: sheet => {
            if (!alive || controller.signal.aborted) return
            setPreviews(previous => [...previous.filter(item => item.id !== sheet.id), sheet])
          },
        })
      } catch (error) {
        if (alive && !controller.signal.aborted) {
          const message = error instanceof Error ? error.message : String(error)
          setPreviewError(tx(`打印预览生成失败：${message}`, `Print preview failed: ${message}`))
        }
      } finally {
        if (previewAbortRef.current === controller) previewAbortRef.current = null
        if (alive) setPreviewBusy(false)
      }
    })()
    return () => {
      alive = false
      controller.abort()
      if (previewAbortRef.current === controller) previewAbortRef.current = null
    }
  }, [mode, plans, renderAllSheets, previewNonce, locale, setup.printBackground])

  const closeDialog = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    const requestId = hostRequestRef.current
    hostRequestRef.current = null
    if (requestId) void desktopBridge()?.cancelPrintDocument?.(requestId).catch(error => { recordLocalError('desktop', error) })
    setBusy(false)
    setPreviewBusy(false)
    onClose()
  }, [onClose])

  async function executePrint(outputMode: 'print' | 'pdf') {
    if (busy || !plans.length) return
    if (!commitExportEdits(editor)) return
    const session = editor.sessionGeneration
    const documentRef = editor.state.doc
    const documentChanged = () => editor.sessionGeneration !== session || editor.state.doc !== documentRef
    const printSetup = collectDraftSetup()
    applySetup(printSetup)
    savePageSetup(printSetup)
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    setPreviewBusy(false)
    setPreviewError('')
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const requestId = createPrintRequestId()
    hostRequestRef.current = requestId
    let sessionChanged = false
    const stopSessionWatch = editor.subscribe(() => {
      if (!documentChanged()) return
      sessionChanged = true
      controller.abort()
      const pendingRequest = hostRequestRef.current
      if (pendingRequest) {
        hostRequestRef.current = null
        void desktopBridge()?.cancelPrintDocument?.(pendingRequest).catch(error => { recordLocalError('desktop', error) })
      }
    })
    setBusy(true)
    setStatus(
      outputMode === 'pdf'
        ? tx('正在生成打印 PDF…', 'Generating print PDF…')
        : tx('正在准备打印页…', 'Preparing print sheets…'),
    )
    try {
      const sheets = await withDesktopProgress(async report => {
        let prepared = 0
        const rendered = await renderAllSheets(controller.signal, report, {
          transparentBackground: !printSetup.printBackground,
          onSheet: () => {
            if (controller.signal.aborted || documentChanged()) return
            prepared += 1
            setStatus(outputMode === 'pdf'
              ? tx(`正在生成打印 PDF… ${prepared}/${plans.length}`, `Generating print PDF… ${prepared}/${plans.length}`)
              : tx(`正在准备打印页… ${prepared}/${plans.length}`, `Preparing print sheets… ${prepared}/${plans.length}`))
          },
        })
        if (controller.signal.aborted || documentChanged()) return rendered
        setPreviews(rendered)
        report(0.85)
        const html = buildPrintableHtmlDocument(rendered, printSetup, s.doc.name)
        if (utf8ByteLength(html) > PRINT_HTML_BYTE_LIMIT) {
          throw new Error(tx(
            '打印内容超过 32 MiB 上限。请缩小打印范围或降低缩放比例后重试。',
            'Printable content exceeds the 32 MiB limit. Reduce the print scope or scale and try again.',
          ))
        }
        if (documentChanged()) {
          controller.abort()
          return rendered
        }
        if (desktop?.printDocument) {
          const request = toDesktopPrintRequest(printSetup, {
            mode: outputMode,
            html,
            filename: `${s.doc.name || 'Untitled'}.pdf`,
            requestId,
            ...(outputMode === 'print' && printerName ? { deviceName: printerName } : {}),
          })
          const result = await desktop.printDocument(request)
          if (controller.signal.aborted || documentChanged()) return rendered
          if (result.status === 'cancelled') {
            setStatus(tx('已取消打印', 'Print cancelled.'))
          } else if (result.status === 'ok') {
            setStatus(
              outputMode === 'pdf'
                ? tx(`已保存打印 PDF：${result.displayName || 'output.pdf'}`, `Saved print PDF: ${result.displayName || 'output.pdf'}`)
                : tx(`已发送 ${rendered.length} 页到打印机`, `Sent ${rendered.length} sheet(s) to printer.`),
            )
          } else {
            setStatus(result.message)
          }
          return rendered
        }
        // Web fallback: cleanly frame exact rendered sheets via @media print and window.print().
        webCleanupRef.current?.()
        webCleanupRef.current = runWebPrintFallback(rendered, printSetup)
        setStatus(tx(`已调用浏览器打印（共 ${rendered.length} 页）`, `Opened browser print dialog (${rendered.length} sheet(s)).`))
        return rendered
      }, 0.1, controller.signal)
      if (sessionChanged || documentChanged()) {
        setStatus(tx('文档已切换，请重新打印。', 'The document changed. Print again.'))
      } else if (!controller.signal.aborted && !sheets.length) {
        setStatus(tx('没有可打印内容', 'Nothing to print.'))
      }
    } catch (error) {
      if (sessionChanged || documentChanged()) {
        setStatus(tx('文档已切换，请重新打印。', 'The document changed. Print again.'))
      } else if (!controller.signal.aborted) {
        setStatus(error instanceof Error ? error.message : String(error))
      }
    } finally {
      stopSessionWatch()
      if (hostRequestRef.current === requestId) hostRequestRef.current = null
      if (abortRef.current === controller) {
        abortRef.current = null
        setBusy(false)
      }
    }
  }

  const paperSizeOptions: AppSelectOption<PrintPaperPreset>[] = [
    ...(Object.keys(PAPER_SIZES_MM) as Exclude<PrintPaperPreset, 'custom'>[]).map(key => ({
      value: key as PrintPaperPreset,
      label: PAPER_SIZES_MM[key].label,
    })),
    { value: 'custom', label: tx('自定义尺寸 (mm)', 'Custom size (mm)') },
  ]
  const orientationOptions: AppSelectOption<PrintOrientation>[] = [
    { value: 'portrait', label: tx('纵向', 'Portrait') },
    { value: 'landscape', label: tx('横向', 'Landscape') },
  ]
  const marginOptions: AppSelectOption<PrintMarginPreset>[] = [
    { value: 'default', label: tx('默认 (10 mm)', 'Default (10 mm)') },
    { value: 'minimum', label: tx('窄边距 (5 mm)', 'Minimum (5 mm)') },
    { value: 'none', label: tx('无边距 (0 mm)', 'None (0 mm)') },
    { value: 'custom', label: tx('自定义 (mm)', 'Custom (mm)') },
  ]
  const scaleOptions: AppSelectOption<PrintScaleMode>[] = [
    { value: 'fit', label: tx('适应纸张', 'Fit to page') },
    { value: 'actual', label: tx('实际大小 (100%)', 'Actual size (100%)') },
    { value: 'custom', label: tx('自定义比例', 'Custom scale') },
  ]
  const scopeOptions: AppSelectOption<PrintScope>[] = [
    { value: 'page-frames', label: tx('当前页面全部画板（分页）', 'All artboards on current page') },
    { value: 'all-frames', label: tx('文档全部画板（分页）', 'All artboards in document') },
    { value: 'current-page', label: tx('当前整页', 'Current page') },
    { value: 'selection', label: tx('当前选区', 'Current selection'), disabled: !s.selection.length },
  ]

  return createPortal(
    <div
      ref={backdrop}
      className="modal-backdrop"
      onPointerDown={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget && event.button === 0 && event.isPrimary !== false) closeDialog()
      }}
    >
      <section
        className="remote-modal dialog-structured print-dialog"
        data-testid="print-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'page-setup' ? tx('打印设置', 'Page Setup') : tx('打印文档', 'Print Document')}
        tabIndex={-1}
        style={{ width: 'min(620px, 94vw)', maxHeight: 'min(740px, 92vh)' }}
        onKeyDown={event => {
          const mod = event.metaKey || event.ctrlKey
          if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'p' &&
              !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault()
            event.stopPropagation()
            if (!busy && !event.repeat) switchMode('print')
            return
          }
          modalKeyDown(event, closeDialog)
        }}
      >
        <header className="dialog-header">
          <div className="dialog-header-title">
            <h2>{mode === 'page-setup' ? tx('打印设置', 'Page Setup') : tx('打印', 'Print')}</h2>
            <span className="dialog-badge">
              {dims.widthMm} × {dims.heightMm} mm · {plans.length} {tx('页', plans.length === 1 ? 'sheet' : 'sheets')}
            </span>
          </div>
          <button
            ref={closeButton}
            type="button"
            className="dialog-close-btn"
            aria-label={tx('关闭打印对话框', 'Close print dialog')}
            onClick={closeDialog}
          >
            ×
          </button>
        </header>

        <div className="dialog-body">
          <fieldset className="dialog-card" disabled={busy}>
            <legend>{tx('纸张与方向', 'Paper & Orientation')}</legend>
            <div className="dialog-grid-2">
              <div className="dialog-field">
                <span>{tx('纸张尺寸', 'Paper size')}</span>
                <AppSelect
                  value={setup.paperSize}
                  options={paperSizeOptions}
                  onChange={paperSize => updateSetup({ paperSize })}
                  ariaLabel={tx('纸张尺寸', 'Paper size')}
                  triggerTestId="print-paper-size"
                  menuTestId="print-paper-size-menu"
                  minMenuWidth={200}
                />
              </div>

              <div className="dialog-field">
                <span>{tx('方向', 'Orientation')}</span>
                <AppSelect
                  value={setup.orientation}
                  options={orientationOptions}
                  onChange={orientation => updateSetup({ orientation })}
                  ariaLabel={tx('纸张方向', 'Orientation')}
                  triggerTestId="print-orientation"
                  menuTestId="print-orientation-menu"
                />
              </div>
            </div>

            {setup.paperSize === 'custom' && (
              <div className="dialog-grid-2" style={{ marginTop: 8 }}>
                <label className="dialog-field">
                  <span>{tx('宽度 (mm)', 'Width (mm)')}</span>
                  <NumericDraftControl
                    aria-label={tx('自定义纸张宽度', 'Custom paper width')}
                    min={50}
                    max={1000}
                    value={numericDrafts.customWidthMm ?? String(setup.customWidthMm)}
                    onValue={value => setNumericDrafts(prev => ({ ...prev, customWidthMm: value }))}
                    onBlur={event => commitNumericDraft('customWidthMm', event.currentTarget.value,
                      (value) => ({ customWidthMm: value }), next => next.customWidthMm)}
                    onKeyDown={numericKeyDown(raw => commitNumericDraft('customWidthMm', raw,
                      (value) => ({ customWidthMm: value }), next => next.customWidthMm))}
                  />
                </label>
                <label className="dialog-field">
                  <span>{tx('高度 (mm)', 'Height (mm)')}</span>
                  <NumericDraftControl
                    aria-label={tx('自定义纸张高度', 'Custom paper height')}
                    min={50}
                    max={1000}
                    value={numericDrafts.customHeightMm ?? String(setup.customHeightMm)}
                    onValue={value => setNumericDrafts(prev => ({ ...prev, customHeightMm: value }))}
                    onBlur={event => commitNumericDraft('customHeightMm', event.currentTarget.value,
                      (value) => ({ customHeightMm: value }), next => next.customHeightMm)}
                    onKeyDown={numericKeyDown(raw => commitNumericDraft('customHeightMm', raw,
                      (value) => ({ customHeightMm: value }), next => next.customHeightMm))}
                  />
                </label>
              </div>
            )}

            <div className="dialog-grid-2" style={{ marginTop: 8 }}>
              <div className="dialog-field">
                <span>{tx('页边距', 'Margins')}</span>
                <AppSelect
                  value={setup.marginPreset}
                  options={marginOptions}
                  onChange={marginPreset => updateSetup({ marginPreset })}
                  ariaLabel={tx('页边距', 'Margins')}
                  triggerTestId="print-margins"
                  menuTestId="print-margins-menu"
                />
              </div>

              <div className="dialog-field">
                <span>{tx('缩放', 'Scale')}</span>
                <AppSelect
                  value={setup.scaleMode}
                  options={scaleOptions}
                  onChange={scaleMode => updateSetup({ scaleMode })}
                  ariaLabel={tx('打印缩放', 'Print scale')}
                  triggerTestId="print-scale"
                  menuTestId="print-scale-menu"
                />
              </div>
            </div>

            {setup.scaleMode === 'custom' && (
              <label className="dialog-field" style={{ marginTop: 8 }}>
                <span>{tx('缩放比例 (%)', 'Scale (%)')}</span>
                <NumericDraftControl
                  aria-label={tx('自定义打印缩放比例', 'Custom print scale percent')}
                  min={10}
                  max={400}
                  value={numericDrafts.scalePercent ?? String(setup.scalePercent)}
                  onValue={value => setNumericDrafts(prev => ({ ...prev, scalePercent: value }))}
                  onBlur={event => commitNumericDraft('scalePercent', event.currentTarget.value,
                    (value) => ({ scalePercent: value }), next => next.scalePercent)}
                  onKeyDown={numericKeyDown(raw => commitNumericDraft('scalePercent', raw,
                    (value) => ({ scalePercent: value }), next => next.scalePercent))}
                />
              </label>
            )}

            {setup.marginPreset === 'custom' && (
              <div className="dialog-grid-4" style={{ marginTop: 8 }}>
                {(['top', 'right', 'bottom', 'left'] as const).map(edge => (
                  <label key={edge} className="dialog-field">
                    <span>{tx({ top: '上', right: '右', bottom: '下', left: '左' }[edge], edge[0].toUpperCase() + edge.slice(1))}</span>
                    <NumericDraftControl
                      aria-label={tx({ top: '上边距', bottom: '下边距', right: '右边距', left: '左边距' }[edge], `Margin ${edge}`)}
                      min={0}
                      max={100}
                      value={numericDrafts[`margin-${edge}`] ?? String(setup.marginsMm[edge])}
                      onValue={value => setNumericDrafts(prev => ({ ...prev, [`margin-${edge}`]: value }))}
                      onBlur={event => commitNumericDraft(`margin-${edge}`, event.currentTarget.value,
                        (value, current) => ({ marginsMm: { ...current.marginsMm, [edge]: value } }),
                        next => next.marginsMm[edge])}
                      onKeyDown={numericKeyDown(raw => commitNumericDraft(`margin-${edge}`, raw,
                        (value, current) => ({ marginsMm: { ...current.marginsMm, [edge]: value } }),
                        next => next.marginsMm[edge]))}
                    />
                  </label>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', gap: 16, marginTop: 10, flexWrap: 'wrap', fontSize: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={setup.printBackground}
                  onChange={event => updateSetup({ printBackground: event.target.checked })}
                />
                <span>{tx('打印背景图形', 'Print backgrounds')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={setup.showFrameTitles}
                  onChange={event => updateSetup({ showFrameTitles: event.target.checked })}
                />
                <span>{tx('显示画板标题', 'Show artboard titles')}</span>
              </label>
            </div>
          </fieldset>

          {mode === 'print' && (
            <fieldset className="dialog-card" disabled={busy}>
              <legend>{tx('打印范围与分页预览', 'Print Scope & Preview')}</legend>
              <div className="dialog-row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div className="dialog-field" style={{ flex: 1 }}>
                  <span>{tx('打印内容', 'Content')}</span>
                  <AppSelect
                    value={scope}
                    options={scopeOptions}
                    onChange={next => {
                      setScope(next)
                      setPreviews([])
                      setStatus('')
                    }}
                    ariaLabel={tx('打印范围', 'Print scope')}
                    triggerTestId="print-scope"
                    menuTestId="print-scope-menu"
                    minMenuWidth={220}
                  />
                </div>
                <button
                  type="button"
                  className="dialog-btn"
                  disabled={busy || previewBusy || !plans.length}
                  aria-busy={previewBusy || undefined}
                  onClick={() => {
                    if (!commitExportEdits(editor)) return
                    setPreviewError('')
                    setPreviewNonce(value => value + 1)
                  }}
                >
                  {tx('生成预览', 'Preview')}
                </button>
              </div>

              {mode === 'print' && printers.length > 0 && (
                <div className="dialog-field" style={{ marginTop: 8 }}>
                  <span>{tx('打印机', 'Printer')}</span>
                  <AppSelect
                    value={printerName}
                    options={printers.map(printer => ({ value: printer.name, label: printer.isDefault ? `${printer.name} (${tx('默认', 'Default')})` : printer.name }))}
                    onChange={setPrinterName}
                    ariaLabel={tx('打印机', 'Printer')}
                    triggerTestId="print-printer"
                    menuTestId="print-printer-menu"
                    minMenuWidth={220}
                  />
                </div>
              )}

              {previewError && (
                <p className="dialog-status-note" role="alert" data-testid="print-preview-error" style={{ marginTop: 8 }}>
                  {previewError}
                </p>
              )}

              {plans.length === 0 ? (
                <p className="dialog-status-note" role="note" style={{ marginTop: 8 }}>
                  {tx('当前范围内没有可打印的画板或图层。请切换到「当前整页」或创建画板。', 'No printable artboards or layers in this scope. Switch to Current page or create an artboard.')}
                </p>
              ) : (
                <div className="print-sheet-list" style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {plans.map((plan, index) => {
                    const rendered = previews.find(item => item.id === plan.id)
                    const previewState = rendered ? 'ready' : previewBusy ? 'rendering' : previewError ? 'failed' : 'pending'
                    return (
                      <div
                        key={plan.id}
                        data-testid="print-sheet-card"
                        data-preview-state={previewState}
                        style={{
                          width: 112,
                          padding: 6,
                          borderRadius: 6,
                          border: '1px solid var(--workspace-border)',
                          background: 'var(--workspace-field)',
                          fontSize: 11,
                        }}
                      >
                        <div
                          style={{
                            aspectRatio: `${dims.widthMm} / ${dims.heightMm}`,
                            background: '#ffffff',
                            border: '1px solid #d9dce3',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            overflow: 'hidden',
                            marginBottom: 4,
                          }}
                        >
                          {rendered ? (
                            <img src={rendered.dataUrl} alt={plan.title} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                          ) : (
                            <span style={{ color: '#8a909d', fontSize: previewState === 'rendering' ? 9 : 10 }}>
                              {previewState === 'rendering'
                                ? tx('渲染中…', 'Rendering…')
                                : previewState === 'failed'
                                  ? tx('预览失败', 'Preview failed')
                                  : `#${index + 1}`}
                            </span>
                          )}
                        </div>
                        <div style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.35 }} title={plan.title}>
                          {index + 1}. {plan.title}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </fieldset>
          )}

        </div>

        <footer className="dialog-footer" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 16px', borderTop: '1px solid var(--workspace-border)' }}>
          {status && <p className="dialog-status-note" data-testid="print-dialog-status" role="status" aria-live="polite" style={{ margin: 0 }}>{status}</p>}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, width: '100%' }}>
          <button
            type="button"
            className="dialog-btn"
            disabled={busy}
            onClick={() => {
              switchMode(mode === 'page-setup' ? 'print' : 'page-setup')
            }}
          >
            {mode === 'page-setup' ? tx('前往打印…', 'Continue to Print…') : tx('打印设置…', 'Page Setup…')}
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="dialog-btn" onClick={closeDialog}>
              {tx('取消', 'Cancel')}
            </button>
            {mode === 'page-setup' ? (
              <button
                type="button"
                className="dialog-btn primary"
                disabled={busy}
                onClick={() => {
                  const next = collectDraftSetup()
                  applySetup(next)
                  savePageSetup(next)
                  setStatus(tx('已保存页面设置', 'Page setup saved.'))
                  closeDialog()
                }}
              >
                {tx('保存设置', 'Save setup')}
              </button>
            ) : (
              <>
                {desktop?.printDocument && (
                  <button
                    type="button"
                    className="dialog-btn"
                    disabled={busy || !plans.length}
                    onClick={() => void executePrint('pdf')}
                  >
                    {tx('存储为 PDF…', 'Save as PDF…')}
                  </button>
                )}
                <button
                  type="button"
                  className="dialog-btn primary"
                  disabled={busy || !plans.length}
                  onClick={() => void executePrint('print')}
                >
                  {busy ? tx('准备中…', 'Preparing…') : tx('打印…', 'Print…')}
                </button>
              </>
            )}
          </div>
          </div>
        </footer>
      </section>
    </div>, document.body,
  )
}
