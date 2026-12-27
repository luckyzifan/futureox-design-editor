/** Local Figma-shaped design context.
 *
 * get_design_context answers with React + Tailwind. The JSX is derived from
 * the bounded context.get tree and the document's variables and styles.
 * Fields that have no Tailwind equivalent are listed in `unmapped`.
 * Node ids in the JSX are the Figma ids `speakId` returns.
 * Image fills with a resolved download URL become a const and an img.
 * This is local JSX, not output from a Figma cloud code generator.
 */

import { isRecord } from './framing.mjs'

export const DESIGN_CONTEXT_FORMAT = 'react-tailwind'
export const DESIGN_CONTEXT_NODE_LIMIT = 40
const MAX_CONTEXT_NODES = 500
const MAX_CATALOG = 256
const MAX_UNMAPPED = 200
const MAX_VALUE_CHARS = 200
const MAX_CODE_BYTES = 60 * 1024

const STANDARD_BLENDS = new Map([
  ['multiply', 'mix-blend-multiply'], ['screen', 'mix-blend-screen'], ['overlay', 'mix-blend-overlay'],
  ['darken', 'mix-blend-darken'], ['lighten', 'mix-blend-lighten'], ['color-dodge', 'mix-blend-color-dodge'],
  ['color-burn', 'mix-blend-color-burn'], ['hard-light', 'mix-blend-hard-light'], ['soft-light', 'mix-blend-soft-light'],
  ['difference', 'mix-blend-difference'], ['exclusion', 'mix-blend-exclusion'], ['hue', 'mix-blend-hue'],
  ['saturation', 'mix-blend-saturation'], ['color', 'mix-blend-color'], ['luminosity', 'mix-blend-luminosity'],
])

const finite = (value, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
const round = value => Math.round(value * 1000) / 1000
const unit = value => `${round(finite(value))}px`
const percent = value => `${round(Math.max(0, Math.min(1, finite(value, 1))) * 100)}%`
const list = value => Array.isArray(value) ? value : []
const record = value => isRecord(value) ? value : {}

const WS_RE = /\s+/g
const HEX_COLOR_RE = /^#([0-9a-f]{3,8})$/i
const HEX6_COLOR_RE = /^#[0-9a-f]{6}$/i
const FN_COLOR_RE = /^(rgba?|hsla?|color)\(([^()]*)\)$/i
const FN_ARGS_SPLIT_RE = /[\s,/]+/
const COLOR_SPACE_RE = /^[a-z0-9-]+$/i
const NUMERIC_ARG_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i
const RESERVED_NAMES = new Set((
  'Design arguments eval await break case catch class const continue debugger default delete do else enum export ' +
  'extends false finally for function if implements import in instanceof interface let new null package private ' +
  'protected public return static super switch this throw true try typeof var void while with yield'
).split(' '))
const safeAssetName = name => typeof name === 'string' && /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED_NAMES.has(name)
const NAMED_COLOR_RE = /^[a-z]{3,24}$/i
const FRAMEWORK_REACT_RE = /react|javascript|typescript|unknown/i
const STANDARD_TYPES = new Set(['frame', 'group', 'section', 'rectangle', 'ellipse', 'text'])
const RESPONSIVE_SIZING = new Set(['fill', 'hug', 'relative'])
const SELF_ALIGN = new Map([
  ['start', 'start'], ['center', 'center'], ['unsafe-center', 'center'],
  ['end', 'end'], ['unsafe-end', 'end'], ['stretch', 'stretch'], ['baseline', 'baseline'],
])
const JUSTIFY_SELF_ALIGN = new Map([
  ['start', 'start'], ['center', 'center'], ['unsafe-center', 'center'],
  ['end', 'end'], ['unsafe-end', 'end'], ['stretch', 'stretch'],
])
const GRID_JUSTIFY_ITEMS = new Map([
  ['justify-start', 'justify-items-start'],
  ['justify-center', 'justify-items-center'],
  ['justify-end', 'justify-items-end'],
  ['justify-stretch', 'justify-items-stretch'],
])
const STROKE_SIDES = ['top', 'right', 'bottom', 'left']
const STROKE_SIDE_PREFIX = ['border-t', 'border-r', 'border-b', 'border-l']
const INDENTS = Array.from({ length: 32 }, (_, i) => '  '.repeat(i))
const NON_VARIABLE_BINDING_PREFIX_RE = /^(?:sketch|prototype|fig)(?:[A-Z0-9_-]|$)/
const NON_VARIABLE_BINDING_KEYS = new Set([
  'exportGroupContentsOnly',
  'sliceBackgroundColor',
  'sourceWeightAxes',
])

function isNonVariableBindingKey(field) {
  return NON_VARIABLE_BINDING_PREFIX_RE.test(field) || NON_VARIABLE_BINDING_KEYS.has(field)
}

/** Tailwind arbitrary values cannot contain literal spaces. */
const arbitrary = value => value.replace(WS_RE, '_')
const clamp01 = value => Math.max(0, Math.min(1, finite(value, 1)))

function parseCssAlpha(token) {
  if (typeof token !== 'string' || !token) return null
  if (token.endsWith('%')) {
    const pct = Number(token.slice(0, -1))
    return Number.isFinite(pct) ? clamp01(pct / 100) : null
  }
  const num = Number(token)
  return Number.isFinite(num) ? clamp01(num) : null
}

/** Compose an opacity factor into an already-normalized Tailwind-safe CSS color.
 * Returns `{ color, lossy }` so named CSS colors that cannot absorb alpha
 * losslessly trigger an explicit `unmapped` record instead of silent loss. */
function applyAlphaToCssColor(color, factor) {
  const alphaFactor = clamp01(factor)
  if (alphaFactor >= 1 - 1e-6) return { color, lossy: false }
  if (color === 'transparent') return { color, lossy: false }
  const hexMatch = HEX_COLOR_RE.exec(color)
  if (hexMatch) {
    const digits = hexMatch[1].toLowerCase()
    if (digits.length === 6 || digits.length === 8) {
      const r = parseInt(digits.slice(0, 2), 16)
      const g = parseInt(digits.slice(2, 4), 16)
      const b = parseInt(digits.slice(4, 6), 16)
      const baseAlpha = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
      return { color: `rgba(${r},${g},${b},${round(clamp01(baseAlpha * alphaFactor))})`, lossy: false }
    }
  }
  const fnMatch = FN_COLOR_RE.exec(color)
  if (fnMatch) {
    const name = fnMatch[1].toLowerCase()
    const args = fnMatch[2].split(/[\s,_/]+/).filter(Boolean)
    if (name === 'color' && (args.length === 4 || args.length === 5)) {
      const baseAlpha = args.length === 5 ? parseCssAlpha(args[4]) : 1
      if (baseAlpha !== null) {
        return {
          color: `color(${args[0]}_${args[1]}_${args[2]}_${args[3]}_/_${round(clamp01(baseAlpha * alphaFactor))})`,
          lossy: false,
        }
      }
    }
    if ((name === 'rgb' || name === 'rgba' || name === 'hsl' || name === 'hsla') && (args.length === 3 || args.length === 4)) {
      const baseAlpha = args.length === 4 ? parseCssAlpha(args[3]) : 1
      if (baseAlpha !== null) {
        const outFn = name.startsWith('hsl') ? 'hsl' : 'rgb'
        return {
          color: `${outFn}(${args[0]}_${args[1]}_${args[2]}_/_${round(clamp01(baseAlpha * alphaFactor))})`,
          lossy: false,
        }
      }
    }
  }
  return { color, lossy: true }
}

/** Normalize an authored CSS color to a Tailwind-arbitrary-safe literal.
 * Alpha, Display-P3 and rgb()/hsl() forms keep their authored color space so a
 * wide-gamut or semi-transparent paint is never silently collapsed to black or
 * an opaque sRGB approximation. */
function cssColor(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const hexMatch = HEX_COLOR_RE.exec(text)
  if (hexMatch) {
    const digits = hexMatch[1].toLowerCase()
    if (digits.length !== 3 && digits.length !== 4 && digits.length !== 6 && digits.length !== 8) return null
    if (digits.length <= 4) {
      let full = '#'
      for (let i = 0; i < digits.length; i++) full += digits[i] + digits[i]
      return full
    }
    return `#${digits}`
  }
  const fnMatch = FN_COLOR_RE.exec(text)
  if (fnMatch) {
    const name = fnMatch[1].toLowerCase()
    const args = fnMatch[2].split(FN_ARGS_SPLIT_RE).filter(Boolean)
    if (name === 'color' && (args.length === 4 || args.length === 5) && COLOR_SPACE_RE.test(args[0]) &&
        args.slice(1).every(arg => NUMERIC_ARG_RE.test(arg))) return arbitrary(text)
    if (name !== 'color' && args.length >= 3 && args.length <= 4 && args.every(arg => NUMERIC_ARG_RE.test(arg))) return arbitrary(text)
    return null
  }
  if (NAMED_COLOR_RE.test(text)) return text.toLowerCase()
  return null
}

function boundedValue(value) {
  if (value === undefined) return undefined
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}…` : text
  } catch { return '[unserializable]' }
}

function normalizePaint(paint) {
  if (!isRecord(paint)) return null
  return {
    kind: typeof paint.kind === 'string' ? paint.kind : 'unknown',
    color: cssColor(paint.color),
    opacity: Number.isFinite(paint.opacity) ? paint.opacity : 1,
    visible: paint.visible !== false,
    angle: Number.isFinite(paint.angle) ? paint.angle : 0,
    stops: list(paint.stops).slice(0, 32).map(stop => ({
      offset: finite(stop?.offset),
      color: cssColor(stop?.color),
      opacity: Number.isFinite(stop?.opacity) ? stop.opacity : 1,
    })),
    ...(typeof paint.assetId === 'string' ? { assetId: paint.assetId } : {}),
    ...(typeof paint.id === 'string' ? { paintId: paint.id } : {}),
  }
}

function normalizeStrokeSideWeights(stroke, width, fallbackWeights) {
  if (Array.isArray(stroke.sideWeights) && stroke.sideWeights.length === 4) {
    return stroke.sideWeights.map(value => Math.max(0, finite(value)))
  }
  const hasSides = isRecord(stroke.sides)
  const hasWeightMap = isRecord(stroke.sideWeights)
  if (hasSides || hasWeightMap) {
    const sides = hasSides ? stroke.sides : {}
    const weights = hasWeightMap ? stroke.sideWeights : {}
    return STROKE_SIDES.map(dir => {
      if (hasSides && sides[dir] === false) return 0
      if (hasWeightMap && typeof weights[dir] === 'number' && Number.isFinite(weights[dir])) {
        return Math.max(0, weights[dir])
      }
      if (hasSides && sides[dir] === true) return Math.max(0, width)
      return 0
    })
  }
  if (typeof stroke.strokeSide === 'string') {
    const index = STROKE_SIDES.indexOf(stroke.strokeSide)
    if (index >= 0) return STROKE_SIDES.map((_, i) => (i === index ? Math.max(0, width) : 0))
  }
  if (Array.isArray(fallbackWeights) && fallbackWeights.length === 4) {
    return fallbackWeights.map(value => Math.max(0, finite(value)))
  }
  return null
}

function normalizeStrokeDash(raw) {
  if (Array.isArray(raw)) {
    const nums = raw.slice(0, 64).filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    return nums.some(v => v > 0) ? nums : null
  }
  if (typeof raw === 'string') {
    const parts = raw.trim().split(/[\s,]+/).filter(Boolean).slice(0, 64).map(Number)
    if (parts.length && parts.every(v => Number.isFinite(v) && v >= 0) && parts.some(v => v > 0)) {
      return parts
    }
  }
  return null
}

function normalizeStroke(stroke, fallbackWeights) {
  if (!isRecord(stroke)) return null
  const width = finite(stroke.width)
  const sideWeights = normalizeStrokeSideWeights(stroke, width, fallbackWeights)
  const dash = normalizeStrokeDash(stroke.dash)
  return {
    width,
    align: typeof stroke.align === 'string' ? stroke.align : 'center',
    visible: stroke.visible !== false,
    paint: normalizePaint(stroke.paint),
    ...(sideWeights ? { sideWeights } : {}),
    ...(dash ? { dash } : {}),
  }
}

function normalizeEffect(effect) {
  if (!isRecord(effect)) return null
  return {
    kind: typeof effect.kind === 'string' ? effect.kind : 'unknown',
    visible: effect.visible !== false,
    radius: finite(effect.radius), x: finite(effect.x), y: finite(effect.y), spread: finite(effect.spread),
    color: cssColor(effect.color), opacity: Number.isFinite(effect.opacity) ? effect.opacity : 1,
    amount: finite(effect.amount),
  }
}

function normalizeGridTrack(track) {
  if (!isRecord(track)) return { invalid: true, raw: track }
  const mode = typeof track.mode === 'string' ? track.mode : 'unknown'
  const min = track.min === undefined ? undefined
    : typeof track.min === 'number' && Number.isFinite(track.min) && track.min >= 0 ? track.min : NaN
  const max = track.max === undefined ? undefined
    : typeof track.max === 'number' && Number.isFinite(track.max) && track.max >= 0 ? track.max : NaN
  if (Number.isNaN(min) || Number.isNaN(max) || (min !== undefined && max !== undefined && min > max)) {
    return { invalid: true, raw: track }
  }
  if (mode === 'hug') {
    return { mode: 'hug', ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
  }
  if (mode === 'fixed') {
    const value = typeof track.value === 'number' && Number.isFinite(track.value) && track.value >= 0 ? track.value : NaN
    if (Number.isNaN(value)) return { invalid: true, raw: track }
    return { mode: 'fixed', value, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
  }
  if (mode === 'flex') {
    const value = typeof track.value === 'number' && Number.isFinite(track.value) && track.value > 0 ? track.value : NaN
    if (Number.isNaN(value)) return { invalid: true, raw: track }
    return { mode: 'flex', value, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
  }
  return { invalid: true, raw: track }
}

function normalizeGridTracks(raw) {
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) return raw.slice(0, 64).map(normalizeGridTrack)
  return [{ invalid: true, raw }]
}

function formatGridTrack(track) {
  if (!track || track.invalid) return null
  if (track.min !== undefined || track.max !== undefined) {
    if (track.mode === 'flex') {
      const min = track.min === undefined ? '0px' : unit(track.min)
      return `minmax(${min},${round(track.value)}fr)`
    }
    if (track.mode === 'hug') {
      const min = track.min === undefined ? 'auto' : unit(track.min)
      const max = track.max === undefined ? 'auto' : unit(track.max)
      return `minmax(${min},${max})`
    }
    if (track.mode === 'fixed') {
      const lo = track.min ?? Math.min(track.value, track.max)
      const hi = track.max ?? Math.max(track.value, track.min)
      return lo === hi ? unit(lo) : `minmax(${unit(lo)},${unit(hi)})`
    }
    return null
  }
  if (track.mode === 'hug') return 'auto'
  if (track.mode === 'flex') return `${round(track.value)}fr`
  if (track.mode === 'fixed') return unit(track.value)
  return null
}

function normalizeLayout(layout) {
  const source = record(layout)
  const mode = ['horizontal', 'vertical', 'grid'].includes(source.mode) ? source.mode : 'none'
  const gridColumns = normalizeGridTracks(source.gridColumns)
  const gridRows = normalizeGridTracks(source.gridRows)
  return {
    mode,
    gap: finite(source.gap), lineGap: finite(source.lineGap),
    padding: list(source.padding).slice(0, 4).map(value => finite(value)),
    wrap: source.wrap === true, reverseFlow: source.reverseFlow === true,
    justify: typeof source.justify === 'string' ? source.justify : 'start',
    align: typeof source.align === 'string' ? source.align : 'start',
    columns: Math.max(0, Math.floor(finite(source.columns))),
    ...(gridColumns !== undefined ? { gridColumns } : {}),
    ...(gridRows !== undefined ? { gridRows } : {}),
    ...(typeof source.alignContent === 'string' && source.alignContent ? { alignContent: source.alignContent } : {}),
    ...(typeof source.sketchWrapAlignment === 'string' && source.sketchWrapAlignment ? { sketchWrapAlignment: source.sketchWrapAlignment } : {}),
    ...(source.stackingOrder !== undefined ? { stackingOrder: source.stackingOrder } : {}),
    ...(source.bordersAffectLayout !== undefined ? { bordersAffectLayout: source.bordersAffectLayout } : {}),
  }
}

function normalizeText(text) {
  if (!isRecord(text)) return null
  const style = record(text.style)
  return {
    content: typeof text.content === 'string' ? text.content : '',
    characters: Math.max(0, Math.floor(finite(text.characters))),
    truncated: text.truncated === true,
    fontSize: finite(text.fontSize),
    style: {
      fontId: typeof style.fontId === 'string' ? style.fontId : undefined,
      weight: finite(style.weight), lineHeight: finite(style.lineHeight),
      lineHeightPixels: Number.isFinite(style.lineHeightPixels) ? style.lineHeightPixels : undefined,
      letterSpacing: finite(style.letterSpacing),
      italic: style.italic === true ? true : undefined,
      decoration: typeof style.decoration === 'string' ? style.decoration : undefined,
      underline: style.underline === true ? true : undefined,
      strikethrough: style.strikethrough === true ? true : undefined,
      paragraphSpacing: typeof style.paragraphSpacing === 'number' && Number.isFinite(style.paragraphSpacing) && style.paragraphSpacing > 0
        ? style.paragraphSpacing
        : undefined,
      align: typeof style.align === 'string' ? style.align : undefined,
      textCase: typeof style.textCase === 'string' ? style.textCase : undefined,
      wrap: typeof style.wrap === 'boolean' ? style.wrap : undefined,
      direction: typeof style.direction === 'string' ? style.direction : undefined,
      verticalAlign: typeof style.verticalAlign === 'string' ? style.verticalAlign : undefined,
    },
    runs: list(text.runs).length,
  }
}

function normalizeNode(entry, speak) {
  const geometry = record(entry.geometry)
  const transform = list(geometry.transform).length === 6 ? geometry.transform.map(value => finite(value, 0)) : [1, 0, 0, 1, 0, 0]
  const shape = record(entry.shape)
  const rawTokens = record(entry.tokens)
  const mergedVariableModes = {
    ...record(entry.variableModes),
    ...record(rawTokens.variableModes),
  }
  const tokens = Object.keys(mergedVariableModes).length
    ? { ...rawTokens, variableModes: mergedVariableModes }
    : rawTokens
  return {
    id: speak(entry.id),
    name: typeof entry.name === 'string' ? entry.name : '',
    type: typeof entry.kind === 'string' ? entry.kind : 'node',
    parentId: typeof entry.parentId === 'string' ? speak(entry.parentId) : null,
    rect: {
      x: round(transform[4]), y: round(transform[5]),
      width: round(finite(geometry.width, finite(entry.width))), height: round(finite(geometry.height, finite(entry.height))),
    },
    transform,
    visible: entry.visible !== false,
    opacity: Number.isFinite(entry.opacity) ? entry.opacity : 1,
    blend: typeof entry.blend === 'string' ? entry.blend : 'normal',
    layout: normalizeLayout(entry.layout),
    fills: list(entry.fills).slice(0, 16).map(normalizePaint).filter(Boolean),
    strokes: list(entry.strokes).slice(0, 16).map(stroke => normalizeStroke(stroke, entry.strokeWeights)).filter(Boolean),
    effects: list(entry.effects).slice(0, 16).map(normalizeEffect).filter(Boolean),
    radii: list(shape.radii).slice(0, 4).map(value => finite(value)),
    clip: shape.clip === true,
    mask: shape.mask === true,
    maskType: typeof shape.maskType === 'string' ? shape.maskType : undefined,
    booleanOperation: typeof shape.booleanOperation === 'string' ? shape.booleanOperation : undefined,
    text: normalizeText(entry.text),
    sizing: record(entry.sizing),
    constraints: record(entry.constraints),
    components: record(entry.components),
    tokens,
    children: [],
    classes: [],
  }
}

function paddingClasses(padding) {
  if (padding.length !== 4) return []
  const [top, right, bottom, left] = padding
  if (![top, right, bottom, left].every(value => Number.isFinite(value))) return []
  if (top === 0 && right === 0 && bottom === 0 && left === 0) return []
  if (top === right && right === bottom && bottom === left) return [`p-[${unit(top)}]`]
  return [
    ...(top ? [`pt-[${unit(top)}]`] : []), ...(right ? [`pr-[${unit(right)}]`] : []),
    ...(bottom ? [`pb-[${unit(bottom)}]`] : []), ...(left ? [`pl-[${unit(left)}]`] : []),
  ]
}

function justifyClass(value) {
  return {
    start: 'justify-start', center: 'justify-center', end: 'justify-end', stretch: 'justify-stretch',
    'space-between': 'justify-between', 'space-around': 'justify-around', 'space-evenly': 'justify-evenly',
    'unsafe-center': 'justify-center', 'unsafe-end': 'justify-end',
  }[value]
}

function alignClass(value) {
  return {
    start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch',
    'unsafe-center': 'items-center', 'unsafe-end': 'items-end',
  }[value]
}

function alignContentClass(value) {
  return {
    start: 'content-start',
    center: 'content-center',
    'unsafe-center': 'content-center',
    end: 'content-end',
    'unsafe-end': 'content-end',
    'space-between': 'content-between',
    'space-around': 'content-around',
    'space-evenly': 'content-evenly',
    stretch: 'content-stretch',
  }[value]
}

function gapClasses(mode, gap, lineGap) {
  const mainGap = Math.max(0, finite(gap))
  const crossGap = Math.max(0, finite(lineGap))
  if (mainGap === 0 && crossGap === 0) return []
  if (mainGap > 0 && crossGap > 0 && mainGap === crossGap) return [`gap-[${unit(mainGap)}]`]
  const mainAxis = mode === 'vertical' ? 'y' : 'x'
  const crossAxis = mode === 'vertical' ? 'x' : 'y'
  const result = []
  if (mainGap > 0) result.push(`gap-${mainAxis}-[${unit(mainGap)}]`)
  else result.push(`gap-${mainAxis}-0`)
  if (crossGap > 0) result.push(`gap-${crossAxis}-[${unit(crossGap)}]`)
  else result.push(`gap-${crossAxis}-0`)
  return result
}

function paintClasses(kind, paint) {
  if (!paint || paint.visible === false) return { classes: [], unmappedOpacity: false }
  const color = paint.color
  if (paint.kind === 'solid' && color) {
    const alpha = clamp01(paint.opacity)
    if (alpha >= 1 - 1e-6) {
      return { classes: [`${kind}-[${color}]`], unmappedOpacity: false }
    }
    // Tailwind v3 default opacity modifiers only accept 5% steps (0..95) on
    // opaque 6-digit hex colors; non-5% steps must use arbitrary `/[alpha]`,
    // while wide-gamut / already-alpha CSS colors compose alpha directly to
    // avoid illegal double-alpha suffixes like `bg-[#ff000080]/50`.
    if (HEX6_COLOR_RE.test(color)) {
      const pct = round(alpha * 100)
      if (Number.isInteger(pct) && pct >= 0 && pct <= 95 && pct % 5 === 0) {
        return { classes: [`${kind}-[${color}]/${pct}`], unmappedOpacity: false }
      }
      return { classes: [`${kind}-[${color}]/[${round(alpha)}]`], unmappedOpacity: false }
    }
    const composed = applyAlphaToCssColor(color, alpha)
    return { classes: [`${kind}-[${composed.color}]`], unmappedOpacity: composed.lossy }
  }
  if (kind === 'bg' && paint.kind === 'linear' && paint.stops.length >= 2) {
    // CSS gradient angles are measured clockwise from "to top"; authored angles
    // are measured clockwise from "to right", so the two conventions differ by 90°.
    if (paint.stops.some(stop => !stop.color)) return { classes: [], unmappedOpacity: false }
    const paintAlpha = clamp01(paint.opacity)
    let unmappedOpacity = false
    const stops = paint.stops.map(stop => {
      const stopAlpha = clamp01(stop.opacity)
      const composed = applyAlphaToCssColor(stop.color, paintAlpha * stopAlpha)
      if (composed.lossy) unmappedOpacity = true
      return `${composed.color}_${percent(stop.offset)}`
    }).join(',')
    const angle = round(((finite(paint.angle) % 360) + 360 + 90) % 360)
    return { classes: [`bg-[linear-gradient(${angle}deg,${stops})]`], unmappedOpacity }
  }
  return { classes: [], unmappedOpacity: false }
}

function strokeWidthClasses(stroke) {
  const weights = stroke.sideWeights
  if (!weights) return [`border-[${unit(stroke.width)}]`]
  const [top, right, bottom, left] = weights
  if (top === right && right === bottom && bottom === left) {
    return top > 0 ? [`border-[${unit(top)}]`] : []
  }
  const result = []
  for (let i = 0; i < 4; i++) {
    if (weights[i] > 0) result.push(`${STROKE_SIDE_PREFIX[i]}-[${unit(weights[i])}]`)
  }
  return result
}

/** Build the bounded local context. The caller owns the Design API fences and
 * supplies only a successful context.get result plus optional catalogs. */
export function buildLocalDesignContext({ context, variables, styles, options = {} } = {}) {
  if (!isRecord(context) || !Array.isArray(context.nodes)) throw new TypeError('Design context requires a context.get result')
  const speak = typeof options.speakId === 'function' ? options.speakId : id => id
  const assetUrls = isRecord(options.assetUrls) ? options.assetUrls : {}
  const entries = new Map()
  const order = []
  for (const raw of context.nodes.slice(0, MAX_CONTEXT_NODES)) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) continue
    const spoken = speak(raw.id)
    if (entries.has(spoken)) continue
    entries.set(spoken, normalizeNode(raw, speak))
    order.push(spoken)
  }
  const unmapped = []
  let unmappedCount = 0
  const mark = (nodeId, field, reason, value) => {
    unmappedCount += 1
    if (unmapped.length >= MAX_UNMAPPED) return
    const bounded = boundedValue(value)
    unmapped.push({ nodeId, field, reason, ...(bounded === undefined ? {} : { value: bounded }) })
  }

  const childrenOf = new Map()
  const roots = []
  for (const id of order) {
    const node = entries.get(id)
    if (node.parentId && entries.has(node.parentId)) {
      if (!childrenOf.has(node.parentId)) childrenOf.set(node.parentId, [])
      childrenOf.get(node.parentId).push(id)
    } else roots.push(id)
  }
  const requested = new Set(list(context.rootIds).map(id => speak(id)).filter(id => entries.has(id)))
  // Each node has one parent. Validate the whole bounded forest before recursion,
  // including disconnected cycles, and let each selected ancestor own its subtree.
  const reachable = roots.slice()
  const covered = new Set()
  for (const id of reachable) {
    for (const child of childrenOf.get(id) ?? []) {
      reachable.push(child)
      if (requested.has(id) || covered.has(id)) covered.add(child)
    }
  }
  if (reachable.length !== entries.size) {
    throw Object.assign(new Error('Cyclic parent hierarchy in design context'), { code: 'invalid_document_snapshot' })
  }
  const rootIds = requested.size ? [...requested].filter(id => !covered.has(id)) : roots

  const variableCatalog = catalog(variables, 'variables', entries, 'bindings')
  const styleCatalog = catalog(styles, 'styles', entries, 'styleRefs')
  const usedVariables = new Set()
  const usedStyles = new Set()

  const build = (id, parentLayout, depth) => {
    const node = entries.get(id)
    const children = (childrenOf.get(id) ?? []).map(child => build(child, node.layout, depth + 1)).filter(Boolean)
    node.children = children
    const nodeId = node.id

    if (!node.visible) node.classes.push('hidden')
    if (node.opacity < 0 || node.opacity > 1) {
      mark(nodeId, 'opacity', 'opacity was clamped to the CSS range', node.opacity)
      node.opacity = clamp01(node.opacity)
    }
    for (const dimension of ['width', 'height']) {
      if (node.rect[dimension] < 0) {
        mark(nodeId, 'geometry.' + dimension, 'negative CSS size was clamped to zero', node.rect[dimension])
        node.rect[dimension] = 0
      }
    }
    if (node.opacity < 1) node.classes.push(`opacity-[${round(node.opacity)}]`)
    if (node.blend === 'pass-through') mark(nodeId, 'blend', 'pass-through group blending has no single CSS equivalent', node.blend)
    else if (node.blend !== 'normal') {
      const mapped = STANDARD_BLENDS.get(node.blend)
      if (mapped) node.classes.push(mapped)
      else mark(nodeId, 'blend', 'CSS has no equivalent blend mode', node.blend)
    }

    const mode = node.layout.mode
    if (mode === 'horizontal') node.classes.push('flex', node.layout.reverseFlow ? 'flex-row-reverse' : 'flex-row')
    else if (mode === 'vertical') node.classes.push('flex', node.layout.reverseFlow ? 'flex-col-reverse' : 'flex-col')
    else if (mode === 'grid') {
      node.classes.push('grid')
      if (node.layout.gridColumns?.length) {
        const formatted = node.layout.gridColumns.map(formatGridTrack)
        if (formatted.every(Boolean)) {
          node.classes.push(`grid-cols-[${formatted.join('_')}]`)
          if (node.layout.gridColumns.some(track => track.mode === 'flex' && track.max !== undefined)) {
            mark(nodeId, 'layout.gridColumns', 'CSS Grid tracks cannot combine fr weight with a pixel max cap; preserved fr weight without the max cap', node.layout.gridColumns)
          }
        } else mark(nodeId, 'layout.gridColumns', 'unsupported grid column track definition', node.layout.gridColumns)
      } else if (node.layout.columns > 0) {
        node.classes.push(`grid-cols-[repeat(${node.layout.columns},minmax(0,1fr))]`)
      }
      if (node.layout.gridRows?.length) {
        const formatted = node.layout.gridRows.map(formatGridTrack)
        if (formatted.every(Boolean)) {
          node.classes.push(`grid-rows-[${formatted.join('_')}]`)
          if (node.layout.gridRows.some(track => track.mode === 'flex' && track.max !== undefined)) {
            mark(nodeId, 'layout.gridRows', 'CSS Grid tracks cannot combine fr weight with a pixel max cap; preserved fr weight without the max cap', node.layout.gridRows)
          }
        } else mark(nodeId, 'layout.gridRows', 'unsupported grid row track definition', node.layout.gridRows)
      }
    }
    if (mode !== 'none') {
      for (const field of ['gap', 'lineGap']) {
        if (node.layout[field] < 0) mark(nodeId, 'layout.' + field, 'negative spacing cannot be represented by CSS gap', node.layout[field])
      }
      node.classes.push(...gapClasses(mode, node.layout.gap, node.layout.lineGap))
      if (node.layout.wrap) node.classes.push('flex-wrap')
      const rawAlignContent = node.layout.alignContent ?? node.layout.sketchWrapAlignment
      if (rawAlignContent !== undefined) {
        const mappedAlignContent = alignContentClass(rawAlignContent)
        if (mappedAlignContent) node.classes.push(mappedAlignContent)
        else {
          const field = node.layout.alignContent !== undefined ? 'layout.alignContent' : 'layout.sketchWrapAlignment'
          mark(nodeId, field, 'align-content value has no Tailwind utility', rawAlignContent)
        }
        if (
          node.layout.alignContent !== undefined &&
          node.layout.sketchWrapAlignment !== undefined &&
          node.layout.sketchWrapAlignment !== node.layout.alignContent
        ) {
          mark(nodeId, 'layout.sketchWrapAlignment', 'overridden by layout.alignContent', node.layout.sketchWrapAlignment)
        }
      }
      const justify = justifyClass(node.layout.justify), align = alignClass(node.layout.align)
      if (justify) node.classes.push(justify)
      const justifyItems = mode === 'grid' && justify ? GRID_JUSTIFY_ITEMS.get(justify) : undefined
      if (justifyItems) node.classes.push(justifyItems)
      if (align) node.classes.push(align)
      node.classes.push(...paddingClasses(node.layout.padding))
      if (node.layout.stackingOrder !== undefined) mark(nodeId, 'layout.stackingOrder', 'paint stacking order is not represented by flex/grid classes', node.layout.stackingOrder)
      if (node.layout.bordersAffectLayout !== undefined) mark(nodeId, 'layout.bordersAffectLayout', 'border layout mode is not represented by Tailwind classes', node.layout.bordersAffectLayout)
    }
    // Free positioning wins over flow participation: an auto-layout frame inside
    // a free parent, and an absolutely positioned child inside auto layout, both
    // keep their authored offsets instead of collapsing to a flow position.
    const freeParent = parentLayout.mode === 'none'
    const absoluteChild = freeParent || (mode !== 'none' || parentLayout.mode !== 'none') && node.sizing.absolute === true
    if (absoluteChild) node.classes.push('absolute', `left-[${unit(node.rect.x)}]`, `top-[${unit(node.rect.y)}]`)
    else if (mode === 'none') node.classes.push('relative')
    const [m0, m1, m2, m3] = node.transform
    // geometry.space is 'parent': the linear part is local, so a single matrix
    // about the top-left corner composes correctly with left/top.
    if ([m0 - 1, m1, m2, m3 - 1].some(value => Math.abs(value) > 1e-6))
      node.classes.push('origin-top-left', `[transform:matrix(${round(m0)},${round(m1)},${round(m2)},${round(m3)},0,0)]`)
    node.classes.push(`w-[${unit(node.rect.width)}]`, `h-[${unit(node.rect.height)}]`)

    if (node.text) {
      const text = node.text
      if (text.fontSize > 0) node.classes.push(`text-[${unit(text.fontSize)}]`)
      if (text.style.weight > 0) node.classes.push(`font-[${Math.round(text.style.weight)}]`)
      if (text.style.italic) node.classes.push('italic')
      if (text.style.lineHeightPixels !== undefined) node.classes.push(`leading-[${unit(text.style.lineHeightPixels)}]`)
      else if (text.style.lineHeight > 0) node.classes.push(`leading-[${round(text.style.lineHeight)}]`)
      if (text.style.letterSpacing) node.classes.push(`tracking-[${unit(text.style.letterSpacing)}]`)
      const align = { start: 'text-left', center: 'text-center', end: 'text-right', justify: 'text-justify' }[text.style.align]
      if (align) node.classes.push(align)
      const textCase = {
        upper: 'uppercase', lower: 'lowercase', title: 'capitalize', original: 'normal-case',
        smallCaps: '[font-variant-caps:small-caps]', smallCapsForced: '[font-variant-caps:all-small-caps]',
      }[text.style.textCase]
      if (textCase) node.classes.push(textCase)
      const rawDecoration = text.style.decoration?.trim().toLowerCase()
      const decorationTokens = rawDecoration ? rawDecoration.split(/\s+/).filter(Boolean) : []
      const hasUnderline = text.style.underline === true || decorationTokens.includes('underline')
      const hasLineThrough = text.style.strikethrough === true || decorationTokens.includes('line-through') || decorationTokens.includes('strikethrough')
      if (hasUnderline && hasLineThrough) node.classes.push('[text-decoration-line:underline_line-through]')
      else if (hasUnderline) node.classes.push('underline')
      else if (hasLineThrough) node.classes.push('line-through')
      else if (rawDecoration && rawDecoration !== 'none') {
        mark(nodeId, 'text.style.decoration', 'text decoration has no Tailwind utility', text.style.decoration)
      }
      if (text.style.paragraphSpacing !== undefined) {
        mark(nodeId, 'text.style.paragraphSpacing', 'paragraph spacing has no single Tailwind text utility', text.style.paragraphSpacing)
      }
      if (/[\r\n]/.test(text.content)) node.classes.push(text.style.wrap === false ? 'whitespace-pre' : 'whitespace-pre-wrap')
      else if (text.style.wrap === false) node.classes.push('whitespace-nowrap')
      if (text.truncated) mark(nodeId, 'text.content', 'context truncated the text content; the JSX contains only the returned prefix', text.characters)
      if (text.runs > 1) mark(nodeId, 'text.runs', 'per-run rich text is not represented in plain JSX text', text.runs)
      if (text.style.fontId) mark(nodeId, 'text.style.fontId', 'the context carries a local fontId, not a CSS font family name', text.style.fontId)
      if (text.style.verticalAlign && text.style.verticalAlign !== 'top') mark(nodeId, 'text.style.verticalAlign', 'vertical text alignment is not mapped to Tailwind', text.style.verticalAlign)
      if (!align && (text.style.direction === 'rtl' || text.style.direction === 'ltr'))
        node.classes.push(text.style.direction === 'rtl' ? 'text-right' : 'text-left')
    }

    const isText = Boolean(node.text) || node.type === 'text'
    if (isText) {
      const visible = node.fills.filter(fill => fill.visible)
      const topFill = visible[visible.length - 1]
      if (topFill) {
        if (topFill.kind === 'solid' && topFill.color) {
          const painted = paintClasses('text', topFill)
          node.classes.push(...painted.classes)
          if (painted.unmappedOpacity) mark(nodeId, 'fills[0].opacity', 'opacity on named CSS color is not losslessly represented', { color: topFill.color, opacity: topFill.opacity })
        } else {
          mark(nodeId, 'fills', 'top visible text paint is not a solid color; no text color class was generated', topFill)
        }
        if (visible.length > 1) {
          mark(nodeId, 'fills', 'only the top paint layer maps to text color; stacked text paints are not represented', visible.length)
        }
      }
    } else {
      const visible = node.fills.filter(fill => fill.visible)
      const visibleTopDown = [...visible].reverse()
      const imageFill = visibleTopDown.find(fill => fill.kind === 'image')
      const published = imageFill?.assetId && Object.hasOwn(assetUrls, imageFill.assetId) ? assetUrls[imageFill.assetId] : undefined
      if (imageFill) {
        if (published && typeof published.url === 'string' && safeAssetName(published.constName)) {
          node.image = published
          if (!node.classes.some(name => name === 'relative' || name === 'absolute' || name === 'fixed' || name === 'sticky')) node.classes.push('relative')
          mark(nodeId, 'fills.image', 'the JSX places the image in the node box; crop, tile, and color adjustments are not represented', imageFill.assetId)
        } else mark(nodeId, 'fills[0]', 'image fill has no usable local download URL or identifier', imageFill.assetId ?? imageFill.kind)
      }
      const first = visibleTopDown.find(fill => fill !== imageFill && fill.kind !== 'image')
      if (first) {
        const painted = paintClasses('bg', first)
        node.classes.push(...painted.classes)
        if (!painted.classes.length) mark(nodeId, 'fills[0]', 'paint kind has no Tailwind background equivalent', first)
        else if (painted.unmappedOpacity) mark(nodeId, 'fills[0].opacity', first.kind === 'linear' ? 'linear gradient opacity on named CSS stop colors is not losslessly represented' : 'opacity on named CSS color is not losslessly represented', first.kind === 'linear' ? { opacity: first.opacity, stops: first.stops } : { color: first.color, opacity: first.opacity })
      }
      if (visible.length > 1) mark(nodeId, 'fills', 'only the top paint layer maps to a background; stacked paints are not represented', visible.length)
    }

    let stroke
    let visibleStrokeCount = 0
    for (let i = node.strokes.length - 1; i >= 0; i--) {
      const item = node.strokes[i]
      const maxWeight = item.sideWeights ? Math.max(...item.sideWeights) : item.width
      if (item.visible && maxWeight > 0) {
        if (!stroke) stroke = item
        visibleStrokeCount++
      }
    }
    if (stroke) {
      if (isText) {
        const strokeWidth = stroke.sideWeights ? Math.max(...stroke.sideWeights) : stroke.width
        if (stroke.paint?.visible !== false && stroke.paint?.kind === 'solid' && stroke.paint.color && strokeWidth > 0) {
          const composed = applyAlphaToCssColor(stroke.paint.color, stroke.paint.opacity)
          node.classes.push(`[-webkit-text-stroke:${unit(strokeWidth)}_${composed.color}]`)
          if (composed.lossy) mark(nodeId, 'strokes[0].paint.opacity', 'stroke opacity on named CSS color is not losslessly represented', { color: stroke.paint.color, opacity: stroke.paint.opacity })
          if (stroke.sideWeights && !stroke.sideWeights.every(weight => weight === stroke.sideWeights[0])) {
            mark(nodeId, 'strokes[0].sideWeights', 'per-side stroke weights are not supported on text strokes', stroke.sideWeights)
          }
          if (stroke.dash?.length) {
            mark(nodeId, 'strokes[0].dash', 'CSS -webkit-text-stroke does not support dashed text strokes', stroke.dash)
          }
          if (stroke.align !== 'center') {
            mark(nodeId, 'strokes[0].align', 'CSS -webkit-text-stroke does not reproduce inside/outside stroke alignment', stroke.align)
          }
        } else {
          mark(nodeId, 'strokes[0]', 'text stroke paint has no CSS -webkit-text-stroke equivalent', stroke.paint)
        }
        if (visibleStrokeCount > 1) mark(nodeId, 'strokes', 'only the top visible stroke maps to -webkit-text-stroke', node.strokes.length)
      } else {
        const painted = paintClasses('border', stroke.paint)
        const widthClasses = strokeWidthClasses(stroke)
        if (painted.classes.length && widthClasses.length) {
          node.classes.push(...widthClasses, ...painted.classes)
          if (painted.unmappedOpacity) mark(nodeId, 'strokes[0].paint.opacity', 'stroke opacity on named CSS color is not losslessly represented', { color: stroke.paint.color, opacity: stroke.paint.opacity })
          if (stroke.dash?.length) {
            node.classes.push('border-dashed')
            mark(nodeId, 'strokes[0].dash', 'CSS border-dashed approximates custom dash lengths without preserving exact dash segments', stroke.dash)
          }
          if (stroke.align !== 'center') mark(nodeId, 'strokes[0].align', 'CSS borders do not reproduce inside/outside stroke alignment', stroke.align)
        } else mark(nodeId, 'strokes[0]', 'stroke paint has no Tailwind border equivalent', stroke.paint)
        if (visibleStrokeCount > 1) mark(nodeId, 'strokes', 'only the top visible stroke maps to a border', node.strokes.length)
      }
    }
    for (let i = 0; i < node.effects.length; i++) {
      const effect = node.effects[i]
      if (effect.visible) mark(nodeId, 'effects', 'effects are not silently approximated as Tailwind shadows or filters', effect.kind)
    }

    const roundLimit = Math.min(Math.max(0, node.rect.width), Math.max(0, node.rect.height)) / 2
    const radii = (node.radii.length === 4 ? node.radii : []).map(value => {
      const radius = Math.max(0, finite(value))
      if (roundLimit > 0) return Math.min(radius, roundLimit)
      return radius >= 1e7 ? 0 : radius
    })
    if (node.type === 'ellipse') node.classes.push('rounded-full')
    else if (radii.some(value => value > 0)) {
      if (radii.every(value => value === radii[0])) {
        node.classes.push(roundLimit > 0 && radii[0] >= roundLimit - 1e-6 ? 'rounded-full' : `rounded-[${unit(radii[0])}]`)
      } else {
        node.classes.push(`rounded-tl-[${unit(radii[0])}]`, `rounded-tr-[${unit(radii[1])}]`, `rounded-br-[${unit(radii[2])}]`, `rounded-bl-[${unit(radii[3])}]`)
      }
    }
    if (node.clip) node.classes.push('overflow-hidden')
    if (node.mask) mark(nodeId, 'mask', 'masking is not represented in the JSX approximation', node.maskType ?? true)
    if (node.booleanOperation) mark(nodeId, 'booleanOperation', 'boolean path operations are not represented in JSX', node.booleanOperation)
    if (!STANDARD_TYPES.has(node.type)) mark(nodeId, 'type', 'vector/shape geometry is not reproduced by the JSX approximation', node.type)
    if (Object.keys(node.components).length) mark(nodeId, 'components', 'component/instance semantics and Code Connect are unavailable', node.components)
    const sizing = node.sizing
    if (typeof sizing.minWidth === 'number' && Number.isFinite(sizing.minWidth) && sizing.minWidth > 0)
      node.classes.push(`min-w-[${unit(sizing.minWidth)}]`)
    if (typeof sizing.maxWidth === 'number' && Number.isFinite(sizing.maxWidth) && sizing.maxWidth > 0 && sizing.maxWidth < 1e6)
      node.classes.push(`max-w-[${unit(sizing.maxWidth)}]`)
    if (typeof sizing.minHeight === 'number' && Number.isFinite(sizing.minHeight) && sizing.minHeight > 0)
      node.classes.push(`min-h-[${unit(sizing.minHeight)}]`)
    if (typeof sizing.maxHeight === 'number' && Number.isFinite(sizing.maxHeight) && sizing.maxHeight > 0 && sizing.maxHeight < 1e6)
      node.classes.push(`max-h-[${unit(sizing.maxHeight)}]`)
    if (typeof sizing.alignSelf === 'string' && sizing.alignSelf) {
      const mapped = SELF_ALIGN.get(sizing.alignSelf)
      if (mapped) node.classes.push(`self-${mapped}`)
      else mark(nodeId, 'sizing.alignSelf', 'alignSelf value has no Tailwind utility', sizing.alignSelf)
    }
    if (typeof sizing.justifySelf === 'string' && sizing.justifySelf) {
      const mapped = JUSTIFY_SELF_ALIGN.get(sizing.justifySelf)
      if (mapped) node.classes.push(`justify-self-${mapped}`)
      else mark(nodeId, 'sizing.justifySelf', 'justifySelf value has no Tailwind utility', sizing.justifySelf)
    }
    const colSpan = typeof sizing.columnSpan === 'number' && Number.isFinite(sizing.columnSpan) ? Math.round(sizing.columnSpan) : 0
    const rowSpan = typeof sizing.rowSpan === 'number' && Number.isFinite(sizing.rowSpan) ? Math.round(sizing.rowSpan) : 0
    const colStart = typeof sizing.columnStart === 'number' && Number.isFinite(sizing.columnStart) ? Math.round(sizing.columnStart) : 0
    const rowStart = typeof sizing.rowStart === 'number' && Number.isFinite(sizing.rowStart) ? Math.round(sizing.rowStart) : 0
    if (parentLayout.mode === 'grid') {
      if (colSpan > 1) node.classes.push(colSpan <= 12 ? `col-span-${colSpan}` : `col-[span_${colSpan}_/_span_${colSpan}]`)
      if (rowSpan > 1) node.classes.push(rowSpan <= 6 ? `row-span-${rowSpan}` : `row-[span_${rowSpan}_/_span_${rowSpan}]`)
      if (colStart > 0) node.classes.push(colStart <= 13 ? `col-start-${colStart}` : `col-start-[${colStart}]`)
      if (rowStart > 0) node.classes.push(rowStart <= 7 ? `row-start-${rowStart}` : `row-start-[${rowStart}]`)
    } else if (colSpan > 1 || rowSpan > 1 || colStart > 0 || rowStart > 0) {
      mark(nodeId, 'sizing.grid', 'grid placement requires a grid parent container', {
        ...(colSpan > 1 ? { columnSpan: colSpan } : {}),
        ...(rowSpan > 1 ? { rowSpan } : {}),
        ...(colStart > 0 ? { columnStart: colStart } : {}),
        ...(rowStart > 0 ? { rowStart } : {}),
      })
    }
    if (RESPONSIVE_SIZING.has(sizing.width) || RESPONSIVE_SIZING.has(sizing.height))
      mark(nodeId, 'sizing', 'responsive sizing is not inferred; the JSX uses the current computed bounds', { width: sizing.width, height: sizing.height })
    if (Object.keys(node.constraints).length) mark(nodeId, 'constraints', 'responsive constraints are not represented in the JSX approximation', node.constraints)

    const bindings = record(node.tokens.bindings)
    const styleRefs = record(node.tokens.styleRefs)
    for (const [field, variableId] of Object.entries(bindings)) {
      if (typeof variableId !== 'string') continue
      if (isNonVariableBindingKey(field)) continue
      usedVariables.add(variableId)
      if (!variableCatalog.defined.has(variableId)) mark(nodeId, `tokens.bindings.${field}`, 'variable binding has no definition in the local catalog', variableId)
    }
    for (const [field, styleId] of Object.entries(styleRefs)) {
      if (typeof styleId !== 'string') continue
      usedStyles.add(styleId)
      if (!styleCatalog.defined.has(styleId)) mark(nodeId, `tokens.styleRefs.${field}`, 'shared style reference has no definition in the local catalog', styleId)
    }
    const rawVariableModes = record(node.tokens.variableModes)
    const variableModes = {}
    for (const [collectionId, modeName] of Object.entries(rawVariableModes)) {
      if (typeof modeName === 'string' && modeName) variableModes[collectionId] = modeName
    }
    if (Object.keys(variableModes).length || isRecord(rawVariableModes.$truncated)) {
      mark(
        nodeId,
        'tokens.variableModes',
        'node-level variable mode overrides are not represented in static Tailwind classes',
        Object.keys(variableModes).length ? variableModes : rawVariableModes,
      )
    }
    return node
  }

  const tree = rootIds.map(id => build(id, { mode: 'none' }, 0)).filter(Boolean)
  const page = {
    id: typeof context.page?.id === 'string' ? speak(context.page.id) : undefined,
    name: typeof context.page?.name === 'string' ? context.page.name : '',
    background: cssColor(context.page?.background),
  }
  const classSet = new Set()
  for (let i = 0; i < tree.length && classSet.size < 512; i++) collectClassesInto(tree[i], classSet, 512)
  const classNames = [...classSet]
  const pagination = isRecord(context.pagination) ? {
    offset: context.pagination.offset, returned: context.pagination.returned, total: context.pagination.total,
    limit: context.pagination.limit, nextCursor: context.pagination.nextCursor ?? null,
  } : null
  const nodesTruncated = context.nodes.length > MAX_CONTEXT_NODES
  const catalogTruncated = variableCatalog.truncated || styleCatalog.truncated
  const warnings = []
  if (nodesTruncated) warnings.push({ code: 'NODES_TRUNCATED', message: 'The context exceeds the local node limit. Narrow the selection.' })
  if (catalogTruncated) warnings.push({ code: 'CATALOG_TRUNCATED', message: 'The variable or style catalog exceeds the output limit. Referenced definitions take priority.' })
  if (list(context.warnings).length) warnings.push(...context.warnings)
  if (unmappedCount > unmapped.length) warnings.push({ code: 'UNMAPPED_TRUNCATED', message: `unmapped lists the first ${unmapped.length} of ${unmappedCount} unmapped fields.` })
  const frameworks = list(options.clientFrameworks).filter(value => typeof value === 'string')
  const skillNames = list(options.skillNames).filter(value => typeof value === 'string').slice(0, 20)
  if (frameworks.length && !frameworks.some(value => FRAMEWORK_REACT_RE.test(value)))
    warnings.push({ code: 'FRAMEWORK_DEFAULT_REACT', message: `clientFrameworks (${frameworks.join(', ')}) selects Code Connect labels. The generated source is React and Tailwind.` })
  const sparse = options.forceCode !== true && Boolean(pagination?.nextCursor)
  // Skip JSX materialization entirely on sparse paginated selections where code is omitted.
  const code = sparse ? '' : renderJsx(page, tree)
  const result = {
    format: DESIGN_CONTEXT_FORMAT,
    language: 'jsx',
    styling: 'tailwind',
    fidelity: 'react-tailwind',
    page,
    nodeId: options.nodeId ?? null,
    fileKey: typeof options.fileKey === 'string' ? options.fileKey : undefined,
    clientFrameworks: frameworks.length ? frameworks : undefined,
    clientLanguages: list(options.clientLanguages).filter(value => typeof value === 'string'),
    ...(skillNames.length ? { skillNames } : {}),
    forceCode: options.forceCode === true,
    tree: { page, roots: tree },
    variables: variableCatalog.items,
    styles: styleCatalog.items,
    usedVariables: [...usedVariables].slice(0, MAX_CATALOG),
    usedStyles: [...usedStyles].slice(0, MAX_CATALOG),
    ...(sparse ? {} : { code }),
    tailwind: { version: 3, classes: classNames, arbitraryValues: true },
    unmapped,
    warnings: warnings.slice(0, 64),
    nodeCount: entries.size,
    truncated: nodesTruncated || catalogTruncated || Boolean(pagination?.nextCursor),
    sparse,
    modelText: sparse
      ? `Selection is larger than one context page (${pagination.returned ?? entries.size} of ${pagination.total ?? entries.size} nodes). Pass forceCode for React and Tailwind on this page, or call get_metadata and get_design_context on a smaller node.`
      : Buffer.byteLength(code) <= MAX_CODE_BYTES ? code : `React and Tailwind for ${entries.size} nodes exceeds the model-text budget. Narrow nodeId.`,
  }
  return result
}

function catalog(value, field, nodes, bindingKey) {
  const entries = Array.isArray(value) ? value : Array.isArray(value?.[field]) ? value[field] : Array.isArray(value?.items) ? value.items : []
  const referenced = new Set()
  for (const node of nodes.values()) {
    for (const [key, ref] of Object.entries(record(node.tokens[bindingKey]))) {
      if (typeof ref === 'string' && (bindingKey !== 'bindings' || !isNonVariableBindingKey(key))) referenced.add(ref)
    }
  }
  // Resolve references against every definition but keep only bounded output.
  const defined = new Set()
  const first = []
  const used = []
  let count = 0
  for (const entry of entries) {
    if (!isRecord(entry)) continue
    count++
    if (first.length < MAX_CATALOG) first.push(entry)
    if (referenced.has(entry.id) && !defined.has(entry.id)) {
      defined.add(entry.id)
      if (used.length < MAX_CATALOG) used.push(entry)
    }
  }
  const truncated = count > MAX_CATALOG
  const selected = truncated ? [...used, ...first.filter(item => !defined.has(item.id))].slice(0, MAX_CATALOG) : first
  return { items: selected.map(entry => ({ ...entry })), defined, truncated }
}

function collectClassesInto(node, target, limit) {
  for (let i = 0; i < node.classes.length; i++) {
    target.add(node.classes[i])
    if (target.size >= limit) return
  }
  for (let i = 0; i < node.children.length; i++) {
    collectClassesInto(node.children[i], target, limit)
    if (target.size >= limit) return
  }
}

function renderJsx(page, roots) {
  const images = []
  const seen = new Set()
  let hasEmbedded = false
  const visit = node => {
    if (node.image && !seen.has(node.image.constName)) {
      seen.add(node.image.constName)
      images.push(node.image)
      if (node.image.source === 'embedded') hasEmbedded = true
    }
    for (let i = 0; i < node.children.length; i++) visit(node.children[i])
  }
  for (let i = 0; i < roots.length; i++) visit(roots[i])
  const declarations = images.map(image => `const ${image.constName} = ${JSON.stringify(image.url)}`).join('\n')
  const note = hasEmbedded
    ? '/* Embedded image URLs are loopback assets. Fetch them with the same Authorization bearer as this MCP connection. */\n'
    : ''
  const header = `${note}${declarations ? `${declarations}\n\n` : ''}`
  if (!roots.length) return `${header}export default function Design() {\n  return null\n}\n`
  const pageClasses = ['relative', ...(page.background ? [`bg-[${page.background}]`] : [])]
  const body = roots.map(node => renderNode(node, 4)).join('\n')
  return `${header}export default function Design() {\n  return (\n    <div data-node-id={${JSON.stringify(page.id ?? 'page')}} className="${pageClasses.join(' ')}">\n${body}\n    </div>\n  )\n}\n`
}

function renderNode(node, depth) {
  const indent = depth % 2 === 0 && depth / 2 < INDENTS.length ? INDENTS[depth / 2] : ' '.repeat(depth)
  const element = node.type === 'text' ? 'p' : 'div'
  const attributes = [`data-node-id={${JSON.stringify(node.id)}}`]
  if (node.name) attributes.push(`data-name={${JSON.stringify(node.name)}}`)
  if (node.classes.length) attributes.push(`className="${node.classes.join(' ')}"`)
  const text = node.text && node.text.content ? `{${JSON.stringify(node.text.content)}}` : ''
  const image = node.image ? `${indent}  <img alt="" className="absolute inset-0 h-full w-full max-w-none" src={${node.image.constName}} />` : ''
  const children = node.children.map(child => renderNode(child, depth + 2))
  if (!text && !image && !children.length) return `${indent}<${element} ${attributes.join(' ')} />`
  const inner = [image, text, ...children].filter(Boolean).join('\n')
  return `${indent}<${element} ${attributes.join(' ')}>\n${inner}\n${indent}</${element}>`
}