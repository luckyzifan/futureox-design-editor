import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import {
  applyFigmaVectorOperation,
  bindFigmaVectorDialog,
  figmaVectorOperationIsCurrent,
  validFigmaVectorValue,
  type FigmaVectorOperationTarget,
} from './figma-vector-menu'
import './frame-presets.css'

export function FigmaVectorOperationDialog({ editor }: { editor: Editor }) {
  const [target, setTarget] = useState<FigmaVectorOperationTarget | null>(null)
  useEffect(() => bindFigmaVectorDialog(editor, setTarget), [editor])
  return target && <VectorOperation editor={editor} target={target} onClose={() => setTarget(null)} />
}

function VectorOperation({ editor, target, onClose }: { editor: Editor; target: FigmaVectorOperationTarget; onClose: () => void }) {
  const { locale } = useInterfacePreferences()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const title = target.kind === 'simplify' ? label('简化矢量', 'Simplify Vector') : label('偏移矢量', 'Offset Vector')
  const dialog = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  useModalOwnership(dialog, first)
  const [raw, setRaw] = useState(String(target.defaultValue))
  const [failure, setFailure] = useState('')
  const value = Number(raw)
  const current = figmaVectorOperationIsCurrent(editor, target)
  const valid = validFigmaVectorValue(target, value)
  const validation = !current ? label('选区已变化，请重新打开该命令。', 'The selection changed. Reopen the command.')
    : !valid ? (target.kind === 'simplify'
      ? label('请输入 0–100 之间的简化程度。', 'Enter a simplification amount from 0 to 100.')
      : label('请输入 -10000 到 10000 之间的偏移距离。', 'Enter an offset from -10000 to 10000.'))
      : failure
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget) onClose()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel" role="dialog"
      aria-modal="true" aria-label={title} data-testid="figma-vector-operation" data-operation={target.kind}
      onKeyDown={event => modalKeyDown(event, onClose)}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="dialog-close-btn" aria-label={label('关闭', 'Close')} onClick={onClose}>×</button>
      </header>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        if (!current || !valid) return
        const result = applyFigmaVectorOperation(editor, target, value)
        if (result?.status === 'committed' || result?.status === 'unchanged') onClose()
        else setFailure(result?.status === 'rejected' ? result.message : label('无法应用该矢量命令。', 'Could not apply the vector command.'))
      }}>
        <p className="dialog-status-note">{target.kind === 'simplify'
          ? label('移除偏离相邻锚点连线小于该距离的采样点；曲线按该公差折线近似。', 'Removes samples within this distance of the line between their neighbors; curves are approximated within this tolerance.')
          : label('正值向外偏移，负值向内偏移。路径偏移会随图层一起保存。', 'Positive values offset outward; negative values offset inward. The offset is saved with the layer.')}</p>
        <label>{target.kind === 'simplify' ? label('简化程度：', 'Simplify:') : label('偏移距离：', 'Offset:')}
          <input ref={first} type="number" step={target.kind === 'simplify' ? 1 : 0.5}
            min={target.kind === 'simplify' ? 0 : -10000} max={target.kind === 'simplify' ? 100 : 10000}
            aria-label={title} value={raw} disabled={!current}
            onChange={event => { setRaw(event.target.value); setFailure('') }} />
        </label>
        {validation ? <p role="alert">{validation}</p> : null}
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" onClick={onClose}>{label('取消', 'Cancel')}</button>
          <button type="submit" className="dialog-btn primary" disabled={!current || !valid}>{label('应用', 'Apply')}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}