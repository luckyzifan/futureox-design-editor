import { memo, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { selectionCommandAdmission } from './commands/selection-command'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { isEffectivelyLocked } from './layer-lock'
import { operationStatusText } from './operation-status-messages'
import { translateProfessional } from './professional-dialog-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { accessibilitySelectionSummary } from './accessibility-summary'
import { canvasStatusLabel } from './canvas-status-label'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { jumpToNode } from './canvas-navigation'
import { useNoticeCountdown } from './notice-countdown'
import type { ExportAsset } from './export-ownership'
import type { Editor } from './engine'

/** Structured statuses that are errors, refusals, progress or pending choices.
 * They remain visible until the user acts or the producer replaces them. */
const PERSISTENT_STATUS_KEYS = new Set<string>([
  'flattenSameParent', 'flattenUnsupported', 'flattenNoShapes', 'flattenNoOutline', 'divideNoOutline', 'geometryInvalidTransform', 'geometrySelection', 'geometrySameParent', 'geometryReadOnly', 'geometryLocked', 'geometryRepeatUnsupported', 'geometryMaskUnsupported', 'flattenLimit',
  'confirmChanged', 'readChanged', 'openHandleUnavailable', 'closePendingCalculation', 'closeChanged', 'fileOperationBusy',
  'saveDuringDrag', 'diskFileChanged', 'noDiskVersion', 'restoreDuringDrag', 'switchDuringDrag',
  'openBlockedActiveOperation', 'imageImportBlockedActiveOperation', 'finishOrCancelDrag',
  'sharedFontStyleNeedsLocalOverride', 'importInputTooLarge', 'importInputInvalid', 'openCanvasBeforeImageImport',
  'exportPreviewGenerating', 'figExportGenerating', 'sketchExportGenerating', 'exportCancelled', 'exportDiscarded', 'exportBusy', 'exportBlocked', 'exportStaleRefusal',
  'rasterExportFailed', 'figExportFailed', 'sketchExportFailed',
  'detachTabWindowUnavailable', 'detachTabWindowSaveBlocked', 'detachTabWindowOpenFailed', 'detachTabWindowClosePending', 'detachTabWindowFailed',
  'mergeWindowsUnavailable', 'mergeWindowsBusy', 'mergeWindowsCancelled', 'mergeWindowsFailed', 'mergeWindowsTabsIncomplete',
  'imageImportFailed', 'designImportFailed', 'saveFailedCanvasRetained', 'kernelStartupFailed', 'recoveryFailedAutosavePaused',
  'closeFailedDocumentRetained', 'workspaceSwitchFailedDocumentRetained', 'operationFailedCanvasRetained',
  'toolUnavailable', 'unknownToolCommand', 'devModeReadOnly', 'devModeCannotImportImages',
  'eyedropperLockedTarget', 'eyedropperUnsupportedTarget', 'saveBlockedObserver',
  'textPathRequiresContinuousPath', 'bitmapEditLayerRequired', 'sketchFitRequiresLayout', 'sketchDataFailed',
  'sketchLibrarySourceUnavailable', 'sketchLibraryWorkspaceUnavailable', 'sketchLibraryImportFailed', 'sketchLibraryUninstallFailed',
  'sketchDetachConfirmationUnavailable', 'sketchPageDeleteConfirmationUnavailable', 'sketchPageDeleteChanged', 'sketchPageDependencyChanged',
])

export const FOOTER_NOTICE_LIFETIME_MS = 4200
const READY_MESSAGES = new Set(['就绪', '设计已打开', '已打开示例画布', '已加载示例设计', '示例设计已加载'])

function statusAutoDismisses(
  message: string,
  presentation: Editor['state']['messagePresentation'],
  busy: boolean,
  uiMode: 'figma' | 'sketch',
) {
  const statusKey = presentation?.status.key
  if (!message || busy || READY_MESSAGES.has(message)) return false
  if (uiMode === 'figma' && statusKey === 'layersMovedToPage') return false
  if (statusKey && PERSISTENT_STATUS_KEYS.has(statusKey)) return false
  if (/失败|错误|无法|不能|缺少图片资源|请先|请结束|请一次|当前输入已保留|尚未完成|导出已取消/.test(canvasStatusLabel(message))) return false
  return true
}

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
  const readOnly = useEditorReadOnly(editor)
  const s = useEditorPanelSlice(
    editor,
    panel => panel,
    (a, b) =>
      a.message === b.message &&
      a.messageSerial === b.messageSerial &&
      a.messagePresentation === b.messagePresentation &&
      a.busy === b.busy &&
      (!(uiMode === 'figma' && !b.busy && b.messagePresentation?.status.key === 'layersMovedToPage') || a.version === b.version) &&
      (uiMode === 'figma' || (a.doc === b.doc && a.page === b.page && a.selection === b.selection)) &&
      (!figmaScreenReader || (a.doc === b.doc && a.page === b.page && a.selection === b.selection)),
    [uiMode, figmaScreenReader],
  )
  const sketchActions = useMemo(() => {
    if (uiMode === 'figma' || !s.selection.length) return { canReorder: false, canUngroup: false }
    if (readOnly || editor.readOnly || s.busy || editor.interactionActive || isProtectedPage(s.doc, s.page)) {
      return { canReorder: false, canUngroup: false }
    }
    const parents = editor.parentMap(s.doc)
    const scope = createProtectedNodeScope(s.doc, parents)
    const blocked = s.selection.some(id => !s.doc.nodes[id] ||
      protectedNodeReason(s.doc, id, scope) !== null ||
      isEffectivelyLocked(s.doc, id, parents))
    if (blocked) return { canReorder: false, canUngroup: false }
    const roots = editor.topSelection()
    const canReorder = roots.length > 0 && !roots.some(id => !!s.doc.nodes[id]?.instanceOrigin)
    const canUngroup = selectionCommandAdmission(s.doc, s.selection, 'unwrap', parents).ok
    return { canReorder, canUngroup }
  }, [uiMode, editor, readOnly, s.doc, s.page, s.selection, s.busy, s.version])
  // Successful operation notices clear themselves; error/blocked/pending
  // messages stay until the user acts. Structured statuses use the same rule
  // instead of remaining forever only because they are tagged.
  const autoDismiss = statusAutoDismisses(s.message, s.messagePresentation, s.busy, uiMode)
  const remaining = useNoticeCountdown(
    autoDismiss,
    `${s.messageSerial}:${s.message}`,
    FOOTER_NOTICE_LIFETIME_MS,
    () => editor.set({ message: '就绪', messagePresentation: undefined }),
  )
  const pageMoveFeedback = uiMode === 'figma' && !s.busy && s.messagePresentation?.status.key === 'layersMovedToPage'
  const statusMessage = operationStatusText(s.message, s.messagePresentation, locale)
  const status = s.messagePresentation?.status
  const jumpIds = status && (status.key === 'layersMovedToPage' || status.key === 'importedGroupsAppended')
    ? (status.nodeIds ?? []).filter(id => !!s.doc.nodes[id])
    : []
  const jumpPageId = status?.key === 'layersMovedToPage' && status.pageId && s.doc.pages.some(p => p.id === status.pageId)
    ? status.pageId
    : undefined
  const jumpCount = status?.key === 'layersMovedToPage' ? status.count : jumpIds.length
  const canJump = jumpIds.length > 0 || !!jumpPageId
  const screenReaderSummary = useMemo(() =>
    figmaScreenReader ? accessibilitySelectionSummary(s.doc, s.selection, s.page, locale) : '',
  [figmaScreenReader, s.doc, s.selection, s.page, locale])
  return (
    <footer key={uiMode === 'sketch' ? `sketch-status-${s.messageSerial}-${s.message}` : pageMoveFeedback ? `page-move-${s.version}` : 'status'}
      data-dismiss={pageMoveFeedback || (uiMode === 'sketch' && !s.busy &&
        (s.messagePresentation?.status.key === 'designImportComplete' || !!s.messagePresentation?.status && !PERSISTENT_STATUS_KEYS.has(s.messagePresentation.status.key) ||
          /^(撤销|重做)：/.test(s.message) || ['调整渐隐', '调整层叠顺序', '隐藏时留白', '隐藏时保留空间', '修改选区颜色不透明度', '修改自动布局', '修改重叠顺序'].includes(s.message)))}
      hidden={!s.busy && (!s.message || READY_MESSAGES.has(s.message))}>
      <span role="status" aria-live="polite">
        {s.busy ? <span className="spinner" /> : <span className="footer-dot" />}
        {pageMoveFeedback ? statusMessage : translateProfessional(canvasStatusLabel(statusMessage), locale)}
      </span>
      {figmaScreenReader && <span className="sr-only" data-testid="screen-reader-announcement"
        role="status" aria-live="polite" aria-atomic="true">{screenReaderSummary}</span>}
      {autoDismiss && <span className="footer-notice-countdown" data-testid="footer-notice-countdown" data-countdown="true" aria-hidden="true">
        <i style={{ width: `${Math.max(0, Math.min(100, remaining / FOOTER_NOTICE_LIFETIME_MS * 100))}%` }} />
      </span>}
      {canJump && <button type="button" className="footer-notice-action" onClick={() => {
        const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
        const size = { width: canvas?.clientWidth || 800, height: canvas?.clientHeight || 600 }
        if (jumpIds.length) {
          if (jumpToNode(editor, jumpIds[0], size) && jumpIds.length > 1) editor.select(jumpIds)
        } else if (jumpPageId) editor.switchPage(jumpPageId)
        editor.set({ message: '就绪', messagePresentation: undefined })
      }}>{locale === 'en' ? (jumpCount === 1 ? 'Go to Layer' : 'Go to Layers') : '转到图层'}</button>}
      {s.message && !s.busy && <button type="button" className="footer-notice-dismiss" aria-label={locale === 'en' ? 'Dismiss notification' : '关闭通知'}
        title={locale === 'en' ? 'Dismiss notification' : '关闭通知'}
        onClick={() => editor.set({ message: '就绪', messagePresentation: undefined })}>×</button>}
      {uiMode !== 'figma' && <div>
        {s.selection.length ? translateProfessional(`${s.selection.length} 个图层已选择`, locale) : translateProfessional('空格拖动画布 · Esc 选择 · V 钢笔', locale)}
        <span>·</span>
        <button type="button" onClick={() => editor.reorder('front')} disabled={!sketchActions.canReorder}>
          {translateProfessional('置顶', locale)}
        </button>
        <button type="button" onClick={() => editor.reorder('back')} disabled={!sketchActions.canReorder}>
          {translateProfessional('置底', locale)}
        </button>
        <button type="button" onClick={() => editor.ungroup()} disabled={!sketchActions.canUngroup}>
          {translateProfessional('解除编组', locale)}
        </button>
      </div>}
    </footer>
  )
})

const pngPreviewMessages = {
  checking: '正在检查 PNG 尺寸…',
  oversize: 'PNG 超过预览上限，可下载完整分辨率的图片。',
  unavailable: '无法确认 PNG 尺寸，已停止预览。',
}

export function ExportAssetPreviewModal({
  asset,
  locale,
  onClose,
}: {
  asset: ExportAsset
  locale: 'zh-CN' | 'en'
  onClose: () => void
}) {
  const backdropRef = useRef<HTMLDivElement>(null)
  const modalRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const pointerDismissed = useRef(false)
  useModalOwnership(backdropRef, closeRef)
  useModalEscape(true, onClose)
  const title = translateProfessional('导出预览', locale)
  const modal = (
    <div
      ref={backdropRef}
      className="modal-backdrop"
      onPointerDown={e => {
        e.stopPropagation()
        dismissModalBackdrop(e, onClose, pointerDismissed)
      }}
      onClick={e => dismissModalBackdrop(e, onClose, pointerDismissed)}
    >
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
        {asset.pngPreview ? (
          <p role="status">{translateProfessional(pngPreviewMessages[asset.pngPreview], locale)}</p>
        ) : (
          <div className="dialog-card export-asset-preview-card" style={{ padding: 8, marginBottom: 12 }}>
            <img
              src={asset.url}
              alt={translateProfessional('设计导出预览', locale)}
              style={{ width: '100%', maxHeight: '46vh', objectFit: 'contain', display: 'block' }}
            />
          </div>
        )}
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
  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal
}
