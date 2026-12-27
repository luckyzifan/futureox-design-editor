import { SketchSelect } from './SketchSelect'
import { applyGlassMaterial, glassDepthForDisplay, glassDepthForModel, glassTintColor } from './GlassEffectPanel'
import { degToRad, radToDeg } from './blur-settings'
import { ColorInput } from './ColorInput'
import { MixedNumberField } from './MixedNumberField'
import { NumberField } from './fields'
import { splitColorAlpha } from './ColorPickerPopover'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { GLASS_DEFAULT_TINT_OPACITY, defaultColorControls, type DesignDocument, type DesignNode, type Effect } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { usePropertyText } from './property-interface-messages'
import { propertyExpression, type NumericUnit } from './numeric-expression'
import { commonValue } from './selection-properties'
import { editStyleSlot, type StyleSlot } from './style-stack'
import { pruneInvalidIndexedBindings } from './paint-row-clipboard'
import { clearNodeBindings } from './node-binding-cleanup'

/** Sketch multi-select effect cards (#5838). The shared effect dropdown can
 * add color adjust and glass; these cards render the Sketch
 * parameter sets — hue/saturation/brightness/contrast sliders and the
 * material/tint/0..100 optical depth controls — instead of the empty card and
 * Figma-only bevel/splay/raw-depth fields leaked before #5838. */

type EditSlotEffects = (apply: (fx: Effect, document: DesignDocument, node: DesignNode) => void, label: string) => void

function multiEffectEditBlocked(editor: Editor, ids: readonly string[]): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return true
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return true
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  return ids.some(id =>
    isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, scope) !== null,
  )
}

function editSlotEffectsFactory(editor: Editor, slot: StyleSlot): EditSlotEffects {
  return (apply, label) => {
    if (multiEffectEditBlocked(editor, slot.ids)) return
    editor.updateProperties(slot.ids, (node, document) => {
      if (isProtectedPage(document, editor.state.page)) return
      const draftParents = allParents(document)
      const draftScope = createProtectedNodeScope(document, draftParents)
      if (slot.ids.some(id => isEffectivelyLocked(document, id, draftParents) || protectedNodeReason(document, id, draftScope) !== null)) return
      editStyleSlot(node, 'effects', slot, item => apply(item as Effect, document, node))
      pruneInvalidIndexedBindings(node)
    }, label)
  }
}

function clampNumber(value: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min
}

type ColorAdjustField = {
  key: 'hue' | 'saturation' | 'brightness' | 'contrast'
  suffix: string
  enSlider: string
  unit: NumericUnit
  min: number
  max: number
  step: number
  reset: number
  read: (fx: Effect) => number
  toModel: (value: number) => number
}

const colorAdjustFields: readonly ColorAdjustField[] = [
  { key: 'hue', suffix: '色相 °', enSlider: 'Hue slider', unit: 'angle', min: -180, max: 180, step: 1, reset: 0,
    read: fx => radToDeg(fx.colorControls?.hue ?? 0), toModel: degToRad },
  { key: 'saturation', suffix: '饱和度', enSlider: 'Saturation slider', unit: 'number', min: 0, max: 4, step: 0.05, reset: 1,
    read: fx => fx.colorControls?.saturation ?? 1, toModel: value => value },
  { key: 'brightness', suffix: '亮度', enSlider: 'Brightness slider', unit: 'number', min: -1, max: 1, step: 0.05, reset: 0,
    read: fx => fx.colorControls?.brightness ?? 0, toModel: value => value },
  { key: 'contrast', suffix: '对比度', enSlider: 'Contrast slider', unit: 'number', min: 0, max: 4, step: 0.05, reset: 1,
    read: fx => fx.colorControls?.contrast ?? 1, toModel: value => value },
]

export function SketchMultiColorAdjustFields({ editor, slot, selected, label }: {
  editor: Editor
  slot: StyleSlot
  selected: DesignNode[]
  label: (suffix: string) => string
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const items = selected
    .filter(node => slot.ids.includes(node.id))
    .map(node => node.effects[slot.index])
    .filter((fx): fx is Effect => !!fx && fx.kind === 'color-controls')
  if (!items.length) return null
  const blocked = multiEffectEditBlocked(editor, slot.ids)
  const edit = editSlotEffectsFactory(editor, slot)
  const write = (key: ColorAdjustField['key'], value: number, historyLabel: string) =>
    edit((fx, document) => {
      fx.visible = true
      fx.colorControls = {
        ...(fx.colorControls ?? defaultColorControls()),
        space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
        [key]: value,
      }
      if (document.schemaVersion < 17) document.schemaVersion = 17
    }, historyLabel)
  return <div className="field-grid effect-fields sketch-color-adjust-fields" data-testid="multi-sketch-color-adjust">
    {colorAdjustFields.map(field => {
      const values = items.map(field.read)
      const shared = commonValue(values)
      const fieldLabel = label(field.suffix)
      const sliderLabel = en ? field.enSlider : `${field.suffix.replace(' °', '')}滑块`
      const commit = (value: number) => write(field.key, field.toModel(clampNumber(value, field.min, field.max)), fieldLabel)
      const commitExpression = (expr: string) => edit((fx, document) => {
        const base = field.read(fx)
        const evaluated = Math.max(field.min, Math.min(field.max, propertyExpression(expr, base, field.unit)))
        fx.visible = true
        fx.colorControls = {
          ...(fx.colorControls ?? defaultColorControls()),
          space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
          [field.key]: field.toModel(evaluated),
        }
        if (document.schemaVersion < 17) document.schemaVersion = 17
      }, fieldLabel)
      return shared !== undefined
        ? <NumberField key={field.key} label={fieldLabel} historyLabel={fieldLabel} unit={field.unit}
            diagnosticFamily={2} sliderLabel={sliderLabel} sliderResetValue={field.reset}
            min={field.min} max={field.max} step={field.step} disabled={blocked} value={shared} onChange={commit} />
        : <MixedNumberField key={field.key} label={fieldLabel} historyLabel={fieldLabel} unit={field.unit}
            diagnosticFamily={2} min={field.min} max={field.max} bases={values} disabled={blocked} value={undefined}
            onExpression={commitExpression} onChange={commit} />
    })}
  </div>
}

export function SketchMultiGlassFields({ editor, slot, selected, label, styleScale = 1 }: {
  editor: Editor
  slot: StyleSlot
  selected: DesignNode[]
  label: (suffix: string) => string
  styleScale?: number
}) {
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const items = selected
    .filter(node => slot.ids.includes(node.id))
    .map(node => node.effects[slot.index])
    .filter((fx): fx is Effect => !!fx && fx.kind === 'glass')
  if (!items.length) return null
  const blocked = multiEffectEditBlocked(editor, slot.ids)
  const edit = editSlotEffectsFactory(editor, slot)
  const materials = items.map(fx => fx.glass?.material ?? 'custom')
  const sharedMaterial = commonValue(materials)
  const mixedMaterial = sharedMaterial === undefined
  const material = sharedMaterial ?? 'mixed'
  // Sketch stores depth in a 0..1 optical unit (16 document px) displayed as
  // 0..100; Figma keeps raw document px up to 1000 (#4791 normalization).
  const glassNumber = (opts: {
    key: string
    suffix: string
    slider: string
    reset: number
    read: (fx: Effect) => number
    write: (fx: Effect, value: number) => void
  }) => {
    const values = items.map(opts.read)
    const shared = commonValue(values)
    const fieldLabel = label(opts.suffix)
    const commit = (value: number) => edit((fx, _doc, node) => {
      clearNodeBindings(node, [`effects.${slot.index}.glass.${opts.key}`])
      opts.write(fx, clampNumber(value, 0, 100))
    }, fieldLabel)
    const commitExpression = (expr: string) => edit((fx, _doc, node) => {
      clearNodeBindings(node, [`effects.${slot.index}.glass.${opts.key}`])
      const base = opts.read(fx)
      opts.write(fx, Math.max(0, Math.min(100, propertyExpression(expr, base, 'number'))))
    }, fieldLabel)
    return shared !== undefined
      ? <NumberField key={opts.key} label={fieldLabel} historyLabel={fieldLabel} unit="number" diagnosticFamily={2}
          sliderLabel={opts.slider} sliderResetValue={opts.reset}
          min={0} max={100} disabled={blocked} value={shared} onChange={commit} />
      : <MixedNumberField key={opts.key} label={fieldLabel} historyLabel={fieldLabel} unit="number" diagnosticFamily={2}
          min={0} max={100} bases={values} disabled={blocked} value={undefined} onExpression={commitExpression} onChange={commit} />
  }
  const readTintParts = (fx: Effect) => {
    const baseColor = splitColorAlpha(fx.color || '#ffffff').color
    const source = fx.glass?.tintColor ?? ((fx.glass?.material ?? 'custom') === 'tinted'
      ? glassTintColor(baseColor)
      : glassTintColor(baseColor, 0))
    const parts = splitColorAlpha(source)
    return {
      color: parts.color,
      alpha: clampNumber(Number(parts.opacity), 0, 100) / 100,
    }
  }
  const tintPartsList = items.map(readTintParts)
  const tintedDisplayParts = items.filter(fx => (fx.glass?.material ?? 'custom') !== 'clear').map(readTintParts)
  const displayParts = tintedDisplayParts.length ? tintedDisplayParts : tintPartsList
  const tintBase = displayParts[0]?.color ?? '#ffffff'
  const tintAlphas = tintPartsList.map(part => part.alpha)
  const sharedTintAlpha = commonValue(tintAlphas)
  const tintOpacityValues = tintAlphas.map(alpha => alpha * 100)
  const sharedTintOpacity = commonValue(tintOpacityValues)
  const writeTintColor = (color: string, opacity: number | undefined, historyLabel: string) =>
    edit((fx, _doc, node) => {
      if (!fx.glass) return
      clearNodeBindings(node, [`effects.${slot.index}.glass.tintColor`, `effects.${slot.index}.color`])
      const own = readTintParts(fx)
      const wasClear = (fx.glass.material ?? 'custom') === 'clear'
      if (wasClear) fx.glass.material = 'tinted'
      const fallbackAlpha = wasClear && !fx.glass.tintColor ? GLASS_DEFAULT_TINT_OPACITY : own.alpha
      const alpha = opacity !== undefined && Number.isFinite(opacity) ? clampNumber(opacity, 0, 1) : fallbackAlpha
      const tint = glassTintColor(color, alpha)
      fx.glass.tintColor = tint
      fx.color = tint
    }, historyLabel)
  const writeTintOpacity = (opacity: number, historyLabel: string) =>
    edit((fx, _doc, node) => {
      if (!fx.glass) return
      clearNodeBindings(node, [`effects.${slot.index}.glass.tintColor`, `effects.${slot.index}.color`])
      const own = readTintParts(fx)
      if ((fx.glass.material ?? 'custom') === 'clear') fx.glass.material = 'tinted'
      const tint = glassTintColor(own.color, clampNumber(opacity, 0, 1))
      fx.glass.tintColor = tint
      fx.color = tint
    }, historyLabel)
  const writeTintOpacityExpression = (expr: string, historyLabel: string) =>
    edit((fx, _doc, node) => {
      if (!fx.glass) return
      clearNodeBindings(node, [`effects.${slot.index}.glass.tintColor`, `effects.${slot.index}.color`])
      const own = readTintParts(fx)
      if ((fx.glass.material ?? 'custom') === 'clear') fx.glass.material = 'tinted'
      const evaluated = clampNumber(propertyExpression(expr, own.alpha * 100, 'percent'), 0, 100)
      const tint = glassTintColor(own.color, evaluated / 100)
      fx.glass.tintColor = tint
      fx.color = tint
    }, historyLabel)
  return <div className="field-grid effect-fields sketch-multi-glass-fields" data-testid="multi-sketch-glass-fields">
    {glassNumber({
      key: 'refraction', suffix: '扭曲', slider: en ? 'Distortion slider' : '扭曲滑块', reset: 50,
      read: fx => (fx.glass?.refraction ?? 0) * 100,
      write: (fx, value) => { if (fx.glass) fx.glass.refraction = value / 100 },
    })}
    {glassNumber({
      key: 'depth', suffix: '深度', slider: en ? 'Depth slider' : '深度滑块', reset: 50 * styleScale,
      read: fx => glassDepthForDisplay('sketch', fx.glass?.depth ?? 0),
      write: (fx, value) => { if (fx.glass) fx.glass.depth = glassDepthForModel('sketch', value) },
    })}
    {glassNumber({
      key: 'dispersion', suffix: '色差', slider: en ? 'Chroma slider' : '色差滑块', reset: 0,
      read: fx => (fx.glass?.dispersion ?? 0) * 100,
      write: (fx, value) => { if (fx.glass) fx.glass.dispersion = value / 100 },
    })}
    <label className="labeled-select">
      <span>{en ? 'Material' : '玻璃材质'}</span>
      <SketchSelect
        data-testid="multi-sketch-glass-material"
        aria-label={en ? 'Glass material' : '玻璃材质'}
        disabled={blocked}
        value={material}
        onChange={event => {
          const next = event.currentTarget.value
          if (next !== 'clear' && next !== 'tinted' && next !== 'custom') return
          edit((fx, _doc, node) => {
            const hadTintBinding = clearNodeBindings(node, [`effects.${slot.index}.glass.tintColor`, `effects.${slot.index}.color`])
            if (hadTintBinding && fx.glass) {
              delete fx.glass.tintColor
              fx.color = '#ffffff'
            }
            applyGlassMaterial(fx, next)
            if (fx.glass?.tintColor) fx.color = fx.glass.tintColor
          }, en ? 'Change glass material' : '修改玻璃材质')
        }}
      >
        {mixedMaterial && <option value="mixed" disabled>{en ? 'Mixed' : tr('混合')}</option>}
        <option value="clear">{en ? 'Clear' : '清透'}</option>
        <option value="tinted">{en ? 'Tinted' : '染色'}</option>
        <option value="custom">{en ? 'Custom' : '自定义'}</option>
      </SketchSelect>
    </label>
    {material !== 'clear' && (
      <div data-testid="multi-sketch-glass-tint" className="sketch-glass-tint">
        <ColorInput
          label={en ? 'Glass tint' : '玻璃染色'}
          value={tintBase}
          opacity={sharedTintAlpha}
          opacityMixed={sharedTintAlpha === undefined}
          disabled={blocked}
          onChange={(color, nextOpacity) => writeTintColor(color, nextOpacity, en ? 'Edit glass tint' : '修改玻璃染色')}
        />
        {sharedTintOpacity !== undefined ? (
          <NumberField
            label={tr('染色不透明度 %')}
            historyLabel="染色不透明度 %"
            diagnosticFamily={2}
            unit="percent"
            min={0}
            max={100}
            disabled={blocked}
            value={sharedTintOpacity}
            onChange={value => writeTintOpacity(value / 100, tr('染色不透明度 %'))}
          />
        ) : (
          <MixedNumberField
            label={tr('染色不透明度 %')}
            historyLabel="染色不透明度 %"
            diagnosticFamily={2}
            unit="percent"
            min={0}
            max={100}
            bases={tintOpacityValues}
            disabled={blocked}
            value={undefined}
            onExpression={expr => writeTintOpacityExpression(expr, tr('染色不透明度 %'))}
            onChange={value => writeTintOpacity(value / 100, tr('染色不透明度 %'))}
          />
        )}
      </div>
    )}
  </div>
}
