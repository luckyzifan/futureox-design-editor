import { defaultTextStyle, type DesignNode, type TextRun, type TextStyle } from '../../model'
import { formatFontStyle } from './system-font-style'
import { styledTextSegments, type TextSegmentHelpers } from './text-segments'

export type FigmaTextFontName = { family: string; style: string }

function baseTextFont(node: DesignNode, helpers?: TextSegmentHelpers): FigmaTextFontName {
  const style = node.textStyle
  const fontId = style?.fontId ?? 'default'
  return {
    family: helpers?.familyOf ? helpers.familyOf(fontId) : (fontId === 'default' ? 'Noto Sans SC' : fontId),
    style: formatFontStyle(style?.weight ?? 400, Boolean(style?.italic)),
  }
}

/** Effective whole-node TextNode.fontName: the single run font when every
 * character shares it, otherwise mixed (the guest maps mixed to figma.mixed). */
export function textNodeFontName(
  node: DesignNode,
  helpers?: TextSegmentHelpers,
): { fontName: FigmaTextFontName | null; mixed: boolean } {
  if (node.kind !== 'text') return { fontName: null, mixed: false }
  const base = baseTextFont(node, helpers)
  if (!node.text.length) return { fontName: base, mixed: false }
  const segments = styledTextSegments(node, ['fontName'], 0, node.text.length, helpers) as unknown as Array<{ fontName: FigmaTextFontName }>
  const first = segments[0]?.fontName
  if (!first) return { fontName: base, mixed: false }
  const mixed = segments.some(segment => {
    const font = segment.fontName
    return font.family !== first.family || font.style !== first.style
  })
  return mixed ? { fontName: base, mixed: true } : { fontName: first, mixed: false }
}

/** Figma whole-node fontName replaces every range font face while preserving
 * unrelated range styles such as color, size and decoration. */
export function stripRunFontOverrides(runs: TextRun[] | undefined): TextRun[] | undefined {
  return runs?.map(run => {
    const { fontId: _fontId, weight: _weight, variations: _variations, ...rest } = run
    return rest
  })
}

/** Replace the layer font identity used by range fallback and empty text. */
export function replaceTextStyleFont(
  style: TextStyle | null | undefined,
  font: { fontId: string; weight: number; italic?: boolean },
): TextStyle {
  const next: TextStyle = { ...defaultTextStyle(), ...(style ?? {}), fontId: font.fontId, weight: font.weight }
  if (font.italic !== undefined) {
    if (font.italic) next.italic = true
    else delete next.italic
  }
  return next
}
