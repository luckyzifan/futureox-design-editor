import { SketchSelect } from './SketchSelect'
import { ChevronDown, ChevronRight, ChevronUp, CornerDownRight, Minus, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import './sketch-shadow-card.css'
import { isProtectedPage } from './fig-document'
import { isEffectivelyLocked } from './layer-lock'
import { sketchInspectorCollapseStore, useSketchInspectorCollapseMap } from './sketch-inspector-collapse'
import { AppSelect } from './AppSelect'
import { LiveBlurEffectPanel } from './inspector-live-controls'
import { applyBlurEffectEdit, canAddSketchEffect, degToRad, isMotionZoomBlur, isSketchProgressiveBlur, radToDeg, switchSketchBlurKind } from './blur-settings'
import { ColorInput } from './ColorInput'
import { SketchVariableColorInput } from './SketchVariableColorInput'
import type { Editor } from './engine'
import { NumberField } from './fields'
import { GlassEffectPanel, createGlassEffect, prepareGlassFill } from './GlassEffectPanel'
import type { LiveBlur } from './live-blur'
import {
  blendModes,
  defaultColorControls,
  effect,
  paint,
  type Blend,
  type ColorControls,
  type DesignDocument,
  type DesignNode,
  type Effect,
} from './model'
import { blendModeLabel, usePropertyText } from './property-interface-messages'
import type { PropertyUnits } from './property-units'
import { rememberDocumentEditor } from './sketch-document-editor'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { canUseSketchFade, defaultSketchFade, SketchFadeSection } from './SketchFadeSection'
import { SketchAppearancePreviewToggle } from './SketchSwatchActions'
import { clearStyleStack } from './style-stack'
import { filterEffectRows, moveEffectRow, prependEffectRow, reconcilePaintRowBindings, removeEffectRow, removePaintRow, swapEffectRows } from './paint-row-clipboard'
import { clearNodeBindings } from './node-binding-cleanup'
import { StylePropertyRow, useSketchStyleReorder } from './StylePropertyRow'
import { resourceLimits } from './resource-budget'
import { clearWholeTextRunColor } from './text'
import { UnitNumberField } from './UnitNumberField'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { noiseSettings, patchNoiseSettings } from './effect-noise'

const SKETCH_BLUR_ADD_KINDS = ['gaussian-blur', 'motion-blur', 'background-blur', 'glass'] as const
type SketchBlurType = 'gaussian-blur' | 'motion-blur' | 'zoom-blur' | 'background-blur'
const SKETCH_BLUR_FAMILY = new Set<Effect['kind']>([
  'blur', 'gaussian-blur', 'motion-blur', 'zoom-blur', 'background-blur', 'glass',
])
const TINT_BLENDS: readonly Blend[] = blendModes.filter(mode => mode !== 'plus-lighter' && mode !== 'plus-darker')
const NOISE_TEXTURE_EFFECTS = ['noise', 'texture'] as const

function isIdentityColorControls(controls: ColorControls | undefined): boolean {
  if (!controls) return true
  return Math.abs(controls.hue) < 1e-9 &&
    Math.abs(controls.saturation - 1) < 1e-9 &&
    Math.abs(controls.brightness) < 1e-9 &&
    Math.abs(controls.contrast - 1) < 1e-9
}

function CollapsibleHeader({
  open,
  onToggle,
  title,
  leading,
  trailing,
}: {
  open: boolean
  onToggle: () => void
  title: string
  leading?: ReactNode
  trailing?: ReactNode
}) {
  return (
    <h3 className="sketch-style-section-heading">
      {leading}
      <button type="button" className="sketch-style-disclosure" aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
        <span>{title}</span>
      </button>
      <span className="sketch-style-section-actions">{trailing}</span>
    </h3>
  )
}

export function SketchStyleSections({
  editor,
  node: n,
  doc,
  pageId,
  update,
  removeStacks,
  units,
  styleDescription,
  blurEffectIndex,
  blurStopIndex,
  onSelectBlurStop,
  onEditBlur,
  blurReadout,
  backdropFillNotice,
  glassToOpen,
  setGlassToOpen,
  blurToOpen,
  setBlurToOpen,
}: {
  editor: Editor
  node: DesignNode
  doc: DesignDocument
  pageId?: string
  update: (fn: (node: DesignNode, document: DesignDocument) => void, label?: string) => void
  removeStacks: boolean
  units: PropertyUnits
  styleDescription?: string
  blurEffectIndex?: number
  blurStopIndex?: number
  onSelectBlurStop?: (index: number) => void
  onEditBlur?: (index: number | null) => void
  blurReadout?: LiveBlur
  backdropFillNotice: (effect: Effect) => ReactNode
  glassToOpen: string | null
  setGlassToOpen: (id: string | null) => void
  blurToOpen: string | null
  setBlurToOpen: (id: string | null) => void
}) {
  rememberDocumentEditor(editor)
  const { tr, locale } = usePropertyText()
  const en = locale === 'en'
  const bindEffect = (path: string, label: string, child: ReactNode) => (
    <PropertyVariableSlot editor={editor} nodeId={n.id} path={path} kinds={['number']}
      applyLabel={`应用${label}变量`} boundPrefix={{ zh: `${label}变量`, en: 'Effect variable' }}
      unbindLabel={`解除${label}变量`} searchLabel="搜索效果变量" filterLabel="效果变量集合"
      listLabel="效果变量" emptyLabel="没有匹配的数值变量">{child}</PropertyVariableSlot>
  )
  const reorder = useSketchStyleReorder(editor)
  const layerLocked = isEffectivelyLocked(doc, n.id, editor.parentMap(doc))
  const persistedSections = useSketchInspectorCollapseMap()
  const [shadowColorToOpen, setShadowColorToOpen] = useState<string | null>(null)
  const [shadowColorCloseSignal, setShadowColorCloseSignal] = useState(0)
  const defaultColorAdjustOpen = n.effects.some(effect => effect.visible && !!effect.colorControls)
  const openSections = {
    tints: persistedSections.tints ?? true,
    shadows: persistedSections.shadows ?? true,
    innerShadows: persistedSections.innerShadows ?? true,
    blur: persistedSections.blur ?? true,
    noiseTexture: persistedSections.noiseTexture ?? true,
    colorAdjust: persistedSections.colorAdjust ?? defaultColorAdjustOpen,
  }
  // Section disclosure is an inspector preference persisted across selection
  // changes, unmount/remount cycles, and reloads.
  const toggleSection = (key: keyof typeof openSections) => {
    sketchInspectorCollapseStore.setOpen(key, !openSections[key])
  }

  // Sketch 2026.4.2 exposes Container Tints on frames/graphics as well as
  // plain groups and symbol instances. Only plain groups treat regular fills
  // as tints; frames and instances carry tints in an explicit
  // `sketch-instance-tint` paint so their gradient fills stay backgrounds.
  const plainGroupTintHost = n.kind === 'group' && !n.booleanOperation && !n.instance
  const supportsTints = (plainGroupTintHost || !!n.instance || n.kind === 'frame') && !n.spatial?.preserve3d
  const tintEntries = plainGroupTintHost
    ? n.fills.filter(entry => entry.kind === 'solid')
    : n.fills.filter(entry => entry.id === 'sketch-instance-tint')
  const indexedEffects = n.effects.map((fx, index) => ({ fx, index }))
  const shadows = indexedEffects.filter(({ fx }) => fx.kind === 'shadow')
  const innerShadows = indexedEffects.filter(({ fx }) => fx.kind === 'inner-shadow')
  const blurs = indexedEffects.filter(({ fx }) => SKETCH_BLUR_FAMILY.has(fx.kind))
  const noiseAndTexture = indexedEffects.filter(({ fx }) => fx.kind === 'noise' || fx.kind === 'texture')
  const colorAdjustEntry = indexedEffects.find(({ fx }) => fx.kind === 'color-controls')
  const colorAdjust = colorAdjustEntry?.fx
  const colorControls = colorAdjust?.colorControls ?? defaultColorControls()

  const usesSketchRamp = (fx: Effect) => !!(fx.gradientBlur?.sketch || fx.inactiveGradientBlur?.parameters.sketch)
  const nativeBlurSettings = (kind: Effect['kind']) => isMotionZoomBlur(kind) || isSketchProgressiveBlur(kind)

  const effectCheck = (fx: Effect, labelPrefix: string, ordinal: number) => {
    const label = `${tr('启用')} ${labelPrefix} ${ordinal}`
    return (
      <input
        type="checkbox"
        role="switch"
        className="sketch-style-check"
        aria-label={label}
        title={`${label} · ${tr('按住 Option 点击可快速删除')}`}
        checked={fx.visible}
        onClick={event => {
          if (!event.altKey) return
          event.preventDefault()
          onEditBlur?.(null)
          update(target => {
            const idx = target.effects.findIndex(item => item.id === fx.id)
            if (idx >= 0) removeEffectRow(target, idx)
          }, `删除${labelPrefix}`)
        }}
        onChange={event => {
          const visible = event.currentTarget.checked
          if (!visible) onEditBlur?.(null)
          update(target => {
            const current = target.effects.find(item => item.id === fx.id)
            if (current) current.visible = visible
          }, '切换可见性')
        }}
      />
    )
  }

  const effectRowActions = (
    effectIndex: number,
    inRow = false,
    labelPrefix = tr('效果'),
    ordinal = 1,
    groupIds?: readonly string[],
  ) => {
    const fx = n.effects[effectIndex]
    const groupPos = fx && groupIds ? groupIds.indexOf(fx.id) : -1
    const canMoveUp = groupIds ? groupPos > 0 : effectIndex > 0
    const canMoveDown = groupIds ? groupPos >= 0 && groupPos < groupIds.length - 1 : effectIndex < n.effects.length - 1
    const swapInGroup = (delta: -1 | 1) => update(target => {
      const list = target.effects
      if (fx && groupIds && groupPos >= 0) {
        const peerId = groupIds[groupPos + delta]
        const currentIdx = list.findIndex(item => item.id === fx.id)
        const peerIdx = peerId ? list.findIndex(item => item.id === peerId) : -1
        if (currentIdx >= 0 && peerIdx >= 0) {
          swapEffectRows(target, currentIdx, peerIdx)
        }
        return
      }
      const next = effectIndex + delta
      if (list[effectIndex] && list[next]) {
        swapEffectRows(target, effectIndex, next)
      }
    })
    return (
      <div className="mini-actions" onClickCapture={() => onEditBlur?.(null)}>
        {!inRow && fx && effectCheck(fx, labelPrefix, ordinal)}
        <button
          type="button"
          title={tr('上移')}
          disabled={!canMoveUp}
          onClick={() => swapInGroup(-1)}
        >
          <ChevronUp size={13} />
        </button>
        <button
          type="button"
          title={tr('下移')}
          disabled={!canMoveDown}
          onClick={() => swapInGroup(1)}
        >
          <ChevronDown size={13} />
        </button>
        <button
          type="button"
          title={tr('删除')}
          aria-label={`${tr('删除')} ${labelPrefix} ${ordinal}`}
          onClick={() => update(target => {
            const idx = fx ? target.effects.findIndex(item => item.id === fx.id) : effectIndex
            if (idx >= 0) removeEffectRow(target, idx)
          })}
        >
          <Trash2 size={13} />
        </button>
      </div>
    )
  }

  const cleanupDisabledEffectsButton = (owns: (fx: Effect) => boolean) => {
    if (!n.effects.some(fx => !fx.visible && owns(fx))) return null
    const label = en ? 'Remove Disabled Items' : '清除未启用项'
    return <button type="button" className="sketch-cleanup-disabled" aria-label={label} title={label}
      onClick={() => update(target => filterEffectRows(target, item => item.visible || !owns(item)), label)}>
      <Trash2 size={15} />
    </button>
  }

  const renderShadowRows = (entries: { fx: Effect; index: number }[], kindLabel: string) => {
    const groupIds = entries.map(entry => entry.fx.id)
    const metricDefs = [
      { key: 'x', rawLabel: '偏移 X', caption: 'X', min: -1000 },
      { key: 'y', rawLabel: '偏移 Y', caption: 'Y', min: -1000 },
      { key: 'radius', rawLabel: '模糊', caption: '模糊', min: 0 },
      { key: 'spread', rawLabel: '扩展', caption: '扩展', min: -1000 },
    ] as const
    return entries.map(({ fx, index }, ordinal) => (
      <div key={`shell:${fx.id}`} className="sketch-shadow-row-shell sketch-shadow-card" data-paint-row="" data-paint-field="effects"
        data-paint-index={index} data-paint-id={fx.id} style={{ display: 'contents' }}>
      <StylePropertyRow
        key={fx.id}
        sketch
        sketchCompact
        label={`${kindLabel} ${ordinal + 1}`}
        drag={!layerLocked ? reorder(n, 'effects', fx.id, fx.kind, () => onEditBlur?.(null)) : undefined}
        dragLabel={en ? `Drag to reorder ${kindLabel.toLowerCase()}` : `拖动排列${kindLabel}`}
        blendTooltip={fx.blend && fx.blend !== 'normal' ? blendModeLabel(fx.blend, locale) : undefined}
        effect
        check={effectCheck(fx, kindLabel, ordinal + 1)}
        actions={effectRowActions(index, true, kindLabel, ordinal + 1, groupIds)}
        extra={
          <div className="sketch-shadow-metrics" data-testid="sketch-shadow-metrics">
            <CornerDownRight size={12} className="sketch-shadow-indent" aria-hidden="true" />
            {metricDefs.map(({ key, rawLabel, caption, min }) => (
              <span key={key} className="sketch-shadow-metric" data-shadow-metric={key}>
                <UnitNumberField
                  unitDescription={styleDescription}
                  historyLabel={rawLabel}
                  unit="number"
                  diagnosticFamily={2}
                  unitScale={units.style}
                  label={tr(rawLabel)}
                  caption={caption}
                  value={fx[key]}
                  min={min}
                  max={1000}
                  step={1}
                  onChange={value => update(target => {
                    const current = target.effects.find(item => item.id === fx.id)
                    if (current) current[key] = value
                  })}
                />
              </span>
            ))}
          </div>
        }
      >
        <div className="sketch-shadow-color-line" data-testid="sketch-shadow-color-line">
          <SketchVariableColorInput
            editor={editor}
            nodeId={n.id}
            variablePath={`effects.${index}.color`}
            label={tr('阴影颜色')}
            value={fx.color}
            opacity={fx.opacity}
            editableHex
            swatchShape="circle"
            openOnCreate={fx.id === shadowColorToOpen}
            onOpened={() => setShadowColorToOpen(null)}
            closeSignal={shadowColorCloseSignal}
            blend={fx.blend ?? 'normal'}
            blendLabel={tr('效果混合模式')}
            onBlend={nextBlend => update(target => {
              const current = target.effects.find(item => item.id === fx.id)
              if (current) current.blend = nextBlend
            }, '修改效果混合模式')}
            onChange={(color, nextOpacity) => update(target => {
              const current = target.effects.find(item => item.id === fx.id)
              if (!current) return
              const currentIndex = target.effects.indexOf(current)
              if (color !== current.color && currentIndex >= 0) clearNodeBindings(target, [`effects.${currentIndex}.color`])
              current.color = color
              if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) {
                current.opacity = Math.max(0, Math.min(1, nextOpacity))
              }
            })}
          />
          <UnitNumberField
            historyLabel="不透明度 %"
            unit="percent"
            diagnosticFamily={2}
            unitScale={1}
            label={tr('不透明度 %')}
            caption={tr('不透明度')}
            value={fx.opacity * 100}
            min={0}
            max={100}
            step={1}
            onChange={value => update(target => {
              const current = target.effects.find(item => item.id === fx.id)
              if (current) current.opacity = value / 100
            })}
          />
        </div>
      </StylePropertyRow>
      </div>
    ))
  }

  const addShadowKind = (kind: 'shadow' | 'inner-shadow') => {
    if (editor.readOnly || layerLocked || isProtectedPage(doc, pageId ?? editor.state.page) || editor.state.busy || editor.interactionActive) return
    if (n.effects.length >= resourceLimits().maxEffectsPerLayer) return
    const added: Effect = kind === 'shadow'
      ? {
          ...effect('shadow'),
          x: 0,
          y: 4,
          radius: 8,
          spread: 0,
          color: '#000000',
          opacity: 0.25,
          shadowKnockout: true,
          sketchShadowOffset: true,
        }
      : {
          ...effect('inner-shadow'),
          x: 0,
          y: 0,
          radius: 8,
          spread: 0,
          color: '#000000',
          opacity: 0.25,
        }
    update(target => {
      if (target.effects.length < resourceLimits().maxEffectsPerLayer) target.effects.push(added)
    }, kind === 'shadow' ? '添加阴影' : '添加内阴影')
    if (!editor.state.doc.nodes[n.id]?.effects.some(item => item.id === added.id)) return
    sketchInspectorCollapseStore.setOpen(kind === 'shadow' ? 'shadows' : 'innerShadows', true)
    setShadowColorCloseSignal(signal => signal + 1)
    setShadowColorToOpen(added.id)
  }

  const addBlurKind = (kind: typeof SKETCH_BLUR_ADD_KINDS[number]) => {
    if (editor.readOnly || layerLocked || isProtectedPage(doc, pageId ?? editor.state.page) || editor.state.busy || editor.interactionActive) return
    if (n.effects.length >= resourceLimits().maxEffectsPerLayer || !canAddSketchEffect(kind, n.effects, n)) return
    const added = kind === 'glass' ? createGlassEffect('sketch') : effect(kind)
    if (kind === 'background-blur') added.sketchBackdrop = true
    if (nativeBlurSettings(kind)) added.radius = 10
    update((target, document) => {
      if (target.effects.length >= resourceLimits().maxEffectsPerLayer || !canAddSketchEffect(kind, target.effects, target)) return
      if (added.glass) {
        prepareGlassFill(target, 'sketch')
        if (document.schemaVersion < 5) document.schemaVersion = 5
      }
      if ((kind === 'gaussian-blur' || kind === 'motion-blur') && document.schemaVersion < 18)
        document.schemaVersion = 18
      target.effects.push(added)
    }, '添加效果')
    if (!editor.state.doc.nodes[n.id]?.effects.some(item => item.id === added.id)) return
    if (added.glass) setGlassToOpen(added.id)
    else if (nativeBlurSettings(kind)) setBlurToOpen(added.id)
  }

  const addTint = () => {
    update(target => {
      const plainGroup = target.kind === 'group' && !target.booleanOperation && !target.instance
      const tintHost = plainGroup || target.kind === 'frame' || !!target.instance
      if (!tintHost || !supportsTints) return
      if (plainGroup) {
        if (target.fills.length >= resourceLimits().maxFillsPerLayer) return
        target.fills.push(paint('#007aff'))
      } else {
        if (target.fills.length >= resourceLimits().maxFillsPerLayer ||
            target.fills.some(entry => entry.id === 'sketch-instance-tint')) return
        target.fills.push({ ...paint('#007aff'), id: 'sketch-instance-tint' })
      }
      clearWholeTextRunColor(target)
    }, '添加色调')
  }

  const updateColorControl = (key: keyof ColorControls, value: number, historyLabel: string) => {
    update((target, document) => {
      const space: ColorControls['space'] = document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb'
      let fx = target.effects.find(item => item.kind === 'color-controls')
      if (!fx) {
        if (target.effects.length >= resourceLimits().maxEffectsPerLayer) return
        fx = effect('color-controls')
        // Color Adjust applies to content before shadows; keep it first.
        prependEffectRow(target, fx)
      } else {
        const index = target.effects.indexOf(fx)
        if (index > 0) moveEffectRow(target, index, 0)
      }
      fx.visible = true
      fx.colorControls = { ...(fx.colorControls ?? defaultColorControls()), space, [key]: value }
      if (document.schemaVersion < 17) document.schemaVersion = 17
    }, historyLabel)
  }

  const blurLabel = (kind: Effect['kind']) =>
    kind === 'motion-blur' ? '运动模糊' :
    kind === 'zoom-blur' ? '缩放模糊' :
    kind === 'gaussian-blur' || kind === 'blur' ? '图层模糊' :
    kind === 'background-blur' ? '背景模糊' : '玻璃'

  return (
    <>
      <SketchAppearancePreviewToggle editor={editor} doc={doc} />
      {supportsTints && (
        <section data-property-section="tints" aria-label={en ? 'Tints' : '色调'}>
          <CollapsibleHeader
            open={openSections.tints}
            onToggle={() => toggleSection('tints')}
            title={en ? 'Tints' : '色调'}
            trailing={
              <button
                type="button"
                aria-label={removeStacks ? (en ? 'Remove all tints' : '移除全部色调') : (en ? 'Add tint' : '添加色调')}
                title={removeStacks ? (en ? 'Remove all tints' : '移除全部色调') : (en ? 'Add tint' : '添加色调')}
                disabled={removeStacks
                  ? !tintEntries.length
                  : plainGroupTintHost
                    ? n.fills.length >= resourceLimits().maxFillsPerLayer
                    : tintEntries.length >= 1 || n.fills.length >= resourceLimits().maxFillsPerLayer}
                onClick={() => update((target, doc) => {
                  const plainGroup = target.kind === 'group' && !target.booleanOperation && !target.instance
                  const tintHost = plainGroup || target.kind === 'frame' || !!target.instance
                  if (removeStacks) {
                    for (let index = target.fills.length - 1; index >= 0; index--) {
                      if (plainGroup || target.fills[index].id === 'sketch-instance-tint') removePaintRow(target, 'fills', index, doc)
                    }
                  } else if (tintHost && !plainGroup) {
                    if (target.fills.length < resourceLimits().maxFillsPerLayer &&
                        !target.fills.some(entry => entry.id === 'sketch-instance-tint')) {
                      target.fills.push({ ...paint('#007aff'), id: 'sketch-instance-tint' })
                    }
                  } else if (target.fills.length < resourceLimits().maxFillsPerLayer) {
                    target.fills.push(paint('#007aff'))
                  }
                  clearWholeTextRunColor(target)
                }, removeStacks ? '移除全部色调' : '添加色调')}
              >
                {removeStacks ? <Minus size={15} /> : <Plus size={15} />}
              </button>
            }
          />
          {openSections.tints && tintEntries.length > 0 && tintEntries.map((tint, i) => (
              <StylePropertyRow
                key={tint.id}
                sketch
                label={`${en ? 'Tint' : '色调'} ${i + 1}`}
                drag={!layerLocked ? reorder(n, 'fills', tint.id) : undefined}
                dragLabel={en ? 'Drag to reorder tint' : '拖动排列色调'}
                blendTooltip={tint.blend && tint.blend !== 'normal' ? blendModeLabel(tint.blend, locale) : undefined}
                check={
                  <input
                    type="checkbox"
                    role="switch"
                    className="sketch-style-check"
                    aria-label={`${tr('启用')} ${en ? 'Tint' : '色调'} ${i + 1}`}
                    title={`${tr('启用')} ${en ? 'Tint' : '色调'} ${i + 1} · ${tr('按住 Option 点击可快速删除')}`}
                    checked={tint.visible}
                    onClick={event => {
                      if (!event.altKey) return
                      event.preventDefault()
                      update((target, doc) => {
                        const idx = target.fills.findIndex(entry => entry.id === tint.id)
                        if (idx >= 0) removePaintRow(target, 'fills', idx, doc)
                      }, '删除色调')
                    }}
                    onChange={event => {
                      const visible = event.currentTarget.checked
                      update(target => {
                        const item = target.fills.find(entry => entry.id === tint.id)
                        if (item) item.visible = visible
                      }, '切换色调可见性')
                    }}
                  />
                }
                actions={
                  <div className="mini-actions">
                    <button
                      type="button"
                      aria-label={`${tr('删除')} ${en ? 'Tint' : '色调'} ${i + 1}`}
                      title={tr('删除')}
                      onClick={() => update((target, doc) => {
                        const idx = target.fills.findIndex(entry => entry.id === tint.id)
                        if (idx >= 0) removePaintRow(target, 'fills', idx, doc)
                      }, '删除色调')}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                }
              >
                <div className="field-grid sketch-tint-fields">
                  <SketchVariableColorInput
                    editor={editor}
                    nodeId={n.id}
                    variablePath={`fills.${n.fills.findIndex(entry => entry.id === tint.id)}.color`}
                    label={en ? 'Tint color' : '色调颜色'}
                    value={tint.color}
                    onChange={color => update(target => {
                      const item = target.fills.find(entry => entry.id === tint.id)
                      if (item) {
                        const idx = target.fills.indexOf(item)
                        if (color !== item.color && idx >= 0) clearNodeBindings(target, [`fills.${idx}.color`])
                        item.color = color
                        reconcilePaintRowBindings(target, 'fills', idx)
                      }
                    }, '修改色调颜色')}
                  />
                  <NumberField
                    label={tr('不透明度 %')}
                    historyLabel="色调不透明度 %"
                    unit="percent"
                    diagnosticFamily={2}
                    min={0}
                    max={100}
                    value={tint.opacity * 100}
                    onChange={value => update(target => {
                      const item = target.fills.find(entry => entry.id === tint.id)
                      if (item) item.opacity = value / 100
                    }, '修改色调不透明度')}
                  />
                  <label className="labeled-select">
                    {tr('混合模式')}
                    <SketchSelect
                      aria-label={`${en ? 'Tint blend mode' : '色调混合模式'} ${i + 1}`}
                      value={tint.blend}
                      onChange={event => update(target => {
                        const item = target.fills.find(entry => entry.id === tint.id)
                        if (item) item.blend = event.target.value as Blend
                      }, '修改色调混合模式')}
                    >
                      {TINT_BLENDS.map(mode => (
                        <option key={mode} value={mode}>{blendModeLabel(mode, locale)}</option>
                      ))}
                    </SketchSelect>
                  </label>
                </div>
              </StylePropertyRow>
            ))
          }
        </section>
      )}

      <section data-property-section="shadows" aria-label={en ? 'Shadows' : '阴影'}>
        <CollapsibleHeader
          open={openSections.shadows}
          onToggle={() => toggleSection('shadows')}
          title={en ? 'Shadows' : '阴影'}
          trailing={<>
            <button
              type="button"
              aria-label={removeStacks ? (en ? 'Remove all shadows' : '移除全部阴影') : (en ? 'Add shadow' : '添加阴影')}
              title={removeStacks ? (en ? 'Remove all shadows' : '移除全部阴影') : (en ? 'Add shadow' : '添加阴影')}
              disabled={removeStacks ? !shadows.length : n.effects.length >= resourceLimits().maxEffectsPerLayer}
              onClick={() => {
                if (removeStacks) {
                  update(target => { filterEffectRows(target, item => item.kind !== 'shadow') }, '移除全部阴影')
                } else {
                  addShadowKind('shadow')
                }
              }}
            >
              {removeStacks ? <Minus size={15} /> : <Plus size={15} />}
            </button>
            {cleanupDisabledEffectsButton(fx => fx.kind === 'shadow')}
          </>}
        />
        {openSections.shadows && shadows.length > 0 && renderShadowRows(shadows, en ? 'Shadow' : '阴影')}
      </section>

      <section data-property-section="inner-shadows" aria-label={en ? 'Inner Shadows' : '内阴影'}>
        <CollapsibleHeader
          open={openSections.innerShadows}
          onToggle={() => toggleSection('innerShadows')}
          title={en ? 'Inner Shadows' : '内阴影'}
          trailing={<>
            <button
              type="button"
              aria-label={removeStacks ? (en ? 'Remove all inner shadows' : '移除全部内阴影') : (en ? 'Add inner shadow' : '添加内阴影')}
              title={removeStacks ? (en ? 'Remove all inner shadows' : '移除全部内阴影') : (en ? 'Add inner shadow' : '添加内阴影')}
              disabled={removeStacks ? !innerShadows.length : n.effects.length >= resourceLimits().maxEffectsPerLayer}
              onClick={() => {
                if (removeStacks) {
                  update(target => { filterEffectRows(target, item => item.kind !== 'inner-shadow') }, '移除全部内阴影')
                } else {
                  addShadowKind('inner-shadow')
                }
              }}
            >
              {removeStacks ? <Minus size={15} /> : <Plus size={15} />}
            </button>
            {cleanupDisabledEffectsButton(fx => fx.kind === 'inner-shadow')}
          </>}
        />
        {openSections.innerShadows && innerShadows.length > 0 && renderShadowRows(innerShadows, en ? 'Inner Shadow' : '内阴影')}
      </section>

      <SketchFadeSection editor={editor} doc={doc} node={n} update={update} hideWhenEmpty />

      <section data-property-section="blur" aria-label={en ? 'Effects' : '效果'}>
        <CollapsibleHeader
          open={openSections.blur}
          onToggle={() => toggleSection('blur')}
          title={en ? 'Effects' : '效果'}
          trailing={removeStacks ? (
            <button
              type="button"
              aria-label={en ? 'Remove blur' : '移除模糊'}
              title={en ? 'Remove blur' : '移除模糊'}
              disabled={!blurs.length}
              onClick={() => {
                onEditBlur?.(null)
                update(target => {
                  filterEffectRows(target, item => !SKETCH_BLUR_FAMILY.has(item.kind))
                }, '移除模糊')
              }}
            >
              <Minus size={15} />
            </button>
          ) : (
            <>
              {cleanupDisabledEffectsButton(fx => SKETCH_BLUR_FAMILY.has(fx.kind))}
              <AppSelect
                ariaLabel={tr('添加效果')}
                value=""
                options={[
                  { value: '', label: tr('＋ 添加') },
                  {
                    value: 'fade',
                    label: en ? 'Fade' : '渐隐',
                    disabled: !canUseSketchFade(n) || !!n.sketchFade || !!readSketchNodeBinding(doc, n, 'sketchSourceFade'),
                  },
                  ...SKETCH_BLUR_ADD_KINDS.map(kind => ({
                    value: kind,
                    label: tr(kind === 'motion-blur' ? '运动和缩放模糊' : kind === 'gaussian-blur' ? '图层模糊' : kind === 'background-blur' ? '背景模糊' : '玻璃'),
                    disabled: !canAddSketchEffect(kind, n.effects, n),
                  })),
                  {
                    value: 'noise',
                    label: tr('噪声'),
                    disabled: n.effects.length >= resourceLimits().maxEffectsPerLayer,
                  },
                  {
                    value: 'texture',
                    label: tr('纹理'),
                    disabled: n.effects.length >= resourceLimits().maxEffectsPerLayer,
                  },
                  {
                    value: 'color-controls',
                    label: en ? 'Color Adjust' : '色彩调整',
                    disabled: !!colorAdjust || n.effects.length >= resourceLimits().maxEffectsPerLayer,
                  },
                  ...(supportsTints ? [{
                    value: 'tint',
                    label: en ? 'Tint' : '色调',
                    disabled: plainGroupTintHost
                      ? n.fills.length >= resourceLimits().maxFillsPerLayer
                      : tintEntries.length >= 1 || n.fills.length >= resourceLimits().maxFillsPerLayer,
                  }] : []),
                ]}
                onChange={value => {
                  if (value === 'fade') {
                    if (editor.readOnly || layerLocked || isProtectedPage(doc, pageId ?? editor.state.page) || editor.state.busy || editor.interactionActive) return
                    update(target => { target.sketchFade = defaultSketchFade() }, '添加渐隐')
                    if (editor.state.doc.nodes[n.id]?.sketchFade) editor.set({ sketchFadeEdit: { id: n.id, stop: 0 } })
                  } else if (value === 'noise' || value === 'texture') {
                    if (editor.readOnly || layerLocked || isProtectedPage(doc, pageId ?? editor.state.page) || editor.state.busy || editor.interactionActive) return
                    update(target => {
                      if (target.effects.length < resourceLimits().maxEffectsPerLayer) target.effects.push(effect(value))
                    }, '添加效果')
                    sketchInspectorCollapseStore.setOpen('noiseTexture', true)
                  } else if (value === 'color-controls') {
                    if (editor.readOnly || layerLocked || isProtectedPage(doc, pageId ?? editor.state.page) || editor.state.busy || editor.interactionActive) return
                    update((target, document) => {
                      if (target.effects.some(item => item.kind === 'color-controls') || target.effects.length >= resourceLimits().maxEffectsPerLayer) return
                      const added = effect('color-controls')
                      added.colorControls = {
                        ...defaultColorControls(),
                        space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
                      }
                      prependEffectRow(target, added)
                      if (document.schemaVersion < 17) document.schemaVersion = 17
                    }, '切换色彩调整')
                    sketchInspectorCollapseStore.setOpen('colorAdjust', true)
                  } else if (value === 'tint') {
                    addTint()
                  } else if (value) {
                    sketchInspectorCollapseStore.setOpen('blur', true)
                    addBlurKind(value as typeof SKETCH_BLUR_ADD_KINDS[number])
                  }
                }}
              />
            </>
          )}
        />
        {openSections.blur && blurs.length > 0 && blurs.map(({ fx, index }, ordinal) => {
            const drag = !layerLocked
              ? reorder(n, 'effects', fx.id, Array.from(SKETCH_BLUR_FAMILY), () => onEditBlur?.(null))
              : undefined
            const dragLabel = en ? 'Drag to reorder blur' : '拖动排列模糊'
            return (
            <div key={fx.id} className="sketch-blur-entry">
              {nativeBlurSettings(fx.kind) || usesSketchRamp(fx) || fx.kind === 'blur' ? (
                <LiveBlurEffectPanel
                  key={`sketch:${fx.id}`}
                  editor={editor}
                  activeNodeId={n.id}
                  disabled={editor.readOnly || isEffectivelyLocked(doc, n.id, editor.parentMap(doc))}
                  page={pageId ?? editor.state.page}
                  documentId={doc.id}
                  effectId={fx.id}
                  readout={blurReadout?.effectId === fx.id ? blurReadout : undefined}
                  effect={fx}
                  layer={n}
                  label={blurLabel(fx.kind)}
                  sketchModes={usesSketchRamp(fx) || isSketchProgressiveBlur(fx.kind) || fx.kind === 'blur'}
                  sketchBlurType={{
                    ariaLabel: en ? 'Blur type' : '模糊类型',
                    value: (fx.kind === 'blur' ? 'gaussian-blur' : fx.kind) as SketchBlurType,
                    options: ([
                      { value: 'gaussian-blur', label: en ? 'Layer blur' : '图层模糊' },
                      { value: 'motion-blur', label: en ? 'Motion Blur' : '动感模糊' },
                      { value: 'zoom-blur', label: en ? 'Zoom Blur' : '缩放模糊' },
                      { value: 'background-blur', label: en ? 'Background Blur' : '背景模糊' },
                    ] as const).map(option => ({
                      ...option,
                      disabled: option.value !== fx.kind &&
                        !canAddSketchEffect(option.value, n.effects, n),
                    })),
                    onChange: nextKind => {
                      update((target, document) => {
                        const current = applyBlurEffectEdit(target, fx.id, item => switchSketchBlurKind(item, nextKind))
                        if (!current) return
                        if ((current.kind === 'gaussian-blur' || current.kind === 'motion-blur') && document.schemaVersion < 18)
                          document.schemaVersion = 18
                        if (current.kind === 'zoom-blur' && document.schemaVersion < 19)
                          document.schemaVersion = 19
                      }, '切换模糊类型')
                    },
                  }}
                  leadingCheck={effectCheck(fx, en ? 'Blur' : '模糊', ordinal + 1)}
                  blurStopIndex={blurEffectIndex === index ? blurStopIndex : undefined}
                  onSelectBlurStop={blurEffectIndex === index ? onSelectBlurStop : undefined}
                  styleScale={units.style}
                  coordinateScale={[units.x, units.y]}
                  styleDescription={styleDescription}
                  openOnCreate={fx.id === blurToOpen}
                  onOpened={() => setBlurToOpen(null)}
                  editing={blurEffectIndex === index}
                  onEdit={onEditBlur && (enable => onEditBlur(enable ? index : null))}
                  onChange={(label, apply) => update((target, document) => {
                    const current = applyBlurEffectEdit(target, fx.id, apply, { promoteBlurToGaussian: true })
                    if (!current) return
                    if ((current.gradientBlur || current.inactiveGradientBlur) && document.schemaVersion < 9) document.schemaVersion = 9
                    if (current.colorControls && document.schemaVersion < 17) document.schemaVersion = 17
                    if ((current.kind === 'gaussian-blur' || current.kind === 'motion-blur') && document.schemaVersion < 18) document.schemaVersion = 18
                    if (current.kind === 'zoom-blur' && document.schemaVersion < 19) document.schemaVersion = 19
                  }, label)}
                  actions={effectRowActions(index, true, en ? 'Blur' : '模糊', ordinal + 1, blurs.map(entry => entry.fx.id))}
                  drag={drag}
                  dragLabel={dragLabel}
                  fillNotice={backdropFillNotice(fx)}
                />
              ) : (
                <StylePropertyRow
                  sketch
                  label={tr('玻璃')}
                  effect
                  drag={drag}
                  dragLabel={dragLabel}
                  check={effectCheck(fx, en ? 'Blur' : '模糊', ordinal + 1)}
                  actions={effectRowActions(index, true, en ? 'Blur' : '模糊', ordinal + 1, blurs.map(entry => entry.fx.id))}
                  extra={fx.glass && (
                    <GlassEffectPanel
                      effect={fx}
                      editor={editor}
                      nodeId={n.id}
                      effectIndex={index}
                      mode="sketch"
                      styleScale={units.style}
                      styleDescription={styleDescription}
                      documentSpace={doc.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb'}
                      openOnCreate={fx.id === glassToOpen}
                      onOpened={() => setGlassToOpen(null)}
                      onChange={apply => update(target => {
                        const current = target.effects.find(item => item.id === fx.id)
                        if (current?.glass) apply(current)
                      }, '修改玻璃效果')}
                    />
                  )}
                >
                  {backdropFillNotice(fx)}
                </StylePropertyRow>
              )}
            </div>
            )
          })
        }
      </section>

      {noiseAndTexture.length > 0 && <section data-property-section="noise-texture" aria-label={en ? 'Noise & Texture' : '噪声与纹理'}>
        <CollapsibleHeader
          open={openSections.noiseTexture}
          onToggle={() => toggleSection('noiseTexture')}
          title={en ? 'Noise & Texture' : '噪声与纹理'}
          trailing={removeStacks ? (
            <button
              type="button"
              aria-label={en ? 'Remove noise and texture' : '移除噪声与纹理'}
              title={en ? 'Remove noise and texture' : '移除噪声与纹理'}
              disabled={!noiseAndTexture.length}
              onClick={() => update(target => {
                filterEffectRows(target, item => item.kind !== 'noise' && item.kind !== 'texture')
              }, '移除噪声与纹理')}
            >
              <Minus size={15} />
            </button>
          ) : (
            <>
              <AppSelect
                ariaLabel={en ? 'Add Noise or Texture' : '添加噪声或纹理'}
                value=""
                disabled={n.effects.length >= resourceLimits().maxEffectsPerLayer}
                options={[
                  { value: '', label: tr('＋ 添加') },
                  { value: 'noise', label: tr('噪声') },
                  { value: 'texture', label: tr('纹理') },
                ]}
                onChange={value => {
                  if (value === 'noise' || value === 'texture') {
                    update(target => {
                      if (target.effects.length < resourceLimits().maxEffectsPerLayer) target.effects.push(effect(value))
                    }, '添加效果')
                    sketchInspectorCollapseStore.setOpen('noiseTexture', true)
                  }
                }}
              />
              {cleanupDisabledEffectsButton(fx => fx.kind === 'noise' || fx.kind === 'texture')}
            </>
          )}
        />
        {openSections.noiseTexture && (() => {
          const ntGroupIds = noiseAndTexture.map(entry => entry.fx.id)
          return noiseAndTexture.map(({ fx, index }, ordinal) => {
            const kindLabel = fx.kind === 'noise' ? tr('噪声') : tr('纹理')
            const noise = fx.kind === 'noise' ? noiseSettings(fx) : undefined
            return (
              <StylePropertyRow
                key={fx.id}
                sketch
                label={`${kindLabel} ${ordinal + 1}`}
                drag={!layerLocked ? reorder(n, 'effects', fx.id, NOISE_TEXTURE_EFFECTS, () => onEditBlur?.(null)) : undefined}
                dragLabel={en ? `Drag to reorder ${kindLabel.toLowerCase()}` : `拖动排列${kindLabel}`}
                blendTooltip={fx.blend && fx.blend !== 'normal' ? blendModeLabel(fx.blend, locale) : undefined}
                effect
                check={effectCheck(fx, kindLabel, ordinal + 1)}
                actions={effectRowActions(index, true, kindLabel, ordinal + 1, ntGroupIds)}
              >
                {fx.kind === 'noise' && noise ? (
                  <>
                    <div className="field-grid effect-fields">
                      {bindEffect(`effects.${index}.opacity`, '噪点强度', <UnitNumberField
                        historyLabel="强度 %"
                        unit="percent"
                        diagnosticFamily={2}
                        unitScale={1}
                        label={tr('强度 %')}
                        value={fx.opacity * 100}
                        min={0}
                        max={100}
                        step={1}
                        onChange={value => update(target => {
                          const current = target.effects.find(item => item.id === fx.id)
                          if (current) current.opacity = value / 100
                        })}
                      />)}
                    </div>
                    <div className="noise-effect-controls" data-testid="noise-effect-controls">
                      <label className="labeled-select">
                        <span>{en ? 'Noise type' : '噪点模式'}</span>
                        <SketchSelect
                          aria-label={en ? 'Noise type' : '噪点模式'}
                          value={noise.mode}
                          onChange={event => {
                            const mode = event.currentTarget.value as 'monotone' | 'duotone' | 'multitone'
                            update(target => {
                              const current = target.effects.find(item => item.id === fx.id)
                              if (!current) return
                              patchNoiseSettings(current, values => {
                                values.mode = mode
                                if (mode === 'duotone' && !values.secondaryColor) values.secondaryColor = '#ffffff'
                                else if (mode !== 'duotone') delete values.secondaryColor
                              })
                            }, '修改噪点模式')
                          }}
                        >
                          <option value="monotone">{en ? 'Mono' : '单色'}</option>
                          <option value="duotone">{en ? 'Duo' : '双色'}</option>
                          <option value="multitone">{en ? 'Multi' : '多色'}</option>
                        </SketchSelect>
                      </label>
                      <div className="field-grid effect-fields">
                        {bindEffect(`effects.${index}.noise.density`, '颗粒密度', <UnitNumberField
                          historyLabel="颗粒密度"
                          unit="number"
                          diagnosticFamily={2}
                          unitScale={1}
                          label={tr('颗粒密度')}
                          value={noise.density}
                          min={0}
                          max={1}
                          step={0.05}
                          onChange={value => update(target => {
                            const current = target.effects.find(item => item.id === fx.id)
                            if (current) patchNoiseSettings(current, values => { values.density = value })
                          }, '修改颗粒密度')}
                        />)}
                        <NumberField
                          historyLabel="噪点种子"
                          unit="number"
                          diagnosticFamily={2}
                          label={en ? 'Seed' : '随机种子'}
                          value={noise.seed ?? 1}
                          min={0}
                          max={1_000_000}
                          step={1}
                          onChange={value => update(target => {
                            const current = target.effects.find(item => item.id === fx.id)
                            if (current) patchNoiseSettings(current, values => { values.seed = Math.max(0, Math.round(value)) })
                          }, '修改噪点种子')}
                        />
                        {([0, 1] as const).map(axis => (
                          <Fragment key={axis}>{bindEffect(`effects.${index}.noise.noiseSize`, '噪点尺寸', <UnitNumberField
                            historyLabel={axis === 0 ? '噪点尺寸 X' : '噪点尺寸 Y'}
                            unit="length"
                            diagnosticFamily={2}
                            unitScale={axis === 0 ? units.x : units.y}
                            label={en ? (axis === 0 ? 'Noise size X' : 'Noise size Y') : (axis === 0 ? '噪点尺寸 X' : '噪点尺寸 Y')}
                            value={noise.noiseSize[axis]}
                            min={0.1}
                            max={1000}
                            step={0.5}
                            onChange={value => update(target => {
                              const current = target.effects.find(item => item.id === fx.id)
                              if (current) patchNoiseSettings(current, values => { values.noiseSize[axis] = value })
                            }, axis === 0 ? '修改噪点尺寸 X' : '修改噪点尺寸 Y')}
                          />)}</Fragment>
                        ))}
                      </div>
                      {noise.mode !== 'multitone' && (
                        <ColorInput
                          editor={editor}
                          nodeId={n.id}
                          variablePath={`effects.${index}.color`}
                          label={en ? 'Noise color' : '噪点主色'}
                          value={fx.color}
                          onChange={color => update(target => {
                            const current = target.effects.find(item => item.id === fx.id)
                            if (!current) return
                            const currentIndex = target.effects.indexOf(current)
                            if (color !== current.color && currentIndex >= 0) clearNodeBindings(target, [`effects.${currentIndex}.color`])
                            current.color = color
                          }, '修改噪点颜色')}
                        />
                      )}
                      {noise.mode === 'duotone' && (
                        <ColorInput
                          label={en ? 'Secondary noise color' : '噪点辅色'}
                          value={noise.secondaryColor ?? '#ffffff'}
                          onChange={color => update(target => {
                            const current = target.effects.find(item => item.id === fx.id)
                            if (current) patchNoiseSettings(current, values => { values.secondaryColor = color })
                          }, '修改噪点辅色')}
                        />
                      )}
                    </div>
                    <label className="labeled-select">
                      {tr('混合模式')}
                      <SketchSelect
                        aria-label={tr('效果混合模式')}
                        data-testid="effect-blend-select"
                        value={fx.blend ?? 'normal'}
                        onChange={event => update(target => {
                          const current = target.effects.find(item => item.id === fx.id)
                          if (current) current.blend = event.target.value as Blend
                        }, '修改效果混合模式')}
                      >
                        {blendModes.map(mode => (
                          <option key={mode} value={mode}>{blendModeLabel(mode, locale)}</option>
                        ))}
                      </SketchSelect>
                    </label>
                  </>
                ) : fx.texture ? (
                  <>
                    <div className="field-grid effect-fields">
                      {bindEffect(`effects.${index}.radius`, '位移半径', <UnitNumberField
                        unitDescription={styleDescription}
                        historyLabel="位移半径"
                        unit="length"
                        diagnosticFamily={2}
                        unitScale={units.style}
                        label={tr('位移半径')}
                        value={fx.radius}
                        min={0}
                        max={1000}
                        step={1}
                        onChange={value => update(target => {
                          const current = target.effects.find(item => item.id === fx.id)
                          if (current) current.radius = value
                        })}
                      />)}
                      {bindEffect(`effects.${index}.opacity`, '纹理强度', <UnitNumberField
                        historyLabel="强度 %"
                        unit="percent"
                        diagnosticFamily={2}
                        unitScale={1}
                        label={tr('强度 %')}
                        value={fx.opacity * 100}
                        min={0}
                        max={100}
                        step={1}
                        onChange={value => update(target => {
                          const current = target.effects.find(item => item.id === fx.id)
                          if (current) current.opacity = value / 100
                        })}
                      />)}
                    </div>
                    <label className="labeled-select">
                      {tr('纹理样式')}
                      <SketchSelect
                        aria-label={tr('纹理样式')}
                        value={fx.texture.noise ?? 'figma'}
                        onChange={event => {
                          const noiseStyle = event.target.value as 'figma' | 'gabor' | 'perlin'
                          update(target => {
                            const t = target.effects.find(item => item.id === fx.id)?.texture
                            if (t) t.noise = noiseStyle
                          })
                        }}
                      >
                        <option value="figma">{tr('颗粒')}</option>
                        <option value="gabor">Gabor</option>
                        <option value="perlin">Perlin</option>
                      </SketchSelect>
                    </label>
                    <div className="field-grid effect-fields">
                      {([0, 1] as const).map(axis => (
                        <Fragment key={axis}>{bindEffect(`effects.${index}.texture.noiseSize`, '纹理尺寸', <UnitNumberField
                          historyLabel={axis === 0 ? '纹理尺寸 X' : '纹理尺寸 Y'}
                          unit="length"
                          diagnosticFamily={2}
                          unitScale={axis === 0 ? units.x : units.y}
                          label={tr(axis === 0 ? '纹理尺寸 X' : '纹理尺寸 Y')}
                          value={fx.texture?.noiseSize[axis] ?? 8}
                          min={0.001}
                          max={10000}
                          step={0.5}
                          onChange={value => update(target => {
                            const t = target.effects.find(item => item.id === fx.id)?.texture
                            if (t) t.noiseSize[axis] = value
                          })}
                        />)}</Fragment>
                      ))}
                    </div>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        role="switch"
                        className="sketch-style-check"
                        checked={fx.texture.clipToShape}
                        onChange={event => {
                          const checked = event.currentTarget.checked
                          update(target => {
                            const t = target.effects.find(item => item.id === fx.id)?.texture
                            if (t) t.clipToShape = checked
                          })
                        }}
                      />
                      {tr('裁剪到形状')}
                    </label>
                    <label className="labeled-select">
                      {tr('混合模式')}
                      <SketchSelect
                        aria-label={tr('效果混合模式')}
                        data-testid="effect-blend-select"
                        value={fx.blend ?? 'normal'}
                        onChange={event => update(target => {
                          const current = target.effects.find(item => item.id === fx.id)
                          if (current) current.blend = event.target.value as Blend
                        }, '修改效果混合模式')}
                      >
                        {blendModes.map(mode => (
                          <option key={mode} value={mode}>{blendModeLabel(mode, locale)}</option>
                        ))}
                      </SketchSelect>
                    </label>
                  </>
                ) : null}
              </StylePropertyRow>
            )
          })
        })()}
      </section>}

      {colorAdjust && <section data-property-section="color-adjust" aria-label={en ? 'Color Adjust' : '色彩调整'}>
        <CollapsibleHeader
          open={openSections.colorAdjust}
          onToggle={() => toggleSection('colorAdjust')}
          title={en ? 'Color Adjust' : '色彩调整'}
          leading={
            <input
              type="checkbox"
              role="switch"
              className="sketch-style-check"
              aria-label={en ? 'Enable color adjust' : '启用色彩调整'}
              checked={!!colorAdjust?.visible}
              disabled={!colorAdjust && n.effects.length >= resourceLimits().maxEffectsPerLayer}
              onChange={event => {
                const checked = event.currentTarget.checked
                update((target, document) => {
                  const existing = target.effects.find(item => item.kind === 'color-controls')
                  if (existing) {
                    existing.visible = checked
                    existing.colorControls = {
                      ...(existing.colorControls ?? defaultColorControls()),
                      space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
                    }
                    if (checked) {
                      const index = target.effects.indexOf(existing)
                      if (index > 0) moveEffectRow(target, index, 0)
                    }
                  } else if (checked && target.effects.length < resourceLimits().maxEffectsPerLayer) {
                    const added = effect('color-controls')
                    added.colorControls = {
                      ...(added.colorControls ?? defaultColorControls()),
                      space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
                    }
                    prependEffectRow(target, added)
                    if (document.schemaVersion < 17) document.schemaVersion = 17
                  }
                }, '切换色彩调整')
              }}
            />
          }
          trailing={
            <>
              <button
                type="button"
                aria-label={en ? 'Reset color adjust' : '重置色彩调整'}
                title={en ? 'Reset' : '重置'}
                disabled={!colorAdjust || isIdentityColorControls(colorAdjust.colorControls)}
                onClick={() => update((target, document) => {
                  const existing = target.effects.find(item => item.kind === 'color-controls')
                  if (!existing) return
                  existing.colorControls = {
                    ...(existing.colorControls ?? defaultColorControls()),
                    space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
                    hue: 0,
                    saturation: 1,
                    brightness: 0,
                    contrast: 1,
                  }
                  if (document.schemaVersion < 17) document.schemaVersion = 17
                }, '重置色彩调整')}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {en ? 'Reset' : '重置'}
              </button>
              {colorAdjust && (
                <button
                  type="button"
                  aria-label={en ? 'Remove color adjust' : '移除色彩调整'}
                  title={tr('删除')}
                  onClick={() => update(target => {
                    const idx = target.effects.findIndex(item => item.id === colorAdjust.id)
                    if (idx >= 0) removeEffectRow(target, idx)
                  }, '移除色彩调整')}
                >
                  <Trash2 size={13} />
                </button>
              )}
              {cleanupDisabledEffectsButton(fx => fx.kind === 'color-controls')}
            </>
          }
        />
        {openSections.colorAdjust && (
          <div className="field-grid effect-fields sketch-color-adjust-fields">
            <NumberField
              label={en ? 'Hue °' : '色相 °'}
              historyLabel="色相 °"
              unit="angle"
              formatValue={value => String(Number(value.toFixed(2)))}
              sliderLabel={en ? 'Hue slider' : '色相滑块'}
              sliderResetValue={0}
              diagnosticFamily={2}
              min={-180}
              max={180}
              step={1}
              value={radToDeg(colorControls.hue)}
              onChange={degrees => updateColorControl('hue', degToRad(degrees), '色相 °')}
            />
            <NumberField
              label={tr('饱和度')}
              historyLabel="饱和度"
              unit="number"
              sliderLabel={en ? 'Saturation slider' : '饱和度滑块'}
              sliderResetValue={1}
              diagnosticFamily={2}
              min={0}
              max={4}
              step={0.05}
              value={colorControls.saturation}
              onChange={value => updateColorControl('saturation', value, '饱和度')}
            />
            <NumberField
              label={tr('亮度')}
              historyLabel="亮度"
              unit="number"
              sliderLabel={en ? 'Brightness slider' : '亮度滑块'}
              sliderResetValue={0}
              diagnosticFamily={2}
              min={-1}
              max={1}
              step={0.05}
              value={colorControls.brightness}
              onChange={value => updateColorControl('brightness', value, '亮度')}
            />
            <NumberField
              label={tr('对比度')}
              historyLabel="对比度"
              unit="number"
              sliderLabel={en ? 'Contrast slider' : '对比度滑块'}
              sliderResetValue={1}
              diagnosticFamily={2}
              min={0}
              max={4}
              step={0.05}
              value={colorControls.contrast}
              onChange={value => updateColorControl('contrast', value, '对比度')}
            />
          </div>
        )}
      </section>}
    </>
  )
}
