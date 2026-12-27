import { useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, Minus, Trash2 } from 'lucide-react'
import { useEditorReadOnly } from './editor-selectors'
import { isProtectedPage } from './fig-document'
import { usePropertyText } from './property-interface-messages'
import { DraftInput } from './DraftInput'
import { MixedNumberField } from './MixedNumberField'
import { InlineColorDialog, isEditableGradient } from './ColorPickerPopover'
import { useColorSample } from './ColorInput'
import { validColor } from './color'
import { normalizePaintHex } from './color-field'
import { commitPendingEdits } from './pending-edits'
import type { Editor } from './engine'

export const paintNames: Record<string, string> = {
  shader: '着色器',
  solid: '纯色', linear: '线性渐变', radial: '径向渐变', angular: '角度渐变', diamond: '菱形渐变', mesh: '网格渐变', image: '图片',
}

/** Shared solid-paint picker state for multi-selection rows. Opacity is a
 * separate paint field, so the picker receives it instead of folding alpha
 * into the color string (which would multiply opacity twice). */
function useMultiPaintPicker({ editor, color, managed, opacity, disabled = false, onColor }: {
  editor: Editor
  color?: string
  managed: boolean
  /** Shared opacity in percent, or undefined when selected layers differ. */
  opacity: number | undefined
  disabled?: boolean
  onColor: (color: string, opacity?: number) => void
}) {
  const readOnly = useEditorReadOnly(editor)
  const blocked = Boolean(disabled || readOnly || isProtectedPage(editor.state.doc, editor.state.page))
  const swatch = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [initialTab, setInitialTab] = useState<'custom' | 'libraries'>('custom')
  const { sample, error, setError } = useColorSample(color ?? '', onColor)
  const opacityMixed = opacity === undefined
  useEffect(() => {
    if (blocked && open) setOpen(false)
  }, [blocked, open])
  const toggle = (event?: { altKey?: boolean }) => {
    if (blocked || editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) return
    if (editor && (editor.interactionActive || !commitPendingEdits(editor))) return
    setError('')
    setInitialTab(event?.altKey ? 'libraries' : 'custom')
    setOpen(value => !value)
  }
  const dialog = open && !blocked ? <InlineColorDialog trigger={swatch} initialTab={initialTab}
    color={color && validColor(color, managed) ? color : '#d9d9d9'}
    opacity={opacity !== undefined ? Math.max(0, Math.min(1, opacity / 100)) : undefined}
    opacityMixed={opacityMixed}
    onCommit={(next, nextOpacity) => {
      setOpen(false)
      if (!blocked && !editor.readOnly && !isProtectedPage(editor.state.doc, editor.state.page)) onColor(next, nextOpacity)
    }}
    onCancel={() => setOpen(false)} onSample={() => { if (!blocked) void sample() }} /> : null
  return { swatch, open, blocked, toggle, dialog, error }
}

function paintHexDisplay(color: string | undefined) {
  return color && /^#[\da-f]{6}$/i.test(color) ? color.slice(1).toUpperCase() : (color ?? '')
}

function commitPaintHex(value: string) {
  const trimmed = value.trim()
  return /^#?[\da-f]{6}$/i.test(trimmed) || /^#?[\da-f]{3}$/i.test(trimmed) || /^#?[\da-f]{8}$/i.test(trimmed)
    ? normalizePaintHex(trimmed)
    : trimmed
}

export function MultiFillRow({ editor, disabled = false, title, displayTitle, kind, sketch, managed, color, gradient, opacity, opacityBases, opacityLabel, colorLabel, visible, visibleMixed, hideLabel, removeLabel, onColor, onOpacity, onOpacityExpression, onVisible, onRemove }: {
  editor: Editor
  disabled?: boolean
  title: string
  displayTitle: string
  kind: string
  sketch: boolean
  managed: boolean
  color?: string
  gradient?: string
  opacity: number | undefined
  opacityBases?: number[]
  opacityLabel: string
  colorLabel: string
  visible: boolean
  visibleMixed: boolean
  hideLabel: string
  removeLabel: string
  onColor: (color: string, opacity?: number) => void
  onOpacity: (percent: number) => void
  onOpacityExpression?: (expression: string) => void
  onVisible: () => void
  onRemove: () => void
}) {
  const { locale, tr } = usePropertyText()
  const picker = useMultiPaintPicker({ editor, color, managed, opacity, disabled, onColor })
  const gradientKind = isEditableGradient(kind)
  const shown = paintHexDisplay(color)
  return <div className="multi-fill-row">
    {gradientKind ? <span className="paint-swatch" style={{ background: gradient || color || '#d9d9d9' }} aria-hidden="true" />
      : <button ref={picker.swatch} type="button" disabled={picker.blocked} className="color-swatch-trigger" aria-label={locale === 'en' ? `${displayTitle} swatch` : `${title}色块`}
        aria-haspopup="dialog" aria-expanded={picker.open} style={{ background: color || 'repeating-linear-gradient(45deg,#ccc 0 4px,#fff 4px 8px)' }}
        onClick={picker.toggle} />}
    {gradientKind ? <span className="paint-gradient-name">{tr(paintNames[kind] || kind)}</span>
      : <DraftInput disabled={picker.blocked} className="multi-fill-hex" aria-label={colorLabel} value={shown} placeholder={tr('混合')} spellCheck={false}
        normalize={value => value.trim().replace(/^#(?=[\da-f]{6}$)/i, '')}
        validate={value => !value || validColor(normalizePaintHex(value), managed)}
        onCommit={value => { if (value && !picker.blocked) onColor(normalizePaintHex(value)) }} />}
    <MixedNumberField disabled={picker.blocked} label={opacityLabel} historyLabel={opacityLabel} unit="percent" diagnosticFamily={2} value={opacity} min={0} max={100} clampRelative bases={opacityBases} onExpression={onOpacityExpression} onChange={onOpacity} />
    {sketch ? <input type="checkbox" role="switch" className="sketch-style-check"
      ref={el => { if (el) el.indeterminate = visibleMixed }}
      disabled={picker.blocked}
      aria-label={hideLabel} title={hideLabel}
      aria-checked={visibleMixed ? 'mixed' : visible} checked={visible}
      onChange={() => { if (!picker.blocked) onVisible() }} />
      : <button type="button" disabled={picker.blocked} aria-label={hideLabel} title={hideLabel}
        aria-pressed={visibleMixed ? 'mixed' : !visible}
        onClick={() => { if (!picker.blocked) onVisible() }}>{visible ? <Eye size={14} /> : <EyeOff size={14} />}</button>}
    <button type="button" disabled={picker.blocked} aria-label={removeLabel} title={removeLabel} onClick={() => { if (!picker.blocked) onRemove() }}>
      {sketch ? <Trash2 size={14} /> : <Minus size={14} />}
    </button>
    {picker.dialog}
    {picker.error && <span role="alert">{picker.error}</span>}
  </div>
}

/** Solid stroke paint color row with a clickable swatch and picker matching
 * the multi-select fill row. Opacity remains its own shared field below. */
export function MultiStrokeColorField({ editor, disabled = false, title, displayTitle, colorLabel, color, opacity, managed, onColor }: {
  editor: Editor
  disabled?: boolean
  title: string
  displayTitle: string
  colorLabel: string
  color?: string
  opacity: number | undefined
  managed: boolean
  onColor: (color: string, opacity?: number) => void
}) {
  const { locale, tr } = usePropertyText()
  const picker = useMultiPaintPicker({ editor, color, managed, opacity, disabled, onColor })
  const shown = paintHexDisplay(color)
  return <div className="multi-color-row" role="group" aria-label={displayTitle} data-testid="multi-stroke-color-row">
    <button ref={picker.swatch} type="button" disabled={picker.blocked} className="color-swatch-trigger" aria-label={locale === 'en' ? `${displayTitle} swatch` : `${title}色块`}
      aria-haspopup="dialog" aria-expanded={picker.open}
      style={{ background: color || 'repeating-linear-gradient(45deg,#ccc 0 4px,#fff 4px 8px)' }}
      onClick={picker.toggle} />
    <DraftInput disabled={picker.blocked} className="multi-color-hex" aria-label={colorLabel} value={shown} placeholder={tr('混合')} spellCheck={false}
      normalize={value => value.trim()}
      validate={value => !value || validColor(commitPaintHex(value), managed) || validColor(value.trim(), managed)}
      onCommit={value => { if (value && !picker.blocked) onColor(commitPaintHex(value)) }} />
    {picker.dialog}
    {picker.error && <span role="alert">{picker.error}</span>}
  </div>
}
