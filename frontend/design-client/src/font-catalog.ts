import { bundledCjkFaceForFamily, bundledCjkFontId } from './bundled-cjk-fonts'

export type FontScript = 'latin' | 'sc' | 'tc' | 'jp' | 'kr'
export type CatalogFamily = {
  family: string
  aliases: readonly string[]
  scripts: readonly FontScript[]
  category: 'bundled' | 'web' | 'cjk' | 'system'
  /** Other catalog families to try after this one is absent. Not an automatic install. */
  substitutes: readonly string[]
}

/** The built-in file is the variable Noto Sans SC face. Axis numbers match
 * that file's fvar table; the shaper already drives `wght` from text weight. */
export const BUNDLED_NOTO_SANS_SC = Object.freeze({
  family: 'Noto Sans SC',
  weight: 400,
  italic: false,
  variable: true,
  axes: Object.freeze([Object.freeze({ tag: 'wght', min: 100, max: 900, default: 400 })]),
})

/** Ordered fallback chains per CJK script. The chain is a preference between
 * bundled faces: the first family present in the document wins, otherwise the
 * first bundled regional face is offered; the built-in SC default stays last. */
export const CJK_SUBSTITUTES: Readonly<Record<FontScript, readonly string[]>> = Object.freeze({
  latin: Object.freeze(['Noto Sans SC']),
  sc: Object.freeze(['Noto Sans SC']),
  tc: Object.freeze(['Noto Sans TC', 'Noto Sans HK', 'Noto Sans SC']),
  jp: Object.freeze(['Noto Sans JP', 'Noto Sans SC']),
  kr: Object.freeze(['Noto Sans KR', 'Noto Sans SC']),
})

/** A family is always tried first (so Noto Sans HK prefers HK, not TC), then
 * the chain of its primary script. A pan-CJK request keeps SC ahead. */
function cjkSubstitutes(family: string, scripts: readonly FontScript[]): readonly string[] {
  const primary = scripts.find(script => script !== 'latin') ?? 'sc'
  return Object.freeze([...new Set([family, ...CJK_SUBSTITUTES[primary]])])
}

const cjk = (family: string, scripts: readonly FontScript[], aliases: readonly string[] = [], substitutes?: readonly string[]): CatalogFamily =>
  ({ family, aliases, scripts, category: 'cjk', substitutes: substitutes ?? cjkSubstitutes(family, scripts) })
const bundled = (family: string, aliases: readonly string[] = []): CatalogFamily =>
  ({ family, aliases, scripts: ['latin'], category: 'bundled', substitutes: [] })
const web = (family: string, aliases: readonly string[] = []): CatalogFamily =>
  ({ family, aliases, scripts: ['latin'], category: 'web', substitutes: [] })
const system = (family: string, aliases: readonly string[] = [], substitutes: readonly string[] = []): CatalogFamily =>
  ({ family, aliases, scripts: ['latin'], category: 'system', substitutes })

export const FONT_CATALOG: readonly CatalogFamily[] = Object.freeze([
  { family: 'Noto Sans SC', aliases: ['Noto Sans CJK SC', 'Source Han Sans SC', 'Source Han Sans CN', '思源黑体', '思源黑体 SC', '思源黑体 CN', '思源黑体CN', 'NotoSansSC'], scripts: ['sc', 'latin'], category: 'bundled', substitutes: [] },
  { family: 'Poppins', aliases: ['Poppins-Regular'], scripts: ['latin'], category: 'bundled', substitutes: [] },
  { family: 'ABeeZee', aliases: ['ABeeZee-Regular'], scripts: ['latin'], category: 'bundled', substitutes: [] },
  bundled('DejaVu Sans', ['DejaVuSans']),
  bundled('DejaVu Serif', ['DejaVuSerif']),
  cjk('Noto Sans TC', ['tc', 'latin'], ['Noto Sans CJK TC', 'Source Han Sans TC', 'Source Han Sans HC', '思源黑体 TC']),
  cjk('Noto Sans HK', ['tc', 'latin'], ['Noto Sans CJK HK', 'Source Han Sans HK']),
  cjk('Noto Sans JP', ['jp', 'latin'], ['Noto Sans CJK JP', 'Source Han Sans JP', '思源黑体 JP']),
  cjk('Noto Sans KR', ['kr', 'latin'], ['Noto Sans CJK KR', 'Source Han Sans KR', '본고딕']),
  cjk('Noto Serif SC', ['sc', 'latin'], ['Noto Serif CJK SC', 'Source Han Serif SC', 'Source Han Serif CN', '思源宋体']),
  cjk('Noto Serif TC', ['tc', 'latin'], ['Noto Serif CJK TC', 'Source Han Serif TC']),
  cjk('Noto Serif JP', ['jp', 'latin'], ['Noto Serif CJK JP', 'Source Han Serif JP']),
  cjk('Noto Serif KR', ['kr', 'latin'], ['Noto Serif CJK KR', 'Source Han Serif KR']),
  cjk('Source Han Sans', ['sc', 'latin'], ['思源黑体']),
  cjk('PingFang SC', ['sc', 'latin'], ['苹方-简', '苹方', 'PingFang-SC', 'PingFangSC']),
  cjk('PingFang TC', ['tc', 'latin'], ['苹方-繁', 'PingFang-TC', 'PingFangTC']),
  cjk('PingFang HK', ['tc', 'latin'], ['苹方-港', 'PingFang-HK', 'PingFangHK']),
  cjk('HarmonyOS Sans SC', ['sc', 'latin'], ['HarmonyOS_Sans_SC', 'HarmonyOSSansSC', '鸿蒙黑体']),
  cjk('HarmonyOS Sans', ['sc', 'latin'], ['HarmonyOS_Sans', 'HarmonyOSSans']),
  cjk('Alibaba PuHuiTi', ['sc', 'latin'], ['AlibabaPuHuiTi', 'Alibaba PuHuiTi 2.0', 'Alibaba PuHuiTi 3.0', 'Alibaba-PuHuiTi', '阿里巴巴普惠体', '普惠体']),
  cjk('MiSans', ['sc', 'latin'], ['小米字体']),
  cjk('OPPOSans', ['sc', 'latin'], ['OPPO Sans']),
  cjk('Vivo Sans', ['sc', 'latin'], ['vivo Sans', 'VivoSans']),
  cjk('Smiley Sans', ['sc', 'latin'], ['得意黑', 'SmileySans']),
  cjk('YouSheBiaoTiHei', ['sc', 'latin'], ['优设标题黑']),
  cjk('LXGW WenKai', ['sc', 'latin'], ['霞鹜文楷', 'LXGWWenKai']),
  cjk('ZCOOL XiaoWei', ['sc', 'latin'], ['站酷小薇LOGO体', 'ZCOOLXiaoWei']),
  cjk('ZCOOL QingKe HuangYou', ['sc', 'latin'], ['站酷庆科黄油体', 'ZCOOLQingKeHuangYou']),
  cjk('Hiragino Sans', ['jp', 'latin'], ['Hiragino Kaku Gothic ProN', '冬青黑体', 'ヒラギノ角ゴシック']),
  cjk('Hiragino Sans GB', ['sc', 'latin'], ['冬青黑体简体中文', 'Hiragino Sans GB W3']),
  cjk('Hiragino Mincho', ['jp', 'latin'], ['Hiragino Mincho ProN', '冬青明朝']),
  cjk('Songti SC', ['sc', 'latin'], ['STSong', '宋体', 'SimSun', 'NSimSun', '新宋体']),
  cjk('STHeiti', ['sc', 'latin'], ['Heiti SC', '黑体', 'SimHei']),
  cjk('Heiti TC', ['tc', 'latin'], ['STHeiti TC']),
  cjk('STKaiti', ['sc', 'latin'], ['Kaiti SC', 'KaiTi', '楷体']),
  cjk('STFangsong', ['sc', 'latin'], ['FangSong', '仿宋']),
  cjk('Microsoft YaHei', ['sc', 'latin'], ['微软雅黑', 'Microsoft YaHei UI', 'MicrosoftYaHei']),
  cjk('Microsoft JhengHei', ['tc', 'latin'], ['微软正黑体', 'Microsoft JhengHei UI']),
  cjk('DengXian', ['sc', 'latin'], ['等线']),
  cjk('MingLiU', ['tc', 'latin'], ['PMingLiU', '细明体', '新细明体']),
  cjk('MS Gothic', ['jp', 'latin'], ['MS PGothic', 'ＭＳ ゴシック', 'ＭＳ Ｐゴシック']),
  cjk('MS Mincho', ['jp', 'latin'], ['MS PMincho', 'ＭＳ 明朝', 'ＭＳ Ｐ明朝']),
  cjk('Yu Gothic', ['jp', 'latin'], ['游ゴシック', 'YuGothic']),
  cjk('Yu Mincho', ['jp', 'latin'], ['游明朝', 'YuMincho']),
  cjk('Meiryo', ['jp', 'latin'], ['メイリオ']),
  cjk('Malgun Gothic', ['kr', 'latin'], ['맑은 고딕']),
  cjk('Apple SD Gothic Neo', ['kr', 'latin'], []),
  cjk('Gulim', ['kr', 'latin'], ['굴림']),
  cjk('Dotum', ['kr', 'latin'], ['돋움']),
  cjk('Batang', ['kr', 'latin'], ['바탕']),
  cjk('Gungsuh', ['kr', 'latin'], ['궁서']),
  cjk('WenQuanYi Micro Hei', ['sc', 'latin'], ['文泉驿微米黑']),
  cjk('WenQuanYi Zen Hei', ['sc', 'latin'], ['文泉驿正黑']),
  cjk('Droid Sans Fallback', ['sc', 'tc', 'jp', 'kr', 'latin'], ['DroidSansFallback']),
  { family: 'Inter', aliases: ['Inter-Regular', 'Inter Variable'], scripts: ['latin'], category: 'bundled', substitutes: [] },
  bundled('Roboto', ['Roboto-Regular']),
  bundled('Open Sans', ['OpenSans']),
  bundled('Lato'),
  bundled('Montserrat', ['Montserrat-Thin']),
  bundled('Nunito', ['Nunito-ExtraLight']),
  bundled('Source Sans 3', ['Source Sans Pro', 'Source Sans', 'SourceSans3']),
  bundled('Noto Sans', ['NotoSans']),
  bundled('Noto Serif', ['NotoSerif']),
  bundled('Work Sans', ['WorkSans']),
  bundled('DM Sans', ['DMSans']),
  bundled('Plus Jakarta Sans', ['PlusJakartaSans']),
  bundled('Manrope'),
  bundled('PT Sans', ['PTSans']),
  bundled('PT Serif', ['PTSerif']),
  bundled('IBM Plex Sans', ['IBMPlexSans']),
  bundled('IBM Plex Serif', ['IBMPlexSerif']),
  bundled('Barlow'),
  bundled('Schibsted Grotesk', ['SchibstedGrotesk']),
  bundled('Cinzel'),
  bundled('Space Grotesk', ['SpaceGrotesk']),
  bundled('Outfit'),
  bundled('Figtree'),
  bundled('Sora'),
  bundled('Lexend'),
  bundled('Archivo'),
  bundled('Public Sans', ['PublicSans']),
  bundled('Bebas Neue', ['BebasNeue']),
  bundled('Oswald'),
  bundled('Raleway'),
  bundled('Playfair Display', ['PlayfairDisplay']),
  bundled('Lora'),
  web('Merriweather'),
  web('Ubuntu'),
  bundled('Rubik'),
  bundled('Mulish'),
  bundled('Karla'),
  bundled('Fira Sans', ['FiraSans']),
  bundled('JetBrains Mono', ['JetBrainsMono']),
  bundled('Roboto Mono', ['RobotoMono']),
  bundled('Source Code Pro', ['SourceCodePro']),
  bundled('DM Mono', ['DMMono']),
  bundled('Arimo'),
  bundled('Cousine'),
  system('Arial', ['Arial MT', 'ArialMT'], ['Arimo']),
  system('Helvetica'),
  system('Helvetica Neue', ['HelveticaNeue']),
  system('SF Pro', ['SF Pro Text', 'SF Pro Display', 'SF Pro Rounded', 'SFPro', 'SFProText', 'SFProDisplay', 'SFProRounded', '.SF NS', '.SFNS']),
  system('SF Compact', ['SF Compact Text', 'SF Compact Display', 'SFCompact', 'SFCompactText', 'SFCompactDisplay']),
  system('New York', ['NewYork', 'NewYorkMedium', 'NewYorkLarge', 'NewYorkSmall', 'New York Medium', 'New York Large', 'New York Small']),
  system('DIN Alternate', ['DINAlternate']),
  system('DIN Condensed', ['DINCondensed']),
  system('DIN Pro', ['DINPro']),
  system('Avenir'),
  system('Avenir Next', ['AvenirNext']),
  system('Futura'),
  system('Gill Sans', ['GillSans']),
  system('Segoe UI'),
  system('Times New Roman', ['TimesNewRomanPSMT'], ['Tinos']),
  system('Times'),
  system('Georgia'),
  system('Cambria'),
  system('Palatino'),
  system('Courier New', [], ['Cousine']),
  system('Menlo'),
  system('Monaco'),
  system('Consolas'),
  system('SF Mono', ['SFMono']),
  system('Tinos'),
])

const norm = (value: string) => value.normalize('NFKC').replace(/[\s_-]+/g, '').toLowerCase()
const WEIGHT_WORDS: ReadonlyArray<readonly [string, number]> = [
  ['extrablack', 950], ['ultrablack', 950], ['extrabold', 800], ['ultrabold', 800],
  ['semibold', 600], ['demibold', 600], ['extralight', 200], ['ultralight', 200],
  ['hairline', 100], ['medium', 500], ['regular', 400], ['normal', 400], ['roman', 400],
  ['black', 900], ['heavy', 900], ['bold', 700], ['light', 300], ['thin', 100], ['book', 400],
]
export type StyleStretch = 'normal' | 'condensed' | 'expanded'
export type ParsedStyle = { weight?: number; italic: boolean; stretch: StyleStretch }

type StyleWord = readonly [string, 'weight' | 'italic' | StyleStretch, number?]
const STYLE_WORDS = ([
  ...WEIGHT_WORDS.map(([word, weight]) => [word, 'weight', weight] as const),
  ['italic', 'italic'], ['oblique', 'italic'],
  ['condensed', 'condensed'], ['narrow', 'condensed'],
  ['expanded', 'expanded'], ['extended', 'expanded'],
] satisfies StyleWord[]).sort((a, b) => b[0].length - a[0].length)

function consumeStyle(token: string): ParsedStyle | undefined {
  if (!token) return { italic: false, stretch: 'normal' }
  if (/^\d{1,4}$/.test(token)) {
    const weight = Number(token)
    if (weight >= 1 && weight <= 1000) return { weight, italic: false, stretch: 'normal' }
  }
  for (const [word, kind, value] of STYLE_WORDS) {
    const apply = (rest: ParsedStyle): ParsedStyle => {
      if (kind === 'weight') return { ...rest, weight: rest.weight ?? value }
      if (kind === 'italic') return { ...rest, italic: true }
      return { ...rest, stretch: rest.stretch === 'normal' ? kind : rest.stretch }
    }
    if (token === word) return apply({ italic: false, stretch: 'normal' })
    if (token.startsWith(word)) {
      const rest = consumeStyle(token.slice(word.length))
      if (rest) return apply(rest)
    }
    if (token.endsWith(word) && token.length > word.length) {
      const rest = consumeStyle(token.slice(0, -word.length))
      if (rest) return apply(rest)
    }
  }
  return undefined
}

const PARSED_STYLE_CACHE = new Map<string, ParsedStyle>()
const MAX_PARSED_STYLE_CACHE = 512

/** Whole-token style parse. "Missing Bold" is not a weight; "Bold" and "SemiBold" are. */
export function parseFontStyle(style: string): ParsedStyle {
  const cached = PARSED_STYLE_CACHE.get(style)
  if (cached) return cached
  const parsed = consumeStyle(norm(style)) ?? { italic: false, stretch: 'normal' }
  if (PARSED_STYLE_CACHE.size >= MAX_PARSED_STYLE_CACHE) PARSED_STYLE_CACHE.clear()
  PARSED_STYLE_CACHE.set(style, parsed)
  return parsed
}

export function recognizedFontStyle(style: string): boolean {
  if (!style.trim()) return true
  return consumeStyle(norm(style)) !== undefined
}

export type FontFaceInfo = {
  family: string
  style?: string
  postscript?: string
  weight?: number
  italic?: boolean
  variable?: boolean
  axes?: ReadonlyArray<{ tag: string; min: number; max: number; default?: number }>
}
export type StyleMatchKind = 'exact' | 'alias' | 'variable' | 'nearest'
export type StyleMatch<T> = { face: T; kind: StyleMatchKind; distance: number }

type Split = { family: string; style: string; entry?: CatalogFamily; rewritten?: string; recognized: boolean }

const SEPARATOR_RE = /[\s_-]/

function styleTailFolded(name: string, foldedName: string, foldedLabel: string): string | undefined {
  let nameIndex = 0
  let labelIndex = 0
  while (labelIndex < foldedLabel.length && nameIndex < foldedName.length) {
    if (SEPARATOR_RE.test(foldedName[nameIndex]!)) { nameIndex++; continue }
    if (SEPARATOR_RE.test(foldedLabel[labelIndex]!)) { labelIndex++; continue }
    if (foldedName[nameIndex] !== foldedLabel[labelIndex]) return undefined
    nameIndex++; labelIndex++
  }
  if (labelIndex !== foldedLabel.length) return undefined
  const rest = foldedName.slice(nameIndex).replace(/[\s_-]/g, '')
  if (rest && !SEPARATOR_RE.test(foldedName[nameIndex] ?? '') && !recognizedFontStyle(rest)) return undefined
  return name.slice(nameIndex).replace(/^[\s_-]+/, '')
}

function styleTail(name: string, label: string): string | undefined {
  return styleTailFolded(name, name.normalize('NFKC').toLowerCase(), label.normalize('NFKC').toLowerCase())
}

const CATALOG_EXACT_INDEX: ReadonlyMap<string, CatalogFamily> = (() => {
  const index = new Map<string, CatalogFamily>()
  for (const entry of FONT_CATALOG) {
    for (const label of [entry.family, ...entry.aliases]) {
      const key = norm(label)
      if (!index.has(key)) index.set(key, entry)
    }
  }
  return index
})()

export function catalogFamilyForKey(key: string): CatalogFamily | undefined {
  return CATALOG_EXACT_INDEX.get(key)
}

type PrefixCatalogRow = {
  readonly entry: CatalogFamily
  readonly foldedLabel: string
  readonly compactLabel: string
  readonly length: number
}

const CATALOG_PREFIX_ROWS: readonly PrefixCatalogRow[] = FONT_CATALOG
  .flatMap(entry => [entry.family, ...entry.aliases].map(label => {
    const foldedLabel = label.normalize('NFKC').toLowerCase()
    const compactLabel = foldedLabel.replace(/[\s_-]+/g, '')
    return { entry, foldedLabel, compactLabel, length: compactLabel.length }
  }))
  .sort((a, b) => b.length - a.length)

const CATALOG_PREFIX_BUCKETS: ReadonlyMap<string, readonly PrefixCatalogRow[]> = (() => {
  const buckets = new Map<string, PrefixCatalogRow[]>()
  for (const row of CATALOG_PREFIX_ROWS) {
    if (row.compactLabel.length < 2) continue
    const prefix = row.compactLabel.slice(0, 2)
    let list = buckets.get(prefix)
    if (!list) {
      list = []
      buckets.set(prefix, list)
    }
    list.push(row)
  }
  return buckets
})()

const CATALOG_SHORT_PREFIX_ROWS: readonly PrefixCatalogRow[] = CATALOG_PREFIX_ROWS.filter(row => row.compactLabel.length < 2)

const CATALOG_ENTRY_CACHE = new Map<string, { entry: CatalogFamily; style: string } | null>()
const MAX_CATALOG_ENTRY_CACHE = 4096

export function catalogEntryFor(name: string): { entry: CatalogFamily; style: string } | undefined {
  const cached = CATALOG_ENTRY_CACHE.get(name)
  if (cached !== undefined) return cached ?? undefined

  const foldedName = name.normalize('NFKC').toLowerCase()
  const compactName = foldedName.replace(/[\s_-]+/g, '')
  const exact = CATALOG_EXACT_INDEX.get(compactName)
  let result: { entry: CatalogFamily; style: string } | undefined
  if (exact) {
    result = { entry: exact, style: '' }
  } else {
    const bucket = compactName.length >= 2 ? CATALOG_PREFIX_BUCKETS.get(compactName.slice(0, 2)) : undefined
    if (bucket) {
      for (const row of bucket) {
        if (row.length > compactName.length || !compactName.startsWith(row.compactLabel)) continue
        const tail = styleTailFolded(name, foldedName, row.foldedLabel)
        if (tail !== undefined) {
          result = { entry: row.entry, style: tail }
          break
        }
      }
    }
    if (!result && CATALOG_SHORT_PREFIX_ROWS.length > 0) {
      for (const row of CATALOG_SHORT_PREFIX_ROWS) {
        if (!compactName.startsWith(row.compactLabel)) continue
        const tail = styleTailFolded(name, foldedName, row.foldedLabel)
        if (tail !== undefined) {
          result = { entry: row.entry, style: tail }
          break
        }
      }
    }
  }
  if (CATALOG_ENTRY_CACHE.size >= MAX_CATALOG_ENTRY_CACHE) CATALOG_ENTRY_CACHE.clear()
  CATALOG_ENTRY_CACHE.set(name, result ?? null)
  return result
}

type DescribedFace = ParsedStyle & { variable: boolean; axes?: FontFaceInfo['axes'] }
type IndexedFace<T> = { face: T; index: number; familyNorm: string; described: DescribedFace }
type FamilyRow = { family: string; folded: string; compact: string; length: number; first: number }
type FontIndex<T> = {
  byPostscript: Map<string, IndexedFace<T>[]>
  byFull: Map<string, IndexedFace<T>[]>
  byFamily: Map<string, IndexedFace<T>[]>
  defaultFace?: IndexedFace<T>
  familyBuckets: Map<string, FamilyRow[]>
  shortFamilies: FamilyRow[]
  matchCache: Map<string, StyleMatch<T> | null>
}
const FONT_INDEXES = new WeakMap<readonly FontFaceInfo[], FontIndex<FontFaceInfo>>()
const MAX_INDEX_MATCH_CACHE = 512

function pushFace<T>(map: Map<string, IndexedFace<T>[]>, key: string, item: IndexedFace<T>) {
  let list = map.get(key)
  if (!list) {
    list = []
    map.set(key, list)
  }
  list.push(item)
}

function fontIndex<T extends FontFaceInfo>(fonts: readonly T[]): FontIndex<T> {
  const cached = FONT_INDEXES.get(fonts)
  if (cached) return cached as unknown as FontIndex<T>
  const byPostscript = new Map<string, IndexedFace<T>[]>()
  const byFull = new Map<string, IndexedFace<T>[]>()
  const byFamily = new Map<string, IndexedFace<T>[]>()
  const families = new Map<string, FamilyRow>()
  let defaultFace: IndexedFace<T> | undefined
  for (let index = 0; index < fonts.length; index++) {
    const face = fonts[index]
    if (!face) continue
    const familyNorm = norm(face.family || '')
    const item: IndexedFace<T> = { face, index, familyNorm, described: describeFace(face) }
    const style = face.style || ''
    if (face.postscript) pushFace(byPostscript, norm(face.postscript), item)
    const full = norm(`${face.family} ${style}`)
    pushFace(byFull, full, item)
    if (/^(regular|normal|roman)$/i.test(style) && familyNorm !== full) pushFace(byFull, familyNorm, item)
    pushFace(byFamily, familyNorm, item)
    if (!families.has(face.family)) {
      const folded = face.family.normalize('NFKC').toLowerCase()
      const compact = folded.replace(/[\s_-]+/g, '')
      families.set(face.family, { family: face.family, folded, compact, length: familyNorm.length, first: index })
    }
    if (!defaultFace && (face as { id?: string }).id === 'default') defaultFace = item
  }
  const byLength = (a: FamilyRow, b: FamilyRow) => b.length - a.length || a.first - b.first
  const shortFamilies = [...families.values()].filter(row => row.compact.length < 2).sort(byLength)
  const familyBuckets = new Map<string, FamilyRow[]>()
  for (const row of families.values()) {
    if (row.compact.length < 2) continue
    const key = row.compact.slice(0, 2)
    let list = familyBuckets.get(key)
    if (!list) {
      list = []
      familyBuckets.set(key, list)
    }
    list.push(row)
  }
  for (const list of familyBuckets.values()) list.sort(byLength)
  const index: FontIndex<T> = {
    byPostscript, byFull, byFamily, defaultFace, familyBuckets, shortFamilies,
    matchCache: new Map(),
  }
  FONT_INDEXES.set(fonts, index as unknown as FontIndex<FontFaceInfo>)
  return index
}

function exactFace<T extends FontFaceInfo>(index: FontIndex<T>, name: string): T | undefined {
  const key = norm(name)
  const postscript = index.byPostscript.get(key)
  if (postscript) return postscript.length === 1 ? postscript[0].face : undefined
  const full = index.byFull.get(key)
  return full && full.length === 1 ? full[0].face : undefined
}

function splitRequest<T extends FontFaceInfo>(name: string, index: FontIndex<T>): Split | undefined {
  const catalog = catalogEntryFor(name)
  if (catalog) {
    const rewritten = catalog.style ? `${catalog.entry.family} ${catalog.style}` : catalog.entry.family
    return { family: catalog.entry.family, style: catalog.style, entry: catalog.entry, rewritten, recognized: recognizedFontStyle(catalog.style) }
  }
  const foldedName = name.normalize('NFKC').toLowerCase()
  const compactName = foldedName.replace(/[\s_-]+/g, '')
  const bucket = compactName.length >= 2 ? index.familyBuckets.get(compactName.slice(0, 2)) : undefined
  const rows: readonly FamilyRow[] = bucket
    ? (index.shortFamilies.length ? [...bucket, ...index.shortFamilies] : bucket)
    : index.shortFamilies
  for (const row of rows) {
    if (row.length > compactName.length || !compactName.startsWith(row.compact)) continue
    const tail = styleTailFolded(name, foldedName, row.folded)
    if (tail === undefined || !recognizedFontStyle(tail)) continue
    return { family: row.family, style: tail, recognized: true }
  }
}

function familyKeys(split: Split): Set<string> {
  const keys = new Set([norm(split.family)])
  if (split.entry) {
    keys.add(norm(split.entry.family))
    for (const alias of split.entry.aliases) keys.add(norm(alias))
  } else {
    const entry = catalogEntryFor(split.family)
    if (entry && !entry.style) {
      keys.add(norm(entry.entry.family))
      for (const alias of entry.entry.aliases) keys.add(norm(alias))
    }
  }
  return keys
}

function postscriptStyle(face: FontFaceInfo): string {
  const postscript = face.postscript || ''
  const key = norm(postscript)
  const family = norm(face.family)
  if (family && key.startsWith(family)) return key.slice(family.length)
  const dash = postscript.lastIndexOf('-')
  return dash >= 0 ? postscript.slice(dash + 1) : ''
}

function describeFace(face: FontFaceInfo): DescribedFace {
  const fromStyle = parseFontStyle(face.style || '')
  const fromPostscript = parseFontStyle(postscriptStyle(face))
  return {
    weight: face.weight ?? fromStyle.weight ?? fromPostscript.weight,
    italic: face.italic ?? (fromStyle.italic || fromPostscript.italic),
    stretch: fromStyle.stretch !== 'normal' ? fromStyle.stretch : fromPostscript.stretch,
    variable: !!face.variable || !!face.axes?.some(axis => axis.tag === 'wght'),
    axes: face.axes,
  }
}

function weightDistance(face: DescribedFace, weight: number): number | undefined {
  const axis = face.axes?.find(item => item.tag === 'wght')
  if (face.variable && axis && Number.isFinite(axis.min) && Number.isFinite(axis.max) && weight >= axis.min && weight <= axis.max) return 0
  if (face.weight === undefined || !Number.isFinite(face.weight)) return undefined
  return Math.abs(face.weight - weight)
}

function matchFontStyleUncached<T extends FontFaceInfo>(name: string, index: FontIndex<T>): StyleMatch<T> | undefined {
  const direct = exactFace(index, name)
  if (direct) return { face: direct, kind: 'exact', distance: 0 }
  const split = splitRequest(name, index)
  if (!split) return undefined
  if (split.rewritten && norm(split.rewritten) !== norm(name)) {
    const aliased = exactFace(index, split.rewritten)
    if (aliased) return { face: aliased, kind: 'alias', distance: 0 }
  }
  if (!split.recognized) return undefined
  const keys = familyKeys(split)
  const want = parseFontStyle(split.style)
  const weight = want.weight ?? 400
  const matched = new Map<number, IndexedFace<T>>()
  for (const key of keys) {
    for (const item of index.byFamily.get(key) ?? []) matched.set(item.index, item)
  }
  if (!matched.size) return undefined
  let candidates = [...matched.values()].sort((a, b) => a.index - b.index)
  candidates = candidates.filter(item => item.described.italic === want.italic)
  if (!candidates.length) return undefined
  const stretched = candidates.filter(item => item.described.stretch === want.stretch)
  if (!stretched.length) return undefined
  candidates = stretched
  const scored: { item: IndexedFace<T>; distance: number }[] = []
  for (const item of candidates) {
    const distance = weightDistance(item.described, weight)
    if (distance !== undefined) scored.push({ item, distance })
  }
  if (!scored.length) return undefined
  let best = Infinity
  for (const entry of scored) if (entry.distance < best) best = entry.distance
  const winners = scored.filter(item => item.distance === best)
  const staticWeight = winners.filter(item => item.distance === 0 && !item.item.described.variable && item.item.described.weight === weight)
  const chosen = staticWeight.length === 1 ? staticWeight : winners.length === 1 ? winners : winners.filter(item => item.item.described.variable && item.distance === 0)
  if (chosen.length !== 1) return undefined
  const winner = chosen[0]!
  const covered = winner.distance === 0 && winner.item.described.variable && !!winner.item.described.axes?.some(axis => axis.tag === 'wght' && weight >= axis.min && weight <= axis.max)
  return { face: winner.item.face, distance: winner.distance, kind: covered && split.style ? 'variable' : 'nearest' }
}

/** Exact identity first. Localized alias spellings (e.g. zh-CN YaHei -> Microsoft YaHei) count as
 * exact. A variable face whose wght axis covers a named style is the next
 * choice. Nearest static weight is reported but is not an automatic match. */
export function matchFontStyle<T extends FontFaceInfo>(name: string, fonts: readonly T[]): StyleMatch<T> | undefined {
  const index = fontIndex(fonts)
  if (index.matchCache.has(name)) return index.matchCache.get(name) ?? undefined
  const result = matchFontStyleUncached(name, index)
  if (index.matchCache.size >= MAX_INDEX_MATCH_CACHE) index.matchCache.clear()
  index.matchCache.set(name, result ?? null)
  return result
}

/** Installed-face resolution used when matching a document's original names.
 * Nearest static weights stay in the missing-font list until the user confirms. */
export function resolveListedFace<T extends FontFaceInfo>(name: string, fonts: readonly T[]): T | undefined {
  const hit = matchFontStyle(name, fonts)
  // Distance 0 is a real weight-class or axis hit. A nonzero distance is only
  // a suggestion: Black must not silently become Bold.
  if (!hit || (hit.kind === 'nearest' && hit.distance !== 0)) return undefined
  return hit.face
}

export type SuggestionKind = 'exact' | 'alias' | 'variable' | 'nearest' | 'substitute' | 'builtin'
/** `family` names the bundled face behind a `substitute` suggestion that still
 * has to be loaded into the document (regional Noto Sans CJK). */
export type FontSuggestion<T> = { face?: T; fontId?: string; family?: string; kind: SuggestionKind; distance: number; scripts: readonly FontScript[] }

const compactFontName = (value: string) => value.normalize('NFKC').replace(/[\s_-]+/g, '').toLowerCase()

/** The package ships ABeeZee Regular and Italic. Keep other cuts unmatched. */
export function unshippedAbeezeeFace(name: string): boolean {
  const compact = compactFontName(name)
  if (!compact.startsWith('abeezee')) return false
  return compact !== 'abeezee' && compact !== 'abeezeeregular' && compact !== 'abeezeenormal' &&
    compact !== 'abeezeeroman' && compact !== 'abeezeeitalic'
}

export function abeezeeAbsentFaceDiagnosis(name: string): string | undefined {
  if (!unshippedAbeezeeFace(name)) return
  return `字体 ${name} 没有同名随包文件。不能把 Regular 或 Italic 的换行当成这个请求的结果。文字已保留，显示用当前回退。`
}

export function suggestFontFace<T extends FontFaceInfo & { id?: string }>(name: string, fonts: readonly T[]): FontSuggestion<T> {
  const entry = catalogEntryFor(name)?.entry
  const scripts = entry?.scripts ?? []
  const hit = matchFontStyle(name, fonts)
  // A nearest Regular face is a different request. Do not offer its advances.
  if (hit && !unshippedAbeezeeFace(name) && (hit.kind !== 'nearest' || hit.distance < 1000)) {
    return { face: hit.face, fontId: hit.face.id, kind: hit.kind, distance: hit.distance, scripts }
  }
  const index = fontIndex(fonts)
  const substitutes = entry?.substitutes ?? []
  const labelsFor = (substitute: string) => {
    const substituteEntry = FONT_CATALOG.find(item => item.family === substitute)
    return substituteEntry ? [substituteEntry.family, ...substituteEntry.aliases] : [substitute]
  }
  // 1. A face the document already owns wins: never embed a bundled 10 MiB file
  // when the same script face is already installed. The built-in default
  // family is checked last so a regional request is not answered by SC first.
  const builtinFamily = norm(BUNDLED_NOTO_SANS_SC.family)
  for (const substitute of substitutes) {
    if (norm(substitute) === builtinFamily) continue
    for (const label of labelsFor(substitute)) {
      const face = exactFace(index, label) ?? index.byFamily.get(norm(label))?.[0]?.face
      if (face) return { face, fontId: face.id, kind: 'substitute', distance: 1000, scripts }
    }
  }
  // 2. A bundled regional Noto Sans CJK face for this script can be loaded on
  // confirmation; its id is the shipped file digest.
  for (const substitute of substitutes) {
    const bundled = bundledCjkFaceForFamily(substitute)
    if (bundled) return { fontId: bundledCjkFontId(bundled), family: bundled.family, kind: 'substitute', distance: 1000, scripts }
  }
  // 3. The portable built-in SC face is the last resort for any CJK name.
  for (const substitute of substitutes) {
    if (norm(substitute) !== builtinFamily) continue
    for (const label of labelsFor(substitute)) {
      const face = exactFace(index, label) ?? index.byFamily.get(norm(label))?.[0]?.face
      if (face) return { face, fontId: face.id, kind: 'substitute', distance: 1000, scripts }
    }
  }
  const builtin = index.defaultFace?.face ?? index.byFamily.get(builtinFamily)?.[0]?.face
  return { face: builtin, fontId: builtin?.id ?? 'default', kind: 'builtin', distance: 1000, scripts }
}
