import { useEffect, useRef, useState } from 'react'
import { AppSelect } from './AppSelect'
import type { Editor } from './engine'
import { extractTiffPages, type ExtractedTiffPage, type RasterAdmissionColorSettings, type TiffPageInfo } from './image-import'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { node, paint, type Point } from './model'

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
  const en = options.locale === 'en'
  if (editor.interactionActive) throw new Error(en ? 'Finish the current operation before importing images' : '请结束当前操作后导入图片')
  const stem = fileName.replace(/\.[^.]+$/, '') || 'TIFF'
  const pageId = options.pageId ?? editor.state.page
  if (!editor.state.doc.pages.some(page => page.id === pageId)) throw new Error(en ? 'The target page no longer exists' : '目标页面已不存在')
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
  const [selected, setSelected] = useState<number[]>(() => request.pages.map(p => p.index))
  const [importAs, setImportAs] = useState<TiffImportMode>('layers')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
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
  useModalOwnership(dialogRef, confirmRef)
  useEffect(() => {
    const checkContext = () => {
      if (editor.sessionGeneration !== initialSession.current || editor.state.page !== initialPage.current) closeOnce()
    }
    checkContext()
    return editor.subscribe(checkContext)
  }, [editor])

  const toggle = (index: number) => {
    setSelected(prev => (prev.includes(index) ? prev.filter(i => i !== index) : [...prev, index].sort((a, b) => a - b)))
  }

  const handleImport = async () => {
    if (!selected.length || busy) return
    const session = editor.sessionGeneration, page = editor.state.page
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

  return (
    <div className="dialog-backdrop" role="presentation" onPointerDown={e => { if (e.target === e.currentTarget && !busy) closeOnce() }}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={en ? 'Select TIFF pages to import' : '选择要导入的 TIFF 页面'}
        className="dialog-card tiff-page-picker-dialog"
        data-testid="tiff-page-picker-dialog"
        tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, () => { if (!busy) closeOnce() })}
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
            <button type="button" className="text-button" disabled={busy} onClick={() => setSelected(request.pages.map(p => p.index))}>
              {en ? 'Select all' : '全选'}
            </button>
            <button type="button" className="text-button" disabled={busy} onClick={() => setSelected([])}>
              {en ? 'Clear' : '取消全选'}
            </button>
          </div>
          <label className="labeled-select" style={{ margin: 0 }}>
            <span>{en ? 'Import as' : '导入为'}</span>
            <AppSelect
              ariaLabel={en ? 'Import TIFF pages as' : '导入方式'}
              value={importAs}
              disabled={busy}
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
                disabled={busy}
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
        {error && <p role="alert" style={{ margin: 0, color: '#dc2626', fontSize: 12 }}>{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dialog-btn" disabled={busy} onClick={closeOnce}>
            {en ? 'Cancel' : '取消'}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className="dialog-btn primary"
            data-testid="tiff-page-picker-confirm"
            disabled={busy || !selected.length}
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
}
