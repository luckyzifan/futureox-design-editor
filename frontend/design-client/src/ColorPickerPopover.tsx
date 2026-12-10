import { usePropertyText } from './property-interface-messages'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ColorEditSession, type ColorDraft } from './color-edit-session'
import { PendingEditContext } from './pending-edit-context'
import { hasCanvasColorPicker, requestCanvasColor, requestScreenColor, sampledColorValue, supportsScreenEyeDropper } from './canvas-color-picker'
import { recentColorsStore, useRecentColors } from './recent-colors'
import type { PaintColorTarget } from './property-preview'
import { MAX_GRADIENT_STOPS, paint, type Blend, type Paint } from './model'
import { validColor } from './color'
import {
  aaBoundary, collectFileColors, colorWithNotation, colorWithRgbChannel, contrastAgainst, documentPickerColor, formatCssColor, formatPickerColor,
  gamutMark, hsbToRgb, hueCss, inferChannelDepth, nearestStopIndex, normalizePaintHex, notationReadout, pageBackgroundRgb, parseCssColorEntry, parsePickerColor, pickerCss,
  reencodeParsed, rgbToHsb, swatchPaint, type ChannelDepth, type ColorNotation,
} from './color-field'
import { eyedropperChord, rememberGradientStop, rememberPaintChannel, type PaintChannel } from './eyedropper-target'
import { useInterfacePreferences } from './interface-preference'
import { executeDesignSystemOperation } from './automation/design-system'
import { variableVisibleForBinding } from './variable-editing'
import { VariablePicker } from './VariablePicker'

type KindChoice = Paint['kind'] | 'none'
type KindPatch = { color?: string; opacity?: number; keepOpen?: boolean }

const EDITABLE_GRADIENTS = ['linear', 'radial', 'angular', 'diamond'] as const
export type EditableGradient = (typeof EDITABLE_GRADIENTS)[number]
export function isEditableGradient(kind: string | undefined): kind is EditableGradient {
  return !!kind && (EDITABLE_GRADIENTS as readonly string[]).includes(kind)
}
export const gradientKindText: Record<EditableGradient, string> = {
  linear: '线性渐变', radial: '径向渐变', angular: '角度渐变', diamond: '菱形渐变',
}

/** Stop order left-to-right, independent of the paint angle, so the thumbnail matches the stop bar. */
export function gradientPreview(source: { kind?: string; angle?: number; stops?: readonly { offset: number; color: string }[] }) {
  const authored = source.stops ?? []
  const stops = authored.every((stop, index) => index === 0 || authored[index - 1].offset <= stop.offset)
    ? authored : [...authored].sort((a, b) => a.offset - b.offset)
  const list = stops.length ? stops.map(stop => `${stop.color} ${Math.round(stop.offset * 1000) / 10}%`).join(',') : '#d9d9d9,#ffffff'
  if (source.kind === 'radial') return `radial-gradient(circle,${list})`
  if (source.kind === 'angular') return `conic-gradient(from ${source.angle ?? 0}deg,${list})`
  return `linear-gradient(${source.angle ?? 90}deg,${list})`
}

/** Right edge sits one gap left of the inspector. Without a real right-hand inspector, keep the trigger anchor. */
export function placeColorPopover(input: {
  triggerLeft: number
  triggerTop: number
  panelHeight: number
  viewportWidth: number
  viewportHeight: number
  inspectorLeft?: number
  bottomClearance?: number
}) {
  const gap = 8
  const width = Math.min(252, Math.max(0, input.viewportWidth - 16))
  const docked = input.inspectorLeft === undefined ? input.triggerLeft - width - gap : input.inspectorLeft - gap - width
  const bottomLimit = Math.max(gap, input.viewportHeight - input.panelHeight - Math.max(gap, input.bottomClearance ?? gap))
  return {
    left: Math.max(gap, Math.min(docked, input.viewportWidth - width - gap)),
    top: Math.max(gap, Math.min(input.triggerTop, bottomLimit)),
  }
}

/** Ignore a full-bleed mock rect. A real inspector is a right-edge panel narrower than half the window. */
export function inspectorDockLeft(triggerLeft: number, viewportWidth: number) {
  const el = document.querySelector('.properties-workspace')
  if (!(el instanceof Element)) return undefined
  const box = el.getBoundingClientRect()
  if (!(box.width >= 160) || box.width > viewportWidth * 0.5) return undefined
  if (box.right < viewportWidth - 24) return undefined
  if (triggerLeft < box.left - 2) return undefined
  return box.left
}

const popoverBlends: readonly Blend[] = [
  'normal', 'darken', 'multiply', 'linear-burn', 'color-burn',
  'lighten', 'screen', 'linear-dodge', 'color-dodge',
  'overlay', 'soft-light', 'hard-light',
  'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity',
]

/** Transactional solid-paint entry point; ordinary controls must opt in with a
 * semantic target. A callback alone is never enough to claim document ownership. */
export function SolidFillColorInput({ target, value, label, opacity = false, kind, onKind, onVideo, channel = 'fill', buttonText, blend, onBlend }: {
  target: PaintColorTarget; value: string; label: string; opacity?: boolean
  kind?: Paint['kind']; onKind?: (kind: KindChoice, patch?: KindPatch) => void; channel?: PaintChannel
  buttonText?: string
  onVideo?: () => void
  blend?: Blend
  onBlend?: (blend: Blend) => void
}) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext), trigger = useRef<HTMLButtonElement>(null)
  const [session, setSession] = useState<ColorEditSession | null>(null), [error, setError] = useState('')
  const [boundDraft, setBoundDraft] = useState<ColorDraft | null>(null)
  useEffect(() => () => { session?.dispose() }, [session])
  const bindingPath = target.kind === 'solid-fill' ? `fills.${target.fillIndex}.color` : `strokes.${target.strokeIndex}.paint.color`
  const boundVariableId = editor?.state.doc.nodes[target.nodeId]?.bindings?.[bindingPath]
  const boundVariable = boundVariableId ? editor?.state.doc.designSystem?.variables[boundVariableId] : undefined
  const open = () => {
    rememberPaintChannel(editor, channel)
    if (!editor) { setError('颜色编辑需要有效文档'); return }
    if (session?.active || boundDraft) return
    const next = ColorEditSession.open(editor, target)
    if (next) { setError(''); setSession(next); return }
    if (boundVariableId && boundVariable && !editor.state.busy && !editor.interactionActive) {
      const sourceNode = editor.authoredDocument.nodes[target.nodeId] ?? editor.state.doc.nodes[target.nodeId]
      const sourcePaint = target.kind === 'solid-fill' ? sourceNode?.fills[target.fillIndex] : sourceNode?.strokes[target.strokeIndex]?.paint
      setError('')
      setBoundDraft({ color: sourcePaint?.color ?? value, opacity: String((sourcePaint?.opacity ?? 1) * 100) })
      return
    }
    setError('请先结束当前操作；引用填充需先转为本地填充')
  }
  const managed = !!editor?.state.doc.colorManagement
  const boundValid = !!boundDraft && validColor(boundDraft.color, managed) && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(boundDraft.opacity.trim()) && Number(boundDraft.opacity) >= 0 && Number(boundDraft.opacity) <= 100
  return <span className="color-input" data-property-preview-trigger>
    <button ref={trigger} type="button" className={opacity ? 'paint-opacity-trigger' : 'color-swatch-trigger'}
      aria-label={label} aria-haspopup="dialog" aria-expanded={!!session?.active || !!boundDraft}
      style={opacity ? undefined : { background: swatchPaint(value, editor?.state.doc.colorManagement?.documentSpace) ?? value }} onClick={open}>
      {buttonText ?? (opacity ? `${value}%` : <span className="sr-only">{label}</span>)}
    </button>
    {!opacity && <GamutBadge color={value} />}
    {error && <span role="alert">{tr(error)}</span>}
    {session && <ColorPickerPopover session={session} trigger={trigger} focusOpacity={opacity} kind={kind} onKind={onKind}
      onVideo={onVideo} fillTarget={target} blend={blend} onBlend={onBlend} onClose={() => setSession(null)} />}
    {!session && boundDraft && editor && boundVariableId && <MacColorDialog
      trigger={trigger} focusOpacity={opacity} preview={false}
      color={boundDraft.color} opacity={boundDraft.opacity} valid={boundValid} error={error} kind={kind}
      bindingPath={bindingPath} boundVariableId={boundVariableId}
      blend={blend} onBlend={onBlend}
      onUpdate={patch => { setError(''); setBoundDraft(cur => cur ? { ...cur, ...patch } : cur) }}
      onComposition={() => {}}
      onCommit={() => {
        if (!boundValid) { setError('请输入有效颜色和 0–100 的填充不透明度'); return false }
        const nextColor = boundDraft.color, nextOpacity = Number(boundDraft.opacity) / 100
        recentColorsStore.record(nextColor)
        editor.change('解绑并修改颜色', document => {
          executeDesignSystemOperation(document, 'variable.unbind', { nodeId: target.nodeId, path: bindingPath }, { pageId: editor.state.page, selection: editor.state.selection })
          const node = document.nodes[target.nodeId]
          const p = target.kind === 'solid-fill' ? node?.fills[target.fillIndex] : node?.strokes[target.strokeIndex]?.paint
          if (p) { p.color = nextColor; p.opacity = nextOpacity }
        })
        setBoundDraft(null)
        return true
      }}
      onCancel={() => setBoundDraft(null)}
      onSample={() => {
        const priorColor = boundDraft.color
        void requestCanvasColor(editor, undefined, undefined, {
          onPreview: color => setBoundDraft(cur => cur ? { ...cur, color } : cur),
          onCancelPreview: () => setBoundDraft(cur => cur ? { ...cur, color: priorColor } : cur),
        }).then(res => setBoundDraft(cur => cur ? { ...cur, color: sampledColorValue(res) } : cur))
          .catch(reason => { if ((reason as Error).name !== 'AbortError') setError('画布取色失败，请重试') })
      }}
      onScreenSample={supportsScreenEyeDropper() ? () => {
        void requestScreenColor().then(res => setBoundDraft(cur => cur ? { ...cur, color: sampledColorValue(res) } : cur))
          .catch(reason => { if ((reason as Error).name !== 'AbortError') setError(String(reason)) })
      } : undefined}
      onDetachVariable={() => {
        editor.change('解绑颜色变量', document => {
          executeDesignSystemOperation(document, 'variable.unbind', { nodeId: target.nodeId, path: bindingPath }, { pageId: editor.state.page, selection: editor.state.selection })
        })
        setBoundDraft(null)
      }}
      onUpdateVariable={() => {
        if (!boundValid) return
        const system = editor.state.doc.designSystem
        const variable = system?.variables[boundVariableId]
        const collection = variable ? system?.collections[variable.collection] : undefined
        const mode = collection?.defaultMode ?? (variable ? Object.keys(variable.values)[0] : undefined)
        if (!mode) return
        const nextColor = boundDraft.color
        recentColorsStore.record(nextColor)
        editor.change('更新颜色变量值', document => {
          const v = document.designSystem?.variables[boundVariableId]
          if (v) v.values[mode] = nextColor
        })
        setBoundDraft(null)
      }}
      onRenameVariable={nextName => {
        const trimmed = nextName.trim()
        if (!trimmed) return
        editor.change('重命名颜色变量', document => {
          const v = document.designSystem?.variables[boundVariableId]
          if (v) v.name = trimmed
        })
      }}
    />}
  </span>
}

/** Stroke and other paints have no preview lease. The same popover commits once. */
export function LoosePaintColor({ label, color, opacity, hex, kind, onChange, onKind, onVideo, isVideo, imageControls, channel = 'stroke', blend, onBlend }: {
  label: string; color: string; opacity: number; hex: string; kind?: Paint['kind']
  onChange: (patch: { color: string; opacity: number }) => void
  onKind?: (kind: KindChoice, patch?: KindPatch) => void; channel?: PaintChannel
  onVideo?: () => void; isVideo?: boolean
  imageControls?: ReactNode
  blend?: Blend
  onBlend?: (blend: Blend) => void
}) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext)
  const swatch = useRef<HTMLButtonElement>(null), alpha = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<null | { focusOpacity: boolean }>(null)
  const [draft, setDraft] = useState<ColorDraft>({ color, opacity: String(opacity * 100) })
  const [error, setError] = useState('')
  const opacityNow = useRef(draft.opacity)
  opacityNow.current = draft.opacity
  const show = (focusOpacity: boolean) => {
    rememberPaintChannel(editor, channel)
    setDraft({ color, opacity: String(opacity * 100) })
    setError(''); setOpen({ focusOpacity })
  }
  const managed = !!editor?.state.doc.colorManagement
  const opacityOk = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number(value) >= 0 && Number(value) <= 100
  const valid = validColor(draft.color, managed) && opacityOk(draft.opacity)
  return <>
    <button ref={swatch} type="button" className="color-swatch-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={!!open && !open.focusOpacity}
      style={{ background: swatchPaint(color, editor?.state.doc.colorManagement?.documentSpace) ?? color }} onClick={() => show(false)}><span className="sr-only">{label}</span></button>
    <GamutBadge color={color} />
    <span className="paint-hex">{hex}</span>
    <button ref={alpha} type="button" className="paint-opacity-trigger" aria-label={tr('填充不透明度')} aria-haspopup="dialog" aria-expanded={!!open?.focusOpacity}
      onClick={() => show(true)}>{Math.round(opacity * 100)}%</button>
    {open && <MacColorDialog trigger={open.focusOpacity ? alpha : swatch} focusOpacity={open.focusOpacity} preview={false}
      color={draft.color} opacity={draft.opacity} valid={valid} error={error} kind={kind} isVideo={isVideo} imageControls={imageControls}
      blend={blend} onBlend={onBlend}
      onUpdate={patch => { setError(''); setDraft(value => ({ ...value, ...patch })) }}
      onComposition={() => {}}
      onCommit={() => {
        if (!valid) { setError('请输入有效颜色和 0–100 的填充不透明度'); return false }
        recentColorsStore.record(draft.color)
        onChange({ color: draft.color, opacity: Number(draft.opacity) / 100 }); setOpen(null); return true
      }}
      onCancel={() => setOpen(null)}
      onSample={() => {
        if (!editor) return
        const priorColor = draft.color
        void requestCanvasColor(editor, undefined, undefined, {
          onPreview: color => setDraft(value => ({ ...value, color })),
          onCancelPreview: () => setDraft(value => ({ ...value, color: priorColor })),
        }).then(result => {
          const picked = sampledColorValue(result)
          setDraft(value => ({ ...value, color: picked }))
          onChange({ color: picked, opacity: Number(opacityNow.current) / 100 })
        }).catch(reason => { if ((reason as Error).name !== 'AbortError') setError('画布取色失败，请重试') })
      }}
      onScreenSample={supportsScreenEyeDropper() ? () => {
        void requestScreenColor().then(result => {
          const picked = sampledColorValue(result)
          setDraft(value => ({ ...value, color: picked }))
          onChange({ color: picked, opacity: Number(opacityNow.current) / 100 })
        }).catch(reason => { if ((reason as Error).name !== 'AbortError') setError(String(reason)) })
      } : undefined}
      onKind={kindName => {
        const keepOpen = isEditableGradient(kindName)
        setOpen(null)
        onKind?.(kindName, { color: draft.color, opacity: Number(draft.opacity) / 100, ...(keepOpen ? { keepOpen: true } : {}) })
      }}
      onVideo={onVideo ? () => { setOpen(null); onVideo() } : undefined}
    />}
  </>
}

export function ColorPickerPopover({ session, trigger, focusOpacity = false, onClose, kind, onKind, onVideo, fillTarget, blend, onBlend }: {
  session: ColorEditSession; trigger: RefObject<HTMLButtonElement | null>; focusOpacity?: boolean; onClose: () => void
  kind?: Paint['kind']; onKind?: (kind: KindChoice, patch?: KindPatch) => void
  fillTarget?: PaintColorTarget
  onVideo?: () => void
  blend?: Blend
  onBlend?: (blend: Blend) => void
}) {
  const [, render] = useState(0)
  const closed = useRef(false), close = useRef(onClose)
  close.current = onClose
  useEffect(() => session.subscribe(() => {
    if (session.active) render(value => value + 1)
    else if (!closed.current) { closed.current = true; close.current() }
  }), [session])
  const draft = session.draft
  const bindingPath = fillTarget
    ? (fillTarget.kind === 'solid-fill' ? `fills.${fillTarget.fillIndex}.color` : `strokes.${fillTarget.strokeIndex}.paint.color`)
    : undefined
  const bindVariable = (variableId: string) => {
    if (!fillTarget || !session.active || !session.canCommit) return
    const editor = session.editor
    const { nodeId } = fillTarget
    const authored = editor.authoredDocument, selection = editor.state.selection
    const generation = editor.sessionGeneration, { page, version } = editor.state
    const opacity = fillTarget.kind === 'solid-fill'
      ? editor.state.doc.nodes[nodeId].fills[fillTarget.fillIndex].opacity
      : editor.state.doc.nodes[nodeId].strokes[fillTarget.strokeIndex].paint.opacity
    session.cancel()
    if (editor.authoredDocument !== authored || editor.sessionGeneration !== generation ||
        editor.state.page !== page || editor.state.version !== version ||
        editor.state.selection.join('\n') !== selection.join('\n')) return
    editor.change('绑定颜色变量', document => {
      if (fillTarget.kind === 'solid-fill') {
        const fill = document.nodes[nodeId]?.fills[fillTarget.fillIndex]
        if (!fill || fill.id !== fillTarget.fillId || fill.kind !== 'solid') throw new Error('填充已变化，请重新选择颜色变量')
        fill.opacity = opacity
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: `fills.${fillTarget.fillIndex}.color`, variableId }, { pageId: page, selection })
      } else {
        const st = document.nodes[nodeId]?.strokes[fillTarget.strokeIndex]
        if (!st || st.id !== fillTarget.strokeId || st.paint.kind !== 'solid') throw new Error('描边已变化，请重新选择颜色变量')
        st.paint.opacity = opacity
        executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: `strokes.${fillTarget.strokeIndex}.paint.color`, variableId }, { pageId: page, selection })
      }
    })
  }
  const createStyle = (name: string) => {
    if (!fillTarget || !session.active || !session.canCommit) return
    const editor = session.editor
    const generation = editor.sessionGeneration, { page, selection, doc } = editor.state
    const targetNode = doc.nodes[fillTarget.nodeId]
    const sourcePaint = fillTarget.kind === 'solid-fill'
      ? targetNode.fills[fillTarget.fillIndex]
      : targetNode.strokes[fillTarget.strokeIndex].paint
    const value = [{ ...paint(sourcePaint.color), opacity: sourcePaint.opacity }]
    const strokes = fillTarget.kind === 'solid-stroke'
      ? [JSON.parse(JSON.stringify(targetNode.strokes[fillTarget.strokeIndex])) as typeof targetNode.strokes[number]]
      : undefined
    if (!session.commit() || editor.sessionGeneration !== generation || editor.state.page !== page) return
    editor.change('新建本地颜色样式', document => {
      executeDesignSystemOperation(document, 'style.create', {
        name,
        kind: 'paint',
        value,
        ...(strokes ? { strokes } : {}),
      }, { pageId: page, selection })
    })
  }
  const boundVariableId = fillTarget && bindingPath
    ? session.editor.state.doc.nodes[fillTarget.nodeId]?.bindings?.[bindingPath]
    : undefined
  const detachVariable = () => {
    if (!fillTarget || !bindingPath || !boundVariableId || !session.active) return
    const editor = session.editor
    const { nodeId } = fillTarget
    const generation = editor.sessionGeneration, { page, selection } = editor.state
    session.cancel()
    if (editor.sessionGeneration !== generation || editor.state.page !== page) return
    editor.change('解绑颜色变量', document => {
      executeDesignSystemOperation(document, 'variable.unbind', { nodeId, path: bindingPath }, { pageId: page, selection })
    })
  }
  const updateVariableValue = () => {
    if (!fillTarget || !boundVariableId || !session.active || !session.canCommit) return
    const editor = session.editor
    const nextColor = session.draft.color
    const system = editor.state.doc.designSystem
    const variable = system?.variables[boundVariableId]
    if (!variable) return
    const collection = system?.collections[variable.collection]
    const mode = collection?.defaultMode ?? Object.keys(variable.values)[0]
    if (!mode) return
    session.cancel()
    editor.change('更新颜色变量值', document => {
      const target = document.designSystem?.variables[boundVariableId]
      if (target) target.values[mode] = nextColor
    })
  }
  const renameVariable = (nextName: string) => {
    const trimmed = nextName.trim()
    if (!fillTarget || !boundVariableId || !trimmed || !session.active) return
    const editor = session.editor
    editor.change('重命名颜色变量', document => {
      const target = document.designSystem?.variables[boundVariableId]
      if (target) target.name = trimmed
    })
  }
  return <MacColorDialog trigger={trigger} focusOpacity={focusOpacity} preview
    color={draft.color} opacity={draft.opacity} valid={session.canCommit} error={session.error} kind={kind}
    bindingPath={bindingPath}
    boundVariableId={boundVariableId}
    onDetachVariable={boundVariableId ? detachVariable : undefined}
    onUpdateVariable={boundVariableId ? updateVariableValue : undefined}
    onRenameVariable={boundVariableId ? renameVariable : undefined}
    blend={blend}
    onBlend={onBlend}
    onUpdate={patch => { session.update(patch); render(value => value + 1) }}
    onComposition={composing => session.setComposing(composing)}
    onCommit={() => session.commit()}
    onCancel={() => session.cancel()}
    onSample={() => void session.sample((signal, lease, callbacks) => requestCanvasColor(session.editor, signal, lease, callbacks))}
    onScreenSample={supportsScreenEyeDropper() ? () => void session.sample((signal) => requestScreenColor(signal)) : undefined}
    onKind={onKind ? kindName => {
      const keepOpen = isEditableGradient(kindName)
      if (!session.commit()) return
      onKind(kindName, keepOpen ? { keepOpen: true } : undefined)
    } : undefined}
    onVideo={onVideo ? () => { if (session.commit()) onVideo() } : undefined}
    onBindVariable={fillTarget ? bindVariable : undefined}
    onCreateStyle={fillTarget ? createStyle : undefined}
  />
}

/** Viewport-clamped color popover for legacy hex/color swatches (selection colors,
 * shadows, page background) so clicking a swatch inside the right inspector never
 * triggers an unpositioned native picker clipped by the right window edge. */
export function InlineColorDialog({ trigger, color, opacity, onCommit, onCancel, onSample }: {
  trigger: RefObject<HTMLElement | null>
  color: string
  opacity?: number
  onCommit: (nextColor: string, nextOpacity?: number) => void
  onCancel: () => void
  onSample: () => void
}) {
  const editor = useContext(PendingEditContext)
  const initialOpacity = opacity !== undefined && Number.isFinite(opacity)
    ? opacityDraft(Math.max(0, Math.min(1, opacity)))
    : '100'
  const [draft, setDraft] = useState<ColorDraft>({ color, opacity: initialOpacity })
  const [error, setError] = useState('')
  const managed = !!editor?.state.doc.colorManagement
  const opacityOk = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number(value) >= 0 && Number(value) <= 100
  const valid = validColor(draft.color, managed) && opacityOk(draft.opacity)
  const hasOpacitySupport = opacity !== undefined
  return <MacColorDialog trigger={trigger} focusOpacity={false} preview={false}
    color={draft.color} opacity={draft.opacity} valid={valid} error={error}
    onUpdate={patch => { setError(''); setDraft(value => ({ ...value, ...patch })) }}
    onComposition={() => {}}
    onCommit={() => {
      if (!valid) { setError('请输入有效颜色和 0–100 的填充不透明度'); return false }
      recentColorsStore.record(draft.color)
      const nextAlpha = Number(draft.opacity) / 100
      if (hasOpacitySupport || draft.opacity !== initialOpacity) onCommit(draft.color, nextAlpha)
      else onCommit(draft.color)
      return true
    }}
    onCancel={onCancel}
    onSample={() => { onCancel(); onSample() }}
    onScreenSample={supportsScreenEyeDropper() ? () => {
      void requestScreenColor().then(result => {
        const picked = sampledColorValue(result)
        setDraft(value => ({ ...value, color: picked }))
      }).catch(reason => { if ((reason as Error).name !== 'AbortError') setError(String(reason)) })
    } : undefined}
  />
}

function MacColorDialog({ trigger, focusOpacity, preview, color: colorValue, opacity: opacityValue, valid, error, kind, bindingPath, boundVariableId, onDetachVariable, onUpdateVariable, onRenameVariable, blend, onBlend, onUpdate, onComposition, onCommit, onCancel, onUndo, onSample, onScreenSample, onKind, onVideo, isVideo, imageControls, onBindVariable, onCreateStyle, leading, liveGradient = false, onGestureStart, onGestureEnd }: {
  trigger: RefObject<HTMLElement | null>; focusOpacity: boolean; preview: boolean
  color: string; opacity: string; valid: boolean; error: string; kind?: Paint['kind']
  bindingPath?: string
  boundVariableId?: string
  onDetachVariable?: () => void
  onUpdateVariable?: () => void
  onRenameVariable?: (name: string) => void
  blend?: Blend
  onBlend?: (blend: Blend) => void
  onUpdate: (patch: Partial<ColorDraft>) => void
  onComposition: (composing: boolean) => void
  onCommit: () => boolean
  onCancel: () => void
  onUndo?: () => void
  onSample: () => void
  onScreenSample?: () => void
  onKind?: (kind: KindChoice, patch?: KindPatch) => void
  onVideo?: () => void
  isVideo?: boolean
  imageControls?: ReactNode
  onBindVariable?: (variableId: string) => void
  onCreateStyle?: (name: string) => void
  leading?: ReactNode
  liveGradient?: boolean
  onGestureStart?: () => void
  onGestureEnd?: (action: 'commit' | 'cancel') => void
}) {
  const { tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const liveSolidFill = preview && kind === 'solid'
  const liveColor = liveSolidFill || liveGradient
  const editor = useContext(PendingEditContext)
  const panel = useRef<HTMLDivElement>(null), color = useRef<HTMLInputElement>(null), opacity = useRef<HTMLInputElement>(null)
  const variableTrigger = useRef<HTMLButtonElement>(null)
  const styleNameField = useRef<HTMLInputElement>(null), styleTrigger = useRef<HTMLButtonElement>(null)
  const notationTrigger = useRef<HTMLButtonElement>(null), notationMenu = useRef<HTMLDivElement>(null)
  const [notation, setNotation] = useState<ColorNotation>('HEX')
  const [tab, setTab] = useState<'custom' | 'libraries'>('custom')
  const [variablesOpen, setVariablesOpen] = useState(false)
  const [styleName, setStyleName] = useState<string | null>(null)
  const [renamingVariable, setRenamingVariable] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [displayMode, setDisplayMode] = useState<'native' | 'hex'>('native')
  const [cssDraft, setCssDraft] = useState<string | null>(null)
  const [depth, setDepth] = useState<ChannelDepth>(() => { const parsed = parsePickerColor(colorValue); return parsed?.editable ? inferChannelDepth(parsed.rgb) : 8 })
  const [clipped, setClipped] = useState(false)
  const [heldHue, setHeldHue] = useState(() => { const parsed = parsePickerColor(colorValue); return parsed ? rgbToHsb(parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255).h : 0 })
  const [position, setPosition] = useState({ left: 8, top: 8 })
  const composing = useRef(false), drag = useRef<{ pointerId: number; color: string; opacity: string } | null>(null)
  const draft = { color: colorValue, opacity: opacityValue }
  const documentSpace = editor?.state.doc.colorManagement?.documentSpace
  const parsed = documentPickerColor(draft.color, documentSpace)
  const editable = !!parsed?.editable
  const hsb = parsed ? rgbToHsb(parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255) : null
  const hue = hsb && hsb.s > 0.001 ? hsb.h : heldHue
  useEffect(() => { if (hsb && hsb.s > 0.001) setHeldHue(hsb.h) }, [draft.color])
  const namingStyle = styleName !== null
  useLayoutEffect(() => { if (namingStyle) styleNameField.current?.focus({ preventScroll: true }) }, [namingStyle])
  useLayoutEffect(() => {
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect(), box = panel.current?.getBoundingClientRect()
      const toolbar = document.querySelector<HTMLElement>('.canvas-workspace > .floating-toolbar')
      const toolbarBox = toolbar?.getBoundingClientRect()
      const dockLeft = inspectorDockLeft(rect?.left ?? 8, window.innerWidth)
      const width = Math.min(252, Math.max(0, window.innerWidth - 16))
      const predictedLeft = Math.max(8, Math.min((dockLeft === undefined ? (rect?.left ?? 8) - width - 8 : dockLeft - 8 - width), window.innerWidth - width - 8))
      const overlapsToolbarHoriz = !!toolbarBox && toolbarBox.width > 0 && predictedLeft < toolbarBox.right + 8 && predictedLeft + width > toolbarBox.left - 8
      const bottomClearance = overlapsToolbarHoriz ? Math.ceil(window.innerHeight - toolbarBox.top + 8) : 8
      setPosition(placeColorPopover({
        triggerLeft: rect?.left ?? 8,
        triggerTop: rect?.top ?? 8,
        panelHeight: box?.height || 520,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        inspectorLeft: dockLeft,
        bottomClearance,
      }))
    }
    const onScroll = (event: Event) => {
      if (panel.current && event.target instanceof Node && panel.current.contains(event.target)) return
      place()
    }
    place()
    window.addEventListener('resize', place)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [trigger, tab, notation, variablesOpen, namingStyle])
  useLayoutEffect(() => {
    (focusOpacity ? opacity : color).current?.focus({ preventScroll: true })
    return () => { if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true }) }
  }, [trigger, focusOpacity])
  useEffect(() => {
    if (!menu) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (notationMenu.current?.contains(target) || notationTrigger.current?.contains(target)) return
      setMenu(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [menu])
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (panel.current?.contains(target) || trigger.current?.contains(target) || target?.closest('[data-property-preview-undo]')) return
      if ((preview || liveGradient) && editor && hasCanvasColorPicker(editor) && target?.closest('[data-testid="canvas"]')) return
      if (!onCommit()) {
        event.preventDefault(); event.stopImmediatePropagation()
        ;(valid ? color : opacity).current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [editor, preview, liveGradient, valid, onCommit])
  const update = (next: Partial<ColorDraft>) => onUpdate(next)
  const updateColorText = (text: string) => update({ color: uiMode === 'figma' ? normalizePaintHex(text) : text })
  const cancelDrag = () => {
    const previous = drag.current; drag.current = null
    if (previous) update({ color: previous.color, opacity: previous.opacity })
  }
  const rangeEvents = {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      drag.current = { pointerId: event.pointerId, color: draft.color, opacity: draft.opacity }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
      if (drag.current?.pointerId !== event.pointerId) return
      drag.current = null
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    },
    onPointerCancel: cancelDrag,
    onLostPointerCapture: cancelDrag,
  }
  const pickArea = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height || !hsb) return
    if (!parsed?.editable) return
    const saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    const brightness = Math.max(0, Math.min(1, 1 - (event.clientY - rect.top) / rect.height))
    const next = hsbToRgb(hue, saturation, brightness)
    update({ color: formatPickerColor(parsed.space, [next[0] / 255, next[1] / 255, next[2] / 255], depth, parsed.alpha, documentSpace) })
  }
  const fileColors = useMemo(() => editor ? collectFileColors(editor.state.doc, editor.state.page) : { styles: [], colors: [] },
    [editor, editor?.state.doc, editor?.state.page])
  const recentColors = useRecentColors()
  const system = editor?.state.doc.designSystem
  const boundVariable = boundVariableId ? system?.variables[boundVariableId] : undefined
  const colorVariables = variablesOpen ? Object.entries(system?.variables ?? {}).filter(([, variable]) =>
    bindingPath ? variableVisibleForBinding(variable, bindingPath) : variable.kind === 'color') : []
  const canBindVariable = preview && kind === 'solid' && !!onBindVariable
  const canCreateStyle = liveSolidFill && !!onCreateStyle && valid
  const savedName = styleName?.trim() ?? ''
  const validStyleName = !!savedName && savedName.length <= 512 && !/[\u0000-\u001f\u007f]/.test(savedName) &&
    !['__proto__', 'constructor', 'prototype'].includes(savedName)
  const channelNotation = notation === 'RGB' || notation === 'HSL' || notation === 'HSB' ? notation : null
  const channels = editable && channelNotation ? notationReadout(draft.color, channelNotation, depth) : null
  const pageBackground = editor?.state.doc.pages.find(page => page.id === editor.state.page)?.background ?? ''
  const backgroundRgb = useMemo(() => uiMode === 'figma' ? pageBackgroundRgb(pageBackground, documentSpace) : null,
    [uiMode, pageBackground, documentSpace])
  const contrast = editable && parsed && backgroundRgb ? contrastAgainst(parsed, backgroundRgb) : null
  const colorSpace = editable ? parsed?.space : undefined
  const boundary = useMemo(() => colorSpace && backgroundRgb ? aaBoundary(hue, colorSpace, backgroundRgb) : '',
    [hue, colorSpace, backgroundRgb])
  const eightBitSrgb = !!parsed && parsed.space === 'srgb' && depth === 8 && parsed.alpha === undefined
  const platform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? 'mac' : 'other'
  const chooseNotation = (next: ColorNotation) => { setCssDraft(null); setNotation(next); setMenu(false) }
  return createPortal(<div ref={panel} role="dialog" aria-label={tr('填充颜色和不透明度')} aria-modal="false"
    className="property-color-popover" data-ui-mode={uiMode} data-property-preview={preview ? '' : undefined}
    data-picker-space={editable ? parsed?.space : undefined} data-channel-depth={editable ? String(depth) : undefined} style={position}
    onKeyDown={event => {
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (eyedropperChord(event, platform)) { event.preventDefault(); event.stopPropagation(); onSample(); return }
      if (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'z' && !event.shiftKey)) {
        if (event.key === 'Escape' && (menu || variablesOpen || namingStyle)) {
          const restoreNotation = menu
          event.preventDefault(); event.stopPropagation(); setMenu(false); setVariablesOpen(false)
          if (restoreNotation) notationTrigger.current?.focus({ preventScroll: true })
          if (variablesOpen) variableTrigger.current?.focus({ preventScroll: true })
          if (namingStyle) { setStyleName(null); styleTrigger.current?.focus({ preventScroll: true }) }
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.key !== 'Escape' && onUndo) onUndo()
        else onCancel()
        return
      }
      if (event.key === 'Enter' && !(event.target as Element).closest('button,select')) {
        event.preventDefault(); event.stopPropagation(); onCommit(); return
      }
      if (event.key === 'Tab') {
        const controls = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)') ?? [])]
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}
    onPointerDownCapture={event => {
      if (!event.isPrimary || event.button !== 0) return
      const target = event.target as Element | null
      if (target?.closest('.gradient-stop-thumb, [data-color-area], input[type="range"]')) onGestureStart?.()
    }}
    onPointerUp={event => { if (event.isPrimary) onGestureEnd?.('commit') }}
    onPointerCancel={event => { if (event.isPrimary) onGestureEnd?.('cancel') }}>
    <button type="button" className="property-color-close" aria-label={tr(liveColor ? '关闭颜色编辑' : '取消颜色编辑')}
      onClick={() => { if (liveColor) onCommit(); else onCancel() }}>×</button>
    <div className="property-color-tabs" role="tablist" aria-label={tr('颜色来源')}>
      <button type="button" role="tab" aria-selected={tab === 'custom'} onClick={() => { setStyleName(null); setTab('custom') }}>{tr('自定义')}</button>
      <button type="button" role="tab" aria-selected={tab === 'libraries'} onClick={() => { setVariablesOpen(false); setTab('libraries') }}>{tr('资料库')}</button>
    </div>
    {tab === 'libraries' && <button ref={styleTrigger} type="button" className="property-color-add" disabled={!canCreateStyle}
      aria-label={tr('新建本地颜色样式')} aria-expanded={canCreateStyle ? namingStyle : undefined}
      title={tr(liveSolidFill ? '新建本地颜色样式' : '颜色样式从本文件读取')}
      onClick={() => setStyleName(value => value === null ? '' : null)}>+</button>}
    {tab === 'libraries' && canCreateStyle && namingStyle && <form
      onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation() }}
      onSubmit={event => { event.preventDefault(); if (validStyleName) onCreateStyle?.(savedName) }}>
      <label>{tr('颜色样式名称')}<input ref={styleNameField} maxLength={512} value={styleName}
        onChange={event => setStyleName(event.target.value)} /></label>
      <button type="submit" disabled={!validStyleName}>{tr('创建颜色样式')}</button>
    </form>}
    {tab === 'libraries' ? <div className="property-color-libraries">
      <p>{tr('颜色样式')}</p>
      {fileColors.styles.length ? <div className="property-color-swatches">{fileColors.styles.map(style => <button type="button" key={style.id} onClick={() => update({ color: style.color })} title={style.name} style={{ background: style.color }}><span className="sr-only">{style.name}</span></button>)}</div> : <p className="muted">{tr('此文件还没有颜色样式')}</p>}
      <p>{tr('本文件颜色')}</p>
      {fileColors.colors.length ? <div className="property-color-swatches">{fileColors.colors.map(swatch => <button type="button" key={swatch} aria-label={swatch} onClick={() => update({ color: swatch.toLowerCase() })} style={{ background: swatch }} />)}</div> : <p className="muted">{tr('此页还没有纯色')}</p>}
    </div> : <>
      <div className="property-color-kinds" role="toolbar" aria-label={tr('填充类型')}>
        {(['solid', 'linear', 'radial', 'angular', 'diamond', 'mesh', 'image'] as const).map(id => <button type="button" key={id} aria-label={tr(kindLabel[id])} aria-pressed={!isVideo && kind === id} onClick={() => onKind?.(id)}>{typeIcon(id)}</button>)}
        <button type="button" aria-label={tr('视频')} aria-pressed={!!isVideo}
          disabled={uiMode !== 'figma' || !onVideo || !valid} onClick={onVideo}>{typeIcon('video')}</button>
        <button ref={variableTrigger} type="button" aria-label={tr('变量')} aria-expanded={canBindVariable ? variablesOpen : undefined}
          disabled={!canBindVariable} title={tr(canBindVariable ? '本地颜色变量' : '变量填色尚未提供')}
          onClick={() => setVariablesOpen(value => !value)}>{typeIcon('variables')}</button>
        <button type="button" aria-label={tr('去掉填充')} aria-pressed={false} onClick={() => onKind?.('none')}>{typeIcon('none')}</button>
      </div>
      {uiMode === 'figma' && onBlend && <label className="property-color-blend" data-color-popover-blend="">
        <span>{tr('混合模式')}</span>
        <select aria-label={tr('填充混合模式')} value={blend ?? 'normal'} onChange={event => onBlend(event.target.value as Blend)}>
          {popoverBlends.map(item => <option key={item} value={item}>{tr(item)}</option>)}
        </select>
      </label>}
      {kind === 'image' && imageControls}
      {leading}
      {canBindVariable && variablesOpen && (colorVariables.length ?
        <VariablePicker variables={colorVariables.map(([id, variable]) => ({
          id, name: variable.name, keywords: uiMode === 'sketch' ? variable.description : undefined, collectionId: variable.collection,
          collectionName: system?.collections[variable.collection]?.name || variable.collection,
        }))} searchLabel={tr('搜索颜色变量')} filterLabel={tr('颜色变量集合')} allLabel={tr('全部集合')}
          listLabel={tr('本地颜色变量')} emptyLabel={tr('没有匹配的颜色变量')}
          onSelect={id => onBindVariable?.(id)} onCancel={() => { setVariablesOpen(false); variableTrigger.current?.focus({ preventScroll: true }) }} />
        : <p className="muted">{tr('此文件还没有颜色变量')}</p>)}
      {editable && parsed && <div className="property-color-area" data-color-area role="application" aria-label={tr('饱和度与亮度')}
        style={{ backgroundColor: hueCss(parsed.space, hue), backgroundImage: 'linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,transparent)' }}
        onPointerDown={event => { rangeEvents.onPointerDown(event); pickArea(event) }}
        onPointerMove={event => { if (drag.current) pickArea(event) }}
        {...{ onPointerUp: rangeEvents.onPointerUp, onPointerCancel: rangeEvents.onPointerCancel, onLostPointerCapture: rangeEvents.onLostPointerCapture }}>
        {boundary && <svg className="property-color-contrast-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points={boundary} /></svg>}
        {hsb && <i style={{ left: `${hsb.s * 100}%`, top: `${(1 - hsb.b) * 100}%`, background: pickerCss(parsed) }} />}
      </div>}
      <div className="property-color-sliders">
        <div className="property-color-droppers">
          <button type="button" className="property-color-dropper" aria-label={tr('从画布取色')} onClick={() => onSample()}>{dropperIcon()}</button>
          {onScreenSample && <button type="button" className="property-color-dropper property-color-screen-dropper"
            aria-label={tr('屏幕取色')} title={tr('跨窗口屏幕取色')} onClick={() => onScreenSample()}>⌖</button>}
        </div>
        <div>
          {editable && parsed && <input type="range" className="property-color-hue" aria-label={tr('色相滑块')} min={0} max={360} step={1} value={Math.round(hue)}
            {...rangeEvents} onChange={event => {
              const nextHue = Number(event.target.value); setHeldHue(nextHue)
              if (!hsb || hsb.s <= 0.001) return
              const encoded = hsbToRgb(nextHue, hsb.s, hsb.b)
              update({ color: formatPickerColor(parsed.space, [encoded[0] / 255, encoded[1] / 255, encoded[2] / 255], depth, parsed.alpha, documentSpace) })
            }} />}
          <input type="range" className="property-color-opacity" aria-label={tr('填充不透明度滑块')} min={0} max={100} step={0.1}
            style={{ ['--picker-swatch' as string]: editable && parsed ? pickerCss(parsed) : '#000000' }}
            value={/^\d*(?:\.\d*)?$/.test(draft.opacity) && Number(draft.opacity) <= 100 ? Number(draft.opacity) : 100}
            {...rangeEvents} onChange={event => update({ opacity: event.target.value })} />
        </div>
      </div>
      {editable && parsed && <div className="property-color-tools">
        {parsed.space === 'display-p3' ? <GamutBadge color={draft.color} /> : <span className="color-gamut-badge" data-gamut="srgb">sRGB</span>}
        {clipped && parsed.space === 'srgb' && <span className="color-gamut-badge" data-out-of-srgb="">{tr('超 sRGB')}</span>}
        <label>{tr('色域')}<select aria-label={tr('色域')} value={parsed.space} onChange={event => {
          const next = event.target.value === 'display-p3' ? 'display-p3' : 'srgb'
          const encoded = reencodeParsed(parsed, next, depth, documentSpace)
          if (!encoded) return
          setClipped(encoded.clipped)
          update({ color: encoded.color })
        }}>
          <option value="srgb">sRGB</option>
          <option value="display-p3">Display P3</option>
        </select></label>
        <label>{tr('色深')}<select aria-label={tr('色深')} value={String(depth)} onChange={event => {
          const next = event.target.value === '16' ? 16 : 8
          setDepth(next)
          update({ color: formatPickerColor(parsed.space, parsed.rgb, next, parsed.alpha, documentSpace) })
        }}>
          <option value="8">8-bit (0–255)</option>
          <option value="16">16-bit (0–1)</option>
        </select></label>
      </div>}
      <div className="property-color-mode">
        <button ref={notationTrigger} type="button" aria-label={tr('颜色模型')} aria-haspopup="listbox" aria-expanded={menu} onClick={() => setMenu(value => !value)}>{notationLabel[notation]}</button>
        {menu && <div ref={notationMenu} className="property-color-menu" role="listbox" onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          const items = [...(notationMenu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
          if (!items.length) return
          event.preventDefault(); event.stopPropagation()
          const index = items.indexOf(document.activeElement as HTMLButtonElement)
          const next = event.key === 'Home' ? 0
            : event.key === 'End' ? items.length - 1
            : event.key === 'ArrowDown' ? (index + 1 + items.length) % items.length
            : (index - 1 + items.length) % items.length
          items[next]?.focus({ preventScroll: true })
        }}>
          {(['HEX', 'RGB', 'CSS', 'HSL', 'HSB'] as const).map(id => <button type="button" key={id} role="option" aria-selected={notation === id} onClick={() => chooseNotation(id)}>{notationLabel[id]}</button>)}
        </div>}
        {notation === 'CSS' && editable ? <label className="property-color-hex">{tr('CSS 颜色')}<input ref={color} aria-label={tr('CSS 颜色')} value={cssDraft ?? formatCssColor(draft.color, draft.opacity, documentSpace)} spellCheck={false}
          aria-invalid={!valid} onChange={event => {
            const text = event.target.value
            setCssDraft(text)
            const next = parseCssColorEntry(text, draft.color, depth, documentSpace)
            if (next) { setCssDraft(null); update(next) }
          }}
          onBlur={() => setCssDraft(null)}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} /></label>
          : notation === 'HEX' || !editable ? <label className="property-color-hex">{tr('颜色值')}<input ref={color} aria-label={tr('填充颜色值')} value={draft.color} data-hex-mask={eightBitSrgb ? 'true' : undefined} spellCheck={false}
          aria-invalid={!valid} onChange={event => updateColorText(event.target.value)}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} /></label>
          : <div className="property-color-channels">{channels!.map((value, index) => {
            const name = (notation === 'RGB' ? ['R', 'G', 'B'] : notation === 'HSB' ? ['H', 'S', 'B'] : ['H', 'S', 'L'])[index]
            return <label key={name}>{name}<input aria-label={notation === 'RGB' ? tr(`填充 ${name}`) : `${notation} ${name}`} inputMode={depth === 16 && notation === 'RGB' ? 'decimal' : 'numeric'} value={value}
              onChange={event => {
                if (event.target.value.trim() === '' || !channelNotation) return
                const next = Number(event.target.value)
                if (!Number.isFinite(next)) return
                update({ color: channelNotation === 'RGB'
                  ? colorWithRgbChannel(draft.color, index, next, depth, documentSpace)
                  : colorWithNotation(draft.color, channelNotation, index, next, depth, documentSpace) })
              }} />
            </label>
          })}</div>}
        {channelNotation && editable && <input ref={color} className="property-color-raw" aria-label={tr('填充颜色值')} value={draft.color} spellCheck={false}
          aria-invalid={!valid} onChange={event => updateColorText(event.target.value)}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} />}
        <label className="property-color-alpha">{tr('填充不透明度 %')}<input ref={opacity} aria-label={tr('填充不透明度 %')} inputMode="decimal" value={draft.opacity}
          aria-invalid={!valid} onChange={event => update({ opacity: event.target.value })}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} /></label>
        <span aria-hidden="true">%</span>
      </div>
      {contrast && <p className="property-color-contrast" data-grade={contrast.grade}>{tr('对比度')} {contrast.ratio.toFixed(2)} · {tr(contrast.grade)} · {tr('相对页面背景')}</p>}
      {!editable && <label>{tr('显示方式')}<select aria-label={tr('颜色显示方式')} value={displayMode} onChange={event => setDisplayMode(event.target.value as 'native' | 'hex')}>
        <option value="native">{tr('原始颜色 / CSS')}</option><option value="hex">{tr('HEX 预览')}</option>
      </select></label>}
      {((!editable && displayMode === 'hex') || (editable && notation === 'HEX' && !eightBitSrgb)) && <p className="muted">{tr('宽色域 / HDR 保留原始值，不转换为 8 位 HEX。')}</p>}
      {boundVariable && (onUpdateVariable || onDetachVariable || onRenameVariable) && (
        <div className="property-color-variable-bar" data-testid="color-variable-quick-bar">
          {renamingVariable !== null ? (
            <form onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') e.stopPropagation() }}
              onSubmit={e => { e.preventDefault(); if (renamingVariable.trim()) { onRenameVariable?.(renamingVariable.trim()); setRenamingVariable(null) } }}>
              <input aria-label={tr('重命名颜色变量')} value={renamingVariable} autoFocus
                onChange={e => setRenamingVariable(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setRenamingVariable(null) } }} />
              <button type="submit" disabled={!renamingVariable.trim()}>{tr('保存')}</button>
            </form>
          ) : (
            <>
              <span className="property-color-variable-name" title={boundVariable.name}>{boundVariable.name}</span>
              {onUpdateVariable && <button type="button" onClick={onUpdateVariable}>{tr('更新变量')}</button>}
              {onRenameVariable && <button type="button" onClick={() => setRenamingVariable(boundVariable.name)}>{tr('重命名')}</button>}
              {onDetachVariable && <button type="button" onClick={onDetachVariable}>{tr('解绑')}</button>}
            </>
          )}
        </div>
      )}
      {(fileColors.colors.length > 0 || recentColors.length > 0) && (
        <div className="property-color-quick-swatches" data-testid="color-popover-swatches">
          {fileColors.colors.length > 0 && (
            <div className="property-color-swatch-section" data-testid="document-colors-grid">
              <span className="property-color-swatch-title">{tr('文档颜色')}</span>
              <div className="property-color-swatches">
                {fileColors.colors.slice(0, 16).map(swatch => (
                  <button type="button" key={`doc:${swatch}`}
                    aria-label={`${tr('文档颜色')} ${swatch}`} title={swatch}
                    onClick={() => update({ color: /^#[0-9a-f]{6}$/i.test(swatch) ? swatch.toLowerCase() : swatch })}
                    style={{ background: swatchPaint(swatch, documentSpace) ?? swatch }} />
                ))}
              </div>
            </div>
          )}
          {recentColors.length > 0 && (
            <div className="property-color-swatch-section" data-testid="recent-colors-grid">
              <span className="property-color-swatch-title">{tr('最近使用')}</span>
              <div className="property-color-swatches">
                {recentColors.slice(0, 12).map(swatch => (
                  <button type="button" key={`recent:${swatch}`}
                    aria-label={`${tr('最近使用')} ${swatch}`} title={swatch}
                    onClick={() => update({ color: /^#[0-9a-f]{6}$/i.test(swatch) ? swatch.toLowerCase() : swatch })}
                    style={{ background: swatchPaint(swatch, documentSpace) ?? swatch }} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </>}
    {error && <p role="alert">{tr(error)}</p>}
    {!liveColor && <div className="property-color-actions">
      <button type="button" onClick={() => onCancel()}>{tr('取消')}</button>
      <button type="button" onClick={() => onCommit()}>{tr('应用')}</button>
    </div>}
  </div>, document.body)
}

const notationLabel: Record<ColorNotation, string> = { HEX: 'Hex', RGB: 'RGB', CSS: 'CSS', HSL: 'HSL', HSB: 'HSB' }

export function GamutBadge({ color }: { color: string }) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext)
  const mark = gamutMark(color, editor?.state.doc.colorManagement?.documentSpace)
  if (!mark) return null
  return <>
    <span className="color-gamut-badge" data-gamut={mark.space}>{mark.label}</span>
    {mark.out && <span className="color-gamut-badge" data-gamut={mark.space} data-out-of-srgb="">{tr('超 sRGB')}</span>}
  </>
}

function opacityDraft(opacity: number) {
  const value = Math.round(opacity * 1000) / 10
  return String(Object.is(value, -0) ? 0 : value)
}

/** Live gradient editor. Kind changes among linear/radial/angular/diamond keep this dialog mounted. */
export function GradientPaintDialog({ trigger, paint: source, focusOpacity = false, onChange, onKind, onVideo, onClose }: {
  trigger: RefObject<HTMLElement | null>
  paint: Paint
  focusOpacity?: boolean
  onChange: (paint: Paint) => void
  onKind: (kind: KindChoice, patch?: KindPatch) => void
  onVideo?: () => void
  onClose: () => void
}) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext)
  const managed = !!editor?.state.doc.colorManagement
  const paintRef = useRef(source)
  paintRef.current = source
  const stopsRef = useRef(source.stops)
  stopsRef.current = source.stops
  const [stopAt, setStopAt] = useState(0)
  const [draft, setDraft] = useState<{ color?: string; opacity?: string }>({})
  const dragIndex = useRef<number | null>(null)
  const gestureOwner = useRef<number | null>(null)
  const sampling = useRef<AbortController | null>(null)
  useEffect(() => () => {
    sampling.current?.abort()
    if (gestureOwner.current !== null && editor?.sessionGeneration === gestureOwner.current && editor.interactionActive)
      editor.cancel()
    gestureOwner.current = null
  }, [editor])
  const selected = Math.min(stopAt, Math.max(0, source.stops.length - 1))
  const stop = source.stops[selected] ?? { offset: 0, color: source.color }
  useEffect(() => {
    setDraft({})
    rememberGradientStop(editor, { channel: 'fill', stopIndex: selected })
    return () => { rememberGradientStop(editor, null) }
  }, [editor, selected, source.kind])
  const color = draft.color ?? stop.color
  const opacity = draft.opacity ?? opacityDraft(source.opacity)
  const opacityOk = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number(value) >= 0 && Number(value) <= 100
  const bar = useRef<HTMLDivElement>(null)
  const offsetAt = (clientX: number) => {
    const rect = bar.current?.getBoundingClientRect()
    if (!rect?.width) return 0
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  }
  const write = (next: Paint) => { paintRef.current = next; stopsRef.current = next.stops; onChange(next) }
  const sortedStops = (stops: Paint['stops'], index: number) => {
    const chosen = stops[index]
    const ordered = [...stops].sort((a, b) => a.offset - b.offset)
    return { ordered, index: Math.max(0, chosen ? ordered.indexOf(chosen) : Math.min(index, ordered.length - 1)) }
  }
  const finishGesture = (action: 'commit' | 'cancel') => {
    const owner = gestureOwner.current
    gestureOwner.current = null
    dragIndex.current = null
    if (owner === null || editor?.sessionGeneration !== owner || !editor.interactionActive) return
    if (action === 'cancel') {
      setDraft({})
      editor.cancel()
    } else editor.commit()
  }
  return <MacColorDialog trigger={trigger} focusOpacity={focusOpacity} preview={false} liveGradient
    color={color} opacity={opacity} valid={validColor(color, managed) && opacityOk(opacity)} error=""
    kind={source.kind}
    onGestureStart={() => {
      if (!editor || editor.interactionActive) return
      editor.begin('调整渐变')
      if (editor.interactionActive) gestureOwner.current = editor.sessionGeneration
    }}
    onGestureEnd={finishGesture}
    onUpdate={patch => {
      const nextColor = patch.color ?? color
      const nextOpacity = patch.opacity ?? opacity
      setDraft(value => ({ ...value, ...patch }))
      let next = paintRef.current
      if (patch.color !== undefined && validColor(nextColor, managed)) {
        const stops = next.stops.map((item, index) => index === selected ? { ...item, color: nextColor } : item)
        next = { ...next, stops, color: stops[0]?.color ?? nextColor }
      }
      if (patch.opacity !== undefined && opacityOk(nextOpacity)) next = { ...next, opacity: Number(nextOpacity) / 100 }
      if (next !== paintRef.current) write(next)
    }}
    onComposition={() => {}}
    onCommit={() => { onClose(); return true }}
    onCancel={onClose}
    onUndo={editor ? () => { setDraft({}); editor.undo() } : undefined}
    onSample={() => {
      if (!editor) return
      const index = selected
      const generation = editor.sessionGeneration
      const beforeStops = paintRef.current.stops
      sampling.current?.abort()
      const controller = new AbortController()
      sampling.current = controller
      void requestCanvasColor(editor, controller.signal, undefined, {
        onPreview: previewColor => {
          if (controller.signal.aborted || editor.sessionGeneration !== generation) return
          const current = paintRef.current
          const stops = current.stops.map((item, at) => at === index ? { ...item, color: previewColor } : item)
          setDraft({ color: previewColor })
          write({ ...current, stops, color: stops[0]?.color ?? previewColor })
        },
        onCancelPreview: () => {
          if (editor.sessionGeneration !== generation) return
          setDraft({})
          write({ ...paintRef.current, stops: beforeStops, color: beforeStops[0]?.color ?? paintRef.current.color })
        },
      }).then(result => {
        if (controller.signal.aborted || editor.sessionGeneration !== generation) return
        const picked = sampledColorValue(result)
        const current = paintRef.current
        const stops = current.stops.map((item, at) => at === index ? { ...item, color: picked } : item)
        setDraft({})
        write({ ...current, stops, color: stops[0]?.color ?? picked })
      }).catch(() => {}).finally(() => {
        if (sampling.current === controller) sampling.current = null
      })
    }}
    onKind={kindName => {
      if (kindName === source.kind && isEditableGradient(kindName)) return
      onKind(kindName, isEditableGradient(kindName) ? { keepOpen: true } : undefined)
    }}
    onVideo={onVideo ? () => { onClose(); onVideo() } : undefined}
    leading={<div className="popover-gradient-tools">
      <div ref={bar} className="gradient-preview gradient-stop-bar" data-testid="popover-gradient-stops" role="listbox" aria-label={tr('色标')}
        style={{ background: `linear-gradient(90deg,${[...source.stops].sort((a, b) => a.offset - b.offset).map(item => `${item.color} ${item.offset * 100}%`).join(',')})` }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return
          if ((event.target as Element).closest('button') || source.stops.length >= MAX_GRADIENT_STOPS) return
          const offset = offsetAt(event.clientX)
          const sampled = source.stops[nearestStopIndex(source.stops, offset)]?.color ?? source.color
          const stops = [...source.stops, { offset, color: sampled }]
          const placed = sortedStops(stops, stops.length - 1)
          setStopAt(placed.index)
          setDraft({})
          write({ ...source, stops: placed.ordered, color: placed.ordered[0]?.color ?? source.color })
        }}>
        {source.stops.map((item, index) => <button type="button" key={index} className="gradient-stop-thumb" aria-pressed={index === selected}
          aria-label={`${tr('选择色标')} ${index + 1}`} style={{ left: `${item.offset * 100}%`, background: item.color }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return
            dragIndex.current = index
            setStopAt(index)
            event.currentTarget.setPointerCapture?.(event.pointerId)
          }}
          onPointerMove={event => { if (event.isPrimary && dragIndex.current === index) {
            const stops = stopsRef.current.map((entry, at) => at === index ? { ...entry, offset: offsetAt(event.clientX) } : entry)
            write({ ...paintRef.current, stops })
          } }}
          onPointerUp={event => {
            if (!event.isPrimary || dragIndex.current !== index) return
            dragIndex.current = null
            const stops = stopsRef.current.map((entry, at) => at === index ? { ...entry, offset: offsetAt(event.clientX) } : entry)
            const placed = sortedStops(stops, index)
            setStopAt(placed.index)
            write({ ...paintRef.current, stops: placed.ordered, color: placed.ordered[0]?.color ?? paintRef.current.color })
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onLostPointerCapture={() => { if (dragIndex.current === index) finishGesture('cancel') }} />)}
      </div>
      <button type="button" aria-label={tr('翻转渐变')} onClick={() => {
        const ordered = [...source.stops].sort((a, b) => a.offset - b.offset)
        const colors = ordered.map(item => item.color).reverse()
        const stops = ordered.map((item, index) => ({ ...item, color: colors[index] }))
        setDraft({})
        write({ ...source, stops, color: stops[0]?.color ?? source.color })
      }}>⇄</button>
      <button type="button" aria-label={tr('旋转渐变 90°')} onClick={() => write({ ...source, angle: ((source.angle + 90) % 360 + 360) % 360 })}>↻</button>
      <button type="button" aria-label={tr('删除色标')} disabled={source.stops.length <= 2} onClick={() => {
        if (source.stops.length <= 2) return
        const stops = source.stops.filter((_, index) => index !== selected)
        setStopAt(Math.max(0, selected - 1))
        setDraft({})
        write({ ...source, stops, color: stops[0]?.color ?? source.color })
      }}>–</button>
    </div>}
  />
}

const kindLabel = { solid: '纯色', linear: '线性渐变', radial: '径向渐变', angular: '角度渐变', diamond: '菱形渐变', mesh: '网格渐变', image: '图片' } as const

function typeIcon(id: string) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }
  if (id === 'solid') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /></svg>
  if (id === 'linear') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M4 12 12 4" /></svg>
  if (id === 'radial') return <svg {...common}><circle cx="8" cy="8" r="5.2" /><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" /></svg>
  if (id === 'angular') return <svg {...common}><path d="M8 2.8A5.2 5.2 0 1 1 2.8 8" /><path d="M8 8h5.2" /></svg>
  if (id === 'diamond') return <svg {...common}><path d="M8 2.2 13.8 8 8 13.8 2.2 8Z" /></svg>
  if (id === 'mesh') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 8h11M8 2.5v11" /><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" /></svg>
  if (id === 'image') return <svg {...common}><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="m4 11 2.4-2.4L9 11l1.4-1.4L13 11" /><circle cx="6" cy="6.2" r=".8" fill="currentColor" stroke="none" /></svg>
  if (id === 'video') return <svg {...common}><rect x="2.2" y="4" width="8.2" height="8" rx="1.2" /><path d="M10.4 6.5 13.8 5v6l-3.4-1.5Z" /></svg>
  if (id === 'variables') return <svg {...common}><circle cx="8" cy="8" r="5.2" /><path d="M8 2.8v10.4" /></svg>
  return <svg {...common}><circle cx="8" cy="8" r="5.2" /><path d="m4.4 11.6 7.2-7.2" /></svg>
}

function dropperIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2"><path d="m9.2 2.6 4.2 4.2M8.2 3.6 3.4 8.4a2 2 0 0 0 0 2.8l.4.4-2.2 2.2M6.6 8.8 10.8 4.6" /></svg>
}
