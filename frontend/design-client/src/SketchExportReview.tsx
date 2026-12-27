import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import type { DesignDocument } from './model'
import { dismissModalBackdrop, menuOverlayOwnsEscape, modalKeyDown, useModalEscape, useModalOwnership } from './modal-keyboard'
import { sketchExportNoticeText } from './sketch-export-failure-text'
import type { InterfaceLocale } from './interface-preference'

export const DEFAULT_SKETCH_MESH_RASTER_SIZE = 512
export const SKETCH_MESH_RASTER_SIZES = [128, 192, 256, 512, 1024, 2048] as const

export type SketchExportReviewChoice = Readonly<{ approved: boolean; meshRasterSize: number }>

/** True when the document contains a mesh gradient fill or stroke that the
 * Sketch encoder will rasterize. */
export function sketchExportMeshPresent(doc: DesignDocument): boolean {
  for (const node of Object.values(doc.nodes)) {
    if (node.fills.some(paint => paint.kind === 'mesh' || !!paint.mesh)) return true
    if (node.strokes.some(stroke => stroke.paint.kind === 'mesh' || !!stroke.paint.mesh)) return true
  }
  const styles = doc.designSystem?.styles
  if (styles) {
    for (const shared of Object.values(styles)) {
      if (!Array.isArray(shared.value)) continue
      if (shared.value.some(value => value && typeof value === 'object' &&
        ((value as { kind?: string }).kind === 'mesh' || 'mesh' in value))) return true
      if ((shared.strokes ?? []).some(stroke => stroke.paint.kind === 'mesh' || !!stroke.paint.mesh)) return true
    }
  }
  return false
}

type Review = {
  messages: string[]
  meshRasterSize: number
  finish: (choice: SketchExportReviewChoice) => void
}

function ReviewDialog({ review, en, onRasterSize }: {
  review: Review
  en: boolean
  onRasterSize: (size: number) => void
}) {
  const backdrop = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const pointerDismissed = useRef(false)
  const close = () => review.finish({ approved: false, meshRasterSize: review.meshRasterSize })
  useModalOwnership(backdrop, cancel)
  useModalEscape(true, () => {
    if (!menuOverlayOwnsEscape()) close()
  })
  const title = en ? 'Review Sketch export changes' : '检查 Sketch 导出差异'
  return createPortal(<div
    ref={backdrop}
    className="frame-preset-backdrop"
    onPointerDown={event => {
      event.stopPropagation()
      dismissModalBackdrop(event, close, pointerDismissed)
    }}
    onClick={event => dismissModalBackdrop(event, close, pointerDismissed)}
  >
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={title} data-testid="sketch-export-review"
      onKeyDown={event => modalKeyDown(event, () => { if (!menuOverlayOwnsEscape()) close() })}>
      <header><strong>{title}</strong></header>
      <div className="frame-preset-body">
        {review.messages.length > 0 && <ul aria-label={en ? 'Export compatibility notes' : '导出兼容性说明'}>
          {review.messages.map((message, index) => <li key={`${index}:${message}`}>{message}</li>)}
        </ul>}
        {review.meshRasterSize > 0 && <label className="labeled-select sketch-export-mesh-resolution">
          {en ? 'Mesh gradient bake resolution' : '网格渐变烘焙分辨率'}
          <AppSelect
            ariaLabel={en ? 'Mesh gradient bake resolution' : '网格渐变烘焙分辨率'}
            value={String(review.meshRasterSize)}
            options={SKETCH_MESH_RASTER_SIZES.map(size => ({ value: String(size), label: `${size} × ${size}` }))}
            onChange={value => onRasterSize(Number(value))}
          />
        </label>}
        <p className="dialog-status-note">{en
          ? 'The editable source document stays unchanged. Keep the .fd file for full fidelity.'
          : '可编辑源文档保持不变；如需完整编辑能力请同时保留 .fd 文件。'}</p>
        <div className="sketch-dialog-actions">
          <button ref={cancel} type="button" className="dialog-btn" onClick={close}>{en ? 'Cancel' : '取消'}</button>
          <button type="button" className="dialog-btn primary" onClick={() => review.finish({ approved: true, meshRasterSize: review.meshRasterSize })}>{en ? 'Export anyway' : '继续导出'}</button>
        </div>
      </div>
    </section>
  </div>, document.body)
}

/** Sketch compatibility preflight review: shows every lossy notice the real
 * encoder produced before any file is written, and lets the user choose the
 * mesh-gradient raster resolution when one is baked. */
export function useSketchExportReview(locale: InterfaceLocale | string) {
  const [review, setReview] = useState<Review>()
  const pending = useRef<Review | undefined>(undefined)
  const en = locale === 'en'
  const interfaceLocale: InterfaceLocale = en ? 'en' : 'zh-CN'
  useEffect(() => () => pending.current?.finish({ approved: false, meshRasterSize: DEFAULT_SKETCH_MESH_RASTER_SIZE }), [])
  function approve(notes: readonly string[], signal: AbortSignal, options?: { hasMesh?: boolean }): Promise<SketchExportReviewChoice> {
    const hasMesh = !!options?.hasMesh || notes.some(note => /fill-mesh-rasterized/.test(note))
    if (signal.aborted || pending.current) {
      return Promise.resolve({ approved: false, meshRasterSize: DEFAULT_SKETCH_MESH_RASTER_SIZE })
    }
    const messages = [...new Set(notes.map(note => sketchExportNoticeText(note, interfaceLocale)))]
    if (!messages.length && !hasMesh) {
      return Promise.resolve({ approved: true, meshRasterSize: DEFAULT_SKETCH_MESH_RASTER_SIZE })
    }
    return new Promise<SketchExportReviewChoice>(resolve => {
      const abort = () => finish({ approved: false, meshRasterSize: DEFAULT_SKETCH_MESH_RASTER_SIZE })
      function finish(choice: SketchExportReviewChoice) {
        if (pending.current?.finish !== finish) return
        signal.removeEventListener('abort', abort)
        pending.current = undefined
        setReview(undefined)
        resolve(signal.aborted ? { approved: false, meshRasterSize: choice.meshRasterSize } : choice)
      }
      pending.current = {
        messages,
        meshRasterSize: hasMesh ? DEFAULT_SKETCH_MESH_RASTER_SIZE : 0,
        finish,
      }
      signal.addEventListener('abort', abort, { once: true })
      setReview(pending.current)
    })
  }
  const updateRaster = (size: number) => {
    const current = pending.current
    if (!current || !SKETCH_MESH_RASTER_SIZES.includes(size as typeof SKETCH_MESH_RASTER_SIZES[number])) return
    const next = { ...current, meshRasterSize: size }
    pending.current = next
    setReview(next)
  }
  return { approve, dialog: review && <ReviewDialog review={review} en={en} onRasterSize={updateRaster} /> }
}
