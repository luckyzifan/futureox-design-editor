import { expect, test } from 'vitest'
import { blank, defaultTextStyle, node } from './model'
import { emptySystem } from './design-system'
import { unmatchedSourceFonts } from './font-matching'
import { abeezeeAbsentFaceDiagnosis, catalogEntryFor, CJK_SUBSTITUTES, FONT_CATALOG, matchFontStyle, parseFontStyle, resolveListedFace, suggestFontFace, unshippedAbeezeeFace } from './font-catalog'
import { BUNDLED_CJK_FONTS, bundledCjkFontId } from './bundled-cjk-fonts'
import { applyFontSubstitutions, suggestDocumentFont } from './font-substitution'
import { svgFontFaceCss, cssFontStyle } from './svg-font-face'

const face = (family: string, style: string, extra: Record<string, unknown> = {}) => ({ family, style, postscript: `${family.replace(/ /g, '')}-${style.replace(/ /g, '')}`, ...extra })

test('style tokens recognize weight and italic without treating unknown words as bold', () => {
  expect(parseFontStyle('SemiBold Italic')).toMatchObject({ weight: 600, italic: true, stretch: 'normal' })
  expect(parseFontStyle('Condensed Bold')).toMatchObject({ weight: 700, stretch: 'condensed', italic: false })
  expect(parseFontStyle('Black')).toMatchObject({ weight: 900, italic: false })
  expect(parseFontStyle('700')).toMatchObject({ weight: 700 })
  expect(parseFontStyle('Missing Bold').weight).toBeUndefined()
  expect(catalogEntryFor('Noto Sans SC Bold')?.entry.family).toBe('Noto Sans SC')
  expect(catalogEntryFor('Internal Sans')).toBeUndefined()
  expect(catalogEntryFor('ABeeZee')?.entry).toMatchObject({ family: 'ABeeZee', category: 'bundled' })
  expect(catalogEntryFor('ABeeZee-Regular')?.entry.family).toBe('ABeeZee')
  expect(catalogEntryFor('Inter')?.entry.category).toBe('bundled')
  expect(resolveListedFace('ABeeZee-Regular', [face('ABeeZee', 'Regular', { weight: 400 })])?.postscript).toBe('ABeeZee-Regular')
  expect(resolveListedFace('Inter-Regular', [face('Inter', 'Regular', { weight: 400 })])?.family).toBe('Inter')
})

test('aliases and variable axes match a face, and a different weight stays a suggestion', () => {
  const yahei = [face('Microsoft YaHei', 'Regular', { weight: 400 }), face('Microsoft YaHei', 'Bold', { weight: 700 })]
  expect(resolveListedFace('微软雅黑 Bold', yahei)?.style).toBe('Bold')
  expect(resolveListedFace('微软雅黑', yahei)?.style).toBe('Regular')
  expect(resolveListedFace('PingFang SC', yahei)).toBeUndefined()
  const inter = [
    face('Inter', 'Regular', { weight: 400 }),
    face('Inter', 'Bold', { weight: 700 }),
    face('Inter', 'Italic', { weight: 400, italic: true }),
  ]
  expect(resolveListedFace('Inter Black', inter)).toBeUndefined()
  expect(matchFontStyle('Inter Black', inter)?.face.style).toBe('Bold')
  expect(resolveListedFace('Inter 700', inter)?.style).toBe('Bold')
  expect(resolveListedFace('Inter Italic', inter)?.style).toBe('Italic')
  expect(matchFontStyle('Inter', [inter[1]!, inter[2]!])?.face.style).toBe('Bold')
  expect(resolveListedFace('Inter', [inter[1]!, inter[2]!])).toBeUndefined()
  const variable = face('Inter', 'Regular', { weight: 400, variable: true, axes: [{ tag: 'wght', min: 100, max: 900, default: 400 }] })
  expect(resolveListedFace('Inter Medium', [variable])?.family).toBe('Inter')
  expect(resolveListedFace('Inter Medium', [variable, inter[1]!])?.style).toBe('Regular')
  expect(matchFontStyle('Inter', [face('Inter', 'Light', { weight: 300 }), face('Inter', 'Medium', { weight: 500 })])).toBeUndefined()
})

test('an unshipped ABeeZee face is not offered as Regular line breaks', () => {
  const regular = face('ABeeZee', 'Regular', { weight: 400, id: 'abeezee' })
  expect(unshippedAbeezeeFace('ABeeZee Italic')).toBe(false)
  expect(unshippedAbeezeeFace('ABeeZee-Bold')).toBe(true)
  expect(unshippedAbeezeeFace('ABeeZee Regular')).toBe(false)
  expect(abeezeeAbsentFaceDiagnosis('ABeeZee-Bold')).toContain('没有同名随包文件')
  expect(abeezeeAbsentFaceDiagnosis('ABeeZee Italic')).toBeUndefined()
  expect(abeezeeAbsentFaceDiagnosis('ABeeZee')).toBeUndefined()
  const italic = face('ABeeZee', 'Italic', { weight: 400, id: 'abeezee-italic' })
  expect(resolveListedFace('ABeeZee Italic', [regular])).toBeUndefined()
  expect(resolveListedFace('ABeeZee Italic', [regular, italic])).toBe(italic)
  expect(resolveListedFace('ABeeZee Bold', [regular])).toBeUndefined()
  expect(suggestFontFace('ABeeZee Italic', [regular]).face).toBeUndefined()
  expect(suggestFontFace('ABeeZee Bold', [regular]).kind).toBe('builtin')
  expect(suggestFontFace('ABeeZee Bold', [regular]).face?.postscript).not.toBe('ABeeZee-Regular')
  expect(suggestFontFace('ABeeZee', [regular]).face?.postscript).toBe('ABeeZee-Regular')
})

test('CJK and web names suggest the built-in face until a real family is present', () => {
  const none: [] = []
  const tc = BUNDLED_CJK_FONTS.find(face => face.family === 'Noto Sans TC')!
  const ping = suggestDocumentFont('PingFang TC', none)
  expect(ping.kind).toBe('substitute')
  expect(ping.family).toBe('Noto Sans TC')
  expect(ping.fontId).toBe(bundledCjkFontId(tc))
  expect(suggestDocumentFont('思源黑体', none).fontId).toBe('default')
  expect(suggestFontFace('思源黑体', [{ id: 'default', family: 'Noto Sans SC', style: 'Regular', postscript: '' }]).kind).toMatch(/alias|exact|substitute/)
  expect(suggestDocumentFont('Inter', none).kind).toBe('builtin')
  const embedded = suggestDocumentFont('Arial', [face('Arimo', 'Regular', { id: 'arimo', weight: 400 }) as ReturnType<typeof face> & { id: string }])
  expect(embedded.fontId).toBe('arimo')
  expect(embedded.kind).toBe('substitute')
})

test('missing Traditional, Japanese and Korean names select their own bundled script face', () => {
  const id = (family: string) => bundledCjkFontId(BUNDLED_CJK_FONTS.find(face => face.family === family)!)
  for (const [name, family] of [
    ['PingFang TC', 'Noto Sans TC'],
    ['Microsoft JhengHei', 'Noto Sans TC'],
    ['Heiti TC', 'Noto Sans TC'],
    ['Hiragino Sans', 'Noto Sans JP'],
    ['MS Gothic', 'Noto Sans JP'],
    ['Malgun Gothic', 'Noto Sans KR'],
    ['Apple SD Gothic Neo', 'Noto Sans KR'],
    ['Noto Sans JP', 'Noto Sans JP'],
    ['Noto Sans KR', 'Noto Sans KR'],
    ['Noto Sans HK', 'Noto Sans HK'],
  ] as const) {
    const suggestion = suggestDocumentFont(name, [])
    expect(suggestion.kind, name).toBe('substitute')
    expect(suggestion.family, name).toBe(family)
    expect(suggestion.fontId, name).toBe(id(family))
  }
  // The built-in SC default still answers simplified Chinese requests.
  expect(suggestDocumentFont('PingFang SC', []).fontId).toBe('default')
  expect(suggestDocumentFont('Microsoft YaHei', []).fontId).toBe('default')
  // A regional face already present in the document is preferred over a load.
  const hk = { id: 'hk-doc', family: 'Noto Sans HK', style: 'Regular', postscript: 'NotoSansHK-Regular', weight: 400 }
  expect(suggestDocumentFont('PingFang TC', [hk]).fontId).toBe('hk-doc')
})

test('each CJK script keeps an explicit fallback order and never defaults to SC first', () => {
  expect(CJK_SUBSTITUTES.tc).toEqual(['Noto Sans TC', 'Noto Sans HK', 'Noto Sans SC'])
  expect(CJK_SUBSTITUTES.jp).toEqual(['Noto Sans JP', 'Noto Sans SC'])
  expect(CJK_SUBSTITUTES.kr).toEqual(['Noto Sans KR', 'Noto Sans SC'])
  expect(CJK_SUBSTITUTES.sc).toEqual(['Noto Sans SC'])
  const chain = (family: string) => FONT_CATALOG.find(item => item.family === family)!.substitutes
  expect(chain('PingFang TC')).toEqual(['PingFang TC', 'Noto Sans TC', 'Noto Sans HK', 'Noto Sans SC'])
  expect(chain('Noto Sans HK')).toEqual(['Noto Sans HK', 'Noto Sans TC', 'Noto Sans SC'])
  expect(chain('Noto Sans JP')).toEqual(['Noto Sans JP', 'Noto Sans SC'])
  expect(chain('Malgun Gothic')).toEqual(['Malgun Gothic', 'Noto Sans KR', 'Noto Sans SC'])
  // A pan-CJK fallback family keeps the simplified chain ahead of TC/JP/KR.
  expect(chain('Droid Sans Fallback')).toEqual(['Droid Sans Fallback', 'Noto Sans SC'])
})

test('Chinese design-file aliases, macOS system faces, and newly bundled families resolve in FONT_CATALOG', () => {
  expect(catalogEntryFor('Source Han Sans CN-Medium')).toMatchObject({
    entry: { family: 'Noto Sans SC', category: 'bundled' },
    style: 'Medium',
  })
  expect(catalogEntryFor('思源黑体CN Bold')?.entry.family).toBe('Noto Sans SC')
  expect(catalogEntryFor('HarmonyOS_Sans_SC_Bold')).toMatchObject({
    entry: { family: 'HarmonyOS Sans SC', category: 'cjk' },
    style: 'Bold',
  })
  expect(catalogEntryFor('Alibaba PuHuiTi-Medium')).toMatchObject({
    entry: { family: 'Alibaba PuHuiTi', category: 'cjk' },
    style: 'Medium',
  })
  expect(catalogEntryFor('YouSheBiaoTiHei')?.entry.category).toBe('cjk')
  expect(catalogEntryFor('MiSans Bold')?.entry.family).toBe('MiSans')
  expect(suggestDocumentFont('HarmonyOS_Sans_SC_Bold', []).fontId).toBe('default')
  expect(suggestDocumentFont('Alibaba PuHuiTi-Bold', []).fontId).toBe('default')

  for (const name of ['Barlow-Medium', 'IBMPlexSerif-Regular', 'Schibsted Grotesk Medium', 'Cinzel-Regular', 'Arimo Bold', 'Cousine Regular']) {
    expect(catalogEntryFor(name)?.entry.category, name).toBe('bundled')
  }
  expect(catalogEntryFor('SFProText-Semibold')).toMatchObject({ entry: { family: 'SF Pro', category: 'system' }, style: 'Semibold' })
  expect(catalogEntryFor('NewYorkMedium-Regular')?.entry.family).toBe('New York')
  expect(catalogEntryFor('DINPro-Medium')).toMatchObject({ entry: { family: 'DIN Pro', category: 'system' }, style: 'Medium' })
  expect(catalogEntryFor('DIN Alternate-Bold')?.entry.family).toBe('DIN Alternate')
})

test('confirming a built-in substitute clears the missing warning and keeps the other run', () => {
  const doc = blank('缺失字体')
  doc.schemaVersion = 4
  const text = node('text', 0, 0, 200, 40)
  text.text = '甲乙'
  text.textStyle = { ...defaultTextStyle(), weight: 700 }
  text.textRuns = [{ start: 0, end: 1, weight: 300 }]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: 'PingFang SC', runs: { 0: 'PingFang SC Light' } } } }
  const locked = node('text', 0, 40, 80, 20)
  locked.text = '锁'
  locked.locked = true
  locked.textStyle = defaultTextStyle()
  doc.nodes[locked.id] = locked
  doc.pages[0].children.push(locked.id)
  doc.designSystem.fontSources = { ...doc.designSystem.fontSources, [locked.id]: { style: 'Microsoft YaHei' } }
  expect(unmatchedSourceFonts(doc, text)).toEqual(['PingFang SC', 'PingFang SC Light'])
  const applied = applyFontSubstitutions(doc, [
    { name: 'PingFang SC', fontId: 'default' },
    { name: 'PingFang SC Light', fontId: 'default' },
  ])
  expect(applied.changedNodes).toBe(1)
  expect(text.textStyle?.fontId).toBe('default')
  expect(text.textStyle?.weight).toBe(700)
  expect(text.textRuns?.[0].fontId).toBe('default')
  expect(text.textRuns?.[0].weight).toBe(300)
  expect(unmatchedSourceFonts(doc, text)).toEqual([])
  expect(doc.designSystem?.fontSources?.[text.id].style).toBe('PingFang SC')
  expect(doc.designSystem?.fontSources?.[text.id].resolved).toEqual(['PingFang SC Light', 'PingFang SC'])
  expect(unmatchedSourceFonts(doc, locked)).toEqual(['Microsoft YaHei'])
})

test('a style-only instance override does not retarget an inherited source run', () => {
  const doc = blank('继承')
  doc.schemaVersion = 4
  const owner = node('frame', 0, 0, 20, 20)
  owner.instance = { componentId: 'component', overrides: { label: { textStyle: defaultTextStyle() } }, propertyValues: {} }
  const text = node('text', 0, 0, 40, 20)
  text.text = '甲'
  text.textStyle = defaultTextStyle()
  text.textRuns = [{ start: 0, end: 1 }]
  text.instanceOrigin = { owner: owner.id, key: 'label', source: 'component' }
  doc.nodes = { [owner.id]: owner, [text.id]: text }
  doc.pages[0].children = [owner.id]
  doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: 'PingFang SC', runs: { 0: 'PingFang SC Light' } } } }
  const applied = applyFontSubstitutions(doc, [{ name: 'PingFang SC', fontId: 'default' }, { name: 'PingFang SC Light', fontId: 'default' }])
  expect(applied.deferredInherited).toBe(1)
  expect(applied.changedNodes).toBe(0)
  expect(text.textStyle?.fontId).toBe('default')
  expect(text.textRuns?.[0].fontId).toBeUndefined()
  expect(unmatchedSourceFonts(doc, text)).toEqual(['PingFang SC', 'PingFang SC Light'])
})

test('a missing font id is rejected and a locked layer is not rewritten', () => {
  const doc = blank('拒绝')
  doc.schemaVersion = 4
  const text = node('text', 0, 0, 40, 20)
  text.text = '甲'
  text.textStyle = defaultTextStyle()
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: 'Inter' } } }
  expect(() => applyFontSubstitutions(doc, [{ name: 'Inter', fontId: 'not-installed' }])).toThrow(/字体资源不存在/)
  expect(text.textStyle?.fontId).toBe('default')
  expect(unmatchedSourceFonts(doc, text)).toEqual(['Inter'])
})

test('editable SVG face rules name weight and italic and still accept the previous rule', () => {
  expect(cssFontStyle('Source Italic')).toBe('italic')
  expect(cssFontStyle('Source Sans')).toBe('normal')
  const variable = svgFontFaceCss('Noto Sans SC', 'AAAA', 'font/ttf', 'truetype', { variable: true, axes: [{ tag: 'wght', min: 100, max: 900 }] })
  expect(variable).toContain('font-style:normal;')
  expect(variable).toContain('font-weight:100 900;')
  expect(variable).toContain('data:font/ttf;base64,AAAA')
  const legacy = svgFontFaceCss('Poppins Bold', 'AAAA', 'font/ttf', 'truetype', undefined, true)
  expect(legacy).toBe('@font-face{font-family:"\\50 \\6f \\70 \\70 \\69 \\6e \\73 \\20 \\42 \\6f \\6c \\64 ";src:url("data:font/ttf;base64,AAAA") format("truetype");}')
  expect(svgFontFaceCss('Source Italic', 'AAAA', 'font/otf', 'opentype', { weight: 400, italic: true })).toContain('font-style:italic;font-weight:400;')
})
