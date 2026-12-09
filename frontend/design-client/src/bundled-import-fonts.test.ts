import { expect, test } from 'vitest'
import { blank, defaultTextStyle, node } from './model'
import { emptySystem } from './design-system'
import { abeezeeLineBreakDiagnostic, bundledTypefaceOptions, fontDigestDiagnostic, loadBundledTypeface, matchBundledImportFonts, retainedFontWarnings, selectBundledImportFace } from './bundled-import-fonts'
import { applyMatchedFonts } from './font-matching'

test('every selectable face validates its shipped bytes and typography names', async () => {
  expect(new Set(bundledTypefaceOptions.map(face => face.label)).size).toBe(bundledTypefaceOptions.length)
  for (const { id, label } of bundledTypefaceOptions) {
    const font = await loadBundledTypeface(id, new AbortController().signal)
    expect(font.postscript, label).toBeTruthy()
    expect(font.index, label).toBe(0)
  }
})

test('Inter, ABeeZee, and Poppins import names attach the bundled files', async () => {
  const doc = blank('字体')
  const text = node('text', 0, 0, 120, 32)
  text.text = 'Ag'
  text.textStyle = defaultTextStyle()
  doc.nodes = { [text.id]: text }
  const fontSources: NonNullable<ReturnType<typeof emptySystem>['fontSources']> = { [text.id]: { style: 'Inter Regular' } }
  doc.designSystem = { ...emptySystem(), fontSources }
  const abeezee = node('text', 0, 20, 80, 24)
  abeezee.text = 'Bee'
  abeezee.textStyle = defaultTextStyle()
  doc.nodes[abeezee.id] = abeezee
  const poppins = node('text', 0, 40, 80, 24)
  poppins.text = 'Hi'
  poppins.textStyle = defaultTextStyle()
  doc.nodes[poppins.id] = poppins
  fontSources[abeezee.id] = { style: 'ABeeZee Regular' }
  fontSources[poppins.id] = { style: 'Poppins' }
  const matched = await matchBundledImportFonts(doc)
  expect(matched.families).toEqual(expect.arrayContaining(['Inter', 'ABeeZee', 'Poppins']))
  expect(text.textStyle.fontId).toMatch(/^[0-9a-f]{64}-0$/)
  expect(poppins.textStyle.fontId).toMatch(/^[0-9a-f]{64}-0$/)
  expect(matched.missing).not.toContain('Inter Regular')
  expect(abeezee.textStyle.fontId).toMatch(/^[0-9a-f]{64}-0$/)
  expect(doc.fonts?.[abeezee.textStyle.fontId!].family).toContain('ABeeZee')
  expect(matched.missing).not.toContain('ABeeZee Regular')
  expect(doc.fonts?.[text.textStyle.fontId!].family).toContain('Inter')
  const italic = node('text', 0, 60, 80, 24)
  italic.text = 'It'
  italic.textStyle = defaultTextStyle()
  doc.nodes[italic.id] = italic
  fontSources[italic.id] = { style: 'Poppins BoldItalic' }
  const again = await matchBundledImportFonts(doc)
  expect(again.missing).not.toContain('Poppins BoldItalic')
  expect(again.substitutions.some(item => item.from === 'Poppins BoldItalic')).toBe(false)
  expect(doc.fonts?.[italic.textStyle.fontId!].postscript).toBe('Poppins-BoldItalic')
})

test('a FIG digest selects that file and a different cut stays unmatched', async () => {
  const v2 = '45dc28c425c3ee2237440bf9cb926753c5aa3b5c'
  const v4 = '45e4d582cbb4dab2bbad3f624fad9ae567c66547'
  expect(selectBundledImportFace('Poppins Bold', v2)?.sha.startsWith('b8b92424')).toBe(true)
  expect(selectBundledImportFace('Poppins Bold', v4)?.postscript).toBe('Poppins-Bold')
  expect(selectBundledImportFace('Poppins Bold')?.sha1).toBe(v4)
  const interDigest = 'd483e2c7f8032c6638d047167efbeba0030f0649'
  const unknownDigest = '0'.repeat(40)
  expect(selectBundledImportFace('Inter Regular', interDigest)?.file).toBe('inter/v3.19/Inter.ttf')
  expect(selectBundledImportFace('Inter Regular')?.postscript).toBe('Inter-Regular')
  expect(selectBundledImportFace('Inter Regular', unknownDigest)).toBeUndefined()
  const doc = blank('摘要')
  const text = node('text', 0, 0, 120, 32)
  text.text = 'Back to Home'
  text.textStyle = defaultTextStyle()
  doc.nodes = { [text.id]: text }
  doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: 'Poppins Bold', digest: v2 } } }
  const matched = await matchBundledImportFonts(doc)
  expect(matched.digestMismatches).toEqual([])
  expect(matched.substitutions).toEqual([])
  expect(text.textStyle.fontId).toBe('b8b92424acfd9581c9dd74723a5627b6a5882a643b2148bd0463e9cd077d3728-0')
  const unknown = blank('无摘要文件')
  const inter = node('text', 0, 0, 80, 24)
  inter.text = 'ABC'
  inter.textStyle = defaultTextStyle()
  unknown.nodes = { [inter.id]: inter }
  unknown.designSystem = { ...emptySystem(), fontSources: { [inter.id]: { style: 'Inter Regular', digest: unknownDigest } } }
  const missed = await matchBundledImportFonts(unknown)
  expect(missed.digestMismatches).toEqual([{ name: 'Inter Regular', digest: unknownDigest }])
  expect(inter.textStyle?.fontId ?? 'default').toBe('default')
  expect(Object.values(unknown.fonts || {}).some(face => face.postscript === 'Inter-Regular')).toBe(false)
  expect(fontDigestDiagnostic('Inter Regular', unknownDigest)).toContain('不能把同名的另一个文件')
  const blocked = blank('同名')
  const bold = node('text', 0, 0, 80, 24)
  bold.text = 'B'
  bold.textStyle = defaultTextStyle()
  blocked.nodes = { [bold.id]: bold }
  blocked.designSystem = { ...emptySystem(), fontSources: { [bold.id]: { style: 'Poppins Bold', digest: v2 } } }
  applyMatchedFonts(blocked, new Map([['Poppins Bold', { id: 'name-only', resource: { family: 'Poppins Bold', data: 'QQ==', index: 0 } }]]))
  expect(bold.textStyle?.fontId ?? 'default').toBe('default')
})

test('ABeeZee Italic attaches its exact file and missing cuts stay unmatched', async () => {
  expect(selectBundledImportFace('ABeeZee')?.postscript).toBe('ABeeZee-Regular')
  expect(selectBundledImportFace('ABeeZee Regular')?.style).toBe('Regular')
  expect(selectBundledImportFace('ABeeZee Italic')?.postscript).toBe('ABeeZee-Italic')
  expect(selectBundledImportFace('ABeeZee-Italic')?.style).toBe('Italic')
  expect(abeezeeLineBreakDiagnostic('ABeeZee Italic')).toBeUndefined()
  expect(abeezeeLineBreakDiagnostic('ABeeZee Bold Italic')).toContain('没有同名随包文件')
  expect(abeezeeLineBreakDiagnostic('ABeeZee')).toBeUndefined()
  const doc = blank('斜体')
  const text = node('text', 0, 0, 200, 80)
  text.text = 'Poster title'
  text.textStyle = defaultTextStyle()
  doc.nodes = { [text.id]: text }
  doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: 'ABeeZee Italic' } } }
  const matched = await matchBundledImportFonts(doc)
  expect(matched.substitutions).toEqual([])
  expect(matched.missing).toEqual([])
  expect(doc.fonts?.[doc.nodes[text.id].textStyle!.fontId]?.postscript).toBe('ABeeZee-Italic')
})

test('a matched family warning is case-insensitive, and a missing face keeps it', () => {
  const warning = '字体 poppins 尚需匹配，已保留文字内容'
  expect(retainedFontWarnings([warning, '其他'], { families: ['Poppins'], missing: [], substitutions: [] })).toEqual(['其他'])
  expect(retainedFontWarnings([warning], { families: ['Poppins'], missing: ['Poppins Light'], substitutions: [] })).toEqual([warning])
  expect(retainedFontWarnings(['字体 ABeeZee 尚需匹配，已保留文字内容'], {
    families: [], missing: [], substitutions: [{ from: 'ABeeZee-Regular' }],
  })).toEqual([])
})

test('verified font memoization isolates caller mutations and still rejects tampered bytes after warm cache', async () => {
  const first = blank('First')
  const t1 = node('text', 0, 0, 100, 24)
  t1.text = 'Hello'
  t1.textStyle = defaultTextStyle()
  first.nodes = { [t1.id]: t1 }
  first.designSystem = { ...emptySystem(), fontSources: { [t1.id]: { style: 'Inter Regular' } } }
  await matchBundledImportFonts(first)
  const fontId = t1.textStyle.fontId!
  const originalData = first.fonts![fontId].data
  first.fonts![fontId].data = 'mutated'

  const second = blank('Second')
  const t2 = node('text', 0, 0, 100, 24)
  t2.text = 'World'
  t2.textStyle = defaultTextStyle()
  second.nodes = { [t2.id]: t2 }
  second.designSystem = { ...emptySystem(), fontSources: { [t2.id]: { style: 'Inter Regular' } } }
  await matchBundledImportFonts(second)
  expect(second.fonts![fontId].data).toBe(originalData)

  const tampered = blank('Tampered')
  const t3 = node('text', 0, 0, 100, 24)
  t3.text = 'Bad'
  t3.textStyle = defaultTextStyle()
  tampered.nodes = { [t3.id]: t3 }
  tampered.designSystem = { ...emptySystem(), fontSources: { [t3.id]: { style: 'Inter Regular' } } }
  const res = await matchBundledImportFonts(tampered, async () => new Uint8Array([1, 2, 3, 4]))
  expect(res.changed).toBe(0)
  expect(tampered.fonts?.[fontId]).toBeUndefined()
  expect(res.missing).toContain('Inter Regular')
})

test('expanded Figma/Sketch variable font families match natively without false weight-substitution warnings', async () => {
  const doc = blank('Expanded Built-in Fonts')
  const cases = [
    { source: 'Roboto SemiBold', expectedFamily: 'Roboto', expectedPostscript: 'Roboto-Regular' },
    { source: 'Roboto Bold Italic', expectedFamily: 'Roboto', expectedPostscript: 'Roboto-Italic' },
    { source: 'Open Sans Light', expectedFamily: 'Open Sans', expectedPostscript: 'OpenSans-Regular' },
    { source: 'Montserrat ExtraBold', expectedFamily: 'Montserrat', expectedPostscript: 'Montserrat-Thin' },
    { source: 'Source Sans Pro Medium', expectedFamily: 'Source Sans 3', expectedPostscript: 'SourceSans3-Roman' },
    { source: 'DM Sans Bold', expectedFamily: 'DM Sans', expectedPostscript: 'DMSans-9ptRegular' },
    { source: 'Plus Jakarta Sans SemiBold', expectedFamily: 'Plus Jakarta Sans', expectedPostscript: 'PlusJakartaSans-Regular' },
    { source: 'Nunito Bold', expectedFamily: 'Nunito', expectedPostscript: 'Nunito-ExtraLight' },
    { source: 'Playfair Display Italic', expectedFamily: 'Playfair Display', expectedPostscript: 'PlayfairDisplay-Italic' },
    { source: 'Lora Medium Italic', expectedFamily: 'Lora', expectedPostscript: 'Lora-Italic' },
    { source: 'JetBrains Mono Bold', expectedFamily: 'JetBrains Mono', expectedPostscript: 'JetBrainsMono-Regular' },
    { source: 'Roboto Mono Medium', expectedFamily: 'Roboto Mono', expectedPostscript: 'RobotoMono-Regular' },
    { source: 'Oswald SemiBold', expectedFamily: 'Oswald', expectedPostscript: 'Oswald-Regular' },
    { source: 'Work Sans SemiBold', expectedFamily: 'Work Sans', expectedPostscript: 'WorkSans-Regular' },
    { source: 'Manrope Bold', expectedFamily: 'Manrope', expectedPostscript: 'Manrope-ExtraLight' },
    { source: 'Raleway Light', expectedFamily: 'Raleway', expectedPostscript: 'Raleway-Thin' },
    { source: 'DejaVu Serif', expectedFamily: 'DejaVu Serif', expectedPostscript: 'DejaVuSerif' },
  ]
  const fontSources: NonNullable<ReturnType<typeof emptySystem>['fontSources']> = {}
  const nodesBySource = new Map<string, ReturnType<typeof node>>()
  for (let i = 0; i < cases.length; i++) {
    const t = node('text', 0, i * 28, 180, 24)
    t.text = cases[i].source
    t.textStyle = defaultTextStyle()
    doc.nodes[t.id] = t
    fontSources[t.id] = { style: cases[i].source }
    nodesBySource.set(cases[i].source, t)
  }
  doc.designSystem = { ...emptySystem(), fontSources }
  const matched = await matchBundledImportFonts(doc)
  expect(matched.missing).toEqual([])
  expect(matched.substitutions).toEqual([])
  for (const item of cases) {
    const t = nodesBySource.get(item.source)!
    const fontId = t.textStyle!.fontId
    expect(fontId, item.source).toMatch(/^[0-9a-f]{64}-0$/)
    expect(doc.fonts?.[fontId]?.postscript, item.source).toBe(item.expectedPostscript)
    expect(matched.families).toContain(item.expectedFamily)
  }
})

test('26 additional bundled OFL families match natively (including Sketch/FIG PostScript names) while protecting CJK and condensed prefixes', async () => {
  // Prefix protection: the SC default and unrelated Noto cuts must never be
  // hijacked by Latin/normal cuts. TC/JP/KR have their own shipped assets.
  for (const protectedName of [
    'Noto Sans SC',
    'Noto Sans SC Bold',
    'Noto Sans CJK SC',
    'Noto Serif SC Regular',
    'Noto Sans Mono',
    'Barlow Condensed Bold',
    'PT Sans Narrow',
    'Inter Tight Medium',
  ]) {
    expect(selectBundledImportFace(protectedName), protectedName).toBeUndefined()
  }
  // Bundled CJK faces match their own names and never capture unrelated families.
  expect(selectBundledImportFace('Noto Sans TC')?.postscript).toBe('NotoSansTC-Thin')
  expect(selectBundledImportFace('Noto Sans JP Medium')?.family).toBe('Noto Sans JP')
  expect(selectBundledImportFace('Noto Sans KR Bold')?.postscript).toBe('NotoSansKR-Thin')
  expect(selectBundledImportFace('PingFang TC')).toBeUndefined()
  expect(selectBundledImportFace('Source Han Sans JP')).toBeUndefined()

  const batch1 = [
    { source: 'Barlow-Medium', expectedFamily: 'Barlow', expectedPostscript: 'Barlow-Medium' },
    { source: 'IBMPlexSans-BoldItalic', expectedFamily: 'IBM Plex Sans', expectedPostscript: 'IBMPlexSans-Italic' },
    { source: 'IBM Plex Serif Light', expectedFamily: 'IBM Plex Serif', expectedPostscript: 'IBMPlexSerif-Light' },
    { source: 'IBMPlexSerif-Regular', expectedFamily: 'IBM Plex Serif', expectedPostscript: 'IBMPlexSerif-Regular' },
    { source: 'Schibsted Grotesk Medium', expectedFamily: 'Schibsted Grotesk', expectedPostscript: 'SchibstedGrotesk-Regular' },
    { source: 'Cinzel-Regular', expectedFamily: 'Cinzel', expectedPostscript: 'Cinzel-Regular' },
    { source: 'Lato Bold', expectedFamily: 'Lato', expectedPostscript: 'Lato-Bold' },
    { source: 'Rubik SemiBold', expectedFamily: 'Rubik', expectedPostscript: 'Rubik-Light' },
    { source: 'Mulish Medium', expectedFamily: 'Mulish', expectedPostscript: 'Mulish-ExtraLight' },
    { source: 'Karla Bold Italic', expectedFamily: 'Karla', expectedPostscript: 'Karla-Italic' },
    { source: 'Fira Sans SemiBold', expectedFamily: 'Fira Sans', expectedPostscript: 'FiraSans-SemiBold' },
    { source: 'SourceCodePro-Medium', expectedFamily: 'Source Code Pro', expectedPostscript: 'SourceCodePro-ExtraLight' },
    { source: 'Space Grotesk Bold', expectedFamily: 'Space Grotesk', expectedPostscript: 'SpaceGrotesk-Light' },
    { source: 'Outfit SemiBold', expectedFamily: 'Outfit', expectedPostscript: 'Outfit-Thin' },
  ]
  const batch2 = [
    { source: 'Figtree Medium', expectedFamily: 'Figtree', expectedPostscript: 'Figtree-Light' },
    { source: 'Sora Bold', expectedFamily: 'Sora', expectedPostscript: 'Sora-Regular' },
    { source: 'Lexend Medium', expectedFamily: 'Lexend', expectedPostscript: 'Lexend-Regular' },
    { source: 'Archivo SemiBold', expectedFamily: 'Archivo', expectedPostscript: 'Archivo-SemiBold' },
    { source: 'Public Sans Bold', expectedFamily: 'Public Sans', expectedPostscript: 'PublicSans-Thin' },
    { source: 'PT Sans Bold', expectedFamily: 'PT Sans', expectedPostscript: 'PTSans-Bold' },
    { source: 'PT Serif Italic', expectedFamily: 'PT Serif', expectedPostscript: 'PTSerif-Italic' },
    { source: 'Arimo Bold', expectedFamily: 'Arimo', expectedPostscript: 'Arimo-Regular' },
    { source: 'Cousine Bold Italic', expectedFamily: 'Cousine', expectedPostscript: 'Cousine-BoldItalic' },
    { source: 'Bebas Neue', expectedFamily: 'Bebas Neue', expectedPostscript: 'BebasNeue-Regular' },
    { source: 'DM Mono Medium', expectedFamily: 'DM Mono', expectedPostscript: 'DMMono-Medium' },
    { source: 'Noto Sans Medium', expectedFamily: 'Noto Sans', expectedPostscript: 'NotoSans-Regular' },
    { source: 'Noto Serif Bold', expectedFamily: 'Noto Serif', expectedPostscript: 'NotoSerif-Regular' },
  ]

  for (const batch of [batch1, batch2]) {
    const doc = blank('Additional Built-in Fonts')
    const fontSources: NonNullable<ReturnType<typeof emptySystem>['fontSources']> = {}
    const nodesBySource = new Map<string, ReturnType<typeof node>>()
    for (let i = 0; i < batch.length; i++) {
      const t = node('text', 0, i * 28, 180, 24)
      t.text = batch[i].source
      t.textStyle = defaultTextStyle()
      doc.nodes[t.id] = t
      fontSources[t.id] = { style: batch[i].source }
      nodesBySource.set(batch[i].source, t)
    }
    doc.designSystem = { ...emptySystem(), fontSources }
    const matched = await matchBundledImportFonts(doc)
    expect(matched.missing).toEqual([])
    expect(matched.substitutions).toEqual([])
    for (const item of batch) {
      const t = nodesBySource.get(item.source)!
      const fontId = t.textStyle!.fontId
      expect(fontId, item.source).toMatch(/^[0-9a-f]{64}-0$/)
      expect(doc.fonts?.[fontId]?.postscript, item.source).toBe(item.expectedPostscript)
      expect(matched.families).toContain(item.expectedFamily)
    }
  }
})

test('Sketch metadata sketchSourceFonts attaches bundled fonts while preserving unbundled host fonts', async () => {
  const doc = blank('Sketch Bundled Matching')
  const barlow = node('text', 0, 0, 180, 24)
  barlow.text = '117 Metrics'
  barlow.textStyle = defaultTextStyle()
  const alibaba = node('text', 0, 32, 180, 24)
  alibaba.text = '阿里巴巴普惠体'
  alibaba.textStyle = defaultTextStyle()
  doc.nodes = { [barlow.id]: barlow, [alibaba.id]: alibaba }
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: {
      nodeMetadata: {
        [barlow.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Barlow-Medium' }) } },
        [alibaba.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Alibaba PuHuiTi-Bold' }) } },
      },
    },
  }
  const matched = await matchBundledImportFonts(doc)
  expect(matched.changed).toBe(1)
  expect(matched.families).toEqual(['Barlow'])
  expect(doc.fonts?.[barlow.textStyle.fontId!]?.postscript).toBe('Barlow-Medium')
  expect(alibaba.textStyle.fontId).toBe('default')
  expect(matched.missing).toEqual(['Alibaba PuHuiTi-Bold'])
})

test('Bundled Noto Sans TC/JP/KR files attach per script instead of the SC default', async () => {
  for (const [name, postscript] of [
    ['Noto Sans TC', 'NotoSansTC-Thin'],
    ['Noto Sans JP Regular', 'NotoSansJP-Thin'],
    ['Noto Sans KR', 'NotoSansKR-Thin'],
  ]) {
    const doc = blank(`CJK ${name}`)
    const text = node('text', 0, 0, 180, 24)
    text.text = '龍 日本語 한글'
    text.textStyle = defaultTextStyle()
    doc.nodes = { [text.id]: text }
    doc.designSystem = { ...emptySystem(), fontSources: { [text.id]: { style: name } } }
    const matched = await matchBundledImportFonts(doc)
    expect(matched.missing, name).toEqual([])
    expect(matched.substitutions, name).toEqual([])
    const fontId = text.textStyle.fontId!
    expect(fontId, name).toMatch(/^[0-9a-f]{64}-0$/)
    expect(doc.fonts?.[fontId]?.postscript, name).toBe(postscript)
    expect(doc.fonts?.[fontId]?.family, name).toContain('Noto Sans')
  }
})

test('FIG import keeps large bundled CJK faces within the kernel document font byte cap', async () => {
  const doc = blank('CJK 预算')
  const names = ['Noto Sans TC', 'Noto Sans JP', 'Noto Sans KR']
  const fontSources: NonNullable<ReturnType<typeof emptySystem>['fontSources']> = {}
  names.forEach((name, index) => {
    const text = node('text', 0, index * 28, 180, 24)
    text.text = '龍'
    text.textStyle = defaultTextStyle()
    doc.nodes[text.id] = text
    fontSources[text.id] = { style: name }
  })
  doc.designSystem = { ...emptySystem(), fontSources }
  const reads: string[] = []
  const matched = await matchBundledImportFonts(doc, async face => {
    reads.push(face.family)
    throw new Error('fixture read stops before allocation')
  })
  // TC + JP fit under 24 MiB; KR would exceed it and stays an explicit miss.
  expect(reads).toEqual(['Noto Sans TC', 'Noto Sans JP'])
  expect(matched.missing).toEqual(names)
  expect(doc.fonts ?? {}).toEqual({})
})
