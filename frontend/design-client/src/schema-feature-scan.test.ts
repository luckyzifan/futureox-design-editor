import { expect, test } from 'vitest'
import type { DesignDocument, DesignNode, Effect } from './model'
import {
  blank, effect, hasGradientBlur, hasImageAdjusts, hasLayerExports, hasLocalTools, hasLocalVariableModes, hasPatternTiles,
  hasSchema20Features, hasSchema21Features, hasSchema27Features, hasSchema33Features, hasSchema37Features, hasStrokeMarkers,
  INDIVIDUAL_STROKE_SCHEMA, node, paint, prototypeNeedsSchema38, stroke, validateDocument, validateVariableModes,
} from './model'
import { hasSchema15Features, hasSchema38Features, hasSchema42Features, hasTextRangeAxes } from './schema-features'
import { hasExtendedPrototypeTriggers, PROTOTYPE_TRIGGER_SCHEMA } from './prototype-triggers'
import { validSharedCorners } from './sketch-shared-corners'

// validateDocument asks sixteen schema gates whether any node carries a feature. They used to walk
// the node list one by one; scanSchemaFeatures walks it once for all of them. These tests hold the
// new walk to the scans as they were before that change, copied below as the reference.

// ---- The reference: the scans as they were, one walk each -------------------------------

type Any = any
const rIsObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const rUsesColorControls = (e: Effect) => e.kind === 'color-controls' || e.colorControls != null
const rUsesSpatialBlur = (e: Effect) => e.kind === 'gaussian-blur' || e.kind === 'motion-blur'
const rUsesZoomBlur = (e: Effect) => e.kind === 'zoom-blur'
function rFindDocumentEffect(d: Any, nodes: Any[], match: (e: Effect) => boolean): Effect | undefined {
  const find = (list: unknown): Effect | undefined => Array.isArray(list) ? list.find((e: Any) => e && match(e)) : undefined
  for (const n of nodes) {
    if (!n) continue
    const own = find(n.effects)
    if (own) return own
    if (n.instance?.overrides) for (const o of Object.values(n.instance.overrides) as Any[]) {
      const effect = find(o.effects)
      if (effect) return effect
    }
  }
  let animated: Effect | undefined
  if (d.animations?.some((clip: Any) => clip.tracks.some((track: Any) => track.keyframes.some((key: Any) => {
    animated = find(key.value.effects)
    return !!animated
  })))) return animated
  for (const style of (Object.values(d.designSystem?.styles ?? {}) as Any[]) as Any[]) {
    const effect = find(style.effects) ?? (style.kind === 'effect' ? find(style.value) : undefined)
    if (effect) return effect
  }
  return undefined
}
const rHasLocalTools = (d: Any, nodes: Any[]) => !!d.reviews?.length || !!d.designSystem?.annotationCategories?.length ||
  nodes.some((n: Any) => !!n?.board || !!n?.connector || !!n?.textPath || !!n?.pathOffset || n?.kind === 'slice' || n?.network?.filledFaces !== undefined || n?.exportSettings?.some((s: Any) => !['png', 'svg'].includes(s.format)))
const rHasGradientBlur = (d: Any, nodes: Any[]) => {
  const hasSettings = (e: Effect) => !!(e.gradientBlur || e.inactiveGradientBlur)
  return nodes.some((n: Any) => n?.effects?.some(hasSettings) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => Array.isArray(o.effects) && o.effects.some(hasSettings))) ||
    !!d.animations?.some((c: Any) => c.tracks.some((t: Any) => t.keyframes.some((k: Any) => k.value.effects.some(hasSettings)))) ||
    (Object.values(d.designSystem?.styles || {}) as Any[]).some((s: Any) => s.kind === 'effect' && Array.isArray(s.value) && s.value.some(hasSettings))
}
const rHasLocalVariableModes = (d: Any, nodes: Any[]) =>
  (d.pages?.some((p: Any) => Object.keys(p.variableModes || {}).length > 0) ?? false) || nodes.some(
    (n: Any) => (n?.variableModes && Object.keys(n.variableModes).length > 0) ||
      n?.instance?.overrides && Object.values(n.instance.overrides).some((fields: Any) => rIsObject(fields) && Object.hasOwn(fields, 'variableModes')))
function rValidateVariableModes(d: Any, nodes: Any[]): void {
  if (d.schemaVersion < 6 && rHasLocalVariableModes(d, nodes)) throw new Error('局部变量模式需要设计文件版本 6')
  const validateModes = (modes: unknown) => {
    if (!rIsObject(modes) || Object.keys(modes).length > 128 || Object.entries(modes).some(([id, mode]) => {
      const collection = d.designSystem?.collections?.[id]
      return typeof mode !== 'string' || !Object.hasOwn(d.designSystem?.collections || {}, id) || !Array.isArray(collection?.modes) || !collection.modes.includes(mode)
    })) throw new Error('局部变量模式或集合无效')
  }
  for (const page of d.pages) {
    if (page?.variableModes !== undefined) { if (!d.designSystem) throw new Error('页面变量模式需要设计系统'); validateModes(page.variableModes) }
  }
  for (const n of nodes) {
    if (n?.variableModes !== undefined) validateModes(n.variableModes)
    if (n?.instance?.overrides) for (const fields of Object.values(n.instance.overrides) as Any[]) {
      if (!rIsObject(fields)) throw new Error('实例覆盖数据无效')
      if (Object.hasOwn(fields, 'variableModes')) { if (!d.designSystem) throw new Error('局部变量模式覆盖需要设计系统'); validateModes(fields.variableModes) }
    }
  }
}
const rHasImageAdjusts = (d: Any, nodes: Any[]) => {
  const adjusted = (paints: unknown) => Array.isArray(paints) && paints.some((p: Any) => p?.kind === 'image' && p.adjust != null)
  return nodes.some((n: Any) => adjusted(n?.fills) || adjusted(n?.strokes?.map((s: Any) => s?.paint)) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some((fields: Any) => rIsObject(fields) && (adjusted(fields.fills) || adjusted(fields.strokes)))) ||
    !!d.animations?.some((c: Any) => c.tracks.some((t: Any) => t.keyframes.some((k: Any) => adjusted(k.value.fills) || adjusted(k.value.strokes.map((s: Any) => s.paint))))) ||
    (Object.values(d.designSystem?.styles || {}) as Any[]).some((s: Any) => s.kind === 'paint' && Array.isArray(s.value) && adjusted(s.value))
}
const rHasPatternTiles = (d: Any, nodes: Any[]) => {
  const tiled = (paints: unknown) => Array.isArray(paints) && paints.some((p: Any) => p?.kind === 'image' && p.tile != null)
  return nodes.some((n: Any) => tiled(n?.fills) || tiled(n?.strokes?.map((s: Any) => s?.paint)) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some((fields: Any) => rIsObject(fields) && (tiled(fields.fills) || tiled(fields.strokes)))) ||
    !!d.animations?.some((c: Any) => c.tracks.some((t: Any) => t.keyframes.some((k: Any) => tiled(k.value.fills) || tiled(k.value.strokes.map((s: Any) => s.paint))))) ||
    (Object.values(d.designSystem?.styles || {}) as Any[]).some((s: Any) => s.kind === 'paint' && Array.isArray(s.value) && tiled(s.value))
}
const rHasSchema20 = (d: Any, nodes: Any[]) => {
  const action = (a: Any): boolean => a.transitionStyle !== undefined || !!a.thenActions?.some(action) || !!a.elseActions?.some(action)
  if (Object.values(d.prototype?.interactions || {}).some((es: Any) => es.some((e: Any) => e.actions.some(action) || !!e.endActions?.some(action)))) return true
  const style = (s: Any) => s?.verticalAlign !== undefined && s.verticalAlign !== 'top'
  const runs = (r: Any) => Array.isArray(r) && r.some((r: Any) => r?.paragraph != null)
  return nodes.some((n: Any) => n && (style(n.textStyle) || runs(n.textRuns) ||
    (n.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => style(o.textStyle) || runs(o.textRuns))))) ||
    (Object.values(d.designSystem?.styles || {}) as Any[]).some((s: Any) => s.kind === 'text' && style(s.value))
}
const rRuns21 = (r: Any) => Array.isArray(r) && r.some((run: Any) => run && (run.letterSpacing !== undefined || run.lineHeight !== undefined))
const rHasSchema21 = (_d: Any, nodes: Any[]) => nodes.some((n: Any) => rRuns21(n?.textRuns) || n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => rRuns21(o.textRuns)))
const rRuns27 = (r: Any) => Array.isArray(r) && r.some((run: Any) => run && run.italic === true)
const rHasSchema27 = (_d: Any, nodes: Any[]) => nodes.some((n: Any) => rRuns27(n?.textRuns) || n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => rRuns27(o.textRuns)))
const rMarked37 = (style: Any) => !!style && (style.wrapStyle === 'balance' || style.wrapStyle === 'pretty' || style.truncation === 'ending' || style.maxLines !== undefined)
const rHasSchema37Text = (d: Any, nodes: Any[]) =>
  nodes.some((n: Any) => rMarked37(n?.textStyle) || n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => rMarked37(o.textStyle))) ||
  (Object.values(d.designSystem?.styles || {}) as Any[]).some((s: Any) => s.kind === 'text' && rMarked37(s.value))
const rHasSchema37 = (d: Any, nodes: Any[]) => nodes.some(n => n?.devStatus !== undefined) || rHasSchema37Text(d, nodes)
const rListed33 = (style: Any) => !!style && (style.list !== undefined || style.listLevel !== undefined)
const rHasSchema33 = (_d: Any, nodes: Any[]) => {
  const runs = (value: unknown) => Array.isArray(value) && value.some((run: Any) => rListed33(run?.paragraph))
  return nodes.some((n: Any) => rListed33(n?.textStyle) || runs(n?.textRuns) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => rListed33(o.textStyle) || runs(o.textRuns)))
}
const rMarked8 = (value: unknown) => Array.isArray(value) && value.some((s: Any) => s && ((s.startMarker != null && s.startMarker !== 'none') || (s.endMarker != null && s.endMarker !== 'none')))
const rHasStrokeMarkers = (d: Any, nodes: Any[]) =>
  nodes.some((n: Any) => rMarked8(n?.strokes) || n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => rMarked8(o.strokes))) ||
  !!d.animations?.some((c: Any) => c.tracks.some((t: Any) => t.keyframes.some((k: Any) => rMarked8(k.value.strokes))))
const rHasLayerExports = (_d: Any, nodes: Any[]) =>
  nodes.some((n: Any) => n?.exportSettings?.length || n?.instance?.overrides && Object.values(n.instance.overrides).some((o: Any) => Array.isArray(o.exportSettings) && o.exportSettings.length))
const rPaintRequires42 = (p: unknown) => !!p && typeof p === 'object' && (p as Any).spreadMethod != null
const rStrokeHas42 = (s: { paint?: unknown } | undefined) => rPaintRequires42(s?.paint)
const rHasSchema42 = (d: Any, nodes: Any[]) => {
  for (const n of nodes) {
    if (!n) continue
    if (n.fills?.some(rPaintRequires42) || n.strokes?.some(rStrokeHas42)) return true
    if (n.instance?.overrides) for (const ov of Object.values(n.instance.overrides) as Any[]) {
      if (!ov || typeof ov !== 'object') continue
      if ((Array.isArray(ov.fills) && ov.fills.some(rPaintRequires42)) || (Array.isArray(ov.strokes) && ov.strokes.some(rStrokeHas42))) return true
    }
  }
  for (const style of (Object.values(d.designSystem?.styles ?? {}) as Any[]) as Any[]) {
    if (style.strokes?.some(rStrokeHas42) || (Array.isArray(style.value) && style.value.some(rPaintRequires42)) || rPaintRequires42(style.value)) return true
  }
  return !!d.animations?.some((clip: Any) => clip.tracks.some((t: Any) => t.keyframes.some((kf: Any) => kf.value.fills.some(rPaintRequires42) || kf.value.strokes.some(rStrokeHas42))))
}
const rHasSchema15 = (d: Any, nodes: Any[]) => {
  for (const n of nodes) {
    if (!n) continue
    if (n.repeat !== undefined || n.vectorBrush !== undefined || n.dynamicStroke !== undefined ||
      (n.component?.slots && Object.keys(n.component.slots).length) || (n.instance?.slotContents && Object.keys(n.instance.slotContents).length) ||
      (n.textStyle?.textCase !== undefined && n.textStyle.textCase !== 'original') ||
      n.textRuns?.some((r: Any) => r.textCase !== undefined)) return true
  }
  return Object.values(d.prototype?.interactions || {}).some((events: Any) => events.some((event: Any) => event.actions.some((a: Any) => a.kind === 'if' || a.expression !== undefined)))
}
const rHasBinding = (bindings: unknown) => !!bindings && typeof bindings === 'object' && Object.keys(bindings as Record<string, unknown>).some((k: Any) => k.startsWith('strokeWeights.'))
const rPaintRequires38 = (p: unknown) => !!p && typeof p === 'object' && ((p as Any).kind === 'mesh' || (p as Any).mesh != null || (p as Any).colorInterpolation != null)
const rStrokeHas38 = (s: { paint?: unknown; sideWeights?: unknown; strokeSide?: unknown }) => s?.sideWeights !== undefined || s?.strokeSide !== undefined || rPaintRequires38(s?.paint)
const rBrushHas38 = (b: unknown) => !!b && typeof b === 'object' && (
  (b as Any).sourceBounds != null || ((b as Any).layers?.length ?? 0) > 0 || ((b as Any).tiltSamples?.length ?? 0) > 0 || Boolean((b as Any).tiltAngle) || Boolean((b as Any).tiltScale))
const rHasSchema38 = (d: Any, nodes: Any[]) => {
  if (Object.keys(d.designSystem?.sketchDatasets ?? {}).length) return true
  for (const n of nodes) {
    if (!n) continue
    if (hasTextRangeAxes(n) || n.sketchFade !== undefined || n.sketchData !== undefined || n.strokeWeights !== undefined || n.cornerStyle !== undefined ||
      n.cornerStyles !== undefined || n.autoCorners || n.fills?.some(rPaintRequires38) || n.strokes?.some(rStrokeHas38) || rBrushHas38(n.vectorBrush) ||
      n.layout?.alignContent !== undefined || n.layout?.sketchWrapAlignment !== undefined || (n.layout?.gridColumns?.length ?? 0) > 0 || (n.layout?.gridRows?.length ?? 0) > 0 ||
      n.sizing?.columnStart !== undefined || n.sizing?.rowStart !== undefined || n.sizing?.justifySelf != null || rHasBinding(n.bindings)) return true
    if (n.instance?.overrides) for (const ov of Object.values(n.instance.overrides) as Any[]) {
      if (ov && typeof ov === 'object') {
        if (Object.hasOwn(ov, 'strokeWeights') || Object.hasOwn(ov, 'cornerStyle') || Object.hasOwn(ov, 'cornerStyles') || Object.hasOwn(ov, 'autoCorners') ||
          (Array.isArray(ov.fills) && ov.fills.some(rPaintRequires38)) || (Array.isArray(ov.strokes) && ov.strokes.some(rStrokeHas38)) || rBrushHas38(ov.vectorBrush) ||
          ov.layout?.alignContent !== undefined || ov.layout?.sketchWrapAlignment !== undefined || (ov.layout?.gridColumns?.length ?? 0) > 0 || (ov.layout?.gridRows?.length ?? 0) > 0 ||
          ov.sizing?.columnStart !== undefined || ov.sizing?.rowStart !== undefined || ov.sizing?.justifySelf != null || rHasBinding(ov.bindings)) return true
      }
    }
  }
  if (d.designSystem?.styles) for (const style of Object.values(d.designSystem.styles) as Any[]) {
    if (style.sketchCorners !== undefined || style.strokes?.some(rStrokeHas38) || (Array.isArray(style.value) && style.value.some(rPaintRequires38)) || rPaintRequires38(style.value)) return true
  }
  if (d.animations?.some((clip: Any) => clip.tracks.some((t: Any) => t.keyframes.some((kf: Any) => kf.value.fills.some(rPaintRequires38) || kf.value.strokes.some(rStrokeHas38))))) return true
  return prototypeNeedsSchema38(d)
}

type Outcome = { ok: true; value: unknown } | { ok: false; name: string; message: string }
const outcome = (task: () => unknown): Outcome => {
  try { return { ok: true, value: task() } } catch (error) { return { ok: false, name: (error as Any)?.constructor?.name ?? typeof error, message: String((error as Any)?.message ?? error) } }
}
const agree = (a: Outcome, b: Outcome) => a.ok && b.ok ? a.value === b.value : !a.ok && !b.ok && a.name === b.name && a.message === b.message

/** What the gate section of validateDocument did before: the first gate to answer yes or to
 * throw decides. A pass means the gates let the document through to the checks after them. */
type Verdict = { kind: 'pass' } | { kind: 'throw'; name: string; message: string } | { kind: 'error'; message: string }
/** The refusal a verdict stands for, whichever way it was reached. */
const refusal = (verdict: Verdict) => verdict.kind === 'pass' ? undefined : { name: verdict.kind === 'error' ? 'Error' : verdict.name, message: verdict.message }
function referenceGates(d: DesignDocument, nodes: DesignNode[]): Verdict {
  const v = d.schemaVersion, doc = d as Any, list = nodes as Any[]
  const refused = (result: Outcome, message: string): Verdict | undefined =>
    !result.ok ? { kind: 'throw', name: result.name, message: result.message } : result.value ? { kind: 'error', message } : undefined
  const gate = (active: boolean, scan: () => unknown, message: string): Verdict | undefined => active ? refused(outcome(scan), message) : undefined
  // A scan that hands back the matching value, which then picks between several refusals.
  const gateOn = (active: boolean, scan: () => unknown, message: (found: Effect) => string): Verdict | undefined => {
    if (!active) return undefined
    const found = outcome(scan)
    if (!found.ok) return { kind: 'throw', name: found.name, message: found.message }
    if (!found.value) return undefined
    const picked = outcome(() => message(found.value as Effect))
    return picked.ok ? { kind: 'error', message: String(picked.value) } : { kind: 'throw', name: picked.name, message: picked.message }
  }
  // A check that only ever passes or throws.
  const check = (task: () => void): Verdict | undefined => {
    const result = outcome(task)
    return result.ok ? undefined : { kind: 'throw', name: result.name, message: result.message }
  }
  const steps: (Verdict | undefined)[] = []
  // The one check before the gates that reads the prototype; it is not part of this change and is taken as it is.
  steps.push(check(() => { if (hasExtendedPrototypeTriggers(doc) && v < PROTOTYPE_TRIGGER_SCHEMA) throw new Error('扩展原型触发器需要设计文件版本 37') }))
  steps.push(gate(v < 10, () => rHasLocalTools(doc, list), '本地扩展工具需要设计文件版本10'))
  // validateNodeVariableModes refuses on its own account at every schema version.
  steps.push(check(() => rValidateVariableModes(doc, list)))
  steps.push(gate(v < 9, () => rHasGradientBlur(doc, list), '渐变模糊需要设计文件版本 9'))
  steps.push(gate(v < 13, () => rHasImageAdjusts(doc, list), '图片调整需要设计文件版本 13'))
  steps.push(gate(v < 14, () => rHasPatternTiles(doc, list), '图案平铺需要设计文件版本 14'))
  steps.push(gate(v < 20, () => rHasSchema20(doc, list), '段落和文本垂直对齐需要设计文件版本 20'))
  steps.push(gateOn(v < 19, () => rFindDocumentEffect(doc, list, e => rUsesZoomBlur(e) || (v < 18 && rUsesSpatialBlur(e)) || (v < 17 && rUsesColorControls(e))),
    e => rUsesZoomBlur(e) ? '缩放模糊需要设计文件版本 19' : rUsesSpatialBlur(e) && v < 18 ? '高斯与运动模糊需要设计文件版本 18' : '颜色调整需要设计文件版本 17'))
  steps.push(gate(v < 15, () => rHasSchema15(doc, list), '此设计功能需要设计文件版本 15'))
  if (v < 8) {
    // Two scans stand behind one refusal; the second runs only when the first found nothing.
    const markers = outcome(() => rHasStrokeMarkers(doc, list))
    steps.push(refused(markers, '描边端点需要设计文件版本 8') ?? gate(true, () => rHasLayerExports(doc, list), '描边端点需要设计文件版本 8'))
  }
  steps.push(gate(v < 21, () => rHasSchema21(doc, list), '片段字距或行高需要设计文件版本 21'))
  steps.push(gate(v < 27, () => rHasSchema27(doc, list), '斜体文字区间需要设计文件版本 27'))
  steps.push(gate(v < 33, () => rHasSchema33(doc, list), '文字列表需要设计文件版本 33'))
  steps.push(gate(v < 37, () => rHasSchema37Text(doc, list), '文字换行样式和末尾截断需要设计文件版本 37'))
  // The one check between the gates that reads shared styles; also not part of this change.
  steps.push(check(() => { for (const style of Object.values(doc.designSystem?.styles ?? {}) as Any[]) if (style.sketchCorners !== undefined && (v < 38 || style.kind !== 'paint' || !validSharedCorners(style.sketchCorners))) throw new Error('共享样式的角属性无效或文件版本低于 38') }))
  steps.push(gate(v < INDIVIDUAL_STROKE_SCHEMA, () => prototypeNeedsSchema38(doc), '原型媒体、替换页面和动画动作需要设计文件版本 38'))
  steps.push(gateOn(v < INDIVIDUAL_STROKE_SCHEMA, () => rHasSchema38(doc, list),
    () => list.some(n => n && hasTextRangeAxes(n)) ? '文字区间的可变字体轴需要设计文件版本 38' : '独立四边描边需要设计文件版本 38'))
  steps.push(gate(v < 42, () => rHasSchema42(doc, list), 'SVG 渐变扩展模式需要设计文件版本 42'))
  return steps.find(step => step !== undefined) ?? { kind: 'pass' }
}
const GATE_MESSAGES = new Set([
  '本地扩展工具需要设计文件版本10', '局部变量模式需要设计文件版本 6', '渐变模糊需要设计文件版本 9', '图片调整需要设计文件版本 13', '图案平铺需要设计文件版本 14',
  '段落和文本垂直对齐需要设计文件版本 20', '缩放模糊需要设计文件版本 19', '高斯与运动模糊需要设计文件版本 18', '颜色调整需要设计文件版本 17', '此设计功能需要设计文件版本 15',
  '描边端点需要设计文件版本 8', '片段字距或行高需要设计文件版本 21', '斜体文字区间需要设计文件版本 27', '文字列表需要设计文件版本 33', '文字换行样式和末尾截断需要设计文件版本 37',
  '原型媒体、替换页面和动画动作需要设计文件版本 38', '文字区间的可变字体轴需要设计文件版本 38', '独立四边描边需要设计文件版本 38', 'SVG 渐变扩展模式需要设计文件版本 42',
])

// ---- A seeded corpus of documents: plain, feature-bearing, and deliberately malformed -------

type Rand = () => number
const mulberry32 = (seed: number): Rand => { let a = seed | 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
const hex = (r: Rand, n: number) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join('')
const seededUid = (r: Rand) => `${hex(r, 8)}-${hex(r, 4)}-${hex(r, 4)}-${hex(r, 4)}-${hex(r, 12)}`
const SCHEMAS = [2, 5, 6, 7, 8, 9, 12, 13, 14, 15, 17, 18, 19, 20, 21, 26, 27, 32, 33, 36, 37, 38, 41, 42] as const
const KINDS = ['rectangle', 'ellipse', 'text', 'line', 'frame', 'group', 'star', 'polygon', 'slice'] as const
const withPaint = (kind: string, extra: object = {}) => ({ ...paint('#818cf8', kind as Any), ...extra })
const overridden = (extra: object) => ({ componentId: 'missing', overrides: { child: { fills: [paint()], ...extra } } })
const FEATURES: ((n: Any) => void)[] = [
  n => { n.repeat = {} }, n => { n.vectorBrush = {} }, n => { n.dynamicStroke = { frequency: 1, wiggle: 1, smoothen: 0.5 } },
  n => { n.component = { slots: { a: 1 } } }, n => { n.instance = { componentId: 'missing', slotContents: { a: 1 } } },
  n => { n.textStyle = { ...n.textStyle, textCase: 'upper' } }, n => { n.textStyle = { ...n.textStyle, textCase: 'original' } },
  n => { n.textRuns = [{ start: 0, end: 1, textCase: 'upper' }] }, n => { n.textRuns = [{ start: 0, end: 1, letterSpacing: 1 }] },
  n => { n.textRuns = [{ start: 0, end: 1, lineHeight: 1.2 }] }, n => { n.textRuns = [{ start: 0, end: 1, italic: true }] },
  n => { n.textRuns = [{ start: 0, end: 1, italic: false }] }, n => { n.textRuns = [{ start: 0, end: 1, paragraph: {} }] },
  n => { n.textRuns = [{ start: 0, end: 1, variations: { wght: 400 } }] },
  n => { n.fills = [withPaint('image', { adjust: {} })] }, n => { n.fills = [withPaint('image', { tile: {} })] }, n => { n.fills = [withPaint('image')] },
  n => { n.fills = [withPaint('linear', { spreadMethod: 'repeat' })] }, n => { n.fills = [withPaint('linear', { spreadMethod: null })] },
  n => { n.fills = [withPaint('mesh')] }, n => { n.fills = [withPaint('solid', { mesh: {} })] }, n => { n.fills = [withPaint('solid', { colorInterpolation: 'oklab' })] },
  n => { n.fills = [paint(), withPaint('solid', { spreadMethod: 'reflect' })] },
  n => { n.strokes = [{ ...stroke(), sideWeights: [1, 1, 1, 1] }] }, n => { n.strokes = [{ ...stroke(), startMarker: 'arrow' }] },
  n => { n.strokes = [{ ...stroke(), paint: withPaint('mesh') }] }, n => { n.strokes = [{ ...stroke(), paint: withPaint('solid', { spreadMethod: 'pad' }) }] },
  n => { n.strokeWeights = [1, 1, 1, 1] }, n => { n.cornerStyle = 'rounded' }, n => { n.cornerStyles = {} }, n => { n.autoCorners = true },
  n => { n.sketchFade = 1 }, n => { n.sketchData = {} },
  n => { n.layout = { mode: 'vertical', alignContent: 'center' } }, n => { n.layout = { mode: 'vertical', gridColumns: [{}] } },
  n => { n.layout = { mode: 'vertical', gridRows: [{}] } }, n => { n.layout = { mode: 'vertical', sketchWrapAlignment: 'wrap' } },
  n => { n.sizing = { columnStart: 1 } }, n => { n.sizing = { rowStart: 1 } }, n => { n.sizing = { justifySelf: 'center' } },
  n => { n.bindings = { 'strokeWeights.top': 'v' } }, n => { n.bindings = { other: 'v' } },
  n => { n.textStyle = { ...n.textStyle, wrapStyle: 'balance' } }, n => { n.textStyle = { ...n.textStyle, truncation: 'ending' } },
  n => { n.textStyle = { ...n.textStyle, maxLines: 2 } }, n => { n.textStyle = { ...n.textStyle, list: {} } }, n => { n.textStyle = { ...n.textStyle, listLevel: 1 } },
  n => { n.textStyle = { ...n.textStyle, verticalAlign: 'center' } }, n => { n.textStyle = { ...n.textStyle, verticalAlign: 'top' } },
  n => { n.effects = [effect('zoom-blur')] }, n => { n.effects = [effect('gaussian-blur')] }, n => { n.effects = [effect('motion-blur')] },
  n => { n.effects = [effect('color-controls')] }, n => { n.effects = [{ ...effect('blur'), gradientBlur: {} }] },
  n => { n.effects = [{ ...effect('blur'), inactiveGradientBlur: { baseRadius: 1, parameters: {} } }] }, n => { n.effects = [effect('shadow')] },
  n => { n.exportSettings = [{ format: 'jpg' }] }, n => { n.exportSettings = [{ format: 'png' }] }, n => { n.exportSettings = [] },
  n => { n.board = {} }, n => { n.connector = {} }, n => { n.textPath = {} }, n => { n.pathOffset = 1 },
  n => { n.network = { vertices: [], edges: [], filledFaces: [] } }, n => { n.network = { vertices: [], edges: [] } },
  n => { n.variableModes = { a: 'b' } }, n => { n.variableModes = {} },
  n => { n.instance = overridden({ fills: [withPaint('image', { adjust: {} })] }) }, n => { n.instance = overridden({ strokes: [{ sideWeights: [1, 1, 1, 1] }] }) },
  n => { n.instance = overridden({ textStyle: { wrapStyle: 'balance' } }) }, n => { n.instance = overridden({ textStyle: { list: {} } }) },
  n => { n.instance = overridden({ textStyle: { verticalAlign: 'center' } }) }, n => { n.instance = overridden({ textRuns: [{ letterSpacing: 1 }] }) },
  n => { n.instance = overridden({ textRuns: [{ italic: true }] }) }, n => { n.instance = overridden({ textRuns: [{ paragraph: {} }] }) },
  n => { n.instance = overridden({ textRuns: [{ variations: { wght: 400 } }] }) }, n => { n.instance = overridden({ effects: [{ kind: 'zoom-blur' }] }) },
  n => { n.instance = overridden({ effects: [{ kind: 'gaussian-blur' }] }) }, n => { n.instance = overridden({ effects: [{ kind: 'color-controls' }] }) },
  n => { n.instance = overridden({ effects: [{ gradientBlur: {} }] }) }, n => { n.instance = overridden({ exportSettings: [{ format: 'jpg' }] }) },
  n => { n.instance = overridden({ layout: { alignContent: 'center' } }) }, n => { n.instance = overridden({ sizing: { rowStart: 1 } }) },
  n => { n.instance = overridden({ bindings: { 'strokeWeights.top': 'v' } }) }, n => { n.instance = overridden({ cornerStyle: 'rounded' }) },
  n => { n.instance = overridden({ autoCorners: true }) }, n => { n.instance = overridden({ strokeWeights: [1, 1, 1, 1] }) },
  n => { n.instance = overridden({ vectorBrush: { tiltAngle: 1 } }) }, n => { n.instance = overridden({ variableModes: {} }) },
  n => { n.instance = overridden({ fills: [withPaint('linear', { spreadMethod: 'repeat' })] }) },
]
const JUNK = [5, 'x', null, {}, [], [null], [5], { some: 1 }, true, 0, [{}], { length: 2 }, [{ format: 5 }], [{ kind: 5 }]]
const NODE_KEYS = ['fills', 'strokes', 'effects', 'textRuns', 'exportSettings', 'instance', 'component', 'layout', 'sizing', 'bindings', 'textStyle', 'network', 'vectorBrush', 'sketchData', 'variableModes', 'repeat', 'dynamicStroke', 'strokeWeights', 'cornerStyle', 'cornerStyles', 'children', 'kind', 'sketchFade', 'slotContents'] as const
/** Every field the gates read outside the nodes. Nothing here is checked before the gates run. */
const DOCUMENT_KEYS = ['styles', 'annotationCategories', 'interactions', 'animations', 'variableModes'] as const

/** The same seed gives the same document, so the reference and validateDocument each get their own. */
function document1(seed: number): DesignDocument {
  const r = mulberry32(seed)
  const ids = { next: () => seededUid(r) }
  const realUuid = crypto.randomUUID
  // The model factories draw their ids from crypto.randomUUID.
  Object.defineProperty(crypto, 'randomUUID', { value: ids.next, configurable: true, writable: true })
  try {
    const d = blank() as Any
    d.id = ids.next()
    d.schemaVersion = pick(r, SCHEMAS)
    d.pages = []
    for (let p = 0, pages = 1 + Math.floor(r() * 3); p < pages; p++) d.pages.push({ id: ids.next(), name: `Page ${p}`, children: [], background: '#ffffff' })
    // seed % 3: a plain document that must validate, one with features, one with features and damage.
    const plain = seed % 3 === 0, damaged = seed % 3 === 2
    const containers: string[] = []
    for (let i = 0, count = Math.floor(r() * 12); i < count; i++) {
      const n = node(pick(r, KINDS), 0, 0, 40, 40) as Any
      n.id = ids.next()
      if (!plain) for (let k = 0, decorations = Math.floor(r() * 3); k < decorations; k++) pick(r, FEATURES)(n)
      if (n.kind === 'slice' && r() < 0.5) { n.fills = []; n.strokes = []; n.effects = [] }
      d.nodes[n.id] = n
      ;(containers.length && r() < 0.25 ? d.nodes[pick(r, containers)] : pick(r, d.pages)).children.push(n.id)
      if (n.kind === 'frame' || n.kind === 'group') containers.push(n.id)
    }
    if (!plain) {
      if (r() < 0.3) d.designSystem = { ...d.designSystem, annotationCategories: r() < 0.5 ? [] : [{ id: 'c', label: 'x', color: '#fff' }], styles: r() < 0.5 ? {} : {
        s: { id: 's', name: 's', kind: pick(r, ['paint', 'effect', 'text']), value: pick(r, [[withPaint('linear', { spreadMethod: 'repeat' })], withPaint('mesh'), [{ kind: 'zoom-blur' }], [{ gradientBlur: {} }], { verticalAlign: 'center' }, { wrapStyle: 'balance' }, { list: {} }, []]) } } }
      if (r() < 0.3) d.animations = [{ tracks: [{ keyframes: [{ value: pick(r, [{ fills: [withPaint('linear', { spreadMethod: 'repeat' })] }, { fills: [withPaint('image', { adjust: {} })] }, { fills: [withPaint('image', { tile: {} })] }, { strokes: [{ sideWeights: [1, 1, 1, 1] }] }, { strokes: [{ startMarker: 'arrow' }] }, { effects: [{ kind: 'zoom-blur' }] }, { effects: [{ kind: 'color-controls' }] }, { effects: [{ gradientBlur: {} }] }, { effects: [] }]) }] }] }]
      if (r() < 0.3) d.pages[0].variableModes = r() < 0.5 ? {} : { a: 'b' }
      const target = Object.keys(d.nodes)[0]
      if (target && r() < 0.3) d.prototype = { ...d.prototype, interactions: { [target]: [{ id: 'i', trigger: 'on-tap', actions: pick(r, [[{ id: 'a', kind: 'navigate', targetId: target }], [{ id: 'a', kind: 'navigate', targetId: target, transitionStyle: { type: 'dissolve', duration: 0.3, easing: 'ease-in-out' } }], [{ id: 'a', kind: 'if', condition: 'true', thenActions: [], elseActions: [] }]]) }] } }
    }
    if (damaged) for (let k = 0, hits = 1 + Math.floor(r() * 3); k < hits; k++) {
      const junk = () => pick(r, JUNK), table = Object.values(d.nodes) as Any[], where = r()
      if (where < 0.55 && table.length) table[Math.floor(r() * table.length)][pick(r, NODE_KEYS)] = junk()
      else if (where < 0.75 && table.length) {
        // Damage inside the override fields the gates read.
        const n = table[Math.floor(r() * table.length)], depth = Math.floor(r() * 3)
        n.instance = depth === 0 ? junk() : { componentId: 'x', overrides: depth === 1 ? junk() : { c: junk() } }
      } else if (where < 0.87) {
        const key = pick(r, DOCUMENT_KEYS)
        const holder = key === 'interactions' ? (d.prototype ??= {}) : key === 'variableModes' ? d.pages[0] : key === 'animations' ? d : (d.designSystem ??= {})
        holder[key] = key === 'interactions' ? pick(r, [junk(), { a: junk() }, { a: [junk()] }, { a: [{ actions: junk() }] }, { a: [{ actions: [junk()], endActions: junk() }] }]) : junk()
      } else if (table.length) {
        // Damage a nested list the gates map over.
        const n = table[Math.floor(r() * table.length)], list = pick(r, NODE_KEYS)
        n[list] = pick(r, [[null], [5], { length: 2 }, [{ format: 5 }], [{ kind: 5 }], { 0: null, length: 1 }])
      }
    }
    return d
  } finally { Object.defineProperty(crypto, 'randomUUID', { value: realUuid, configurable: true, writable: true }) }
}

test('every single-feature scan answers as its own walk did, on well-formed and malformed nodes alike', () => {
  const scans: [string, (d: Any, nodes: Any[]) => unknown, (d: Any, nodes: Any[]) => unknown][] = [
    ['localTools', rHasLocalTools, hasLocalTools], ['variableModes', rHasLocalVariableModes, hasLocalVariableModes], ['gradientBlur', rHasGradientBlur, hasGradientBlur],
    ['imageAdjusts', rHasImageAdjusts, hasImageAdjusts], ['patternTiles', rHasPatternTiles, hasPatternTiles], ['schema20', rHasSchema20, hasSchema20Features],
    ['schema15', rHasSchema15, hasSchema15Features], ['strokeMarkers', rHasStrokeMarkers, hasStrokeMarkers], ['layerExports', rHasLayerExports, hasLayerExports],
    ['schema21', rHasSchema21, hasSchema21Features], ['schema27', rHasSchema27, hasSchema27Features], ['schema33', rHasSchema33, hasSchema33Features],
    ['schema37', rHasSchema37, hasSchema37Features], ['schema38', rHasSchema38, hasSchema38Features], ['schema42', rHasSchema42, hasSchema42Features],
    ['validateVariableModes', rValidateVariableModes, validateVariableModes],
  ]
  let compared = 0, refused = 0
  for (let seed = 1; seed <= 900; seed++) {
    for (const [name, reference, current] of scans) {
      const a = document1(seed), b = document1(seed)
      const expected = outcome(() => reference(a, Object.values(a.nodes))), actual = outcome(() => current(b, Object.values(b.nodes)))
      expect(agree(expected, actual), `${name} on document ${seed}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`).toBe(true)
      compared++
      if (!expected.ok) refused++
    }
  }
  expect(compared).toBe(900 * scans.length)
  // The damaged documents reach the reads that throw; a corpus that never refused one would not test the order.
  expect(refused).toBeGreaterThan(100)
})

test('the gates of validateDocument refuse a document by the same gate with the same error as before', () => {
  const tally = { pass: 0, gateError: 0, threw: 0 }
  for (let seed = 1; seed <= 2400; seed++) {
    const expected = referenceGates(document1(seed), Object.values(document1(seed).nodes))
    const actual = outcome(() => validateDocument(document1(seed)))
    if (expected.kind === 'throw') {
      expect(actual.ok, `document ${seed}: expected ${expected.name}: ${expected.message}`).toBe(false)
      if (!actual.ok) expect(actual).toEqual({ ok: false, name: expected.name, message: expected.message })
      tally.threw++
    } else if (expected.kind === 'error') {
      expect(actual.ok, `document ${seed}: expected "${expected.message}"`).toBe(false)
      if (!actual.ok) expect(actual.message).toBe(expected.message)
      tally.gateError++
    } else {
      // The gates let it through: no gate message may surface, whatever the later checks decide.
      if (!actual.ok) expect(GATE_MESSAGES.has(actual.message), `document ${seed}: "${actual.message}" surfaced although no reference gate found the feature`).toBe(false)
      tally.pass++
    }
  }
  expect(tally.threw).toBeGreaterThan(20)
  expect(tally.gateError).toBeGreaterThan(150)
  expect(tally.pass).toBeGreaterThan(400)
})

test('each gate still refuses the one feature it stands for', () => {
  const cases: [DesignDocument['schemaVersion'], (d: Any, n: Any) => void, string][] = [
    [9, (_d, n) => { n.effects = [{ ...effect('zoom-blur') }] }, '缩放模糊需要设计文件版本 19'],
    [17, (_d, n) => { n.effects = [{ ...effect('gaussian-blur') }] }, '高斯与运动模糊需要设计文件版本 18'],
    [16, (_d, n) => { n.effects = [{ ...effect('color-controls') }] }, '颜色调整需要设计文件版本 17'],
    [8, (_d, n) => { n.effects = [{ ...effect('blur'), gradientBlur: {} }] }, '渐变模糊需要设计文件版本 9'],
    [12, (_d, n) => { n.fills = [{ ...paint('#000', 'image'), adjust: {} }] }, '图片调整需要设计文件版本 13'],
    [13, (_d, n) => { n.fills = [{ ...paint('#000', 'image'), tile: {} }] }, '图案平铺需要设计文件版本 14'],
    [14, (_d, n) => { n.repeat = {} }, '此设计功能需要设计文件版本 15'],
    [14, (_d, n) => { n.textStyle = { ...n.textStyle, textCase: 'upper' } }, '此设计功能需要设计文件版本 15'],
    [7, (_d, n) => { n.strokes = [{ ...stroke(), startMarker: 'arrow' }] }, '描边端点需要设计文件版本 8'],
    [7, (_d, n) => { n.exportSettings = [{ format: 'png' }] }, '描边端点需要设计文件版本 8'],
    [20, (_d, n) => { n.kind = 'text'; n.text = 'ab'; n.textRuns = [{ start: 0, end: 1, letterSpacing: 1 }] }, '片段字距或行高需要设计文件版本 21'],
    [26, (_d, n) => { n.kind = 'text'; n.text = 'ab'; n.textRuns = [{ start: 0, end: 1, italic: true }] }, '斜体文字区间需要设计文件版本 27'],
    [32, (_d, n) => { n.kind = 'text'; n.textStyle = { ...n.textStyle, list: { kind: 'bullet' } } }, '文字列表需要设计文件版本 33'],
    [36, (_d, n) => { n.kind = 'text'; n.textStyle = { ...n.textStyle, maxLines: 2 } }, '文字换行样式和末尾截断需要设计文件版本 37'],
    [19, (_d, n) => { n.kind = 'text'; n.textStyle = { ...n.textStyle, verticalAlign: 'center' } }, '段落和文本垂直对齐需要设计文件版本 20'],
    [19, (d, n) => { d.prototype = { ...d.prototype, interactions: { [n.id]: [{ id: 'i', trigger: 'on-tap', actions: [{ id: 'a', kind: 'navigate', targetId: n.id, transitionStyle: { type: 'dissolve', duration: 0.3, easing: 'ease-in-out' } }] }] } } }, '段落和文本垂直对齐需要设计文件版本 20'],
    [37, (_d, n) => { n.strokeWeights = [1, 1, 1, 1] }, '独立四边描边需要设计文件版本 38'],
    [37, (_d, n) => { n.strokes = [{ ...stroke(), strokeSide: 'top' }] }, '独立四边描边需要设计文件版本 38'],
    [37, (_d, n) => { n.instance = { componentId: 'x', overrides: { c: { cornerStyle: 'rounded' } } } }, '独立四边描边需要设计文件版本 38'],
    [37, (_d, n) => { n.kind = 'text'; n.text = 'ab'; n.textRuns = [{ start: 0, end: 1, variations: { wght: 400 } }] }, '文字区间的可变字体轴需要设计文件版本 38'],
    [41, (_d, n) => { n.fills = [{ ...paint('#000', 'linear'), spreadMethod: 'repeat' }] }, 'SVG 渐变扩展模式需要设计文件版本 42'],
    [41, (d, _n) => { d.designSystem = { ...d.designSystem, styles: { s: { id: 's', name: 's', kind: 'paint', value: [{ ...paint('#000', 'linear'), spreadMethod: 'repeat' }] } } } }, 'SVG 渐变扩展模式需要设计文件版本 42'],
    [9, (_d, n) => { n.kind = 'slice'; n.fills = []; n.strokes = []; n.effects = [] }, '本地扩展工具需要设计文件版本10'],
    [5, (d, n) => { d.designSystem = { ...d.designSystem, collections: { c: { id: 'c', name: 'c', modes: [{ id: 'b', name: 'b' }] } } }; n.variableModes = { c: 'b' } }, '局部变量模式需要设计文件版本 6'],
  ]
  for (const [schemaVersion, apply, message] of cases) {
    const d = blank()
    d.schemaVersion = schemaVersion
    const n = node('rectangle')
    d.nodes[n.id] = n
    d.pages[0].children = [n.id]
    apply(d as Any, n as Any)
    // The reference gate section and validateDocument name the same refusal.
    expect(refusal(referenceGates(d, Object.values(d.nodes)))).toEqual({ name: 'Error', message })
    expect(() => validateDocument(d)).toThrow(new Error(message))
    // validateVariableModes keeps its own refusal through the shared walk.
    if (message === '局部变量模式需要设计文件版本 6') expect(() => validateVariableModes(d)).toThrow(new Error(message))
  }
})

test('a document at the newest schema passes every gate, and a page scope admits only its ids', () => {
  const d = blank()
  d.schemaVersion = 42
  const ids: string[] = []
  // One node per gate's feature: at schema 42 none of them is a refusal.
  const decorations: ((n: Any) => void)[] = [n => { n.repeat = { type: 'grid' } }, n => { n.effects = [{ ...effect('zoom-blur') }] }, n => { n.strokeWeights = [1, 1, 1, 1] },
    n => { n.fills = [{ ...paint('#000', 'linear'), spreadMethod: 'repeat' }] }, n => { n.exportSettings = [{ format: 'png' }] }]
  for (const decorate of decorations) {
    const n = node('rectangle') as Any
    decorate(n as Any)
    d.nodes[n.id] = n
    d.pages[0].children.push(n.id)
    ids.push(n.id)
  }
  expect(referenceGates(d, Object.values(d.nodes))).toEqual({ kind: 'pass' })
  const refused = outcome(() => validateDocument(d))
  if (!refused.ok) expect(GATE_MESSAGES.has(refused.message)).toBe(false)
  // At schema 2 the same nodes are refused by the first gate that asks, which is the effect gate.
  d.schemaVersion = 2
  expect(referenceGates(d, Object.values(d.nodes))).toEqual({ kind: 'error', message: '缩放模糊需要设计文件版本 19' })
  expect(() => validateDocument(d)).toThrow(new Error('缩放模糊需要设计文件版本 19'))
  // A page scope asks about its own ids only: one scoped id that carries nothing is admitted.
  const plain = node('rectangle')
  d.nodes[plain.id] = plain
  d.pages[0].children.push(plain.id)
  expect(outcome(() => validateDocument(d, { pageId: d.pages[0].id, ids: [plain.id] })).ok).toBe(true)
})
