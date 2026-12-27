import { usePropertyText } from './property-interface-messages'
import { translateProfessional } from './professional-dialog-messages'
import { useEditorReadOnly } from './editor-selectors'
import { desktopBridge } from './desktop'
import { GamutBadge, InlineColorDialog, SolidFillColorInput } from './ColorPickerPopover'
import type { PaintColorTarget } from './property-preview'
import { createInputDiagnostics, InputFamily, InputPhase } from './input-diagnostics'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Pipette } from 'lucide-react'
import { DraftInput } from './DraftInput'
import { displayColorHex, validColor } from './color'
import {
  commitPaintReadout, formatHex, inferChannelDepth, normalizePaintHex, paintReadout, parseColorInput, parsePickerColor, swatchPaint, withPickerOpacity,
} from './color-field'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits } from './pending-edits'
import { requestCanvasColor, requestScreenColor, sampledColorValue } from './canvas-color-picker'
import type { Editor } from './engine'
type ColorInputProps = {
  value: string
  opacity?: number
  opacityMixed?: boolean
  onChange: (value: string, opacity?: number) => void
  label: string
  target?: PaintColorTarget
  editableHex?: boolean
  disabled?: boolean
  editor?: Editor | null
  nodeId?: string
  variablePath?: string
}
export function ColorInput(props: ColorInputProps) {
  return props.target ? <SolidFillColorInput target={props.target} value={props.value} label={props.label} /> : <LegacyColorInput {...props} />
}
const hexColor = /^#[0-9a-f]{6}$/i
const compactSrgbReadoutPattern = /^(#[0-9a-f]{6})(?:\s*\/?\s*(\d+(?:\.\d+)?)\s*%)?$/i
function normalizeHexEntry(input: string) {
  return normalizePaintHex(input).toUpperCase()
}
function compactSrgbReadout(value: string, documentSpace?: string) {
  if (documentSpace === 'display-p3' && hexColor.test(value.trim())) return null
  const parsed = parsePickerColor(value)
  if (!parsed || parsed.space !== 'srgb' || inferChannelDepth(parsed.rgb) !== 8 ||
      parsed.alpha === undefined || parsed.alpha >= 0.999) return null
  const hex = formatHex(parsed.rgb.map(channel => channel * 255) as [number, number, number]).toUpperCase()
  return { hex, text: `${hex} ${Number((parsed.alpha * 100).toFixed(1))}%` }
}
function parseCompactSrgbReadout(input: string) {
  const match = compactSrgbReadoutPattern.exec(input.trim())
  if (!match) return null
  const opacity = match[2]
  if (opacity !== undefined) {
    const percent = Number(opacity)
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  }
  return { hex: match[1], opacity }
}
const COLOR_SAMPLE_MESSAGES = {
  'zh-CN': {
    noScreenDropper: '此环境不支持屏幕吸管',
    changedDuringSample: '取样期间属性已变化，请重试',
    invalidSampledColor: '取样颜色无效',
    sampleFailed: '取样失败，请重试',
  },
  en: {
    noScreenDropper: 'Screen eyedropper is not supported in this environment.',
    changedDuringSample: 'Property changed while sampling. Try again.',
    invalidSampledColor: 'Invalid sampled color.',
    sampleFailed: 'Color sampling failed. Try again.',
  },
} as const

export function ColorSwatchPicker({
  value,
  onChange,
  label,
  title,
  className,
  disabled,
  editor: editorProp,
  portalContainer,
  commitPending = true,
  closeSignal,
  onBeforeOpen,
  onOpenChange,
  testId,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  title?: string
  className?: string
  disabled?: boolean
  editor?: Editor | null
  portalContainer?: HTMLElement | null
  commitPending?: boolean
  closeSignal?: number
  onBeforeOpen?: () => void
  onOpenChange?: (open: boolean) => void
  testId?: string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [initialTab, setInitialTab] = useState<'custom' | 'libraries'>('custom')
  const lastCloseSignal = useRef(closeSignal)
  const { editor, diagnostic, applyColor, sample, setError } = useColorSample(value, onChange, editorProp)
  const editorReadOnly = useEditorReadOnly(commitPending ? editor : null)
  const effectiveDisabled = !!disabled || editorReadOnly
  useEffect(() => {
    if (closeSignal === lastCloseSignal.current) return
    lastCloseSignal.current = closeSignal
    if (open) {
      setOpen(false)
      onOpenChange?.(false)
    }
  }, [closeSignal, open, onOpenChange])
  useEffect(() => {
    if (effectiveDisabled && open) {
      setOpen(false)
      onOpenChange?.(false)
    }
  }, [effectiveDisabled, open, onOpenChange])
  const documentSpace = editor?.state.doc.colorManagement?.documentSpace
  const hex = displayColorHex(value)?.toLowerCase() ?? value
  const previewPaint = swatchPaint(value, documentSpace) ?? hex
  const setPickerOpen = (next: boolean) => {
    setOpen(next)
    onOpenChange?.(next)
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={className ? `color-swatch-trigger ${className}` : 'color-swatch-trigger'}
        data-testid={testId}
        data-color={hex}
        aria-label={label}
        title={title ?? label}
        aria-haspopup="dialog"
        aria-expanded={open && !effectiveDisabled}
        disabled={effectiveDisabled}
        style={{ background: previewPaint }}
        onFocus={() => diagnostic.event(InputPhase.focus)}
        onBlur={() => diagnostic.event(InputPhase.blur)}
        onClick={(e) => {
          e.preventDefault()
          if (effectiveDisabled || e.currentTarget.matches(':disabled')) return
          if (commitPending && editor && (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor))) return
          setError('')
          if (!open) onBeforeOpen?.()
          setInitialTab(e.altKey ? 'libraries' : 'custom')
          setPickerOpen(!open)
        }}
      >
        <span className="sr-only">{label}</span>
      </button>
      {open && !effectiveDisabled && (
        <InlineColorDialog
          trigger={trigger}
          initialTab={initialTab}
          color={hex}
          portalContainer={portalContainer}
          onCommit={(next) => {
            setPickerOpen(false)
            applyColor(next.toLowerCase())
          }}
          onCancel={() => setPickerOpen(false)}
          onSample={() => void sample()}
        />
      )}
    </>
  )
}

/** Legacy callback controls have no preview authority. Stroke/effect/mixed
 * adapters remain unchanged until their separately reviewed target slice. */
function LegacyColorInput({
  value,
  opacity,
  opacityMixed = false,
  onChange,
  label,
  editableHex,
  disabled = false,
  editor: editorProp,
  nodeId,
  variablePath,
}: {
  value: string
  opacity?: number
  opacityMixed?: boolean
  onChange: (value: string, opacity?: number) => void
  label: string
  editableHex?: boolean
  disabled?: boolean
  editor?: Editor | null
  nodeId?: string
  variablePath?: string
}) {
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const swatch = useRef<HTMLButtonElement>(null)
  const wideSwatch = useRef<HTMLButtonElement>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerTab, setPickerTab] = useState<'custom' | 'libraries'>('custom')
  const { editor: resolvedEditor, diagnostic, applyColor, sample, error, setError } = useColorSample(value, onChange, editorProp)
  const editorReadOnly = useEditorReadOnly(resolvedEditor)
  const effectiveDisabled = disabled || editorReadOnly
  useEffect(() => {
    if (effectiveDisabled && pickerOpen) setPickerOpen(false)
  }, [effectiveDisabled, pickerOpen])
  const variableBinding = resolvedEditor && nodeId && variablePath
    ? { editor: resolvedEditor, nodeId, path: variablePath }
    : undefined
  const boundVariableId = variableBinding
    ? variableBinding.editor.state.doc.nodes[variableBinding.nodeId]?.bindings?.[variableBinding.path]
    : undefined
  const boundVariable = boundVariableId
    ? resolvedEditor?.state.doc.designSystem?.variables[boundVariableId]
    : undefined
  const documentSpace = resolvedEditor?.state.doc.colorManagement?.documentSpace
  const shown = documentSpace === 'display-p3' && /^#[0-9a-f]{6}$/i.test(value) ? null : displayColorHex(value)
  const compact = shown ? null : compactSrgbReadout(value, documentSpace)
  const previewPaint = shown ? null : swatchPaint(value, documentSpace)
  const wideReadout = previewPaint && !compact ? paintReadout(value) : ''
  const variableReadout = boundVariable
    ? <span className="color-readout color-readout-variable" data-bound-variable={boundVariableId} title={`${boundVariable.name} · ${value}`}>{boundVariable.name}</span>
    : null
  const swatchBlocked = () =>
    effectiveDisabled || !!(resolvedEditor && (resolvedEditor.readOnly || resolvedEditor.state.busy || resolvedEditor.interactionActive || !commitPendingEdits(resolvedEditor)))
  return (
    <span
      className="color-input"
      data-variable-path={variablePath}
      data-bound-variable={boundVariableId}
      onKeyDown={(e) => {
        if (effectiveDisabled || resolvedEditor?.readOnly || resolvedEditor?.state.busy || resolvedEditor?.interactionActive) return
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.repeat) return
        if (
          e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          e.key.toLowerCase() === 'c' &&
          /Mac/.test(navigator.platform)
        ) {
          e.preventDefault()
          e.stopPropagation()
          void sample()
        }
      }}
    >
      {shown ? (
        <>
          <button
            ref={swatch}
            type="button"
            className="color-swatch-trigger"
            data-color={shown.toLowerCase()}
            aria-label={editableHex ? (en ? `${label} picker` : `${label} 色板`) : label}
            aria-haspopup="dialog"
            aria-expanded={pickerOpen && !effectiveDisabled}
            disabled={effectiveDisabled}
            style={{ background: shown.toLowerCase() }}
            onClick={(e) => {
              e.preventDefault()
              if (e.currentTarget.matches(':disabled') || swatchBlocked()) return
              setError('')
              setPickerTab(e.altKey ? 'libraries' : 'custom')
              setPickerOpen(open => !open)
            }}
            onFocus={() => diagnostic.event(InputPhase.focus)}
            onBlur={() => diagnostic.event(InputPhase.blur)}
          >
            <span className="sr-only">{editableHex ? (en ? `${label} picker` : `${label} 色板`) : label}</span>
          </button>
          {pickerOpen && !effectiveDisabled && <InlineColorDialog trigger={swatch} initialTab={pickerTab} color={shown.toLowerCase()} opacity={opacity} opacityMixed={opacityMixed}
            variableBinding={variableBinding}
            onCommit={(next, nextOpacity) => { setPickerOpen(false); applyColor(/^#[0-9a-f]{6}$/i.test(next) ? next.toLowerCase() : next, nextOpacity) }}
            onCancel={() => setPickerOpen(false)}
            onSample={() => void sample()} />}
          {editableHex ? (
            <DraftInput type="text" aria-label={label} className="color-readout" size={8} spellCheck={false}
              disabled={effectiveDisabled}
              value={shown} diagnosticFamily={InputFamily.color} normalize={normalizeHexEntry}
              validate={next => hexColor.test(next) || !!parseColorInput(next)} onCommit={next => onChange(commitPaintReadout(next, value, documentSpace))} />
          ) : (variableReadout ?? <span className="color-readout">{shown}</span>)}
        </>
      ) : compact ? (
        <>
          <button
            ref={swatch}
            type="button"
            className="color-swatch-trigger"
            data-color={compact.hex.toLowerCase()}
            aria-label={editableHex ? (en ? `${label} picker` : `${label} 色板`) : label}
            aria-haspopup="dialog"
            aria-expanded={pickerOpen && !effectiveDisabled}
            disabled={effectiveDisabled}
            style={{ background: previewPaint ?? compact.hex.toLowerCase() }}
            onClick={(e) => {
              e.preventDefault()
              if (e.currentTarget.matches(':disabled') || swatchBlocked()) return
              setError('')
              setPickerTab(e.altKey ? 'libraries' : 'custom')
              setPickerOpen(open => !open)
            }}
            onFocus={() => diagnostic.event(InputPhase.focus)}
            onBlur={() => diagnostic.event(InputPhase.blur)}
          >
            <span className="sr-only">{editableHex ? (en ? `${label} picker` : `${label} 色板`) : label}</span>
          </button>
          {pickerOpen && !effectiveDisabled && <InlineColorDialog trigger={swatch} initialTab={pickerTab} color={value} opacity={opacity} opacityMixed={opacityMixed}
            variableBinding={variableBinding}
            onCommit={(next, nextOpacity) => { setPickerOpen(false); applyColor(next, nextOpacity) }}
            onCancel={() => setPickerOpen(false)}
            onSample={() => void sample()} />}
          {editableHex ? (
            <DraftInput type="text" aria-label={label} className="color-readout" size={12} spellCheck={false}
              disabled={effectiveDisabled}
              value={compact.text} diagnosticFamily={InputFamily.color}
              normalize={text => text.trim()}
              validate={next => {
                const entry = parseCompactSrgbReadout(next)
                return entry ? true : hexColor.test(next.trim()) || !!parseColorInput(next) || validColor(next.trim(), true)
              }}
              onCommit={next => {
                const entry = parseCompactSrgbReadout(next)
                if (!entry) { onChange(commitPaintReadout(next, value, documentSpace)); return }
                const base = commitPaintReadout(entry.hex, value, documentSpace)
                onChange(entry.opacity === undefined ? base : withPickerOpacity(base, entry.opacity, documentSpace))
              }} />
          ) : (variableReadout ?? <span className="color-readout" title={value}>{compact.text}</span>)}
        </>
      ) : previewPaint ? (
        <>
          <button ref={wideSwatch} type="button" className="color-swatch-trigger" data-color={value} aria-haspopup="dialog" aria-expanded={pickerOpen && !effectiveDisabled}
            aria-label={editableHex ? (en ? `${label} picker` : `${label} 色板`) : label}
            disabled={effectiveDisabled}
            style={{ background: previewPaint }}
            onClick={(e) => {
              e.preventDefault()
              if (e.currentTarget.matches(':disabled') || swatchBlocked()) return
              setError('')
              setPickerTab(e.altKey ? 'libraries' : 'custom')
              setPickerOpen(open => !open)
            }} />
          <GamutBadge color={value} />
          {pickerOpen && !effectiveDisabled && <InlineColorDialog trigger={wideSwatch} initialTab={pickerTab} color={value} opacity={opacity} opacityMixed={opacityMixed}
            variableBinding={variableBinding}
            onCommit={(next, nextOpacity) => { setPickerOpen(false); applyColor(next, nextOpacity) }}
            onCancel={() => setPickerOpen(false)}
            onSample={() => void sample()} />}
          {editableHex ? (
            <DraftInput type="text" aria-label={label} className="color-readout" size={Math.max(8, wideReadout.length + 1)} spellCheck={false}
              disabled={effectiveDisabled}
              value={wideReadout} diagnosticFamily={InputFamily.color}
              normalize={text => commitPaintReadout(text, value, documentSpace)}
              validate={next => validColor(next, true)} onCommit={next => onChange(next)} />
          ) : (variableReadout ?? <span className="color-readout" title={value}>{wideReadout}</span>)}
        </>
      ) : (
        <>
          {/^color\(/i.test(value) && <GamutBadge color={value} />}
          <DraftInput diagnosticFamily={InputFamily.color}
            aria-label={label}
            disabled={effectiveDisabled}
            value={value}
            onCommit={onChange}
            validate={(color) => validColor(color, true)}
          />
        </>
      )}
      <button type="button" disabled={effectiveDisabled} aria-label={en ? `Sample ${label}` : `吸取${label}`} title={tr("从画布取样")} onClick={() => { if (!effectiveDisabled && !(resolvedEditor && (resolvedEditor.readOnly || resolvedEditor.state.busy || resolvedEditor.interactionActive))) void sample() }}>
        <Pipette size={14} />
      </button>
      {error && <span role="alert">{error}</span>}
    </span>
  )
}

/** Selection and single-paint pickers must reject samples from a retired
 * document, selection, or unmounted swatch using the same checks. */
export function useColorSample(
  value: string,
  onChange: (color: string, opacity?: number) => void,
  editorProp?: Editor | null,
) {
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const { locale } = usePropertyText()
  const localeRef = useRef(locale)
  localeRef.current = locale
  const current = useRef({ value, onChange }),
    controller = useRef<AbortController | null>(null),
    mounted = useRef(true),
    [error, setError] = useState('')
  const diagnostic = useMemo(() => createInputDiagnostics(editor, InputFamily.color), [editor])
  useEffect(() => () => diagnostic.dispose(), [diagnostic])
  const applyColor = (next: string, nextOpacity?: number) => {
    diagnostic.start()
    const before = editor?.state.doc
    current.current.onChange(next, nextOpacity)
    diagnostic.finish(!!editor && editor.state.doc !== before, !!editor && (editor.state.doc !== before || next === current.current.value))
  }
  current.current = { value, onChange }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      controller.current?.abort()
    }
  }, [])
  async function sample() {
    if (editor && (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor))) return
    const messages = COLOR_SAMPLE_MESSAGES[localeRef.current]
    if (!editor && typeof (desktopBridge() as { pickScreenColor?: unknown } | null | undefined)?.pickScreenColor !== 'function') {
      setError(messages.noScreenDropper)
      return
    }
    controller.current?.abort()
    const owner = new AbortController()
    controller.current = owner
    const version = editor?.state.version,
      session = editor?.sessionGeneration,
      page = editor?.state.page,
      selection = editor?.state.selection.join(','),
      original = current.current.value
    diagnostic.start()
    try {
      setError('')
      const result = editor ? await requestCanvasColor(editor, owner.signal) : await requestScreenColor(owner.signal)
      if (!mounted.current || owner.signal.aborted) { diagnostic.cancel(); return }
      const currentMessages = COLOR_SAMPLE_MESSAGES[localeRef.current]
      if (
        editor
          ? editor.state.version !== version ||
            editor.state.page !== page ||
            editor.sessionGeneration !== session ||
            editor.state.selection.join(',') !== selection
          : current.current.value !== original
      )
        throw new Error(currentMessages.changedDuringSample)
      const picked = sampledColorValue(result)
      if (!validColor(picked, !!editor?.state.doc.colorManagement)) throw new Error(currentMessages.invalidSampledColor)
      applyColor(picked)
    } catch (e) {
      if (owner.signal.aborted || (e as Error).name === 'AbortError') diagnostic.cancel(); else { diagnostic.valid(false); diagnostic.finish(false, false) }
      if (!owner.signal.aborted && (e as Error).name !== 'AbortError' && mounted.current) {
        const raw = e instanceof Error ? e.message : String(e)
        setError(raw ? translateProfessional(raw, localeRef.current) : COLOR_SAMPLE_MESSAGES[localeRef.current].sampleFailed)
      }
    } finally {
      if (controller.current === owner) controller.current = null
    }
  }
  return { editor, diagnostic, applyColor, sample, error, setError }
}
