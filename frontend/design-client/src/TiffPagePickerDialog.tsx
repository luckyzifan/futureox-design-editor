import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { extractTiffPages, type ExtractedTiffPage, type RasterAdmissionColorSettings, type TiffPageInfo } from './image-import'
import { dismissModalBackdrop, menuOverlayOwnsEscape, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { node, paint, type Point } from './model'
import { translateProfessional } from './professional-dialog-messages'
import { isProtectedPage } from './protected-node'

export type MultiPageTiffImportRequest = {
  /** Stable queue identity so a queued picker mounts fresh state for each file (#3403). */
  id?: string
  fileName: string
  data: string
  pages: TiffPageInfo[]
  anchor: Point
  colorManagement?: RasterAdmissionColorSettings | null
}

export type TiffImportMode = 'layers' | 'frames'

/** Commit extracted TIFF pages into the current page as image layers or framed
 * artboards in a single atomic undoable transaction (#3150). */
export function commitExtractedTiffPages(
  editor: Editor,
  fileName: string,
  extracted: readonly ExtractedTiffPage[],
  options: { anchor: Point; importAs: TiffImportMode; pageId?: string; locale?: 'zh-CN' | 'en' },
): string[] {
  if (!extracted.length) return []
  const locale = options.locale ?? 'zh-CN'
  const en = locale === 'en'
  if (editor.readOnly) {
    throw new Error(
      editor.readOnlyMessage
        ? translateProfessional(editor.readOnlyMessage, locale)
        : (en ? 'This document is read-only and cannot import TIFF pages' : '当前文档为只读，无法导入 TIFF 页面'),
    )
  }
  if (editor.interactionActive) throw new Error(en ? 'Finish the current operation before importing images' : '请结束当前操作后导入图片')
  const stem = fileName.replace(/\.[^.]+$/, '') || 'TIFF'
  const pageId = options.pageId ?? editor.state.page
  if (!editor.state.doc.pages.some(page => page.id === pageId)) throw new Error(en ? 'The target page no longer exists' : '目标页面已不存在')
  if (isProtectedPage(editor.state.doc, pageId)) {
    throw new Error(en ? 'Protected external library or system pages cannot import TIFF pages' : '受保护的外部组件库或系统页面无法导入 TIFF 页面')
  }
  const createdIds: string[] = []
  const gap = 24
  const totalWidth = extracted.reduce((sum, p) => sum + p.width, 0) + Math.max(0, extracted.length - 1) * gap
  const maxHeight = Math.max(...extracted.map(p => p.height))
  let cursorX = options.anchor.x - totalWidth / 2
  const topY = options.anchor.y - maxHeight / 2

  const result = editor.change('导入多页 TIFF', draft => {
    const page = draft.pages.find(p => p.id === pageId)
    if (!page) return
    for (const item of extracted) {
      const label = `${stem} - Page ${item.index + 1}`
      if (options.importAs === 'frames') {
        const frame = node('frame', cursorX, topY, item.width, item.height)
        frame.name = label
        frame.fills = []
        frame.clip = true
        const imgLayer = node('rectangle', 0, 0, item.width, item.height)
        imgLayer.name = label
        imgLayer.fills = [{ ...paint('#ffffff'), kind: 'image', image: item.data, fit: 'cover' }]
        frame.children = [imgLayer.id]
        draft.nodes[imgLayer.id] = imgLayer
        draft.nodes[frame.id] = frame
        page.children.push(frame.id)
        createdIds.push(frame.id)
      } else {
        const imgLayer = node('rectangle', cursorX, topY, item.width, item.height)
        imgLayer.name = label
        imgLayer.fills = [{ ...paint('#ffffff'), kind: 'image', image: item.data, fit: 'cover' }]
        draft.nodes[imgLayer.id] = imgLayer
        page.children.push(imgLayer.id)
        createdIds.push(imgLayer.id)
      }
      cursorX += item.width + gap
    }
  }, createdIds)
  if (result.status === 'rejected') throw new Error(result.message)
  if (result.status !== 'committed' || !createdIds.length) throw new Error(en ? 'Could not import TIFF pages' : '无法导入 TIFF 页面')
  editor.select(createdIds)
  return createdIds
}

export function TiffPagePickerDialog({
  editor,
  request,
  locale,
  onClose,
}: {
  editor: Editor
  request: MultiPageTiffImportRequest
  locale: 'zh-CN' | 'en'
  onClose: () => void
}) {
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const snapshot = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
  const protectedPage = isProtectedPage(snapshot.doc, snapshot.page)
  const writeBlocked = readOnly || editor.readOnly || protectedPage
  const writeBlockedMessage = (readOnly || editor.readOnly)
    ? (editor.readOnlyMessage
        ? translateProfessional(editor.readOnlyMessage, locale)
        : (en ? 'This document is read-only and cannot import TIFF pages.' : '当前文档为只读，无法导入 TIFF 页面。'))
    : protectedPage
      ? (en ? 'Protected external library or system pages cannot import TIFF pages.' : '受保护的外部组件库或系统页面无法导入 TIFF 页面。')
      : ''
  const [selected, setSelected] = useState<number[]>(() => request.pages.map(p => p.index))
  const [importAs, setImportAs] = useState<TiffImportMode>('layers')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const backdropRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const pointerDismissed = useRef(false)
  const closed = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const closeOnce = () => {
    if (closed.current) return
    closed.current = true
    onCloseRef.current()
  }
  const initialSession = useRef(editor.sessionGeneration)
  const initialPage = useRef(editor.state.page)
  useModalOwnership(backdropRef, confirmRef)
  useModalEscape(!busy, () => {
    if (!busy && !menuOverlayOwnsEscape()) closeOnce()
  })
  useEffect(() => {
    const checkContext = () => {
      if (editor.sessionGeneration !== initialSession.current || editor.state.page !== initialPage.current) closeOnce()
    }
    checkContext()
    return editor.subscribe(checkContext)
  }, [editor])

  const toggle = (index: number) => {
    if (busy || writeBlocked) return
    setSelected(prev => (prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index].sort((a, b) => a - b)))
  }

  const handleImport = async () => {
    if (!selected.length || busy) return
    const session = editor.sessionGeneration, page = editor.state.page
    if (editor.readOnly || isProtectedPage(editor.state.doc, page)) {
      setError(
        editor.readOnly
          ? (editor.readOnlyMessage
              ? translateProfessional(editor.readOnlyMessage, locale)
              : (en ? 'This document is read-only and cannot import TIFF pages.' : '当前文档为只读，无法导入 TIFF 页面。'))
          : (en ? 'Protected external library or system pages cannot import TIFF pages.' : '受保护的外部组件库或系统页面无法导入 TIFF 页面。'),
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      const maxPixels = request.colorManagement ? 8_388_608 : 16_777_216
      const extracted = await extractTiffPages(request.data, selected, maxPixels, request.colorManagement)
      if (editor.sessionGeneration !== session || editor.state.page !== page) {
        closeOnce()
        return
      }
      const created = commitExtractedTiffPages(editor, request.fileName, extracted, {
        anchor: request.anchor,
        importAs, locale,
      })
      if (created.length) {
        editor.notify(
          en
            ? `Imported ${created.length} TIFF ${created.length === 1 ? 'page' : 'pages'}`
            : `已导入 ${created.length} 个 TIFF 页面`,
        )
      }
      closeOnce()
    } catch (err) {
      if (!closed.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const controlsDisabled = busy || writeBlocked
  const alertMessage = error || writeBlockedMessage

  const modal = (
    <div
      ref={backdropRef}
      className="modal-backdrop dialog-backdrop"
      role="presentation"
      onPointerDown={e => {
        e.stopPropagation()
        dismissModalBackdrop(e, closeOnce, pointerDismissed, busy)
      }}
      onClick={e => dismissModalBackdrop(e, closeOnce, pointerDismissed, busy)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={en ? 'Select TIFF pages to import' : '选择要导入的 TIFF 页面'}
        className="dialog-card tiff-page-picker-dialog"
        data-testid="tiff-page-picker-dialog"
        tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, () => { if (!busy && !menuOverlayOwnsEscape()) closeOnce() })}
        style={{ width: 420, maxWidth: '92vw', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <h3 style={{ margin: 0 }}>
          {en ? 'Multi-page TIFF import' : '多页 TIFF 导入'}
        </h3>
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          {en
            ? `${request.fileName} contains ${request.pages.length} pages. Choose which pages to import:`
            : `${request.fileName} 包含 ${request.pages.length} 页，请选择要导入的页面：`}
        </p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="text-button" disabled={controlsDisabled} onClick={() => setSelected(request.pages.map(p => p.index))}>
              {en ? 'Select all' : '全选'}
            </button>
            <button type="button" className="text-button" disabled={controlsDisabled} onClick={() => setSelected([])}>
              {en ? 'Clear' : '取消全选'}
            </button>
          </div>
          <label className="labeled-select" style={{ margin: 0 }}>
            <span>{en ? 'Import as' : '导入为'}</span>
            <AppSelect
              ariaLabel={en ? 'Import TIFF pages as' : '导入方式'}
              value={importAs}
              disabled={controlsDisabled}
              options={[
                { value: 'layers', label: en ? 'Image layers' : '图片图层' },
                { value: 'frames', label: en ? 'Frames (Artboards)' : '独立画框' },
              ]}
              onChange={next => setImportAs(next as TiffImportMode)}
            />
          </label>
        </div>
        <div className="tiff-page-list" style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {request.pages.map(page => (
            <label key={page.index} className="check-row" data-testid={`tiff-page-option-${page.index}`}>
              <input
                type="checkbox"
                aria-label={en ? `Page ${page.index + 1} (${page.width} × ${page.height})` : `第 ${page.index + 1} 页（${page.width} × ${page.height}）`}
                checked={selected.includes(page.index)}
                disabled={controlsDisabled}
                onChange={() => toggle(page.index)}
              />
              <span>
                {en ? `Page ${page.index + 1}` : `第 ${page.index + 1} 页`}
                {' · '}
                {page.width} × {page.height} px
              </span>
            </label>
          ))}
        </div>
        {alertMessage && <p role="alert" style={{ margin: 0, color: 'var(--workspace-danger, #dc2626)', fontSize: 12 }}>{alertMessage}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" disabled={busy} onClick={closeOnce}>
            {en ? 'Cancel' : '取消'}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className="dialog-btn primary"
            data-testid="tiff-page-picker-confirm"
            disabled={controlsDisabled || !selected.length}
            onClick={() => void handleImport()}
          >
            {busy
              ? (en ? 'Importing…' : '正在导入…')
              : en
                ? `Import ${selected.length} ${selected.length === 1 ? 'page' : 'pages'}`
                : `导入所选页面（${selected.length}）`}
          </button>
        </div>
      </div>
    </div>
  )
  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal
}
