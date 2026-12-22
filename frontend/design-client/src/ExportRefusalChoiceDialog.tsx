import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'

/** A refused export whose refusal the explicit compatibility copy can resolve.
 * `fig` discards the named authored feature; `sketch` bakes the geometry into
 * editable vectors or omits duplicate embedded fonts sharing a PostScript name;
 * `rasterize-png` exports a PNG of the current page when no editable Sketch
 * carrier exists (3D effects, masks, connectors, ...). The default export keeps
 * refusing in every case. */
export type ExportRefusalChoicePrompt = Readonly<{
  kind: 'fig' | 'sketch'
  fallback?: 'bake' | 'discard' | 'rasterize-png' | 'dedupe-fonts'
  document: DesignDocument
  pageId?: string
  label: string
  session: number
  version: number
  /** Localized explanation of the refusal, shown verbatim. */
  reason: string
  /** User-visible names of the layers that blocked the lossless export. */
  blockedLayers?: readonly string[]
}>

export function ExportRefusalChoiceDialog({ prompt, busy, onCancel, onConfirm }: {
  prompt: ExportRefusalChoicePrompt
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  const fallback = prompt.kind === 'fig' ? 'discard' : prompt.fallback ?? 'bake'
  const title = prompt.kind === 'fig'
    ? (en ? 'Native .fig export was refused' : '原生 .fig 导出已被拒绝')
    : fallback === 'rasterize-png'
      ? (en ? 'Sketch export was refused' : 'Sketch 导出已被拒绝')
      : (en ? 'Sketch export was refused' : 'Sketch 导出已被拒绝')
  const note = prompt.kind === 'fig'
    ? (en
      ? 'Review all changes before saving the compatibility copy. Your editable document stays unchanged.'
      : '保存兼容副本前，请核对下一步列出的所有差异。可编辑源文档保持不变。')
    : fallback === 'rasterize-png'
      ? (en
        ? 'Sketch cannot keep these features editable. You can rasterize the current page to a PNG to preserve its appearance, or cancel and keep the native .fd document. Your source document stays unchanged.'
        : 'Sketch 无法保留这些可编辑特性。可以栅格化当前页面并导出 PNG 以保留外观，或取消并保留 .fd 原生文件。源文档保持不变。')
      : fallback === 'dedupe-fonts'
        ? (en
          ? 'Sketch keeps only one embedded font per PostScript name. Continuing omits the duplicate embedded font from the compatibility copy; text stays editable and uses the kept font. Your source document stays unchanged.'
          : 'Sketch 每个 PostScript 名称只能保留一份内嵌字体。继续导出会从兼容副本中省略重复的内嵌字体；文字仍可编辑并使用保留的字体。源文档保持不变。')
        : (en
          ? 'The copy can convert arcs and transformed layers to paths, fit separate strokes to fill outlines and hide outline mask styles. Appearance may change. Your source document stays unchanged.'
          : '兼容副本可能把圆弧和变换后的图层转换为矢量，让独立描边改用填充轮廓，并隐藏轮廓蒙版自身的样式。外观可能改变，源文档保持不变。')
  const confirmLabel = fallback === 'discard'
    ? (en ? 'Discard and continue exporting' : '丢弃后继续导出')
    : fallback === 'rasterize-png'
      ? (en ? 'Rasterize and export PNG' : '栅格化并导出 PNG')
      : fallback === 'dedupe-fonts'
        ? (en ? 'Omit duplicate font and continue' : '省略重复字体并继续导出')
        : (en ? 'Bake to vectors and continue exporting' : '烘焙为矢量并继续导出')
  const layers = prompt.blockedLayers ?? []
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget && !busy) onCancel()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, () => { if (!busy) onCancel() })}>
      <header><strong>{title}</strong></header>
      <div className="frame-preset-body">
        <p className="dialog-status-note">{prompt.reason}</p>
        {layers.length > 0 && <div className="sketch-refusal-layers">
          <p className="dialog-status-note">{en ? 'Affected layers:' : '受阻图层：'}</p>
          <ul aria-label={en ? 'Affected layers' : '受阻图层'}>
            {layers.map(layer => <li key={layer}>{layer}</li>)}
          </ul>
        </div>}
        <p className="dialog-status-note">{note}</p>
        <div className="sketch-dialog-actions">
          <button ref={cancel} className="dialog-btn" disabled={busy} onClick={onCancel}>{en ? 'Cancel' : '取消'}</button>
          <button className="dialog-btn primary" disabled={busy} onClick={onConfirm}>{busy
            ? (en ? 'Exporting…' : '正在导出…')
            : confirmLabel}</button>
        </div>
      </div>
    </section>
  </div>, document.body)
}
