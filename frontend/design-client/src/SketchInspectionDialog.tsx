import { createPortal } from 'react-dom'
import { SketchReadOnlyPreview } from './SketchReadOnlyPreview'
import { useEffect, useRef, useState } from 'react'
import { dismissModalBackdrop, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { sketchPageSummary, useProfessionalDialogText } from './professional-dialog-messages'
import type { SketchInspection } from './sketch-inspection'

export function SketchInspectionDialog({ result, onClose, onChoose, pending = false, error, onImportCompatibility, owned = false, cancelPending }: { owned?:boolean; cancelPending?:()=>void; result: SketchInspection | null; onClose: () => void; onChoose?: () => void; pending?: boolean; error?: string; onImportCompatibility?: () => void }) {
  const { locale, tr } = useProfessionalDialogText()
  const dialog = useRef<HTMLElement>(null), close = useRef<HTMLButtonElement>(null), confirm = useRef<HTMLButtonElement>(null)
  const [opened,setOpened]=useState<string|null>(null)
  const identity=result?`${result.owner.document_id}/${result.owner.session_epoch}`:null
  const confirmed=!!identity&&opened===identity
  const canOpen=!!result&&result.preview.status!=='unavailable'
  const unavailableReason=result&&result.preview.status==='unavailable'?result.preview.reason:null
  const backdrop = useRef<HTMLDivElement>(null)
  const dismissed = useRef(false)
  // The lazy native shell already portals and owns focus. Its suspension
  // must hide this child too when a file-close prompt takes over.
  useModalOwnership(backdrop, close, null, !owned)
  const dismiss = () => { if (!pending) onClose() }
  useEffect(() => {
    if (identity && !confirmed && canOpen) {
      confirm.current?.focus({ preventScroll: true })
    } else if (confirmed || unavailableReason !== null || (result && !canOpen)) {
      close.current?.focus({ preventScroll: true })
    } else if (dialog.current && !dialog.current.contains(document.activeElement)) {
      close.current?.focus({ preventScroll: true })
    }
  }, [identity, confirmed, canOpen, unavailableReason, pending, result])
  const content = <div ref={backdrop} className="modal-backdrop" data-desktop-dialog="true" onPointerDown={event => {
    event.stopPropagation()
    dismissModalBackdrop(event,dismiss,dismissed,pending)
  }}>
    <section ref={dialog} tabIndex={-1} className={`remote-modal sketch-open-dialog ${confirmed?'is-open':'is-confirmation'}`} role="dialog" aria-modal="true" aria-labelledby="sketch-inspection-title"
      onKeyDown={event => modalKeyDown(event, dismiss)}>
      <header className="sketch-open-header">
        <div className="dialog-header-title">
          <h2 id="sketch-inspection-title">{confirmed?result!.displayName:tr('打开 Sketch 文件')}</h2>
          {result && <span className="dialog-badge">{sketchPageSummary(result.pageCount, result.layerCount, locale)}</span>}
        </div>
        {result && !confirmed && <p className="dialog-subtitle">{result.displayName}</p>}
      </header>
      <div className="sketch-open-body">
        {confirmed&&result?<SketchReadOnlyPreview result={result}/>:unavailableReason!==null?<div className="dialog-card">
          <p role="alert">{tr('这个文件里有原生只读预览还不能绘制的内容，确认打开保持禁用。选择的文件保持原样。')}</p>
          <p className="dialog-status-note">{tr('可以用兼容格式导入，把图层放进当前画布继续编辑。兼容导入会保留名称、位置、尺寸、颜色和填充透明度；它是可编辑导入，画面以兼容导入结果为准。')}</p>
          {onImportCompatibility
            ? <div><button type="button" className="dialog-btn primary" disabled={pending} onClick={onImportCompatibility}>{tr('用兼容格式导入…')}</button></div>
            : <p className="dialog-status-note">{tr('请从文件菜单选择「导入 Sketch / FIG / SVG / PDF」。')}</p>}
          <p className="dialog-status-note muted">{tr(unavailableReason.includes('Unsupported') ? '文件包含暂不支持的预览内容。' : '原生预览不可用，请尝试兼容导入。')}</p>
        </div>:result?<div className="dialog-card">
          <p className="dialog-status-note">{tr('确认后打开原生画板预览，可切换画板、缩放和平移。')}</p>
          <p className="dialog-status-note">{tr('缺失字体使用项目默认字体。')}</p>
        </div>:<div className="library-empty">
          <p role="status">{pending ? tr('正在等待原生文件检查结果…') : tr('选择 .sketch 文件进行原生只读预览；不会导入当前画布或修改原文件。')}</p>
          {onChoose && <button type="button" className="dialog-btn primary" disabled={pending} onClick={onChoose}>{tr('选择 Sketch 文件…')}</button>}
        </div>}
        {error && <p role="alert">{tr(error)}</p>}
      </div>
      <footer className="sketch-open-footer" data-testid="sketch-open-actions">
        <span>{confirmed?tr('只读预览 · 原文件未修改'):tr('本机只读预览 · 原文件保留')}</span>
        <button type="button" className={confirmed?'primary':undefined} ref={close} disabled={pending && !cancelPending} onClick={pending ? cancelPending : dismiss}>{confirmed?tr('完成'):tr('取消')}</button>
        {!confirmed&&<button type="button" className="primary" ref={confirm} disabled={pending || !canOpen} onClick={()=>{if(!pending && canOpen)setOpened(identity)}}>{tr('确认打开')}</button>}
      </footer>
    </section>
  </div>
  return owned || typeof document === 'undefined' ? content : createPortal(content, document.body)
}
