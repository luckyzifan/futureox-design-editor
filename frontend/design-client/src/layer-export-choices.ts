import { normalizePrefixSuffix, type ExportAffixMode, type SketchExportSize } from './export-metadata'
import type { ExportSetting } from './model'
import { supportsAvifEncode } from './export'

/** Sketch keeps every executable preset plus the round-trip EPS marker.
 * Figma's export row is PNG, JPG, SVG, and PDF. */
export const SKETCH_LAYER_EXPORT_FORMATS = [
  'png', 'svg', 'jpeg', 'jpg', 'webp', 'avif', 'pdf', 'pdf-vector', 'tiff', 'heic', 'eps',
] as const satisfies readonly ExportSetting['format'][]

export const FIGMA_LAYER_EXPORT_FORMATS = [
  'png', 'jpeg', 'svg', 'pdf',
] as const satisfies readonly ExportSetting['format'][]

/** Vector formats in Figma's inspector (SVG and PDF) are resolution-independent
 * and lock their scale control at 1x (#2768). */
export function isFigmaVectorExportFormat(format: ExportSetting['format']): boolean {
  return format === 'svg' || format === 'pdf' || format === 'pdf-vector'
}

/** The FIG preset keeps its existing PDF wire value. Figma's inspector uses
 * the vector exporter with its existing fidelity and raster fallback checks. */
export function layerExportEncoder(format: ExportSetting['format'], figmaMode: boolean) {
  if (format === 'pdf' && figmaMode) return 'pdf-vector'
  return format === 'jpg' ? 'jpeg' : format
}

export function layerExportFormatOptions(
  figmaMode: boolean,
  current: ExportSetting['format'],
): ExportSetting['format'][] {
  if (!figmaMode) {
    const canAvif = supportsAvifEncode() || current === 'avif'
    return SKETCH_LAYER_EXPORT_FORMATS.filter(f => f !== 'avif' || canAvif)
  }
  const options: ExportSetting['format'][] = [...FIGMA_LAYER_EXPORT_FORMATS]
  if (!options.includes(current)) options.push(current)
  return options
}

export function layerExportFormatLabel(
  format: ExportSetting['format'],
  figmaMode: boolean,
  tr: (value: string) => string,
): string {
  switch (format) {
    case 'png': return 'PNG'
    case 'svg': return 'SVG'
    case 'jpeg': return figmaMode ? 'JPG' : 'JPEG'
    case 'jpg': return tr('JPG（Sketch）')
    case 'webp': return 'WebP'
    case 'avif': return 'AVIF'
    case 'pdf': return 'PDF'
    case 'pdf-vector': return tr('PDF（矢量）')
    case 'tiff': return 'TIFF'
    case 'heic': return 'HEIC'
    case 'eps': return tr('EPS（仅 Sketch 往返）')
    default: return format
  }
}

export const FIGMA_EXPORT_SCALE_PRESETS: readonly SketchExportSize[] = [
  { unit: 'x', value: 0.5 },
  { unit: 'x', value: 0.75 },
  { unit: 'x', value: 1 },
  { unit: 'x', value: 1.5 },
  { unit: 'x', value: 2 },
  { unit: 'x', value: 3 },
  { unit: 'x', value: 4 },
  { unit: 'w', value: 512 },
  { unit: 'h', value: 512 },
]

export function exportScalePresetId(size: SketchExportSize): string {
  return size.unit === 'x' ? `${size.value}x` : `${size.value}${size.unit}`
}

export function matchingExportScalePreset(size: SketchExportSize): string {
  const id = exportScalePresetId(size)
  return FIGMA_EXPORT_SCALE_PRESETS.some(preset => exportScalePresetId(preset) === id) ? id : ''
}

/** Figma fills @2x (and the other multiplier suffixes) only for its scale presets. */
export function figmaMultiplierSuffix(value: number): string | undefined {
  if (value === 1) return ''
  if (value === 0.5 || value === 0.75 || value === 1.5 || value === 2 || value === 3 || value === 4)
    return `@${value}x`
  return undefined
}

/** Keep a hand-written suffix. Replace only an empty suffix or the suffix of the previous preset.
 * Prefix naming synthesizes its own `2x_`/`512w_` token, so auto suffixes stay empty there. */
export function nextFigmaExportSuffix(
  current: string,
  previous: SketchExportSize,
  next: SketchExportSize,
  mode: ExportAffixMode = 'suffix',
): string {
  const previousAuto = previous.unit === 'x' ? figmaMultiplierSuffix(previous.value) : undefined
  const automatic = previousAuto !== undefined && current === previousAuto
  if (mode === 'prefix') {
    if (next.unit !== 'x') return automatic ? '' : current
    const auto = figmaMultiplierSuffix(next.value)
    if (auto === undefined) return current
    if (current === '' || automatic) return ''
    return current
  }
  if (next.unit !== 'x') return automatic ? '' : current
  const auto = figmaMultiplierSuffix(next.value)
  if (auto === undefined) return current
  if (current === '' || automatic) return auto
  return current
}

/** Resolve the effective naming setting for an export row. Absolute width/height
 * presets (e.g. `512w` vs `512h`) keep an empty authored suffix in Figma mode
 * and synthesize `@512w`/`@512h` in output paths so they never collide (#5024). */
export function layerExportNamingSetting<T extends Pick<ExportSetting, 'format' | 'scale' | 'suffix'>>(
  setting: T,
  size: SketchExportSize,
  figmaMode: boolean,
  encodedFormat: string = setting.format,
  mode: ExportAffixMode = 'suffix',
): T {
  if (size.unit !== 'x') {
    const raw = setting.suffix
    const suffix = mode === 'prefix'
      ? (raw ? normalizePrefixSuffix(raw) : `${size.value}${size.unit}_`)
      : (raw || `@${size.value}${size.unit}`)
    return { ...setting, scale: 1, suffix }
  }
  if (mode === 'prefix' && setting.suffix) {
    return { ...setting, suffix: normalizePrefixSuffix(setting.suffix) }
  }
  if (figmaMode && (encodedFormat === 'svg' || encodedFormat === 'pdf-vector')) {
    return { ...setting, scale: 1 }
  }
  return setting
}
