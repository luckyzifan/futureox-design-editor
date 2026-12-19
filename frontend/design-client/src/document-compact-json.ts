/** Compact authored-document JSON shared with the desktop codec and kernel.
 *
 * The in-memory DesignDocument keeps every required default field explicit so
 * editing code stays simple. The wire/disk form omits only fields whose value
 * equals the model/kernel default (or an inert gradient-stop placeholder).
 * Both the TypeScript and Rust readers restore the same defaults, so
 * validation, capacity accounting and exact authored fidelity are unchanged.
 */
const GRADIENT_KINDS = new Set(['linear', 'radial', 'angular', 'diamond', 'mesh'])
const PAINT_KINDS = new Set(['solid', 'linear', 'radial', 'image', 'angular', 'diamond', 'mesh', 'pattern'])
const IDENTITY = [1, 0, 0, 1, 0, 0] as const

type RecordValue = Record<string, any>

function isRecord(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isNodeLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.kind === 'string' && typeof v.id === 'string' &&
    typeof v.width === 'number' && typeof v.height === 'number'
}
function isPaintLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.kind === 'string' && PAINT_KINDS.has(v.kind) && typeof v.color === 'string'
}
function isStrokeLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && isPaintLike(v.paint) && typeof v.width === 'number' && !('kind' in v) && !('children' in v)
}
function isSizingLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.width === 'string' && typeof v.height === 'string' &&
    typeof v.minWidth === 'number' && typeof v.minHeight === 'number' &&
    typeof v.maxWidth === 'number' && typeof v.maxHeight === 'number' &&
    typeof v.columnSpan === 'number' && typeof v.rowSpan === 'number' && !('kind' in v)
}
function isLayoutLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.mode === 'string' && typeof v.gap === 'number' &&
    typeof v.lineGap === 'number' && Array.isArray(v.padding) && typeof v.wrap === 'boolean' &&
    typeof v.justify === 'string' && typeof v.align === 'string' &&
    typeof v.columns === 'number' && typeof v.fillRows === 'boolean' && !('kind' in v)
}
function isConstraintsLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.horizontal === 'string' && typeof v.vertical === 'string' &&
    !('kind' in v) && !('paint' in v) && !('children' in v)
}
function isTextStyleLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.fontId === 'string' && Array.isArray(v.fallbacks) &&
    typeof v.weight === 'number' && typeof v.lineHeight === 'number' &&
    typeof v.letterSpacing === 'number' && typeof v.wrap === 'boolean' &&
    typeof v.align === 'string' && typeof v.direction === 'string'
}
function isInstanceLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && typeof v.componentId === 'string' && 'overrides' in v && 'propertyValues' in v
}
function isComponentLike(value: unknown): boolean {
  const v = value as RecordValue
  return isRecord(v) && 'variants' in v && 'properties' in v && !('componentId' in v) && !('kind' in v)
}
function isIdentityTransform(value: unknown): boolean {
  return Array.isArray(value) && value.length === 6 && value.every((v, i) => v === IDENTITY[i])
}
function isZeroRadii(value: unknown): boolean {
  return Array.isArray(value) && value.length === 4 && value.every(v => v === 0)
}
function isPlaceholderStops(paint: RecordValue, value: unknown): boolean {
  if (GRADIENT_KINDS.has(paint.kind) || !Array.isArray(value) || value.length !== 2) return false
  const first = value[0], second = value[1]
  return isRecord(first) && isRecord(second) &&
    Object.keys(first as RecordValue).length === 2 && Object.keys(second as RecordValue).length === 2 &&
    (first as RecordValue).offset === 0 && (first as RecordValue).color === paint.color &&
    (second as RecordValue).offset === 1 && (second as RecordValue).color === '#f5b8dc'
}

type CompactMode =
  | 'raw' | 'document' | 'nodes' | 'node' | 'patch' | 'patchNodes'
  | 'fills' | 'strokes' | 'paint' | 'stroke'
  | 'booleanFills' | 'booleanStrokes' | 'booleanPaint' | 'booleanStroke'
  | 'sizing' | 'layout' | 'constraints' | 'textStyle'
  | 'instance' | 'component' | 'overrides' | 'overrideFields' | 'designSystem' | 'styles' | 'style' | 'sharedTextStyle'
  | 'sketchContainers' | 'textSourceLayouts' | 'textSourceLayoutEntry' | 'layoutInstances' | 'textLayoutSignature'
  | 'fontSources' | 'fontSource' | 'nodeMetadata' | 'nodeMetadataEntry'

const isObjectValue = (value: unknown): value is object => value !== null && typeof value === 'object'
const isPlainEmptyObject = (value: unknown): boolean =>
  isRecord(value) && Object.keys(value as RecordValue).length === 0

function rootCompactMode(value: unknown): CompactMode {
  if (isNodeLike(value)) return 'node'
  if (isRecord(value)) {
    const record = value as RecordValue
    if (isRecord(record.nodes)) {
      if (Array.isArray(record.pages) || typeof record.schemaVersion === 'number') return 'document'
      if (isRecord(record.fields)) return 'patch'
    }
  }
  return 'raw'
}

function compactChildMode(mode: CompactMode, key: string, value: unknown, holder: RecordValue | undefined): CompactMode {
  switch (mode) {
    case 'document':
      if (key === 'nodes' && isRecord(value)) return 'nodes'
      if (key === 'designSystem' && isRecord(value)) return 'designSystem'
      return 'raw'
    case 'nodes':
      return isNodeLike(value) ? 'node' : 'raw'
    case 'patch':
      return key === 'nodes' && isRecord(value) ? 'patchNodes' : 'raw'
    case 'patchNodes':
      return isNodeLike(value) ? 'node' : 'raw'
    case 'node':
      if (key === 'fills' || key === 'strokes') {
        if (!Array.isArray(value)) return 'raw'
        // Rust makes omitted stops explicitly empty. Boolean results inherit
        // the source paint's editable stops, even while the paint is solid.
        return holder?.booleanOperation ? key === 'fills' ? 'booleanFills' : 'booleanStrokes' : key
      }
      if (key === 'textStyle') return isRecord(value) ? 'textStyle' : 'raw'
      if (key === 'layout') return isRecord(value) ? 'layout' : 'raw'
      if (key === 'sizing') return isRecord(value) ? 'sizing' : 'raw'
      if (key === 'constraints') return isRecord(value) ? 'constraints' : 'raw'
      if (key === 'instance') return isRecord(value) ? 'instance' : 'raw'
      if (key === 'component') return isRecord(value) ? 'component' : 'raw'
      return 'raw'
    case 'instance':
      return key === 'overrides' && isRecord(value) ? 'overrides' : 'raw'
    case 'overrides':
      return isRecord(value) ? 'overrideFields' : 'raw'
    case 'overrideFields':
      if (key === 'fills' || key === 'strokes') return Array.isArray(value) ? key : 'raw'
      if (key === 'layout') return isRecord(value) ? 'layout' : 'raw'
      if (key === 'textStyle') return isRecord(value) ? 'textStyle' : 'raw'
      if (key === 'constraints') return isRecord(value) ? 'constraints' : 'raw'
      return 'raw'
    case 'fills':
    case 'booleanFills':
      return isPaintLike(value) ? mode === 'fills' ? 'paint' : 'booleanPaint' : 'raw'
    case 'strokes':
    case 'booleanStrokes':
      return isStrokeLike(value) ? mode === 'strokes' ? 'stroke' : 'booleanStroke' : 'raw'
    case 'stroke':
    case 'booleanStroke':
      return key === 'paint' && isRecord(value) ? mode === 'stroke' ? 'paint' : 'booleanPaint' : 'raw'
    case 'designSystem':
      if (key === 'styles' && isRecord(value)) return 'styles'
      if (key === 'sketchContainers' && isRecord(value)) return 'sketchContainers'
      if (key === 'fontSources' && isRecord(value)) return 'fontSources'
      return 'raw'
    case 'fontSources':
      return isRecord(value) ? 'fontSource' : 'raw'
    case 'sketchContainers':
      if (key === 'textSourceLayouts' && isRecord(value)) return 'textSourceLayouts'
      if (key === 'nodeMetadata' && isRecord(value)) return 'nodeMetadata'
      return 'raw'
    case 'nodeMetadata':
      return isRecord(value) ? 'nodeMetadataEntry' : 'raw'
    case 'textSourceLayouts':
      return isRecord(value) ? 'textSourceLayoutEntry' : 'raw'
    case 'textSourceLayoutEntry':
      if (key === 'signature' && isRecord(value)) return 'textLayoutSignature'
      if (key === 'base' && isRecord(value)) return 'textSourceLayoutEntry'
      if (key === 'instances' && isRecord(value)) return 'layoutInstances'
      return 'raw'
    case 'layoutInstances':
      return isRecord(value) ? 'textSourceLayoutEntry' : 'raw'
    case 'textLayoutSignature':
      if (key === 'textStyle' && isRecord(value)) return 'textStyle'
      if (key === 'sizing' && isRecord(value)) return 'sizing'
      return 'raw'
    case 'styles':
      return isRecord(value) ? 'style' : 'raw'
    case 'style':
      // Shared text-style `value` keeps presence-sensitive fields (`align`,
      // `direction`, `writingMode`, ...) explicit because resolve_node uses
      // their presence to decide whether a layer-local field overrides the
      // style. Only inert defaults and typed strokes compact here.
      if (key === 'value') {
        if (holder?.kind === 'paint' && Array.isArray(value)) return 'fills'
        if (holder?.kind === 'text' && isRecord(value)) return 'sharedTextStyle'
      }
      if (key === 'strokes' && Array.isArray(value)) return 'strokes'
      return 'raw'
    default:
      return 'raw'
  }
}

function isNodeDefaultOmission(key: string, value: unknown): boolean {
  if (key === 'opacity') return value === 1
  if (key === 'visible') return value === true
  if (key === 'blend') return value === 'normal'
  if (key === 'locked' || key === 'clip' || key === 'mask') return value === false
  if (key === 'smoothing') return value === 0
  if (key === 'innerRadius') return value === 0.45
  if (key === 'fontSize') return value === 28
  if (key === 'text') return value === ''
  if (key === 'transform') return isIdentityTransform(value)
  if (key === 'radii') return isZeroRadii(value)
  if (key === 'fills' || key === 'strokes' || key === 'effects' || key === 'children')
    return Array.isArray(value) && value.length === 0
  return false
}

function isDefaultOmission(mode: CompactMode, key: string, value: unknown, holder?: RecordValue): boolean {
  switch (mode) {
    case 'node':
      return isNodeDefaultOmission(key, value)
    case 'paint':
    case 'booleanPaint':
      if (key === 'opacity') return value === 1
      if (key === 'visible') return value === true
      if (key === 'stops') return mode === 'paint' && !!holder && isPlaceholderStops(holder, value)
      if (key === 'fit') return value === 'cover'
      if (key === 'blend') return value === 'normal'
      return false
    case 'stroke':
    case 'booleanStroke':
      if (key === 'align') return value === 'center'
      if (key === 'cap' || key === 'join') return value === 'round'
      if (key === 'dash') return value === ''
      if (key === 'visible') return value === true
      return false
    case 'sizing':
      if (key === 'width' || key === 'height') return value === 'fixed'
      if (key === 'minWidth' || key === 'minHeight') return value === 0.01
      if (key === 'maxWidth' || key === 'maxHeight') return value === 1e7
      if (key === 'absolute') return value === false
      if (key === 'alignSelf') return value === null
      if (key === 'columnSpan' || key === 'rowSpan') return value === 1
      return false
    case 'layout':
      if (key === 'padding') return Array.isArray(value) && value.length === 4 && value.every(entry => entry === 16)
      if (key === 'wrap' || key === 'fillRows' || key === 'reverseFlow' || key === 'bordersAffectLayout') return value === false
      if (key === 'justify' || key === 'align') return value === 'start'
      if (key === 'columns') return value === 3
      return false
    case 'constraints':
      return (key === 'horizontal' || key === 'vertical') && value === 'start'
    case 'textStyle':
      if (key === 'fontId') return value === 'default'
      if (key === 'fallbacks') return Array.isArray(value) && value.length === 0
      if (key === 'weight') return value === 400
      if (key === 'lineHeight') return value === 1.35
      if (key === 'letterSpacing' || key === 'paragraphSpacing' || key === 'paragraphIndent') return value === 0
      if (key === 'wrap') return value === false
      if (key === 'align') return value === 'start'
      if (key === 'direction') return value === 'auto'
      return false
    case 'sharedTextStyle':
      if (key === 'fontId') return value === 'default'
      if (key === 'fallbacks') return Array.isArray(value) && value.length === 0
      if (key === 'weight') return value === 400
      if (key === 'lineHeight') return value === 1.35
      if (key === 'letterSpacing') return value === 0
      if (key === 'wrap') return value === false
      return false
    case 'instance':
      return (key === 'overrides' || key === 'propertyValues') && isPlainEmptyObject(value)
    case 'component':
      return (key === 'variants' || key === 'properties') && isPlainEmptyObject(value)
    case 'textLayoutSignature':
      return key === 'textRuns' && Array.isArray(value) && value.length === 0
    case 'fontSource':
      return key === 'runs' && isPlainEmptyObject(value)
    case 'nodeMetadataEntry':
      return key === 'format' && value === 'fig'
    case 'textSourceLayoutEntry':
      return key === 'format' && value === 'fig' && !!holder && 'signature' in holder
    default:
      return false
  }
}

export function serializeDocumentJson(value: unknown): string {
  const modes = new WeakMap<object, CompactMode>()
  const setMode = (candidate: unknown, mode: CompactMode) => {
    if (isObjectValue(candidate)) modes.set(candidate, mode)
  }
  // Only the first call is the synthetic root. Raw metadata may also use an empty key.
  // Pasted FIG text boxes can live in a document without FIG provenance.
  const figSource = (value as RecordValue | null)?.designSystem?.sketchContainers?.figDocument?.source === 'figma'
  let atRoot = true
  const replacer = function(this: unknown, key: string, fieldValue: unknown): unknown {
    if (atRoot) {
      atRoot = false
      setMode(fieldValue, rootCompactMode(fieldValue))
      return fieldValue
    }
    const holder = isObjectValue(this) ? this as RecordValue : undefined
    const mode = holder ? modes.get(holder) ?? 'raw' : 'raw'
    if (mode === 'raw') {
      setMode(fieldValue, 'raw')
      return fieldValue
    }
    if ((key !== 'format' || figSource) && isDefaultOmission(mode, key, fieldValue, holder)) return undefined
    const childMode = compactChildMode(mode, key, fieldValue, holder)
    setMode(fieldValue, childMode)
    return fieldValue
  }
  const json = JSON.stringify(value, replacer)
  if (typeof json !== 'string') throw new TypeError('Design document cannot be serialized as JSON')
  return json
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
  if ((!hadStops || placeholderStops) && !GRADIENT_KINDS.has(source.kind))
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
