import { collectionInheritanceChain, effectiveVariableModesForNode, variableValue, type DesignSystem } from './design-system'
import { allParents } from './geometry'
import { embeddedRasterUri } from './raster-assets'
import type { DesignDocument, DesignNode, Paint } from './model'

/** Browser-supported CSS mix-blend-mode values only. Kernel-only modes
 * (linear-burn, linear-dodge, plus-darker) have no valid Tailwind utility. */
export const TAILWIND_BLEND_MODES = new Set<string>([
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
  'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color',
  'luminosity', 'plus-lighter',
])

/** Resolve a paint image URI (inline data URL, HTTPS URL, or document-local
 * `fd-raster:` asset) into a safe CSS `url(...)` source. */
export function twSafeImageSource(image: string | undefined, document?: DesignDocument): string | undefined {
  if (!image) return undefined
  const resolved = document ? (embeddedRasterUri(document, image) ?? image) : image
  const source = resolved.trim()
  if (!/^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.test(source) &&
      !/^https?:\/\/[^\s"'()<>]+$/i.test(source)) return undefined
  return source
}

/** Standard 4px Tailwind spacing/radius/type scales shared by the Dev Mode
 * code generator and the Tailwind handoff exporter. Keeping the quantization
 * here prevents one surface from emitting arbitrary `[...px]` classes while
 * the other emits semantic utilities for the same design values. */

export function twRound(value: number, places = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

export function twSpacingValue(px: number): string | undefined {
  if (!Number.isFinite(px)) return undefined
  const abs = Math.abs(px)
  // Tailwind v4's dynamic spacing scale is a 0.25rem (4px) grid, with the
  // documented 0.5 step for 2px values.
  if (abs === 0) return '0'
  const halfUnits = Math.round(abs / 2)
  if (Math.abs(abs - halfUnits * 2) > 1e-6) return undefined
  if (halfUnits === 0) return '0'
  return halfUnits % 2 === 0 ? String(halfUnits / 2) : (halfUnits / 2).toFixed(1)
}

/** Emit a Tailwind spacing utility when `px` maps to the standard scale, or
 * an arbitrary value otherwise. Negative arbitrary values stay inside the
 * bracket (`left-[-12px]`) so the class remains unambiguous and valid. */
export function twSpacingClass(prefix: string, px: number, unit = 'px'): string {
  if (!Number.isFinite(px)) return `${prefix}-[0px]`
  if (unit !== 'px') return `${prefix}-[${twRound(px)}${unit}]`
  if (px < 0) return `${prefix}-[${twRound(px)}px]`
  const scale = twSpacingValue(px)
  return scale !== undefined ? `${prefix}-${scale}` : `${prefix}-[${twRound(px)}px]`
}

const RADIUS_SCALE: Readonly<Record<number, string>> = {
  2: 'xs',
  4: 'sm',
  6: 'md',
  8: 'lg',
  12: 'xl',
  16: '2xl',
  24: '3xl',
  32: '4xl',
}

export function twRadiusSuffix(radius: number): string {
  const mapped = RADIUS_SCALE[radius]
  return mapped ?? `[${twRound(radius)}px]`
}

export function twRadiusClass(radius: number, width: number, height: number): string | undefined {
  if (!(radius > 0)) return undefined
  const limit = Math.min(Math.abs(width), Math.abs(height)) / 2
  if (limit > 0 && radius >= limit - 1e-6) return 'rounded-full'
  return `rounded-${twRadiusSuffix(radius)}`
}

export function twCornerClass(corner: 'tl' | 'tr' | 'br' | 'bl', radius: number): string {
  return `rounded-${corner}-${twRadiusSuffix(radius)}`
}

const FONT_SIZE_SCALE: Readonly<Record<number, string>> = {
  12: 'xs',
  14: 'sm',
  16: 'base',
  18: 'lg',
  20: 'xl',
  24: '2xl',
  30: '3xl',
  36: '4xl',
  48: '5xl',
  60: '6xl',
  72: '7xl',
  96: '8xl',
}

export function twFontSizeClass(px: number, unit = 'px'): string {
  if (unit === 'px') {
    const mapped = FONT_SIZE_SCALE[Math.round(px)]
    if (mapped && Math.abs(px - Math.round(px)) < 1e-6) return `text-${mapped}`
  }
  return `text-[${twRound(px)}${unit}]`
}

export function twFontWeightClass(weight: number): string {
  if (weight >= 900) return 'font-black'
  if (weight >= 800) return 'font-extrabold'
  if (weight >= 700) return 'font-bold'
  if (weight >= 600) return 'font-semibold'
  if (weight >= 500) return 'font-medium'
  if (weight >= 400) return 'font-normal'
  if (weight >= 300) return 'font-light'
  if (weight >= 200) return 'font-extralight'
  return 'font-thin'
}

export function twLineHeightClass(lineHeight: number, lineHeightPixels: number | undefined, unit = 'px'): string | undefined {
  if (lineHeightPixels !== undefined && lineHeightPixels > 0) {
    return `leading-[${twRound(lineHeightPixels)}${unit}]`
  }
  if (Number.isFinite(lineHeight) && lineHeight > 0 && Math.abs(lineHeight - 1.35) > 1e-6) {
    return `leading-[${twRound(lineHeight, 3)}]`
  }
  return undefined
}

export type RgbaColor = { r: number; g: number; b: number; a: number }

export function twParseColor(color: string): RgbaColor | undefined {
  const trimmed = color.trim()
  const hex = /^#([0-9a-f]{3,8})$/i.exec(trimmed)
  if (hex) {
    const digits = hex[1]
    if (![3, 4, 6, 8].includes(digits.length)) return undefined
    const step = digits.length <= 4 ? 1 : 2
    const channel = (index: number) => {
      const raw = digits.slice(index * step, index * step + step)
      return parseInt(step === 1 ? raw + raw : raw, 16) / 255
    }
    return {
      r: channel(0),
      g: channel(1),
      b: channel(2),
      a: digits.length === 4 || digits.length === 8 ? channel(3) : 1,
    }
  }
  const functional = /^(rgba?|hsla?)\((.*)\)$/i.exec(trimmed)
  if (functional) {
    const name = functional[1].toLowerCase()
    const parts = functional[2].replace(/\s*\/\s*/g, ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length < 3) return undefined
    const parsePercent = (raw: string) => raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw)
    const alpha = parts[3] === undefined ? 1 : parsePercent(parts[3])
    if (!Number.isFinite(alpha)) return undefined
    if (name.startsWith('rgb')) {
      const channel = (raw: string) => raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw) / 255
      const r = channel(parts[0]), g = channel(parts[1]), b = channel(parts[2])
      if (![r, g, b].every(Number.isFinite)) return undefined
      return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(alpha) }
    }
    const parseHueDegrees = (raw: string): number => {
      const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(raw.trim())
      if (!m) return NaN
      const value = Number(m[1])
      const unit = (m[2] ?? 'deg').toLowerCase()
      const deg = unit === 'rad' ? (value * 180) / Math.PI
        : unit === 'grad' ? value * 0.9
        : unit === 'turn' ? value * 360
        : value
      return ((deg % 360) + 360) % 360
    }
    const h = parseHueDegrees(parts[0])
    const s = clamp01(parsePercent(parts[1]))
    if (parts[2] === undefined) return undefined
    const l = clamp01(parsePercent(parts[2]))
    if (![h, s, l, alpha].every(Number.isFinite)) return undefined
    const c = (1 - Math.abs(2 * l - 1)) * s
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
    const m = l - c / 2
    let [r, g, b] = [0, 0, 0]
    if (h < 60) [r, g, b] = [c, x, 0]
    else if (h < 120) [r, g, b] = [x, c, 0]
    else if (h < 180) [r, g, b] = [0, c, x]
    else if (h < 240) [r, g, b] = [0, x, c]
    else if (h < 300) [r, g, b] = [x, 0, c]
    else [r, g, b] = [c, 0, x]
    return { r: r + m, g: g + m, b: b + m, a: Math.max(0, Math.min(1, alpha)) }
  }
  const space = /^color\(\s*(?:srgb|display-p3)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(trimmed)
  if (!space) return undefined
  const parseUnit = (raw: string) => raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw)
  const r = parseUnit(space[1]), g = parseUnit(space[2]), b = parseUnit(space[3])
  const a = space[4] === undefined ? 1 : parseUnit(space[4])
  if (![r, g, b, a].every(Number.isFinite)) return undefined
  return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(a) }
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function byte(value: number): number {
  return Math.round(clamp01(value) * 255)
}

function hex2(value: number): string {
  return byte(value).toString(16).padStart(2, '0')
}

const CSS_COLOR4_CHANNEL = /^(?:none|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:%|deg|rad|grad|turn)?)$/i
const CSS_COLOR4_FN = /^(oklch|oklab|lch|lab)\(\s*([^\s/()]+)\s+([^\s/()]+)\s+([^\s/()]+)(?:\s*\/\s*([^\s/()]+))?\s*\)$/i

function parseCssColor4(color: string): { fn: string; c0: string; c1: string; c2: string; alpha: number } | undefined {
  const match = CSS_COLOR4_FN.exec(color)
  if (!match) return undefined
  const fn = match[1].toLowerCase()
  const [, , c0, c1, c2, rawAlpha] = match
  if (!CSS_COLOR4_CHANNEL.test(c0) || !CSS_COLOR4_CHANNEL.test(c1) || !CSS_COLOR4_CHANNEL.test(c2)) {
    return undefined
  }
  const alpha = rawAlpha === undefined
    ? 1
    : rawAlpha.endsWith('%')
      ? Number(rawAlpha.slice(0, -1)) / 100
      : Number(rawAlpha)
  if (!Number.isFinite(alpha)) return undefined
  return { fn, c0, c1, c2, alpha: clamp01(alpha) }
}

/** Format a paint/element color with compositing opacity into a strict CSS
 * color string (hex when opaque, rgba when translucent). Display-P3 and CSS
 * Color 4 (`oklch`/`oklab`/`lch`/`lab`) colors keep their authored wide-gamut
 * space and alpha instead of being clipped or mangled with underscores. */
export function twFormatCssColor(color: string, opacity = 1): string {
  const trimmed = color.trim()
  const p3 = /^color\(\s*display-p3\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(trimmed)
  if (p3) {
    const parseUnit = (raw: string) => raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw)
    const channels = [parseUnit(p3[1]), parseUnit(p3[2]), parseUnit(p3[3]), p3[4] === undefined ? 1 : parseUnit(p3[4])]
    if (channels.every(Number.isFinite)) {
      const alpha = clamp01(channels[3] * clamp01(opacity))
      const body = `color(display-p3 ${twRound(channels[0], 6)} ${twRound(channels[1], 6)} ${twRound(channels[2], 6)}`
      if (alpha >= 0.999) return `${body})`
      return `${body} / ${Math.round(alpha * 1000) / 1000})`
    }
  }
  const color4 = parseCssColor4(trimmed)
  if (color4) {
    const alpha = clamp01(color4.alpha * clamp01(opacity))
    const body = `${color4.fn}(${color4.c0} ${color4.c1} ${color4.c2}`
    if (alpha >= 0.999) return `${body})`
    return `${body} / ${Math.round(alpha * 1000) / 1000})`
  }
  const rgba = twParseColor(trimmed)
  if (!rgba) return trimmed
  const alpha = clamp01(rgba.a * clamp01(opacity))
  if (alpha >= 0.999) {
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
    return `rgb(${byte(rgba.r)},${byte(rgba.g)},${byte(rgba.b)})`
  }
  const rounded = Math.round(alpha * 1000) / 1000
  return `rgba(${byte(rgba.r)},${byte(rgba.g)},${byte(rgba.b)},${rounded})`
}

/** Sanitize a font family for a Tailwind `font-[family-name:...]` arbitrary
 * value. Characters that can break JSX/template-literal output or the
 * arbitrary-value brackets fail closed instead of leaking into classes. */
export function twFontFamilyToken(family: string): string | undefined {
  if (/[`${}<>\[\];\u0000-\u001f\u007f\u2028\u2029]/.test(family)) return undefined
  const cleaned = family.replace(/\s+/g, '_').replace(/['"\\]/g, '')
  return cleaned || undefined
}

/** Tailwind arbitrary color utility with complete handling for 3/4/6/8 digit
 * hex, rgb(a), hsl(a), oklch/oklab/lch/lab, display-p3/srgb, and CSS variables. */
export function twColorUtility(prefix: string, color: string, opacity = 1): string {
  const raw = color.trim()
  const alpha = clamp01(opacity)
  if (/^var\(/i.test(raw)) {
    const cleaned = raw.replace(/\s+/g, '_')
    const suffix = alpha < 0.999 ? `/${Math.round(alpha * 100)}` : ''
    return `${prefix}-[color:${cleaned}]${suffix}`
  }
  const p3 = /^color\(\s*(srgb|display-p3)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i.exec(raw)
  if (p3) {
    const parseUnit = (v: string) => v.endsWith('%') ? Number(v.slice(0, -1)) / 100 : Number(v)
    const c0 = parseUnit(p3[2]), c1 = parseUnit(p3[3]), c2 = parseUnit(p3[4])
    const aRaw = p3[5] === undefined ? 1 : parseUnit(p3[5])
    if ([c0, c1, c2, aRaw].every(Number.isFinite)) {
      const a = clamp01(aRaw * alpha)
      const body = `${p3[1].toLowerCase()}_${twRound(c0, 6)}_${twRound(c1, 6)}_${twRound(c2, 6)}${a < 0.999 ? `_/_${Math.round(a * 1000) / 1000}` : ''}`
      return `${prefix}-[color(${body})]`
    }
  }
  const color4 = parseCssColor4(raw)
  if (color4) {
    const combined = clamp01(color4.alpha * alpha)
    const base = `${prefix}-[${color4.fn}(${color4.c0}_${color4.c1}_${color4.c2})]`
    return combined < 0.999 ? `${base}/${Math.round(combined * 100)}` : base
  }
  const rgba = twParseColor(raw)
  if (rgba) {
    const combined = clamp01(rgba.a * alpha)
    if (combined < 0.999) {
      const fallbackHex = `#${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}`
      return `${prefix}-[${fallbackHex}]/${Math.round(combined * 100)}`
    }
    if (/^#[0-9a-f]{6}$/i.test(raw)) return `${prefix}-[${raw}]`
    if (/^#[0-9a-f]{3}$/i.test(raw)) {
      const expanded = `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`
      return `${prefix}-[${expanded}]`
    }
    return `${prefix}-[#${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}]`
  }
  const suffix = alpha < 0.999 ? `/${Math.round(alpha * 100)}` : ''
  return `${prefix}-[${raw.replace(/\s+/g, '_')}]${suffix}`
}

/** Normalize an authored WEB code-syntax value into a bounded token safe for
 * CSS declarations, Tailwind arbitrary values and JSX/HTML attributes. Values
 * containing markup, quoting or declaration-injection characters are rejected
 * instead of leaking into generated output. */
export function sanitizeWebCodeSyntax(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/[\r\n\t]+/g, ' ').trim()
  if (!trimmed || trimmed.length > 256) return undefined
  if (/[\u0000-\u001f\u007f<>"'`\\;{}]/.test(trimmed)) return undefined
  if (!/^[A-Za-z0-9_#%.,()+*/\[\]\-\s]+$/.test(trimmed)) return undefined
  return trimmed.replace(/\s+/g, ' ')
}

function uniqueExtendingInSelections(
  system: DesignSystem,
  baseCollectionId: string,
  selections: Record<string, string>,
): string | undefined {
  const baseSelected = Object.hasOwn(selections, baseCollectionId)
  const candidates: Array<{ id: string; chain: string[] }> = []
  for (const cid of Object.keys(selections)) {
    if (cid === baseCollectionId || !Object.hasOwn(system.collections, cid)) continue
    const collection = system.collections[cid]
    if (!collection.extendsCollectionId) continue
    if (baseSelected && selections[cid] === collection.defaultMode) continue
    try {
      const chain = collectionInheritanceChain(system, cid)
      if (chain.includes(baseCollectionId)) candidates.push({ id: cid, chain })
    } catch {
      return undefined
    }
  }
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0].id
  candidates.sort((a, b) => b.chain.length - a.chain.length)
  const deepest = candidates[0]
  const deepestSet = new Set(deepest.chain)
  return candidates.slice(1).every(other => deepestSet.has(other.id)) ? deepest.id : undefined
}

function componentSetModesForTemplate(
  document: DesignDocument,
  templateId: string,
  parents: ReadonlyMap<string, string>,
): Record<string, string> | undefined {
  let current = parents.get(templateId)
  const seen = new Set<string>([templateId])
  while (current && !seen.has(current)) {
    seen.add(current)
    const parent = document.nodes[current]
    if (!parent) break
    if (parent.componentSet) return parent.variableModes
    if (parent.kind !== 'section' || parent.component || parent.instance) return undefined
    current = parents.get(parent.id)
  }
  return undefined
}

/** Mirror the kernel's layered `Modes::extending_collection_for` scope walk
 * from innermost layer outward through ancestors, component templates/sets,
 * page overrides, and document `activeModes`. */
function resolveActiveCollectionForNode(
  document: DesignDocument,
  node: DesignNode,
  baseCollectionId: string,
  parents?: ReadonlyMap<string, string>,
): string {
  const system = document.designSystem
  if (!system) return baseCollectionId
  const scopes: Record<string, string>[] = []
  const pushScope = (map: Record<string, string> | undefined) => {
    if (map && Object.keys(map).length > 0) scopes.push(map)
  }
  if (document.nodes[node.id]) {
    const parentMap = parents ?? allParents(document)
    const seen = new Set<string>()
    let currentId: string | undefined = node.id
    let rootId = node.id
    while (currentId && !seen.has(currentId)) {
      seen.add(currentId)
      const current = document.nodes[currentId]
      if (!current) break
      rootId = current.id
      const replaces = Boolean(
        current.instance && !current.instanceOrigin &&
        Object.hasOwn(current.instance.overrides.$root || {}, 'variableModes'),
      )
      if (replaces && current.instance) {
        pushScope(current.instance.overrides.$root.variableModes as Record<string, string> | undefined)
      } else {
        pushScope(current.variableModes)
        if (current.instance && !current.instanceOrigin) {
          const template = document.nodes[current.instance.componentId]
          pushScope(template?.variableModes)
          if (template) pushScope(componentSetModesForTemplate(document, template.id, parentMap))
        }
      }
      currentId = parentMap.get(currentId)
    }
    const page = document.pages.find(candidate => candidate.id === rootId || candidate.children.includes(rootId))
    pushScope(page?.variableModes)
  } else {
    pushScope(node.variableModes)
  }
  pushScope(system.activeModes)
  for (const scope of scopes) {
    const extended = uniqueExtendingInSelections(system, baseCollectionId, scope)
    if (extended) return extended
    if (Object.hasOwn(scope, baseCollectionId)) return baseCollectionId
  }
  return baseCollectionId
}

function resolveBoundDarkValue(
  document: DesignDocument | undefined,
  node: DesignNode,
  varId: string,
  expectedKind: 'color' | 'number',
  parents?: ReadonlyMap<string, string>,
): string | number | undefined {
  const system = document?.designSystem
  const variable = system?.variables[varId]
  if (!document || !system || !variable || variable.kind !== expectedKind) return undefined
  const effectiveCollectionId = resolveActiveCollectionForNode(document, node, variable.collection, parents)
  const effectiveCollection = system.collections[effectiveCollectionId]
  const baseCollection = system.collections[variable.collection]
  const darkMode = effectiveCollection?.modes.find(mode => /^dark$/i.test(mode))
    ?? baseCollection?.modes.find(mode => /^dark$/i.test(mode))
  if (!darkMode) return undefined
  const baseModes = document.nodes[node.id]
    ? effectiveVariableModesForNode(document, node.id, parents)
    : { ...(system.activeModes || {}), ...(node.variableModes || {}) }
  const darkModes: Record<string, string> = { ...baseModes }
  if (effectiveCollection?.modes.includes(darkMode)) darkModes[effectiveCollectionId] = darkMode
  const baseDarkMode = baseCollection?.modes.find(mode => /^dark$/i.test(mode))
  if (baseDarkMode) darkModes[variable.collection] = baseDarkMode
  try {
    const resolved = variableValue(system, varId, darkModes, new Set(), effectiveCollectionId)
    if (expectedKind === 'color') return typeof resolved === 'string' ? resolved : undefined
    return typeof resolved === 'number' && Number.isFinite(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}

export function twBoundVariable(
  document: DesignDocument | undefined,
  node: DesignNode,
  path: string,
  parents?: ReadonlyMap<string, string>,
): {
  syntax?: string
  dark?: string
} {
  const varId = node.bindings?.[path]
  if (!varId) return {}
  const system = document?.designSystem
  const variable = system?.variables[varId]
  if (!variable) return {}
  const syntax = sanitizeWebCodeSyntax(variable.codeSyntax?.WEB)
  const darkValue = variable.kind === 'color'
    ? resolveBoundDarkValue(document, node, varId, 'color', parents)
    : undefined
  return { syntax, dark: typeof darkValue === 'string' ? darkValue : undefined }
}

export function twBoundDarkDimension(
  document: DesignDocument | undefined,
  node: DesignNode,
  path: 'width' | 'height',
  currentPx: number,
  parents?: ReadonlyMap<string, string>,
  scale = 1,
): number | undefined {
  const varId = node.bindings?.[path]
  if (!varId) return undefined
  const resolved = resolveBoundDarkValue(document, node, varId, 'number', parents)
  if (typeof resolved !== 'number' || !Number.isFinite(resolved) || resolved <= 0) return undefined
  const scaled = resolved * scale
  if (!Number.isFinite(scaled) || scaled <= 0 || Math.abs(scaled - currentPx) <= 1e-6) return undefined
  return scaled
}

/** Compute whether every UTF-16 unit of `node.text` effectively carries a
 * decoration after applying per-run boolean overrides over the base style.
 * Partial decorations (including runs that explicitly turn off a base
 * decoration with `false`) stay off the parent because CSS child spans cannot
 * cancel an inherited parent `text-decoration`. */
function effectiveWholeTextDecoration(
  textLength: number,
  runs: readonly { start: number; end: number; underline?: boolean; strikethrough?: boolean }[],
  baseEnabled: boolean,
  prop: 'underline' | 'strikethrough',
): boolean {
  if (!(textLength > 0)) return baseEnabled
  const relevant = runs
    .map(run => ({
      start: Math.max(0, Math.min(textLength, run.start)),
      end: Math.max(0, Math.min(textLength, run.end)),
      value: run[prop],
    }))
    .filter((run): run is { start: number; end: number; value: boolean } =>
      run.end > run.start && typeof run.value === 'boolean')
  if (!relevant.length) return baseEnabled
  const cuts = [...new Set([0, textLength, ...relevant.flatMap(run => [run.start, run.end])])].sort((a, b) => a - b)
  for (let i = 0; i < cuts.length - 1; i++) {
    const start = cuts[i]
    const end = cuts[i + 1]
    let active = baseEnabled
    for (const run of relevant) {
      if (run.start <= start && run.end >= end) active = run.value
    }
    if (!active) return false
  }
  return true
}

export function twTextDecoration(node: DesignNode): { underline: boolean; lineThrough: boolean } {
  const style = node.textStyle as (DesignNode['textStyle'] & { underline?: boolean; strikethrough?: boolean; textDecoration?: string }) | undefined
  const runs = node.textRuns ?? []
  const textLength = typeof node.text === 'string' ? node.text.length : 0
  const baseUnderline = style?.underline === true || /underline/i.test(style?.textDecoration ?? '')
  const baseLineThrough = style?.strikethrough === true || /line-through/i.test(style?.textDecoration ?? '')
  const underline = effectiveWholeTextDecoration(textLength, runs, baseUnderline, 'underline')
  const lineThrough = effectiveWholeTextDecoration(textLength, runs, baseLineThrough, 'strikethrough')
  return { underline, lineThrough }
}
