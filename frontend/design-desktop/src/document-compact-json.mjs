// Shared wire rules for renderer documents, native codec workers and patches.
// Only typed fields omit defaults. Unknown extension containers stay opaque.
const GRADIENT_KINDS = new Set(['linear', 'radial', 'angular', 'diamond', 'mesh'])
export const isGradientKind = kind => GRADIENT_KINDS.has(kind)
const PAINT_KINDS = new Set(['solid', 'linear', 'radial', 'image', 'angular', 'diamond', 'mesh', 'pattern', 'shader'])
const IDENTITY = [1, 0, 0, 1, 0, 0]
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isObjectValue = value => value !== null && typeof value === 'object'
export const isNodeLike = value => isRecord(value) && typeof value.kind === 'string' && typeof value.id === 'string' &&
  typeof value.width === 'number' && typeof value.height === 'number'
export const isPaintLike = value => isRecord(value) && typeof value.kind === 'string' && PAINT_KINDS.has(value.kind) && typeof value.color === 'string'
export const isStrokeLike = value => isRecord(value) && isPaintLike(value.paint) && typeof value.width === 'number' &&
  !('kind' in value) && !('children' in value)
const isIdentityTransform = value => Array.isArray(value) && value.length === 6 && value.every((v, i) => v === IDENTITY[i])
const isZeroRadii = value => Array.isArray(value) && value.length === 4 && value.every(v => v === 0)
export const isPlaceholderStops = (paint, value) => {
  if (GRADIENT_KINDS.has(paint.kind) || !Array.isArray(value) || value.length !== 2) return false
  const first = value[0], second = value[1]
  return isRecord(first) && isRecord(second) &&
    Object.keys(first).length === 2 && Object.keys(second).length === 2 &&
    first.offset === 0 && first.color === paint.color &&
    second.offset === 1 && second.color === '#f5b8dc'
}
const isPlainEmptyObject = value => isRecord(value) && Object.keys(value).length === 0

function assertPlainHolderValue(holder, key) {
  const original = holder && typeof holder === 'object' ? holder[key] : undefined
  if (original === null || typeof original !== 'object') return
  if (typeof original.toJSON === 'function') throw new TypeError('Invalid plain document JSON')
  if (Array.isArray(original)) {
    if (Object.getPrototypeOf(original) !== Array.prototype) throw new TypeError('Invalid plain document JSON')
    return
  }
  const prototype = Object.getPrototypeOf(original)
  if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Invalid plain document JSON')
}

function rootCompactMode(value) {
  if (isNodeLike(value)) return 'node'
  if (isRecord(value)) {
    if (isRecord(value.nodes)) {
      if (Array.isArray(value.pages) || typeof value.schemaVersion === 'number') return 'document'
      if (isRecord(value.fields)) return 'patch'
    }
  }
  return 'raw'
}

function compactChildMode(mode, key, value, holder) {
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
      return isNodeLike(value) ? 'patchNode' : 'raw'
    case 'patchNode':
    case 'node':
      if (key === 'fills' || key === 'strokes') {
        if (!Array.isArray(value)) return 'raw'
        // Rust makes omitted stops explicitly empty. Boolean results inherit
        // the source paint's editable stops, even while the paint is solid.
        return holder?.booleanOperation ? key === 'fills' ? 'booleanFills' : 'booleanStrokes' : key
      }
      // The node fields in a patch reset old values. Complete paints in
      // replacement arrays can still use the ordinary wire representation.
      if (mode === 'patchNode') return 'raw'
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
      // Preserve explicit default text, layout and constraint overrides.
      // The master may differ and native consumers read these fields directly.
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

function isNodeDefaultOmission(key, value) {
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

function isDefaultOmission(mode, key, value, holder) {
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
      if (key === 'alignSelf' || key === 'justifySelf') return value === null
      if (key === 'columnSpan' || key === 'rowSpan') return value === 1
      return false
    case 'layout':
      if (key === 'padding') return Array.isArray(value) && value.length === 4 && value.every(entry => entry === 16)
      if (key === 'wrap' || key === 'fillRows') return value === false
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
      if (key === 'letterSpacing') return value === 0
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
    case 'textSourceLayoutEntry':
      return false
    default:
      return false
  }
}

// Host admission always verifies plain data, including toJSON and prototype
// checks. A second caller argument must never weaken these checks.
export function serializeDocumentJson(value, validateSize) {
  return encode(value, assertPlainHolderValue, undefined, undefined, false, validateSize)
}

export function serializeEditorDocument(value, validateSize) {
  return encode(value, undefined, undefined, undefined, false, validateSize)
}

// Editor-only entry for immutable, keyed pages. Keep the exact same
// nested omission rules as whole-document serialization. Host validation
// continues to use serializeDocumentJson above with no caller options.
export function serializeEditorPart(value, nodes, fig) {
  return encode(value, undefined, nodes ? 'nodes' : 'document', fig)
}

// Rust resolves components and returns authored paints. Its Vec default for
// missing stops is [], which is distinct from the editor's two editable stops.
export function serializeLayoutDocument(value) {
  return encode(value, undefined, undefined, undefined, true)
}

function encode(value, validate, initialMode, fig, layout = false, validateSize) {
  // Only the first call is the synthetic root. Raw metadata may also use an empty key.
  // Pasted FIG text boxes can live in a document without FIG provenance.
  const figSource = fig ?? (value?.designSystem?.sketchContainers?.figDocument?.source === 'figma')
  const options = { validate, figSource, layout }
  const rootHolder = { '': value }
  validate?.(rootHolder, '')
  let rootValue = value
  if (rootValue !== null && (typeof rootValue === 'object' || typeof rootValue === 'function' || typeof rootValue === 'bigint')) {
    const toJSON = rootValue.toJSON
    if (typeof toJSON === 'function') rootValue = toJSON.call(rootValue, '')
  }
  const mode = initialMode ?? rootCompactMode(rootValue)
  const projected = projectValue(rootValue, mode, options, new Set())
  // Check the compact projection. Valid documents may omit large default
  // fields, but an out-of-budget projection must never reach V8 stringify.
  validateSize?.(projected)
  const json = JSON.stringify(projected)
  if (typeof json !== 'string') throw new TypeError('Design document cannot be serialized as JSON')
  return json
}

function toJsonValue(value, key) {
  if (value !== null && (typeof value === 'object' || typeof value === 'function' || typeof value === 'bigint')) {
    const toJSON = value.toJSON
    if (typeof toJSON === 'function') return toJSON.call(value, key)
  }
  return value
}

function validateRawSubtree(value, validate, ancestors) {
  if (!validate || value === null || typeof value !== 'object') return
  if (ancestors.has(value)) throw new TypeError('Converting circular structure to JSON')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const key = String(i)
        validate(value, key)
        validateRawSubtree(value[i], validate, ancestors)
      }
    } else {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue
        validate(value, key)
        validateRawSubtree(value[key], validate, ancestors)
      }
    }
  } finally {
    ancestors.delete(value)
  }
}

function defineProjectedKey(target, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true })
  } else {
    target[key] = value
  }
}

function projectChild(holder, key, parentMode, options, ancestors) {
  options.validate?.(holder, key)
  const value = toJsonValue(holder[key], key)
  if (parentMode === 'raw') {
    validateRawSubtree(value, options.validate, ancestors)
    return value
  }
  if (options.layout && key === 'stops' && parentMode === 'paint') {
    validateRawSubtree(value, options.validate, ancestors)
    return value
  }
  if (isDefaultOmission(parentMode, key, value, holder)) {
    validateRawSubtree(value, options.validate, ancestors)
    return undefined
  }
  const childMode = compactChildMode(parentMode, key, value, holder)
  return projectValue(value, childMode, options, ancestors)
}

function projectValue(value, mode, options, ancestors) {
  if (value === null || typeof value !== 'object') return value
  if (mode === 'raw') {
    validateRawSubtree(value, options.validate, ancestors)
    return value
  }
  if (ancestors.has(value)) throw new TypeError('Converting circular structure to JSON')
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length)
      for (let i = 0; i < value.length; i++) {
        out[i] = projectChild(value, String(i), mode, options, ancestors)
      }
      return out
    }
    const out = {}
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue
      const projected = projectChild(value, key, mode, options, ancestors)
      if (projected !== undefined) defineProjectedKey(out, key, projected)
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}
