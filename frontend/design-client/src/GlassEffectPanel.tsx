import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import { GLASS_DEFAULT_TINT_OPACITY, defaultColorControls, effect, type ColorControls, type DesignNode, type Effect } from './model'
import { NumberField } from './fields'
import { ColorInput } from './ColorInput'
import { splitColorAlpha, combineColorAlpha } from './ColorPickerPopover'
import { UnitNumberField } from './UnitNumberField'
import { AngleDial } from './AngleDial'
import type { UiMode } from './interface-preference'
import { usePropertyText } from './property-interface-messages'
import { inspectorDockLeft } from './ColorPickerPopover'

const sketchDepthScale = 16
const sketchDepthMax = 100
const figmaDepthMax = 1000

const clampNumber = (value: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min

/** Sketch stores depth as a 0..1 optical unit (16 document px); Figma stores
 * document px up to 1000. Clamp reads and writes to the active panel's range
 * so cross-mode documents never show or emit an overflowing value. */
export function glassDepthForDisplay(mode: UiMode, depth: number) {
  const scale = mode === 'sketch' ? 100 / sketchDepthScale : 1
  return clampNumber(depth * scale, 0, mode === 'sketch' ? sketchDepthMax : figmaDepthMax)
}

export function glassDepthForModel(mode: UiMode, shown: number) {
  const scale = mode === 'sketch' ? 100 / sketchDepthScale : 1
  return clampNumber(shown, 0, mode === 'sketch' ? sketchDepthMax : figmaDepthMax) / scale
}

/** Encode the editable tint alpha into the authored color string shared by
 * every backend; opaque and transparent tints stay explicit user choices. */
export function glassTintColor(color: string, alpha = GLASS_DEFAULT_TINT_OPACITY) {
  const clamped = clampNumber(alpha, 0, 1)
  return combineColorAlpha(color || '#ffffff', String(clamped * 100))
}

export function createGlassEffect(mode: UiMode): Effect {
  const preset = effect('glass')
  if (mode === 'sketch') {
    return {
      ...preset, radius: 0, amount: 0, opacity: 1, sketchBackdrop: true,
      glass: { ...preset.glass!, dispersion: 0, material: 'clear' },
    }
  }
  return {
    ...preset, radius: 4, y: 4, opacity: 0.25,
    glass: { depth: 20, refraction: 0.8, dispersion: 0.5, lightAngle: -45, lightIntensity: 0.8 },
  }
}

/** The native actions make an opaque solid lens transmissive. The authored
 * fill stays in the layer and Undo restores it with the effect transaction. */
export function prepareGlassFill(node: DesignNode, mode: UiMode) {
  for (const fill of node.fills) {
    if (fill.kind !== 'solid' || !fill.visible || fill.opacity !== 1) continue
    if (mode === 'sketch') fill.visible = false
    else fill.opacity = 0.1
  }
}

type Props = {
  effect: Effect
  mode: UiMode
  styleScale: number
  styleDescription?: string
  documentSpace?: ColorControls['space']
  openOnCreate: boolean
  onOpened: () => void
  onChange: (apply: (effect: Effect) => void) => void
}

/** Both native apps place glass settings in a panel anchored to the effect. */
export function GlassEffectPanel({ effect: fx, mode, styleScale, styleDescription, documentSpace, openOnCreate, onOpened, onChange }: Props) {
  const { locale, tr } = usePropertyText()
  const id = useId(), button = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const [settingsRevision, setSettingsRevision] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const glass = fx.glass!
  const [specularEnabled, setSpecularEnabled] = useState(glass.lightIntensity !== 0)
  useEffect(() => {
    setSpecularEnabled(glass.lightIntensity !== 0)
  }, [fx.id])
  useEffect(() => {
    if (glass.lightIntensity !== 0) setSpecularEnabled(true)
  }, [glass.lightIntensity])
  const isPopoverOpen = (panel: HTMLElement | null) => {
    try { return !!panel?.matches(':popover-open') } catch { return false }
  }
  const place = useCallback(() => {
    const panel = popup.current
    const anchor = button.current?.getBoundingClientRect()
    if (!panel || !isPopoverOpen(panel) || !anchor) return
    if (!anchor.width || !anchor.height) {
      panel?.hidePopover?.()
      return
    }
    const dockLeft = inspectorDockLeft(anchor.left, window.innerWidth)
    const preferredLeft = (dockLeft === undefined ? anchor.left : dockLeft) - panel.offsetWidth - 8
    panel.style.left = `${Math.max(8, Math.min(preferredLeft, window.innerWidth - panel.offsetWidth - 8))}px`
    panel.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - panel.offsetHeight - 8))}px`
  }, [])
  const open = () => {
    const panel = popup.current
    if (!panel || isPopoverOpen(panel)) return
    setExpanded(true)
    panel.showPopover?.()
    place()
  }
  useEffect(() => {
    if (openOnCreate) { open(); onOpened() }
  }, [openOnCreate])
  useEffect(() => {
    if (!expanded) return
    // Native `popover=auto` light-dismiss closes on Escape; consume the key in
    // capture so the canvas does not clear the selection behind the panel.
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isPopoverOpen(popup.current)) event.stopPropagation()
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [expanded])
  useEffect(() => {
    const panel = popup.current, trigger = button.current
    if (!expanded || !panel || !trigger) return
    place()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    resize?.observe(panel)
    const inspector = trigger.closest('.properties-workspace')
    if (inspector) resize?.observe(inspector)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [expanded, place])
  const changeGlass = (key: 'depth' | 'refraction' | 'dispersion' | 'lightAngle' | 'lightIntensity' | 'bevelSize' | 'splay', value: number) => onChange(effect => {
    if (!effect.glass) return
    if (key === 'splay' && value === 0) delete effect.glass.splay
    else effect.glass[key] = value
  })
  const settings = mode === 'sketch' ? [
    { key: 'refraction', label: '扭曲', factor: 100, sliderLabel: '扭曲滑块', reset: 50 },
    { key: 'depth', label: '深度', factor: 100 / sketchDepthScale, sliderLabel: '深度滑块', reset: 50 * styleScale },
    { key: 'dispersion', label: '色差', factor: 100, sliderLabel: '色差滑块', reset: 0 },
  ] as const : [
    { key: 'lightAngle', label: '光线角度', factor: 1 },
    { key: 'lightIntensity', label: '照明 %', factor: 100 },
    { key: 'refraction', label: '折射 %', factor: 100 },
    { key: 'depth', label: '深度', factor: 1 },
    { key: 'dispersion', label: '色散 %', factor: 100 },
  ] as const
  const frostLabel = mode === 'sketch' ? '模糊' : '磨砂'
  const tintValue = glass.tintColor ?? glassTintColor(splitColorAlpha(fx.color || '#ffffff').color)
  const tintParts = splitColorAlpha(tintValue)
  const tintBase = tintParts.color
  const tintOpacity = clampNumber(Number(tintParts.opacity), 0, 100)
  const tintAlpha = tintOpacity / 100
  // Closed popovers keep no NumberField DOM/subscriptions alive. Static SSR
  // keeps the markup for non-interactive snapshots where no popover can open.
  const mounted = expanded || typeof window === 'undefined'
  return <>
    <button ref={button} type="button" className="glass-settings-trigger"
      aria-haspopup="dialog" aria-expanded={expanded} aria-controls={id} aria-label={tr('玻璃设置')} title={tr('玻璃设置')}
      onClick={() => {
        if (isPopoverOpen(popup.current)) { popup.current?.hidePopover?.(); setExpanded(false) }
        else open()
      }}>
      <SlidersHorizontal size={15} />
    </button>
    <div ref={popup} id={id} popover="auto" className="glass-settings-popover" data-ui-mode={mode} role="dialog" aria-label={tr('玻璃设置')}
      onToggle={event => {
        const isOpen = isPopoverOpen(event.currentTarget)
        setExpanded(isOpen)
        // A dismissed popover must release any incomplete field draft.
        if (!isOpen) setSettingsRevision(value => value + 1)
      }}>
      {mounted && <>
      <div className="glass-settings-header">
        <strong>{tr('玻璃')}</strong>
        <button type="button" aria-label={tr('关闭')} onClick={() => {
          popup.current?.hidePopover?.()
          setExpanded(false)
          button.current?.focus()
        }}><X size={15}/></button>
      </div>
      <div key={settingsRevision} className="field-grid glass-fields effect-fields">
        {settings.map(setting => {
          const { key, label, factor } = setting
          const angle = key === 'lightAngle'
          const depth = key === 'depth'
          const distance = mode === 'figma' && depth
          const field = <UnitNumberField key={key} label={tr(label)} historyLabel={label}
            unit={angle ? 'angle' : distance ? 'length' : key === 'lightIntensity' ? 'percent' : 'number'}
            unitScale={distance ? styleScale : 1}
            unitDescription={distance ? styleDescription : undefined} diagnosticFamily={2}
            sliderLabel={'sliderLabel' in setting ? setting.sliderLabel : undefined}
            sliderStep={mode === 'sketch' ? 'any' : undefined}
            sliderResetValue={'reset' in setting ? setting.reset : undefined}
            value={depth ? glassDepthForDisplay(mode, glass.depth) : glass[key] * factor}
            min={angle ? -360 : 0}
            max={depth ? (mode === 'sketch' ? sketchDepthMax : figmaDepthMax) : angle ? 360 : 100}
            onChange={value => changeGlass(key, depth ? glassDepthForModel(mode, value) : value / factor)}/>
          if (!angle) return field
          return <div key={key} className="angle-field-row">
            <AngleDial value={glass.lightAngle} zeroOffsetDeg={90} label={tr('光线角度旋钮')}
              onChange={value => changeGlass('lightAngle', value)} />
            {field}
          </div>
        })}
        <UnitNumberField label={tr(frostLabel)} historyLabel={frostLabel} diagnosticFamily={2}
          sliderLabel={mode === 'sketch' ? '模糊强度滑块' : undefined}
          sliderStep={mode === 'sketch' ? 'any' : undefined}
          sliderScale={mode === 'sketch' ? 0.1 : 1}
          sliderResetValue={mode === 'sketch' ? 0 : undefined}
          unit="length" unitDescription={styleDescription} unitScale={styleScale} value={fx.radius}
          min={0} max={1000} onChange={value => onChange(effect => { effect.radius = value })}/>
        {mode === 'figma' ? <>
          <NumberField label={tr('光线扩散')} historyLabel="光线扩散" diagnosticFamily={2}
            value={(glass.splay ?? 0) * 100} min={0} max={100} onChange={value => changeGlass('splay', value / 100)}/>
          <UnitNumberField label={tr('倒角宽度')} historyLabel="倒角宽度" diagnosticFamily={2}
            unit="length" unitScale={styleScale} unitDescription={styleDescription}
            value={glass.bevelSize ?? 1} min={0.001} max={1000} onChange={value => changeGlass('bevelSize', value)}/>
        </> : <>
          <label className="labeled-select" data-testid="sketch-glass-material">
            <span>{locale === 'en' ? 'Material' : '玻璃材质'}</span>
            <select
              aria-label={locale === 'en' ? 'Glass material' : '玻璃材质'}
              value={glass.material ?? 'custom'}
              onChange={event => {
                const material = event.currentTarget.value as 'clear' | 'tinted' | 'custom'
                onChange(effect => {
                  if (!effect.glass) return
                  effect.glass.material = material
                  if (material === 'clear') {
                    delete effect.glass.tintColor
                  } else if (material === 'tinted' && !effect.glass.tintColor) {
                    effect.glass.tintColor = glassTintColor(effect.color || '#ffffff')
                  }
                })
              }}
            >
              <option value="clear">{locale === 'en' ? 'Clear' : '清透'}</option>
              <option value="tinted">{locale === 'en' ? 'Tinted' : '染色'}</option>
              <option value="custom">{locale === 'en' ? 'Custom' : '自定义'}</option>
            </select>
          </label>
          {(glass.material ?? 'custom') !== 'clear' && (
            <div data-testid="sketch-glass-tint" className="sketch-glass-tint">
              <ColorInput
                label={locale === 'en' ? 'Glass tint' : '玻璃染色'}
                value={tintBase}
                opacity={tintAlpha}
                onChange={(color, nextOpacity) => {
                  const alpha = nextOpacity !== undefined && Number.isFinite(nextOpacity) ? nextOpacity : tintAlpha
                  const tint = glassTintColor(color, alpha)
                  onChange(effect => {
                    if (!effect.glass) return
                    effect.glass.tintColor = tint
                    effect.color = tint
                  })
                }}
              />
              <NumberField
                label={tr('染色不透明度 %')}
                historyLabel="染色不透明度 %"
                diagnosticFamily={2}
                testId="sketch-glass-tint-opacity"
                unit="percent"
                min={0}
                max={100}
                value={tintOpacity}
                onChange={value => {
                  const tint = glassTintColor(tintBase, value / 100)
                  onChange(effect => {
                    if (!effect.glass) return
                    effect.glass.tintColor = tint
                    effect.color = tint
                  })
                }}
              />
            </div>
          )}
          {(['saturation','brightness'] as const).map(key => {
            const label = key === 'saturation' ? '饱和度 %' : '亮度 %'
            const neutral = key === 'saturation' ? 1 : 0
            return <NumberField key={key} label={tr(label)} historyLabel={label} diagnosticFamily={2}
              sliderLabel={key === 'saturation' ? '饱和度滑块' : '亮度滑块'} sliderStep="any" sliderResetValue={0}
              unit="percent" min={-100} max={100} value={((fx.colorControls?.[key] ?? neutral) - neutral) * 100}
              onChange={value => onChange(effect => {
                effect.colorControls = { ...defaultColorControls(), space: documentSpace, ...effect.colorControls, [key]: value / 100 + neutral }
              })}/>
          })}
          <label className="glass-light-toggle">
            <input type="checkbox" role="switch" className="sketch-style-check" checked={specularEnabled}
              onChange={event => {
                const enabled = event.currentTarget.checked
                setSpecularEnabled(enabled)
                changeGlass('lightIntensity', enabled ? (glass.lightIntensity > 0 ? glass.lightIntensity : 0.5) : 0)
              }}/>
            {tr('镜面高光')}
          </label>
          {specularEnabled && (
            <UnitNumberField label={locale === 'en' ? 'Specular %' : '高光强度 %'} historyLabel="高光强度 %" diagnosticFamily={2}
              unit="percent" unitScale={1} value={glass.lightIntensity * 100} min={0} max={100}
              onChange={value => changeGlass('lightIntensity', value / 100)} />
          )}
        </>}
      </div>
      </>}
    </div>
  </>
}
