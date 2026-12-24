import type { DesignDocument, Paint } from './model'
import { builtinGradientPresets, collectDocumentGradientPresets, presetPreviewCss, type GradientPreset } from './gradient-presets'
import { usePropertyText } from './property-interface-messages'

export function GradientPresetStrip({ doc, paint, onApply }: {
  doc?: DesignDocument
  paint: Paint
  onApply: (preset: GradientPreset) => void
}) {
  const { tr, locale } = usePropertyText()
  const en = locale === 'en'
  const documentPresets = collectDocumentGradientPresets(doc)
  const presets = [...builtinGradientPresets, ...documentPresets]
  return <div className="gradient-presets" data-testid="gradient-presets" role="group" aria-label={tr('渐变预设')}>
    <span className="gradient-presets-title">{en ? 'Presets' : '渐变预设'}</span>
    <div className="gradient-presets-list">
      {presets.map(preset => <button type="button" key={preset.id} data-gradient-preset={preset.id}
        data-preset-scope={preset.scope}
        aria-label={`${en ? 'Apply gradient preset' : '应用渐变预设'} ${preset.name}`}
        title={preset.scope === 'library' ? `${preset.name} · ${en ? 'Library' : '资源库'}` : preset.name}
        style={{ background: presetPreviewCss(preset) }}
        onClick={() => onApply(preset)} />)}
    </div>
  </div>
}
