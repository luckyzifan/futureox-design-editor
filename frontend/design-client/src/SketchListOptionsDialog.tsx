import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppSelect } from './AppSelect'
import type { Editor } from './engine'
import { formatListMarker, TEXT_LIST_NUMBER_STYLES, type TextListNumberStyle } from './list-options'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { translateProfessional } from './professional-dialog-messages'
import { usePropertyText } from './property-interface-messages'
import {
  applySketchListOptions,
  sketchListOptionsValueFromStyle,
  sketchListOptionsError,
  subscribeSketchListOptionsDialog,
  type SketchListOptionsValue,
} from './sketch-list-options'
import './frame-presets.css'

const LIST_OPTION_ERROR_EN: Readonly<Record<string, string>> = {
  '当前文档为只读，无法修改列表选项': 'This document is read-only. List options cannot be modified.',
  '所选图层位于受保护页面或外部组件库中，无法修改列表选项': 'Selected layers are on a protected page or external library. List options cannot be modified.',
  '所选图层包含已锁定图层，无法修改列表选项': 'Selected layers include a locked layer. List options cannot be modified.',
  '请先选择需要设置列表选项的文字图层': 'Select a text layer before changing list options.',
  '无法修改列表选项': 'Could not update list options.',
}

export function SketchListOptionsDialog({ editor }: { editor: Editor }) {
  const { locale, tr } = usePropertyText()
  const [open, setOpen] = useState<{ ids: string[]; session: number; docId: string } | null>(null)
  const [kind, setKind] = useState<SketchListOptionsValue['kind']>('none')
  const [level, setLevel] = useState('0')
  const [start, setStart] = useState('1')
  const [prefix, setPrefix] = useState('')
  const [suffix, setSuffix] = useState('')
  const [bullet, setBullet] = useState('')
  const [numberStyle, setNumberStyle] = useState<TextListNumberStyle | ''>('')
  const [checklistChecked, setChecklistChecked] = useState<boolean | undefined>(undefined)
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
    setChecklistChecked(value.checklistChecked)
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

  const formatError = (raw: string): string => {
    if (locale === 'en') {
      const mapped = LIST_OPTION_ERROR_EN[raw]
      if (mapped) return mapped
      const professional = translateProfessional(raw, locale)
      if (professional !== raw) return professional
    }
    return tr(raw)
  }

  const value: SketchListOptionsValue = {
    kind,
    level: Number(level),
    start: Number(start),
    prefix,
    suffix,
    bullet,
    numberStyle,
    ...(kind === 'checklist' && checklistChecked !== undefined ? { checklistChecked } : {}),
  }
  const preview = kind === 'none' || kind === 'checklist'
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
    if (editor.readOnly) {
      setError(formatError(editor.readOnlyMessage || '当前文档为只读，无法修改列表选项'))
      return
    }
    const validation = sketchListOptionsError(value)
    if (validation) {
      setError(tr(validation))
      return
    }
    try {
      const applied = applySketchListOptions(editor, open.ids, value)
      if (!applied && (editor.readOnly || editor.lastChangeOutcome === 'rejected')) {
        setError(formatError(editor.readOnlyMessage || editor.state.message || '无法修改列表选项'))
        return
      }
      setOpen(null)
      setError('')
    } catch (cause) {
      setError(formatError(cause instanceof Error ? cause.message : String(cause)))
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
              <AppSelect<SketchListOptionsValue['kind']>
                triggerRef={element => { firstControl.current = element }}
                ariaLabel={tr('列表类型')}
                triggerTestId="sketch-list-options-kind"
                value={kind}
                options={[
                  { value: 'none', label: tr('无') },
                  { value: 'bullet', label: tr('项目符号列表') },
                  { value: 'ordered', label: tr('编号列表') },
                  { value: 'checklist', label: tr('检查清单') },
                ]}
                onChange={next => setKind(next)}
              />
            </label>
            <label className="dialog-field">
              <span>{tr('嵌套层级')}</span>
              <AppSelect<string>
                ariaLabel={tr('嵌套层级')}
                triggerTestId="sketch-list-options-level"
                value={level}
                options={[0, 1, 2, 3, 4].map(depth => ({ value: String(depth), label: `${depth + 1}` }))}
                onChange={next => setLevel(next)}
              />
            </label>
            {kind === 'checklist' && (
              <label className="check-row">
                <input
                  type="checkbox"
                  aria-label={tr('已勾选')}
                  data-testid="sketch-list-options-checked"
                  checked={checklistChecked === true}
                  onChange={event => setChecklistChecked(event.target.checked)}
                />
                <span>{tr('已勾选')}</span>
              </label>
            )}
            {kind === 'ordered' && (
              <>
                <label className="dialog-field">
                  <span>{tr('起始编号')}</span>
                  <input
                    aria-label={tr('起始编号')}
                    data-testid="sketch-list-options-start"
                    type="text"
                    inputMode="numeric"
                    value={start}
                    onChange={event => setStart(event.target.value)}
                  />
                </label>
                <label className="dialog-field">
                  <span>{tr('编号样式')}</span>
                  <AppSelect<TextListNumberStyle | ''>
                    ariaLabel={tr('编号样式')}
                    triggerTestId="sketch-list-options-number-style"
                    value={numberStyle}
                    options={[
                      { value: '', label: tr('自动（按层级循环）') },
                      { value: 'decimal', label: tr('数字 1, 2, 3') },
                      { value: 'alpha-lower', label: tr('小写字母 a, b, c') },
                      { value: 'alpha-upper', label: tr('大写字母 A, B, C') },
                      { value: 'roman-lower', label: tr('小写罗马数字 i, ii, iii') },
                      { value: 'roman-upper', label: tr('大写罗马数字 I, II, III') },
                    ]}
                    onChange={next => {
                      setNumberStyle((TEXT_LIST_NUMBER_STYLES as readonly string[]).includes(next)
                        ? next as TextListNumberStyle
                        : '')
                    }}
                  />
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
