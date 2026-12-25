import { clearSketchStyleBindings, clearSketchStyleCornerBindings, clearSketchTextRunStyleBindings } from './sketch-style-variable-bindings'
import { cloneValue } from './draft'
import { validColor } from './color'
import type { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type DesignNode, type Effect, type Paint, type TextStyle } from './model'
import { editableAsset } from './sketch-assets'
import { applySharedCorners } from './sketch-shared-corners'
import { applySharedFade, readSharedStyleFade } from './sketch-shared-fade'
import { bumpStyleEffectsSchema, type LayerStyle } from './sketch-layer-style'
import { inheritSketchTypography } from './sketch-library-resources'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { styleTextRange } from './text'

export type Typography = Partial<TextStyle> & {
  fontSize?: number
  color?: string
  underline?: boolean
  strikethrough?: boolean
  includeColor?: boolean
  includeAlignment?: boolean
}

export function sourceFace(doc: DesignDocument, id: string) {
  const stored = doc.designSystem?.sketchContainers?.sharedStyleFidelity as
    Record<string, { model?: { value?: Typography } }> | undefined
  const name = stored?.[id]?.model?.value?.fontId
  return typeof name === 'string' && name !== 'default' && name.length <= 128 && !/\p{Cc}/u.test(name) ? name : undefined
}

/** Color, size, and Sketch include flags are style-level options. Never leak
 * them into TextStyle, and never clobber layer-owned box sizing/wrapping. */
export function applyAssetTextStyle(doc: DesignDocument, n: DesignNode, id: string, shared: Typography) {
  // Unwrap the draft before destructuring it. A plain rest object can
  // still contain nested proxies for fallbacks, features and variations.
  const {
    color,
    fontSize,
    underline,
    strikethrough,
    includeColor,
    includeAlignment,
    wrap: _wrap,
    wrapStyle: _wrapStyle,
    truncation: _truncation,
    maxLines: _maxLines,
    lineBoxBaseline: _lineBoxBaseline,
    writingMode: _writingMode,
    direction: _direction,
    ...typography
  } = cloneValue(shared)
  const applyColor = includeColor !== false
  const applyAlignment = includeAlignment !== false
  const existing = cloneValue(n.textStyle)
  if (!applyAlignment) {
    delete typography.align
    delete typography.verticalAlign
  }
  const base = { ...existing }
  if (applyAlignment) {
    delete base.verticalAlign
    if (typography.align !== undefined) delete base.align
  }
  const clearFields = Object.keys(typography).map(key => `textStyle.${key}`)
  if (shared.lineHeightPixels === undefined) clearFields.push('textStyle.lineHeightPixels')
  if (applyAlignment) clearFields.push('textStyle.verticalAlign')
  clearSketchStyleBindings(n, clearFields)
  const merged: TextStyle = { ...defaultTextStyle(), ...base, ...typography }
  if (shared.lineHeightPixels === undefined) delete merged.lineHeightPixels
  n.textStyle = merged
  if (fontSize && Number.isFinite(fontSize) && fontSize >= 1 && fontSize <= 4096) {
    clearSketchStyleBindings(n, ['fontSize'])
    n.fontSize = fontSize
  }
  const replaceColor = !!(applyColor && color && validColor(color, true))
  if (replaceColor) {
    clearSketchStyleBindings(n, ['fills'])
    n.fills = [paint(color)]
    for (const r of n.textRuns ?? []) delete r.color
  }
  clearSketchTextRunStyleBindings(n, replaceColor)
  for (const run of n.textRuns ?? []) {
    delete run.fontId
    delete run.fontSize
    delete run.weight
    delete run.italic
    delete run.letterSpacing
    delete run.textCase
    delete run.lineHeight
    delete run.features
    delete run.variations
    delete run.underline
    delete run.strikethrough
  }
  const decoration: Partial<{ underline: boolean; strikethrough: boolean }> = {}
  if (underline === true) decoration.underline = true
  if (strikethrough === true) decoration.strikethrough = true
  if (Object.keys(decoration).length && n.text.length > 0) {
    styleTextRange(n, 0, n.text.length, decoration, undefined)
  }
  delete n.sketchTextStyleOverridden
  const name = sourceFace(doc, id)
  if (name && n.textStyle.fontId === 'default' && !n.textRuns?.length)
    setSketchNodeBinding(doc, n, 'sketchSourceFonts', JSON.stringify({ style: name }))
}

/** Only local definitions are writable. Reject stale fields and a mixed
 * selection containing a foreign or incompatible style as a unit. */
export function editAssetStyles(
  editor: Editor,
  snapshot: DesignDocument,
  ids: string[],
  change: (style: LayerStyle, draft: DesignDocument, styleId: string) => void,
) {
  const selected = new Set(ids), system = snapshot.designSystem, kind = system?.styles[ids[0]]?.kind
  if (!system || !kind || editor.readOnly || editor.authoredDocument !== snapshot || editor.interactionActive ||
      editor.propertyPreviewActive || editor.state.busy || !ids.length ||
      ids.some(id => system.styles[id]?.kind !== kind || !editableAsset(snapshot, kind === 'text' ? 'text' : 'layer', id)))
    return false
  return editor.change('编辑共享样式', draft => {
    const styles = draft.designSystem!.styles
    for (const id of selected) {
      change(styles[id], draft, id)
      const effects = kind === 'effect' ? styles[id].value as Effect[] : styles[id].effects
      const fade = kind === 'paint' ? readSharedStyleFade(draft, id) : undefined
      bumpStyleEffectsSchema(draft, effects, fade)
    }
    if (draft.schemaVersion < 12 && kind === 'paint') draft.schemaVersion = 12
    if (kind === 'paint' && draft.schemaVersion < 38 && [...selected].some(id =>
      styles[id].sketchCorners !== undefined ||
      styles[id].strokes?.some(stroke => stroke.sideWeights !== undefined))) {
      draft.schemaVersion = 38
    }
    for (const n of Object.values(draft.nodes)) {
      if (!n.styleRefs || n.instanceOrigin) continue
      const ref = n.styleRefs
      if (kind === 'text' && selected.has(ref.textStyle) && !n.sketchTextStyleOverridden)
        inheritSketchTypography(n, system.styles[ref.textStyle].value as Typography, styles[ref.textStyle].value as Typography)
      if (kind === 'paint' && selected.has(ref.fills) && !n.sketchLayerStyleOverridden) {
        const style = styles[ref.fills]
        clearSketchStyleCornerBindings(n, style.sketchCorners)
        clearSketchStyleBindings(n, ['fills'])
        applySharedCorners(n, style.sketchCorners)
        n.fills = cloneValue(style.value as Paint[])
        if (!ref.strokes && (style.strokes?.length || system.styles[ref.fills].strokes?.length)) {
          clearSketchStyleBindings(n, ['strokes'])
          n.strokes = cloneValue(style.strokes ?? [])
        }
        if (!ref.effects && (style.effects?.length || system.styles[ref.fills].effects?.length)) {
          clearSketchStyleBindings(n, ['effects'])
          n.effects = cloneValue(style.effects ?? [])
        }
        const nextFade = readSharedStyleFade(draft, ref.fills)
        const prevFade = readSharedStyleFade(snapshot, ref.fills)
        if (nextFade || prevFade) applySharedFade(n, nextFade, draft)
      }
      if (kind === 'effect' && selected.has(ref.effects)) {
        clearSketchStyleBindings(n, ['effects'])
        n.effects = cloneValue(styles[ref.effects].value as Effect[])
      }
    }
  }).status === 'committed'
}

/** Render a specimen with the normal kernel selection exporter. The specimen
 * owns no editor session, user layers, review history, or library references. */
export function styleSpecimen(doc: DesignDocument, id: string) {
  const style = doc.designSystem!.styles[id]
  const out = blank('Style'), text = style.kind === 'text'
  out.schemaVersion = 38
  out.colorManagement = doc.colorManagement
  out.rasterProfile = doc.rasterProfile
  const shape = node(text ? 'text' : 'rectangle', 0, 0, 80, 80)
  if (text) {
    const { color, fontSize = 32, ...textStyle } = style.value as Typography
    const size = Math.max(28, Math.min(88, fontSize * 2))
    shape.fontSize = size
    shape.width = 200; shape.height = 154
    shape.text = 'Aa'
    shape.textStyle = { ...defaultTextStyle(), ...textStyle, wrap: false, align: 'center',
      verticalAlign: 'center', lineHeight: 1.35, lineHeightPixels: undefined, lineHeightAuto: true }
    shape.fills = [paint(color ?? '#222222')]
    const ids = [shape.textStyle.fontId, ...shape.textStyle.fallbacks]
    out.fonts = Object.fromEntries(ids.flatMap(key => doc.fonts?.[key] ? [[key, doc.fonts[key]]] : []))
    const name = sourceFace(doc, id)
    if (name && shape.textStyle.fontId === 'default')
      setSketchNodeBinding(out, shape, 'sketchSourceFonts', JSON.stringify({ style: name }))
  } else if (style.kind === 'paint') {
    applySharedCorners(shape, style.sketchCorners)
    shape.fills = style.value as Paint[]
    shape.strokes = style.strokes ?? []
    shape.effects = style.effects ?? []
    const fade = readSharedStyleFade(doc, id)
    if (fade) shape.sketchFade = cloneValue(fade)
  } else if (style.kind === 'effect') {
    shape.fills = [paint('#ffffff')]
    shape.effects = style.value as Effect[]
  } else {
    shape.fills = [paint('#ffffff')]
  }
  out.pages[0].children = [shape.id]
  out.nodes[shape.id] = shape
  return { doc: out, id: shape.id }
}
