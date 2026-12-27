import { NumericDraftControl } from './NumericDraftControl'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { menuOverlayOwnsEscape } from './modal-keyboard'
import { useMakeGridPreview } from './VectorEditOverlay'
import {
  applySketchGrid, bindMakeGridDialog, clearMakeGridPreview, makeGridTargetIsCurrent, MAX_GRID_CELLS,
  setMakeGridPreview, validMakeGridOptions, type MakeGridTarget,
} from './sketch-make-grid'
import './frame-presets.css'

export function SketchMakeGridDialog({ editor }: { editor: Editor }) {
  const { uiMode } = useInterfacePreferences()
  const [target, setTarget] = useState<MakeGridTarget | null>(null)
  useEffect(() => {
    if (uiMode !== 'sketch') {
      clearMakeGridPreview(editor)
      setTarget(null)
      return
    }
    return bindMakeGridDialog(editor, setTarget)
  }, [editor, uiMode])
  useEffect(() => {
    if (!target || uiMode !== 'sketch') clearMakeGridPreview(editor)
    return () => clearMakeGridPreview(editor)
  }, [editor, target, uiMode])
  if (uiMode !== 'sketch' || !target) return null
  return <GridSettings editor={editor} target={target} onClose={() => {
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
  const [failure, setFailure] = useState('')
  const number = (value: string) => value.trim() ? Number(value) : NaN
  const options = { rows: number(fields.rows), columns: number(fields.columns), gapX: number(fields.gapX), gapY: number(fields.gapY) }
  // Canvas handle drags publish through the preview channel; the dialog must
  // follow them (Rotate Copies syncs its center the same way) so confirming
  // commits the dragged lattice instead of the stale typed fields.
  const preview = useMakeGridPreview(editor)
  const canvasOptions = preview && preview.target === target ? preview.options : null
  useEffect(() => {
    if (!canvasOptions) return
    setFields(previous => {
      const next = {
        rows: String(canvasOptions.rows), columns: String(canvasOptions.columns),
        gapX: String(canvasOptions.gapX), gapY: String(canvasOptions.gapY),
      }
      return previous.rows === next.rows && previous.columns === next.columns &&
        previous.gapX === next.gapX && previous.gapY === next.gapY ? previous : next
    })
  }, [canvasOptions])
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
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
      if (document.querySelector('[aria-modal="true"]') || menuOverlayOwnsEscape()) return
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
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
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
        if (!current || !valid) return
        // Commit exactly what the canvas preview shows; the synced fields
        // agree with it, but the channel value wins if a drag just landed.
        const result = applySketchGrid(editor, target, canvasOptions ?? options)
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
            <NumericDraftControl ref={key === 'rows' ? first : undefined} min={min}
              max={step === '1' ? MAX_GRID_CELLS : 1e6} step={step === '1' ? 1 : 0.01}
              style={{ width: '100%', textAlign: 'left' }}
              value={fields[key]} disabled={!current} onValue={value => {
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