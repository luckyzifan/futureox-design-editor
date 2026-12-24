import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { formatListMarker, TEXT_LIST_NUMBER_STYLES, type TextListNumberStyle } from './list-options'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { usePropertyText } from './property-interface-messages'
import {
  applySketchListOptions,
  sketchListOptionsValueFromStyle,
  sketchListOptionsError,
  subscribeSketchListOptionsDialog,
  type SketchListOptionsValue,
} from './sketch-list-options'
import './frame-presets.css'

export function SketchListOptionsDialog({ editor }: { editor: Editor }) {
  const { tr } = usePropertyText()
  const [open, setOpen] = useState<{ ids: string[]; session: number; docId: string } | null>(null)
  const [kind, setKind] = useState<SketchListOptionsValue['kind']>('none')
  const [level, setLevel] = useState('0')
  const [start, setStart] = useState('1')
  const [prefix, setPrefix] = useState('')
  const [suffix, setSuffix] = useState('')
  const [bullet, setBullet] = useState('')
  const [numberStyle, setNumberStyle] = useState<TextListNumberStyle | ''>('')
  const [error, setError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const firstControl = useRef<HTMLElement>(null)
  useModalOwnership(dialog, firstControl, undefined, open !== null)

  useEffect(() => subscribeSketchListOptionsDialog(request => {
    if (request.editor !== editor) return
    const ids = editor.topSelection().filter(id => editor.state.doc.nodes[id]?.kind === 'text')
    if (!ids.length) return
    const first = editor.state.doc.nodes[ids[0]]
    const value = sketchListOptionsValueFromStyle(first.textStyle)
    setKind(value.kind)
    setLevel(String(value.level))
    setStart(String(value.start))
    setPrefix(value.prefix)
    setSuffix(value.suffix)
    setBullet(value.bullet)
    setNumberStyle(value.numberStyle)
    setError('')
    setOpen({ ids, session: editor.sessionGeneration, docId: editor.state.doc.id })
  }), [editor])

  useLayoutEffect(() => {
    if (!open) return
    const control = firstControl.current
    if (control && !('disabled' in control && (control as HTMLButtonElement).disabled)) {
      control.focus({ preventScroll: true })
    }
  }, [open])

  if (!open) return null

  const value: SketchListOptionsValue = {
    kind,
    level: Number(level),
    start: Number(start),
    prefix,
    suffix,
    bullet,
    numberStyle,
  }
  const preview = kind === 'none'
    ? ''
    : formatListMarker(kind, Number.isFinite(value.level) ? value.level : 0, kind === 'ordered' ? (Number.isFinite(value.start) ? value.start : 1) : 1, {
        bullet: bullet || undefined,
        numberStyle: numberStyle || undefined,
        prefix,
        suffix,
      })

  const apply = () => {
    if (editor.sessionGeneration !== open.session || editor.state.doc.id !== open.docId) {
      setError(tr('文档已变化，请关闭后重新打开'))
      return
    }
    const validation = sketchListOptionsError(value)
    if (validation) {
      setError(tr(validation))
      return
    }
    try {
      applySketchListOptions(editor, open.ids, value)
      setOpen(null)
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? tr(cause.message) : String(cause))
    }
  }

  return createPortal(
    <div
      className="frame-preset-backdrop"
      onPointerDown={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) setOpen(null)
      }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        data-testid="sketch-list-options-dialog"
        className="frame-preset-panel sketch-replacement-panel"
        role="dialog"
        aria-modal="true"
        aria-label={tr('列表选项')}
        onKeyDown={event => modalKeyDown(event, () => setOpen(null))}
      >
        <header>
          <strong>{tr('列表选项')}</strong>
          <button
            type="button"
            className="dialog-close-btn"
            aria-label={tr('关闭')}
            onClick={() => setOpen(null)}
          >
            ×
          </button>
        </header>
        <div className="frame-preset-body">
          <div className="dialog-grid-2">
            <label className="dialog-field">
              <span>{tr('列表类型')}</span>
              <select
                ref={element => { firstControl.current = element }}
                aria-label={tr('列表类型')}
                data-testid="sketch-list-options-kind"
                value={kind}
                onChange={event => {
                  const next = event.target.value
                  setKind(next === 'bullet' || next === 'ordered' ? next : 'none')
                }}
              >
                <option value="none">{tr('无')}</option>
                <option value="bullet">{tr('项目符号列表')}</option>
                <option value="ordered">{tr('编号列表')}</option>
              </select>
            </label>
            <label className="dialog-field">
              <span>{tr('嵌套层级')}</span>
              <select
                aria-label={tr('嵌套层级')}
                data-testid="sketch-list-options-level"
                value={level}
                onChange={event => setLevel(event.target.value)}
              >
                {[0, 1, 2, 3, 4].map(depth => (
                  <option key={depth} value={String(depth)}>{`${depth + 1}`}</option>
                ))}
              </select>
            </label>
            {kind === 'ordered' && (
              <>
                <label className="dialog-field">
                  <span>{tr('起始编号')}</span>
                  <input
                    aria-label={tr('起始编号')}
                    data-testid="sketch-list-options-start"
                    type="number"
                    min={1}
                    max={999999}
                    step={1}
                    value={start}
                    onChange={event => setStart(event.target.value)}
                  />
                </label>
                <label className="dialog-field">
                  <span>{tr('编号样式')}</span>
                  <select
                    aria-label={tr('编号样式')}
                    data-testid="sketch-list-options-number-style"
                    value={numberStyle}
                    onChange={event => {
                      const next = event.target.value
                      setNumberStyle((TEXT_LIST_NUMBER_STYLES as readonly string[]).includes(next)
                        ? next as TextListNumberStyle
                        : '')
                    }}
                  >
                    <option value="">{tr('自动（按层级循环）')}</option>
                    <option value="decimal">{tr('数字 1, 2, 3')}</option>
                    <option value="alpha-lower">{tr('小写字母 a, b, c')}</option>
                    <option value="alpha-upper">{tr('大写字母 A, B, C')}</option>
                    <option value="roman-lower">{tr('小写罗马数字 i, ii, iii')}</option>
                    <option value="roman-upper">{tr('大写罗马数字 I, II, III')}</option>
                  </select>
                </label>
              </>
            )}
            {kind === 'bullet' && (
              <label className="dialog-field">
                <span>{tr('项目符号')}</span>
                <input
                  aria-label={tr('项目符号')}
                  data-testid="sketch-list-options-bullet"
                  value={bullet}
                  maxLength={8}
                  placeholder="•"
                  onChange={event => setBullet(event.target.value)}
                />
              </label>
            )}
            {(kind === 'bullet' || kind === 'ordered') && (
              <>
                <label className="dialog-field">
                  <span>{tr('标记前缀')}</span>
                  <input
                    aria-label={tr('标记前缀')}
                    data-testid="sketch-list-options-prefix"
                    value={prefix}
                    maxLength={32}
                    onChange={event => setPrefix(event.target.value)}
                  />
                </label>
                <label className="dialog-field">
                  <span>{tr('标记后缀')}</span>
                  <input
                    aria-label={tr('标记后缀')}
                    data-testid="sketch-list-options-suffix"
                    value={suffix}
                    maxLength={32}
                    onChange={event => setSuffix(event.target.value)}
                  />
                </label>
                <p className="dialog-status-note" data-testid="sketch-list-options-preview">
                  {tr('列表标记预览')}: {preview}
                </p>
              </>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="sketch-dialog-actions">
            <button type="button" className="dialog-btn" onClick={() => setOpen(null)}>
              {tr('取消')}
            </button>
            <button
              type="button"
              className="dialog-btn primary"
              data-testid="sketch-list-options-apply"
              onClick={apply}
            >
              {tr('应用')}
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
