import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ColorInput } from './ColorInput'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import {
  canvasGridSheetOpen, closeCanvasGridSheet, DEFAULT_CANVAS_GRID_SETTINGS, requestCanvasGridSheet,
  subscribeCanvasGridSheet, updateCanvasGridSettings, useCanvasGridSettings,
} from './canvas-grid-preference'
import './frame-presets.css'

/** Sketch MSGridSheet: page/canvas regular grid parameters. The sheet edits view
 * chrome only; it never mutates the document, history or exports. */
export function SketchCanvasGridDialog({ editor }: { editor: Editor }) {
  const open = useSyncExternalStore(subscribeCanvasGridSheet, canvasGridSheetOpen, () => false)
  useEffect(() => () => closeCanvasGridSheet(), [])
  return open ? <GridSheet editor={editor} /> : null
}

function GridSheet({ editor }: { editor: Editor }) {
  const { locale } = useInterfacePreferences()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const dialog = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  useModalOwnership(dialog, first)
  const settings = useCanvasGridSettings()
  useSyncExternalStore(editor.subscribe, editor.snapshot)
  const [block, setBlock] = useState(String(settings.blockSize))
  const [thick, setThick] = useState(String(settings.thickEvery))
  const blockSize = block.trim() ? Number(block) : NaN
  const thickEvery = thick.trim() ? Number(thick) : NaN
  const valid = Number.isFinite(blockSize) && blockSize >= 1 && blockSize <= 1024 &&
    Number.isInteger(thickEvery) && thickEvery >= 1 && thickEvery <= 64
  const apply = (patch: { blockSize?: number; thickEvery?: number; light?: string; dark?: string }) => {
    if (!valid) return
    updateCanvasGridSettings({
      blockSize: patch.blockSize ?? blockSize,
      thickEvery: patch.thickEvery ?? thickEvery,
      light: patch.light ?? settings.light,
      dark: patch.dark ?? settings.dark,
    })
  }
  const close = () => closeCanvasGridSheet()
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget) close()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel" role="dialog"
      aria-modal="true" aria-label={label('网格设置', 'Grid Settings')}
      onKeyDown={event => modalKeyDown(event, close)}>
      <header>
        <strong>{label('网格设置', 'Grid Settings')}</strong>
        <button type="button" className="dialog-close-btn" aria-label={label('关闭', 'Close')} onClick={close}>×</button>
      </header>
      <form noValidate onSubmit={event => { event.preventDefault(); if (valid) { apply({}); close() } }}>
        <label className="batch-rename-toggle"><input type="checkbox" checked={!!editor.state.grid}
          onChange={event => editor.set({ grid: event.target.checked })} />{label('显示网格', 'Show grid')}</label>
        <div className="dialog-grid-2">
          <label className="dialog-field"><span>{label('网格块大小（px）', 'Grid block size (px)')}</span>
            <input ref={first} type="number" min={1} max={1024} step={1} style={{ width: '100%', textAlign: 'left' }}
              value={block} onChange={event => { const value = event.target.value; setBlock(value)
                if (value.trim() && Number(value) >= 1 && Number(value) <= 1024) apply({ blockSize: Number(value) }) }} />
          </label>
          <label className="dialog-field"><span>{label('粗线间隔（块）', 'Thick lines every (blocks)')}</span>
            <input type="number" min={1} max={64} step={1} style={{ width: '100%', textAlign: 'left' }}
              value={thick} onChange={event => { const value = event.target.value; setThick(value)
                if (value.trim() && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 64) apply({ thickEvery: Number(value) }) }} />
          </label>
        </div>
        <div className="dialog-grid-2">
          <ColorInput label={label('浅色网格线', 'Light grid color')} value={settings.light} onChange={light => apply({ light })} />
          <ColorInput label={label('深色网格线', 'Dark grid color')} value={settings.dark} onChange={dark => apply({ dark })} />
        </div>
        {!valid && <p role="alert">{label('块大小需为 1–1024，粗线间隔需为 1–64 的整数。', 'Block size must be 1–1024 and the thick-line interval a whole number from 1–64.')}</p>}
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" onClick={() => {
            updateCanvasGridSettings(DEFAULT_CANVAS_GRID_SETTINGS)
            setBlock(String(DEFAULT_CANVAS_GRID_SETTINGS.blockSize)); setThick(String(DEFAULT_CANVAS_GRID_SETTINGS.thickEvery))
          }}>{label('设为默认设置', 'Make Default Settings')}</button>
          <button type="button" className="dialog-btn" onClick={close}>{label('取消', 'Cancel')}</button>
          <button type="submit" className="dialog-btn primary" disabled={!valid}>{label('完成', 'Done')}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}

export function requestSketchCanvasGridSheet() {
  requestCanvasGridSheet()
}
