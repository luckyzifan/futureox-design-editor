import { SketchSelect } from './SketchSelect'
import { Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import { SlidersHorizontal, X } from 'lucide-react'
import { defaultColorControls, type ColorControls, type Effect } from './model'
import { NumberField } from './fields'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { SketchVariableColorInput } from './SketchVariableColorInput'
import { clearNodeBindings } from './node-binding-cleanup'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { PendingEditContext } from './pending-edit-context'
import { splitColorAlpha } from './ColorPickerPopover'
import { UnitNumberField } from './UnitNumberField'
import { AngleDial } from './AngleDial'
import type { UiMode } from './interface-preference'
import type { Editor } from './engine'
import { usePropertyText } from './property-interface-messages'
import { inspectorDockLeft } from './ColorPickerPopover'
import { inspectorPopoverScale, shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'
import {
  applyGlassMaterial,
  clampNumber,
  figmaDepthMax,
  glassDepthForDisplay,
  glassDepthForModel,
  glassTintColor,
  sketchDepthMax,
  sketchDepthScale,
} from './glass-effect-helpers'
export {
  applyGlassMaterial,
  createGlassEffect,
  glassDepthForDisplay,
  glassDepthForModel,
  glassTintColor,
  prepareGlassFill,
} from './glass-effect-helpers'

type Props = {
  effect: Effect
  editor?: Editor
  nodeId?: string
  effectIndex?: number
  mode: UiMode
  styleScale: number
  styleDescription?: string
  documentSpace?: ColorControls['space']
  openOnCreate: boolean
  onOpened: () => void
  onChange: (apply: (effect: Effect) => void) => void
}

function popoverOpen(panel: HTMLElement | null) {
  if (!panel) return false
  if (typeof panel.showPopover !== 'function') return true
  try {
    return panel.matches(':popover-open')
  } catch (error) {
    void error
    return true
  }
}

function findEditableGlassOwnerNodeId(editor: Editor, effectId: string): string | undefined {
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return undefined
  const page = doc.pages.find(item => item.id === editor.state.page)
  if (!page) return undefined
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  const stack = [...page.children]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const node = doc.nodes[id]
    if (!node) continue
    if (node.effects.some(item => item.id === effectId) && protectedNodeReason(doc, id, scope) === null) {
      return id
    }
    for (const childId of node.children) stack.push(childId)
  }
  return undefined
}

const noopSubscribe = () => () => {}

/** Both native apps place glass settings in a panel anchored to the effect. */
export function GlassEffectPanel({ effect: fx, editor: editorProp, nodeId, effectIndex, mode, styleScale, styleDescription, documentSpace, openOnCreate, onOpened, onChange }: Props) {
  const { locale, tr } = usePropertyText()
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const editorBusy = useSyncExternalStore(
    editor ? editor.subscribe : noopSubscribe,
    () => !!editor?.state.busy,
    () => false,
  )
  const ownInteractionRef = useRef(false)
  if (!interactionActive && !editor?.interactionActive) ownInteractionRef.current = false
  const ownerNodeId = nodeId ?? (editor ? findEditableGlassOwnerNodeId(editor, fx.id) : undefined)
  const ownerNode = ownerNodeId ? editor?.state.doc.nodes[ownerNodeId] : undefined
  const ownerEffectIndex = effectIndex ?? ownerNode?.effects.findIndex(item => item.id === fx.id) ?? -1
  const baseOwnerBlocked = (() => {
    if (!editor) return false
    if (editorReadOnly || editor.readOnly || editorBusy || editor.state.busy) return true
    const doc = editor.state.doc
    if (isProtectedPage(doc, editor.state.page)) return true
    if (!ownerNodeId) return false
    const parents = editor.parentMap(doc)
    if (protectedNodeReason(doc, ownerNodeId, createProtectedNodeScope(doc, parents)) !== null) return true
    return mode === 'sketch' && isEffectivelyLocked(doc, ownerNodeId, parents)
  })()
  const externalInteraction = (interactionActive || !!editor?.interactionActive) && !ownInteractionRef.current
  const ownerMutationBlocked = baseOwnerBlocked || externalInteraction
  const id = useId(), button = useRef<HTMLButtonElement>(null), popup = useRef<HTMLDivElement>(null)
  const [settingsRevision, setSettingsRevision] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const glass = fx.glass || { depth: 0, refraction: 0, dispersion: 0, lightAngle: 0, lightIntensity: 0 }
  // Keep the Specular % field mounted when the user explicitly types 0 into it
  // (#4803), while syncing the switch back off whenever undo or an external
  // document update resets lightIntensity to 0 (#6592).
  const [keepZeroSpecular, setKeepZeroSpecular] = useState(false)
  const localZeroSpecularEdit = useRef(false)
  const specularEnabled = glass.lightIntensity !== 0 || keepZeroSpecular
  const openOnCreateRef = useRef(openOnCreate)
  openOnCreateRef.current = openOnCreate
  const onOpenedRef = useRef(onOpened)
  onOpenedRef.current = onOpened
  const prevIdentityRef = useRef({ id: fx.id, mode })
  useEffect(() => {
    const prev = prevIdentityRef.current
    prevIdentityRef.current = { id: fx.id, mode }
    if (prev.id === fx.id && prev.mode === mode) return
    setKeepZeroSpecular(false)
    localZeroSpecularEdit.current = false
    setSettingsRevision(value => value + 1)
    if (openOnCreateRef.current) {
      setExpanded(true)
      onOpenedRef.current()
    } else {
      setExpanded(false)
    }
  }, [fx.id, mode])
  useEffect(() => {
    if (glass.lightIntensity !== 0) {
      localZeroSpecularEdit.current = false
      setKeepZeroSpecular(false)
    } else if (localZeroSpecularEdit.current) {
      localZeroSpecularEdit.current = false
    } else {
      setKeepZeroSpecular(false)
    }
  }, [glass.lightIntensity])
  const close = useCallback((restoreFocus = false) => {
    setExpanded(false)
    setKeepZeroSpecular(false)
    localZeroSpecularEdit.current = false
    setSettingsRevision(value => value + 1)
    if (restoreFocus) button.current?.focus()
  }, [])
  const place = useCallback(() => {
    const panel = popup.current
    const anchor = button.current?.getBoundingClientRect()
    if (!panel || !anchor || !popoverOpen(panel)) return
    if (!anchor.width || !anchor.height) {
      try { panel.hidePopover?.() } catch (error) { void error }
      setExpanded(false)
      return
    }
    const margin = 8
    const { scale, toCss, toSizeCss } = inspectorPopoverScale(panel)
    const visualWidth = panel.offsetWidth * scale
    const dockLeft = inspectorDockLeft(anchor.left, window.innerWidth)
    const preferredLeft = (dockLeft === undefined ? anchor.left : dockLeft) - visualWidth - margin
    const visualLeft = Math.max(margin, Math.min(preferredLeft, window.innerWidth - visualWidth - margin))
    panel.style.left = `${toCss(visualLeft)}px`
    const help = document.querySelector<HTMLElement>('.canvas-workspace > .figma-help-trigger, .canvas-workspace > .sketch-help-trigger')
    const helpBox = help?.getBoundingClientRect()
    const bottomLimit = helpBox && helpBox.width > 0 && helpBox.height > 0 && Number.isFinite(helpBox.top)
      ? Math.max(margin, Math.min(window.innerHeight - margin, helpBox.top - margin))
      : Math.max(margin, window.innerHeight - margin)
    const visualMaxHeight = Math.max(0, bottomLimit - margin)
    panel.style.maxHeight = `${toSizeCss(visualMaxHeight)}px`
    const visualHeight = Math.min(Math.max(panel.scrollHeight, panel.offsetHeight) * scale, visualMaxHeight)
    const visualTop = Math.max(margin, Math.min(anchor.top, bottomLimit - visualHeight))
    panel.style.top = `${toCss(visualTop)}px`
  }, [])
  useLayoutEffect(() => {
    const panel = popup.current, trigger = button.current
    if (!expanded || !panel || !trigger) return
    try { panel.showPopover?.() } catch (error) { void error }
    place()
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    resize?.observe(panel)
    const inspector = trigger.closest('.properties-workspace')
    if (inspector) resize?.observe(inspector)
    const help = document.querySelector<HTMLElement>('.canvas-workspace > .figma-help-trigger, .canvas-workspace > .sketch-help-trigger')
    if (help) resize?.observe(help)
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      // Nested color pickers, variable popovers, select menus and context menus
      // are portaled to body outside this popover's DOM subtree; they belong to
      // the same popover chain and must not dismiss it.
      if (trigger.contains(target) || panel.contains(target) || target.closest('.property-color-popover, .property-variable-popover, .app-select-menu, .editable-context-menu, .canvas-context-menu')) return
      close()
    }
    const escape = (event: KeyboardEvent) => {
      if (shouldYieldInspectorPopoverEscape(event, { editor, panel })) return
      event.preventDefault()
      event.stopPropagation()
      close(panel.contains(document.activeElement))
    }
    const onBlur = () => close()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      resize?.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      try {
        if (typeof panel.matches === 'function' && panel.matches(':popover-open')) panel.hidePopover?.()
      } catch (error) { void error }
    }
  }, [expanded, place, close, editor])
  useEffect(() => {
    if (openOnCreate) { setExpanded(true); onOpenedRef.current() }
  }, [openOnCreate])
  const mutateGlass = (apply: (effect: Effect) => void) => {
    if (ownerMutationBlocked) return
    onChange(apply)
  }
  const updateGlassWithTintUnbind = (historyLabel: string, apply: (effect: Effect) => void) => {
    if (ownerMutationBlocked) return
    const tintPath = ownerEffectIndex >= 0 ? `effects.${ownerEffectIndex}.glass.tintColor` : undefined
    const hasTintBinding = Boolean(
      editor && ownerNodeId && tintPath && (
        editor.authoredDocument.nodes[ownerNodeId]?.bindings?.[tintPath]
        ?? editor.state.doc.nodes[ownerNodeId]?.bindings?.[tintPath]
      ),
    )
    if (hasTintBinding && editor && ownerNodeId) {
      const alreadyActive = editor.interactionActive
      if (!alreadyActive && !editor.begin(historyLabel)) return
      if (!alreadyActive) ownInteractionRef.current = true
      try {
        editor.updateProperties([ownerNodeId], target => {
          const slot = target.effects.findIndex(item => item.id === fx.id)
          const idx = slot >= 0 ? slot : ownerEffectIndex
          if (idx >= 0) clearNodeBindings(target, [`effects.${idx}.glass.tintColor`])
        }, historyLabel)
        onChange(apply)
        if (!alreadyActive) editor.commit()
      } catch (error) {
        if (!alreadyActive) editor.cancel()
        throw error
      } finally {
        if (!alreadyActive) ownInteractionRef.current = false
      }
      return
    }
    onChange(apply)
  }
  const changeGlass = (key: 'depth' | 'refraction' | 'dispersion' | 'lightAngle' | 'lightIntensity' | 'bevelSize' | 'splay', value: number) => mutateGlass(effect => {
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
  const material = glass.material ?? 'custom'
  const slotLabels: Record<string, string> = {
    depth: '玻璃深度',
    splay: '玻璃光线扩散',
    refraction: '玻璃折射',
    dispersion: '玻璃色散',
    lightAngle: '玻璃光线角度',
    lightIntensity: '玻璃照明强度',
    radius: frostLabel,
  }
  const bindable = (key: string, child: ReactNode, labelOverride?: string) => {
    if (!editor || !ownerNodeId || ownerEffectIndex < 0) return child
    const fieldLabel = labelOverride ?? slotLabels[key.replace(/^glass\./, '')] ?? '玻璃参数'
    return <PropertyVariableSlot editor={editor} nodeId={ownerNodeId} path={`effects.${ownerEffectIndex}.${key}`} kinds={['number']}
      applyLabel={`应用${fieldLabel}变量`} boundPrefix={{ zh: `${fieldLabel}变量`, en: 'Glass variable' }}
      unbindLabel={`解除${fieldLabel}变量`} searchLabel="搜索玻璃变量" filterLabel="玻璃变量集合"
      listLabel="玻璃变量" emptyLabel="没有匹配的数值变量">{child}</PropertyVariableSlot>
  }
  // Untinted Custom glass renders with no tint on canvas; never display the
  // legacy effect default at 35% as a ghost swatch before a tint is authored.
  const tintBaseColor = splitColorAlpha(fx.color || '#ffffff').color
  const tintValue = glass.tintColor ?? (material === 'tinted'
    ? glassTintColor(tintBaseColor)
    : glassTintColor(tintBaseColor, 0))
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
      onClick={() => expanded ? close() : setExpanded(true)}>
      <SlidersHorizontal size={15} />
    </button>
    <div ref={popup} id={id} popover="manual" className="glass-settings-popover" data-ui-mode={mode} role="dialog" aria-label={tr('玻璃设置')}
      hidden={!expanded}
      onPointerDownCapture={event => {
        if (event.button !== 0 || event.isPrimary === false || baseOwnerBlocked || editor?.interactionActive) return
        const el = event.target instanceof Element ? event.target : null
        if (!el?.closest('input[type="range"], .number-scrub, [role="slider"]')) return
        ownInteractionRef.current = true
        queueMicrotask(() => {
          if (!editor?.interactionActive) ownInteractionRef.current = false
        })
      }}>
      {mounted && <>
      <div className="glass-settings-header">
        <strong>{tr('玻璃')}</strong>
        <button type="button" aria-label={tr('关闭')} onClick={() => close(true)}><X size={15}/></button>
      </div>
      <div key={settingsRevision} className="field-grid glass-fields effect-fields">
        {settings.map(setting => {
          const { key, label, factor } = setting
          const angle = key === 'lightAngle'
          const depth = key === 'depth'
          const distance = mode === 'figma' && depth
          const field = bindable(`glass.${key}`, <UnitNumberField key={key} label={tr(label)} historyLabel={label}
            unit={angle ? 'angle' : distance ? 'length' : key === 'lightIntensity' ? 'percent' : 'number'}
            unitScale={distance ? styleScale : 1}
            unitDescription={distance ? styleDescription : undefined} diagnosticFamily={2}
            sliderLabel={'sliderLabel' in setting ? setting.sliderLabel : undefined}
            sliderStep={mode === 'sketch' ? 'any' : undefined}
            sliderResetValue={'reset' in setting ? setting.reset : undefined}
            value={depth ? glassDepthForDisplay(mode, glass.depth) : glass[key] * factor}
            min={angle ? -360 : 0}
            max={depth ? (mode === 'sketch' ? sketchDepthMax : figmaDepthMax) : angle ? 360 : 100}
            disabled={ownerMutationBlocked}
            onChange={value => changeGlass(key, depth ? glassDepthForModel(mode, value) : value / factor)}/>)
          if (!angle) return <Fragment key={key}>{field}</Fragment>
          return <div key={key} className="angle-field-row">
            <AngleDial value={glass.lightAngle} zeroOffsetDeg={90} label={tr('光线角度旋钮')}
              editor={editor} historyLabel="光线角度"
              disabled={ownerMutationBlocked}
              onChange={value => changeGlass('lightAngle', value)} />
            {field}
          </div>
        })}
        {bindable('radius', <UnitNumberField label={tr(frostLabel)} historyLabel={frostLabel} diagnosticFamily={2}
          sliderLabel={mode === 'sketch' ? '模糊强度滑块' : undefined}
          sliderStep={mode === 'sketch' ? 'any' : undefined}
          sliderScale={mode === 'sketch' ? 0.1 : 1}
          sliderResetValue={mode === 'sketch' ? 0 : undefined}
          unit="length" unitDescription={styleDescription} unitScale={styleScale} value={fx.radius}
          min={0} max={1000} disabled={ownerMutationBlocked} onChange={value => mutateGlass(effect => { effect.radius = value })}/>)}
        {mode === 'figma' ? <>
          {bindable('glass.splay', <NumberField label={tr('光线扩散')} historyLabel="光线扩散" diagnosticFamily={2}
            value={(glass.splay ?? 0) * 100} min={0} max={100} disabled={ownerMutationBlocked} onChange={value => changeGlass('splay', value / 100)}/>)}
          <UnitNumberField label={tr('倒角宽度')} historyLabel="倒角宽度" diagnosticFamily={2}
            unit="length" unitScale={styleScale} unitDescription={styleDescription}
            value={glass.bevelSize ?? 1} min={0.001} max={1000} disabled={ownerMutationBlocked} onChange={value => changeGlass('bevelSize', value)}/>
        </> : <>
          <label className="labeled-select" data-testid="sketch-glass-material">
            <span>{locale === 'en' ? 'Material' : '玻璃材质'}</span>
            <SketchSelect
              aria-label={locale === 'en' ? 'Glass material' : '玻璃材质'}
              value={glass.material ?? 'custom'}
              disabled={ownerMutationBlocked}
              onChange={event => {
                const material = event.currentTarget.value as 'clear' | 'tinted' | 'custom'
                const applyMaterial = (effect: Effect) => { applyGlassMaterial(effect, material) }
                if (material === 'clear' || material === 'tinted') updateGlassWithTintUnbind('修改玻璃材质', applyMaterial)
                else mutateGlass(applyMaterial)
              }}
            >
              <option value="clear">{locale === 'en' ? 'Clear' : '清透'}</option>
              <option value="tinted">{locale === 'en' ? 'Tinted' : '染色'}</option>
              <option value="custom">{locale === 'en' ? 'Custom' : '自定义'}</option>
            </SketchSelect>
          </label>
          {(glass.material ?? 'custom') !== 'clear' && (
            <div data-testid="sketch-glass-tint" className="sketch-glass-tint">
              <fieldset disabled={ownerMutationBlocked} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
                <SketchVariableColorInput
                  editor={editor}
                  nodeId={ownerNodeId}
                  variablePath={ownerNodeId && ownerEffectIndex >= 0 ? `effects.${ownerEffectIndex}.glass.tintColor` : undefined}
                  label={locale === 'en' ? 'Glass tint' : '玻璃染色'}
                  value={tintBase}
                  opacity={tintAlpha}
                  onChange={(color, nextOpacity) => {
                    const alpha = nextOpacity !== undefined && Number.isFinite(nextOpacity) ? nextOpacity : tintAlpha
                    const tint = glassTintColor(color, alpha)
                    updateGlassWithTintUnbind('解绑玻璃染色变量', effect => {
                      if (!effect.glass) return
                      effect.glass.tintColor = tint
                      effect.color = tint
                    })
                  }}
                />
              </fieldset>
              <NumberField
                label={tr('染色不透明度 %')}
                historyLabel="染色不透明度 %"
                diagnosticFamily={2}
                testId="sketch-glass-tint-opacity"
                unit="percent"
                min={0}
                max={100}
                disabled={ownerMutationBlocked}
                value={tintOpacity}
                onChange={value => {
                  const tint = glassTintColor(tintBase, value / 100)
                  updateGlassWithTintUnbind('染色不透明度 %', effect => {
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
              unit="percent" min={-100} max={100} disabled={ownerMutationBlocked} value={((fx.colorControls?.[key] ?? neutral) - neutral) * 100}
              onChange={value => mutateGlass(effect => {
                effect.colorControls = {
                  ...defaultColorControls(),
                  ...(documentSpace !== undefined ? { space: documentSpace } : {}),
                  ...effect.colorControls,
                  [key]: value / 100 + neutral,
                }
              })}/>
          })}
          <label className="glass-light-toggle">
            <input type="checkbox" role="switch" className="sketch-style-check" disabled={ownerMutationBlocked} checked={specularEnabled}
              onChange={event => {
                if (ownerMutationBlocked) return
                const enabled = event.currentTarget.checked
                localZeroSpecularEdit.current = false
                setKeepZeroSpecular(false)
                changeGlass('lightIntensity', enabled ? (glass.lightIntensity > 0 ? glass.lightIntensity : 0.5) : 0)
              }}/>
            {tr('镜面高光')}
          </label>
          {specularEnabled && bindable('glass.lightIntensity', <UnitNumberField label={locale === 'en' ? 'Specular %' : '高光强度 %'} historyLabel="高光强度 %" diagnosticFamily={2}
            unit="percent" unitScale={1} value={glass.lightIntensity * 100} min={0} max={100} disabled={ownerMutationBlocked}
            onChange={value => {
              if (ownerMutationBlocked) return
              const next = value / 100
              if (next === 0) {
                localZeroSpecularEdit.current = glass.lightIntensity !== 0
                setKeepZeroSpecular(true)
              } else {
                localZeroSpecularEdit.current = false
                setKeepZeroSpecular(false)
              }
              changeGlass('lightIntensity', next)
            }} />)}
        </>}
      </div>
      </>}
    </div>
  </>
}
