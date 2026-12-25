import { SketchSelect } from './SketchSelect'
import { applyGlassMaterial, glassDepthForDisplay, glassDepthForModel, glassTintColor } from './GlassEffectPanel'
import { degToRad, radToDeg } from './blur-settings'
import { ColorInput } from './ColorInput'
import { MixedNumberField } from './MixedNumberField'
import { NumberField } from './fields'
import { splitColorAlpha } from './ColorPickerPopover'
import type { Editor } from './engine'
import { defaultColorControls, type DesignDocument, type DesignNode, type Effect } from './model'
import { usePropertyText } from './property-interface-messages'
import { propertyExpression, type NumericUnit } from './numeric-expression'
import { commonValue } from './selection-properties'
import { editStyleSlot, type StyleSlot } from './style-stack'
import { pruneInvalidIndexedBindings } from './paint-row-clipboard'
import { clearNodeBindings } from './node-binding-cleanup'

/** Sketch multi-select effect cards (#5838). The shared effect dropdown can
 * add 颜色调整 (color adjust) and 玻璃 (glass); these cards render the Sketch
 * parameter sets — hue/saturation/brightness/contrast sliders and the
 * material/tint/0..100 optical depth controls — instead of the empty card and
 * Figma-only bevel/splay/raw-depth fields leaked before #5838. */

type EditSlotEffects = (apply: (fx: Effect, document: DesignDocument, node: DesignNode) => void, label: string) => void

function editSlotEffectsFactory(editor: Editor, slot: StyleSlot): EditSlotEffects {
  return (apply, label) => editor.updateProperties(slot.ids, (node, document) => {
    editStyleSlot(node, 'effects', slot, item => apply(item as Effect, document, node))
    pruneInvalidIndexedBindings(node)
  }, label)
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
            min={field.min} max={field.max} step={field.step} value={shared} onChange={commit} />
        : <MixedNumberField key={field.key} label={fieldLabel} historyLabel={fieldLabel} unit={field.unit}
            diagnosticFamily={2} min={field.min} max={field.max} bases={values} value={undefined}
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
  const edit = editSlotEffectsFactory(editor, slot)
  const head = items[0].glass
  const material = head?.material ?? 'custom'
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
          min={0} max={100} value={shared} onChange={commit} />
      : <MixedNumberField key={opts.key} label={fieldLabel} historyLabel={fieldLabel} unit="number" diagnosticFamily={2}
          min={0} max={100} bases={values} value={undefined} onExpression={commitExpression} onChange={commit} />
  }
  const tintSource = head?.tintColor ?? glassTintColor('#ffffff', 0)
  const tintBase = splitColorAlpha(tintSource).color
  const tintAlpha = clampNumber(Number(splitColorAlpha(tintSource).opacity), 0, 100) / 100
  const writeTint = (color: string, opacity: number | undefined, historyLabel: string) =>
    edit((fx, _doc, node) => {
      if (!fx.glass) return
      clearNodeBindings(node, [`effects.${slot.index}.glass.tintColor`, `effects.${slot.index}.color`])
      const alpha = opacity !== undefined && Number.isFinite(opacity) ? clampNumber(opacity, 0, 1) : tintAlpha
      const tint = glassTintColor(color, alpha)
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
        value={material}
        onChange={event => edit((fx, _doc, node) => {
          const next = event.currentTarget.value as 'clear' | 'tinted' | 'custom'
          if (next === 'clear') clearNodeBindings(node, [`effects.${slot.index}.glass.tintColor`])
          applyGlassMaterial(fx, next)
        }, en ? 'Change glass material' : '修改玻璃材质')}
      >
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
          opacity={tintAlpha}
          onChange={(color, nextOpacity) => writeTint(color, nextOpacity, en ? 'Edit glass tint' : '修改玻璃染色')}
        />
        <NumberField
          label={tr('染色不透明度 %')}
          historyLabel="染色不透明度 %"
          diagnosticFamily={2}
          unit="percent"
          min={0}
          max={100}
          value={tintAlpha * 100}
          onChange={value => writeTint(tintBase, value / 100, tr('染色不透明度 %'))}
        />
      </div>
    )}
  </div>
}
