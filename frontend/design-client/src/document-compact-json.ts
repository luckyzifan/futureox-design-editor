/** Compact authored-document JSON shared with the desktop codec and kernel.
 *
 * The in-memory DesignDocument keeps every required default field explicit so
 * editing code stays simple. The wire/disk form omits only fields whose value
 * equals the model/kernel default (or an inert gradient-stop placeholder).
 * Both the TypeScript and Rust readers restore the same defaults, so
 * validation, capacity accounting and exact authored fidelity are unchanged.
 */
import {
  isGradientKind, isNodeLike, isPaintLike, isPlaceholderStops, isRecord, isStrokeLike,
  serializeEditorDocument, serializeEditorPart,
} from '../../design-desktop/src/document-compact-json.mjs'

import { projectionPages } from './immutable-document'
import type { DesignDocument, DesignNode, Paint } from './model'

type RecordValue = Record<string, any>

// Keep page strings weakly associated with their exact immutable owner.
// Account conservatively as UTF-16 and drop the generation at the cap.
const pageBudget = 8 * 1024 * 1024
let pageBytes = 0
let encodedPages = new WeakMap<object,{fig:boolean; text:string}>()

export function serializeDocumentJson(value: unknown): string {
  const projection = projectionPages(value)
  if (!projection) return serializeEditorDocument(value)
  const { doc } = projection
  const source = doc.designSystem?.sketchContainers?.figDocument
  const fig = !!source && typeof source==='object' && 'source' in source && source.source==='figma'
  const parts: string[] = []
  let fields: Record<string, unknown> = Object.create(null)
  const flush = () => {
    const body = serializeEditorPart(fields,false,fig).slice(1,-1)
    if (body) parts.push(body)
    fields = Object.create(null)
  }
  for (const key of Object.keys(doc) as (keyof DesignDocument)[]) {
    if (key !== 'nodes') { fields[key] = doc[key]; continue }
    flush()
    const members:string[] = []
    for (const page of projection.pages()) {
      const prior = encodedPages.get(page.token)
      let text: string
      if (prior && prior.fig === fig) text = prior.text
      else {
        text = serializeEditorPart(page.rows(),true,fig).slice(1,-1)
        const charge = 2*text.length + 128
        if (charge <= pageBudget) {
          if (pageBytes + charge > pageBudget) { encodedPages = new WeakMap(); pageBytes=0 }
          encodedPages.set(page.token,{fig,text})
          pageBytes += charge
        }
      }
      if (text) members.push(text)
    }
    parts.push('"nodes":{' + members.join(',') + '}')
  }
  flush()
  return '{' + parts.join(',') + '}'
}

function isDefaultField(key: string, value: unknown, defaults: RecordValue): boolean {
  if (!Object.hasOwn(defaults, key)) return false
  const expected = defaults[key]
  if (Array.isArray(expected)) {
    return Array.isArray(value) && value.length === expected.length &&
      value.every((entry, index) => entry === expected[index])
  }
  return value === expected
}

/** Put non-default fields first (in authored order) and canonical defaults in
 * constructor/default order, matching compact-parse hydration byte-for-byte. */
function normalizeDefaults(target: RecordValue, defaults: RecordValue, omittable?: Set<string>): RecordValue {
  const result: RecordValue = {}
  const keys = Object.keys(target)
  for (const key of keys) {
    const omitted = omittable ? omittable.has(key) : true
    if (key === '__proto__') {
      // Preserve a JSON data property without changing the prototype.
      Object.defineProperty(result, key, { value: target[key], enumerable: true, configurable: true, writable: true })
    } else if (!omitted || !isDefaultField(key, target[key], defaults)) result[key] = target[key]
  }
  for (const key of Object.keys(defaults)) {
    if (omittable && !omittable.has(key)) {
      if (!Object.hasOwn(result, key) && Object.hasOwn(target, key)) result[key] = target[key]
      continue
    }
    if (Object.hasOwn(result, key)) continue
    if (Object.hasOwn(target, key)) {
      const value = target[key]
      result[key] = Array.isArray(value) ? value.slice() : value
    } else {
      const value = defaults[key]
      result[key] = Array.isArray(value) ? value.slice() : value
    }
  }
  return result
}
const LAYOUT_OMITTED = new Set(['padding', 'wrap', 'justify', 'align', 'columns', 'fillRows', 'reverseFlow', 'bordersAffectLayout'])

const NODE_DEFAULTS = {
  transform: [1, 0, 0, 1, 0, 0], children: [], visible: true, locked: false, opacity: 1, blend: 'normal',
  fills: [], strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: false, mask: false,
  innerRadius: 0.45, text: '', fontSize: 28,
}
const PAINT_DEFAULTS = { opacity: 1, visible: true, stops: [], fit: 'cover', blend: 'normal' }
const STROKE_DEFAULTS = { align: 'center', cap: 'round', join: 'round', dash: '', visible: true }
const SIZING_DEFAULTS = {
  width: 'fixed', height: 'fixed', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7,
  absolute: false, alignSelf: null, columnSpan: 1, rowSpan: 1,
}
const LAYOUT_DEFAULTS = {
  mode: 'horizontal', gap: 12, lineGap: 12, padding: [16, 16, 16, 16], wrap: false,
  justify: 'start', align: 'start', columns: 3, fillRows: false,
}
const CONSTRAINTS_DEFAULTS = { horizontal: 'start', vertical: 'start' }
const TEXT_STYLE_DEFAULTS = {
  fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0, wrap: false,
  align: 'start', direction: 'auto',
}
const SHARED_TEXT_STYLE_DEFAULTS = {
  fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0, wrap: false,
}

function hydratePaint(paint: unknown): unknown {
  if (!isPaintLike(paint)) return paint
  const source = paint as RecordValue
  const hadStops = Object.hasOwn(source, 'stops')
  const placeholderStops = hadStops && isPlaceholderStops(source, source.stops)
  let target = source
  if (placeholderStops) {
    const { stops: _placeholder, ...rest } = source
    target = rest
  }
  const hydrated = normalizeDefaults(target, PAINT_DEFAULTS)
  if ((!hadStops || placeholderStops) && !isGradientKind(source.kind))
    hydrated.stops = [{ offset: 0, color: source.color }, { offset: 1, color: '#f5b8dc' }]
  return hydrated
}
/** Component resolution returns typed rows. Rust expands an omitted
 * solid placeholder to an empty stop array. Preserve the authored editor
 * controls only when the very same paint omitted those defaults on input.
 * The returned row is freshly decoded, never an existing published record. */
export function restoreLayoutStops(source: DesignNode | undefined, decoded: DesignNode) {
  if (!source || source.id !== decoded.id || source.instance || source.instanceOrigin ||
      decoded.instance || decoded.instanceOrigin || source.booleanOperation || source.styleRefs) return decoded
  const restore = (old: Paint | undefined, paint: Paint) => {
    if (old && old.id && old.id === paint.id && old.kind === 'solid' && paint.kind === old.kind &&
        old.color === paint.color && paint.stops?.length === 0 && isPlaceholderStops(old, old.stops))
      paint.stops = old.stops
  }
  for (let i = 0; i < decoded.fills.length; i++) restore(source.fills[i], decoded.fills[i])
  for (let i = 0; i < decoded.strokes.length; i++) restore(source.strokes[i]?.paint, decoded.strokes[i].paint)
  return decoded
}

function hydrateStroke(stroke: unknown): unknown {
  if (!isStrokeLike(stroke)) return stroke
  const record = stroke as RecordValue
  return normalizeDefaults({ ...record, paint: hydratePaint(record.paint) }, STROKE_DEFAULTS)
}
function hydrateSizing(sizing: unknown): unknown {
  return isRecord(sizing) ? normalizeDefaults(sizing as RecordValue, SIZING_DEFAULTS) : sizing
}
function hydrateLayout(layout: unknown): unknown {
  return isRecord(layout) ? normalizeDefaults(layout as RecordValue, LAYOUT_DEFAULTS, LAYOUT_OMITTED) : layout
}
function hydrateConstraints(constraints: unknown): unknown {
  return isRecord(constraints) ? normalizeDefaults(constraints as RecordValue, CONSTRAINTS_DEFAULTS) : constraints
}
function hydrateTextStyle(style: unknown): unknown {
  return isRecord(style) ? normalizeDefaults(style as RecordValue, TEXT_STYLE_DEFAULTS) : style
}
function hydrateSharedTextStyle(style: unknown): unknown {
  // Do not add align/direction/writingMode when absent: resolve_node keys
  // layer-local alignment overrides off their authored presence.
  return isRecord(style) ? normalizeDefaults(style as RecordValue, SHARED_TEXT_STYLE_DEFAULTS) : style
}
function hydrateInstance(instance: unknown): unknown {
  return isRecord(instance) ? normalizeDefaults(instance as RecordValue, { overrides: {}, propertyValues: {} }) : instance
}
function hydrateComponent(component: unknown): unknown {
  return isRecord(component) ? normalizeDefaults(component as RecordValue, { variants: {}, properties: {} }) : component
}
function hydrateOverrideFields(fields: unknown): unknown {
  if (!isRecord(fields)) return fields
  const source = fields as RecordValue
  let record: RecordValue | undefined
  const writable = () => (record ??= { ...source })
  if ('layout' in source && isRecord(source.layout)) writable().layout = hydrateLayout(source.layout)
  if ('constraints' in source && isRecord(source.constraints)) writable().constraints = hydrateConstraints(source.constraints)
  if ('textStyle' in source && isRecord(source.textStyle)) writable().textStyle = hydrateTextStyle(source.textStyle)
  if (Array.isArray(source.fills)) writable().fills = source.fills.map(hydratePaint)
  if (Array.isArray(source.strokes)) writable().strokes = source.strokes.map(hydrateStroke)
  return record ?? source
}
function hydrateNode(node: unknown): unknown {
  if (!isNodeLike(node)) return node
  const record = { ...(node as RecordValue) }
  if (Array.isArray(record.fills)) record.fills = record.fills.map(hydratePaint)
  if (Array.isArray(record.strokes)) record.strokes = record.strokes.map(hydrateStroke)
  if ('sizing' in record) record.sizing = hydrateSizing(record.sizing)
  if ('layout' in record) record.layout = hydrateLayout(record.layout)
  if ('constraints' in record) record.constraints = hydrateConstraints(record.constraints)
  if ('textStyle' in record) record.textStyle = hydrateTextStyle(record.textStyle)
  if ('instance' in record) {
    const instance = hydrateInstance(record.instance)
    record.instance = instance
    if (isRecord(instance) && isRecord((instance as RecordValue).overrides)) {
      const overrides = (instance as RecordValue).overrides as RecordValue
      for (const [path, fields] of Object.entries(overrides)) overrides[path] = hydrateOverrideFields(fields)
    }
  }
  if ('component' in record) record.component = hydrateComponent(record.component)
  return normalizeDefaults(record, NODE_DEFAULTS)
}
function hydratePatch(patch: unknown): unknown {
  if (!isRecord(patch)) return patch
  const record = { ...(patch as RecordValue) }
  if ('sizing' in record) record.sizing = hydrateSizing(record.sizing)
  if ('layout' in record) record.layout = hydrateLayout(record.layout)
  if ('constraints' in record) record.constraints = hydrateConstraints(record.constraints)
  if ('textStyle' in record) record.textStyle = hydrateTextStyle(record.textStyle)
  return record
}
function hydrateNodeMap(nodes: RecordValue): void {
  for (const [id, value] of Object.entries(nodes)) {
    if (isNodeLike(value)) nodes[id] = hydrateNode(value)
    else if (isRecord(value)) nodes[id] = hydratePatch(value)
  }
}
function hydratePose(pose: unknown): void {
  if (!isRecord(pose)) return
  const record = pose as RecordValue
  if (Array.isArray(record.fills)) record.fills = record.fills.map(hydratePaint)
  if (Array.isArray(record.strokes)) record.strokes = record.strokes.map(hydrateStroke)
}

function hydrateAnimations(animations: unknown): void {
  if (!Array.isArray(animations)) return
  for (const clip of animations) {
    if (!isRecord(clip)) continue
    const tracks = (clip as RecordValue).tracks
    if (!Array.isArray(tracks)) continue
    for (const track of tracks) {
      if (!isRecord(track)) continue
      const record = track as RecordValue
      if (Array.isArray(record.keyframes)) {
        for (const keyframe of record.keyframes) {
          if (!isRecord(keyframe)) continue
          const frame = keyframe as RecordValue
          if ('value' in frame) hydratePose(frame.value)
        }
      }
      if (isRecord(record.properties)) {
        for (const [channel, rows] of Object.entries(record.properties as RecordValue)) {
          if ((channel !== 'fills' && channel !== 'strokes') || !Array.isArray(rows)) continue
          for (const row of rows) {
            if (!isRecord(row)) continue
            const value = (row as RecordValue).value
            if (!Array.isArray(value)) continue
            ;(row as RecordValue).value = value.map(channel === 'fills' ? hydratePaint : hydrateStroke)
          }
        }
      }
    }
  }
}

function hydrateTextSourceLayoutEntry(entry: RecordValue, figImported = false): void {
  const signature = entry.signature
  if (isRecord(signature)) {
    if (figImported && !('format' in entry)) entry.format = 'fig'
    const record = signature as RecordValue
    if ('textStyle' in record) record.textStyle = hydrateTextStyle(record.textStyle)
    if ('sizing' in record) record.sizing = hydrateSizing(record.sizing)
    if (!('textRuns' in record)) record.textRuns = []
  }
  if (isRecord(entry.base)) hydrateTextSourceLayoutEntry(entry.base as RecordValue, figImported)
  if (isRecord(entry.instances)) {
    for (const child of Object.values(entry.instances as RecordValue)) {
      if (isRecord(child)) hydrateTextSourceLayoutEntry(child as RecordValue, figImported)
    }
  }
}

function hydrateDocumentExtras(doc: RecordValue): void {
  const system = doc.designSystem
  if (isRecord(system)) {
    const styles = (system as RecordValue).styles
    if (isRecord(styles)) {
      for (const [styleId, rawStyle] of Object.entries(styles as RecordValue)) {
        if (!isRecord(rawStyle)) continue
        const style = rawStyle as RecordValue
        if (style.kind === 'paint' && Array.isArray(style.value)) style.value = style.value.map(hydratePaint)
        else if (style.kind === 'text' && isRecord(style.value)) style.value = hydrateSharedTextStyle(style.value)
        if (Array.isArray(style.strokes)) style.strokes = style.strokes.map(hydrateStroke)
        ;(styles as RecordValue)[styleId] = style
      }
    }
    const fontSources = (system as RecordValue).fontSources
    if (isRecord(fontSources)) {
      for (const [fontId, raw] of Object.entries(fontSources as RecordValue)) {
        if (!isRecord(raw)) continue
        const source = raw as RecordValue
        if (!('runs' in source)) source.runs = {}
        ;(fontSources as RecordValue)[fontId] = source
      }
    }
    const containers = (system as RecordValue).sketchContainers
    if (isRecord(containers)) {
      const containerRecord = containers as RecordValue
      const figImported = isRecord(containerRecord.figDocument) && (containerRecord.figDocument as RecordValue).source === 'figma'
      if (isRecord(containerRecord.textSourceLayouts)) {
        const layouts = containerRecord.textSourceLayouts as RecordValue
        for (const [id, raw] of Object.entries(layouts)) {
          if (!isRecord(raw)) continue
          const entry = raw as RecordValue
          hydrateTextSourceLayoutEntry(entry, figImported)
          layouts[id] = entry
        }
      }
      if (figImported && isRecord(containerRecord.nodeMetadata)) {
        for (const [id, raw] of Object.entries(containerRecord.nodeMetadata as RecordValue)) {
          if (!isRecord(raw)) continue
          const entry = raw as RecordValue
          if (!('format' in entry)) entry.format = 'fig'
          ;(containerRecord.nodeMetadata as RecordValue)[id] = entry
        }
      }
    }
  }
  hydrateAnimations(doc.animations)
}

/** Restore omitted defaults on a parsed document/response object. */
export function hydrateDocumentValue<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const record = value as RecordValue
  if (isNodeLike(record)) return hydrateNode(record) as T
  if (isPaintLike(record)) return hydratePaint(record) as T
  if (isStrokeLike(record)) return hydrateStroke(record) as T
  if (isRecord(record.nodes)) {
    hydrateNodeMap(record.nodes as RecordValue)
    if (Array.isArray(record.pages) || typeof record.schemaVersion === 'number') hydrateDocumentExtras(record)
    return value
  }
  if (isRecord(record.document)) {
    record.document = hydrateDocumentValue(record.document)
    if (isRecord(record.nodes)) hydrateNodeMap(record.nodes as RecordValue)
    return value
  }
  return value
}

/** Restore all canonical defaults omitted by serializeDocumentJson/Rust serde. */
export function parseDocumentJson<T = any>(source: string): T {
  return hydrateDocumentValue(JSON.parse(source) as T)
}

export function hydrateNodePatches(patches: Record<string, unknown>): void {
  for (const [id, patch] of Object.entries(patches)) patches[id] = hydratePatch(patch) as unknown
}
