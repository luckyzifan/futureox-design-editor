import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import {
  applySketchGrid, bindMakeGridDialog, clearMakeGridPreview, getMakeGridPreview, makeGridTargetIsCurrent, MAX_GRID_CELLS,
  setMakeGridPreview, subscribeMakeGridPreview, validMakeGridOptions, type MakeGridTarget,
} from './sketch-make-grid'
import './frame-presets.css'

export function SketchMakeGridDialog({ editor }: { editor: Editor }) {
  const [target, setTarget] = useState<MakeGridTarget | null>(null)
  useEffect(() => bindMakeGridDialog(editor, setTarget), [editor])
  useEffect(() => {
    if (!target) clearMakeGridPreview(editor)
    return () => clearMakeGridPreview(editor)
  }, [editor, target])
  return target && <GridSettings editor={editor} target={target} onClose={() => {
    clearMakeGridPreview(editor)
    setTarget(null)
  }} />
}

/** Sketch Arrange > Make Grid: a non-blocking floating panel over a live canvas
 * preview. Nothing is written to the document until the grid is confirmed, so
 * Esc/Cancel leaves no residue and Create Grid is one undo step. */
function GridSettings({ editor, target, onClose }: { editor: Editor; target: MakeGridTarget; onClose: () => void }) {
  const { locale } = useInterfacePreferences()
  const label = (zh: string, en: string) => locale === 'en' ? en : zh
  const title = label('制作网格', 'Make Grid')
  const dialog = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  useSyncExternalStore(editor.subscribe, editor.snapshot)
  useLayoutEffect(() => {
    const panel = dialog.current
    const previous = document.activeElement
    first.current?.focus({ preventScroll: true })
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && panel?.contains(document.activeElement))
        previous.focus({ preventScroll: true })
    }
  }, [])
  const { existing, cells } = target.source
  const [fields, setFields] = useState(() => {
    const rows = Math.max(2, existing.rows), columns = Math.max(2, existing.columns)
    const expand = rows * columns <= MAX_GRID_CELLS
    return { rows: String(expand ? rows : existing.rows), columns: String(expand ? columns : existing.columns),
      gapX: String(existing.gapX), gapY: String(existing.gapY) }
  })
  useEffect(() => subscribeMakeGridPreview(editor, () => {
    const preview = getMakeGridPreview(editor)
    if (!preview || preview.target !== target) return
    const next = preview.options
    setFields(previous => {
      if (Number(previous.rows) === next.rows && Number(previous.columns) === next.columns &&
          Number(previous.gapX) === next.gapX && Number(previous.gapY) === next.gapY) return previous
      return { rows: String(next.rows), columns: String(next.columns), gapX: String(next.gapX), gapY: String(next.gapY) }
    })
  }), [editor, target])
  const [failure, setFailure] = useState('')
  const number = (value: string) => value.trim() ? Number(value) : NaN
  const options = { rows: number(fields.rows), columns: number(fields.columns), gapX: number(fields.gapX), gapY: number(fields.gapY) }
  const current = makeGridTargetIsCurrent(editor, target)
  const valid = validMakeGridOptions(target, options)
  const added = options.rows * options.columns - cells.length
  const validation = !current ? label('选区已变化，请重新打开制作网格。', 'The selection changed. Reopen Make Grid.') : !valid
    ? label(`请保留已有行列，输入有限间距。网格最多 ${MAX_GRID_CELLS} 格。`,
      `Keep the existing rows and columns and enter finite gaps. The grid can have up to ${MAX_GRID_CELLS} cells.`)
    : failure

  useEffect(() => {
    if (!current || !valid) {
      clearMakeGridPreview(editor)
      return
    }
    setMakeGridPreview(editor, { target, options: { ...options } })
    // `options` is derived from the four field strings above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, target, current, fields.rows, fields.columns, fields.gapX, fields.gapY])

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [onClose])

  return createPortal(<div className="rotate-copies-floating-layer">
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel rotate-copies-floating-hud"
      role="dialog" aria-modal="false" aria-label={title} data-testid="make-grid-dialog" onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) onClose()
      }}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="dialog-close-btn" aria-label={label('关闭', 'Close')} onClick={onClose}>×</button>
      </header>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        if (!current) return
        const preview = getMakeGridPreview(editor)
        const submitOptions = preview && preview.target === target ? preview.options : options
        if (!validMakeGridOptions(target, submitOptions)) return
        const result = applySketchGrid(editor, target, submitOptions)
        if (result?.status === 'committed' || result?.status === 'unchanged') {
          clearMakeGridPreview(editor)
          onClose()
        } else setFailure(result?.status === 'rejected' ? result.message : label('无法制作网格。', 'Could not make the grid.'))
      }}>
        <p className="dialog-status-note">{label('画布上的虚线是网格预览。确认后生成副本，Esc 取消。',
          'Dashed outlines on the canvas preview the grid. Confirm to create the copies, or press Esc to cancel.')}</p>
        <div className="dialog-grid-2">
          {([
            ['rows', label('行数', 'Rows'), existing.rows, '1'],
            ['columns', label('列数', 'Columns'), existing.columns, '1'],
            ['gapX', label('水平间距', 'Horizontal gap'), -1e6, 'any'],
            ['gapY', label('垂直间距', 'Vertical gap'), -1e6, 'any'],
          ] as const).map(([key, name, min, step]) => <label key={key} className="dialog-field"><span>{name}</span>
            <input ref={key === 'rows' ? first : undefined} type="number" min={min} step={step}
              style={{ width: '100%', textAlign: 'left' }}
              value={fields[key]} disabled={!current} onChange={event => {
                const value = event.target.value
                setFields(previous => ({ ...previous, [key]: value }))
                setFailure('')
              }} />
          </label>)}
        </div>
        {validation ? <p role="alert">{validation}</p> : <p role="status" className="dialog-status-note">{label(`新增 ${added} 个副本`, `${added} new copies`)}</p>}
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" onClick={onClose}>{label('取消', 'Cancel')}</button>
          <button type="submit" className="dialog-btn primary" disabled={!current || !valid}>{label('生成网格', 'Create Grid')}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}