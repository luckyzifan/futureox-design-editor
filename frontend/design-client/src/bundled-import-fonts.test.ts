import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, node, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { abeezeeLineBreakDiagnostic, bundledTypefaceOptions, fontDigestDiagnostic, loadBundledTypeface, matchBundledImportFonts, retainedFontWarnings, selectBundledImportFace } from './bundled-import-fonts'
import { applyMatchedFonts, namedInstanceWeight } from './font-matching'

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
  // Prefix protection: CJK Noto families and condensed families must never be hijacked by Latin/normal cuts
  for (const protectedName of [
    'Noto Sans SC',
    'Noto Sans SC Bold',
    'Noto Sans CJK SC',
    'Noto Serif SC Regular',
    'Noto Sans JP Medium',
    'Noto Sans Mono',
    'Barlow Condensed Bold',
    'PT Sans Narrow',
    'Inter Tight Medium',
  ]) {
    expect(selectBundledImportFace(protectedName), protectedName).toBeUndefined()
  }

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

test('Sketch source font names restore named variable-font weights and keep static or explicit weights unchanged', async () => {
  const doc = blank('Roboto named weights')
  const thin = node('text', 0, 0, 180, 24)
  thin.text = 'Thin'
  thin.textStyle = defaultTextStyle()
  const regular = node('text', 0, 28, 180, 24)
  regular.text = 'Regular'
  regular.textStyle = defaultTextStyle()
  const mixed = node('text', 0, 56, 180, 24)
  mixed.text = 'ABCD'
  mixed.textStyle = defaultTextStyle()
  mixed.textRuns = [
    { start: 0, end: 1, fontId: 'default' },
    { start: 1, end: 2, fontId: 'default', weight: 500 },
    { start: 2, end: 3, fontId: 'chosen' },
    { start: 3, end: 4, fontId: 'default' },
  ]
  const explicitWeight = node('text', 0, 84, 180, 24)
  explicitWeight.text = 'Heavy'
  explicitWeight.textStyle = { ...defaultTextStyle(), weight: 700 }
  const explicitLayer = node('text', 0, 112, 180, 24)
  explicitLayer.text = 'Pinned'
  explicitLayer.textStyle = defaultTextStyle()
  const chosen = node('text', 0, 140, 180, 24)
  chosen.text = 'Chosen'
  chosen.textStyle = { ...defaultTextStyle(), fontId: 'chosen-font', weight: 700 }
  const barlow = node('text', 0, 168, 180, 24)
  barlow.text = 'Static'
  barlow.textStyle = defaultTextStyle()
  doc.nodes = {
    [thin.id]: thin, [regular.id]: regular, [mixed.id]: mixed,
    [explicitWeight.id]: explicitWeight, [explicitLayer.id]: explicitLayer,
    [chosen.id]: chosen, [barlow.id]: barlow,
  }
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: {
      nodeMetadata: {
        [thin.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Roboto-Thin' }) } },
        [regular.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Roboto-Regular' }) } },
        [mixed.id]: { bindings: { sketchSourceFonts: JSON.stringify({
          style: 'Roboto-Light', runs: { 0: 'Roboto-Light', 1: 'Roboto-Bold', 2: 'Roboto-Black', 3: 'Roboto-Regular' },
        }) } },
        [explicitWeight.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Roboto-Thin' }) } },
        [explicitLayer.id]: { bindings: {
          sketchSourceFonts: JSON.stringify({ style: 'Roboto-Thin' }),
          sourceWeightAxes: JSON.stringify({ slots: { layer: 0, ranges: [] }, face: [], spans: [] }),
        } },
        [chosen.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Roboto-Thin' }) } },
        [barlow.id]: { bindings: { sketchSourceFonts: JSON.stringify({ style: 'Barlow-Medium' }) } },
      },
    },
  }
  const matched = await matchBundledImportFonts(doc)
  expect(matched.missing).toEqual([])
  expect(matched.substitutions).toEqual([])
  expect(matched.families).toEqual(expect.arrayContaining(['Roboto', 'Barlow']))
  const robotoId = thin.textStyle!.fontId!
  expect(robotoId).toMatch(/^[0-9a-f]{64}-0$/)
  expect(doc.fonts?.[robotoId]?.postscript).toBe('Roboto-Regular')
  expect(thin.textStyle?.weight).toBe(100)
  expect(regular.textStyle?.weight).toBe(400)
  expect(mixed.textStyle?.fontId).toBe(robotoId)
  expect(mixed.textStyle?.weight).toBe(300)
  expect(mixed.textRuns?.[0]).toMatchObject({ fontId: robotoId, weight: 300 })
  expect(mixed.textRuns?.[1]).toMatchObject({ fontId: robotoId, weight: 500 })
  expect(mixed.textRuns?.[2]).toMatchObject({ fontId: 'chosen' })
  expect(mixed.textRuns?.[2].weight).toBeUndefined()
  expect(mixed.textRuns?.[3]).toMatchObject({ fontId: robotoId, weight: 400 })
  expect(explicitWeight.textStyle?.fontId).toBe(robotoId)
  expect(explicitWeight.textStyle?.weight).toBe(700)
  expect(explicitLayer.textStyle?.fontId).toBe(robotoId)
  expect(explicitLayer.textStyle?.weight).toBe(400)
  expect(chosen.textStyle).toEqual({ ...defaultTextStyle(), fontId: 'chosen-font', weight: 700 })
  expect(barlow.textStyle?.fontId).toMatch(/^[0-9a-f]{64}-0$/)
  expect(doc.fonts?.[barlow.textStyle!.fontId!]?.postscript).toBe('Barlow-Medium')
  expect(barlow.textStyle?.weight).toBe(400)
})

test('an imported Sketch archive maps Roboto named faces to the loaded variable font weights', async () => {
  const page = '40000000-0000-4000-8000-000000000001'
  const thinId = '40000000-0000-4000-8000-000000000002'
  const boldId = '40000000-0000-4000-8000-000000000003'
  const font = (name: string) => ({ _class: 'fontDescriptor', attributes: { name, size: 24 } })
  const layer = (id: string, text: string, name: string) => ({
    _class: 'text', do_objectID: id, name: text,
    frame: { _class: 'rect', x: 0, y: 0, width: 220, height: 32 },
    style: { _class: 'style', textStyle: { encodedAttributes: { MSAttributedStringFontAttribute: font(name) } } },
    attributedString: { _class: 'attributedString', string: text, attributes: [
      { _class: 'stringAttribute', location: 0, length: text.length,
        attributes: { MSAttributedStringFontAttribute: font(name) } },
    ] },
  })
  const bytes = zipSync({
    'meta.json': strToU8(JSON.stringify({ version: 144, appVersion: '93' })),
    'document.json': strToU8(JSON.stringify({ _class: 'document', pages: [{ _ref: `pages/${page}` }] })),
    [`pages/${page}.json`]: strToU8(JSON.stringify({ _class: 'page', do_objectID: page, name: 'Page',
      layers: [layer(thinId, 'Thin', 'Roboto-Thin'), layer(boldId, 'Bold', 'Roboto-Bold')] })),
  })
  const document = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
  expect(document.nodes[thinId].textStyle?.weight).toBe(400)
  expect(document.nodes[boldId].textStyle?.weight).toBe(400)
  await matchBundledImportFonts(document)
  const robotoId = document.nodes[thinId].textStyle?.fontId
  expect(robotoId).toMatch(/^[0-9a-f]{64}-0$/)
  expect(document.fonts?.[robotoId!]?.postscript).toBe('Roboto-Regular')
  expect(document.nodes[thinId].textStyle?.weight).toBe(100)
  expect(document.nodes[boldId].textStyle?.fontId).toBe(robotoId)
  expect(document.nodes[boldId].textStyle?.weight).toBe(700)
  expect(document.nodes[thinId].textRuns?.[0].weight).toBe(100)
  expect(document.nodes[boldId].textRuns?.[0].weight).toBe(700)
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

test('named instances never leak between same-sized font resources with identical edges', async () => {
  const option = bundledTypefaceOptions.find(face => face.label.startsWith('Roboto Regular'))!
  const font = await loadBundledTypeface(option.id, new AbortController().signal)
  expect(namedInstanceWeight(font, 'Roboto-Bold')).toBe(700)
  // Hide just the fvar table directory entry, preserving the byte count and both ends.
  const original = font.data
  const raw = atob(original)
  const offset = raw.indexOf('fvar', 12)
  expect(offset).toBeGreaterThan(32)
  const data = btoa(raw.slice(0, offset) + 'xvar' + raw.slice(offset + 4))
  expect(data.slice(0, 32)).toBe(original.slice(0, 32))
  expect(data.slice(-16)).toBe(original.slice(-16))
  expect(namedInstanceWeight({ ...font, data }, 'Roboto-Bold')).toBeUndefined()
  font.data = data
  expect(namedInstanceWeight(font, 'Roboto-Bold')).toBeUndefined()
  font.data = original
  expect(namedInstanceWeight(font, 'Roboto-Bold')).toBe(700)
})
