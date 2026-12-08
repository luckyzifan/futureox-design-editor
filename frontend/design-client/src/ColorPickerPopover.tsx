import { usePropertyText } from './property-interface-messages'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ColorEditSession, type ColorDraft } from './color-edit-session'
import { PendingEditContext } from './pending-edit-context'
import { hasCanvasColorPicker, requestCanvasColor } from './canvas-color-picker'
import type { PaintColorTarget } from './property-preview'
import { paint, type Paint } from './model'
import { defaultMeshGradient, meshCssPreviewBackground } from './mesh-gradient'
import { validColor } from './color'
import {
  aaBoundary, collectFileColors, colorWithNotation, colorWithRgbChannel, contrastAgainst, documentPickerColor, formatCssColor, formatPickerColor,
  gamutMark, hsbToRgb, hueCss, inferChannelDepth, normalizePaintHex, notationReadout, pageBackgroundRgb, parseCssColorEntry, parsePickerColor, pickerCss,
  reencodeParsed, rgbToHsb, swatchPaint, type ChannelDepth, type ColorNotation,
} from './color-field'
import { eyedropperChord, rememberPaintChannel, type PaintChannel } from './eyedropper-target'
import { useInterfacePreferences } from './interface-preference'
import { executeDesignSystemOperation } from './automation/design-system'
import { variableVisibleForBinding } from './variable-editing'
import { VariablePicker } from './VariablePicker'

type KindChoice = Paint['kind'] | 'none'
type KindPatch = { color: string; opacity: number }

/** Transactional solid-paint entry point; ordinary controls must opt in with a
 * semantic target. A callback alone is never enough to claim document ownership. */
export function SolidFillColorInput({ target, value, label, opacity = false, kind, onKind, onVideo, channel = 'fill', buttonText }: {
  target: PaintColorTarget; value: string; label: string; opacity?: boolean
  kind?: Paint['kind']; onKind?: (kind: KindChoice, patch?: KindPatch) => void; channel?: PaintChannel
  buttonText?: string
  onVideo?: () => void
}) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext), trigger = useRef<HTMLButtonElement>(null)
  const [session, setSession] = useState<ColorEditSession | null>(null), [error, setError] = useState('')
  useEffect(() => () => { session?.dispose() }, [session])
  const open = () => {
    rememberPaintChannel(editor, channel)
    if (!editor) { setError('颜色编辑需要有效文档'); return }
    if (session?.active) return
    const next = ColorEditSession.open(editor, target)
    if (!next) { setError('请先结束当前操作；引用填充需先转为本地填充'); return }
    setError(''); setSession(next)
  }
  return <span className="color-input" data-property-preview-trigger>
    <button ref={trigger} type="button" className={opacity ? 'paint-opacity-trigger' : 'color-swatch-trigger'}
      aria-label={label} aria-haspopup="dialog" aria-expanded={!!session?.active}
      style={opacity ? undefined : { background: swatchPaint(value, editor?.state.doc.colorManagement?.documentSpace) ?? value }} onClick={open}>
      {buttonText ?? (opacity ? `${value}%` : <span className="sr-only">{label}</span>)}
    </button>
    {!opacity && <GamutBadge color={value} />}
    {error && <span role="alert">{tr(error)}</span>}
    {session && <ColorPickerPopover session={session} trigger={trigger} focusOpacity={opacity} kind={kind} onKind={onKind}
      onVideo={onVideo} fillTarget={target} onClose={() => setSession(null)} />}
  </span>
}

export function paintSummarySwatch(paintValue: Paint | undefined, color: string, documentSpace?: string): string {
  const kind = paintValue?.kind
  if (!kind || kind === 'solid') return swatchPaint(color, documentSpace) ?? color
  if (kind === 'image') {
    if (paintValue?.image) return `url("${paintValue.image}") center / cover no-repeat`
    return 'repeating-conic-gradient(#d1d5db 0% 25%, #ffffff 0% 50%) 0 / 8px 8px'
  }
  if (kind === 'mesh') return meshCssPreviewBackground(paintValue?.mesh ?? defaultMeshGradient())
  const stops = paintValue?.stops?.length
    ? paintValue.stops.map(s => `${s.color} ${Math.round(s.offset * 1000) / 10}%`).join(', ')
    : `${color} 0%, #ffffff 100%`
  if (kind === 'radial' || kind === 'diamond') return `radial-gradient(circle, ${stops})`
  if (kind === 'angular') return `conic-gradient(from ${paintValue?.angle ?? 0}deg, ${stops})`
  return `linear-gradient(${paintValue?.angle ?? 90}deg, ${stops})`
}

export function paintSummaryLabel(kind: Paint['kind'] | undefined, isVideo: boolean | undefined, hex: string, tr: (source: string) => string): string {
  if (isVideo) return tr('视频')
  if (!kind || kind === 'solid') return hex
  return tr(kindLabel[kind])
}

/** Stroke and other paints have no preview lease. The same popover commits once. */
export function LoosePaintColor({ label, color, opacity, hex, kind, paint: paintValue, onChange, onKind, onVideo, isVideo, imageControls, channel = 'stroke' }: {
  label: string; color: string; opacity: number; hex: string; kind?: Paint['kind']; paint?: Paint
  onChange: (patch: { color: string; opacity: number }) => void
  onKind?: (kind: KindChoice, patch?: KindPatch) => void; channel?: PaintChannel
  onVideo?: () => void; isVideo?: boolean
  imageControls?: ReactNode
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
  const isSolid = !kind || kind === 'solid'
  const summarySwatch = paintSummarySwatch(paintValue, color, editor?.state.doc.colorManagement?.documentSpace)
  const summaryText = paintSummaryLabel(kind, isVideo, hex, tr)
  return <>
    <button ref={swatch} type="button" className="color-swatch-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={!!open && !open.focusOpacity}
      data-paint-kind={isVideo ? 'video' : (kind ?? 'solid')}
      style={{ background: summarySwatch }} onClick={() => show(false)}><span className="sr-only">{label}</span></button>
    {isSolid && <GamutBadge color={color} />}
    <span className="paint-hex" title={isSolid ? color : summaryText}>{summaryText}</span>
    <button ref={alpha} type="button" className="paint-opacity-trigger" aria-label={tr('填充不透明度')} aria-haspopup="dialog" aria-expanded={!!open?.focusOpacity}
      onClick={() => show(true)}>{Math.round(opacity * 100)}%</button>
    {open && <MacColorDialog trigger={open.focusOpacity ? alpha : swatch} focusOpacity={open.focusOpacity} preview={false}
      color={draft.color} opacity={draft.opacity} valid={valid} error={error} kind={kind} isVideo={isVideo} imageControls={imageControls}
      onUpdate={patch => { setError(''); setDraft(value => ({ ...value, ...patch })) }}
      onComposition={() => {}}
      onCommit={() => {
        if (!valid) { setError('请输入有效颜色和 0–100 的填充不透明度'); return false }
        onChange({ color: draft.color, opacity: Number(draft.opacity) / 100 }); setOpen(null); return true
      }}
      onCancel={() => setOpen(null)}
      onSample={() => {
        if (!editor) return
        void requestCanvasColor(editor).then(result => {
          setDraft(value => ({ ...value, color: result.sRGBHex }))
          onChange({ color: result.sRGBHex, opacity: Number(opacityNow.current) / 100 })
        }).catch(reason => { if ((reason as Error).name !== 'AbortError') setError('画布取色失败，请重试') })
      }}
      onKind={kindName => { setOpen(null); onKind?.(kindName, { color: draft.color, opacity: Number(draft.opacity) / 100 }) }}
      onVideo={onVideo ? () => { setOpen(null); onVideo() } : undefined}
    />}
  </>
}

export function ColorPickerPopover({ session, trigger, focusOpacity = false, onClose, kind, onKind, onVideo, fillTarget }: {
  session: ColorEditSession; trigger: RefObject<HTMLButtonElement | null>; focusOpacity?: boolean; onClose: () => void
  kind?: Paint['kind']; onKind?: (kind: KindChoice, patch?: KindPatch) => void
  fillTarget?: PaintColorTarget
  onVideo?: () => void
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
  return <MacColorDialog trigger={trigger} focusOpacity={focusOpacity} preview
    color={draft.color} opacity={draft.opacity} valid={session.canCommit} error={session.error} kind={kind}
    bindingPath={bindingPath}
    onUpdate={patch => { session.update(patch); render(value => value + 1) }}
    onComposition={composing => session.setComposing(composing)}
    onCommit={() => session.commit()}
    onCancel={() => session.cancel()}
    onSample={() => void session.sample((signal, lease) => requestCanvasColor(session.editor, signal, lease))}
    onKind={onKind ? kindName => { if (!session.commit()) return; onKind(kindName) } : undefined}
    onVideo={onVideo ? () => { if (session.commit()) onVideo() } : undefined}
    onBindVariable={fillTarget ? bindVariable : undefined}
    onCreateStyle={fillTarget ? createStyle : undefined}
  />
}

/** Viewport-clamped color popover for legacy hex/color swatches (selection colors,
 * shadows, page background) so clicking a swatch inside the right inspector never
 * triggers an unpositioned native picker clipped by the right window edge. */
export function InlineColorDialog({ trigger, color, onCommit, onCancel, onSample }: {
  trigger: RefObject<HTMLElement | null>
  color: string
  onCommit: (nextColor: string) => void
  onCancel: () => void
  onSample: () => void
}) {
  const editor = useContext(PendingEditContext)
  const [draft, setDraft] = useState<ColorDraft>({ color, opacity: '100' })
  const [error, setError] = useState('')
  const managed = !!editor?.state.doc.colorManagement
  const valid = validColor(draft.color, managed)
  return <MacColorDialog trigger={trigger} focusOpacity={false} preview={false}
    color={draft.color} opacity={draft.opacity} valid={valid} error={error}
    onUpdate={patch => { setError(''); setDraft(value => ({ ...value, ...patch })) }}
    onComposition={() => {}}
    onCommit={() => {
      if (!valid) { setError('请输入有效颜色'); return false }
      onCommit(draft.color); return true
    }}
    onCancel={onCancel}
    onSample={() => { onCancel(); onSample() }}
  />
}

function MacColorDialog({ trigger, focusOpacity, preview, color: colorValue, opacity: opacityValue, valid, error, kind, bindingPath, onUpdate, onComposition, onCommit, onCancel, onSample, onKind, onVideo, isVideo, imageControls, onBindVariable, onCreateStyle }: {
  trigger: RefObject<HTMLElement | null>; focusOpacity: boolean; preview: boolean
  color: string; opacity: string; valid: boolean; error: string; kind?: Paint['kind']
  bindingPath?: string
  onUpdate: (patch: Partial<ColorDraft>) => void
  onComposition: (composing: boolean) => void
  onCommit: () => boolean
  onCancel: () => void
  onSample: () => void
  onKind?: (kind: KindChoice, patch?: KindPatch) => void
  onVideo?: () => void
  isVideo?: boolean
  imageControls?: ReactNode
  onBindVariable?: (variableId: string) => void
  onCreateStyle?: (name: string) => void
}) {
  const { tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const liveSolidFill = preview && kind === 'solid'
  const editor = useContext(PendingEditContext)
  const panel = useRef<HTMLDivElement>(null), color = useRef<HTMLInputElement>(null), opacity = useRef<HTMLInputElement>(null)
  const variableTrigger = useRef<HTMLButtonElement>(null)
  const styleNameField = useRef<HTMLInputElement>(null), styleTrigger = useRef<HTMLButtonElement>(null)
  const notationTrigger = useRef<HTMLButtonElement>(null), notationMenu = useRef<HTMLDivElement>(null)
  const [notation, setNotation] = useState<ColorNotation>('HEX')
  const [tab, setTab] = useState<'custom' | 'libraries'>('custom')
  const [variablesOpen, setVariablesOpen] = useState(false)
  const [styleName, setStyleName] = useState<string | null>(null)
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
      const width = Math.min(252, Math.max(0, window.innerWidth - 16)), height = box?.height || 520
      setPosition({ left: Math.max(8, Math.min((rect?.left ?? 8) - width - 8, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(rect?.top ?? 8, window.innerHeight - height - 8)) })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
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
      if (preview && editor && hasCanvasColorPicker(editor) && target?.closest('[data-testid="canvas"]')) return
      if (!onCommit()) {
        event.preventDefault(); event.stopImmediatePropagation()
        ;(valid ? color : opacity).current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [editor, preview, valid, onCommit])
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
  const fileColors = tab === 'libraries' && editor ? collectFileColors(editor.state.doc, editor.state.page) : { styles: [], colors: [] }
  const system = editor?.state.doc.designSystem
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
        event.preventDefault(); event.stopPropagation(); onCancel(); return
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
    }}>
    <button type="button" className="property-color-close" aria-label={tr(liveSolidFill ? '关闭颜色编辑' : '取消颜色编辑')}
      onClick={() => { if (liveSolidFill) onCommit(); else onCancel() }}>×</button>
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
      {kind === 'image' && imageControls}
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
        <button type="button" className="property-color-dropper" aria-label={tr('从画布取色')} onClick={() => onSample()}>{dropperIcon()}</button>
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
          <option value="8">8-bit</option>
          <option value="16">16-bit</option>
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
    </>}
    {error && <p role="alert">{tr(error)}</p>}
    {!liveSolidFill && <div className="property-color-actions">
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
