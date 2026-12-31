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

import { assertDocumentBytes, utf8Bytes } from './document-capacity'
import { projectionPages } from './immutable-document'
import type { DesignDocument, DesignNode, Paint } from './model'

type RecordValue = Record<string, any>

// A full scan of a large document must not evict the next pages it will read.
// Evict in access order, but limit turnover per scan. The eviction list owns
// neither the page nor its text, so closed documents remain collectible.
const pageBudget = 8 * 1024 * 1024
const scanTurnover = pageBudget / 16
type Slot = { owner: WeakRef<object>; charge: number }
const recency = new Set<Slot>()
const encodedPages = new WeakMap<object, { fig: boolean; text: string; slot: Slot }>()
let pageBytes = 0

function evict(slot: Slot) {
  recency.delete(slot)
  pageBytes -= slot.charge
  const owner = slot.owner.deref()
  if (owner) encodedPages.delete(owner)
}

export function serializeDocumentJson(value: unknown, validateSize?: (projected: unknown) => void): string {
  const projection = projectionPages(value)
  if (!projection) return serializeEditorDocument(value, validateSize)
  const { doc } = projection
  let turnover = scanTurnover
  let totalBytes = 2 // outer '{}'
  const checkBudget = (extraBytes: number) => {
    totalBytes += extraBytes
    if (validateSize) assertDocumentBytes(totalBytes)
  }
  const source = doc.designSystem?.sketchContainers?.figDocument
  const fig = !!source && typeof source==='object' && 'source' in source && source.source==='figma'
  const parts: string[] = []
  let fields: Record<string, unknown> = Object.create(null)
  const flush = () => {
    const body = serializeEditorPart(fields,false,fig).slice(1,-1)
    if (body) {
      checkBudget(utf8Bytes(body) + (parts.length ? 1 : 0))
      parts.push(body)
    }
    fields = Object.create(null)
  }
  for (const key in doc) {
    if (!Object.hasOwn(doc, key)) continue
    if (key !== 'nodes') { fields[key] = (doc as RecordValue)[key]; continue }
    flush()
    const members:string[] = []
    checkBudget('"nodes":{}'.length + (parts.length ? 1 : 0))
    for (const page of projection.pages()) {
      const prior = encodedPages.get(page.token)
      let text: string
      if (prior && prior.fig === fig) {
        text = prior.text
        recency.delete(prior.slot)
        recency.add(prior.slot)
      }
      else {
        text = serializeEditorPart(page.rows(),true,fig).slice(1,-1)
        if (prior) evict(prior.slot)
        const charge = 2 * text.length + 256
        if (pageBytes + charge > pageBudget && charge <= turnover) {
          for (const slot of recency) {
            if (slot.charge > turnover) break
            turnover -= slot.charge
            evict(slot)
            if (pageBytes + charge <= pageBudget) break
          }
        }
        if (pageBytes + charge <= pageBudget && charge <= scanTurnover) {
          const slot = { owner: new WeakRef(page.token), charge }
          recency.add(slot)
          encodedPages.set(page.token, { fig, text, slot })
          pageBytes += charge
        }
      }
      if (text) {
        checkBudget(utf8Bytes(text) + (members.length ? 1 : 0))
        members.push(text)
      }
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

const defaultKeys = new WeakMap<object, string[]>()

/** Put non-default fields first (in authored order) and canonical defaults in
 * constructor/default order, matching compact-parse hydration byte-for-byte. */
function normalizeDefaults(target: RecordValue, defaults: RecordValue, omittable?: Set<string>): RecordValue {
  const result: RecordValue = {}
  for (const key in target) {
    if (!Object.hasOwn(target, key)) continue
    const omitted = omittable ? omittable.has(key) : true
    const value = target[key]
    if (key === '__proto__') {
      // Preserve a JSON data property without changing the prototype.
      Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true })
    } else if (!omitted || !isDefaultField(key, value, defaults)) result[key] = value
  }
  let keys = defaultKeys.get(defaults)
  if (!keys) defaultKeys.set(defaults, keys = Object.keys(defaults))
  for (const key of keys) {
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
  absolute: false, alignSelf: null, justifySelf: null, columnSpan: 1, rowSpan: 1,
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

const INSTANCE_DEFAULTS = { overrides: {}, propertyValues: {} }
const COMPONENT_DEFAULTS = { variants: {}, properties: {} }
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
  return isRecord(instance) ? normalizeDefaults(instance as RecordValue, INSTANCE_DEFAULTS) : instance
}
function hydrateComponent(component: unknown): unknown {
  return isRecord(component) ? normalizeDefaults(component as RecordValue, COMPONENT_DEFAULTS) : component
}
function hydrateOverrideFields(fields: unknown): unknown {
  if (!isRecord(fields)) return fields
  const source = fields as RecordValue
  let record: RecordValue | undefined
  const writable = () => (record ??= { ...source })
  // Keep explicit reset fields in authored order. Older compact documents
  // can still append defaults that were absent on the wire.
  const restore = (raw: unknown, hydrate: (value: unknown) => unknown) =>
    ({ ...raw as RecordValue, ...hydrate(raw) as RecordValue })
  if ('layout' in source && isRecord(source.layout)) writable().layout = restore(source.layout, hydrateLayout)
  if ('constraints' in source && isRecord(source.constraints)) writable().constraints = restore(source.constraints, hydrateConstraints)
  if ('textStyle' in source && isRecord(source.textStyle)) writable().textStyle = restore(source.textStyle, hydrateTextStyle)
  if (Array.isArray(source.fills)) writable().fills = source.fills.map(hydratePaint)
  if (Array.isArray(source.strokes)) writable().strokes = source.strokes.map(hydrateStroke)
  return record ?? source
}
function hydrateNode(node: unknown): unknown {
  if (!isNodeLike(node)) return node
  const source = node as RecordValue
  const result: RecordValue = {}
  for (const key in source) {
    if (!Object.hasOwn(source, key)) continue
    let value = source[key]
    if (key === 'fills') {
      if (Array.isArray(value)) value = value.map(hydratePaint)
    } else if (key === 'strokes') {
      if (Array.isArray(value)) value = value.map(hydrateStroke)
    } else if (key === 'sizing') value = hydrateSizing(value)
    else if (key === 'layout') value = hydrateLayout(value)
    else if (key === 'constraints') value = hydrateConstraints(value)
    else if (key === 'textStyle') value = hydrateTextStyle(value)
    else if (key === 'instance') {
      value = hydrateInstance(value)
      if (isRecord(value) && isRecord((value as RecordValue).overrides)) {
        const overrides = (value as RecordValue).overrides as RecordValue
        for (const path in overrides)
          if (Object.hasOwn(overrides, path)) overrides[path] = hydrateOverrideFields(overrides[path])
      }
    } else if (key === 'component') value = hydrateComponent(value)
    if (key === '__proto__') {
      Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true })
    } else if (!isDefaultField(key, value, NODE_DEFAULTS)) result[key] = value
  }
  let keys = defaultKeys.get(NODE_DEFAULTS)
  if (!keys) defaultKeys.set(NODE_DEFAULTS, keys = Object.keys(NODE_DEFAULTS))
  for (const key of keys) {
    if (Object.hasOwn(result, key)) continue
    const value = Object.hasOwn(source, key) ? source[key] : (NODE_DEFAULTS as RecordValue)[key]
    result[key] = Array.isArray(value) ? value.slice() : value
  }
  return result
}
function hydrateSizingPatch(sizing: unknown): unknown {
  const hydrated = hydrateSizing(sizing)
  if (!isRecord(sizing) || !isRecord(hydrated)) return hydrated
  const source = sizing as RecordValue
  const result = hydrated as RecordValue
  // Rust skips unset alignSelf/justifySelf. Keep a cleared alignment absent
  // instead of turning a patch into an explicit null reset (#6089).
  for (const key of ['alignSelf', 'justifySelf'] as const) {
    if (!Object.hasOwn(source, key) || source[key] == null) delete result[key]
  }
  return result
}
function hydratePatch(patch: unknown): unknown {
  if (!isRecord(patch)) return patch
  const record = { ...(patch as RecordValue) }
  if ('sizing' in record) record.sizing = hydrateSizingPatch(record.sizing)
  if ('layout' in record) record.layout = hydrateLayout(record.layout)
  if ('constraints' in record) record.constraints = hydrateConstraints(record.constraints)
  if ('textStyle' in record) record.textStyle = hydrateTextStyle(record.textStyle)
  if (Array.isArray(record.strokes)) record.strokes = record.strokes.map(hydrateStroke)
  return record
}
function hydrateNodeMap(nodes: RecordValue): void {
  for (const id in nodes) {
    if (!Object.hasOwn(nodes, id)) continue
    const value = nodes[id]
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
        const properties = record.properties as RecordValue
        for (const channel in properties) {
          if (!Object.hasOwn(properties, channel) || (channel !== 'fills' && channel !== 'strokes')) continue
          const rows = properties[channel]
          if (!Array.isArray(rows)) continue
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

function hydrateTextSourceLayoutEntry(entry: RecordValue): void {
  const signature = entry.signature
  if (isRecord(signature)) {
    const record = signature as RecordValue
    if ('textStyle' in record) record.textStyle = hydrateTextStyle(record.textStyle)
    if ('sizing' in record) record.sizing = hydrateSizing(record.sizing)
    if (!('textRuns' in record)) record.textRuns = []
  }
  if (isRecord(entry.base)) hydrateTextSourceLayoutEntry(entry.base as RecordValue)
  if (isRecord(entry.instances)) {
    const instances = entry.instances as RecordValue
    for (const id in instances) {
      if (!Object.hasOwn(instances, id)) continue
      const child = instances[id]
      if (isRecord(child)) hydrateTextSourceLayoutEntry(child as RecordValue)
    }
  }
}

function hydrateDocumentExtras(doc: RecordValue): void {
  const system = doc.designSystem
  if (isRecord(system)) {
    const styles = (system as RecordValue).styles
    if (isRecord(styles)) {
      const styleMap = styles as RecordValue
      for (const styleId in styleMap) {
        if (!Object.hasOwn(styleMap, styleId)) continue
        const rawStyle = styleMap[styleId]
        if (!isRecord(rawStyle)) continue
        const style = rawStyle as RecordValue
        if (style.kind === 'paint' && Array.isArray(style.value)) style.value = style.value.map(hydratePaint)
        else if (style.kind === 'text' && isRecord(style.value)) style.value = hydrateSharedTextStyle(style.value)
        if (Array.isArray(style.strokes)) style.strokes = style.strokes.map(hydrateStroke)
        styleMap[styleId] = style
      }
    }
    const fontSources = (system as RecordValue).fontSources
    if (isRecord(fontSources)) {
      const sourceMap = fontSources as RecordValue
      for (const fontId in sourceMap) {
        if (!Object.hasOwn(sourceMap, fontId)) continue
        const raw = sourceMap[fontId]
        if (!isRecord(raw)) continue
        const source = raw as RecordValue
        if (!('runs' in source)) source.runs = {}
        sourceMap[fontId] = source
      }
    }
    const containers = (system as RecordValue).sketchContainers
    if (isRecord(containers)) {
      const containerRecord = containers as RecordValue
      if (isRecord(containerRecord.textSourceLayouts)) {
        const layouts = containerRecord.textSourceLayouts as RecordValue
        for (const id in layouts) {
          if (!Object.hasOwn(layouts, id)) continue
          const raw = layouts[id]
          if (!isRecord(raw)) continue
          const entry = raw as RecordValue
          hydrateTextSourceLayoutEntry(entry)
          layouts[id] = entry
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
  for (const id in patches) {
    if (Object.hasOwn(patches, id)) patches[id] = hydratePatch(patches[id]) as unknown
  }
}
