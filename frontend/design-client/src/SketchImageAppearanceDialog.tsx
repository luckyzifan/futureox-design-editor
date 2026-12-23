import { useRef } from 'react'
import { createPortal } from 'react-dom'
import type { SketchImageAppearanceDiagnostic } from './import-file-worker'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import type { DesignDocument } from './model'

export type SketchImageAppearancePrompt = Readonly<{
  document: DesignDocument
  session: number
  version: number
  fontConflict?: string
  completed?: readonly SketchImageAppearanceDiagnostic[]
}>

export function isSketchImageAppearanceRefusal(error: unknown): boolean {
  return String(error).includes('Sketch cannot preserve image transform/adjust')
}

export function SketchImageAppearanceDialog({prompt, busy, onCancel, onConfirm}: {
  prompt: SketchImageAppearancePrompt
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  const title = en ? 'Sketch cannot preserve image adjustments losslessly' : 'Sketch 无法无损保留图片调整'
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget && !busy) onCancel()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={title} onKeyDown={event => modalKeyDown(event, () => { if (!busy) onCancel() })}>
      <header><strong>{title}</strong></header>
      <div className="frame-preset-body">
        {prompt.completed ? <>
          <p className="dialog-status-note" role="status">{en
            ? `The Sketch copy was generated with appearance-baked images on ${prompt.completed.length} layer(s). The editable source document is unchanged.`
            : `已生成 Sketch 副本，并烘焙以下 ${prompt.completed.length} 个图层的图片外观；可编辑源文档保持不变。`}</p>
          <ul aria-label={en ? 'Appearance-baked layers' : '已烘焙外观的图层'}>
            {prompt.completed.map(item => <li key={`${item.layerId}:${item.paintId}`}>
              {item.layerName || item.layerId} — {item.size[0]} × {item.size[1]}
            </li>)}
          </ul>
          <div className="sketch-dialog-actions">
            <button ref={cancel} className="dialog-btn primary" onClick={onCancel}>{en ? 'Done' : '完成'}</button>
          </div>
        </> : <>
          <p className="dialog-status-note">{en
            ? 'The default export was refused. Preserve Appearance bakes supported image adjustments, crops and transforms at the current layer size into a Sketch copy. Other unsupported content still refuses export. The editable source document and original images remain unchanged.'
            : '默认导出已拒绝。选择“保留外观”会把支持的图片调整、裁剪与变换按当前图层尺寸烘焙到 Sketch 副本；其他不支持的内容仍会拒绝。可编辑源文档和原始图片保持不变。'}</p>
          {prompt.fontConflict && <p className="dialog-status-note">{en
            ? `The image-preserving copy also contains conflicting embedded fonts named ${prompt.fontConflict}. A compatible copy can deduplicate them, which may change text appearance. Review the losses before saving.`
            : `保留外观的副本中还有重名嵌入字体 ${prompt.fontConflict}。兼容副本可去重字体，但文字外观可能改变；保存前请查看损失提示。`}</p>}
          <div className="sketch-dialog-actions">
            <button ref={cancel} className="dialog-btn" disabled={busy} onClick={onCancel}>{en ? 'Cancel' : '取消'}</button>
            <button className="dialog-btn primary" disabled={busy} onClick={onConfirm}>{busy
              ? (en ? 'Exporting…' : '正在导出…')
              : prompt.fontConflict ? (en ? 'Preserve Appearance and Review Font Deduplication' : '保留外观并审核字体去重') : (en ? 'Preserve Appearance and Export' : '保留外观并导出')}</button>
          </div>
        </>}
      </div>
    </section>
  </div>, document.body)
}
