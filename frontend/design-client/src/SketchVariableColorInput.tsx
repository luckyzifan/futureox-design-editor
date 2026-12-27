import { isCompositionKey } from './modal-keyboard'
import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { MacColorDialog, GamutBadge } from './ColorPickerPopover'
import { DraftInput } from './DraftInput'
import { SketchSelect } from './SketchSelect'
import { InputFamily } from './input-diagnostics'
import { blendModeLabel, usePropertyText } from './property-interface-messages'
import { displayColorHex, validColor } from './color'
import { commitPaintReadout, paintReadout, parseColorInput, pickerOpacityPercent, swatchPaint, withPickerOpacity } from './color-field'
import { requestCanvasColor, requestScreenColor, sampledColorValue, supportsScreenEyeDropper } from './canvas-color-picker'
import { recentColorsStore } from './recent-colors'
import { useColorVariableBinding } from './color-variable-binding'
import { blendModes, type Blend } from './model'
import type { Editor } from './engine'

type SketchVariableColorInputProps = {
  editor?: Editor | null
  nodeId?: string
  variablePath?: string
  value: string
  opacity?: number
  label: string
  onChange: (value: string, opacity?: number) => void
  editableHex?: boolean
  swatchShape?: 'square' | 'circle'
  openOnCreate?: boolean
  onOpened?: () => void
  closeSignal?: number
  blend?: Blend
  onBlend?: (blend: Blend) => void
  blendLabel?: string
}

const opacityDraft = (value: number) => String(Number((Math.max(0, Math.min(1, value)) * 100).toFixed(4)))
const subscribeWithoutEditor = () => () => {}

/** A Sketch inspector color well that can bind, edit, rename, create and unbind
 * local Color Variables for non-fill targets (shadows, tints, glass tint). */
export function SketchVariableColorInput({
  editor: editorProp,
  nodeId,
  variablePath,
  value,
  opacity,
  label,
  onChange,
  editableHex,
  swatchShape,
  openOnCreate = false,
  onOpened,
  closeSignal,
  blend,
  onBlend,
  blendLabel,
}: SketchVariableColorInputProps) {
  const binding = useColorVariableBinding({ editor: editorProp, nodeId, path: variablePath })
  const editor = binding.editor
  const readOnly = useEditorReadOnly(editor)
  const canEdit = () => binding.canEditTarget() && !(editor?.state.busy || editor?.interactionActive)
  const editable = useSyncExternalStore(editor?.subscribe ?? subscribeWithoutEditor, canEdit) && !readOnly
  const { tr, locale } = usePropertyText()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const dialogOpen = open && editable
  const [initialTab, setInitialTab] = useState<'custom' | 'libraries'>('custom')
  const [error, setError] = useState('')
  const managed = !!editor?.state.doc.colorManagement
  const documentSpace = editor?.state.doc.colorManagement?.documentSpace
  const hasOpacitySupport = opacity !== undefined && Number.isFinite(opacity)
  const initialOpacity = () => hasOpacitySupport ? opacityDraft(opacity) : pickerOpacityPercent(value, documentSpace)
  const [draft, setDraftState] = useState({ color: value, opacity: initialOpacity() })
  const draftRef = useRef(draft)
  const baselineRef = useRef(draft)
  const autoOpenedRef = useRef(false)
  const lastCloseSignalRef = useRef(closeSignal)
  const onOpenedRef = useRef(onOpened)
  onOpenedRef.current = onOpened
  draftRef.current = draft
  const setDraft = (next: { color: string; opacity: string } | ((cur: { color: string; opacity: string }) => { color: string; opacity: string })) => {
    const resolved = typeof next === 'function' ? next(draftRef.current) : next
    draftRef.current = resolved
    setDraftState(resolved)
  }
  const documentSpaceKey = documentSpace ?? ''
  useEffect(() => {
    if (!editable) setOpen(false)
  }, [editable])
  useEffect(() => {
    if (closeSignal === lastCloseSignalRef.current) return
    lastCloseSignalRef.current = closeSignal
    if (!openOnCreate) setOpen(false)
  }, [closeSignal, openOnCreate])
  useEffect(() => {
    if (!openOnCreate) {
      autoOpenedRef.current = false
      return
    }
    if (autoOpenedRef.current || !editable) return
    autoOpenedRef.current = true
    setInitialTab('custom')
    setError('')
    const next = { color: value, opacity: hasOpacitySupport ? opacityDraft(opacity) : pickerOpacityPercent(value, documentSpace) }
    baselineRef.current = next
    setDraft(next)
    setOpen(true)
    onOpenedRef.current?.()
  }, [openOnCreate, editable, value, opacity, hasOpacitySupport, documentSpace])
  useEffect(() => {
    if (!open) {
      const next = { color: value, opacity: hasOpacitySupport ? opacityDraft(opacity) : pickerOpacityPercent(value, documentSpaceKey) }
      setDraft(next)
      baselineRef.current = next
    }
  }, [value, opacity, hasOpacitySupport, documentSpaceKey, open])
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isCompositionKey(event) &&
          !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) setOpen(false)
    }
    // MacColorDialog handles its own Escape; this only closes after it did not.
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  const opacityOk = (text: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim()) && Number(text) >= 0 && Number(text) <= 100
  const valid = validColor(draft.color, managed) && opacityOk(draft.opacity)
  const openDialog = () => {
    if (!canEdit() || readOnly) return
    setError('')
    const next = { color: value, opacity: hasOpacitySupport ? opacityDraft(opacity) : pickerOpacityPercent(value, documentSpace) }
    baselineRef.current = next
    setDraft(next)
    setOpen(true)
  }
  const swatch = swatchPaint(value, documentSpace) ?? displayColorHex(value) ?? value
  const hexDisplay = displayColorHex(value)
  const isSimpleHex = !!hexDisplay && !(documentSpace === 'display-p3' && /^#[0-9a-f]{6}$/i.test(value))
  const readoutText = isSimpleHex ? paintReadout(hexDisplay) : paintReadout(value)
  const commitInlineHex = (text: string) => {
    if (!canEdit() || readOnly) return
    const trimmed = text.trim()
    const entry = parseColorInput(trimmed)
    const committed = commitPaintReadout(trimmed, value, documentSpace)
    if (!validColor(committed, managed)) return
    recentColorsStore.record(committed)
    if (hasOpacitySupport) {
      const nextOpacity = entry?.opacity !== undefined ? Number(entry.opacity) / 100 : undefined
      onChange(withPickerOpacity(committed, '100', documentSpace), nextOpacity)
    } else {
      onChange(committed)
    }
  }
  const blendFooter = onBlend ? (
    <div className="property-color-footer property-color-blend-footer" data-testid="sketch-color-popover-blend">
      <label className="labeled-select">
        <span>{tr('混合模式')}</span>
        <SketchSelect
          aria-label={blendLabel ?? tr('效果混合模式')}
          value={blend ?? 'normal'}
          onChange={event => onBlend(event.target.value as Blend)}
        >
          {blendModes.map(mode => (
            <option key={mode} value={mode}>{blendModeLabel(mode, locale)}</option>
          ))}
        </SketchSelect>
      </label>
    </div>
  ) : undefined
  return <span className="color-input sketch-variable-color-input" data-property-preview-trigger data-variable-path={binding.bindingPath} data-bound-variable={binding.boundVariableId} data-swatch-shape={swatchShape}>
    <button ref={trigger} type="button" className="color-swatch-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={dialogOpen} disabled={!editable}
      data-color={hexDisplay?.toLowerCase() ?? value}
      style={{ background: swatch }} onClick={event => { setInitialTab(event.altKey ? 'libraries' : 'custom'); openDialog() }}>
      <span className="sr-only">{label}</span>
    </button>
    {!hasOpacitySupport && <GamutBadge color={value} />}
    {binding.boundVariable
      ? <span className="color-readout color-readout-variable" data-bound-variable={binding.boundVariableId} title={`${binding.boundVariable.name} · ${value}`}>{binding.boundVariable.name}</span>
      : editableHex && (
        <span className="sketch-hex-field">
          {isSimpleHex && <span className="sketch-hex-hash" aria-hidden="true">#</span>}
          <DraftInput
            type="text"
            aria-label={tr('阴影颜色值')}
            className="color-readout sketch-hex-input"
            size={isSimpleHex ? 6 : Math.max(8, readoutText.length)}
            spellCheck={false}
            disabled={!editable}
            value={readoutText}
            diagnosticFamily={InputFamily.color}
            onFocus={event => event.currentTarget.select()}
            normalize={text => text.trim().replace(/^#/, '').toUpperCase()}
            validate={next => {
              const trimmed = next.trim()
              return !!parseColorInput(trimmed) || validColor(trimmed, managed)
            }}
            onCommit={commitInlineHex}
          />
        </span>
      )}
    {dialogOpen && <MacColorDialog trigger={trigger} focusOpacity={false} preview={false} initialTab={initialTab}
      color={draft.color} opacity={draft.opacity} valid={valid} error={error}
      targetNodeId={nodeId} bindingPath={binding.bindingPath} bindingKind={binding.node?.kind}
      boundVariableId={binding.boundVariableId} variableReadOnly={binding.variableReadOnly}
      footer={blendFooter}
      onBindVariable={binding.canBind ? (variableId => {
        const res = binding.bindVariable(variableId)
        if (!res.ok) setError(res.error)
        else setOpen(false)
      }) : undefined}
      onDetachVariable={binding.boundVariableId ? (() => {
        const res = binding.detachVariable()
        if (!res.ok) setError(res.error)
        else setOpen(false)
      }) : undefined}
      onUpdateVariable={binding.boundVariableId ? (() => {
        if (!valid) return
        const res = binding.updateVariable(draftRef.current.color)
        if (!res.ok) setError(res.error)
        else setOpen(false)
      }) : undefined}
      onRenameVariable={binding.boundVariableId ? (nextName => {
        const res = binding.renameVariable(nextName)
        if (!res.ok) setError(res.error)
      }) : undefined}
      onCreateStyle={binding.canBind && binding.uiMode === 'sketch' ? (name => {
        const res = binding.createSketchVariable(name, draftRef.current.color)
        if (!res.ok) setError(res.error)
        else setOpen(false)
      }) : undefined}
      onUpdate={patch => { setError(''); setDraft(cur => ({ ...cur, ...patch })) }}
      onComposition={() => {}}
      onCommit={patch => {
        if (!canEdit() || readOnly) return false
        const current = { ...draftRef.current, ...patch }
        if (!validColor(current.color, managed) || !opacityOk(current.opacity)) {
          setError(tr('请输入有效颜色和 0–100 的不透明度'))
          return false
        }
        if (binding.boundVariableId && current.color === baselineRef.current.color && current.opacity === baselineRef.current.opacity) {
          setOpen(false)
          return true
        }
        recentColorsStore.record(current.color)
        if (hasOpacitySupport) onChange(withPickerOpacity(current.color, '100', documentSpace), Number(current.opacity) / 100)
        else onChange(withPickerOpacity(current.color, current.opacity, documentSpace))
        setOpen(false)
        return true
      }}
      onCancel={() => setOpen(false)}
      onSample={() => {
        if (!editor) return
        void requestCanvasColor(editor).then(result => setDraft(cur => ({ ...cur, color: sampledColorValue(result) })))
          .catch(reason => { if ((reason as Error | null)?.name !== 'AbortError') setError(tr('画布取色失败，请重试')) })
      }}
      onScreenSample={supportsScreenEyeDropper() ? () => {
        void requestScreenColor().then(result => setDraft(cur => ({ ...cur, color: sampledColorValue(result) })))
          .catch(reason => { if ((reason as Error | null)?.name !== 'AbortError') setError(tr('屏幕取色失败，请重试')) })
      } : undefined}
    />}
    {error && !open && <span role="alert">{tr(error)}</span>}
  </span>
}
