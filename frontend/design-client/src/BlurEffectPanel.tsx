import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeftRight, GripVertical, Move, RotateCw, Waves, X } from 'lucide-react'
import { AppSelect } from './AppSelect'
import { changeBlurStopRadius, insertBlurStop, isMotionZoomBlur, progressiveExceedsUniformMax, removeBlurStop, setMotionZoomMode, setProgressiveMode, setProgressiveRadius, setSketchBlurMode } from './blur-settings'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { NumberField } from './fields'
import { AngleDial } from './AngleDial'
import { floatingChromeTop, placeInspectorPopover } from './figma-toolbar-layout'
import { inspectorPopoverScale, shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'
import { isEffectivelyLocked } from './layer-lock'
import type { LiveBlur } from './live-blur'
import { defaultColorControls, MAX_BLUR_STOPS, type DesignNode, type Effect } from './model'
import { PendingEditContext } from './pending-edit-context'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { UnitNumberField } from './UnitNumberField'
import type { StyleDrag } from './StylePropertyRow'

const NOOP_SUBSCRIBE = () => () => {}

type SketchBlurKindOption = 'gaussian-blur' | 'motion-blur' | 'zoom-blur' | 'background-blur'

export type SketchBlurTypeSelector = {
  ariaLabel: string
  value: SketchBlurKindOption
  options: readonly { value: SketchBlurKindOption; label: string; disabled?: boolean }[]
  onChange: (value: SketchBlurKindOption) => void
}

function SketchBlurModeIcon({ mode }: { mode: 'uniform' | 'linear' | 'radial' }) {
  if (mode === 'uniform') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    )
  }
  if (mode === 'linear') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.3" />
        <line x1="4.5" y1="5.5" x2="11.5" y2="5.5" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.35" />
        <line x1="4.5" y1="8" x2="11.5" y2="8" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.65" />
        <line x1="4.5" y1="10.5" x2="11.5" y2="10.5" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    )
  }
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

type Props = {
  effect: Effect
  layer: Pick<DesignNode, 'width' | 'height'>
  label: string
  editor?: Editor
  nodeId?: string
  disabled?: boolean
  sketchModes?: boolean
  sketchBlurType?: SketchBlurTypeSelector
  leadingCheck?: ReactNode
  blurStopIndex?: number
  onSelectBlurStop?: (index: number) => void
  styleScale: number
  coordinateScale: [number, number]
  styleDescription?: string
  openOnCreate: boolean
  onOpened: () => void
  editing?: boolean
  readout?: LiveBlur
  onEdit?: (editing: boolean) => void
  onChange: (label: string, apply: (effect: Effect) => void) => void
  actions: ReactNode
  fillNotice?: ReactNode
  drag?: StyleDrag
  dragLabel?: string
}

export function BlurEffectPanel({
  effect, layer, label, editor: editorProp, nodeId, disabled = false, sketchModes, sketchBlurType, leadingCheck, blurStopIndex, onSelectBlurStop, styleScale, coordinateScale, styleDescription, openOnCreate,
  onOpened, editing, readout, onEdit, onChange, actions, fillNotice, drag, dragLabel,
}: Props) {
  const { tr, locale } = usePropertyText()
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const editorReadOnly = useEditorReadOnly(editor)
  const editorBlocked = useSyncExternalStore(
    editor?.subscribe ?? NOOP_SUBSCRIBE,
    () => {
      if (!editor) return false
      const { doc, page, busy } = editor.state
      if (editor.readOnly || busy || isProtectedPage(doc, page)) return true
      if (!nodeId || !doc.nodes[nodeId]) return false
      const parents = editor.parentMap(doc)
      if (protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, parents)) !== null) return true
      return Boolean(sketchModes && isEffectivelyLocked(doc, nodeId, parents))
    },
    () => false,
  )
  const controlsDisabled = Boolean(disabled || editorReadOnly || editorBlocked)
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const edit = useRef(onEdit)
  edit.current = onEdit
  const [open, setOpen] = useState(openOnCreate)
  const [presentation, setPresentation] = useState(0)
  const motion = isMotionZoomBlur(effect.kind)
  const zoom = effect.kind === 'zoom-blur'
  const gradient = effect.gradientBlur
  const hasHandles = !controlsDisabled && effect.visible && !!(gradient || zoom)
  const hadHandles = useRef(false)
  const wasEditing = useRef(false)

  useEffect(() => {
    if (editing) {
      wasEditing.current = true
    } else if (wasEditing.current) {
      wasEditing.current = false
      hadHandles.current = false
      if (hasHandles) setOpen(false)
    }
  }, [editing, hasHandles])

  useEffect(() => () => {
    if (hadHandles.current) edit.current?.(false)
  }, [])

  useEffect(() => {
    if (openOnCreate) {
      setOpen(true)
      onOpened()
    }
  }, [openOnCreate, onOpened])

  useEffect(() => {
    if (hadHandles.current !== (open && hasHandles)) {
      hadHandles.current = open && hasHandles
      if (!hadHandles.current) wasEditing.current = false
      edit.current?.(hadHandles.current)
    }
  }, [open, hasHandles])

  const close = (restoreFocus = false) => {
    edit.current?.(false)
    setOpen(false)
    setPresentation(value => value + 1)
    if (restoreFocus) button.current?.focus()
  }

  useLayoutEffect(() => {
    if (!open) return
    const panel = popup.current
    const trigger = button.current
    if (!panel || !trigger) return
    panel.showPopover?.()
    const position = () => {
      const box = trigger.getBoundingClientRect()
      const { scale, toCss, toSizeCss } = inspectorPopoverScale(panel)
      // The Figma tool pill and its view/zoom cluster are fixed to the canvas
      // bottom. Measure the rendered chrome so this popover stops above it
      // instead of covering the controls at short window heights (#2958).
      const chrome = [...document.querySelectorAll<HTMLElement>(
        '.canvas-workspace > .figma-workspace-tools.floating-toolbar, ' +
        '.canvas-workspace > .figma-workspace-tools.floating-toolbar .figma-view-tools, ' +
        '.canvas-workspace > .figma-help-trigger')].map(element => element.getBoundingClientRect())
      const placement = placeInspectorPopover({
        trigger: box,
        panel: { width: panel.offsetWidth * scale, height: Math.max(panel.scrollHeight, panel.offsetHeight) * scale },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        chromeTop: floatingChromeTop(window.innerHeight, chrome),
      })
      panel.style.maxHeight = `${toSizeCss(placement.maxHeight)}px`
      panel.style.left = `${toCss(placement.left)}px`
      panel.style.top = `${toCss(placement.top)}px`
    }
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Element) ||
          trigger.contains(event.target) || panel.contains(event.target) ||
          event.target.closest('[data-testid="blur-edit-handles"], .app-select-menu, .editable-context-menu, .canvas-context-menu')) return
      close()
    }
    const escape = (event: KeyboardEvent) => {
      if (shouldYieldInspectorPopoverEscape(event, { editor, panel })) return
      // Canvas handles its own Escape while a drag is active, including rollback.
      // When the settings popover owns focus, consume the key so the global
      // canvas handler cannot clear the selection and unmount the inspector.
      if (panel.contains(document.activeElement)) {
        event.preventDefault()
        event.stopPropagation()
        close(true)
      } else {
        close()
      }
    }
    const onWindowBlur = () => close()
    position()
    const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position)
    size?.observe(panel)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      size?.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('blur', onWindowBlur)
      if (panel.hidePopover && panel.matches(':popover-open')) panel.hidePopover()
    }
  }, [open, editor])

  const commitChange = (historyLabel: string, apply: (draft: Effect) => void): boolean => {
    if (controlsDisabled) return false
    let applied = false
    const versionBefore = editor?.state.version
    if (editor) editor.lastChangeOutcome = 'idle'
    onChange(historyLabel, draft => {
      applied = true
      apply(draft)
    })
    if (!applied) return false
    if (editor && (editor.lastChangeOutcome === 'rejected' || editor.state.version === versionBefore)) return false
    return true
  }

  const name = tr(label)
  const rawSettings = `${label} · 设置`
  const translatedSettings = tr(rawSettings)
  const settings = translatedSettings === rawSettings && name !== label ? `${name} settings` : translatedSettings
  const radiusField = (label: string, value: number, change: (effect: Effect, value: number) => void, resetValue = 8) =>
    <UnitNumberField label={tr(label)} historyLabel={label} diagnosticFamily={2} unit="length"
      sliderLabel={motion || sketchModes ? '模糊强度滑块' : undefined} sliderResetValue={resetValue * styleScale} unitScale={styleScale} unitDescription={styleDescription} min={0} max={1000} value={value}
      disabled={controlsDisabled}
      onChange={number => { commitChange(label, draft => change(draft, number)) }} />
  const ramp = gradient?.sketch
  const activeStop = ramp ? Math.min(blurStopIndex ?? 0, ramp.stops.length - 1) : 0
  const rampMode = ramp?.shape ?? (gradient ? 'linear' : 'uniform')
  const addStop = (offset: number) => {
    if (controlsDisabled) return
    let added: number | undefined
    const committed = commitChange('添加模糊停靠点', draft => {
      const stops = draft.gradientBlur?.sketch?.stops
      if (stops) added = insertBlurStop(stops, offset)
    })
    if (committed && added !== undefined) onSelectBlurStop?.(added)
  }
  return <div className="blur-effect" onDragOver={drag?.over} onDrop={drag?.drop}>
    <div className="blur-effect-row">
      {drag && <span draggable={!controlsDisabled} tabIndex={controlsDisabled ? -1 : 0} className="sketch-style-grip" title={dragLabel} aria-label={dragLabel}
        role="button" aria-disabled={controlsDisabled || undefined} onDragStart={controlsDisabled ? undefined : drag.start} onDrag={controlsDisabled ? undefined : drag.drag} onDragEnd={drag.end} onKeyDown={controlsDisabled ? undefined : drag.keyDown}><GripVertical size={14} aria-hidden /></span>}
      {leadingCheck}
      <button type="button" ref={button} className="blur-settings-trigger"
        aria-expanded={open} aria-haspopup="dialog" aria-controls={id} aria-label={settings}
        onClick={() => open ? close() : setOpen(true)}>
        {motion ? <Move size={14} /> : <Waves size={14} />}
        <span>{name}</span>
      </button>
      {actions}
    </div>
    {fillNotice}
    <div ref={popup} id={id} popover="manual" className="glass-settings-popover blur-settings-popover"
      role="dialog" aria-label={settings} hidden={!open}>
      {open && <>
      <div className="glass-settings-header">
        {sketchBlurType ? (
          <AppSelect<SketchBlurKindOption>
            className="blur-type-select"
            ariaLabel={sketchBlurType.ariaLabel}
            disabled={controlsDisabled}
            value={sketchBlurType.value}
            options={sketchBlurType.options}
            onChange={nextKind => {
              if (controlsDisabled) return
              sketchBlurType.onChange(nextKind)
            }}
          />
        ) : (
          <strong>{name}</strong>
        )}
        <button type="button" aria-label={tr('关闭')} onClick={() => close(true)}><X size={15} /></button>
      </div>
      <div key={presentation} className="blur-settings-body effect-fields">
        <div className={`blur-settings-modes${!motion && sketchModes ? ' blur-settings-modes-icons' : ''}`} role="group" aria-label={tr('模糊模式')}>
          {motion ? (['motion-blur', 'zoom-blur'] as const).map(kind =>
            <button type="button" key={kind} disabled={controlsDisabled} aria-pressed={effect.kind === kind} onClick={() =>
              commitChange('模糊模式', draft => setMotionZoomMode(draft, kind))}>
              {kind === 'motion-blur' ? tr('运动') : locale === 'en' ? 'Zoom' : '缩放'}
            </button>
          ) : sketchModes ? (['uniform', 'linear', 'radial'] as const).map(mode => {
            const modeLabel = tr({ uniform: '均匀', linear: '线性渐进', radial: '径向渐进' }[mode])
            return (
              <button type="button" key={mode} disabled={controlsDisabled} aria-pressed={rampMode === mode}
                aria-label={modeLabel} title={modeLabel} data-blur-mode={mode} onClick={() =>
                  commitChange('模糊模式', draft => setSketchBlurMode(draft, mode, layer.width, layer.height))}>
                <SketchBlurModeIcon mode={mode} />
              </button>
            )
          }) : ([false, true] as const).map(progressive =>
            <button type="button" key={String(progressive)} aria-pressed={!!gradient === progressive}
              disabled={controlsDisabled || (!progressive && progressiveExceedsUniformMax(effect))}
              onClick={() => commitChange('模糊模式', draft => setProgressiveMode(draft, progressive, layer.width, layer.height))}>
              {tr(progressive ? '渐进' : '均匀')}
            </button>
          )}
        </div>
        {ramp ? <>
          <div className="sketch-blur-ramp">
            <button type="button" disabled={controlsDisabled} aria-label={tr('反转模糊')} title={tr('反转模糊')} onClick={() => {
              commitChange('反转模糊', draft => {
                const stops = draft.gradientBlur?.sketch?.stops
                if (stops) { stops.reverse(); for (const stop of stops) stop.offset = 1 - stop.offset }
              })
            }}><ArrowLeftRight size={14} /></button>
            <div className="sketch-blur-stop-track" role="group" aria-label={tr('模糊停靠点')} onClick={event => {
              if (controlsDisabled) return
              const box = event.currentTarget.getBoundingClientRect()
              if (box.width > 0 && event.target === event.currentTarget) addStop(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)))
            }}>
              {ramp.stops.map((stop, index) => (
                <button type="button" key={index}
                  style={{ left: Math.min(100, Math.max(0, (readout?.blurStopOffsets?.[index] ?? stop.offset) * 100)) + '%',
                    background: `color-mix(in srgb, var(--sketch-effect-accent, var(--workspace-accent)) ${stop.strength * 100}%, var(--workspace-panel))` }}
                  aria-label={`${tr('模糊停靠点')} ${index + 1}`}
                  aria-pressed={activeStop === index}
                  onClick={() => onSelectBlurStop?.(index)} />
              ))}
            </div>
            <button type="button" disabled={controlsDisabled} aria-label={tr('旋转模糊')} title={tr('旋转模糊')} onClick={() =>
              commitChange('旋转模糊', draft => {
                const gradient = draft.gradientBlur
                if (!gradient) return
                const origin = ramp.shape === 'radial' ? gradient.start : [
                  (gradient.start[0] + gradient.end[0]) / 2, (gradient.start[1] + gradient.end[1]) / 2,
                ]
                if (!(layer.width > 0 && layer.height > 0)) return
                // Sketch rotates the normalized field. In a rectangular
                // layer one vertical unit is not one horizontal unit.
                const turn = ([x, y]: [number, number]): [number, number] =>
                  [origin[0] - (y - origin[1]) * layer.width / layer.height,
                    origin[1] + (x - origin[0]) * layer.height / layer.width]
                gradient.start = turn(gradient.start)
                gradient.end = turn(gradient.end)
              })}><RotateCw size={14} /></button>
          </div>
          {radiusField('模糊', effect.radius * ramp.stops[activeStop].strength, (draft, radius) => changeBlurStopRadius(draft, activeStop, radius))}
          <details className="blur-coordinates">
            <summary>{tr('端点坐标')}</summary>
            <NumberField label={tr('停靠点位置 %')} historyLabel="停靠点位置" unit="percent" min={0} max={100} step={.1}
              disabled={controlsDisabled}
              value={(readout?.blurStopOffsets?.[activeStop] ?? ramp.stops[activeStop].offset) * 100}
              onChange={value => commitChange('停靠点位置', draft => {
                const stops = draft.gradientBlur?.sketch?.stops
                if (!stops?.[activeStop]) return
                stops[activeStop].offset = Math.max(stops[activeStop - 1]?.offset ?? 0, Math.min(stops[activeStop + 1]?.offset ?? 1, value / 100))
              })} />
            {ramp.shape === 'radial' && <NumberField label={tr('椭圆半径比')} historyLabel="椭圆半径比" min={0.001} max={1e6} step={.01} disabled={controlsDisabled} value={ramp.ellipse || 1}
              onChange={value => commitChange('椭圆半径比', draft => { if (draft.gradientBlur?.sketch) draft.gradientBlur.sketch.ellipse = value })} />}
            <div className="sketch-blur-stop-actions">
              <button type="button" disabled={controlsDisabled || ramp.stops.length >= MAX_BLUR_STOPS} onClick={() => addStop(.5)}>{tr('添加模糊停靠点')}</button>
              <button type="button" disabled={controlsDisabled || ramp.stops.length <= 2} onClick={() => {
                if (controlsDisabled) return
                let removed = false
                const committed = commitChange('删除模糊停靠点', draft => {
                  if (removeBlurStop(draft, activeStop)) removed = true
                })
                if (committed && removed) onSelectBlurStop?.(Math.min(activeStop, ramp.stops.length - 2))
              }}>{tr('删除模糊停靠点')}</button>
            </div>
          </details>
        </> : gradient ? <>
          {radiusField('起点强度', gradient.startCount * effect.radius, (draft, value) => setProgressiveRadius(draft, 'startCount', value))}
          {radiusField('终点强度', gradient.endCount * effect.radius, (draft, value) => setProgressiveRadius(draft, 'endCount', value))}
          <details className="blur-coordinates">
            <summary>{tr('端点坐标')}</summary>
            {(['start', 'end'] as const).flatMap(endpoint => ([0, 1] as const).map(axis => {
              const anchor = endpoint === 'start' ? '起点' : '终点'
              const coordinate = axis ? 'Y' : 'X'
              const label = `${anchor} ${coordinate}`
              const value = (readout?.gradient ?? gradient)[endpoint][axis]
              return <UnitNumberField key={label} label={`${tr(anchor)} ${coordinate}`}
                historyLabel={label} unit="length" diagnosticFamily={2} unitScale={coordinateScale[axis]}
                min={-1e7} max={1e7} disabled={controlsDisabled} value={value}
                onChange={number => commitChange(label, draft => {
                  if (draft.gradientBlur) draft.gradientBlur[endpoint][axis] = number
                })} />
            }))}
            <label className="check-row">
              <input type="checkbox" disabled={controlsDisabled} checked={gradient.smooth} aria-label={tr('平滑渐变模糊')}
                onChange={event => commitChange('平滑权重', draft => {
                  if (draft.gradientBlur) draft.gradientBlur.smooth = event.currentTarget.checked
                })} />
              {tr('平滑权重')}
            </label>
          </details>
        </> : zoom && effect.zoomBlur ? <>
          <NumberField label={tr('模糊')} historyLabel="缩放模糊强度" diagnosticFamily={2}
            sliderLabel="模糊强度滑块" sliderResetValue={10} unit="length" disabled={controlsDisabled} value={effect.zoomBlur.amount} min={0} max={1000}
            onChange={value => commitChange('缩放模糊强度', draft => { if (draft.zoomBlur) draft.zoomBlur.amount = value })} />
          <details className="blur-coordinates">
            <summary>{tr('缩放模糊焦点')}</summary>
            {([0, 1] as const).map(axis => <NumberField key={axis} label={tr(axis ? '焦点 Y %' : '焦点 X %')}
              historyLabel="缩放模糊焦点" unit="number" diagnosticFamily={2} min={-1e8} max={1e8}
              disabled={controlsDisabled}
              value={(readout?.zoomCenter ?? effect.zoomBlur?.center ?? [0.5, 0.5])[axis] * 100}
              onChange={value => commitChange('缩放模糊焦点', draft => { if (draft.zoomBlur) draft.zoomBlur.center[axis] = value / 100 })} />)}
          </details>
        </> : <>
          {radiusField('模糊', effect.radius, (draft, value) => { draft.radius = value })}
          {motion && <div className="angle-field-row">
            <AngleDial value={effect.motionAngle ?? 0} label={tr('运动模糊角度旋钮')}
              editor={editor} historyLabel="运动模糊方向" disabled={controlsDisabled}
              onChange={value => commitChange('运动模糊方向', draft => { draft.motionAngle = value })} />
            <NumberField label={tr('角度')} historyLabel="运动模糊方向" unit="angle" diagnosticFamily={2}
              disabled={controlsDisabled}
              value={effect.motionAngle ?? 0} min={-1e7} max={1e7}
              onChange={value => commitChange('运动模糊方向', draft => { draft.motionAngle = value })} />
          </div>}
        </>}
        {sketchModes && effect.kind === 'background-blur'
          ? <NumberField label={tr('饱和度')} historyLabel="饱和度" unit="percent" diagnosticFamily={2}
              disabled={controlsDisabled}
              value={((effect.colorControls?.saturation ?? 1) - 1) * 100} min={-100} max={Math.max(100, ((effect.colorControls?.saturation ?? 1) - 1) * 100)}
              onChange={value => commitChange('饱和度', draft => {
                draft.colorControls = { ...(draft.colorControls ?? defaultColorControls()), saturation: 1 + value / 100 }
              })} />
          : !motion && (effect.kind === 'background-blur' || effect.colorControls) && <NumberField label={tr('饱和度')} historyLabel="饱和度" unit="number"
          diagnosticFamily={2} disabled={controlsDisabled} value={effect.colorControls?.saturation ?? 1} min={0} max={4} step={0.05}
          onChange={value => commitChange('饱和度', draft => {
            draft.colorControls = { ...(draft.colorControls ?? defaultColorControls()), saturation: value }
          })} />}
      </div>
      </>}
    </div>
  </div>
}
