import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { smartLayoutDirections, type SketchSmartLayoutDirection } from './SketchSmartLayoutEditor'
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
  const title = en ? 'Choose Smart Layout' : '选择智能布局'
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
      <form onSubmit={event => { event.preventDefault(); choice.apply(direction); close() }}>
        <label>{en ? 'Direction' : '方向'}
          <select ref={field} value={direction} onChange={event => setDirection(event.currentTarget.value as SketchSmartLayoutDirection)}>
            {smartLayoutDirections.map(option => <option key={option.id} value={option.id}>{en ? option.en : option.zh}</option>)}
          </select>
        </label>
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" onClick={close}>{en ? 'Cancel' : '取消'}</button>
          <button type="submit" className="dialog-btn primary">{en ? 'Apply' : '应用'}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}
