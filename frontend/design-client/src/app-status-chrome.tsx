import { memo, useEffect, useMemo, useRef } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { operationStatusText } from './operation-status-messages'
import { translateProfessional } from './professional-dialog-messages'
import { accessibilitySelectionSummary } from './accessibility-summary'
import { canvasStatusLabel } from './canvas-status-label'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { Editor } from './engine'

/** Structured statuses that are errors, refusals, progress or pending choices.
 * They remain visible until the user acts or the producer replaces them. */
const PERSISTENT_STATUS_KEYS = new Set<string>([
  'flattenSameParent', 'flattenUnsupported', 'flattenNoShapes', 'flattenNoOutline', 'geometrySelection', 'geometrySameParent', 'flattenLimit',
  'confirmChanged', 'readChanged', 'openHandleUnavailable', 'closePendingCalculation', 'closeChanged', 'fileOperationBusy',
  'saveDuringDrag', 'diskFileChanged', 'noDiskVersion', 'restoreDuringDrag', 'switchDuringDrag',
  'openBlockedActiveOperation', 'imageImportBlockedActiveOperation', 'singleDesignFileRequired', 'finishOrCancelDrag',
  'sharedFontStyleNeedsLocalOverride', 'importInputTooLarge', 'importInputInvalid', 'openCanvasBeforeImageImport',
  'exportPreviewGenerating', 'figExportGenerating', 'sketchExportGenerating', 'exportCancelled', 'exportDiscarded', 'exportBusy', 'exportBlocked', 'exportStaleRefusal',
  'figExportFailed', 'sketchExportFailed',
  'detachTabWindowUnavailable', 'detachTabWindowSaveBlocked', 'detachTabWindowOpenFailed', 'detachTabWindowClosePending', 'detachTabWindowFailed',
  'mergeWindowsUnavailable', 'mergeWindowsBusy', 'mergeWindowsCancelled', 'mergeWindowsFailed', 'mergeWindowsTabsIncomplete',
  'imageImportFailed', 'designImportFailed', 'saveFailedCanvasRetained', 'kernelStartupFailed', 'recoveryFailedAutosavePaused',
  'closeFailedDocumentRetained', 'workspaceSwitchFailedDocumentRetained', 'operationFailedCanvasRetained',
  'toolUnavailable', 'unknownToolCommand', 'devModeReadOnly', 'devModeCannotImportImages',
  'eyedropperLockedTarget', 'eyedropperUnsupportedTarget', 'saveBlockedObserver',
  'textPathRequiresContinuousPath', 'bitmapEditLayerRequired', 'sketchFitRequiresLayout',
  'sketchLibrarySourceUnavailable', 'sketchLibraryWorkspaceUnavailable', 'sketchLibraryImportFailed', 'sketchLibraryUninstallFailed',
  'sketchPageDeleteConfirmationUnavailable', 'sketchPageDeleteChanged', 'sketchPageDependencyChanged',
])

export const AppStatusFooter = memo(function AppStatusFooter({
  editor,
  uiMode,
  locale,
  figmaScreenReader,
}: {
  editor: Editor
  uiMode: 'figma' | 'sketch'
  locale: 'zh-CN' | 'en'
  figmaScreenReader: boolean
}) {
  const s = useEditorPanelSlice(
    editor,
    panel => panel,
    (a, b) =>
      a.message === b.message &&
      a.messageSerial === b.messageSerial &&
      a.messagePresentation === b.messagePresentation &&
      a.busy === b.busy &&
      (!(uiMode === 'figma' && !b.busy && b.messagePresentation?.status.key === 'layersMovedToPage') || a.version === b.version) &&
      (uiMode === 'figma' || a.selection.length === b.selection.length) &&
      (!figmaScreenReader || (a.doc === b.doc && a.page === b.page && a.selection === b.selection)),
    [uiMode, figmaScreenReader],
  )
  // Successful operation notices clear themselves; error/blocked/pending
  // messages stay until the user acts. Structured statuses use the same rule
  // instead of remaining forever only because they are tagged.
  useEffect(() => {
    const statusKey = s.messagePresentation?.status.key
    if (!s.message || s.busy || statusKey === 'layersMovedToPage') return
    if (statusKey && PERSISTENT_STATUS_KEYS.has(statusKey)) return
    if (/失败|错误|无法|不能|请先|请结束|请一次|当前输入已保留|尚未完成|导出已取消/.test(canvasStatusLabel(s.message))) return
    const timer = window.setTimeout(() => editor.set({ message: '就绪', messagePresentation: undefined }), 4200)
    return () => window.clearTimeout(timer)
  }, [editor, s.message, s.messageSerial, s.busy, s.messagePresentation])
  const pageMoveFeedback = uiMode === 'figma' && !s.busy && s.messagePresentation?.status.key === 'layersMovedToPage'
  const statusMessage = operationStatusText(s.message, s.messagePresentation, locale)
  const screenReaderSummary = useMemo(() =>
    figmaScreenReader ? accessibilitySelectionSummary(s.doc, s.selection, s.page, locale) : '',
  [figmaScreenReader, s.doc, s.selection, s.page, locale])
  return (
    <footer key={uiMode === 'sketch' ? `sketch-status-${s.messageSerial}-${s.message}` : pageMoveFeedback ? `page-move-${s.version}` : 'status'}
      data-dismiss={pageMoveFeedback || (uiMode === 'sketch' && !s.busy &&
        (s.messagePresentation?.status.key === 'designImportComplete' || !!s.messagePresentation?.status && !PERSISTENT_STATUS_KEYS.has(s.messagePresentation.status.key) ||
          /^(撤销|重做)：/.test(s.message) || ['调整渐隐', '调整层叠顺序', '隐藏时留白', '隐藏时保留空间', '修改选区颜色不透明度', '修改自动布局', '修改重叠顺序'].includes(s.message)))}
      hidden={!s.busy && (!s.message || ['就绪', '设计已打开', '已打开示例画布', '已加载示例设计', '示例设计已加载'].includes(s.message))}>
      <span role="status" aria-live="polite">
        {s.busy ? <span className="spinner" /> : <span className="footer-dot" />}
        {pageMoveFeedback ? statusMessage : translateProfessional(canvasStatusLabel(statusMessage), locale)}
      </span>
      {figmaScreenReader && <span className="sr-only" data-testid="screen-reader-announcement"
        role="status" aria-live="polite" aria-atomic="true">{screenReaderSummary}</span>}
      {s.message && !s.busy && <button type="button" className="footer-notice-dismiss" aria-label={locale === 'en' ? 'Dismiss notification' : '关闭通知'}
        title={locale === 'en' ? 'Dismiss notification' : '关闭通知'}
        onClick={() => editor.set({ message: '就绪', messagePresentation: undefined })}>×</button>}
      {uiMode !== 'figma' && <div>
        {s.selection.length ? translateProfessional(`${s.selection.length} 个图层已选择`, locale) : translateProfessional('空格拖动画布 · Esc 选择 · V 钢笔', locale)}
        <span>·</span>
        <button onClick={() => editor.reorder('front')} disabled={!s.selection.length}>
          {translateProfessional('置顶', locale)}
        </button>
        <button onClick={() => editor.reorder('back')} disabled={!s.selection.length}>
          {translateProfessional('置底', locale)}
        </button>
        <button onClick={() => editor.ungroup()} disabled={!s.selection.length}>
          {translateProfessional('解除编组', locale)}
        </button>
      </div>}
    </footer>
  )
})

export function ExportAssetPreviewModal({
  asset,
  locale,
  onClose,
}: {
  asset: { url: string; name: string }
  locale: 'zh-CN' | 'en'
  onClose: () => void
}) {
  const modalRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  useModalOwnership(modalRef, closeRef)
  const title = translateProfessional('导出预览', locale)
  return (
    <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <section
        ref={modalRef}
        className="remote-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={e => modalKeyDown(e, onClose)}
      >
        <h2>
          {title}
          <button
            ref={closeRef}
            type="button"
            className="dialog-close-btn"
            aria-label={translateProfessional('关闭导出预览', locale)}
            onClick={onClose}
          >
            ×
          </button>
        </h2>
        <div className="dialog-card" style={{ padding: 8, marginBottom: 12, background: 'repeating-conic-gradient(#eceff3 0% 25%, #ffffff 0% 50%) 0 / 12px 12px' }}>
          <img
            src={asset.url}
            alt={translateProfessional('设计导出预览', locale)}
            style={{ width: '100%', maxHeight: '46vh', objectFit: 'contain', display: 'block' }}
          />
        </div>
        <div className="dialog-footer-end">
          <a
            className="primary dialog-btn"
            style={{ textDecoration: 'none' }}
            href={asset.url}
            download={asset.name}
          >
            {translateProfessional('下载', locale)} {asset.name}
          </a>
        </div>
      </section>
    </div>
  )
}
