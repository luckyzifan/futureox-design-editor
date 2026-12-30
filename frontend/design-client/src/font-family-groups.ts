import { bundledFontPath, bundledImportFonts, digestSourceFonts, isBundledCjkTypeface, isBundledTypeface } from './bundled-import-fonts'
import { BUNDLED_CJK_FONTS, bundledCjkFontId } from './bundled-cjk-fonts'
import { BUNDLED_NOTO_SANS_SC, catalogEntryFor, catalogFamilyForKey, parseFontStyle, recognizedFontStyle } from './font-catalog'
import type { FontResource } from './font-matching'
import type { DesignDocument } from './model'
import { base64ToBytes } from './shared/encoding'

export type FontFilterTab = 'all' | 'document' | 'builtin' | 'local'

export type BrowserLocalFont = {
  family: string
  style: string
  postscriptName: string
  blob(): Promise<Blob>
}

export type LocalFontItem = {
  id: string
  family: string
  style: string
  postscript: string
  index: number
  weight?: number
  italic?: boolean
  variable?: boolean
  axes?: ReadonlyArray<{ tag: string; min: number; max: number; default?: number }>
  browserFont?: BrowserLocalFont
}

export type UnifiedFontStyleOption = {
  key: string
  label: string
  weight: number
  italic: boolean
  source: 'builtin' | 'document' | 'local'
  fontId?: string
  localFont?: LocalFontItem
  postscript?: string
  variable?: boolean
}

export type UnifiedFontFamily = {
  key: string
  family: string
  aliases: string[]
  sources: { builtin: boolean; document: boolean; local: boolean }
  variable: boolean
  samplePostscript?: string
  previewCssName?: string
  styles: UnifiedFontStyleOption[]
}

const VARIABLE_WEIGHT_PRESETS: ReadonlyArray<readonly [string, number]> = [
  ['Thin', 100],
  ['ExtraLight', 200],
  ['Light', 300],
  ['Regular', 400],
  ['Medium', 500],
  ['SemiBold', 600],
  ['Bold', 700],
  ['ExtraBold', 800],
  ['Black', 900],
]

export function normalizeFamilyKey(value: string): string {
  return value.normalize('NFKC').replace(/[\s_-]+/g, '').toLowerCase()
}

function validFontWeight(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 1000 ? value : undefined
}

function nonEmptyPostscript(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const STYLE_TRAILING_TOKENS = [
  'Extra Black Italic', 'Ultra Black Italic', 'Extra Bold Italic', 'Ultra Bold Italic',
  'Semi Bold Italic', 'Demi Bold Italic', 'Extra Light Italic', 'Ultra Light Italic',
  'ExtraBlack Italic', 'UltraBlack Italic', 'ExtraBold Italic', 'UltraBold Italic',
  'SemiBold Italic', 'DemiBold Italic', 'ExtraLight Italic', 'UltraLight Italic',
  'Medium Italic', 'Light Italic', 'Thin Italic', 'Hairline Italic', 'Bold Italic', 'Black Italic', 'Heavy Italic',
  'Regular Italic', 'Book Italic',
  'Extra Black Oblique', 'Ultra Black Oblique', 'Extra Bold Oblique', 'Ultra Bold Oblique',
  'Semi Bold Oblique', 'Demi Bold Oblique', 'Extra Light Oblique', 'Ultra Light Oblique',
  'ExtraBlack Oblique', 'UltraBlack Oblique', 'ExtraBold Oblique', 'UltraBold Oblique',
  'SemiBold Oblique', 'DemiBold Oblique', 'ExtraLight Oblique', 'UltraLight Oblique',
  'Medium Oblique', 'Light Oblique', 'Thin Oblique', 'Bold Oblique', 'Black Oblique',
  'Extra Black', 'Ultra Black', 'Extra Bold', 'Ultra Bold', 'Semi Bold', 'Demi Bold',
  'Extra Light', 'Ultra Light',
  'ExtraBlack', 'UltraBlack', 'ExtraBold', 'UltraBold', 'SemiBold', 'DemiBold',
  'ExtraLight', 'UltraLight', 'Hairline', 'Medium', 'Regular', 'Normal', 'Roman',
  'Book', 'Black', 'Heavy', 'Bold', 'Light', 'Thin', 'Italic', 'Oblique',
]
const STYLE_TRAILING_TOKENS_LOWER = STYLE_TRAILING_TOKENS.map(token => token.toLowerCase())

/**
 * Splits a combined display string (such as `"Poppins SemiBold Italic"` or `"Custom Sans Bold"`)
 * into `{ family, style, weight, italic }`.
 */
export function splitFamilyAndStyle(
  rawFamily: string,
  postscript?: string,
): { family: string; style: string; weight: number; italic: boolean } {
  const trimmed = rawFamily.trim()
  if (!trimmed) {
    return { family: 'Sans', style: 'Regular', weight: 400, italic: false }
  }
  const catalog = catalogEntryFor(trimmed)
  if (catalog && recognizedFontStyle(catalog.style)) {
    let styleLabel = catalog.style.trim()
    if (!styleLabel && postscript && postscript.includes('-')) {
      const psTail = postscript.slice(postscript.lastIndexOf('-') + 1).trim()
      if (psTail && recognizedFontStyle(psTail)) styleLabel = psTail
    }
    styleLabel = styleLabel || 'Regular'
    const parsed = parseFontStyle(styleLabel)
    return {
      family: catalog.entry.family,
      style: styleLabel,
      weight: parsed.weight ?? 400,
      italic: parsed.italic,
    }
  }
  const trimmedLower = trimmed.toLowerCase()
  for (let index = 0; index < STYLE_TRAILING_TOKENS.length; index++) {
    const suffix = STYLE_TRAILING_TOKENS[index]!
    if (trimmed.length > suffix.length + 1 && trimmedLower.endsWith(` ${STYLE_TRAILING_TOKENS_LOWER[index]}`)) {
      const baseFamily = trimmed.slice(0, trimmed.length - suffix.length - 1).trim()
      if (baseFamily) {
        const parsed = parseFontStyle(suffix)
        return {
          family: baseFamily,
          style: suffix,
          weight: parsed.weight ?? 400,
          italic: parsed.italic,
        }
      }
    }
  }
  if (postscript && postscript.includes('-')) {
    const dash = postscript.lastIndexOf('-')
    const psTail = postscript.slice(dash + 1)
    if (psTail && recognizedFontStyle(psTail)) {
      const parsed = parseFontStyle(psTail)
      if (trimmedLower.endsWith(` ${psTail.toLowerCase()}`)) {
        const baseFamily = trimmed.slice(0, trimmed.length - psTail.length - 1).trim()
        if (baseFamily) {
          return { family: baseFamily, style: psTail, weight: parsed.weight ?? 400, italic: parsed.italic }
        }
      }
      return { family: trimmed, style: psTail, weight: parsed.weight ?? 400, italic: parsed.italic }
    }
  }
  return { family: trimmed, style: 'Regular', weight: 400, italic: false }
}

function aliasesForFamily(key: string): string[] {
  const hit = catalogFamilyForKey(key)
  if (!hit) return []
  return [...new Set([hit.family, ...hit.aliases].filter((item) => normalizeFamilyKey(item) !== key))]
}

const EN_COLLATOR = new Intl.Collator('en')

const sourceRank = (s: UnifiedFontStyleOption['source']) => (s === 'document' ? 0 : s === 'builtin' ? 1 : 2)
function sortStyles(styles: UnifiedFontStyleOption[]): UnifiedFontStyleOption[] {
  return [...styles].sort((a, b) => {
    if (a.weight !== b.weight) return a.weight - b.weight
    if (a.italic !== b.italic) return Number(a.italic) - Number(b.italic)
    if (sourceRank(a.source) !== sourceRank(b.source)) return sourceRank(a.source) - sourceRank(b.source)
    return EN_COLLATOR.compare(a.label, b.label)
  })
}

const DIGEST_SOURCE_FONT_IDS = new Set(digestSourceFonts.map((face) => `${face.sha}-0`))

export function activeDigestSourceFontKey(activeFontId: string | undefined): string {
  return activeFontId && DIGEST_SOURCE_FONT_IDS.has(activeFontId) ? activeFontId : ''
}

let unifiedFamiliesMemo: {
  docFonts: DesignDocument['fonts'] | undefined
  draftFonts: Record<string, FontResource> | undefined
  localFonts: readonly LocalFontItem[] | undefined
  digestKey: string
  families: UnifiedFontFamily[]
} | null = null

const familyHaystackCache = new WeakMap<UnifiedFontFamily, string>()

export function buildUnifiedFontFamilies(params: {
  docFonts?: DesignDocument['fonts']
  draftFonts?: Record<string, FontResource>
  localFonts?: readonly LocalFontItem[]
  activeFontId?: string
}): UnifiedFontFamily[] {
  const digestKey = activeDigestSourceFontKey(params.activeFontId)
  if (
    unifiedFamiliesMemo &&
    unifiedFamiliesMemo.docFonts === params.docFonts &&
    unifiedFamiliesMemo.draftFonts === params.draftFonts &&
    unifiedFamiliesMemo.localFonts === params.localFonts &&
    unifiedFamiliesMemo.digestKey === digestKey
  ) {
    return unifiedFamiliesMemo.families
  }
  const mergedDocFonts: Record<string, { family: string; data: string; index?: number; postscript?: string }> = {
    ...(params.docFonts ?? {}),
    ...(params.draftFonts ?? {}),
  }
  const map = new Map<string, UnifiedFontFamily>()

  const ensureGroup = (familyName: string): UnifiedFontFamily => {
    const trimmed = familyName.trim()
    const rawKey = normalizeFamilyKey(trimmed)
    const exactCatalog = catalogFamilyForKey(rawKey)
    let canonical: string
    let key: string
    if (exactCatalog) {
      canonical = exactCatalog.family
      key = normalizeFamilyKey(canonical)
    } else {
      const existing = map.get(rawKey)
      if (existing) return existing
      const catalog = catalogEntryFor(trimmed)
      canonical = catalog && !catalog.style ? catalog.entry.family : trimmed
      key = canonical === trimmed ? rawKey : normalizeFamilyKey(canonical)
    }
    let group = map.get(key)
    if (!group) {
      group = {
        key,
        family: canonical,
        aliases: aliasesForFamily(key),
        sources: { builtin: false, document: false, local: false },
        variable: false,
        styles: [],
      }
      map.set(key, group)
    }
    return group
  }

  // 1. Built-in default: Noto Sans SC (Variable 100..900)
  {
    const noto = ensureGroup(BUNDLED_NOTO_SANS_SC.family)
    noto.sources.builtin = true
    noto.variable = true
    for (const [label, weight] of VARIABLE_WEIGHT_PRESETS) {
      noto.styles.push({
        key: `builtin:default:${weight}`,
        label,
        weight,
        italic: false,
        source: 'builtin',
        fontId: 'default',
        variable: true,
      })
    }
  }

  // 2. Bundled OFL & Bitstream Vera faces (static cuts + variable weight presets)
  for (const face of bundledImportFonts) {
    const id = `${face.sha}-0`
    const inDoc = Object.hasOwn(mergedDocFonts, id)
    const group = ensureGroup(face.family)
    group.sources.builtin = true
    if (inDoc) group.sources.document = true
    const facePostscript = nonEmptyPostscript(face.postscript)
    if (facePostscript && (!group.samplePostscript || face.style === 'Regular')) group.samplePostscript = facePostscript
    const parsed = parseFontStyle(face.style)
    if (face.variable && face.wght) {
      group.variable = true
      const [minW, maxW] = face.wght
      for (const [weightLabel, weight] of VARIABLE_WEIGHT_PRESETS) {
        if (weight < minW || weight > maxW) continue
        const styleLabel = parsed.italic
          ? (weight === 400 ? 'Italic' : `${weightLabel} Italic`)
          : weightLabel
        group.styles.push({
          key: `builtin:${id}:${weight}:${parsed.italic ? 'i' : 'n'}`,
          label: styleLabel,
          weight,
          italic: parsed.italic,
          source: inDoc ? 'document' : 'builtin',
          fontId: id,
          postscript: face.postscript,
          variable: true,
        })
      }
    } else {
      group.styles.push({
        key: `builtin:${id}`,
        label: face.style,
        weight: parsed.weight ?? 400,
        italic: parsed.italic,
        source: inDoc ? 'document' : 'builtin',
        fontId: id,
        postscript: face.postscript,
      })
    }
  }

  // Include Inter Variable (v3.19) extra weights (Thin/ExtraLight/Light/ExtraBold/Black) in Inter family,
  // and preserve digestSourceFonts if currently active or present in document.
  for (const face of digestSourceFonts) {
    const id = `${face.sha}-0`
    const inDoc = Object.hasOwn(mergedDocFonts, id)
    const isActive = params.activeFontId === id
    const group = ensureGroup(face.family)
    group.sources.builtin = true
    if (inDoc) group.sources.document = true
    if (face.file === 'inter/v3.19/Inter.ttf') {
      group.variable = true
      for (const [label, weight] of VARIABLE_WEIGHT_PRESETS) {
        const coveredStatic = group.styles.some((s) => !s.italic && s.weight === weight)
        if (!coveredStatic || isActive) {
          group.styles.push({
            key: `builtin:${id}:${weight}`,
            label: coveredStatic ? `${label} (Variable)` : label,
            weight,
            italic: false,
            source: inDoc ? 'document' : 'builtin',
            fontId: id,
            postscript: face.postscript,
            variable: true,
          })
        }
      }
    } else if (inDoc || isActive) {
      const parsed = parseFontStyle(face.style)
      group.styles.push({
        key: `builtin:${id}`,
        label: `${face.style} (v2.000)`,
        weight: parsed.weight ?? 400,
        italic: parsed.italic,
        source: inDoc ? 'document' : 'builtin',
        fontId: id,
        postscript: face.postscript,
      })
    }
  }

  // 2b. Bundled regional Noto Sans CJK faces. They are selected like any other
  // built-in family; the bytes join the document only when picked or confirmed
  // as a missing-font substitute, so they stay out of `bundledImportFonts`.
  for (const face of BUNDLED_CJK_FONTS) {
    const id = bundledCjkFontId(face)
    const inDoc = Object.hasOwn(mergedDocFonts, id)
    const group = ensureGroup(face.family)
    group.sources.builtin = true
    if (inDoc) group.sources.document = true
    const cjkPostscript = nonEmptyPostscript(face.postscript)
    if (!group.samplePostscript && cjkPostscript) group.samplePostscript = cjkPostscript
    group.variable = true
    for (const [weightLabel, weight] of VARIABLE_WEIGHT_PRESETS) {
      group.styles.push({
        key: `builtin:${id}:${weight}`,
        label: weightLabel,
        weight,
        italic: false,
        source: inDoc ? 'document' : 'builtin',
        fontId: id,
        postscript: face.postscript,
        variable: true,
      })
    }
  }

  // 3. Document-embedded fonts (imported .ttf/.otf/.ttc or previously chosen system fonts)
  for (const [id, font] of Object.entries(mergedDocFonts)) {
    const split = splitFamilyAndStyle(font.family, font.postscript)
    if (isBundledTypeface(id) || isBundledCjkTypeface(id)) {
      const existingGroup = map.get(normalizeFamilyKey(split.family))
      if (existingGroup?.styles.some((s) => s.fontId === id)) continue
    }
    const group = ensureGroup(split.family)
    group.sources.document = true
    const docPostscript = nonEmptyPostscript(font.postscript)
    if (!group.samplePostscript && docPostscript) group.samplePostscript = docPostscript
    if (!font.index || font.index === 0) {
      const isRegularUpright = !split.italic && split.weight === 400
      if (!group.previewCssName || isRegularUpright) {
        group.previewCssName = previewCssFamilyForId(id)
      }
    }
    const existingIdx = group.styles.findIndex(
      (s) => s.fontId === id || (normalizeFamilyKey(s.label) === normalizeFamilyKey(split.style) && s.italic === split.italic),
    )
    const styleOption: UnifiedFontStyleOption = {
      key: `doc:${id}`,
      label: split.style || 'Regular',
      weight: split.weight,
      italic: split.italic,
      source: 'document',
      fontId: id,
      postscript: docPostscript,
    }
    if (existingIdx >= 0) {
      group.styles[existingIdx] = styleOption
    } else {
      group.styles.push(styleOption)
    }
  }

  // 4. Local / System fonts (Electron fonts.list or Web queryLocalFonts)
  // A system family typically arrives once per cut. Cache only during
  // this build so a refreshed font list cannot inherit stale family data.
  const localGroups = new Map<string, UnifiedFontFamily>()
  const labelKeys = new Map<string, string>()
  function labelKey(label: string) {
    let key = labelKeys.get(label)
    if (key === undefined) {
      key = normalizeFamilyKey(label)
      labelKeys.set(label, key)
    }
    return key
  }
  for (const local of params.localFonts ?? []) {
    const family = local.family.trim()
    if (!family) continue
    let group = localGroups.get(family)
    if (!group) {
      group = ensureGroup(family)
      localGroups.set(family, group)
    }
    group.sources.local = true
    const localPostscript = nonEmptyPostscript(local.postscript)
    if (!group.samplePostscript && localPostscript) group.samplePostscript = localPostscript
    if (local.variable) group.variable = true
    const parsed = parseFontStyle(local.style || '')
    const weight = validFontWeight(local.weight) ?? validFontWeight(parsed.weight) ?? 400
    const italic = local.italic ?? parsed.italic
    const styleLabel = (local.style || '').trim() || 'Regular'

    // If an identical style is already loaded in document or builtin, keep that zero-read option primary
    const styleKey = labelKey(styleLabel)
    const duplicate = group.styles.some(
      (s) =>
        (s.postscript && localPostscript && s.postscript === localPostscript) ||
        (s.italic === italic && labelKey(s.label) === styleKey),
    )
    if (!duplicate) {
      group.styles.push({
        key: `local:${local.id}`,
        label: styleLabel,
        weight,
        italic,
        source: 'local',
        localFont: local,
        postscript: localPostscript,
        variable: local.variable,
      })
    }

    // If this local face is variable with a wght axis and only provided 1 style, add standard named weights
    const wghtAxis = local.axes?.find((a) => a.tag === 'wght')
    if (local.variable && wghtAxis && Number.isFinite(wghtAxis.min) && Number.isFinite(wghtAxis.max)) {
      for (const [presetName, presetWeight] of VARIABLE_WEIGHT_PRESETS) {
        if (presetWeight < wghtAxis.min || presetWeight > wghtAxis.max) continue
        const exists = group.styles.some((s) => s.italic === italic && s.weight === presetWeight)
        if (!exists) {
          group.styles.push({
            key: `local:${local.id}:w${presetWeight}`,
            label: italic ? `${presetName} Italic` : presetName,
            weight: presetWeight,
            italic,
            source: 'local',
            localFont: local,
            postscript: localPostscript,
            variable: true,
          })
        }
      }
    }
  }

  const families = [...map.values()]
  for (const group of families) {
    group.styles = sortStyles(group.styles)
  }

  families.sort((a, b) => {
    const rank = (g: UnifiedFontFamily) => (g.sources.document ? 0 : g.sources.builtin ? 1 : 2)
    if (rank(a) !== rank(b)) return rank(a) - rank(b)
    if (a.key === 'notosanssc') return -1
    if (b.key === 'notosanssc') return 1
    return EN_COLLATOR.compare(a.family, b.family)
  })
  unifiedFamiliesMemo = {
    docFonts: params.docFonts,
    draftFonts: params.draftFonts,
    localFonts: params.localFonts,
    digestKey,
    families,
  }
  return families
}

export function filterUnifiedFontFamilies(
  families: readonly UnifiedFontFamily[],
  query: string,
  tab: FontFilterTab = 'all',
): UnifiedFontFamily[] {
  const byTab = families.filter((family) => {
    if (tab === 'document') return family.sources.document
    if (tab === 'builtin') return family.sources.builtin
    if (tab === 'local') return family.sources.local
    return true
  })
  const trimmed = query.normalize('NFKC').toLocaleLowerCase().trim()
  if (!trimmed) return byTab
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  const compactQuery = normalizeFamilyKey(trimmed)

  const matched = byTab.filter((family) => {
    let haystack = familyHaystackCache.get(family)
    if (haystack === undefined) {
      haystack = [
        family.family,
        ...family.aliases,
        family.samplePostscript ?? '',
        ...family.styles.map((s) => `${s.label} ${s.postscript ?? ''}`),
      ]
        .join(' ')
        .normalize('NFKC')
        .toLocaleLowerCase()
      familyHaystackCache.set(family, haystack)
    }
    return tokens.every((token) => haystack.includes(token))
  })

  // Rank once per matched family instead of re-normalizing every alias on
  // each comparison inside sort().
  const ranked = matched.map((family) => ({
    family,
    exact: family.key === compactQuery || family.aliases.some((al) => normalizeFamilyKey(al) === compactQuery) ? 0 : 1,
    prefix: family.key.startsWith(compactQuery) ? 0 : 1,
  }))
  ranked.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact - b.exact
    if (a.prefix !== b.prefix) return a.prefix - b.prefix
    return a.family.family.localeCompare(b.family.family, 'en')
  })
  return ranked.map((entry) => entry.family)
}

export function pickBestStyleInFamily(
  family: UnifiedFontFamily,
  preferredWeight = 400,
  preferredItalic = false,
): UnifiedFontStyleOption | undefined {
  if (family.styles.length === 0) return undefined
  const targetWeight = validFontWeight(preferredWeight) ?? 400
  const ranked = [...family.styles].sort((a, b) => {
    const italicDiffA = a.italic === preferredItalic ? 0 : 1
    const italicDiffB = b.italic === preferredItalic ? 0 : 1
    if (italicDiffA !== italicDiffB) return italicDiffA - italicDiffB
    const weightDiffA = Math.abs((validFontWeight(a.weight) ?? 400) - targetWeight)
    const weightDiffB = Math.abs((validFontWeight(b.weight) ?? 400) - targetWeight)
    if (weightDiffA !== weightDiffB) return weightDiffA - weightDiffB
    const sourceRank = (s: UnifiedFontStyleOption['source']) => (s === 'document' ? 0 : s === 'builtin' ? 1 : 2)
    return sourceRank(a.source) - sourceRank(b.source)
  })
  return ranked[0]
}

export function resolveActiveFamilyAndStyle(
  families: readonly UnifiedFontFamily[],
  fontId: string,
  weight = 400,
  italic = false,
  hostFont?: LocalFontItem,
): { family: UnifiedFontFamily | undefined; style: UnifiedFontStyleOption | undefined } {
  const effectiveId = fontId || 'default'
  const safeWeight = validFontWeight(weight) ?? 400
  if (effectiveId === 'default' && hostFont) {
    const wantedKey = normalizeFamilyKey(hostFont.family)
    const family =
      families.find((item) => item.key === wantedKey) ??
      families.find((item) => item.aliases.some((alias) => normalizeFamilyKey(alias) === wantedKey))
    if (family) {
      const hostPostscript = nonEmptyPostscript(hostFont.postscript)
      const exact = family.styles.find(
        (s) =>
          s.localFont?.id === hostFont.id ||
          (!!hostPostscript && s.postscript === hostPostscript) ||
          (!!hostFont.style && normalizeFamilyKey(s.label) === normalizeFamilyKey(hostFont.style)),
      )
      return {
        family,
        style: exact ?? pickBestStyleInFamily(family, validFontWeight(hostFont.weight) ?? safeWeight, hostFont.italic ?? italic),
      }
    }
  }
  for (const family of families) {
    const matchingId = family.styles.filter((s) => s.fontId === effectiveId)
    if (matchingId.length > 0) {
      const best = [...matchingId].sort((a, b) => {
        const italicDiffA = a.italic === italic ? 0 : 1
        const italicDiffB = b.italic === italic ? 0 : 1
        if (italicDiffA !== italicDiffB) return italicDiffA - italicDiffB
        return Math.abs((validFontWeight(a.weight) ?? 400) - safeWeight) - Math.abs((validFontWeight(b.weight) ?? 400) - safeWeight)
      })[0]
      return { family, style: best }
    }
  }
  return { family: families[0], style: families[0]?.styles[0] }
}

// --- Live Font Preview Registration (Browser & Electron Chromium) ---

const MAX_LIVE_PREVIEW_FACES = 64
const livePreviewFaces = new Map<string, FontFace | null>()
const registeredBundledPreviewFamilies = new Set<string>()

function hashFontPreviewId(id: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]
  return seeds
    .map((seed, lane) => {
      let hash = (seed ^ id.length ^ Math.imul(lane + 1, 0x27d4eb2d)) >>> 0
      for (let i = 0; i < id.length; i++) {
        hash ^= id.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      hash ^= hash >>> 16
      hash = Math.imul(hash, 0x85ebca6b) >>> 0
      hash ^= hash >>> 13
      return hash.toString(16).padStart(8, '0')
    })
    .join('')
}

export function previewCssFamilyForId(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24)
  const digest = hashFontPreviewId(id)
  return `__fd_preview_${safe}_${digest}`
}

function canRegisterBrowserFontFaces(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof FontFace === 'function' &&
    !!document.fonts &&
    typeof document.fonts.add === 'function'
  )
}

const BUNDLED_PREVIEW_BY_FAMILY: ReadonlyMap<string, string> = (() => {
  const urls = new Map<string, string>([
    ['Noto Sans SC', './fonts/NotoSansSC.ttf'],
  ])
  for (const face of bundledImportFonts) {
    if (face.style !== 'Regular' || urls.has(face.family)) continue
    urls.set(face.family, `./fonts/${bundledFontPath(face)}?v=${face.sha}`)
  }
  return urls
})()

const MAX_CONCURRENT_BUNDLED_PREVIEWS = 4
const bundledPreviewQueue: Array<{ family: string; url: string }> = []
let bundledPreviewInFlight = 0

function pumpBundledPreviewQueue(): void {
  while (bundledPreviewInFlight < MAX_CONCURRENT_BUNDLED_PREVIEWS && bundledPreviewQueue.length > 0) {
    const next = bundledPreviewQueue.shift()!
    bundledPreviewInFlight++
    try {
      const face = new FontFace(next.family, `url("${next.url}")`)
      void face.load()
        .then((loaded) => document.fonts.add(loaded))
        .catch(() => {})
        .finally(() => {
          bundledPreviewInFlight = Math.max(0, bundledPreviewInFlight - 1)
          pumpBundledPreviewQueue()
        })
    } catch {
      bundledPreviewInFlight = Math.max(0, bundledPreviewInFlight - 1)
    }
  }
}

/** Lazily register CSS preview FontFaces only for currently visible bundled families
 * when the font picker popover is opened. Avoids eager multi-MB font downloads on text selection. */
export function ensureBundledFamilyPreviews(families: readonly Pick<UnifiedFontFamily, 'family'>[]): void {
  if (!canRegisterBrowserFontFaces()) return
  for (const item of families) {
    if (registeredBundledPreviewFamilies.has(item.family)) continue
    const url = BUNDLED_PREVIEW_BY_FAMILY.get(item.family)
    if (!url) continue
    registeredBundledPreviewFamilies.add(item.family)
    bundledPreviewQueue.push({ family: item.family, url })
  }
  pumpBundledPreviewQueue()
}

export function ensureLiveFontPreviews(
  docFonts?: DesignDocument['fonts'],
  draftFonts?: Record<string, FontResource>,
): void {
  if (!canRegisterBrowserFontFaces()) return
  const merged = { ...(docFonts ?? {}), ...(draftFonts ?? {}) }
  // Evict embedded preview FontFaces from previously opened documents so
  // `document.fonts` never accumulates closed documents' font tables.
  for (const [id, existingFace] of livePreviewFaces) {
    if (!Object.hasOwn(merged, id)) {
      if (existingFace) document.fonts.delete?.(existingFace)
      livePreviewFaces.delete(id)
    }
  }
  for (const [id, resource] of Object.entries(merged)) {
// Bundled fonts are previewed lazily via immutable-cached URLs rather than main-thread base64 decode.
    if (isBundledTypeface(id) || isBundledCjkTypeface(id)) continue
    if (livePreviewFaces.has(id) || (resource.index && resource.index > 0)) continue
    if (livePreviewFaces.size >= MAX_LIVE_PREVIEW_FACES) break
    livePreviewFaces.set(id, null)
    try {
      const bytes = base64ToBytes(resource.data)
      const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : bytes.slice().buffer
      const cssName = previewCssFamilyForId(id)
      const face = new FontFace(cssName, view)
      void face.load().then((loaded) => {
        if (!livePreviewFaces.has(id)) return
        livePreviewFaces.set(id, loaded)
        document.fonts.add(loaded)
      }).catch(() => {})
    } catch {
      // Malformed test bytes or collection containers simply fall back to OS / sans-serif
    }
  }
}

function quoteCssFont(name: string): string {
  const escaped = name
    .replace(/\u0000/g, '')
    .replace(/["\\]/g, '\\$&')
    .replace(/[\u0001-\u001f\u007f-\u009f]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `)
  return `"${escaped}"`
}

export function familyPreviewCssStack(family: UnifiedFontFamily | undefined): string {
  if (!family) return 'inherit'
  const parts: string[] = []
  if (family.previewCssName?.trim()) parts.push(quoteCssFont(family.previewCssName))
  if (family.family.trim()) parts.push(quoteCssFont(family.family))
  if (family.samplePostscript?.trim()) parts.push(quoteCssFont(family.samplePostscript))
  parts.push('"Noto Sans SC"', 'sans-serif')
  return parts.join(', ')
}
