import { isSketchImageAppearanceRefusal, type SketchImageAppearancePrompt } from './sketch-image-appearance-refusal'
import { type ExportRefusalChoicePrompt } from './ExportRefusalChoiceDialog'
import { beginEditorAction } from './editor-action-route'
import { CanvasAction, ActionSource, ActionOutcome, ActionReason } from './canvas-action-diagnostics'
import { desktopPet } from './desktop-pet'
import { useFigExportReview } from './FigExportReview'
import { figPresetOmissionMessage } from './file-menu-messages'
import { sketchCompatibilityFailure, sketchExportBlockedLayers, sketchExportFailureNotice, sketchExportFailureText, sketchExportFallbackKind, sketchExportNoticeText, sketchFontConflict } from './sketch-export-failure-text'
import { sketchBakedReadyText, sketchDedupedFontsReadyText, sketchExportPathsReadyText, sketchExportReadyBaseText, sketchImageAppearanceReadyText, sketchNoPageRasterizeError, sketchRasterizedPngText } from './sketch-compat-messages'
import { DEFAULT_SKETCH_MESH_RASTER_SIZE, sketchExportMeshPresent, useSketchExportReview } from './SketchExportReview'
import { figExportDiscardableRefusal, figExportFailureNotice, figExportFailureText, figCompatibilityFailure } from './fig-export-failure-text'
import { presentExportError } from './export-error-text'
import { selectionExportTarget } from './export-metadata'
import { Editor } from './engine'
import { saveSingleExportBytes } from './export-delivery'
import { exportFigInWorker, exportFigRelaxedInWorker, exportSketchBakedInWorker, exportSketchImageAppearanceInWorker, exportSketchReportInWorker } from './import-file-worker'
import { ExportOwner, commitExportEdits, type ExportRequest } from './export-ownership'
import { exportFileName } from './export-names'
import { pngRenderDocument } from './png-render-document'

import type { Dispatch, SetStateAction } from 'react'
import type { useSketchLibraryWorkspace } from './SketchLibraryWorkspace'
import type { InterfaceLocale } from './interface-preference'

type ExportContext = {
  editor: Editor
  uiMode: 'figma' | 'sketch'
  locale: InterfaceLocale
  exports: ExportOwner
  setMenu(open: boolean): void
  currentLibrary(): ReturnType<typeof useSketchLibraryWorkspace>['library']
  setSketchImageAppearance: Dispatch<SetStateAction<SketchImageAppearancePrompt | null>>
  setExportRefusalChoice(prompt: ExportRefusalChoicePrompt | null): void
  exportRefusalChoiceBusy: boolean
  setExportRefusalChoiceBusy(busy: boolean): void
  figReview: ReturnType<typeof useFigExportReview>
  sketchReview: ReturnType<typeof useSketchExportReview>
  sketchImageAppearanceBusy: boolean
  setSketchImageAppearanceBusy(busy: boolean): void
}

export function createExportActions({
  editor, uiMode, locale, exports, setSketchImageAppearance, setExportRefusalChoice, exportRefusalChoiceBusy, setExportRefusalChoiceBusy,
  figReview, sketchReview, sketchImageAppearanceBusy, setSketchImageAppearanceBusy, setMenu, currentLibrary,
}: ExportContext) {
  async function generateExport(format: 'svg' | 'png' | 'visual-svg') {
    const trace = beginEditorAction(editor, CanvasAction.export, ActionSource.menu, 310)
    try {
    let request: ExportRequest | null = null
    try {
      if (!commitExportEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
      request = exports.begin(editor, `menu:${format}`)
      if (!request) { trace.result(ActionOutcome.blocked, ActionReason.busy); editor.notify('已有导出任务正在进行，请等待完成后再导出', { key: 'exportBusy' }); return }
      editor.notify('正在生成导出预览…', { key: 'exportPreviewGenerating' })
      const module = await import('./export')
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
      const target = request.selection.length
        ? selectionExportTarget(request.document, request.selection, uiMode === 'figma')
        : undefined
      const activeRequest = request
      const result = format === 'visual-svg'
        ? await module.exportVisualSvg(activeRequest.document, activeRequest.page)
        : format === 'png' && typeof module.createExportSession === 'function'
          ? await exports.runWithSession(activeRequest,
            (document, signal) => module.createExportSession(pngRenderDocument(document), signal),
            session => session.exportImage(activeRequest.page, 'png', 2, undefined, target))
          : await module.exportImage(activeRequest.document, activeRequest.page, format, format === 'svg' ? 1 : 2, undefined, activeRequest.signal, target)
      if (exports.publish(request, result)) { trace.result(ActionOutcome.observed); editor.notify('导出文件已生成', { key: 'exportFileReady' }) } else trace.result(ActionOutcome.cancelled, ActionReason.superseded)
    } catch (error) { trace.result(ActionOutcome.rejected, ActionReason.validation);
      if (!request || request.isCurrent()) {
        desktopPet.event('error')
        const raw = error instanceof Error ? error.message : String(error)
        editor.notify(presentExportError(raw, zh => zh), {
          key: 'rasterExportFailed',
          error: presentExportError(raw, (_zh, en) => en),
        })
      }
    } finally { if (request) exports.finish(request) }
    } finally { trace.finish() }
  }
  async function generateSketchExport() {
    const trace = beginEditorAction(editor, CanvasAction.export, ActionSource.menu, 311)
    try {
    if (!commitExportEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
    const request = exports.begin(editor, 'menu:sketch')
    if (!request) { trace.result(ActionOutcome.blocked, ActionReason.busy); editor.notify('已有导出任务正在进行，请等待完成后再导出', { key: 'exportBusy' }); return }
    setMenu(false)
    const library = currentLibrary()
    const sketchDocument = library ? {...request.document,id:library.id} : request.document
    try {
      editor.notify('正在生成 Sketch 兼容文件…', { key: 'sketchExportGenerating' })
      const hasMesh = sketchExportMeshPresent(sketchDocument)
      let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
      let report = await exportSketchReportInWorker(sketchDocument, request.signal, { meshRasterSize })
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
      if (report.notices.length || hasMesh) {
        const choice = await sketchReview.approve(report.notices, request.signal, { hasMesh })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (!choice.approved) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        if (hasMesh && choice.meshRasterSize !== meshRasterSize) {
          meshRasterSize = choice.meshRasterSize
          report = await exportSketchReportInWorker(sketchDocument, request.signal, { meshRasterSize })
          if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        }
      }
      const { bytes, notices } = report
      const saved = await saveSingleExportBytes(exportFileName(request.document.name, 'sketch'), bytes, { locale })
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
      if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
      if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
      trace.result(ActionOutcome.observed)
      desktopPet.event('export')
      const nodes=Object.values(request.document.nodes)
      const grid=nodes.some(node=>node.layout?.mode==='grid')
      const paths=nodes.some(node=>node.instance && Object.values(node.instance.overrides)
        .some(fields=>fields.network || fields.vectorGeometry))
      const noticesText = notices.length ? ' ' + notices.map(notice => sketchExportNoticeText(notice, locale)).join(' ') : ''
      if (paths) {
        notifySketchReady(sketchExportPathsReadyText(grid, locale) + noticesText)
      } else if (grid) {
        const message = sketchExportReadyBaseText('grid', locale) + noticesText
        if (notices.length) notifySketchReady(message)
        else editor.notify(message, { key: 'sketchExportReadyStaticGrid' })
      } else if (notices.length) {
        notifySketchReady(sketchExportReadyBaseText('notices', locale) + noticesText)
      } else {
        editor.notify(sketchExportReadyBaseText('plain', locale), { key: 'sketchExportReadyCompatibility' })
      }
    } catch (error) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      if (request.isCurrent()) {
        if (isSketchImageAppearanceRefusal(error)) {
          desktopPet.event('error')
          setSketchImageAppearance({
            document: sketchDocument,
            session: editor.sessionGeneration,
            version: editor.state.version,
          })
        } else {
          const localized = sketchExportFailureText(error, locale, id => request.document.nodes[id]?.name)
          const fallback = sketchExportFallbackKind(error)
          if (fallback) {
            desktopPet.event('error')
            setExportRefusalChoice({
              kind: 'sketch',
              fallback,
              document: sketchDocument,
              pageId: request.document.pages.some(page => page.id === editor.state.page) ? editor.state.page : request.document.pages[0]?.id,
              label: request.document.name,
              session: editor.sessionGeneration,
              version: editor.state.version,
              reason: localized ?? sketchExportFailureNotice(error, locale),
              blockedLayers: sketchExportBlockedLayers(error, request.document, locale),
            })
            if (fallback === 'dedupe-fonts') await notifySketchExportFailure(error, false)
            return
          }
          notifySketchExportFailure(error)
        }
      } else notifyDiscardedExport(request.signal.aborted)
    }
    finally { exports.finish(request) }
    } finally { trace.finish() }
  }
  async function generateSketchImageAppearanceExport(prompt: SketchImageAppearancePrompt) {
    if (prompt.completed) return
    if (sketchImageAppearanceBusy) { editor.notify('已有导出任务正在进行，请等待完成后再导出', { key: 'exportBusy' }); return }
    if (editor.sessionGeneration !== prompt.session || editor.state.version !== prompt.version) {
      setSketchImageAppearance(null)
      editor.notify('文档在导出拒绝后已修改，请检查当前图层并重新导出。', { key: 'exportStaleRefusal' })
      return
    }
    const trace = beginEditorAction(editor, CanvasAction.export, ActionSource.menu, 3646)
    let request: ExportRequest | null = null
    setSketchImageAppearanceBusy(true)
    try {
      request = exports.begin(editor, 'menu:sketch-image-appearance')
      if (!request) { trace.result(ActionOutcome.blocked, ActionReason.busy); editor.notify('已有导出任务正在进行，请等待完成后再导出', { key: 'exportBusy' }); return }
      const hasMesh = sketchExportMeshPresent(prompt.document)
      let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
      let report = await (prompt.fontConflict
        ? exportSketchImageAppearanceInWorker(prompt.document, request.signal, true, hasMesh ? meshRasterSize : undefined)
        : hasMesh
          ? exportSketchImageAppearanceInWorker(prompt.document, request.signal, false, meshRasterSize)
          : exportSketchImageAppearanceInWorker(prompt.document, request.signal))
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
      const initialNotices = report.notices ?? []
      const needsReview = !!prompt.fontConflict || initialNotices.length > 0 || hasMesh
      if (needsReview) {
        setSketchImageAppearance(null)
        const choice = await sketchReview.approve(initialNotices, request.signal, { hasMesh })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
        if (!choice.approved) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        if (choice.meshRasterSize > 0 && choice.meshRasterSize !== meshRasterSize) {
          meshRasterSize = choice.meshRasterSize
          report = await exportSketchImageAppearanceInWorker(prompt.document, request.signal, !!prompt.fontConflict, meshRasterSize)
          if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
        }
      }
      const { bytes, affectedLayers } = report
      const finalNotices = report.notices ?? []
      const saved = await saveSingleExportBytes(exportFileName(prompt.document.name, 'sketch'), bytes, { locale })
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); return }
      if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
      if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
      setSketchImageAppearance(current => current === prompt || needsReview && current === null ? { ...prompt, completed: affectedLayers } : current)
      const noticesText = finalNotices.length ? ' ' + finalNotices.map(notice => sketchExportNoticeText(notice, locale)).join(' ') : ''
      notifySketchReady(sketchImageAppearanceReadyText(affectedLayers.length, locale) + noticesText)
      desktopPet.event('export')
      trace.result(ActionOutcome.observed)
    } catch (error) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      if (request?.isCurrent()) {
        const fontConflict = sketchFontConflict(error)
        if (fontConflict && !prompt.fontConflict) {
          setSketchImageAppearance(current => current === prompt ? { ...prompt, fontConflict } : current)
          return
        }
        // Any other secondary refusal (preserve-appearance-limit, parametric
        // arc, vector brush, repeated font conflict, etc.) cannot be resolved
        // by clicking "Preserve Appearance and Export" again; close the dialog
        // so it never loops (#5842).
        setSketchImageAppearance(null)
        await notifySketchExportFailure(error)
      }
      else if (request) notifyDiscardedExport(request.signal.aborted)
    } finally {
      if (request) exports.finish(request)
      setSketchImageAppearanceBusy(false)
      trace.finish()
    }
  }
  /** Successful Sketch flows carry their full localized sentence (including
   * per-layer notices) so the English status presentation never drops details. */
  function notifySketchReady(message: string) {
    editor.notify(message, { key: 'sketchExportReadyNotices', error: message })
  }
  /** A failed Sketch export must remain visible until the user acts, even when
   * the worker/kernel error is not a known refusal token. */
  async function notifySketchExportFailure(error: unknown, notifyPet = true) {
    if (notifyPet) desktopPet.event('error')
    editor.notify(sketchExportFailureNotice(error, 'zh-CN'), {
      key: 'sketchExportFailed', error: sketchExportFailureNotice(error, 'en'),
    })
  }
  /** A failed native `.fig` export must remain visible until the user acts. */
  function notifyFigExportFailure(error: unknown, notifyPet = true) {
    if (notifyPet) desktopPet.event('error')
    editor.notify(figExportFailureNotice(error, 'zh-CN'), {
      key: 'figExportFailed', error: figExportFailureNotice(error, 'en'),
    })
  }
  function notifyExportBusy() {
    editor.notify('已有导出任务正在进行，请等待完成后再导出', { key: 'exportBusy' })
  }
  /** A finished or failed export whose request is no longer current must never
   * end silently: the progress note disappears and no file is written. */
  function notifyDiscardedExport(aborted: boolean) {
    editor.notify(
      aborted ? '导出已取消' : '导出期间文档或选区发生变化，本次结果已丢弃，未写出任何文件。请重新导出。',
      aborted ? { key: 'exportCancelled' } : { key: 'exportDiscarded' },
    )
  }
  async function generateFigExport() {
    let figDocument: typeof editor.state.doc | undefined
    const trace = beginEditorAction(editor, CanvasAction.export, ActionSource.menu, 315)
    let request: ExportRequest | null = null
    try {
      if (!commitExportEdits(editor)) { trace.result(ActionOutcome.blocked, ActionReason.validation); return }
      request = exports.begin(editor, 'menu:fig', { scope: 'document' })
      if (!request) { trace.result(ActionOutcome.blocked, ActionReason.busy); notifyExportBusy(); return }
      setMenu(false)
      figDocument = await figReview.chooseFonts(request.document, request.signal)
      if (!figDocument || !request.isCurrent()) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(!figDocument || request.signal.aborted); return }
      editor.notify('正在生成原生 .fig 文件…', { key: 'figExportGenerating' })
      const { bytes, omittedPresetFormats, fidelityNotes, affectedLayers } = await exportFigInWorker(figDocument, request.signal)
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
      if (fidelityNotes?.length) {
        const approved = await figReview.approve(fidelityNotes, request.signal, affectedLayers)
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (!approved) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
      }
      const saved = await saveSingleExportBytes(exportFileName(request.document.name, 'fig'), bytes, { locale })
      if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
      if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
      if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
      trace.result(ActionOutcome.observed)
      desktopPet.event('export')
      editor.notify(omittedPresetFormats.length
        ? figPresetOmissionMessage(omittedPresetFormats, locale)
        : locale === 'en' ? 'Native .fig archive exported.' : '原生 .fig 文件已生成')
    } catch (error) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      if (!request || request.isCurrent()) {
        desktopPet.event('error')
        const localized = figExportFailureText(error, locale)
        if (figExportDiscardableRefusal(error)) {
          const document = figDocument ?? request?.document ?? editor.state.doc
          setExportRefusalChoice({
            kind: 'fig',
            document,
            label: document.name || 'design',
            session: editor.sessionGeneration,
            version: editor.state.version,
            reason: localized ?? figExportFailureNotice(error, locale),
          })
        }
        notifyFigExportFailure(error, false)
      }
      else notifyDiscardedExport(request.signal.aborted)
    }
    finally {
      if (request) exports.finish(request)
      trace.finish()
    }
  }
  async function generateRefusalChoiceExport(prompt: ExportRefusalChoicePrompt) {
    if (exportRefusalChoiceBusy) { notifyExportBusy(); return }
    if (editor.sessionGeneration !== prompt.session || editor.state.version !== prompt.version) {
      setExportRefusalChoice(null)
      editor.notify('文档在导出拒绝后已修改，请检查当前图层并重新导出。', { key: 'exportStaleRefusal' })
      return
    }
    const trace = beginEditorAction(editor, CanvasAction.export, ActionSource.menu, 3646)
    let request: ExportRequest | null = null
    setExportRefusalChoiceBusy(true)
    try {
      request = exports.begin(editor, 'menu:export-refusal-choice', { scope: prompt.kind === 'fig' ? 'document' : 'selection' })
      if (!request) { trace.result(ActionOutcome.blocked, ActionReason.busy); notifyExportBusy(); return }
      if (prompt.kind === 'fig') {
        const { bytes, discardedFeatures, fidelityNotes, omittedPresetFormats, affectedLayers } = await exportFigRelaxedInWorker(prompt.document, request.signal, prompt.pageId)
        if (!request.isCurrent()) { setExportRefusalChoice(null); trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        // The strict encoder reports its first refusal. Review the entire
        // compatibility copy before writing, including any additional losses.
        setExportRefusalChoice(null)
        const approved = await figReview.approve([...discardedFeatures, ...(fidelityNotes ?? [])], request.signal, affectedLayers)
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (!approved) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        const saved = await saveSingleExportBytes(exportFileName(prompt.label, 'fig'), bytes, { locale })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        const summary = locale === 'en' ? 'Compatibility .fig copy exported.' : '已导出兼容 .fig 副本。'
        editor.notify(omittedPresetFormats.length ? figPresetOmissionMessage(omittedPresetFormats, locale) : summary)
      } else if (prompt.fallback === 'rasterize-png') {
        const pageId = prompt.pageId && prompt.document.pages.some(page => page.id === prompt.pageId)
          ? prompt.pageId : prompt.document.pages[0]?.id
        if (!pageId) throw new Error(sketchNoPageRasterizeError(locale))
        const { exportImage } = await import('./export')
        const asset = await exportImage(prompt.document, pageId, 'png', 1, undefined, request.signal)
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        const png = new Uint8Array(await asset.blob.arrayBuffer())
        const saved = await saveSingleExportBytes(exportFileName(prompt.label, 'png'), png, { locale, mimeType: 'image/png' })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        setExportRefusalChoice(null)
        notifySketchReady(sketchRasterizedPngText(saved.displayName || 'PNG', locale))
      } else if (prompt.fallback === 'discard') {
        const hasMesh = sketchExportMeshPresent(prompt.document)
        let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
        let report = await exportSketchReportInWorker(prompt.document, request.signal, { meshRasterSize, discardProprietary: true })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        setExportRefusalChoice(null)
        if (report.notices.length || hasMesh) {
          const choice = await sketchReview.approve(report.notices, request.signal, { hasMesh })
          if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
          if (!choice.approved) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
          if (hasMesh && choice.meshRasterSize !== meshRasterSize) {
            meshRasterSize = choice.meshRasterSize
            report = await exportSketchReportInWorker(prompt.document, request.signal, { meshRasterSize, discardProprietary: true })
            if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
          }
        }
        const { bytes, notices } = report
        const saved = await saveSingleExportBytes(exportFileName(prompt.label, 'sketch'), bytes, { locale })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        const noticesText = notices.length ? ' ' + notices.map(notice => sketchExportNoticeText(notice, locale)).join(' ') : ''
        notifySketchReady(sketchExportReadyBaseText(notices.length ? 'notices' : 'plain', locale) + noticesText)
      } else {
        const hasMesh = sketchExportMeshPresent(prompt.document)
        let meshRasterSize = DEFAULT_SKETCH_MESH_RASTER_SIZE
        let report = await exportSketchBakedInWorker(prompt.document, request.signal, { meshRasterSize })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        setExportRefusalChoice(null)
        if (report.notices.length || hasMesh) {
          const choice = await sketchReview.approve(report.notices, request.signal, { hasMesh })
          if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
          if (!choice.approved) { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
          if (hasMesh && choice.meshRasterSize !== meshRasterSize) {
            meshRasterSize = choice.meshRasterSize
            report = await exportSketchBakedInWorker(prompt.document, request.signal, { meshRasterSize })
            if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
          }
        }
        const { bytes, baked, notices } = report
        const saved = await saveSingleExportBytes(exportFileName(prompt.label, 'sketch'), bytes, { locale })
        if (!request.isCurrent()) { trace.result(ActionOutcome.cancelled, ActionReason.superseded); notifyDiscardedExport(request.signal.aborted); return }
        if (saved.status === 'cancelled') { trace.result(ActionOutcome.cancelled); notifyDiscardedExport(true); return }
        if (saved.status !== 'ok') { trace.result(ActionOutcome.rejected, ActionReason.validation); desktopPet.event('error'); editor.notify(saved.message); return }
        trace.result(ActionOutcome.observed)
        desktopPet.event('export')
        const noticesText = notices.length ? ' ' + notices.map(notice => sketchExportNoticeText(notice, locale)).join(' ') : ''
        const readyText = prompt.fallback === 'dedupe-fonts'
          ? sketchDedupedFontsReadyText(baked, locale)
          : sketchBakedReadyText(baked, locale)
        notifySketchReady(readyText + noticesText)
      }
    } catch (error) {
      trace.result(ActionOutcome.rejected, ActionReason.validation)
      setExportRefusalChoice(null)
      if (!request || request.isCurrent()) {
        if (prompt.kind === 'fig') {
          desktopPet.event('error')
          editor.notify(figCompatibilityFailure(error, 'zh-CN'), {
            key: 'figExportFailed', error: figCompatibilityFailure(error, 'en'),
          })
        } else if (prompt.fallback === 'rasterize-png') await notifySketchExportFailure(error)
        else {
          desktopPet.event('error')
          editor.notify(sketchCompatibilityFailure(error, 'zh-CN', prompt.document), {
            key: 'sketchExportFailed', error: sketchCompatibilityFailure(error, 'en', prompt.document),
          })
        }
      } else notifyDiscardedExport(request.signal.aborted)
    } finally {
      if (request) exports.finish(request)
      setExportRefusalChoiceBusy(false)
      trace.finish()
    }
  }
  return { generateExport, generateSketchExport, generateFigExport, generateSketchImageAppearanceExport, generateRefusalChoiceExport }
}
