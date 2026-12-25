import type { DesignDocument } from './model'
import { parseEmbeddedFontGsub, type FontGsubFeature } from './font-gsub'
import { openTypeFeatureState, openTypeGroupsForFont } from './typography-advanced'

export type SketchTextFeatureOption = {
  tag: string
  zh: string
  en: string
  checked?: boolean
  defaultOn?: boolean
}

const LEGACY_FEATURE_LABELS: Record<string, { zh: string; en: string }> = {
  liga: { zh: '常用连字', en: 'Standard Ligatures' },
  dlig: { zh: '罕见连字', en: 'Discretionary Ligatures' },
  tnum: { zh: '等宽数字', en: 'Tabular Numbers' },
}

/** OpenType feature items for the Sketch Text menu derived from the active
 * text selection's real embedded GSUB tables. Returns an empty list when no
 * font exposes readable features, letting the menu keep its historical static
 * fallback for default/bundled fonts. */
export function sketchTextFeaturesForMenu(doc: DesignDocument, selection: readonly string[]): SketchTextFeatureOption[] {
  const texts = selection.map(id => doc.nodes[id]).filter(node => node?.kind === 'text')
  if (!texts.length) return []
  const features: FontGsubFeature[] = []
  const seen = new Set<string>()
  for (const node of texts) {
    const fontId = node.textStyle?.fontId ?? 'default'
    const font = fontId === 'default' ? undefined : doc.fonts?.[fontId]
    for (const feature of parseEmbeddedFontGsub(font).features) {
      if (seen.has(feature.tag)) continue
      seen.add(feature.tag)
      features.push(feature)
    }
  }
  if (!features.length) return []
  const groups = openTypeGroupsForFont(features, 'en')
  const specs = new Map<string, { tag: string; zh: string; en: string; defaultOn?: boolean }>()
  for (const group of groups) {
    for (const item of group.items) if (!specs.has(item.tag)) specs.set(item.tag, item)
  }
  return features.map(feature => {
    const spec = specs.get(feature.tag)
    const legacy = LEGACY_FEATURE_LABELS[feature.tag]
    const custom = feature.uiName
    return {
      tag: feature.tag,
      zh: legacy?.zh ?? custom ?? spec?.zh ?? feature.tag,
      en: legacy?.en ?? custom ?? spec?.en ?? feature.tag,
      checked: texts.every(node => openTypeFeatureState(node.textStyle?.features, feature.tag, !!spec?.defaultOn)),
      ...(spec?.defaultOn ? { defaultOn: true } : {}),
    }
  })
}
