import { cloneValue } from './draft'
import { validColor } from './color'
import type { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type DesignNode, type Effect, type Paint, type TextStyle } from './model'
import { editableAsset } from './sketch-assets'
import { type LayerStyle } from './sketch-layer-style'
import { inheritLibraryTextSize } from './sketch-library-resources'
import { setSketchNodeBinding } from './sketch-node-bindings'

export type Typography = Partial<TextStyle> & { fontSize?: number; color?: string }

export function sourceFace(doc: DesignDocument, id: string) {
  const stored = doc.designSystem?.sketchContainers?.sharedStyleFidelity as
    Record<string, { model?: { value?: Typography } }> | undefined
  const name = stored?.[id]?.model?.value?.fontId
  return typeof name === 'string' && name !== 'default' && name.length <= 128 && !/\p{Cc}/u.test(name) ? name : undefined
}

/** Color and size are layer properties. Do not leak them into TextStyle. */
export function applyAssetTextStyle(doc: DesignDocument, n: DesignNode, id: string, shared: Typography) {
  // Unwrap the draft before destructuring it. A plain rest object can
  // still contain nested proxies for fallbacks, features and variations.
  const { color, fontSize, ...typography } = cloneValue(shared)
  n.textStyle = { ...defaultTextStyle(), ...cloneValue(n.textStyle), ...typography }
  if (fontSize && Number.isFinite(fontSize) && fontSize >= 1 && fontSize <= 4096) n.fontSize = fontSize
  if (color && validColor(color, true)) {
    n.fills = [paint(color)]
    for (const r of n.textRuns ?? []) delete r.color
  }
  const name = sourceFace(doc, id)
  if (name && n.textStyle.fontId === 'default' && !n.textRuns?.length)
    setSketchNodeBinding(doc, n, 'sketchSourceFonts', JSON.stringify({ style: name }))
}

function updateTypography(n: DesignNode, before: Typography, after: Typography) {
  if (before.fontSize !== after.fontSize)
    inheritLibraryTextSize(n, { fontSize: before.fontSize ?? 16 }, after)
  if (before.color !== after.color && after.color && !n.styleRefs?.fills && !n.bindings?.['fills.0.color']) {
    const base = n.fills[0], previous = before.color ?? base?.color
    if (base?.kind === 'solid' && base.color === previous) base.color = after.color
    if (!base) n.fills.push(paint(after.color))
    for (const run of n.textRuns ?? []) if (run.color && run.color === previous) run.color = after.color
  }
  const previousHeight = before.lineHeightAuto ? 0 :
    before.lineHeightPixels ?? (before.lineHeight ?? 1.35) * (before.fontSize ?? 16)
  const lineHeightChanged = before.lineHeightPixels !== after.lineHeightPixels || before.lineHeightAuto !== after.lineHeightAuto
  if (n.textStyle && lineHeightChanged) n.textStyle.lineHeightAuto = after.lineHeightAuto
  for (const run of n.textRuns ?? []) {
    if (before.weight !== after.weight && run.weight === before.weight) run.weight = after.weight
    if (before.letterSpacing !== after.letterSpacing && run.letterSpacing === before.letterSpacing)
      run.letterSpacing = after.letterSpacing
    const p = run.paragraph
    if (!p) continue
    if (p.align === before.align && after.align) p.align = after.align
    if (p.indent === before.paragraphIndent && after.paragraphIndent !== undefined) p.indent = after.paragraphIndent
    if (p.spacing === before.paragraphSpacing && after.paragraphSpacing !== undefined) p.spacing = after.paragraphSpacing
    if (lineHeightChanged && p.minimumLineHeight === p.maximumLineHeight && Math.abs(p.minimumLineHeight - previousHeight) < 1e-8)
      p.minimumLineHeight = p.maximumLineHeight = after.lineHeightPixels ?? 0
  }
}

/** Only local definitions are writable. Reject stale fields and a mixed
 * selection containing a foreign or incompatible style as a unit. */
export function editAssetStyles(editor: Editor, snapshot: DesignDocument, ids: string[], change: (style: LayerStyle) => void) {
  const selected = new Set(ids), system = snapshot.designSystem, kind = system?.styles[ids[0]]?.kind
  if (!system || !kind || editor.authoredDocument !== snapshot || editor.interactionActive ||
      editor.propertyPreviewActive || editor.state.busy || !ids.length ||
      ids.some(id => system.styles[id]?.kind !== kind || !editableAsset(snapshot, kind === 'text' ? 'text' : 'layer', id)))
    return false
  return editor.change('编辑共享样式', draft => {
    const styles = draft.designSystem!.styles
    for (const id of selected) change(styles[id])
    if (draft.schemaVersion < 12 && kind === 'paint') draft.schemaVersion = 12
    for (const n of Object.values(draft.nodes)) {
      if (!n.styleRefs || n.instanceOrigin) continue
      const ref = n.styleRefs
      if (kind === 'text' && selected.has(ref.textStyle))
        updateTypography(n, system.styles[ref.textStyle].value as Typography, styles[ref.textStyle].value as Typography)
      if (kind === 'paint' && selected.has(ref.fills) && !n.sketchLayerStyleOverridden) {
        const style = styles[ref.fills]
        n.fills = cloneValue(style.value as Paint[])
        if (!ref.strokes && (style.strokes?.length || system.styles[ref.fills].strokes?.length))
          n.strokes = cloneValue(style.strokes ?? [])
        if (!ref.effects && (style.effects?.length || system.styles[ref.fills].effects?.length))
          n.effects = cloneValue(style.effects ?? [])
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
    shape.fills = style.value as Paint[]
    shape.strokes = style.strokes ?? []
    shape.effects = style.effects ?? []
  } else {
    shape.fills = [paint('#ffffff')]
    shape.effects = style.value as Effect[]
  }
  out.pages[0].children = [shape.id]
  out.nodes[shape.id] = shape
  return { doc: out, id: shape.id }
}
