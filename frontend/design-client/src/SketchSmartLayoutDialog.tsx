import { SketchSelect } from './SketchSelect'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { smartLayoutDirections, validateSmartLayoutLimits, type SketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
import { bindSmartLayoutChooser, type SmartLayoutChoice } from './sketch-smart-layout-menu'
import './frame-presets.css'

export function SketchSmartLayoutDialog({ editor }: { editor: Editor }) {
  const [choice, setChoice] = useState<SmartLayoutChoice | null>(null)
  useEffect(() => bindSmartLayoutChooser(editor, setChoice), [editor])
  useEffect(() => {
    if (choice) return editor.subscribe(() => { if (!choice.isCurrent()) setChoice(null) })
  }, [editor, choice])
  return choice && <ChooseDirection choice={choice} close={() => setChoice(null)} />
}

function ChooseDirection({ choice, close }: { choice: SmartLayoutChoice, close(): void }) {
  const en = useInterfacePreferences().locale === 'en'
  const dialog = useRef<HTMLElement>(null), field = useRef<HTMLSelectElement>(null)
  useModalOwnership(dialog, field)
  const [direction, setDirection] = useState(choice.initial)
  const [minSizeText, setMinSizeText] = useState(choice.initialMinSize && choice.initialMinSize > 0 ? String(choice.initialMinSize) : '')
  const [maxSizeText, setMaxSizeText] = useState(choice.initialMaxSize && choice.initialMaxSize > 0 ? String(choice.initialMaxSize) : '')
  const title = en ? 'Choose Smart Layout' : '选择智能布局'
  const validation = direction === 'none'
    ? { min: 0, max: 0, minInvalid: false, maxInvalid: false, rangeInvalid: false }
    : validateSmartLayoutLimits(minSizeText, maxSizeText)
  const invalid = validation.minInvalid || validation.maxInvalid
  const errorText = validation.rangeInvalid
    ? (en ? 'Min Size must be less than or equal to Max Size.' : '最小尺寸不能大于最大尺寸。')
    : invalid
      ? (en ? 'Enter a non-negative number.' : '请输入非负数值。')
      : ''
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget) close()
  }}>
    <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
      className="frame-preset-panel sketch-replacement-panel" onKeyDown={event => modalKeyDown(event, close)}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="dialog-close-btn" aria-label={en ? 'Close' : '关闭'} onClick={close}>×</button>
      </header>
      <form onSubmit={event => {
        event.preventDefault()
        if (invalid) return
        choice.apply(direction, direction === 'none' ? undefined : {
          minSize: validation.min,
          maxSize: validation.max,
        })
        close()
      }}>
        <label>{en ? 'Direction' : '方向'}
          <SketchSelect ref={field} value={direction} onChange={event => setDirection(event.currentTarget.value as SketchSmartLayoutDirection)}>
            {smartLayoutDirections.map(option => <option key={option.id} value={option.id}>{en ? option.en : option.zh}</option>)}
          </SketchSelect>
        </label>
        {direction !== 'none' && (
          <>
            <div className="field-grid sketch-smart-layout-limits">
              <label><span>{en ? 'Min Size' : '最小尺寸'}</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  aria-invalid={validation.minInvalid || undefined}
                  data-testid="sketch-smart-layout-dialog-min-size"
                  placeholder={en ? 'Auto' : '自动'}
                  value={minSizeText}
                  onChange={event => setMinSizeText(event.currentTarget.value)}
                />
              </label>
              <label><span>{en ? 'Max Size' : '最大尺寸'}</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  aria-invalid={validation.maxInvalid || undefined}
                  data-testid="sketch-smart-layout-dialog-max-size"
                  placeholder={en ? 'Auto' : '自动'}
                  value={maxSizeText}
                  onChange={event => setMaxSizeText(event.currentTarget.value)}
                />
              </label>
            </div>
            {errorText && <p className="sketch-smart-layout-error" role="alert">{errorText}</p>}
          </>
        )}
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" onClick={close}>{en ? 'Cancel' : '取消'}</button>
          <button type="submit" className="dialog-btn primary" disabled={invalid}>{en ? 'Apply' : '应用'}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}
