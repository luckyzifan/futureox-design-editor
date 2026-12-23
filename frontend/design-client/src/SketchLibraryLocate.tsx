import { useEffect, useRef, useState } from 'react'
import { HostFileInput } from './HostFileInput'
import { X } from 'lucide-react'
import { modalKeyDown } from './modal-keyboard'
import type { SketchOpenBlock } from './sketch-library-locate'
import { sourceErrorSummary } from './source-error-text'
import { useProfessionalDialogText } from './professional-dialog-messages'

/** Locate a local .sketch library before open. Failure stays an error and does not adopt a document. */
export function SketchLibraryLocate({ block, error, busy, onClose, onAttach, onOpenSource }: {
  block: SketchOpenBlock
  error: string
  busy: boolean
  onClose: () => void
  onAttach: (libraries: File[]) => Promise<void>
  onOpenSource?: () => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const [files, setFiles] = useState<File[]>([])
  const [localError, setLocalError] = useState('')
  const closeButton = useRef<HTMLButtonElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeButton.current?.focus({ preventScroll: true })
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => {
      window.removeEventListener('keydown', onEscape, true)
      if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true })
    }
  }, [])
  const title = block.kind === 'style' ? '缺少外部图层样式'
    : block.kind === 'symbol' ? '缺少外部符号'
    : block.kind === 'corrupt' ? '损坏的覆盖引用'
    : '无法映射的字段'
  const canOpenSource = block.kind === 'corrupt' && !!onOpenSource
  const guidance = canOpenSource
    ? '源文件工作副本保留原始覆盖，可按画板编辑其他内容。'
    : block.kind === 'corrupt' ? '这是损坏的图层引用。更换无关库不能生成这个图层，源文件保持未打开。'
    : block.kind === 'unmapped'
      ? '这个覆盖没有可编辑映射。不会跳过该字段，也不会关闭无损保护。源文件保持未打开。'
      : block.canAttach
        ? '只按 symbolID 或共享样式 ID 对接。名称相同不会被当成同一个组件。附上库之后如果仍然缺失，文件保持未打开。'
        : '这份库有成员超过现有条目上限，没有展开。不能据此判断定义是否缺失，也不会提高上限。请改用一份在条目上限内、且包含该 ID 的 .sketch 库，然后重新打开工程。'
  return <section className="sketch-library-locate" role="dialog" aria-modal="true" aria-label={tr('定位 Sketch 库')} data-desktop-dialog tabIndex={-1}
    onKeyDown={event => modalKeyDown(event, onClose)}>
    <section className="source-status-card" data-error="true">
      <div className="source-status-title"><strong>{tr(title)}</strong>
        <button ref={closeButton} type="button" aria-label={tr('关闭库定位')} onClick={onClose}><X size={14} /></button></div>
      <p role="alert">{sourceErrorSummary(error, locale)}</p>
      <p>{tr(guidance)}</p>
      {block.canAttach && <label className="sketch-library-file">{tr('定位本地 .sketch 库')}
        <HostFileInput aria-label={tr('选择本地 Sketch 库')} accept=".sketch,application/zip" multiple disabled={busy}
          onFiles={files => { setFiles(files); setLocalError('') }} />
      </label>}
      {localError && <p role="alert">{tr(localError)}</p>}
      {block.canAttach && <div className="sketch-library-actions">
        <button type="button" className="dialog-btn primary" disabled={busy || files.length === 0} onClick={() => void onAttach(files).catch(failure => setLocalError(failure instanceof Error ? failure.message : String(failure)))}>{tr('按 ID 核对并重新打开')}</button>
      </div>}
      {canOpenSource && <div className="sketch-library-actions">
        <button type="button" className="dialog-btn primary" disabled={busy} onClick={onOpenSource}>{tr('打开源文件工作副本')}</button>
      </div>}
      <details className="dialog-details" style={{ marginTop: 8 }}><summary>{tr('技术详情')}</summary><div className="dialog-details-body"><pre style={{ margin: 0 }}>{error}</pre></div></details>
    </section>
  </section>
}
