import { clearSketchStyleBindings, clearSketchStyleCornerBindings, clearSketchTextRunStyleBindings } from './sketch-style-variable-bindings'
import { equalValue } from './document-patch'
import { cloneValue } from './draft'
import { validColor } from './color'
import type { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type DesignNode, type Effect, type Paint, type TextStyle } from './model'
import { editableAsset } from './sketch-assets'
import { applySharedContext, readSharedStyleContext } from './sketch-shared-context'
import { applySharedCorners } from './sketch-shared-corners'
import { applySharedFade, readSharedStyleFade } from './sketch-shared-fade'
import { bumpStyleEffectsSchema, type LayerStyle } from './sketch-layer-style'
import { sketchLayerPreference } from './sketch-layer-preference'
import { inheritSketchTypography } from './sketch-library-resources'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { styleTextRange, wholeTextRunValues } from './text'

export type Typography = Partial<TextStyle> & {
  fontSize?: number
  color?: string
  underline?: boolean
  strikethrough?: boolean
  includeColor?: boolean
  includeAlignment?: boolean
}

export function captureTextStyle(node: DesignNode, name: string, existing?: Typography): LayerStyle {
  const {
    wrap: _wrap,
    wrapStyle: _wrapStyle,
    truncation: _truncation,
    maxLines: _maxLines,
    lineBoxBaseline: _lineBoxBaseline,
    writingMode: _writingMode,
    direction: _direction,
    ...typography
  } = { ...defaultTextStyle(), ...cloneValue(node.textStyle) }
  const solid = node.fills.find(f => f.kind === 'solid' && f.visible) ?? node.fills[0]
  const hasWhole = (field: 'underline' | 'strikethrough') =>
    node.text.length > 0 && wholeTextRunValues(node, run => !!run?.[field]).every(Boolean)
  const defaults = sketchLayerPreference.getSnapshot()
  const includeColor = existing ? existing.includeColor !== false : defaults.newTextStyleIncludeColor
  const includeAlignment = existing ? existing.includeAlignment !== false : defaults.newTextStyleIncludeAlignment
  const value: Typography = {
    ...typography,
    wrap: false,
    fontSize: node.fontSize,
    ...(hasWhole('underline') ? { underline: true } : {}),
    ...(hasWhole('strikethrough') ? { strikethrough: true } : {}),
    ...(solid?.kind === 'solid' ? { color: solid.color } : existing?.color ? { color: existing.color } : {}),
    // Sketch excludes Color and Alignment by default for new Text Styles;
    // existing styles keep their authored include flags (absent means included).
    ...(existing?.includeColor !== undefined ? { includeColor: existing.includeColor } : !existing && !includeColor ? { includeColor: false } : {}),
    ...(existing?.includeAlignment !== undefined ? { includeAlignment: existing.includeAlignment } : !existing && !includeAlignment ? { includeAlignment: false } : {}),
  }
  return { kind: 'text', name, value }
}

export function linkedTextStyle(doc: DesignDocument, node: DesignNode) {
  if (node.kind !== 'text') return undefined
  const id = node.styleRefs?.textStyle
  const style = id && doc.designSystem?.styles[id]
  if (id && style && style.kind === 'text') return { id, style }
  return undefined
}

function hasLayerLevelTextStyleOverride(doc: DesignDocument, node: DesignNode): boolean {
  const linked = linkedTextStyle(doc, node)
  if (!linked) return false
  const shared = linked.style.value as Typography
  const current = { ...defaultTextStyle(), ...node.textStyle }
  if (node.sketchTextStyleOverridden) return true
  if (shared.fontSize !== undefined && Math.abs(node.fontSize - shared.fontSize) > 1e-6) return true
  if (shared.fontId !== undefined && current.fontId !== shared.fontId) return true
  if (shared.weight !== undefined && current.weight !== shared.weight) return true
  if (shared.italic !== undefined && (current.italic ?? false) !== shared.italic) return true
  if (shared.textCase !== undefined && (current.textCase ?? 'original') !== shared.textCase) return true
  if (shared.letterSpacing !== undefined && Math.abs(current.letterSpacing - shared.letterSpacing) > 1e-6) return true
  if (shared.lineHeightPixels !== undefined) {
    if (current.lineHeightPixels === undefined || Math.abs(current.lineHeightPixels - shared.lineHeightPixels) > 1e-6) return true
  } else if (shared.lineHeight !== undefined && !node.bindings?.['textStyle.lineHeight'] &&
      Math.abs(current.lineHeight - shared.lineHeight) > 1e-6) {
    // A variable on line height owns just that field. It must not freeze
    // the size, fills and run colors when their shared values change.
    return true
  }
  if (shared.paragraphSpacing !== undefined && (current.paragraphSpacing ?? 0) !== shared.paragraphSpacing) return true
  if (shared.paragraphIndent !== undefined && (current.paragraphIndent ?? 0) !== shared.paragraphIndent) return true
  if (shared.includeAlignment !== false && shared.align !== undefined && current.align !== shared.align) return true
  if (shared.includeAlignment !== false && shared.verticalAlign !== undefined &&
      (current.verticalAlign ?? 'top') !== shared.verticalAlign) return true
  if (shared.includeColor !== false && shared.color !== undefined) {
    const primary = node.fills[0]
    if (
      !primary ||
      primary.kind !== 'solid' ||
      primary.visible === false ||
      Math.abs((primary.opacity ?? 1) - 1) > 1e-6 ||
      primary.color.toLowerCase() !== shared.color.toLowerCase()
    ) {
      return true
    }
    if (node.fills.slice(1).some(fill => fill.visible)) return true
  }
  if (node.text.length > 0) {
    const whole = (field: 'underline' | 'strikethrough') =>
      wholeTextRunValues(node, run => !!run?.[field]).every(Boolean)
    if (!!shared.underline !== whole('underline')) return true
    if (!!shared.strikethrough !== whole('strikethrough')) return true
  }
  return false
}

export function isSketchTextStyleOverridden(doc: DesignDocument, node: DesignNode): boolean {
  const linked = linkedTextStyle(doc, node)
  if (!linked) return false
  if (hasLayerLevelTextStyleOverride(doc, node)) return true
  const shared = linked.style.value as Typography
  const current = { ...defaultTextStyle(), ...node.textStyle }
  if (node.text.length > 0) {
    const expectedFontId = shared.fontId ?? current.fontId
    const expectedFontSize = shared.fontSize ?? node.fontSize
    const expectedWeight = shared.weight ?? current.weight
    const expectedItalic = shared.italic ?? current.italic ?? false
    const expectedTextCase = shared.textCase ?? current.textCase ?? 'original'
    const expectedLetterSpacing = shared.letterSpacing ?? current.letterSpacing
    for (const run of node.textRuns ?? []) {
      if (run.end <= run.start || run.start >= node.text.length) continue
      if (run.fontId !== undefined && run.fontId !== expectedFontId) return true
      if (run.fontSize !== undefined && Math.abs(run.fontSize - expectedFontSize) > 1e-6) return true
      if (run.weight !== undefined && run.weight !== expectedWeight) return true
      if (run.italic !== undefined && run.italic !== expectedItalic) return true
      if (run.textCase !== undefined && run.textCase !== expectedTextCase) return true
      if (run.letterSpacing !== undefined && Math.abs(run.letterSpacing - expectedLetterSpacing) > 1e-6) return true
      if (run.lineHeight !== undefined) {
        const expectedLineHeight = shared.lineHeightPixels !== undefined
          ? shared.lineHeightPixels / Math.max(0.01, run.fontSize ?? expectedFontSize)
          : (shared.lineHeight ?? current.lineHeight)
        if (Math.abs(run.lineHeight - expectedLineHeight) > 1e-6) return true
      }
      if (
        shared.includeColor !== false &&
        shared.color !== undefined &&
        run.color !== undefined &&
        run.color.toLowerCase() !== shared.color.toLowerCase()
      ) {
        return true
      }
      if (run.underline !== undefined && !!run.underline !== !!shared.underline) return true
      if (run.strikethrough !== undefined && !!run.strikethrough !== !!shared.strikethrough) return true
      if (run.features !== undefined && !equalValue(run.features, shared.features ?? current.features)) return true
      if (run.variations !== undefined && !equalValue(run.variations, shared.variations ?? current.variations)) return true
      if (run.paragraph) {
        if (shared.includeAlignment !== false && shared.align !== undefined && run.paragraph.align !== shared.align) {
          return true
        }
        if (shared.paragraphSpacing !== undefined && run.paragraph.spacing !== shared.paragraphSpacing) return true
        if (shared.paragraphIndent !== undefined && run.paragraph.indent !== shared.paragraphIndent) return true
      }
    }
  }
  return false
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
      if (kind === 'text' && selected.has(ref.textStyle) && !n.sketchTextStyleOverridden) {
        const beforeNode = snapshot.nodes[n.id]
        if (beforeNode && hasLayerLevelTextStyleOverride(snapshot, beforeNode)) {
          n.sketchTextStyleOverridden = true
          if (draft.schemaVersion < 26) draft.schemaVersion = 26
        } else {
          inheritSketchTypography(n, system.styles[ref.textStyle].value as Typography, styles[ref.textStyle].value as Typography)
        }
      }
      if (kind === 'paint' && selected.has(ref.fills) && !n.sketchLayerStyleOverridden) {
        const style = styles[ref.fills]
        clearSketchStyleCornerBindings(n, style.sketchCorners)
        clearSketchStyleBindings(n, ['fills'])
        applySharedCorners(n, style.sketchCorners)
        n.fills = cloneValue(style.value as Paint[])
        if (!ref.strokes && (style.strokes?.length || system.styles[ref.fills].strokes?.length)) {
          clearSketchStyleBindings(n, ['strokes', 'strokeWeights'])
          n.strokes = cloneValue(style.strokes ?? [])
          if (!n.strokes.length) delete n.strokeWeights
        }
        if (!ref.effects && (style.effects?.length || system.styles[ref.fills].effects?.length)) {
          clearSketchStyleBindings(n, ['effects'])
          n.effects = cloneValue(style.effects ?? [])
        }
        const nextFade = readSharedStyleFade(draft, ref.fills)
        const prevFade = readSharedStyleFade(snapshot, ref.fills)
        if (nextFade || prevFade) applySharedFade(n, nextFade, draft)
        const nextContext = readSharedStyleContext(draft, ref.fills)
        if (nextContext) applySharedContext(n, nextContext)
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
    applySharedContext(shape, readSharedStyleContext(doc, id))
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
