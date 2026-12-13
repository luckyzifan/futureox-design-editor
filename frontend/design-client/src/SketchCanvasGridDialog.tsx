import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ColorInput } from './ColorInput'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import {
  canvasGridSettings, canvasGridSheetOpen, closeCanvasGridSheet, requestCanvasGridSheet,
  saveDefaultCanvasGridSettings, subscribeCanvasGridSheet, updateCanvasGridSettings, useCanvasGridSettings,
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
  const initialRef = useRef<{ settings: ReturnType<typeof canvasGridSettings>; gridVisible: boolean } | null>(null)
  if (initialRef.current === null) {
    initialRef.current = { settings: canvasGridSettings(), gridVisible: !!editor.state.grid }
  }
  const [block, setBlock] = useState(String(settings.blockSize))
  const [thick, setThick] = useState(String(settings.thickEvery))
  const [savedNotice, setSavedNotice] = useState(false)
  const blockSize = block.trim() ? Number(block) : NaN
  const thickEvery = thick.trim() ? Number(thick) : NaN
  const valid = Number.isFinite(blockSize) && blockSize >= 1 && blockSize <= 1024 &&
    Number.isInteger(thickEvery) && thickEvery >= 1 && thickEvery <= 64
  const apply = (patch: { blockSize?: number; thickEvery?: number; light?: string; dark?: string }) => {
    const nextBlock = patch.blockSize ?? blockSize
    const nextThick = patch.thickEvery ?? thickEvery
    if (!(Number.isFinite(nextBlock) && nextBlock >= 1 && nextBlock <= 1024 &&
      Number.isInteger(nextThick) && nextThick >= 1 && nextThick <= 64)) return
    updateCanvasGridSettings({
      blockSize: nextBlock,
      thickEvery: nextThick,
      light: patch.light ?? settings.light,
      dark: patch.dark ?? settings.dark,
    })
  }
  const cancel = () => {
    const initial = initialRef.current
    if (initial) {
      updateCanvasGridSettings(initial.settings)
      if (!!editor.state.grid !== initial.gridVisible) editor.set({ grid: initial.gridVisible })
    }
    closeCanvasGridSheet()
  }
  const done = () => {
    if (!valid) return
    apply({})
    closeCanvasGridSheet()
  }
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={event => {
    event.stopPropagation()
    if (event.target === event.currentTarget) cancel()
  }}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel" role="dialog"
      aria-modal="true" aria-label={label('网格设置', 'Grid Settings')}
      onKeyDown={event => modalKeyDown(event, cancel)}>
      <header>
        <strong>{label('网格设置', 'Grid Settings')}</strong>
        <button type="button" className="dialog-close-btn" aria-label={label('关闭', 'Close')} onClick={cancel}>×</button>
      </header>
      <form noValidate onSubmit={event => { event.preventDefault(); done() }}>
        <label className="batch-rename-toggle"><input type="checkbox" checked={!!editor.state.grid}
          onChange={event => editor.set({ grid: event.target.checked })} />{label('显示网格', 'Show grid')}</label>
        <div className="dialog-grid-2">
          <label className="dialog-field"><span>{label('网格块大小（px）', 'Grid block size (px)')}</span>
            <input ref={first} type="number" min={1} max={1024} step={1} style={{ width: '100%', textAlign: 'left' }}
              value={block} onChange={event => { const value = event.target.value; setBlock(value); setSavedNotice(false)
                if (value.trim() && Number(value) >= 1 && Number(value) <= 1024) apply({ blockSize: Number(value) }) }} />
          </label>
          <label className="dialog-field"><span>{label('粗线间隔（块）', 'Thick lines every (blocks)')}</span>
            <input type="number" min={1} max={64} step={1} style={{ width: '100%', textAlign: 'left' }}
              value={thick} onChange={event => { const value = event.target.value; setThick(value); setSavedNotice(false)
                if (value.trim() && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 64) apply({ thickEvery: Number(value) }) }} />
          </label>
        </div>
        <div className="dialog-grid-2">
          <ColorInput label={label('浅色网格线', 'Light grid color')} value={settings.light} onChange={light => { setSavedNotice(false); apply({ light }) }} />
          <ColorInput label={label('深色网格线', 'Dark grid color')} value={settings.dark} onChange={dark => { setSavedNotice(false); apply({ dark }) }} />
        </div>
        {!valid && <p role="alert">{label('块大小需为 1–1024，粗线间隔需为 1–64 的整数。', 'Block size must be 1–1024 and the thick-line interval a whole number from 1–64.')}</p>}
        {valid && savedNotice && <p role="status" className="dialog-status-note">{label('已将当前网格设置保存为默认值。', 'Saved current grid settings as default.')}</p>}
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" disabled={!valid} onClick={() => {
            if (!valid) return
            const persisted = saveDefaultCanvasGridSettings({
              blockSize,
              thickEvery,
              light: settings.light,
              dark: settings.dark,
            })
            if (initialRef.current) initialRef.current.settings = persisted
            setBlock(String(persisted.blockSize))
            setThick(String(persisted.thickEvery))
            setSavedNotice(true)
          }}>{label('设为默认设置', 'Make Default Settings')}</button>
          <button type="button" className="dialog-btn" onClick={cancel}>{label('取消', 'Cancel')}</button>
          <button type="submit" className="dialog-btn primary" disabled={!valid}>{label('完成', 'Done')}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}

export function requestSketchCanvasGridSheet() {
  requestCanvasGridSheet()
}
