import { rasterUri } from './raster-assets'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { applySharedStyleInDraft } from './shared-style-apply'
import { blendModeLabel, usePropertyText } from './property-interface-messages'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Trash2 } from 'lucide-react'
import { AngleDial } from './AngleDial'
import { ColorEditSession, type ColorDraft } from './color-edit-session'
import type { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { subscribePendingEdits } from './pending-edits'
import { cancelCanvasColorPicker, hasCanvasColorPicker, requestCanvasColor, requestScreenColor, sampledColorValue, supportsScreenEyeDropper } from './canvas-color-picker'
import { recentColorsStore, useRecentColors } from './recent-colors'
import type { PaintColorTarget } from './property-preview'
import { MAX_GRADIENT_STOPS, paint, type Blend, type DesignDocument, type Matrix, type Paint } from './model'
import { clearWholeTextRunColor } from './text'
import { clearBindingOverride } from './components'
import { defaultMeshGradient, meshCssPreviewBackground } from './mesh-gradient'
import { validColor } from './color'
import {
  collectFileColors, colorWithNotation, colorWithRgbChannel, commitPaintReadout, paintReadout, contrastBoundary, documentPickerColor, downgradeColorForDocument, effectiveContrastBackgroundRgb, fixContrastColor, formatCssColor, formatHex, formatPickerColor,
  gamutMark, hsbToRgb, hueCss, inferChannelDepth, notationReadout, pageBackgroundRgb, parseColorInput, parseCssColorEntry, parsePickerColor, pickerCss,
  measureContrast, pickerOpacityPercent, reencodeParsed, rgbToHsb, swatchPaint, withPickerOpacity, type ChannelDepth, type ColorNotation, type ContrastCategory, type ContrastLevel, type ContrastStandard, type PickerSpace,
} from './color-field'
import { paperDocument, useSketchAppearance } from './sketch-appearance'
import { eyedropperChord, rememberGradientStop, rememberPaintChannel, type PaintChannel } from './eyedropper-target'
import { useInterfacePreferences } from './interface-preference'
import { executeDesignSystemOperation } from './automation/design-system'
import { variableVisibleForBinding } from './variable-editing'
import { VariablePicker } from './VariablePicker'
import { AppSelect } from './AppSelect'
import { useBodyOverlayPresence } from './workspace-body-state'
import { useSketchStyleOptions } from './StylePropertyRow'
import { gradientStopColor, rotateGradientPaint, setGradientAngle, sketchGradientStopOffset } from './canvas-material-handles'
import { applyGradientInterpolation, applyGradientStops, flipGradientStops, gradientCssInterpolation, gradientInterpolationMode, type GradientInterpolationMode } from './gradient-paint-editing'
import { GradientPresetStrip } from './GradientPresetStrip'
import { applyGradientPreset, rememberGradientInterpolation } from './gradient-presets'
import { gradientCanvasEdit, selectGradientCanvasStop, subscribeGradientCanvasEdit } from './gradient-canvas-edit'
import { desktopBridge } from './desktop'
import { bodyPortalScale, menuPlacementScale } from './menu-placement-scale'
import { createSketchSwatch, syncSketchSwatchTables } from './sketch-swatch'
import { bitmapEditSnapshot, subscribeBitmapEdit } from './bitmap-pixel-edit'
import { useFloatingPanelOffset } from './floating-panel-position'
import { releaseFocusToCanvas } from './modal-keyboard'
import { requestOpenAssetInView } from './sketch-text-style'
import { ActionContextMenu } from './ActionContextMenu'
import { assetLink, editLibrary } from './sketch-library-links'
import { rememberColorVariableForNode, rememberLastColorVariable } from './last-color-variable'
import { colorCopyValueFormats, formatColorCopyValue, readLastColorCopyFormat, rememberColorCopyFormat, writeClipboardText, type ColorCopyValueFormat } from './color-copy-value'
import { useColorVariableBinding, type ColorVariableBindingTarget } from './color-variable-binding'

function libraryVariableReadOnly(variableId: string | undefined) {
  return !!variableId && variableId.includes('/')
}

type FloatingColorPanelEntry = { owner: symbol; session: ColorEditSession; element: ReactNode }
type FloatingColorPanelHostValue = { set: (entry: FloatingColorPanelEntry | null, owner: symbol) => void }
export const FloatingColorPanelHostContext = createContext<FloatingColorPanelHostValue | null>(null)

/** Panels over Popovers: the Sketch color panel mounts above the inspector so
 * moving the selection does not unmount an active preview. Closing the panel
 * or unmounting the host settles the editor lease. */
export function FloatingColorPanelHost({ editor, children }: { editor: Editor; children: ReactNode }) {
  const [entry, setEntry] = useState<FloatingColorPanelEntry | null>(null)
  const set = useCallback((next: FloatingColorPanelEntry | null, owner: symbol) => {
    setEntry(current => next ? next : current?.owner === owner ? null : current)
  }, [])
  const value = useMemo(() => ({ set }), [set])
  useEffect(() => () => {
    setEntry(current => {
      current?.session.cancel()
      return null
    })
  }, [])
  return <FloatingColorPanelHostContext.Provider value={value}>
    {children}
    {entry && <PendingEditContext.Provider value={editor}>{entry.element}</PendingEditContext.Provider>}
  </FloatingColorPanelHostContext.Provider>
}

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

/** Gradient swatch CSS aligned to the kernel angle convention (`0° = +X` left-to-right,
 * angular starting at 3 o'clock `+X`). CSS linear/conic start 90° counter-clockwise (`-Y`),
 * so add `+90deg` to match the canvas rendering. */
export function gradientPreview(source: { kind?: string; angle?: number; transform?: Matrix; stops?: readonly { offset: number; color: string }[]; colorInterpolation?: Paint['colorInterpolation'] }) {
  const authored = source.stops ?? []
  const stops = authored.every((stop, index) => index === 0 || authored[index - 1].offset <= stop.offset)
    ? authored : [...authored].sort((a, b) => a.offset - b.offset)
  const list = stops.length ? stops.map(stop => `${stop.color} ${Math.round(stop.offset * 1000) / 10}%`).join(',') : '#d9d9d9,#ffffff'
  const interpolation = gradientCssInterpolation(source.colorInterpolation)
  if (source.kind === 'radial' || source.kind === 'diamond') return `radial-gradient(circle${interpolation},${list})`
  const baseAngle = source.kind === 'linear' && source.transform && Math.hypot(source.transform[0], source.transform[1]) > 1e-6
    ? Math.round((Math.atan2(source.transform[1], source.transform[0]) * 180 / Math.PI) * 100) / 100
    : (source.angle ?? 0)
  const cssAngle = Math.round(((baseAngle + 90) % 360 + 360) % 360 * 100) / 100
  if (source.kind === 'angular') return `conic-gradient(from ${cssAngle}deg${interpolation},${list})`
  return `linear-gradient(${cssAngle}deg${interpolation},${list})`
}

/** Right edge sits one gap left of the inspector. Without a real right-hand inspector, keep the trigger anchor.
 * All coordinates and the optional `width` are visual viewport pixels; callers under the body-portal scale
 * pass the scaled panel width so the dock and clamp reserve its rendered size (#4725). */
export function placeColorPopover(input: {
  triggerLeft: number
  triggerTop: number
  panelHeight: number
  viewportWidth: number
  viewportHeight: number
  inspectorLeft?: number
  bottomClearance?: number
  width?: number
}) {
  const gap = 8
  const width = input.width ?? Math.min(252, Math.max(0, input.viewportWidth - 16))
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
  'normal', 'darken', 'multiply', 'linear-burn', 'color-burn', 'plus-darker',
  'lighten', 'screen', 'linear-dodge', 'color-dodge', 'plus-lighter',
  'overlay', 'soft-light', 'hard-light',
  'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity',
]

function targetPaintInDraft(draft: DesignDocument, target: PaintColorTarget): Paint | undefined {
  const node = draft.nodes[target.nodeId]
  if (!node) return undefined
  return target.kind === 'solid-fill' ? node.fills[target.fillIndex] : node.strokes[target.strokeIndex]?.paint
}

function paintByIdInDraft(draft: DesignDocument, selection: readonly string[], paintId: string): { node: DesignDocument['nodes'][string]; paint: Paint; isFill: boolean } | undefined {
  for (const id of selection) {
    const node = draft.nodes[id]
    if (!node) continue
    const fill = node.fills.find(item => item.id === paintId)
    if (fill) return { node, paint: fill, isFill: true }
    const stroke = node.strokes.find(item => item.paint.id === paintId)
    if (stroke) return { node, paint: stroke.paint, isFill: false }
  }
  return undefined
}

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
  const { tr } = usePropertyText(), { uiMode } = useInterfacePreferences()
  const editor = useContext(PendingEditContext), trigger = useRef<HTMLButtonElement>(null)
  const [initialTab, setInitialTab] = useState<'custom' | 'libraries'>('custom')
  const floatingHost = useContext(FloatingColorPanelHostContext)
  const hostOwner = useRef<symbol | null>(null)
  if (!hostOwner.current) hostOwner.current = Symbol('floating-color-panel')
  const [session, setSession] = useState<ColorEditSession | null>(null), [error, setError] = useState('')
  const [errorAnchor, setErrorAnchor] = useState<{ left: number; top: number; maxWidth: number } | null>(null)
  const [boundDraft, setBoundDraftState] = useState<ColorDraft | null>(null)
  const boundDraftRef = useRef<ColorDraft | null>(null)
  const boundBaseline = useRef<ColorDraft | null>(null)
  const setBoundDraft = (next: ColorDraft | null | ((cur: ColorDraft | null) => ColorDraft | null)) => {
    const resolved = typeof next === 'function' ? next(boundDraftRef.current) : next
    boundDraftRef.current = resolved
    setBoundDraftState(resolved)
  }
  const closeSession = () => {
    setSession(null)
    if (floatingHost && hostOwner.current) floatingHost.set(null, hostOwner.current)
  }
  useEffect(() => () => {
    if (!floatingHost) session?.dispose()
  }, [session, floatingHost])
  const clearError = () => { setError(''); setErrorAnchor(null) }
  const showError = (message: string) => {
    if (!message) { clearError(); return }
    setError(message)
    const rect = trigger.current?.getBoundingClientRect()
    if (!rect) { setErrorAnchor(null); return }
    const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
    const maxWidth = Math.min(232, Math.max(120, viewportWidth - 16))
    setErrorAnchor({
      left: Math.max(8, Math.min(rect.left, viewportWidth - maxWidth - 8)),
      top: Math.max(8, Math.min(rect.bottom + 4, viewportHeight - 64)),
      maxWidth,
    })
  }
  // A blocked color edit (for example an uncommitted invalid opacity draft)
  // clears as soon as the pending edit ends, the editor changes, focus leaves,
  // or Escape is pressed. The alert floats above the row with wrapping text so
  // it never clips inside the narrow Fill/Stroke color slot (#4745).
  useEffect(() => {
    if (!error) return
    const clear = () => { setError(''); setErrorAnchor(null) }
    const unsubscribePending = editor ? subscribePendingEdits(editor, clear) : undefined
    const initial = editor ? {
      doc: editor.state.doc, version: editor.state.version, page: editor.state.page,
      selection: JSON.stringify(editor.state.selection), busy: editor.state.busy,
      active: editor.interactionActive, session: editor.sessionGeneration,
    } : undefined
    const unsubscribeEditor = editor ? editor.subscribe(() => {
      const state = editor.state
      if (!initial || state.doc !== initial.doc || state.version !== initial.version || state.page !== initial.page ||
          state.busy !== initial.busy || editor.interactionActive !== initial.active ||
          editor.sessionGeneration !== initial.session || JSON.stringify(state.selection) !== initial.selection) clear()
    }) : undefined
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') clear() }
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target)) clear()
    }
    const onViewportChange = () => clear()
    window.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      unsubscribePending?.()
      unsubscribeEditor?.()
      window.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
    }
  }, [editor, error])
  // A Figma shared paint style owns the color while it stays linked. Keep the
  // swatch readable but state the route instead of reporting a broken action.
  const styleBound = uiMode === 'figma' && !!editor?.state.doc.nodes[target.nodeId]?.styleRefs?.[
    target.kind === 'solid-fill' ? 'fills' : 'strokes']
  const boundCopy = target.kind === 'solid-fill'
    ? '此填充由共享样式控制；点击样式名称更换，或解除样式后编辑颜色'
    : '此描边由共享样式控制；点击样式名称更换，或解除样式后编辑颜色'
  const bindingPath = target.kind === 'solid-fill' ? `fills.${target.fillIndex}.color` : `strokes.${target.strokeIndex}.paint.color`
  const boundVariableId = editor?.state.doc.nodes[target.nodeId]?.bindings?.[bindingPath]
  const boundVariable = boundVariableId ? editor?.state.doc.designSystem?.variables[boundVariableId] : undefined
  const boundVariableReadOnly = libraryVariableReadOnly(boundVariableId)
  const bindBoundVariable = (variableId: string) => {
    if (!editor) return
    if (uiMode === 'sketch') rememberColorVariableForNode(editor.state.doc, target.nodeId, variableId)
    const nodeId = target.nodeId
    const result = editor.change('切换颜色变量', document => {
      if (!document.nodes[nodeId]) return
      executeDesignSystemOperation(document, 'variable.bind', { nodeId, path: bindingPath, variableId }, {
        pageId: editor.state.page,
        selection: editor.state.selection,
      })
    })
    if (result.status === 'rejected') {
      setError(result.message)
      return
    }
    setBoundDraft(null)
  }
  const open = () => {
    rememberPaintChannel(editor, channel)
    if (!editor) { showError('颜色编辑需要有效文档'); return }
    if (session?.active) { setSession(null); return }
    if (boundDraft) { setBoundDraft(null); return }
    if (styleBound) { showError(boundCopy); return }
    const next = ColorEditSession.open(editor, target)
    if (next) { clearError(); setSession(next); return }
    if (boundVariableId && boundVariable && !editor.state.busy && !editor.interactionActive) {
      const sourceNode = editor.authoredDocument.nodes[target.nodeId] ?? editor.state.doc.nodes[target.nodeId]
      const sourcePaint = target.kind === 'solid-fill' ? sourceNode?.fills[target.fillIndex] : sourceNode?.strokes[target.strokeIndex]?.paint
      clearError()
      const initial = { color: sourcePaint?.color ?? value, opacity: String((sourcePaint?.opacity ?? 1) * 100) }
      boundBaseline.current = initial
      setBoundDraft(initial)
      return
    }
    showError('请先结束当前操作；引用填充需先转为本地填充')
  }
  const managed = !!editor?.state.doc.colorManagement
  const boundValid = !!boundDraft && validColor(boundDraft.color, managed) && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(boundDraft.opacity.trim()) && Number(boundDraft.opacity) >= 0 && Number(boundDraft.opacity) <= 100
  const sessionPanel = session ? <ColorPickerPopover session={session} trigger={trigger} focusOpacity={opacity} kind={kind} onKind={onKind}
      initialTab={initialTab}
      onVideo={onVideo} fillTarget={target} blend={blend} onBlend={onBlend} onClose={closeSession} /> : null
  useLayoutEffect(() => {
    if (!floatingHost || !session || !sessionPanel || !hostOwner.current) return
    floatingHost.set({ owner: hostOwner.current, session, element: sessionPanel }, hostOwner.current)
  }, [floatingHost, session, kind, initialTab])
  return <>
  <span className="color-input" data-property-preview-trigger>
    <button ref={trigger} type="button" className={opacity ? 'paint-opacity-trigger' : 'color-swatch-trigger'}
      aria-label={label} aria-haspopup="dialog" aria-expanded={!!session?.active || !!boundDraft}
      aria-description={error ? tr(error) : styleBound ? tr(boundCopy) : undefined}
      title={error ? tr(error) : styleBound ? tr(boundCopy) : undefined}
      data-style-bound={styleBound ? 'true' : undefined}
      style={opacity ? undefined : { background: swatchPaint(value, editor?.state.doc.colorManagement?.documentSpace) ?? value }}
      onBlur={() => { if (error) clearError() }}
      onClick={event => {
        setInitialTab(event.altKey ? 'libraries' : 'custom')
        open()
      }}>
      {buttonText ?? (opacity ? `${value}%` : <span className="sr-only">{label}</span>)}
    </button>
    {!opacity && <GamutBadge color={value} />}
    {!floatingHost && sessionPanel}
    {!session && boundDraft && editor && boundVariableId && <MacColorDialog
      trigger={trigger} focusOpacity={opacity} preview={false} initialTab={initialTab}
      color={boundDraft.color} opacity={boundDraft.opacity} valid={boundValid} error={error} kind={kind}
      targetNodeId={target.nodeId}
      targetFillIndex={target.kind === 'solid-fill' ? target.fillIndex : undefined}
      bindingPath={bindingPath} bindingKind={editor.state.doc.nodes[target.nodeId]?.kind}
      boundVariableId={boundVariableId} variableReadOnly={boundVariableReadOnly}
      onBindVariable={boundVariable ? bindBoundVariable : undefined}
      onKind={onKind ? kindName => {
        const current = boundDraft
        if (!current) return
        const keepOpen = isEditableGradient(kindName) || kindName === 'mesh'
        setBoundDraft(null)
        onKind(kindName, {
          color: current.color,
          opacity: Number(current.opacity) / 100,
          ...(keepOpen ? { keepOpen: true } : {}),
        })
      } : undefined}
      onVideo={onVideo ? () => { setBoundDraft(null); onVideo() } : undefined}
      blend={blend} onBlend={onBlend}
      onBlendHover={hovered => {
        if (!hovered) { editor.clearTransientPreview(); return }
        editor.setTransientPreview(draft => {
          const p = targetPaintInDraft(draft, target)
          if (p) p.blend = hovered
        })
      }}
      onPreviewSwatch={hovered => {
        if (!hovered) { editor.clearTransientPreview(); return }
        editor.setTransientPreview(draft => {
          const p = targetPaintInDraft(draft, target)
          if (p) {
            p.color = hovered
            if (target.kind === 'solid-fill' && draft.nodes[target.nodeId]) clearWholeTextRunColor(draft.nodes[target.nodeId])
          }
        })
      }}
      onUpdate={patch => { setError(''); setBoundDraft(cur => cur ? { ...cur, ...patch } : cur) }}
      onComposition={() => {}}
      onCommit={patch => {
        const current = boundDraftRef.current ? { ...boundDraftRef.current, ...patch } : null
        const currentValid = !!current && validColor(current.color, managed) && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(current.opacity.trim()) && Number(current.opacity) >= 0 && Number(current.opacity) <= 100
        if (!current || !currentValid) { setError('请输入有效颜色和 0–100 的填充不透明度'); return false }
        const nextColor = current.color, nextOpacity = Number(current.opacity) / 100
        const baseline = boundBaseline.current
        const colorChanged = !baseline || nextColor !== baseline.color
        if (!colorChanged) {
          if (Math.abs(nextOpacity - Number(baseline.opacity) / 100) > 1e-6) {
            editor.change('修改颜色不透明度', document => {
              const node = document.nodes[target.nodeId]
              const p = target.kind === 'solid-fill' ? node?.fills[target.fillIndex] : node?.strokes[target.strokeIndex]?.paint
              if (p) p.opacity = nextOpacity
            })
          }
          setBoundDraft(null)
          return true
        }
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
        const result = editor.change('解绑颜色变量', document => {
          executeDesignSystemOperation(document, 'variable.unbind', { nodeId: target.nodeId, path: bindingPath }, { pageId: editor.state.page, selection: editor.state.selection })
        })
        if (result.status === 'rejected') {
          setError(result.message)
          return
        }
        setBoundDraft(null)
      }}
      onUpdateVariable={() => {
        if (boundVariableReadOnly || !boundValid) return
        const doc = editor.state.doc
        const system = doc.designSystem
        const variable = system?.variables[boundVariableId]
        const collection = variable ? system?.collections[variable.collection] : undefined
        const activeMode = variable
          ? effectiveVariableModesForNode(doc, target.nodeId)[variable.collection] : undefined
        const mode = activeMode ?? collection?.defaultMode ?? (variable ? Object.keys(variable.values)[0] : undefined)
        if (!mode) return
        const nextColor = boundDraft.color
        const nextOpacity = Number(boundDraft.opacity) / 100
        recentColorsStore.record(nextColor)
        let changed = false
        editor.change('更新颜色变量值', document => {
          if (boundVariableId.includes('/')) {
            changed = false
            return
          }
          const v = document.designSystem?.variables[boundVariableId]
          if (v) {
            v.values[mode] = nextColor
            changed = true
          }
          const node = document.nodes[target.nodeId]
          const p = target.kind === 'solid-fill' ? node?.fills[target.fillIndex] : node?.strokes[target.strokeIndex]?.paint
          if (p && Number.isFinite(nextOpacity)) p.opacity = Math.max(0, Math.min(1, nextOpacity))
        })
        if (changed) {
          boundBaseline.current = { color: boundDraft.color, opacity: boundDraft.opacity }
          setBoundDraft(null)
        }
      }}
      onRenameVariable={nextName => {
        const trimmed = nextName.trim()
        if (boundVariableReadOnly || !trimmed) return
        editor.change('重命名颜色变量', document => {
          if (boundVariableId.includes('/')) return
          const v = document.designSystem?.variables[boundVariableId]
          if (v) { v.name = trimmed; syncSketchSwatchTables(document) }
        })
      }}
    />}
  </span>
  {error && typeof document !== 'undefined' && createPortal(
    <span className="color-input-alert" role="alert" title={tr(error)}
      style={errorAnchor ? { left: `${errorAnchor.left}px`, top: `${errorAnchor.top}px`, maxWidth: `${errorAnchor.maxWidth}px` } : undefined}>
      {tr(error)}
    </span>, document.body)}
  </>
}

export function paintSummarySwatch(paintValue: Paint | undefined, color: string, documentSpace?: string): string {
  const kind = paintValue?.kind
  if (!kind || kind === 'solid') return swatchPaint(color, documentSpace) ?? color
  if (kind === 'image') {
    if (paintValue?.image) return `url("${paintValue.image}") center / cover no-repeat`
    return 'repeating-conic-gradient(#d1d5db 0% 25%, #ffffff 0% 50%) 0 / 8px 8px'
  }
  if (kind === 'pattern') {
    return 'repeating-conic-gradient(#6366f1 0% 25%, #e0e7ff 0% 50%) 0 / 6px 6px'
  }
  if (kind === 'mesh') return meshCssPreviewBackground(paintValue?.mesh ?? defaultMeshGradient())
  const stops = paintValue?.stops?.length
    ? paintValue.stops
    : [{ offset: 0, color }, { offset: 1, color: '#ffffff' }]
  return gradientPreview({ kind, angle: paintValue?.angle, transform: paintValue?.transform, stops, colorInterpolation: paintValue?.colorInterpolation })
}

export function paintSummaryLabel(kind: Paint['kind'] | undefined, isVideo: boolean | undefined, hex: string, tr: (source: string) => string): string {
  if (isVideo) return tr('视频')
  if (!kind || kind === 'solid') return hex
  return tr(kindLabel[kind])
}

/** Stroke and other paints have no preview lease. The same popover commits once. */
export function LoosePaintColor({ label, color, opacity, hex, kind, paint: paintValue, onChange, onKind, onVideo, isVideo, imageControls, leading, channel = 'stroke', blend, onBlend, openSignal }: {
  label: string; color: string; opacity: number; hex: string; kind?: Paint['kind']; paint?: Paint
  onChange: (patch: { color: string; opacity: number }) => void
  onKind?: (kind: KindChoice, patch?: KindPatch) => void; channel?: PaintChannel
  onVideo?: () => void; isVideo?: boolean
  imageControls?: ReactNode | ((close: () => void) => ReactNode)
  leading?: ReactNode
  blend?: Blend
  onBlend?: (blend: Blend) => void
  openSignal?: number
}) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext)
  const swatch = useRef<HTMLButtonElement>(null), alpha = useRef<HTMLButtonElement>(null)
  const [initialTab, setInitialTab] = useState<'custom' | 'libraries'>('custom')
  const [open, setOpen] = useState<null | { focusOpacity: boolean }>(() => (openSignal ? { focusOpacity: false } : null))
  const [draft, setDraftState] = useState<ColorDraft>({ color, opacity: String(opacity * 100) })
  const draftRef = useRef<ColorDraft>(draft)
  const setDraft = (next: ColorDraft | ((value: ColorDraft) => ColorDraft)) => {
    const resolved = typeof next === 'function' ? next(draftRef.current) : next
    draftRef.current = resolved
    setDraftState(resolved)
  }
  const [error, setError] = useState('')
  const opacityNow = useRef(draft.opacity)
  opacityNow.current = draft.opacity
  useEffect(() => {
    if (open) setDraft(value => ({ ...value, color }))
  }, [color, open])
  const show = (focusOpacity: boolean) => {
    rememberPaintChannel(editor, channel)
    setDraft({ color, opacity: String(opacity * 100) })
    setError(''); setOpen({ focusOpacity })
  }
  const lastOpenSignal = useRef(openSignal ?? 0)
  useEffect(() => {
    if (!openSignal || openSignal === lastOpenSignal.current) return
    lastOpenSignal.current = openSignal
    show(false)
  }, [openSignal])
  const managed = !!editor?.state.doc.colorManagement
  const opacityOk = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number(value) >= 0 && Number(value) <= 100
  const valid = validColor(draft.color, managed) && opacityOk(draft.opacity)
  const isSolid = !kind || kind === 'solid'
  const previewPaint = paintValue?.image && editor
    ? { ...paintValue, image: rasterUri(editor.state.doc, paintValue.image) } : paintValue
  const summarySwatch = paintSummarySwatch(previewPaint, color, editor?.state.doc.colorManagement?.documentSpace)
  const summaryText = paintSummaryLabel(kind, isVideo, hex, tr)
  return <>
    <button ref={swatch} type="button" className="color-swatch-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={!!open && !open.focusOpacity}
      data-paint-kind={isVideo ? 'video' : (kind ?? 'solid')}
      style={{ background: summarySwatch }} onClick={event => { setInitialTab(event.altKey ? 'libraries' : 'custom'); if (open && !open.focusOpacity) setOpen(null); else show(false) }}><span className="sr-only">{label}</span></button>
    {isSolid && <GamutBadge color={color} />}
    <span className="paint-hex" title={isSolid ? color : summaryText}>{summaryText}</span>
    <button ref={alpha} type="button" className="paint-opacity-trigger" aria-label={tr('填充不透明度')} aria-haspopup="dialog" aria-expanded={!!open?.focusOpacity}
      onClick={() => { if (open?.focusOpacity) setOpen(null); else show(true) }}>{Math.round(opacity * 100)}%</button>
    {open && <MacColorDialog trigger={open.focusOpacity ? alpha : swatch} focusOpacity={open.focusOpacity} preview={false} initialTab={initialTab}
      color={draft.color} opacity={draft.opacity} valid={valid} error={error} kind={kind} isVideo={isVideo}
      imageControls={typeof imageControls === 'function' ? imageControls(() => setOpen(null)) : imageControls}
      leading={leading} blend={blend} onBlend={onBlend}
      onBlendHover={editor && paintValue?.id ? (hovered => {
        if (!hovered) { editor.clearTransientPreview(); return }
        editor.setTransientPreview(docDraft => {
          const hit = paintByIdInDraft(docDraft, editor.state.selection, paintValue.id)
          if (hit) hit.paint.blend = hovered
        })
      }) : undefined}
      onPreviewSwatch={editor && paintValue?.id ? (hovered => {
        if (!hovered) { editor.clearTransientPreview(); return }
        editor.setTransientPreview(docDraft => {
          const hit = paintByIdInDraft(docDraft, editor.state.selection, paintValue.id)
          if (hit) {
            hit.paint.color = hovered
            if (hit.isFill) clearWholeTextRunColor(hit.node)
          }
        })
      }) : undefined}
      onUpdate={patch => { setError(''); setDraft(value => ({ ...value, ...patch })) }}
      onComposition={() => {}}
      onCommit={patch => {
        const current = { ...draftRef.current, ...patch }
        if (!validColor(current.color, managed) || !opacityOk(current.opacity)) {
          setError('请输入有效颜色和 0–100 的填充不透明度')
          return false
        }
        const nextOpacity = Number(current.opacity) / 100
        if (current.color !== color || Math.abs(nextOpacity - opacity) > 1e-6) {
          recentColorsStore.record(current.color)
          onChange({ color: current.color, opacity: nextOpacity })
        }
        setOpen(null)
        return true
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
        const keepOpen = isEditableGradient(kindName) || kindName === 'mesh'
        if (kindName !== 'mesh') setOpen(null)
        onKind?.(kindName, { color: draft.color, opacity: Number(draft.opacity) / 100, ...(keepOpen ? { keepOpen: true } : {}) })
      }}
      onVideo={onVideo ? () => { setOpen(null); onVideo() } : undefined}
    />}
  </>
}

export function ColorPickerPopover({ session, trigger, focusOpacity = false, onClose, kind, onKind, onVideo, fillTarget, blend, onBlend, initialTab }: {
  session: ColorEditSession; trigger: RefObject<HTMLButtonElement | null>; focusOpacity?: boolean; onClose: () => void
  initialTab?: 'custom' | 'libraries'
  kind?: Paint['kind']; onKind?: (kind: KindChoice, patch?: KindPatch) => void
  fillTarget?: PaintColorTarget
  onVideo?: () => void
  blend?: Blend
  onBlend?: (blend: Blend) => void
}) {
  const { uiMode } = useInterfacePreferences()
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
  const bindingKind = fillTarget ? session.editor.state.doc.nodes[fillTarget.nodeId]?.kind : undefined
  const bindVariable = (variableId: string) => {
    if (!fillTarget || !session.active || !session.canCommit) return
    if (uiMode === 'sketch') rememberColorVariableForNode(session.editor.state.doc, fillTarget.nodeId, variableId)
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
    const nextColor = session.draft.color
    const targetNode = doc.nodes[fillTarget.nodeId]
    const sourcePaint = fillTarget.kind === 'solid-fill'
      ? targetNode.fills[fillTarget.fillIndex]
      : targetNode.strokes[fillTarget.strokeIndex].paint
    const value = [{ ...paint(sourcePaint.color), opacity: sourcePaint.opacity }]
    const strokes = fillTarget.kind === 'solid-stroke'
      ? [JSON.parse(JSON.stringify(targetNode.strokes[fillTarget.strokeIndex])) as typeof targetNode.strokes[number]]
      : undefined
    const sketchMode = uiMode === 'sketch'
    if (!session.commit() || editor.sessionGeneration !== generation || editor.state.page !== page) return
    if (sketchMode) {
      editor.change('新建颜色变量', document => {
        const id = createSketchSwatch(document, name, nextColor)
        rememberLastColorVariable(id, nextColor)
        if (fillTarget && bindingPath) {
          const node = document.nodes[fillTarget.nodeId]
          if (node) {
            try {
              executeDesignSystemOperation(document, 'variable.bind', {
                nodeId: fillTarget.nodeId, path: bindingPath, variableId: id,
              }, { pageId: page, selection })
            } catch {
              node.bindings = { ...(node.bindings ?? {}), [bindingPath]: id }
            }
          }
        }
      })
      return
    }
    editor.change('新建本地颜色样式', document => {
      const created = executeDesignSystemOperation(document, 'style.create', {
        name,
        kind: 'paint',
        value,
        ...(strokes ? { strokes } : {}),
      }, { pageId: page, selection }).result as { id?: string }
      if (created?.id) {
        executeDesignSystemOperation(document, 'style.apply', {
          nodeId: fillTarget.nodeId,
          field: fillTarget.kind === 'solid-fill' ? 'fills' : 'strokes',
          styleId: created.id,
        }, { pageId: page, selection })
      }
    })
  }
  const gesture = useRef(false)
  const boundVariableId = fillTarget && bindingPath
    ? session.editor.state.doc.nodes[fillTarget.nodeId]?.bindings?.[bindingPath]
    : undefined
  const boundVariableReadOnly = libraryVariableReadOnly(boundVariableId)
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
    if (!fillTarget || !boundVariableId || !session.active || !session.canCommit || boundVariableReadOnly) return
    const editor = session.editor
    const nextColor = session.draft.color
    const doc = editor.state.doc
    const system = doc.designSystem
    const variable = system?.variables[boundVariableId]
    if (!variable) return
    const collection = system?.collections[variable.collection]
    const activeMode = effectiveVariableModesForNode(doc, fillTarget.nodeId)[variable.collection]
    const mode = activeMode ?? collection?.defaultMode ?? Object.keys(variable.values)[0]
    if (!mode) return
    session.cancel()
    editor.change('更新颜色变量值', document => {
      if (boundVariableId.includes('/')) return
      const target = document.designSystem?.variables[boundVariableId]
      if (target) target.values[mode] = nextColor
    })
  }
  const renameVariable = (nextName: string) => {
    const trimmed = nextName.trim()
    if (!fillTarget || !boundVariableId || !trimmed || !session.active || boundVariableReadOnly) return
    const editor = session.editor
    session.cancel()
    editor.change('重命名颜色变量', document => {
      if (boundVariableId.includes('/')) return
      const target = document.designSystem?.variables[boundVariableId]
      if (target) { target.name = trimmed; syncSketchSwatchTables(document) }
    })
  }
  const previewTargetBlend = (hovered: Blend | null) => {
    if (!fillTarget) return
    if (!hovered) { session.editor.clearTransientPreview(); return }
    session.editor.setTransientPreview(docDraft => {
      const p = targetPaintInDraft(docDraft, fillTarget)
      if (p) p.blend = hovered
    })
  }
  const previewTargetSwatch = (hovered: string | null) => {
    if (!fillTarget) return
    if (!hovered) { session.editor.clearTransientPreview(); return }
    session.editor.setTransientPreview(docDraft => {
      const p = targetPaintInDraft(docDraft, fillTarget)
      if (p) {
        p.color = hovered
        if (fillTarget.kind === 'solid-fill' && docDraft.nodes[fillTarget.nodeId]) {
          clearWholeTextRunColor(docDraft.nodes[fillTarget.nodeId])
        }
      }
    })
  }
  const previewTargetVariable = (variableId: string | null) => {
    if (!fillTarget || !bindingPath) return
    if (!variableId) { session.editor.clearTransientPreview(); return }
    session.editor.setTransientPreview(docDraft => {
      const targetNode = docDraft.nodes[fillTarget.nodeId]
      if (!targetNode || !docDraft.designSystem?.variables[variableId]) return
      targetNode.bindings = { ...targetNode.bindings, [bindingPath]: variableId }
      clearBindingOverride(docDraft, fillTarget.nodeId, bindingPath)
    })
  }
  return <MacColorDialog trigger={trigger} focusOpacity={focusOpacity} preview initialTab={initialTab}
    color={draft.color} opacity={draft.opacity} valid={session.canCommit} error={session.error} kind={kind}
    targetNodeId={fillTarget?.nodeId}
    targetFillIndex={fillTarget?.kind === 'solid-fill' ? fillTarget.fillIndex : undefined}
    bindingPath={bindingPath} bindingKind={bindingKind}
    boundVariableId={boundVariableId} variableReadOnly={boundVariableReadOnly}
    onDetachVariable={boundVariableId ? detachVariable : undefined}
    onUpdateVariable={boundVariableId ? updateVariableValue : undefined}
    onRenameVariable={boundVariableId ? renameVariable : undefined}
    blend={blend}
    onBlend={onBlend}
    onBlendHover={fillTarget ? previewTargetBlend : undefined}
    onPreviewSwatch={fillTarget ? previewTargetSwatch : undefined}
    onPreviewVariable={fillTarget && bindingPath ? previewTargetVariable : undefined}
    onUpdate={patch => { session.editor.clearTransientPreview(); session.update(patch); render(value => value + 1) }}
    onComposition={composing => session.setComposing(composing)}
    onCommit={() => session.commit()}
    onCancel={() => session.cancel()}
    onUndo={() => session.undo()}
    onRedo={() => session.redo()}
    onGestureStart={() => { gesture.current = true }}
    onGestureEnd={action => {
      if (!gesture.current) return
      gesture.current = false
      if (action === 'commit') session.checkpoint()
    }}
    onSample={() => void session.sample((signal, lease, callbacks) => requestCanvasColor(session.editor, signal, lease, callbacks))}
    onScreenSample={supportsScreenEyeDropper() ? () => void session.sample((signal) => requestScreenColor(signal)) : undefined}
    onKind={onKind ? kindName => {
      const keepOpen = isEditableGradient(kindName) || kindName === 'mesh'
      const draft = session.draft
      if (!session.commit()) return
      onKind(kindName, { color: draft.color, opacity: Number(draft.opacity) / 100, ...(keepOpen ? { keepOpen: true } : {}) })
    } : undefined}
    onVideo={onVideo ? () => { if (session.commit()) onVideo() } : undefined}
    onBindVariable={fillTarget ? bindVariable : undefined}
    onCreateStyle={fillTarget ? createStyle : undefined}
  />
}

/** Split a color string (including `color(<space> r g b / a)`) into an opaque base
 * color for editing and an opacity percentage string (`0`–`100`). */
export function splitColorAlpha(value: string): { color: string; opacity: string } {
  const trimmed = value.trim()
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const parts = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (parts.length === 6 && parts[4] === '/') {
      const alpha = Number(parts[5])
      if (Number.isFinite(alpha)) {
        const pct = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 10
        return { color: `color(${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]})`, opacity: String(pct) }
      }
    }
  }
  return { color: trimmed, opacity: '100' }
}

/** Combine an edited color string and opacity percentage (`0`–`100`) into a valid
 * CSS/kernel color string, encoding sub-100% alpha as `color(<space> r g b / a)`. */
export function combineColorAlpha(color: string, opacityText: string): string {
  const trimmed = color.trim()
  const rawOpacity = Number(opacityText)
  if (!Number.isFinite(rawOpacity)) return trimmed
  const alpha = Math.min(1, Math.max(0, rawOpacity / 100))
  const cleanAlpha = Number(alpha.toFixed(4))
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const parts = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (parts.length >= 4) {
      const base = `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}`
      return cleanAlpha >= 1 ? `color(${base})` : `color(${base} / ${cleanAlpha})`
    }
  }
  if (cleanAlpha >= 1) return trimmed
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    const r = Number((parseInt(trimmed.slice(1, 3), 16) / 255).toFixed(6))
    const g = Number((parseInt(trimmed.slice(3, 5), 16) / 255).toFixed(6))
    const b = Number((parseInt(trimmed.slice(5, 7), 16) / 255).toFixed(6))
    return `color(srgb ${r} ${g} ${b} / ${cleanAlpha})`
  }
  return trimmed
}

/** Viewport-clamped color popover for legacy hex/color swatches (selection colors,
 * shadows, page background, gradient stops) so clicking a swatch inside the right inspector never
 * triggers an unpositioned native picker clipped by the right window edge. */
export function InlineColorDialog({ trigger, color, opacity, opacityMixed = false, portalContainer, initialTab, variableBinding, onCommit, onCancel, onSample }: {
  initialTab?: 'custom' | 'libraries'
  trigger: RefObject<HTMLElement | null>
  color: string
  opacity?: number
  /** Multi-selection shared opacity differs: keep opacity separate and only
   * write it when the user enters a value; an untouched blank keeps each layer. */
  opacityMixed?: boolean
  portalContainer?: HTMLElement | null
  variableBinding?: ColorVariableBindingTarget
  onCommit: (nextColor: string, nextOpacity?: number) => void
  onCancel: () => void
  onSample: () => void
}) {
  const { tr } = usePropertyText()
  const editor = useContext(PendingEditContext)
  const binding = useColorVariableBinding(variableBinding ?? {})
  const activeEditor = binding.editor ?? editor
  const documentSpace = activeEditor?.state.doc.colorManagement?.documentSpace
  const hasOpacitySupport = opacityMixed || (opacity !== undefined && Number.isFinite(opacity))
  const numericOpacity = opacity !== undefined && Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1
  const initialOpacity = opacityMixed ? ''
    : hasOpacitySupport
      ? opacityDraft(numericOpacity)
      : pickerOpacityPercent(color, documentSpace)
  const baselineRef = useRef({ color, opacity: initialOpacity })
  const [draft, setDraftState] = useState<ColorDraft>(() => ({ color, opacity: initialOpacity }))
  const draftRef = useRef<ColorDraft>(draft)
  const setDraft = (next: ColorDraft | ((value: ColorDraft) => ColorDraft)) => {
    const resolved = typeof next === 'function' ? next(draftRef.current) : next
    draftRef.current = resolved
    setDraftState(resolved)
  }
  const [error, setError] = useState('')
  const managed = !!activeEditor?.state.doc.colorManagement
  const opacityOk = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number(value) >= 0 && Number(value) <= 100
  const opacityValid = opacityMixed && draft.opacity.trim() === '' ? true : opacityOk(draft.opacity)
  const valid = validColor(draft.color, managed) && opacityValid
  return <MacColorDialog trigger={trigger} focusOpacity={false} preview={false} initialTab={initialTab}
    portalContainer={portalContainer}
    color={draft.color} opacity={draft.opacity} opacityPlaceholder={opacityMixed ? tr('混合') : undefined}
    valid={valid} error={error}
    targetNodeId={variableBinding?.nodeId}
    bindingPath={binding.bindingPath}
    bindingKind={binding.node?.kind}
    boundVariableId={binding.boundVariableId}
    variableReadOnly={binding.variableReadOnly}
    onBindVariable={binding.canBind ? (variableId => {
      const res = binding.bindVariable(variableId)
      if (!res.ok) setError(res.error)
      else onCancel()
    }) : undefined}
    onDetachVariable={binding.boundVariableId ? (() => {
      const res = binding.detachVariable()
      if (!res.ok) setError(res.error)
      else onCancel()
    }) : undefined}
    onUpdateVariable={binding.boundVariableId ? (() => {
      if (!valid) return
      const res = binding.updateVariable(draftRef.current.color)
      if (!res.ok) setError(res.error)
      else onCancel()
    }) : undefined}
    onRenameVariable={binding.boundVariableId ? (nextName => {
      const res = binding.renameVariable(nextName)
      if (!res.ok) setError(res.error)
    }) : undefined}
    onCreateStyle={binding.canBind && binding.uiMode === 'sketch' ? (name => {
      const res = binding.createSketchVariable(name, draftRef.current.color)
      if (!res.ok) setError(res.error)
      else onCancel()
    }) : undefined}
    onUpdate={patch => { setError(''); setDraft(value => ({ ...value, ...patch })) }}
    onComposition={() => {}}
    onCommit={patch => {
      const current = { ...draftRef.current, ...patch }
      const currentOpacityValid = opacityMixed && current.opacity.trim() === '' ? true : opacityOk(current.opacity)
      if (!validColor(current.color, managed) || !currentOpacityValid) {
        setError('请输入有效颜色和 0–100 的不透明度')
        return false
      }
      if (binding.boundVariableId && current.color === baselineRef.current.color && current.opacity === baselineRef.current.opacity) {
        onCancel()
        return true
      }
      recentColorsStore.record(current.color)
      if (hasOpacitySupport) {
        const opaqueColor = withPickerOpacity(current.color, '100', documentSpace)
        if (opacityMixed && current.opacity.trim() === '') onCommit(opaqueColor)
        else onCommit(opaqueColor, Number(current.opacity) / 100)
      } else onCommit(withPickerOpacity(current.color, current.opacity, documentSpace))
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

export function MacColorDialog({ trigger, focusOpacity, preview, portalContainer, initialTab = 'custom', color: colorValue, opacity: opacityValue, opacityPlaceholder, valid, error, kind, targetNodeId, targetFillIndex, bindingPath, bindingKind: bindingNodeKind, boundVariableId, variableReadOnly = false, onDetachVariable, onUpdateVariable, onRenameVariable, blend, onBlend, onBlendHover, onPreviewSwatch, onPreviewVariable, onUpdate, onComposition, onCommit, onCancel, onUndo, onRedo, onSample, onScreenSample, onKind, onVideo, isVideo, imageControls, onBindVariable, onCreateStyle, leading, liveGradient = false, onGestureStart, onGestureEnd }: {
  trigger: RefObject<HTMLElement | null>; focusOpacity: boolean; preview: boolean
  initialTab?: 'custom' | 'libraries'
  portalContainer?: HTMLElement | null
  color: string; opacity: string; opacityPlaceholder?: string; valid: boolean; error: string; kind?: Paint['kind']
  targetNodeId?: string
  targetFillIndex?: number
  bindingPath?: string
  bindingKind?: import('./model').Kind
  boundVariableId?: string
  variableReadOnly?: boolean
  onDetachVariable?: () => void
  onUpdateVariable?: () => void
  onRenameVariable?: (name: string) => void
  blend?: Blend
  onBlend?: (blend: Blend) => void
  onBlendHover?: (blend: Blend | null) => void
  onPreviewSwatch?: (color: string | null) => void
  onPreviewVariable?: (variableId: string | null) => void
  onUpdate: (patch: Partial<ColorDraft>) => void
  onComposition: (composing: boolean) => void
  onCommit: (patch?: Partial<ColorDraft>) => boolean
  onCancel: () => void
  onUndo?: () => void
  onRedo?: () => void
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
  onGestureStart?: () => void | boolean
  onGestureEnd?: (action: 'commit' | 'cancel', pointerId?: number) => void
}) {
  const { tr, locale } = usePropertyText()
  const enDialog = locale === 'en'
  const { uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const { paper } = useSketchAppearance()
  useBodyOverlayPresence('colorPopoverOpen')
  const liveSolidFill = preview && kind === 'solid'
  const liveColor = liveSolidFill || liveGradient
  const editor = useContext(PendingEditContext)
  const panel = useRef<HTMLDivElement>(null), color = useRef<HTMLInputElement>(null), opacity = useRef<HTMLInputElement>(null)
  const returnFocusToCanvas = useRef(false)
  const hostPopover = (() => {
    const host = trigger.current?.closest?.('[popover]')
    return host instanceof HTMLElement ? host : null
  })()
  const topLayer = !portalContainer && !!hostPopover
  // A native [popover] lives in the HTML top layer above every z-index portal.
  // When this picker is launched from inside a top-layer popover (such as
  // GlassEffectPanel or SpatialEffectsPanel), promote the picker into the top
  // layer after its host so it always paints above the host (#6592).
  useLayoutEffect(() => {
    const node = panel.current
    if (!topLayer || !node) return
    try { node.showPopover?.() } catch (error) { void error }
    return () => {
      try {
        if (typeof node.matches === 'function' && node.matches(':popover-open')) node.hidePopover?.()
      } catch (error) { void error }
    }
  }, [topLayer])
  // Dismiss unrelated top-layer editor popovers so they never cover this picker.
  useEffect(() => {
    const anchor = trigger.current
    const host = anchor?.closest?.('[popover]') as HTMLElement | null | undefined
    host?.setAttribute('data-color-popover-host', '')
    for (const element of document.querySelectorAll<HTMLElement>('[popover]:popover-open')) {
      // Keep the settings popover that anchors this picker open so its trigger
      // keeps its layout rect for placement; it belongs to the same popover
      // chain and stays visible beneath the nested color picker (#4855).
      if (element === panel.current || panel.current?.contains(element) || (anchor && element.contains(anchor))) continue
      try { element.hidePopover() } catch (error) { void error }
    }
    return () => { host?.removeAttribute('data-color-popover-host') }
  }, [trigger])
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  useEffect(() => {
    const insideBitmapEdit = () => !!trigger.current?.closest?.('.bitmap-edit-overlay')
    let hadSession = !!bitmapEditSnapshot()
    return subscribeBitmapEdit(() => {
      const hasSession = !!bitmapEditSnapshot()
      if (hasSession && !hadSession && !insideBitmapEdit()) onCancelRef.current()
      hadSession = hasSession
    })
  }, [trigger])
  const variableTrigger = useRef<HTMLButtonElement>(null)
  const styleNameField = useRef<HTMLInputElement>(null), styleTrigger = useRef<HTMLButtonElement>(null)
  const notationTrigger = useRef<HTMLButtonElement>(null), notationMenu = useRef<HTMLDivElement>(null)
  const [notation, setNotation] = useState<ColorNotation>('HEX')
  const [contrastEnabled, setContrastEnabled] = useState(() => !isEditableGradient(kind))
  const [contrastStandard, setContrastStandard] = useState<ContrastStandard>('wcag')
  const [contrastLevel, setContrastLevel] = useState<ContrastLevel>('AA')
  const [contrastCategory, setContrastCategory] = useState<ContrastCategory>('normal')
  const [tab, setTab] = useState<'custom' | 'libraries'>(initialTab)
  const [variablesOpen, setVariablesOpen] = useState(false)
  const [variableQuery, setVariableQuery] = useState('')
  const [variableView, setVariableView] = useState<'list' | 'grid'>('list')
  const [activeVariable, setActiveVariable] = useState(0)
  const [variableMenu, setVariableMenu] = useState<{ x: number; y: number; id: string; name: string } | null>(null)
  const [colorContextMenu, setColorContextMenu] = useState<{ x: number; y: number } | null>(null)
  const [copyStatus, setCopyStatus] = useState('')
  const variableSearchRef = useRef<HTMLInputElement>(null)
  const variableListRef = useRef<HTMLDivElement>(null)
  const [styleName, setStyleName] = useState<string | null>(null)
  const [renamingVariable, setRenamingVariable] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const clearTransientHover = () => {
    onPreviewSwatch?.(null)
    onPreviewVariable?.(null)
    onBlendHover?.(null)
  }
  useEffect(() => () => {
    onPreviewSwatch?.(null)
    onPreviewVariable?.(null)
    onBlendHover?.(null)
  }, [])
  useEffect(() => {
    if (!variablesOpen) onPreviewVariable?.(null)
  }, [variablesOpen])
  useEffect(() => {
    if (!menu) return
    const timer = setTimeout(() => {
      panel.current?.querySelector<HTMLElement>('.property-color-menu button:not(:disabled)')?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [menu])
  const [displayMode, setDisplayMode] = useState<'native' | 'hex'>('native')
  const [cssDraft, setCssDraftState] = useState<string | null>(null)
  const [hexDraft, setHexDraftState] = useState<string | null>(null)
  const cssDraftRef = useRef<string | null>(null)
  const hexDraftRef = useRef<string | null>(null)
  const setCssDraft = (next: string | null) => {
    cssDraftRef.current = next
    setCssDraftState(next)
  }
  const setHexDraft = (next: string | null) => {
    hexDraftRef.current = next
    setHexDraftState(next)
  }
  const lastColor = useRef(colorValue)
  useEffect(() => {
    if (lastColor.current === colorValue) return
    lastColor.current = colorValue
    // Keep what the user is typing; adopt externally changed colors.
    if (document.activeElement !== color.current) setHexDraft(null)
  }, [colorValue])
  const [depth, setDepth] = useState<ChannelDepth>(() => { const parsed = parsePickerColor(colorValue); return parsed?.editable ? inferChannelDepth(parsed.rgb) : 8 })
  const [clipped, setClipped] = useState(false)
  const [heldHue, setHeldHue] = useState(() => { const parsed = parsePickerColor(colorValue); return parsed ? rgbToHsb(parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255).h : 0 })
  const lastValidOpacity = useRef((() => {
    const trimmed = opacityValue.trim()
    return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed) && Number(trimmed) >= 0 && Number(trimmed) <= 100 ? Number(trimmed) : 100
  })())
  if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(opacityValue.trim()) && Number(opacityValue) >= 0 && Number(opacityValue) <= 100) {
    lastValidOpacity.current = Number(opacityValue)
  }
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight?: number }>({ left: 8, top: 8 })
  const panelDrag = useFloatingPanelOffset('futureox.sketch.floating.color-panel', position)
  const composing = useRef(false)
  const drag = useRef<{ pointerId: number; color: string; opacity: string; target?: HTMLElement; initialRangeValue?: string } | null>(null)
  const cancelledRange = useRef<{ pointerId: number; target: HTMLInputElement; value: string } | null>(null)
  const activeGesture = useRef<number | null>(null)
  const draft = { color: colorValue, opacity: opacityValue }
  const documentSpace = editor?.state.doc.colorManagement?.documentSpace
  const managedDocument = !!editor?.state.doc.colorManagement
  const p3GamutAllowed = documentSpace === 'display-p3'
  const parsed = documentPickerColor(draft.color, documentSpace)
  const editable = !!parsed?.editable
  const eightBitSrgb = !!parsed && parsed.space === 'srgb' && depth === 8 && (parsed.alpha === undefined || Math.abs(parsed.alpha - 1) <= 1e-6)
  // #3205: In Hex mode for 8-bit opaque sRGB colors stored in CSS `color(srgb ...)`
  // syntax, display the exact 6-digit hex value (masked to uppercase `0081FF`)
  // instead of raw truncated `color(srgb ...)`, matching the inspector fill row.
  const hexDisplay = eightBitSrgb && parsed
    ? formatHex([parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255])
    : draft.color
  const hsb = parsed ? rgbToHsb(parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255) : null
  const hue = hsb && hsb.s > 0.001 ? hsb.h : heldHue
  useEffect(() => { if (hsb && hsb.s > 0.001) setHeldHue(hsb.h) }, [draft.color])
  const namingStyle = styleName !== null
  useLayoutEffect(() => { if (namingStyle) styleNameField.current?.focus({ preventScroll: true }) }, [namingStyle])
  useLayoutEffect(() => {
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect(), box = panel.current?.getBoundingClientRect()
      const hostRect = hostPopover?.getBoundingClientRect()
      const anchorLeft = hostRect && hostRect.width > 0
        ? Math.min(rect?.left ?? hostRect.left, hostRect.left)
        : (rect?.left ?? 8)
      // The body portal scales the popover visually around its top-left anchor
      // while zoomed hosts scale every CSS length; rects stay visual either way,
      // so only layout sizes and the viewport cap are converted back (#4725).
      const { scale, zoom } = menuPlacementScale(panel.current, portalContainer ?? document.body)
      const chromeBoxes = [...document.querySelectorAll<HTMLElement>(
        '.canvas-workspace > .floating-toolbar, .figma-view-tools',
      )].map(element => element.getBoundingClientRect())
      const dockLeft = inspectorDockLeft(rect?.left ?? 8, window.innerWidth)
      const width = Math.min(252, Math.max(0, window.innerWidth / scale - 16)) * scale
      const predictedLeft = Math.max(8, Math.min((dockLeft === undefined ? anchorLeft - width - 8 : dockLeft - 8 - width), window.innerWidth - width - 8))
      const bottomClearance = chromeBoxes.reduce((clearance, box) => {
        if (!(box.width > 0 && box.height > 0 && Number.isFinite(box.top)) ||
            predictedLeft >= box.right + 8 || predictedLeft + width <= box.left - 8) return clearance
        return Math.max(clearance, Math.ceil(window.innerHeight - box.top + 8))
      }, 8)
      const clearance = Math.max(8, bottomClearance)
      const maxHeightVisual = Math.max(120, window.innerHeight - 8 - clearance)
      const maxHeight = maxHeightVisual / scale
      const contentHeight = panel.current
        ? Math.max(box?.height ?? 0, panel.current.scrollHeight ? (panel.current.scrollHeight + 2) * scale : 0)
        : 0
      const panelHeight = contentHeight > 0 ? Math.min(maxHeightVisual, contentHeight) : Math.min(maxHeightVisual, 520 * scale)
      const placed = placeColorPopover({
        triggerLeft: anchorLeft,
        triggerTop: rect?.top ?? 8,
        panelHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        inspectorLeft: dockLeft,
        bottomClearance: clearance,
        width,
      })
      const left = zoom ? placed.left / scale : placed.left
      const top = zoom ? placed.top / scale : placed.top
      setPosition(previous => (
        previous.left === left && previous.top === top && previous.maxHeight === maxHeight
          ? previous
          : { left, top, maxHeight }
      ))
    }
    const onScroll = (event: Event) => {
      if (panel.current && event.target instanceof Node && panel.current.contains(event.target)) return
      place()
    }
    place()
    const observer = typeof ResizeObserver !== 'undefined' && panel.current
      ? new ResizeObserver(() => place())
      : null
    if (observer && panel.current) observer.observe(panel.current)
    const workspace = typeof document !== 'undefined' ? document.querySelector('.properties-workspace') : null
    if (observer && workspace) observer.observe(workspace)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [trigger, portalContainer, topLayer, tab, notation, variablesOpen, namingStyle, depth, parsed?.space, eightBitSrgb, error, displayMode, clipped, kind, isVideo, contrastEnabled, contrastStandard, contrastLevel, contrastCategory])
  useLayoutEffect(() => {
    (focusOpacity ? opacity : color).current?.focus({ preventScroll: true })
    return () => {
      if (!trigger.current?.isConnected) return
      if (returnFocusToCanvas.current) releaseFocusToCanvas(trigger.current)
      else trigger.current.focus({ preventScroll: true })
    }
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
  const update = (next: Partial<ColorDraft>) => onUpdate(next)
  /** Figma and Sketch both accept `#`-less hex, 1–4/6/8 digit shorthand and CSS
   * names. An `#rrggbbaa` entry also writes the trailing byte into opacity. */
  const updateColorText = (text: string) => {
    const entry = parseColorInput(text)
    if (!entry) { update({ color: text }); return }
    update(entry.opacity === undefined ? { color: entry.color } : { color: entry.color, opacity: entry.opacity })
  }
  /** Text fields keep a local draft while typing; parse/canonicalize only on
   * blur or Enter so typing "blue" / "rgb(...)" never rewrites the live input.
   * Returning the computed patch synchronously lets Enter and outside-click
   * commit 1/2/3/4-digit hex (e.g. `f00`) and CSS entries without stale closures (#5037). */
  const flushCssDraft = (): Partial<ColorDraft> | undefined => {
    const pending = cssDraftRef.current
    if (pending === null) return undefined
    setCssDraft(null)
    const next = parseCssColorEntry(pending, draft.color, depth, documentSpace)
    if (next && (next.color !== draft.color || (next.opacity !== undefined && next.opacity !== draft.opacity))) {
      update(next)
      return next
    }
    return undefined
  }
  const flushHexDraft = (): Partial<ColorDraft> | undefined => {
    const pending = hexDraftRef.current
    if (pending === null) return undefined
    setHexDraft(null)
    const entry = parseColorInput(pending)
    const next: Partial<ColorDraft> = entry
      ? (entry.opacity === undefined ? { color: entry.color } : { color: entry.color, opacity: entry.opacity })
      : { color: pending }
    if (next.color !== draft.color || (next.opacity !== undefined && next.opacity !== draft.opacity)) {
      update(next)
      return next
    }
    return undefined
  }
  const flushPendingDraft = (): Partial<ColorDraft> | undefined => {
    if (cssDraftRef.current !== null) return flushCssDraft()
    if (hexDraftRef.current !== null) return flushHexDraft()
    return undefined
  }
  const flushPendingRef = useRef(flushPendingDraft)
  flushPendingRef.current = flushPendingDraft
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (panel.current?.contains(target) || trigger.current?.contains(target) || target?.closest('[data-property-preview-undo], .editable-context-menu, .canvas-context-menu')) return
      if ((liveGradient || kind === 'mesh') && target?.closest('[data-canvas-gradient-handles]')) return
      if ((preview || liveGradient) && editor && hasCanvasColorPicker(editor) && target?.closest('[data-testid="canvas"]')) return
      // Sketch color panels stay available while editing the canvas; close
      // only from the close button, Escape, or the owning session ending.
      if (uiMode === 'sketch') return
      const flushed = flushPendingRef.current()
      if (!onCommitRef.current(flushed)) {
        event.preventDefault(); event.stopImmediatePropagation()
        const mergedColor = flushed?.color ?? draft.color
        ;(validColor(mergedColor, managedDocument) ? opacity : color).current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [editor, preview, liveGradient, managedDocument, draft.color, uiMode])
  const onGestureStartRef = useRef(onGestureStart)
  onGestureStartRef.current = onGestureStart
  const onGestureEndRef = useRef(onGestureEnd)
  onGestureEndRef.current = onGestureEnd
  const updateRef = useRef(update)
  updateRef.current = update
  const cancelGesture = (pointerId?: number, restore = true, suppressRange = false) => {
    const active = activeGesture.current
    if (pointerId !== undefined && active !== null && active !== pointerId) return
    activeGesture.current = null
    const previous = drag.current
    const ownsDrag = previous !== null && (pointerId === undefined || previous.pointerId === pointerId)
    if (ownsDrag && previous) {
      drag.current = null
      if (suppressRange && previous.target instanceof HTMLInputElement && previous.target.type === 'range') {
        const baseValue = previous.initialRangeValue ?? previous.target.value
        cancelledRange.current = { pointerId: previous.pointerId, target: previous.target, value: baseValue }
        try {
          if (previous.target.hasPointerCapture?.(previous.pointerId)) previous.target.releasePointerCapture(previous.pointerId)
        } catch (error) { void error }
        previous.target.value = baseValue
      } else if (previous.target) {
        try {
          if (previous.target.hasPointerCapture?.(previous.pointerId)) previous.target.releasePointerCapture(previous.pointerId)
        } catch (error) { void error }
      }
      if (restore) updateRef.current({ color: previous.color, opacity: previous.opacity })
    }
    if (ownsDrag || active !== null) onGestureEndRef.current?.('cancel', pointerId ?? active ?? undefined)
  }
  const cancelGestureRef = useRef(cancelGesture)
  cancelGestureRef.current = cancelGesture
  useEffect(() => {
    const release = (event: PointerEvent) => {
      if (activeGesture.current === event.pointerId) activeGesture.current = null
      if (cancelledRange.current?.pointerId === event.pointerId) cancelledRange.current = null
    }
    const blur = () => { if (activeGesture.current !== null || drag.current) cancelGestureRef.current(undefined, true, true) }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      if (activeGesture.current === null && !drag.current) return
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.()
      cancelGestureRef.current(undefined, true, true)
    }
    const pointerUp = (event: PointerEvent) => {
      if (cancelledRange.current?.pointerId === event.pointerId) cancelledRange.current = null
      const previous = drag.current
      if (!previous || previous.pointerId !== event.pointerId) return
      drag.current = null
      onGestureEndRef.current?.('commit', event.pointerId)
    }
    const pointerCancel = (event: PointerEvent) => {
      if (cancelledRange.current?.pointerId === event.pointerId) cancelledRange.current = null
      if (drag.current?.pointerId !== event.pointerId) return
      cancelGestureRef.current(event.pointerId, true, false)
    }
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('pointerup', pointerUp)
    window.addEventListener('pointercancel', pointerCancel)
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('pointerup', pointerUp)
      window.removeEventListener('pointercancel', pointerCancel)
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', escape, true)
      cancelledRange.current = null
      cancelGestureRef.current(undefined, false, false)
    }
  }, [])
  const rangeEvents = {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return false
      cancelledRange.current = null
      const initialRangeValue = event.currentTarget instanceof HTMLInputElement && event.currentTarget.type === 'range'
        ? event.currentTarget.value
        : undefined
      drag.current = { pointerId: event.pointerId, color: draft.color, opacity: draft.opacity, target: event.currentTarget, initialRangeValue }
      event.currentTarget.setPointerCapture?.(event.pointerId)
      return true
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
      if (cancelledRange.current?.pointerId === event.pointerId) {
        cancelledRange.current = null
        return
      }
      if (drag.current?.pointerId !== event.pointerId) return
      drag.current = null
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    },
    onPointerCancel: (event: React.PointerEvent<HTMLElement>) => {
      if (cancelledRange.current?.pointerId === event.pointerId) {
        cancelledRange.current = null
        return
      }
      cancelGesture(event.pointerId, true, false)
    },
    onLostPointerCapture: (event: React.PointerEvent<HTMLElement>) => {
      if (drag.current?.pointerId !== event.pointerId) return
      cancelGesture(event.pointerId, true, true)
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (cancelledRange.current && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
        cancelledRange.current = null
      }
    },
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
  const authoredDocument = editor?.authoredDocument ?? editor?.state.doc
  // Mirror the canvas paper projection for contrast only; authored bytes and
  // file swatches below stay untouched.
  const displayedDocument = useMemo(
    () => authoredDocument && paper ? paperDocument(authoredDocument, editor?.state.page ?? '', paper) : authoredDocument,
    [authoredDocument, editor?.state.page, paper],
  )
  const fileColors = useMemo(() => editor ? collectFileColors(authoredDocument ?? editor.state.doc, editor.state.page) : { styles: [], colors: [] },
    [editor, authoredDocument, editor?.state.page])
  const recentColors = useRecentColors()
  const system = editor?.state.doc.designSystem
  const boundVariable = boundVariableId ? system?.variables[boundVariableId] : undefined
  const colorVariables = variablesOpen ? Object.entries(system?.variables ?? {}).filter(([, variable]) =>
    bindingPath ? variableVisibleForBinding(variable, bindingPath, bindingNodeKind) : variable.kind === 'color') : []
  const libraryVariables = useMemo<{ id: string; name: string; color: string; collectionName: string }[]>(() => {
    if (!system) return []
    const nodeId = targetNodeId ?? (editor?.state.selection.length === 1 ? editor.state.selection[0] : undefined)
    const modes = nodeId && authoredDocument ? effectiveVariableModesForNode(authoredDocument, nodeId) : (system.activeModes ?? {})
    return Object.entries(system.variables).flatMap(([id, variable]) => {
      if (variable.kind !== 'color') return []
      try {
        const resolved = variableValue(system, id, modes, new Set(), variable.collection)
        if (typeof resolved !== 'string' || !validColor(resolved, !!editor?.state.doc.colorManagement)) return []
        const baseCollection = system.collections[variable.collection]?.name || variable.collection
        const libraryId = id.includes('/') ? id.slice(0, id.indexOf('/')) : undefined
        const libraryName = libraryId ? system.libraries[libraryId]?.name : undefined
        return [{ id, name: variable.name, color: resolved, collectionName: libraryName ? `${libraryName} / ${baseCollection}` : baseCollection }]
      } catch { return [] }
    })
  }, [system, targetNodeId, editor, authoredDocument])
  const filteredVariables = useMemo(() => {
    const needle = variableQuery.trim().toLocaleLowerCase()
    return libraryVariables.filter(variable =>
      !needle || `${variable.name} ${variable.collectionName}`.toLocaleLowerCase().includes(needle))
  }, [libraryVariables, variableQuery])
  const applyVariable = (variable: { id: string; color: string }) => {
    onPreviewSwatch?.(null)
    if (onBindVariable) onBindVariable(variable.id)
    else update({ color: variable.color })
  }
  const variableKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (!filteredVariables.length) return
    const options = [...(variableListRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const optionFocused = options.includes(document.activeElement as HTMLElement)
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      const previous = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && variableView !== 'grid') return
      event.preventDefault(); event.stopPropagation()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? filteredVariables.length - 1
        : (activeVariable + (previous ? -1 : 1) + filteredVariables.length) % filteredVariables.length
      setActiveVariable(next)
      if (optionFocused) options[next]?.focus({ preventScroll: true })
      return
    }
    if (event.key === 'Enter' && filteredVariables[activeVariable] &&
        ((event.target as Element | null)?.tagName === 'INPUT' || optionFocused)) {
      event.preventDefault(); event.stopPropagation()
      applyVariable(filteredVariables[activeVariable])
    }
  }
  const copyCurrentColor = () => {
    const text = parsed ? formatCssColor(draft.color, draft.opacity, documentSpace) : draft.color
    const write = async () => {
      try {
        const clipboard = desktopBridge()?.clipboard
        if (clipboard) {
          const result = await clipboard.write({ text })
          if (result.status === 'cancelled') return
          if (result.status !== 'ok') throw new Error(result.message)
        } else if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
        }
      } catch (copyError) {
        setCopyStatus(tr(copyError instanceof Error ? copyError.message : '无法复制颜色'))
        return
      }
      setCopyStatus(tr('已复制颜色'))
    }
    void write()
  }

  const canBindVariable = !!onBindVariable && (kind === undefined || kind === 'solid' || isEditableGradient(kind))
  const canCreateStyle = !!onCreateStyle && valid
  const newColorLabel = uiMode === 'sketch' ? tr('新建本地颜色变量') : tr('新建本地颜色样式')
  const colorNameLabel = uiMode === 'sketch' ? tr('颜色变量名称') : tr('颜色样式名称')
  const createColorLabel = uiMode === 'sketch' ? tr('创建颜色变量') : tr('创建颜色样式')
  const localSourceLabel = uiMode === 'sketch' ? tr('颜色变量从本文件读取') : tr('颜色样式从本文件读取')
  const readOnlyVariableLabel = tr('外部组件库变量为只读')
  const savedName = styleName?.trim() ?? ''
  const validStyleName = !!savedName && savedName.length <= 512 && !/[\u0000-\u001f\u007f]/.test(savedName) &&
    !['__proto__', 'constructor', 'prototype'].includes(savedName)
  const channelNotation = notation === 'RGB' || notation === 'HSL' || notation === 'HSB' || notation === 'OKLCH' ? notation : null
  const channels = editable && channelNotation ? notationReadout(draft.color, channelNotation, depth, heldHue, documentSpace) : null
  const effectiveNodeId = targetNodeId ?? (editor?.state.selection.length === 1 ? editor.state.selection[0] : undefined)
  // The backdrop behind the target does not change while a live property
  // preview repaints the target itself. Reading the authored tree keeps the
  // full-page scene()/WCAG boundary out of 60Hz drag updates.
  const pageBackground = displayedDocument?.pages.find(page => page.id === editor?.state.page)?.background ?? ''
  const backdropInfo = useMemo(() => {
    const resolved = effectiveContrastBackgroundRgb(displayedDocument, editor?.state.page, effectiveNodeId, targetFillIndex, documentSpace)
    if (resolved) return resolved
    const fallback = pageBackgroundRgb(pageBackground, documentSpace)
    return fallback ? { rgb: fallback, againstLayer: false } : null
  }, [authoredDocument, editor?.state.page, effectiveNodeId, targetFillIndex, pageBackground, documentSpace])
  const backgroundRgb = effectiveNodeId ? backdropInfo?.rgb ?? null : null
  const contrastMeasurement = editable && parsed && backgroundRgb
    ? measureContrast(parsed, backgroundRgb, contrastStandard, contrastLevel, contrastCategory)
    : null
  const contrast = contrastEnabled && contrastMeasurement ? contrastMeasurement : null
  const colorSpace = editable ? parsed?.space : undefined
  const boundary = useMemo(() => contrastEnabled && colorSpace && backgroundRgb
    ? contrastBoundary(hue, colorSpace, backgroundRgb, contrastStandard, contrastLevel, contrastCategory)
    : '', [contrastEnabled, hue, colorSpace, backgroundRgb, contrastStandard, contrastLevel, contrastCategory])
  const contrastCategoryLabel: Record<ContrastCategory, string> = {
    normal: tr('常规文本'), large: tr('大号文字'), graphics: tr('图形'),
  }
  const applyContrastFix = () => {
    if (!parsed || !backgroundRgb) return
    const fixed = fixContrastColor(parsed, backgroundRgb, contrastStandard, contrastLevel, contrastCategory)
    if (!fixed) return
    update({ color: formatPickerColor(fixed.space, fixed.rgb, depth, fixed.alpha, documentSpace) })
  }
  const isMedia = kind === 'image' || kind === 'pattern' || !!isVideo
  const platform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? 'mac' : 'other'
  const chooseNotation = (next: ColorNotation) => { setCssDraft(null); setHexDraft(null); setNotation(next); setMenu(false) }
  const copyDraftColor = (format: ColorCopyValueFormat) => {
    rememberColorCopyFormat(format)
    const text = formatColorCopyValue(draft.color, Number(draft.opacity) / 100, format, documentSpace)
    void writeClipboardText(text).then(
      () => setCopyStatus(tr('已复制颜色')),
      reason => { if ((reason as Error)?.name !== 'AbortError') setCopyStatus(tr('无法复制颜色')) },
    )
  }
  return createPortal(<div ref={panel} popover={topLayer ? 'manual' : undefined} role="dialog" aria-label={tr('填充颜色和不透明度')} aria-modal="false" tabIndex={-1}
    className="property-color-popover" data-ui-mode={uiMode} data-paint-kind={isEditableGradient(kind) ? 'gradient' : kind} data-property-preview={preview ? '' : undefined}
    onContextMenu={event => {
      if (!parsed || isMedia) return
      const target = event.target as Element | null
      if (target?.closest('input,textarea,select,[contenteditable="true"]')) return
      event.preventDefault(); event.stopPropagation()
      setColorContextMenu({ x: event.clientX, y: event.clientY })
    }}
    data-panel-offset-x={panelDrag.offset.x || undefined} data-panel-offset-y={panelDrag.offset.y || undefined}
    data-picker-space={editable ? parsed?.space : undefined} data-channel-depth={editable ? String(depth) : undefined} style={{ left: position.left + panelDrag.offset.x, top: position.top + panelDrag.offset.y, ...(position.maxHeight !== undefined ? { maxHeight: position.maxHeight } : {}), outline: 'none' }}
    onKeyDown={event => {
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Escape' && (activeGesture.current !== null || drag.current)) {
        event.preventDefault()
        event.stopPropagation()
        cancelGestureRef.current(undefined, true, true)
        return
      }
      if (['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        // The picker owns these keys over the canvas layer shortcuts. Text
        // inputs keep native editing because default prevention is untouched.
        event.stopPropagation()
      }
      if (eyedropperChord(event, platform)) {
        const textTarget = (event.target as Element | null)?.closest?.('input:not([type="range"]), textarea, [contenteditable]:not([contenteditable="false"])')
        // Unmodified letters in a name, filter or value field belong to the input.
        if (textTarget && !event.ctrlKey) { event.stopPropagation(); return }
        event.preventDefault()
        event.stopPropagation()
        onSample()
        return
      }
      if (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'z')) {
        if (event.key === 'Escape' && editor && hasCanvasColorPicker(editor)) {
          event.preventDefault()
          event.stopPropagation()
          cancelCanvasColorPicker(editor)
          return
        }
        if (event.key === 'Escape' && (menu || variablesOpen || namingStyle)) {
          const restoreNotation = menu
          event.preventDefault(); event.stopPropagation(); setMenu(false); setVariablesOpen(false)
          if (restoreNotation) notationTrigger.current?.focus({ preventScroll: true })
          if (variablesOpen) variableTrigger.current?.focus({ preventScroll: true })
          if (namingStyle) { setStyleName(null); styleTrigger.current?.focus({ preventScroll: true }) }
          return
        }
        // ⌘Z while a text field owns native editing is left to the browser.
        const editing = !!(event.target as Element | null)?.closest?.('input:not([type="range"]),textarea,[contenteditable]:not([contenteditable="false"])')
        if (event.key !== 'Escape' && editing) return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Escape') {
          clearTransientHover()
          setHexDraft(null)
          setCssDraft(null)
          returnFocusToCanvas.current = !(trigger.current?.closest?.('[role="dialog"],[role="alertdialog"],[aria-modal="true"]') ||
            (typeof document !== 'undefined' && !!document.querySelector('[aria-modal="true"]')))
          // Live color popovers are non-modal inspectors: Esc keeps what is
          // already applied. An unusable draft falls back to the last valid color.
          if (liveColor) { if (!onCommit()) onCancel() }
          else onCancel()
          return
        }
        if (event.shiftKey) { onRedo?.(); return }
        if (onUndo) onUndo()
        else onCancel()
        return
      }
      if (event.key === 'Enter' && !(event.target as Element).closest('button,select')) {
        event.preventDefault(); event.stopPropagation()
        onCommit(flushPendingDraft())
        return
      }
      if (event.key === 'Tab') {
        // The picker can be portaled out of a parent modal. Stop the native
        // keydown here so the modal's key handler never steals focus back.
        event.stopPropagation()
        const controls = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [role="slider"][tabindex="0"]') ?? [])]
          .filter(element => element.tabIndex >= 0 && !element.closest('[hidden],[inert]'))
        const first = controls[0], last = controls.at(-1)
        if (!first) return
        if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement as HTMLElement))) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && (document.activeElement === last || !controls.includes(document.activeElement as HTMLElement))) { event.preventDefault(); first?.focus() }
      }
    }}
    onPointerDownCapture={event => {
      if (!event.isPrimary || event.button !== 0) return
      const target = event.target as Element | null
      if (target?.closest('.gradient-stop-thumb, [data-color-area], input[type="range"], .angle-dial')) {
        // Picker gestures own the keyboard so ⌘Z is a document undo rather than
        // native undo of the Hex field left focused before the drag.
        if (target.closest('[data-color-area], input[type="range"], .angle-dial')) panel.current?.focus({ preventScroll: true })
        if (onGestureStartRef.current?.() === false) {
          event.stopPropagation()
          return
        }
        activeGesture.current = event.pointerId
      }
    }}
    onPointerUp={event => { if (event.isPrimary) onGestureEnd?.('commit', event.pointerId) }}
    onPointerCancel={event => { if (event.isPrimary) onGestureEnd?.('cancel', event.pointerId) }}>
    <button type="button" className="property-color-close" aria-label={tr(liveColor ? '关闭颜色编辑' : '取消颜色编辑')}
      onClick={() => { if (liveColor) onCommit(); else onCancel() }}>×</button>
    <div className="property-color-tabs" role="tablist" aria-label={tr('颜色来源')} {...panelDrag.dragHandleProps}>
      <button type="button" role="tab" aria-selected={tab === 'custom'} onClick={() => { setStyleName(null); setTab('custom') }}>{tr('自定义')}</button>
      <button type="button" role="tab" aria-selected={tab === 'libraries'} onClick={() => { setVariablesOpen(false); setTab('libraries') }}>{uiMode === 'sketch' ? tr('颜色变量') : tr('资料库')}</button>
    </div>
    {(tab === 'libraries' || uiMode === 'sketch') && <button ref={styleTrigger} type="button" className="property-color-add" disabled={!canCreateStyle}
      aria-label={newColorLabel} aria-expanded={canCreateStyle ? namingStyle : undefined}
      title={liveSolidFill ? newColorLabel : localSourceLabel}
      onClick={() => setStyleName(value => value === null ? '' : null)}>+</button>}
    {(tab === 'libraries' || uiMode === 'sketch') && canCreateStyle && namingStyle && <form
      onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation() }}
      onSubmit={event => { event.preventDefault(); if (validStyleName) onCreateStyle?.(savedName) }}>
      <label>{colorNameLabel}<input ref={styleNameField} maxLength={512} value={styleName}
        onChange={event => setStyleName(event.target.value)} /></label>
      <button type="submit" disabled={!validStyleName}>{createColorLabel}</button>
    </form>}
    {tab === 'libraries' && uiMode === 'sketch' ? <div className="property-color-libraries property-color-variables" data-testid="color-variables-panel" onMouseLeave={() => onPreviewSwatch?.(null)}
      onKeyDown={variableKeyDown}>
      <div className="property-color-variable-toolbar">
        <input ref={variableSearchRef} type="search" aria-label={tr('搜索颜色变量')} placeholder={tr('搜索颜色变量')}
          onKeyDown={variableKeyDown}
          value={variableQuery} onChange={event => { setVariableQuery(event.target.value); setActiveVariable(0) }} />
        <button type="button" aria-pressed={variableView === 'list'} aria-label={tr('列表视图')} title={tr('列表视图')}
          onClick={() => setVariableView('list')}>☰</button>
        <button type="button" aria-pressed={variableView === 'grid'} aria-label={tr('网格视图')} title={tr('网格视图')}
          onClick={() => setVariableView('grid')}>▦</button>
      </div>
      {filteredVariables.length ? <div ref={variableListRef} className={`property-color-variable-list is-${variableView}`} role="listbox" aria-label={tr('颜色变量')}>
        {filteredVariables.map((variable, index) => <button type="button" key={variable.id} role="option"
          aria-selected={index === activeVariable}
          aria-label={`${tr('颜色变量')} ${variable.name}`}
          title={`${variable.collectionName} / ${variable.name} · ${variable.color}`}
          data-variable-id={variable.id}
          data-variable-source={variable.collectionName}
          data-active={index === activeVariable ? 'true' : 'false'}
          onMouseEnter={() => setActiveVariable(index)}
          onFocus={() => setActiveVariable(index)}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault(); event.stopPropagation()
            applyVariable(variable)
          }}
          onContextMenu={event => {
            event.preventDefault(); event.stopPropagation()
            setVariableMenu({ x: event.clientX, y: event.clientY, id: variable.id, name: variable.name })
          }}
          onClick={() => applyVariable(variable)}>
          <span className="property-color-variable-dot" style={{ background: swatchPaint(variable.color, documentSpace) ?? variable.color }} aria-hidden="true" />
          <span className="property-color-variable-copy">
            <strong>{variable.name}</strong>
            <small>{variable.collectionName}</small>
          </span>
        </button>)}
      </div> : <p className="muted">{tr('此文件还没有颜色变量')}</p>}
      <button type="button" className="property-color-copy" data-testid="color-copy-button" aria-label={tr('复制颜色')} title={tr('复制颜色')}
        onClick={copyCurrentColor}>{tr('复制颜色')}</button>
      {copyStatus && <p className="muted" role="status">{copyStatus}</p>}
      {variableMenu && (() => {
        const doc = editor?.authoredDocument
        const link = doc && variableMenu ? assetLink(doc, 'color', variableMenu.id) : undefined
        return <ActionContextMenu className="property-color-variable-menu" point={{ x: variableMenu.x, y: variableMenu.y }}
          label={variableMenu.name} onClose={() => setVariableMenu(null)}>
          <button type="button" role="menuitem" data-menu-command="open-variable-in-library"
            disabled={!link || !editor} onClick={() => {
              if (link && editor) editLibrary(editor, link)
              setVariableMenu(null)
            }}>
            {enDialog ? 'Open in Library' : '在组件库中打开'}
          </button>
        </ActionContextMenu>
      })()}
    </div> : tab === 'libraries' ? <div className="property-color-libraries" onMouseLeave={() => onPreviewSwatch?.(null)}>
      <p>{tr('颜色样式')}</p>
      {fileColors.styles.length ? <div className="property-color-swatches">{fileColors.styles.map(style => <button type="button" key={style.id}
        onMouseEnter={() => onPreviewSwatch?.(style.color)}
        onMouseLeave={() => onPreviewSwatch?.(null)}
        onFocus={() => onPreviewSwatch?.(style.color)}
        onBlur={() => onPreviewSwatch?.(null)}
        onClick={() => {
          onPreviewSwatch?.(null)
          if (editor && targetNodeId && bindingPath && (bindingPath.startsWith('fills.') || bindingPath.startsWith('strokes.'))) {
            const styleField = bindingPath.startsWith('strokes.') ? 'strokes' : 'fills'
            // An invalid live preview draft blocks editor.change(); cancel it
            // first so applying a shared style is never vetoed by stale input.
            const invalidPreview = liveColor && !valid
            if (invalidPreview) onCancel()
            editor.change('应用共享样式', draft => { applySharedStyleInDraft(draft, targetNodeId, styleField, style.id) })
            if (!invalidPreview) onCancel()
          } else {
            update({ color: style.color })
          }
        }} title={style.name} style={{ background: style.color }}><span className="sr-only">{style.name}</span></button>)}</div> : <p className="muted">{tr('此文件还没有颜色样式')}</p>}
      {libraryVariables.length > 0 && <>
        <p>{tr('颜色变量')}</p>
        <div className="property-color-swatches" data-testid="color-library-variables">{libraryVariables.map(variable => <button type="button" key={variable.id}
          aria-label={`${tr('颜色变量')} ${variable.name}`} title={`${variable.name} · ${variable.color}`}
          data-variable-id={variable.id}
          onMouseEnter={() => onPreviewSwatch?.(variable.color)}
          onMouseLeave={() => onPreviewSwatch?.(null)}
          onFocus={() => onPreviewSwatch?.(variable.color)}
          onBlur={() => onPreviewSwatch?.(null)}
          onClick={() => {
            onPreviewSwatch?.(null)
            if (onBindVariable) onBindVariable(variable.id)
            else update({ color: variable.color })
          }} style={{ background: swatchPaint(variable.color, documentSpace) ?? variable.color }}>
          <span className="sr-only">{variable.name}</span>
        </button>)}</div>
      </>}
      <p>{tr('本文件颜色')}</p>
      {fileColors.colors.length ? <div className="property-color-swatches">{fileColors.colors.map(swatch => {
        const normalized = swatch.toLowerCase()
        return <button type="button" key={swatch} aria-label={swatch}
          onMouseEnter={() => onPreviewSwatch?.(normalized)}
          onMouseLeave={() => onPreviewSwatch?.(null)}
          onFocus={() => onPreviewSwatch?.(normalized)}
          onBlur={() => onPreviewSwatch?.(null)}
          onClick={() => { onPreviewSwatch?.(null); update({ color: normalized }) }} style={{ background: swatch }} />
      })}</div> : <p className="muted">{tr('此页还没有纯色')}</p>}
    </div> : <>
      {(onKind || onBindVariable) && <div className="property-color-kinds" role="toolbar" aria-label={tr('填充类型')}>
        {onKind && <div className="property-color-kind-group" role="group" aria-label={tr('纯色与渐变')}>
          <button type="button" title={tr(kindLabel.solid)} aria-label={tr(kindLabel.solid)} aria-pressed={!isVideo && kind === 'solid'} onClick={() => onKind?.('solid')}>{typeIcon('solid')}</button>
          <div className="property-color-kind-gradients" role="group" aria-label={tr('渐变类型')}>
            {(uiMode === 'sketch' ? ['linear', 'radial', 'angular'] as const : ['linear', 'radial', 'angular', 'diamond'] as const).map(id => <button type="button" key={id} title={tr(kindLabel[id])} aria-label={tr(kindLabel[id])} aria-pressed={!isVideo && kind === id} onClick={() => onKind?.(id)}>{typeIcon(id)}</button>)}
          </div>
        </div>}
        {onKind && <div className="property-color-kind-group" role="group" aria-label={tr('媒体与图案')}>
          {(uiMode === 'sketch' ? ['image'] as const : ['mesh', 'image', 'pattern'] as const).map(id => <button type="button" key={id} title={tr(kindLabel[id])} aria-label={tr(kindLabel[id])} aria-pressed={!isVideo && kind === id} onClick={() => onKind?.(id)}>{typeIcon(id)}</button>)}
          {uiMode !== 'sketch' && <button type="button" title={tr('视频')} aria-label={tr('视频')} aria-pressed={!!isVideo}
            disabled={!onVideo || !valid} onClick={onVideo}>{typeIcon('video')}</button>}
        </div>}
        <div className="property-color-kind-group property-color-kind-actions" role="group" aria-label={tr('颜色操作')}>
          <button ref={variableTrigger} type="button" aria-label={tr('变量')} aria-expanded={canBindVariable ? variablesOpen : undefined}
            disabled={!canBindVariable} title={tr(canBindVariable ? '本地颜色变量' : '变量填色尚未提供')}
            onClick={() => setVariablesOpen(value => !value)}>{typeIcon('variables')}</button>
          {onKind && <button type="button" title={tr('去掉填充')} aria-label={tr('去掉填充')} aria-pressed={false} onClick={() => onKind?.('none')}>{typeIcon('none')}</button>}
        </div>
      </div>}
      {onBlend && <label className="property-color-blend" data-color-popover-blend="">
        <span>{tr('混合模式')}</span>
        <AppSelect<Blend>
          ariaLabel={tr('填充混合模式')}
          value={blend ?? 'normal'}
          triggerTestId="color-picker-blend"
          menuTestId="color-picker-blend-menu"
          options={popoverBlends.map(item => ({ value: item, label: blendModeLabel(item, locale) }))}
          onOptionHover={onBlendHover}
          onChange={value => { onBlendHover?.(null); onBlend(value) }}
        />
      </label>}
      {kind === 'image' && imageControls}
      {leading}
      {!isMedia && canBindVariable && variablesOpen && (colorVariables.length ?
        <div
          className="property-variable-picker-host"
          onMouseOver={event => {
            const option = (event.target as Element | null)?.closest<HTMLElement>('[role="option"][data-variable-id]')
            if (option?.dataset.variableId) onPreviewVariable?.(option.dataset.variableId)
          }}
          onMouseLeave={() => onPreviewVariable?.(null)}
          onFocusCapture={event => {
            const option = (event.target as Element | null)?.closest<HTMLElement>('[role="option"][data-variable-id]')
            if (option?.dataset.variableId) onPreviewVariable?.(option.dataset.variableId)
          }}
          onBlurCapture={event => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onPreviewVariable?.(null)
          }}
        >
        <VariablePicker variables={colorVariables.map(([id, variable]) => ({
          id, name: variable.name, keywords: uiMode === 'sketch' ? variable.description : undefined, collectionId: variable.collection,
          collectionName: system?.collections[variable.collection]?.name || variable.collection,
        }))} searchLabel={tr('搜索颜色变量')} filterLabel={tr('颜色变量集合')} allLabel={tr('全部集合')}
          listLabel={tr('本地颜色变量')} emptyLabel={tr('没有匹配的颜色变量')}
          onSelect={id => { onPreviewVariable?.(null); onBindVariable?.(id) }} onCancel={() => { onPreviewVariable?.(null); setVariablesOpen(false); variableTrigger.current?.focus({ preventScroll: true }) }} />
        </div>
        : <p className="muted">{tr('此文件还没有颜色变量')}</p>)}
      {!isMedia && editable && parsed && backgroundRgb && <div className="property-color-contrast-tools" data-testid="color-contrast-tools">
        <div className="property-color-contrast-toolbar">
          <button type="button" className="property-color-contrast-toggle" data-testid="color-contrast-toggle"
            aria-label={tr('对比度检查')} aria-pressed={contrastEnabled}
            title={tr(contrastEnabled ? '隐藏对比度检查' : '显示对比度检查')}
            onClick={() => setContrastEnabled(value => !value)}>
            <span aria-hidden="true">◐</span><span>{tr('对比度')}</span>
          </button>
          {contrastEnabled && <>
            <button type="button" data-testid="contrast-standard-wcag" aria-pressed={contrastStandard === 'wcag'}
              onClick={() => setContrastStandard('wcag')}>WCAG 2.1</button>
            <button type="button" data-testid="contrast-standard-apca" aria-pressed={contrastStandard === 'apca'}
              onClick={() => setContrastStandard('apca')}>APCA</button>
          </>}
        </div>
        {contrastEnabled && <>
          <div className="property-color-contrast-options" role="group" aria-label={tr('对比度标准与类别')}>
            {(['AA', 'AAA'] as const).map(level => <button type="button" key={level} data-testid={`contrast-level-${level.toLowerCase()}`}
              aria-pressed={contrastLevel === level} onClick={() => setContrastLevel(level)}>{level}</button>)}
            {(['normal', 'large', 'graphics'] as const).map(category => <button type="button" key={category}
              data-testid={`contrast-category-${category}`} data-contrast-category={category}
              aria-pressed={contrastCategory === category}
              aria-label={contrastCategoryLabel[category]}
              onClick={() => setContrastCategory(category)}>{tr({ normal: '文本', large: '大字', graphics: '图形' }[category])}</button>)}
          </div>
          <div className="property-color-contrast-result" data-testid="color-contrast-panel">
            <span className="property-color-contrast-bg" data-testid="color-contrast-background" title={tr('对照背景色')}>
              <i aria-hidden="true" style={{ background: `rgb(${backgroundRgb.map(c => Math.round(c * 255)).join(' ')})` }} />
              <code>{formatHex(backgroundRgb.map(c => c * 255) as [number, number, number])}</code>
            </span>
            {contrast && <p className="property-color-contrast" data-grade={contrast.gradeToken}>
              {contrastStandard === 'apca' ? `APCA Lc ${contrast.score.toFixed(0)}` : `${tr('对比度')} ${contrast.ratio.toFixed(2)}`}
              {' · '}{tr(contrast.grade === '不足' ? '不足' : contrast.grade)}
              {' · '}{tr('阈值')} {contrast.threshold}
              {' · '}{tr(backdropInfo?.againstLayer ? '相对背景图层' : '相对页面背景')}
            </p>}
            <button type="button" className="property-color-contrast-fix" data-testid="color-contrast-fix"
              disabled={!contrastMeasurement || contrastMeasurement.passes}
              onClick={applyContrastFix}>{tr('修复对比度')}</button>
          </div>
        </>}
      </div>}
      {!isMedia && editable && parsed && <div className="property-color-area" data-color-area role="application" aria-label={tr('饱和度与亮度')}
        style={{ backgroundColor: hueCss(parsed.space, hue), backgroundImage: 'linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,transparent)' }}
        onPointerDown={event => { if (rangeEvents.onPointerDown(event)) pickArea(event) }}
        onPointerMove={event => { if (event.isPrimary && drag.current?.pointerId === event.pointerId) pickArea(event) }}
        {...{ onPointerUp: rangeEvents.onPointerUp, onPointerCancel: rangeEvents.onPointerCancel, onLostPointerCapture: rangeEvents.onLostPointerCapture }}>
        {boundary && <svg className="property-color-contrast-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points={boundary} /></svg>}
        {hsb && <i style={{ left: `clamp(8px, ${hsb.s * 100}%, calc(100% - 8px))`, top: `clamp(8px, ${(1 - hsb.b) * 100}%, calc(100% - 8px))`, background: pickerCss(parsed) }} />}
      </div>}
      <div className="property-color-sliders">
        {!isMedia && <div className="property-color-droppers">
          <button type="button" className="property-color-dropper" aria-label={tr('从画布取色')} onClick={() => onSample()}>{dropperIcon()}</button>
          {onScreenSample && <button type="button" className="property-color-dropper property-color-screen-dropper"
            aria-label={tr('屏幕取色')} title={tr('跨窗口屏幕取色')} onClick={() => onScreenSample()}>⌖</button>}
        </div>}
        <div>
          {!isMedia && editable && parsed && <input type="range" className="property-color-hue" aria-label={tr('色相滑块')} min={0} max={360} step={1} value={Math.round(hue)}
            {...rangeEvents} onChange={event => {
              if (cancelledRange.current) {
                event.currentTarget.value = cancelledRange.current.value
                return
              }
              const nextHue = Number(event.target.value); setHeldHue(nextHue)
              if (!hsb || hsb.s <= 0.001) return
              const encoded = hsbToRgb(nextHue, hsb.s, hsb.b)
              update({ color: formatPickerColor(parsed.space, [encoded[0] / 255, encoded[1] / 255, encoded[2] / 255], depth, parsed.alpha, documentSpace) })
            }} />}
          <input type="range" className="property-color-opacity" aria-label={tr('填充不透明度滑块')} min={0} max={100} step={0.1}
            style={{ ['--picker-swatch' as string]: !isMedia && editable && parsed ? pickerCss(parsed) : '#000000' }}
            value={lastValidOpacity.current}
            {...rangeEvents} onChange={event => {
              if (cancelledRange.current) {
                event.currentTarget.value = cancelledRange.current.value
                return
              }
              update({ opacity: event.target.value })
            }} />
        </div>
      </div>
      {!isMedia && editable && parsed && (() => {
        const showColorProfileTools = p3GamutAllowed || parsed.space !== 'srgb' || depth !== 8 || clipped
        const tools = <div className="property-color-tools">
          {parsed.space === 'display-p3' ? <GamutBadge color={draft.color} /> : <span className="color-gamut-badge" data-gamut="srgb">sRGB</span>}
          {clipped && parsed.space === 'srgb' && <span className="color-gamut-badge" data-out-of-srgb="">{tr('超 sRGB')}</span>}
          <label>{tr('色域')}<AppSelect<PickerSpace>
            ariaLabel={tr('色域')}
            value={parsed.space}
            triggerTestId="color-picker-gamut"
            menuTestId="color-picker-gamut-menu"
            options={[
              { value: 'srgb', label: 'sRGB' },
              { value: 'display-p3', label: 'Display P3', disabled: !p3GamutAllowed },
            ]}
            ariaDescribedBy={!p3GamutAllowed ? 'property-color-gamut-note' : undefined}
            onChange={space => {
              if (space === 'display-p3' && !p3GamutAllowed) return
              const next = space === 'display-p3' ? 'display-p3' : 'srgb'
              const encoded = reencodeParsed(parsed, next, depth, documentSpace)
              if (!encoded) return
              setClipped(encoded.clipped)
              update({ color: encoded.color })
            }}
          /></label>
          {!p3GamutAllowed && <span id="property-color-gamut-note" className="property-color-gamut-note" data-testid="color-picker-gamut-note">{tr('当前文档为 sRGB 色彩空间，仅支持 sRGB 色域；请先在文档设置中启用 Display P3 色彩配置')}</span>}
          <label>{tr('色深')}<AppSelect<'8' | '16'>
            ariaLabel={tr('色深')}
            value={depth === 16 ? '16' : '8'}
            triggerTestId="color-picker-depth"
            menuTestId="color-picker-depth-menu"
            options={[
              { value: '8', label: '8-bit (0–255)' },
              { value: '16', label: '16-bit (0–1)' },
            ]}
            onChange={next => {
              const nextDepth = next === '16' ? 16 : 8
              setDepth(nextDepth)
              update({ color: formatPickerColor(parsed.space, parsed.rgb, nextDepth, parsed.alpha, documentSpace) })
            }}
          /></label>
        </div>
        if (showColorProfileTools) return tools
        return <details className="property-color-gamut-disclosure" data-testid="color-picker-gamut-disclosure">
          <summary title={tr('当前文档为 sRGB 色彩空间，仅支持 sRGB 色域；请先在文档设置中启用 Display P3 色彩配置')}>
            <span className="color-gamut-badge" data-gamut="srgb">sRGB</span>
            <span className="property-color-gamut-summary-meta">8-bit</span>
          </summary>
          {tools}
        </details>
      })()}
      <div className="property-color-mode">
        {!isMedia && <>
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
          {(['HEX', 'RGB', 'CSS', 'HSL', 'HSB', 'OKLCH'] as const).map(id => <button type="button" key={id} role="option" aria-selected={notation === id} onClick={() => chooseNotation(id)}>{notationLabel[id]}</button>)}
        </div>}
        {notation === 'CSS' && editable ? <label className="property-color-hex">{tr('CSS 颜色')}<input ref={color} aria-label={tr('CSS 颜色')} value={cssDraft ?? formatCssColor(draft.color, draft.opacity, documentSpace)} spellCheck={false}
          aria-invalid={!valid} onChange={event => { setCssDraft(event.target.value) }}
          onBlur={() => { if (!composing.current) flushCssDraft() }}
          onKeyDown={event => {
            if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') flushCssDraft()
          }}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} /></label>
          : notation === 'HEX' || !editable ? <label className="property-color-hex">{tr('颜色值')}<input ref={color} aria-label={tr('填充颜色值')} value={hexDraft ?? hexDisplay} data-hex-mask={eightBitSrgb && (hexDraft ?? hexDisplay).startsWith('#') ? 'true' : undefined} spellCheck={false}
          aria-invalid={!valid} onChange={event => {
            const text = event.target.value
            setHexDraft(text)
            const trimmed = text.trim()
            const digits = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed)
            const hex = /^[0-9a-f]+$/i.test(digits)
            const complete = hex ? digits.length === 6 || digits.length === 8 : !!parseColorInput(trimmed)
            const invalid = trimmed.startsWith('#') && /[^0-9a-f#]/i.test(trimmed)
            if (complete || invalid) updateColorText(text)
          }}
          onBlur={() => { if (!composing.current) flushHexDraft() }}
          onKeyDown={event => {
            if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') flushHexDraft()
          }}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} /></label>
          : <div className="property-color-channels">{channels!.map((value, index) => {
            const name = (notation === 'RGB' ? ['R', 'G', 'B'] : notation === 'HSB' ? ['H', 'S', 'B'] : notation === 'OKLCH' ? ['L', 'C', 'H'] : ['H', 'S', 'L'])[index]
            const isHueChannel = ((notation === 'HSL' || notation === 'HSB') && index === 0) || (notation === 'OKLCH' && index === 2)
            const max = notation === 'RGB' ? (depth === 16 ? 1 : 255)
              : notation === 'OKLCH' ? (index === 0 ? 100 : index === 1 ? 0.4 : 360)
              : (index === 0 ? 360 : 100)
            const step = notation === 'RGB' && depth === 16 ? 0.01
              : notation === 'OKLCH' && index === 1 ? 0.01
              : 1
            return <label key={name}>{name}<ChannelInput
              label={notation === 'RGB' ? tr(`填充 ${name}`) : `${notation} ${name}`}
              inputMode={(depth === 16 && notation === 'RGB') || (notation === 'OKLCH' && index === 1) ? 'decimal' : 'numeric'}
              min={0}
              max={max}
              step={step}
              value={value}
              onCommit={next => {
                if (!channelNotation) return
                if (isHueChannel) setHeldHue(((next % 360) + 360) % 360)
                update({ color: channelNotation === 'RGB'
                  ? colorWithRgbChannel(draft.color, index, next, depth, documentSpace)
                  : colorWithNotation(draft.color, channelNotation, index, next, depth, documentSpace, isHueChannel ? next : heldHue) })
              }} />
            </label>
          })}</div>}
        {channelNotation && editable && <input ref={color} className="property-color-raw" tabIndex={-1} aria-label={tr('填充颜色值')} value={draft.color} spellCheck={false}
          aria-invalid={!valid} onChange={event => updateColorText(event.target.value)}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} />}
        </>}
        <label className="property-color-alpha">{tr('填充不透明度 %')}<input ref={opacity} aria-label={tr('填充不透明度 %')} inputMode="decimal" value={draft.opacity}
          placeholder={opacityPlaceholder}
          aria-invalid={!valid} onChange={event => update({ opacity: event.target.value })}
          onCompositionStart={() => { composing.current = true; onComposition(true) }}
          onCompositionEnd={() => { composing.current = false; onComposition(false) }} /></label>
        <span aria-hidden="true">%</span>
      </div>
      {!isMedia && !editable && <label>{tr('显示方式')}<AppSelect<'native' | 'hex'>
        ariaLabel={tr('颜色显示方式')}
        value={displayMode}
        options={[
          { value: 'native', label: tr('原始颜色 / CSS') },
          { value: 'hex', label: tr('HEX 预览') },
        ]}
        onChange={next => setDisplayMode(next)}
      /></label>}
      {!isMedia && ((!editable && displayMode === 'hex') || (editable && notation === 'HEX' && !eightBitSrgb)) && <p className="muted">{tr('宽色域 / HDR 保留原始值，不转换为 8 位 HEX。')}</p>}
      {!isMedia && boundVariable && boundVariableId && (onUpdateVariable || onDetachVariable || onRenameVariable) && (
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
              {variableReadOnly && <span className="muted" title={readOnlyVariableLabel}>{readOnlyVariableLabel}</span>}
              {onUpdateVariable && <button type="button" disabled={variableReadOnly}
                title={variableReadOnly ? readOnlyVariableLabel : undefined}
                onClick={onUpdateVariable}>{tr('更新变量')}</button>}
              {onRenameVariable && <button type="button" disabled={variableReadOnly}
                title={variableReadOnly ? readOnlyVariableLabel : undefined}
                onClick={() => setRenamingVariable(boundVariable.name)}>{tr('重命名')}</button>}
              {uiMode === 'sketch' && !variableReadOnly && (
                <button type="button" data-testid="color-variable-open-assets"
                  aria-label={en ? 'Show in Assets View' : '在资源视图中显示'}
                  title={en ? 'Show in Assets View' : '在资源视图中显示'}
                  onClick={() => { if (requestOpenAssetInView('color', boundVariableId)) onCancel() }}>
                  {en ? 'Show in Assets View' : '在资源视图中显示'}
                </button>
              )}
              {onDetachVariable && <button type="button" onClick={onDetachVariable}>{tr('解绑')}</button>}
            </>
          )}
        </div>
      )}
      {!isMedia && (fileColors.colors.length > 0 || recentColors.length > 0) && (
        <div className="property-color-quick-swatches" data-testid="color-popover-swatches" onMouseLeave={() => onPreviewSwatch?.(null)}>
          {fileColors.colors.length > 0 && (
            <div className="property-color-swatch-section" data-testid="document-colors-grid">
              <span className="property-color-swatch-title">{tr('文档颜色')}</span>
              <div className="property-color-swatches">
                {fileColors.colors.slice(0, 16).map(swatch => {
                  const normalized = /^#[0-9a-f]{6}$/i.test(swatch) ? swatch.toLowerCase() : swatch
                  return (
                    <button type="button" key={`doc:${swatch}`}
                      aria-label={`${tr('文档颜色')} ${swatch}`} title={swatch}
                      onMouseEnter={() => onPreviewSwatch?.(normalized)}
                      onMouseLeave={() => onPreviewSwatch?.(null)}
                      onFocus={() => onPreviewSwatch?.(normalized)}
                      onBlur={() => onPreviewSwatch?.(null)}
                      onClick={() => { onPreviewSwatch?.(null); update({ color: normalized }) }}
                      style={{ background: swatchPaint(swatch, documentSpace) ?? swatch }} />
                  )
                })}
              </div>
            </div>
          )}
          {recentColors.length > 0 && (
            <div className="property-color-swatch-section" data-testid="recent-colors-grid">
              <span className="property-color-swatch-title">{tr('最近使用')}</span>
              <div className="property-color-swatches">
                {recentColors.slice(0, 12).map(swatch => {
                  const normalized = /^#[0-9a-f]{6}$/i.test(swatch) ? swatch.toLowerCase() : swatch
                  const applied = managedDocument ? normalized : downgradeColorForDocument(normalized, false)
                  return (
                    <button type="button" key={`recent:${swatch}`}
                      aria-label={`${tr('最近使用')} ${swatch}`} title={swatch}
                      onMouseEnter={() => onPreviewSwatch?.(applied)}
                      onMouseLeave={() => onPreviewSwatch?.(null)}
                      onFocus={() => onPreviewSwatch?.(applied)}
                      onBlur={() => onPreviewSwatch?.(null)}
                      onClick={() => { onPreviewSwatch?.(null); update({ color: applied }) }}
                      style={{ background: swatchPaint(applied, documentSpace) ?? applied }} />
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </>}
    {colorContextMenu && <ActionContextMenu className="property-color-context-menu" point={colorContextMenu}
      label={tr('拷贝颜色值')} onClose={() => setColorContextMenu(null)}>
      <button type="button" role="menuitem" data-menu-command="copy-value" onClick={() => {
        setColorContextMenu(null); copyDraftColor(readLastColorCopyFormat())
      }}>{tr('拷贝颜色值')} ({readLastColorCopyFormat().toUpperCase()})</button>
      {colorCopyValueFormats.map(option => <button type="button" role="menuitem" key={option.value}
        data-menu-command={`copy-value-${option.value}`} onClick={() => { setColorContextMenu(null); copyDraftColor(option.value) }}>
        {option.label}
      </button>)}
    </ActionContextMenu>}
    {error && <p role="alert">{tr(error)}</p>}
    {!liveColor && <div className="property-color-actions">
      <button type="button" onClick={() => onCancel()}>{tr('取消')}</button>
      <button type="button" onClick={() => {
        if (tab === 'libraries' && uiMode === 'sketch' && onBindVariable && filteredVariables[activeVariable]) {
          applyVariable(filteredVariables[activeVariable])
        } else {
          onCommit()
        }
      }}>{tr('应用')}</button>
    </div>}
  </div>, portalContainer ?? document.body)
}

/** Channel fields keep an editable string draft so Backspace can clear a
 * value and 16-bit decimals survive the first `.` keystroke. Derived values
 * still win whenever the field is not focused (undo/external changes). */
function ChannelInput({ label, value, onCommit, inputMode, min = 0, max = 360, step = 1 }: {
  label: string; value: number | string; onCommit: (value: number) => void; inputMode: 'decimal' | 'numeric'
  min?: number; max?: number; step?: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const text = draft ?? String(value)
  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(null)
  }, [value])
  return <input ref={input} aria-label={label} inputMode={inputMode} value={text}
    onChange={event => {
      const next = event.target.value
      setDraft(next)
      if (next.trim() === '') return
      const parsed = Number(next)
      if (Number.isFinite(parsed)) onCommit(parsed)
    }}
    onBlur={() => setDraft(null)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (draft !== null && draft.trim() !== String(value).trim()) {
          const parsed = Number(draft.trim())
          if (draft.trim() !== '' && Number.isFinite(parsed)) onCommit(parsed)
        }
        setDraft(null)
        event.currentTarget.blur()
        return
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        const current = Number(text.trim())
        const base = Number.isFinite(current) ? current : Number(value) || 0
        const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1)
        const next = Math.max(min, Math.min(max, Math.round((base + delta) * 10000) / 10000))
        setDraft(String(next))
        onCommit(next)
      }
    }} />
}

const notationLabel: Record<ColorNotation, string> = { HEX: 'Hex', RGB: 'RGB', CSS: 'CSS', HSL: 'HSL', HSB: 'HSB', OKLCH: 'OKLCH' }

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

function gradientStopHex(color: string) {
  const parsed = parsePickerColor(color)
  if (!parsed) return paintReadout(color)
  const bytes = parsed.rgb.map(channel => Math.round(Math.max(0, Math.min(1, channel)) * 255)) as [number, number, number]
  return formatHex(bytes).slice(1).toUpperCase()
}

/** Live gradient editor. Kind changes among linear/radial/angular/diamond keep this dialog mounted. */
export function GradientPaintDialog({ trigger, paint: source, focusOpacity = false, nodeSize, blend, onBlend, targetNodeId, bindingPathAt, onCreateStyle, onBindVariable, onBindVariableAt, onChange, onKind, onVideo, onClose, channel = 'fill' }: {
  trigger: RefObject<HTMLElement | null>
  paint: Paint
  focusOpacity?: boolean
  nodeSize?: { width: number; height: number }
  channel?: PaintChannel
  blend?: Blend
  onBlend?: (blend: Blend) => void
  targetNodeId?: string
  bindingPathAt?: (stopIndex: number) => string | undefined
  onCreateStyle?: (name: string) => void
  onBindVariable?: (variableId: string) => void
  onBindVariableAt?: (variableId: string, stopIndex: number) => void
  onChange: (paint: Paint) => void
  onKind: (kind: KindChoice, patch?: KindPatch) => void
  onVideo?: () => void
  onClose: () => void
}) {
  const { tr, locale } = usePropertyText()
  const sketch = useInterfacePreferences().uiMode === 'sketch'
  const spread = useSketchStyleOptions(true)
  const en = locale === 'en'
  const editor = useContext(PendingEditContext)
  const managed = !!editor?.state.doc.colorManagement
  const documentSpace = editor?.state.doc.colorManagement?.documentSpace
  const paintRef = useRef(source)
  paintRef.current = source
  const stopsRef = useRef(source.stops)
  stopsRef.current = source.stops
  const canvasEdit = useSyncExternalStore(subscribeGradientCanvasEdit, gradientCanvasEdit)
  const [stopAt, setStopAtState] = useState(0)
  const setStopAt = (index: number) => {
    setStopAtState(index)
    const active = gradientCanvasEdit()
    if (active && paintRef.current.id && active.paintId === paintRef.current.id) selectGradientCanvasStop(index)
  }
  const stopsLength = source.stops?.length ?? 0
  useEffect(() => {
    if (canvasEdit && source.id && canvasEdit.paintId === source.id && canvasEdit.selectedStop !== undefined &&
        canvasEdit.selectedStop >= 0 && canvasEdit.selectedStop < stopsLength) {
      setStopAtState(canvasEdit.selectedStop)
    }
  }, [canvasEdit, source.id, stopsLength])
  const [angleDraft, setAngleDraftState] = useState<string | null>(null)
  const angleDraftRef = useRef<string | null>(null)
  const setAngleDraft = (next: string | null) => {
    angleDraftRef.current = next
    setAngleDraftState(next)
  }
  const angleInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (document.activeElement !== angleInput.current) setAngleDraft(null)
  }, [source.angle])
  const [stopOffsetDraft, setStopOffsetDraftState] = useState<{ index: number; value: string } | null>(null)
  const stopOffsetDraftRef = useRef<{ index: number; value: string } | null>(null)
  const setStopOffsetDraft = (next: { index: number; value: string } | null) => {
    stopOffsetDraftRef.current = next
    setStopOffsetDraftState(next)
  }
  const [stopOpacityDraft, setStopOpacityDraftState] = useState<{ index: number; value: string } | null>(null)
  const stopOpacityDraftRef = useRef<{ index: number; value: string } | null>(null)
  const setStopOpacityDraft = (next: { index: number; value: string } | null) => {
    stopOpacityDraftRef.current = next
    setStopOpacityDraftState(next)
  }
  const [stopHexDraft, setStopHexDraftState] = useState<{ index: number; value: string } | null>(null)
  const stopHexDraftRef = useRef<{ index: number; value: string } | null>(null)
  const setStopHexDraft = (next: { index: number; value: string } | null) => {
    stopHexDraftRef.current = next
    setStopHexDraftState(next)
  }
  useEffect(() => { setAngleDraft(null); setStopOffsetDraft(null); setStopOpacityDraft(null); setStopHexDraft(null) }, [stopsLength, source.id])
  const [draft, setDraft] = useState<{ color?: string; opacity?: string }>({})
  const stopDrag = useRef<{ index: number; pointer: number; origin: number; moved: boolean } | null>(null)
  const [stopMenu, setStopMenu] = useState<{ index: number; stop: Paint['stops'][number]; x: number; y: number } | null>(null)
  const menu = useRef<HTMLDivElement>(null)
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
  const stopBinding = useColorVariableBinding({ editor, nodeId: targetNodeId, path: bindingPathAt?.(selected) })
  const [bindError, setBindError] = useState('')
  const selectionScope = editor ? `${editor.sessionGeneration}:${editor.state.page}:${editor.state.selection.join(',')}` : ''
  useEffect(() => {
    setDraft({})
    rememberGradientStop(editor, { channel, stopIndex: selected })
    return () => {
      const activeSample = sampling.current
      if (activeSample) {
        activeSample.abort()
        editor?.clearTransientPreview()
      }
      rememberGradientStop(editor, null)
    }
  }, [editor, selected, source.id, source.kind, channel, selectionScope])
  const color = draft.color ?? stop.color
  const menuIndex = stopMenu ? [...source.stops].sort((a, b) => a.offset - b.offset).indexOf(stopMenu.stop) : -1
  // Opening from the swatch edits the active stop's color alpha; opening from
  // the row's whole-paint opacity button edits paint.opacity instead.
  const opacity = draft.opacity ?? (focusOpacity
    ? opacityDraft(source.opacity)
    : pickerOpacityPercent(stop.color, documentSpace))
  const opacityOk = (value: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number(value) >= 0 && Number(value) <= 100
  const showAngle = source.kind !== 'radial' || !!source.transform
  const bar = useRef<HTMLDivElement>(null)
  const hideStopMenu = (focus = false) => {
    if (focus && stopMenu) bar.current?.querySelectorAll<HTMLElement>('.gradient-stop-thumb')[stopMenu.index]
      ?.focus({ preventScroll: true })
    setStopMenu(null)
  }
  useEffect(() => {
    if (!stopMenu) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setStopMenu(null)
    }
    document.addEventListener('pointerdown', dismiss, true)
    menu.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [stopMenu])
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
  const updateStops = (stops: Paint['stops'], index: number) => {
    const current = paintRef.current
    if (stops.length === current.stops.length && stops.every((entry, i) => entry === current.stops[i])) return
    setStopAt(index)
    setDraft({})
    write(applyGradientStops(current, stops, sketch))
  }
  const placeStop = (index: number, key: string) => {
    const { ordered, index: at } = sortedStops(stopsRef.current, index)
    const offset = sketchGradientStopOffset(ordered, at, key)
    if (offset === undefined || offset === ordered[at].offset) return
    const moved = { ...ordered[at], offset }
    const next = ordered
      .map((entry, i) => i === at ? moved : entry)
      .sort((a, b) => a.offset - b.offset)
    updateStops(next, Math.max(0, next.indexOf(moved)))
  }
  const nudgeStop = (index: number, delta: number) => {
    const { ordered, index: at } = sortedStops(stopsRef.current, index)
    if (!ordered[at]) return
    const lower = ordered[at - 1]?.offset ?? 0
    const upper = ordered[at + 1]?.offset ?? 1
    const offset = Math.max(lower, Math.min(upper, Math.round((ordered[at].offset + delta) * 10000) / 10000))
    if (offset === ordered[at].offset) return
    const moved = { ...ordered[at], offset }
    const next = ordered
      .map((entry, i) => i === at ? moved : entry)
      .sort((a, b) => a.offset - b.offset)
    updateStops(next, Math.max(0, next.indexOf(moved)))
  }
  const setStopOffset = (index: number, percent: number) => {
    const { ordered, index: at } = sortedStops(stopsRef.current, index)
    if (!ordered[at] || !Number.isFinite(percent)) return
    const offset = Math.max(0, Math.min(1, percent / 100))
    if (offset === ordered[at].offset) return
    const moved = { ...ordered[at], offset }
    const next = ordered
      .map((entry, i) => i === at ? moved : entry)
      .sort((a, b) => a.offset - b.offset)
    setStopAt(Math.max(0, next.indexOf(moved)))
    setDraft({})
    write({ ...paintRef.current, stops: next, color: next[0]?.color ?? paintRef.current.color })
  }
  const commitAngleDraft = () => {
    const current = angleDraftRef.current
    if (current === null) return
    setAngleDraft(null)
    const cleaned = current.trim().replace(/[°º˚]$/, '').trim()
    if (!cleaned) return
    const parsed = Number(cleaned)
    if (!Number.isFinite(parsed) || Math.abs(parsed - paintRef.current.angle) < 1e-9) return
    write(setGradientAngle(paintRef.current, parsed, nodeSize))
  }
  const commitStopOffsetDraft = (expectedIndex?: number) => {
    const current = stopOffsetDraftRef.current
    if (!current || (expectedIndex !== undefined && current.index !== expectedIndex)) return
    setStopOffsetDraft(null)
    const cleaned = current.value.trim().replace(/%$/, '').trim()
    if (!cleaned) return
    const parsed = Number(cleaned)
    if (Number.isFinite(parsed)) setStopOffset(current.index, parsed)
  }
  const setStopOpacity = (index: number, percent: number) => {
    if (!Number.isFinite(percent)) return
    const clamped = Math.max(0, Math.min(100, percent))
    const stops = stopsRef.current.map((entry, at) => at === index
      ? { ...entry, color: withPickerOpacity(entry.color, String(clamped), documentSpace) }
      : entry)
    updateStops(stops, index)
  }
  const commitStopOpacityDraft = (expectedIndex?: number) => {
    const current = stopOpacityDraftRef.current
    if (!current || (expectedIndex !== undefined && current.index !== expectedIndex)) return
    const cleaned = current.value.trim().replace(/%$/, '').trim()
    if (!cleaned) { setStopOpacityDraft(null); return }
    const parsed = Number(cleaned)
    setStopOpacityDraft(null)
    if (Number.isFinite(parsed)) setStopOpacity(current.index, parsed)
  }
  const setStopHex = (index: number, text: string) => {
    const sourceStop = stopsRef.current[index]
    if (!sourceStop) return
    const nextColor = commitPaintReadout(text, sourceStop.color, documentSpace)
    if (!validColor(nextColor, managed) || nextColor === sourceStop.color) return
    const stops = stopsRef.current.map((entry, at) => at === index ? { ...entry, color: nextColor } : entry)
    updateStops(stops, index)
  }
  const commitStopHexDraft = (expectedIndex?: number) => {
    const current = stopHexDraftRef.current
    if (!current || (expectedIndex !== undefined && current.index !== expectedIndex)) return
    setStopHexDraft(null)
    const cleaned = current.value.trim()
    if (cleaned) setStopHex(current.index, cleaned)
  }
  const distribute = (index: number) => {
    const { ordered, index: at } = sortedStops(stopsRef.current, index)
    if (ordered.length < 3) return
    const last = ordered.length - 1, start = ordered[0].offset, distance = ordered[last].offset - start
    updateStops(ordered.map((entry, i) => {
      if (i === 0 || i === last) return entry
      const offset = start + distance * i / last
      return offset === entry.offset ? entry : { ...entry, offset }
    }), at)
  }
  const removeStop = (index: number) => {
    const stops = stopsRef.current
    if (stops.length > 2) updateStops(stops.filter((_, i) => i !== index), Math.max(0, index - 1))
  }
  const openStopMenu = (index: number, x: number, y: number) => {
    const stop = stopsRef.current[index]
    if (!stop) return
    setStopAt(index)
    // The stop menu is fixed inside the scaled popover, so that transformed
    // ancestor owns its coordinates: clamp on the visual viewport with the
    // scaled menu size, then convert into the popover's unscaled space (#4725).
    const scale = bodyPortalScale()
    const clampedX = Math.max(8, Math.min(x, window.innerWidth - 202 * scale))
    const clampedY = Math.max(8, Math.min(y, window.innerHeight - 140 * scale))
    const hostBox = scale === 1 ? null : bar.current?.closest('.property-color-popover')?.getBoundingClientRect()
    setStopMenu({ index, stop,
      x: hostBox ? (clampedX - hostBox.left) / scale : clampedX,
      y: hostBox ? (clampedY - hostBox.top) / scale : clampedY })
  }
  const copyStopColor = async (text: string) => {
    try {
      const clipboard = desktopBridge()?.clipboard
      if (clipboard) {
        if ((await clipboard.write({ text })).status !== 'ok') throw new Error('Copy failed')
      } else await navigator.clipboard.writeText(text)
    } catch { editor?.notify(en ? 'Could not copy color' : '无法拷贝颜色') }
  }
  const finishGesture = (action: 'commit' | 'cancel', pointerId?: number) => {
    if (pointerId !== undefined && stopDrag.current !== null && stopDrag.current.pointer !== pointerId) return
    const owner = gestureOwner.current
    gestureOwner.current = null
    stopDrag.current = null
    if (owner === null || editor?.sessionGeneration !== owner || !editor.interactionActive) return
    if (action === 'cancel') {
      setDraft({})
      editor.cancel()
    } else editor.commit()
  }
  const commitStop = (index: number, pointer: number, clientX?: number) => {
    const active = stopDrag.current
    if (!active || active.index !== index || active.pointer !== pointer) return
    stopDrag.current = null
    if (editor && (editor.sessionGeneration !== gestureOwner.current || !editor.interactionActive)) return
    if (!active.moved && (clientX === undefined || Math.abs(clientX - active.origin) < 1)) {
      finishGesture('commit')
      return
    }
    const stops = stopsRef.current.map((entry, at) =>
      at === index && clientX !== undefined ? { ...entry, offset: offsetAt(clientX) } : entry)
    const placed = sortedStops(stops, index)
    setStopAt(placed.index)
    write(applyGradientStops(paintRef.current, placed.ordered, sketch))
    // Release can dispatch lostpointercapture before the dialog's bubbling
    // pointerup. Close this history transaction while the thumb still owns it.
    finishGesture('commit')
  }
  return <MacColorDialog trigger={trigger} focusOpacity={focusOpacity} preview={false} liveGradient
    color={color} opacity={opacity} valid={validColor(color, managed) && opacityOk(opacity)} error={bindError}
    kind={source.kind}
    targetNodeId={targetNodeId}
    bindingPath={stopBinding.bindingPath}
    bindingKind={stopBinding.node?.kind}
    boundVariableId={stopBinding.boundVariableId}
    variableReadOnly={stopBinding.variableReadOnly}
    onDetachVariable={stopBinding.boundVariableId ? (() => {
      const res = stopBinding.detachVariable()
      setBindError(res.ok ? '' : res.error)
    }) : undefined}
    onUpdateVariable={stopBinding.boundVariableId ? (() => {
      if (!validColor(color, managed)) return
      const res = stopBinding.updateVariable(color)
      setBindError(res.ok ? '' : res.error)
    }) : undefined}
    onRenameVariable={stopBinding.boundVariableId ? (nextName => {
      const res = stopBinding.renameVariable(nextName)
      setBindError(res.ok ? '' : res.error)
    }) : undefined}
    blend={blend}
    onBlend={onBlend}
    onBlendHover={editor && source.id ? (hovered => {
      if (!hovered) { editor.clearTransientPreview(); return }
      editor.setTransientPreview(docDraft => {
        const hit = paintByIdInDraft(docDraft, editor.state.selection, source.id)
        if (hit) hit.paint.blend = hovered
      })
    }) : undefined}
    onPreviewSwatch={editor && source.id ? (hovered => {
      if (!hovered) { editor.clearTransientPreview(); return }
      editor.setTransientPreview(docDraft => {
        const hit = paintByIdInDraft(docDraft, editor.state.selection, source.id)
        if (hit && hit.paint.stops[selected]) {
          hit.paint.stops[selected].color = hovered
          if (selected === 0) hit.paint.color = hovered
        }
      })
    }) : undefined}
    onCreateStyle={onCreateStyle}
    onBindVariable={onBindVariableAt ? (variableId) => onBindVariableAt(variableId, selected) : onBindVariable}
    onGestureStart={() => {
      if (!editor) return
      if (editor.interactionActive || editor.state.busy) return false
      editor.begin('调整渐变')
      if (!editor.interactionActive) return false
      gestureOwner.current = editor.sessionGeneration
    }}
    onGestureEnd={finishGesture}
    onUpdate={patch => {
      if (focusOpacity) {
        let next = paintRef.current
        const draftPatch: { color?: string; opacity?: string } = {}
        if (patch.opacity !== undefined) {
          draftPatch.opacity = patch.opacity
          if (opacityOk(patch.opacity)) next = { ...next, opacity: Math.max(0, Math.min(1, Number(patch.opacity) / 100)) }
        }
        if (patch.color !== undefined) {
          draftPatch.color = patch.color
          if (validColor(patch.color, managed)) {
            const keepOpacity = pickerOpacityPercent(color, documentSpace)
            const parsedNext = parsePickerColor(patch.color)
            const inputNext = parseColorInput(patch.color)
            const explicitAlpha = parsedNext?.alpha !== undefined || inputNext?.opacity !== undefined
            const appliedColor = explicitAlpha ? patch.color : withPickerOpacity(patch.color, keepOpacity, documentSpace)
            if (validColor(appliedColor, managed)) {
              const stops = next.stops.map((item, index) => index === selected ? { ...item, color: appliedColor } : item)
              next = applyGradientStops(next, stops, sketch)
            }
          }
        }
        setDraft(value => ({ ...value, ...draftPatch }))
        if (next !== paintRef.current) write(next)
        return
      }
      const nextColor = patch.color ?? color
      const nextOpacity = patch.opacity ?? opacity
      setDraft(value => ({ ...value, ...patch }))
      const next = paintRef.current
      let appliedColor: string | null = null
      if (patch.color !== undefined) {
        if (validColor(nextColor, managed)) {
          if (patch.opacity !== undefined) {
            if (opacityOk(nextOpacity)) appliedColor = withPickerOpacity(nextColor, nextOpacity, documentSpace)
          } else {
            const parsedNext = parsePickerColor(nextColor)
            const inputNext = parseColorInput(nextColor)
            const explicitAlpha = parsedNext?.alpha !== undefined || inputNext?.opacity !== undefined
            appliedColor = explicitAlpha ? nextColor : withPickerOpacity(nextColor, opacity, documentSpace)
          }
        }
      } else if (patch.opacity !== undefined && opacityOk(nextOpacity)) {
        appliedColor = withPickerOpacity(color, nextOpacity, documentSpace)
      }
      if (appliedColor !== null && validColor(appliedColor, managed)) {
        const stops = next.stops.map((item, index) => index === selected ? { ...item, color: appliedColor } : item)
        write(applyGradientStops(next, stops, sketch))
      }
    }}
    onComposition={() => {}}
    onCommit={() => { commitAngleDraft(); commitStopHexDraft(); commitStopOpacityDraft(); commitStopOffsetDraft(); onClose(); return true }}
    onCancel={onClose}
    onUndo={editor ? () => { setAngleDraft(null); setStopOffsetDraft(null); setStopOpacityDraft(null); setStopHexDraft(null); setDraft({}); editor.undo() } : undefined}
    onSample={() => {
      if (!editor) return
      const index = selected
      const generation = editor.sessionGeneration
      const page = editor.state.page
      const selection = editor.state.selection.join('\n')
      sampling.current?.abort()
      const beforePaint = paintRef.current
      const beforeStops = beforePaint.stops
      const paintId = beforePaint.id
      const controller = new AbortController()
      sampling.current = controller
      const scopeMatches = () => editor.sessionGeneration === generation && editor.state.page === page &&
        editor.state.selection.join('\n') === selection
      void requestCanvasColor(editor, controller.signal, undefined, {
        onPreview: previewColor => {
          if (controller.signal.aborted || !scopeMatches()) return
          const current = paintRef.current
          const stops = current.stops.map((item, at) => at === index ? { ...item, color: previewColor } : item)
          const next = { ...current, stops, color: stops[0]?.color ?? previewColor }
          // Live sampling previews through the non-destructive transient plane so
          // the document revision stays stable across drag samples; accepting
          // commits once through onChange, cancelling clears without history.
          paintRef.current = next
          stopsRef.current = stops
          setDraft({ color: previewColor })
          editor.setTransientPreview(docDraft => {
            const hit = paintByIdInDraft(docDraft, editor.state.selection, paintId)
            if (!hit || hit.isFill !== (channel === 'fill')) return
            const sampledStop = hit.paint.stops[index]
            if (!sampledStop) return
            sampledStop.color = previewColor
            if (index === 0) hit.paint.color = previewColor
          })
        },
        onCancelPreview: () => {
          if (editor.sessionGeneration !== generation) return
          if (!controller.signal.aborted) setDraft({})
          paintRef.current = beforePaint
          stopsRef.current = beforeStops
          editor.clearTransientPreview()
        },
      }).then(result => {
        if (controller.signal.aborted || !scopeMatches()) return
        const picked = sampledColorValue(result)
        const current = paintRef.current
        const stops = current.stops.map((item, at) => at === index ? { ...item, color: picked } : item)
        setDraft({})
        editor.clearTransientPreview()
        write(applyGradientStops(current, stops, sketch))
      }).catch(() => undefined).finally(() => {
        if (sampling.current === controller) sampling.current = null
      })
    }}
    onKind={kindName => {
      if (kindName === source.kind && isEditableGradient(kindName)) return
      onKind(kindName, isEditableGradient(kindName) || kindName === 'mesh' ? { keepOpen: true } : undefined)
    }}
    onVideo={onVideo ? () => { onClose(); onVideo() } : undefined}
    leading={<>
      <GradientPresetStrip doc={editor?.state.doc} paint={source} onApply={preset => write(applyGradientPreset(paintRef.current, preset))} />
      {sketch && <label className="popover-gradient-interpolation">
        <span>{en ? 'Interpolation' : '插值方法'}</span>
        <AppSelect<GradientInterpolationMode>
          ariaLabel={en ? 'Gradient interpolation' : '渐变插值'}
          value={gradientInterpolationMode(source)}
          triggerTestId="gradient-interpolation-select"
          menuTestId="gradient-interpolation-menu"
          options={[
            { value: 'classic', label: en ? 'Classic' : '经典' },
            { value: 'oklab', label: en ? 'Perceptual' : '感知' },
            { value: 'oklch', label: en ? 'Vibrant' : '鲜艳' },
          ]}
          onChange={mode => {
            rememberGradientInterpolation(mode)
            write(applyGradientInterpolation(paintRef.current, mode, sketch))
          }}
        />
      </label>}
      <div className="popover-gradient-tools">
      <div ref={bar} className="gradient-preview gradient-stop-bar" data-testid="popover-gradient-stops" role="listbox" aria-label={tr('色标')}
        style={{ background: `linear-gradient(90deg${gradientCssInterpolation(source.colorInterpolation)},${[...source.stops].sort((a, b) => a.offset - b.offset).map(item => `${item.color} ${item.offset * 100}%`).join(',')})` }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return
          const current = paintRef.current
          if ((event.target as Element).closest('button') || current.stops.length >= MAX_GRADIENT_STOPS) return
          const offset = offsetAt(event.clientX)
          const sampled = gradientStopColor(current.stops, offset, current.colorInterpolation, documentSpace)
          const stops = [...current.stops, { offset, color: sampled }]
          const placed = sortedStops(stops, stops.length - 1)
          setStopAt(placed.index)
          setDraft({})
          write(applyGradientStops(current, placed.ordered, sketch))
        }}>
        {source.stops.map((item, index) => <button type="button" key={index} className="gradient-stop-thumb" aria-pressed={index === selected}
          aria-label={`${tr('选择色标')} ${index + 1}`} style={{ left: `${item.offset * 100}%`, background: item.color }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return
            if (editor && gestureOwner.current === null) return
            stopDrag.current = { index, pointer: event.pointerId, origin: event.clientX, moved: false }
            setStopAt(index)
            event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture?.(event.pointerId)
          }}
          onPointerMove={event => { if (event.isPrimary && stopDrag.current?.index === index && stopDrag.current.pointer === event.pointerId) {
            if (editor && (editor.sessionGeneration !== gestureOwner.current || !editor.interactionActive)) return
            if (!stopDrag.current.moved && Math.abs(event.clientX - stopDrag.current.origin) < 1) return
            stopDrag.current.moved = true
            const stops = stopsRef.current.map((entry, at) => at === index ? { ...entry, offset: offsetAt(event.clientX) } : entry)
            write(applyGradientStops(paintRef.current, stops, sketch))
          } }}
          onPointerUp={event => {
            if (!event.isPrimary) return
            event.stopPropagation()
            commitStop(index, event.pointerId, event.clientX)
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onPointerCancel={event => {
            event.stopPropagation()
            if (stopDrag.current?.pointer === event.pointerId) finishGesture('cancel')
          }}
          onLostPointerCapture={event => {
            if (event.currentTarget.hasPointerCapture?.(event.pointerId)) return
            if (stopDrag.current?.pointer === event.pointerId) finishGesture('cancel', event.pointerId)
          }}
          onDoubleClick={() => placeStop(index, '=')}
          onContextMenu={event => {
            event.preventDefault()
            event.stopPropagation()
            openStopMenu(index, event.clientX, event.clientY)
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Backspace' || event.key === 'Delete') {
              event.preventDefault()
              event.stopPropagation()
              if (!event.repeat && stopsRef.current.length > 2) removeStop(index)
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              event.stopPropagation()
              const step = event.shiftKey ? 0.1 : 0.01
              nudgeStop(index, event.key === 'ArrowLeft' ? -step : step)
            } else if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
              event.preventDefault()
              event.stopPropagation()
              const anchor = event.currentTarget.getBoundingClientRect()
              openStopMenu(index, anchor.left, anchor.bottom)
            } else if (!event.altKey && !event.ctrlKey && !event.metaKey && /^[=0-9]$/.test(event.key)) {
              event.preventDefault()
              event.stopPropagation()
              placeStop(index, event.key)
            }
          }} />)}
      </div>
      <button type="button" aria-label={spread ? (en ? 'Distribute Stops' : '均匀分布色标') : tr('翻转渐变')}
        title={spread ? (en ? 'Distribute Stops' : '均匀分布色标') : tr('翻转渐变')}
        disabled={spread && source.stops.length < 3} onClick={() => {
        if (spread) { distribute(selected); return }
        const flipped = flipGradientStops(source.stops, selected)
        setStopAt(flipped.selectedIndex ?? selected)
        setDraft({})
        write(applyGradientStops(source, flipped.stops, sketch))
      }}>{spread ? '↔' : '⇄'}</button>
      <button type="button" aria-label={tr('旋转渐变 90°')} title={tr('旋转渐变 90°')}
        onClick={() => write(rotateGradientPaint(paintRef.current, 90, nodeSize))}>↻</button>
      <button type="button" aria-label={tr('删除色标')} title={tr('删除色标')} disabled={source.stops.length <= 2}
        onClick={() => removeStop(selected)}>–</button>
      {showAngle && <div className="popover-gradient-angle">
        <AngleDial
          value={source.angle}
          label={tr('渐变角度旋钮')}
          editor={editor}
          historyLabel="渐变角度"
          onGestureEnd={editor ? outcome => finishGesture(outcome) : undefined}
          onChange={angle => write(setGradientAngle(paintRef.current, angle, nodeSize))}
        />
        <span className="popover-gradient-angle-field">
          <input
            ref={angleInput}
            className="popover-gradient-angle-input"
            aria-label={tr('渐变角度')}
            inputMode="decimal"
            value={angleDraft ?? String(Math.round(source.angle * 100) / 100)}
            onChange={event => setAngleDraft(event.target.value)}
            onBlur={() => commitAngleDraft()}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                event.stopPropagation()
                commitAngleDraft()
                event.currentTarget.blur()
                return
              }
              if (event.key === 'Escape' && angleDraftRef.current !== null) {
                event.preventDefault()
                event.stopPropagation()
                setAngleDraft(null)
                event.currentTarget.blur()
                return
              }
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault()
                event.stopPropagation()
                const step = event.shiftKey ? 15 : event.altKey ? 0.1 : 1
                const cleaned = angleDraftRef.current?.trim().replace(/[°º˚]$/, '').trim()
                const parsed = cleaned ? Number(cleaned) : Number.NaN
                const base = Number.isFinite(parsed) ? parsed : paintRef.current.angle
                const next = Math.round((base + (event.key === 'ArrowUp' ? step : -step)) * 100) / 100
                setAngleDraft(null)
                write(setGradientAngle(paintRef.current, next, nodeSize))
              }
            }}
          />
          <span className="popover-gradient-angle-unit" aria-hidden="true">°</span>
        </span>
      </div>}
      {stopMenu && <div ref={menu} role="menu" aria-label={en ? 'Gradient stop' : '渐变色标'}
        className="gradient-stop-context-menu" style={{ left: stopMenu.x, top: stopMenu.y }}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hideStopMenu(true); return }
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
          const from = buttons.indexOf(document.activeElement as HTMLButtonElement)
          event.preventDefault()
          event.stopPropagation()
          buttons[(from + buttons.length + (event.key === 'ArrowUp' ? -1 : 1)) % buttons.length]?.focus()
        }}>
        {([
          [en ? 'Place at Midpoint' : '放在中点', menuIndex <= 0 || menuIndex >= source.stops.length - 1, () => placeStop(stopMenu.index, '=')],
          [en ? 'Distribute Stops' : '均匀分布色标', source.stops.length < 3, () => distribute(stopMenu.index)],
          [en ? 'Copy Color Value' : '拷贝颜色值', false, () => void copyStopColor(stopMenu.stop.color)],
          [tr('删除色标'), source.stops.length <= 2, () => removeStop(stopMenu.index)],
        ] as const).map(([label, disabled, action]) => <button key={label} type="button" role="menuitem"
          disabled={disabled} onClick={() => {
            hideStopMenu(true)
            if (stopsRef.current[stopMenu.index] === stopMenu.stop) action()
          }}>{label}</button>)}
      </div>}
    </div>
    <div className="popover-gradient-stop-list" data-testid="gradient-stop-list" role="list" aria-label={tr('色标')}>
      <div className="popover-gradient-stop-head" aria-hidden="true">
        <span>{tr('偏移 %')}</span><span>{tr('颜色')}</span><span>{tr('不透明度 %')}</span><span>{tr('删除')}</span>
      </div>
      {source.stops.map((item, index) => {
        const rowPath = bindingPathAt?.(index)
        const rowVarId = targetNodeId && rowPath ? editor?.state.doc.nodes[targetNodeId]?.bindings?.[rowPath] : undefined
        const rowVar = rowVarId ? editor?.state.doc.designSystem?.variables[rowVarId] : undefined
        return <div key={index} className="popover-gradient-stop-row" data-testid="gradient-stop-row"
        data-selected={index === selected ? 'true' : undefined} data-bound-variable={rowVarId} role="listitem" onPointerDown={() => setStopAt(index)}>
        <input type="number" className="popover-gradient-stop-offset" aria-label={`${tr('偏移 %')} ${index + 1}`} title={tr('偏移 %')}
          min={0} max={100} step={1}
          value={stopOffsetDraft?.index === index ? stopOffsetDraft.value : Math.round(item.offset * 1000) / 10}
          onChange={event => setStopOffsetDraft({ index, value: event.target.value })}
          onBlur={() => commitStopOffsetDraft(index)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              commitStopOffsetDraft(index)
              event.currentTarget.blur()
            } else if (event.key === 'Escape' && stopOffsetDraftRef.current?.index === index) {
              event.preventDefault()
              event.stopPropagation()
              setStopOffsetDraft(null)
              event.currentTarget.blur()
            }
          }} />
        <span className="popover-gradient-stop-color-field">
          <button type="button" className="popover-gradient-stop-color" aria-label={`${tr('色标')} ${index + 1}`} title={rowVar ? `${rowVar.name} · ${item.color}` : item.color}
            aria-pressed={index === selected} style={{ background: item.color }} onClick={() => setStopAt(index)} />
          {rowVar && <span className="popover-gradient-stop-variable" title={`${rowVar.name} · ${item.color}`}>{rowVar.name}</span>}
          <input type="text" className="popover-gradient-stop-hex" aria-label={`${tr('色标 HEX')} ${index + 1}`} title={tr('色标 HEX')}
            spellCheck={false} value={stopHexDraft?.index === index ? stopHexDraft.value : gradientStopHex(item.color)}
            onChange={event => setStopHexDraft({ index, value: event.target.value })}
            onBlur={() => commitStopHexDraft(index)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                event.stopPropagation()
                commitStopHexDraft(index)
                event.currentTarget.blur()
              } else if (event.key === 'Escape' && stopHexDraftRef.current?.index === index) {
                event.preventDefault()
                event.stopPropagation()
                setStopHexDraft(null)
                event.currentTarget.blur()
              }
            }} />
        </span>
        <input type="number" className="popover-gradient-stop-opacity" aria-label={`${tr('不透明度 %')} ${index + 1}`} title={tr('不透明度 %')}
          min={0} max={100} step={1}
          value={stopOpacityDraft?.index === index ? stopOpacityDraft.value : Math.round(Number(pickerOpacityPercent(item.color, documentSpace)) * 10) / 10}
          onChange={event => setStopOpacityDraft({ index, value: event.target.value })}
          onBlur={() => commitStopOpacityDraft(index)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              commitStopOpacityDraft(index)
              event.currentTarget.blur()
            } else if (event.key === 'Escape' && stopOpacityDraftRef.current?.index === index) {
              event.preventDefault()
              event.stopPropagation()
              setStopOpacityDraft(null)
              event.currentTarget.blur()
            }
          }} />
        <button type="button" className="popover-gradient-stop-delete" aria-label={`${tr('删除色标')} ${index + 1}`} title={tr('删除色标')}
          disabled={source.stops.length <= 2} onClick={() => removeStop(index)}><Trash2 size={12} /></button>
      </div>})}
    </div>
  </>}
  />
}

const kindLabel = { solid: '纯色', linear: '线性渐变', radial: '径向渐变', angular: '角度渐变', diamond: '菱形渐变', mesh: '网格渐变', image: '图片', pattern: '图案', shader: '着色器' } as const

function typeIcon(id: string) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }
  if (id === 'solid') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /></svg>
  if (id === 'linear') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M4 12 12 4" /></svg>
  if (id === 'radial') return <svg {...common}><circle cx="8" cy="8" r="5.2" /><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" /></svg>
  if (id === 'angular') return <svg {...common}><path d="M8 2.8A5.2 5.2 0 1 1 2.8 8" /><path d="M8 8h5.2" /></svg>
  if (id === 'diamond') return <svg {...common}><path d="M8 2.2 13.8 8 8 13.8 2.2 8Z" /></svg>
  if (id === 'mesh') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 8h11M8 2.5v11" /><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" /></svg>
  if (id === 'image') return <svg {...common}><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="m4 11 2.4-2.4L9 11l1.4-1.4L13 11" /><circle cx="6" cy="6.2" r=".8" fill="currentColor" stroke="none" /></svg>
  if (id === 'pattern') return <svg {...common}><rect x="2.5" y="2.5" width="4.5" height="4.5" rx=".8" fill="currentColor" stroke="none" /><rect x="9" y="2.5" width="4.5" height="4.5" rx=".8" /><rect x="2.5" y="9" width="4.5" height="4.5" rx=".8" /><rect x="9" y="9" width="4.5" height="4.5" rx=".8" fill="currentColor" stroke="none" /></svg>
  if (id === 'video') return <svg {...common}><rect x="2.2" y="4" width="8.2" height="8" rx="1.2" /><path d="M10.4 6.5 13.8 5v6l-3.4-1.5Z" /></svg>
  if (id === 'variables') return <svg {...common}><circle cx="8" cy="8" r="5.2" /><path d="M8 2.8v10.4" /></svg>
  return <svg {...common}><circle cx="8" cy="8" r="5.2" /><path d="m4.4 11.6 7.2-7.2" /></svg>
}

function dropperIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2"><path d="m9.2 2.6 4.2 4.2M8.2 3.6 3.4 8.4a2 2 0 0 0 0 2.8l.4.4-2.2 2.2M6.6 8.8 10.8 4.6" /></svg>
}
