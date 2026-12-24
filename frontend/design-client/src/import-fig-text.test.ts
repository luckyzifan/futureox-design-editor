import { expect,test } from 'vitest'
import { node,defaultTextStyle } from './model'
import { applyFigTextLayout, importFigTextExtras, importFigTextLists, importFigTextRuns } from './import-fig-text'
test('mixed native FIG styles preserve UTF-16 ranges, casing, alpha and font identities',()=>{
  const n=node('text');n.text='a😀CDz';n.textStyle=defaultTextStyle()
  const warnings=new Set<string>()
  const fonts=importFigTextRuns(n,{fontName:{family:'Poppins',style:'SemiBold'},textData:{
    characterStyleIDs:[0,1,1,2,2,3],styleOverrideTable:[
      {styleID:1,fontSize:25,fontName:{family:'Poppins',style:'Bold'},textCase:'ORIGINAL'},
      {styleID:2,textCase:'LOWER',fillPaints:[{type:'SOLID',color:{r:1,g:0,b:0,a:.5},opacity:.4}],textDecoration:'UNDERLINE'},
      {styleID:3,textCase:'TITLE'},
    ]}},warnings)
  expect(n.text).toBe('a😀CDz');expect(n.textStyle.weight).toBe(600)
  expect(n.textRuns).toEqual([{start:1,end:3,fontSize:25,weight:700,textCase:'original'},
    {start:3,end:5,textCase:'lower',color:'color(srgb 1 0 0 / 0.2)',underline:true},
    {start:5,end:6,textCase:'title'}])
  expect(fonts).toEqual({style:'Poppins SemiBold',runs:{0:'Poppins Bold'}})
  expect(warnings.size).toBe(0)
})

test('printable ASCII FIG style runs keep the same grapheme boundaries as segmented text', () => {
  const n = node('text')
  n.text = 'Hello, ASCII 123!'
  const record = {
    textData: {
      characterStyleIDs: Array.from({ length: n.text.length }, (_, i) => i < 5 ? 1 : i < 12 ? 0 : 2),
      styleOverrideTable: [
        { styleID: 1, fontSize: 18, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
        { styleID: 2, fontSize: 14, fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }] },
      ],
    },
  }
  const styles = new Map(record.textData.styleOverrideTable.map(s => [s.styleID, s]))
  const expected: { start: number; end: number }[] = []
  let previous = 0
  for (let i = 0; i < n.text.length; i++) {
    const id = record.textData.characterStyleIDs[i]
    if (!styles.has(id)) { previous = 0; continue }
    if (id === previous && expected.at(-1)?.end === i) expected.at(-1)!.end = i + 1
    else expected.push({ start: i, end: i + 1 })
    previous = id
  }
  importFigTextRuns(n, record, new Set<string>())
  expect(n.textRuns?.map(run => ({ start: run.start, end: run.end }))).toEqual(expected)
})

test('Figma Desktop sizes use code points and legacy files use UTF-16 units', () => {
  const runs = (ids: number[]) => {
    const n = node('text')
    n.text = 'A🙂e\u0301Z'
    const styleOverrideTable = [34,36,40].map((fontSize,i) => ({ styleID:i+1, fontSize, fontVariations:[] }))
    const warnings = new Set<string>()
    importFigTextRuns(n, {textData:{characterStyleIDs:ids,styleOverrideTable}}, warnings)
    return { warnings, spans:n.textRuns?.map(r => [r.start,r.end,r.fontSize,r.variations]) ?? [] }
  }
  const expected = [[1,3,34,[]], [3,5,36,[]], [5,6,40,[]]]
  for (const ids of [[0,1,2,2,3],[0,1,1,2,2,3]]) {
    expect(runs(ids)).toEqual({spans:expected,warnings:new Set()})
  }
  expect(runs([]).spans).toEqual([])
  expect(runs([0,1]).spans).toEqual(expected.slice(0,1))
  const partial = runs([0,1,2,0,3])
  expect(partial.warnings.size).toBe(1)
  expect(partial.spans).toEqual([expected[0],[3,5,36,undefined],expected[2]])
})

test('FIG fontDigest is kept with the source face and is not a family name', () => {
  const n = node('text'); n.text = 'Ag'; n.textStyle = defaultTextStyle()
  const digest = Uint8Array.from({ length: 20 }, (_, i) => i + 1)
  const fonts = importFigTextRuns(n, {
    fontName: { family: 'Poppins', style: 'Bold' },
    derivedTextData: { fontMetaData: [{ key: { family: 'Poppins', style: 'Bold' }, fontDigest: digest, fontWeight: 700 }] },
    textData: { characters: 'Ag' },
  }, new Set<string>())
  expect(fonts.digest).toBe([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''))
  expect(fonts.style).toBe('Poppins Bold')
})

test('per-run Figma line height and letter spacing become schema 21 metrics', () => {
  const n=node('text'); n.text='ab'; n.fontSize=20; n.textStyle=defaultTextStyle()
  const warnings=new Set<string>()
  importFigTextRuns(n,{fontSize:20,textData:{characterStyleIDs:[1,0],styleOverrideTable:[
    {styleID:1,fontSize:10,lineHeight:{units:'PIXELS',value:20},letterSpacing:{units:'PERCENT',value:10}},
  ]}},warnings)
  expect(n.textRuns?.[0]).toMatchObject({start:0,end:1,fontSize:10,lineHeight:2,letterSpacing:1})
  expect(warnings.size).toBe(0)
})
test('uncertain range axes do not become an explicit reset or block other attributes', () => {
  const axis = { axisName: 'wdth', value: 80 }
  const numeric = {axisName:'wght',value:600}
  for (const values of [[axis,axis], [{ ...axis, axisTag:0 }], [{...numeric, value:0}],
    [axis,{...numeric,value:1001}], [axis,numeric,numeric],
    [{ ...axis, value:10001 }], [{ axisName:'wdth' }]]) {
    const text = node('text')
    text.text = 'x'
    const warnings = new Set<string>()
    importFigTextRuns(text, { textData: { characterStyleIDs:[1],
      styleOverrideTable: [{ styleID:1, fontSize:20, fontVariations:values }],
    } }, warnings)
    expect(text.textRuns?.[0].variations).toBeUndefined()
    expect(text.textRuns?.[0].fontSize).toBe(20)
    expect([...warnings]).toContainEqual(expect.stringContaining('字体轴'))
  }
  const text = node('text')
  text.text = '🙂'
  const warnings = new Set<string>()
  importFigTextRuns(text, { textData: { characterStyleIDs:[1,0],
    styleOverrideTable:[{ styleID:1, fontVariations:[axis] }],
  } }, warnings)
  expect(text.textRuns?.[0].variations).toBeUndefined()
  expect([...warnings]).toContainEqual(expect.stringContaining('字符内部'))
})

test('node-level OpenType toggles, variation axes, vertical alignment and decoration are kept', () => {
  const n = node('text')
  n.text = 'fi'
  n.textStyle = defaultTextStyle()
  const warnings = new Set<string>()
  importFigTextExtras(n, {
    toggledOnOTFeatures: ['LIGA', 'CALT'],
    toggledOffOTFeatures: ['DLIG'],
    fontVariations: [{ axisTag: 0x77676874, value: 700 }, { axisTag: 0x736c6e74, value: -8 }],
    textAlignVertical: 'CENTER',
    textDecoration: 'UNDERLINE',
  }, warnings)
  expect(n.textStyle?.features).toEqual(['liga', 'calt', '-dlig'])
  expect(n.textStyle?.variations).toEqual([{ tag: 'slnt', value: -8 }])
  expect(n.textStyle?.verticalAlign).toBe('center')
  expect(n.textRuns).toEqual([{ start: 0, end: 2, underline: true }])
  expect(warnings.size).toBe(0)
})

test('FIG Balance and ending truncation stay on the style and keep the source string', () => {
  const balance = node('text')
  balance.text = 'Alpha Delta Gamma Theta Sigma Omega'
  balance.textStyle = defaultTextStyle()
  const warnings = new Set<string>()
  applyFigTextLayout(balance.textStyle, { textWrapStyle: 'BALANCE', textTruncation: 'DISABLED' }, warnings)
  expect(balance.textStyle.wrapStyle).toBe('balance')
  expect(balance.textStyle.truncation).toBeUndefined()
  expect(balance.text).toBe('Alpha Delta Gamma Theta Sigma Omega')

  const truncated = node('text')
  truncated.text = 'Parity text Esc QA'
  truncated.textStyle = defaultTextStyle()
  applyFigTextLayout(truncated.textStyle, { textAutoResize: 'NONE', textTruncation: 'ENDING', truncationStartIndex: 9 }, warnings)
  expect(truncated.textStyle.truncation).toBe('ending')
  expect(truncated.text).toBe('Parity text Esc QA')
  expect(warnings.size).toBe(0)

  applyFigTextLayout(truncated.textStyle, { textWrapStyle: 'PRETTY', textTruncation: 'MIDDLE' }, warnings)
  expect(truncated.textStyle.wrapStyle).toBe('pretty')
  expect([...warnings]).toEqual([expect.stringContaining('MIDDLE')])
  applyFigTextLayout(truncated.textStyle, { textWrapStyle: 'AUTO' }, warnings)
  expect(truncated.textStyle.wrapStyle).toBeUndefined()
  applyFigTextLayout(truncated.textStyle, { textWrapStyle: 'UNKNOWN' }, warnings)
  expect([...warnings]).toContainEqual(expect.stringContaining('UNKNOWN'))
})

test('FIG list lines become ordered, bullet, or checklist text with their metadata', () => {
  const ordered = node('text')
  ordered.text = 'Alpha\nBeta'
  ordered.fontSize = 16
  ordered.textStyle = defaultTextStyle()
  const warnings = new Set<string>()
  importFigTextLists(ordered, {
    textListData: { bulletType: 'ORDERED', indentationLevel: 0 },
    textData: { characters: 'Alpha\nBeta', lines: [
      { lineType: 'ORDERED_LIST', indentationLevel: 0 },
      { lineType: 'ORDERED_LIST', indentationLevel: 0 },
    ] },
  }, warnings)
  expect(ordered.textStyle?.list).toBe('ordered')
  expect(warnings.size).toBe(0)

  const check = node('text')
  check.text = 'Alpha\nBeta'
  check.textStyle = defaultTextStyle()
  importFigTextLists(check, {
    textData: { lines: [{ lineType: 'CHECKLIST' }, { lineType: 'CHECKLIST', isLineChecked: true }] },
  }, warnings)
  expect(check.textStyle?.list).toBeUndefined()
  expect(check.textRuns?.map(run => run.paragraph)).toMatchObject([
    { list: 'checklist', checklistChecked: false },
    { list: 'checklist', checklistChecked: true },
  ])
  expect([...warnings].some(message => message.includes('CHECKLIST'))).toBe(false)

  const linked = node('text')
  linked.text = 'Spec'
  linked.textStyle = defaultTextStyle()
  const linkWarnings = new Set<string>()
  importFigTextLists(linked, {
    hyperlink: { url: 'https://example.com/spec' },
    maxLines: 1,
    hangingList: true,
  }, linkWarnings)
  expect(linked.textRuns?.[0].link).toBe('https://example.com/spec')
  expect(linked.textStyle?.hangingList).toBe(true)
  expect([...linkWarnings].some(message => message.includes('maxLines=1'))).toBe(true)
})

test('base textDecoration is inherited by un-overridden runs and gaps while explicit NONE clears it', () => {
  const n = node('text')
  n.text = 'ab cd ef'
  n.textStyle = defaultTextStyle()
  const warnings = new Set<string>()
  const record = {
    textDecoration: 'STRIKETHROUGH',
    textData: {
      characterStyleIDs: [0, 0, 1, 1, 1, 1, 2, 2],
      styleOverrideTable: [
        { styleID: 1, fontSize: 18 },
        { styleID: 2, textDecoration: 'NONE' },
      ],
    },
  }
  importFigTextRuns(n, record, warnings)
  importFigTextExtras(n, record, warnings)
  expect(n.textRuns).toEqual([
    { start: 0, end: 2, strikethrough: true },
    { start: 2, end: 6, fontSize: 18, strikethrough: true },
    { start: 6, end: 8 },
  ])
  expect(warnings.size).toBe(0)

  const clamped = node('text')
  clamped.text = 'Line 1\nLine 2\nLine 3'
  clamped.textStyle = defaultTextStyle()
  applyFigTextLayout(clamped.textStyle, { textAutoResize: 'HEIGHT', textTruncation: 'ENDING' }, warnings)
  importFigTextLists(clamped, { maxLines: 2 }, warnings)
  expect(clamped.textStyle).toMatchObject({ truncation: 'ending', maxLines: 2 })
  expect(warnings.size).toBe(0)
})

test('only retained Sketch-line-box archives recover fixed paragraph override pixels', () => {
  const make = (own: boolean, units: string = 'PIXELS', value = 24, lineType = 'PLAIN', align?: string) => {
    const n = node('text'); n.text = 'A😀'; n.fontSize = 20; n.textStyle = { ...defaultTextStyle(), align: 'center' }
    const warnings = new Set<string>()
    importFigTextRuns(n, { textData: {
      characterStyleIDs: [1, 1, 1], lines: [{ lineType }],
      styleOverrideTable: [{ styleID: 1, lineHeight: { units, value }, ...(align ? { textAlignHorizontal: align } : {}) }],
    } }, warnings, 'srgb', undefined, own)
    return { run: n.textRuns?.[0], warnings }
  }
  expect(make(true).run).toEqual({ start: 0, end: 3, paragraph: { align: 'center', minimumLineHeight: 24, maximumLineHeight: 24, spacing: 0, indent: 0 } })
  expect(make(true, 'PIXELS', 24, 'PLAIN', 'RIGHT').run?.paragraph?.align).toBe('end')
  for (const result of [make(false), make(true, 'PIXELS', 24, 'ORDERED_LIST')]) {
    expect(result.run?.paragraph).toBeUndefined()
    expect(result.run?.lineHeight).toBeCloseTo(1.2)
  }
  expect(make(true, 'RAW', 1.5).run).toEqual({ start: 0, end: 3, lineHeight: 1.5 })
  expect(make(true, 'PIXELS', 10001).run?.paragraph).toBeUndefined()
  expect(make(true, 'PIXELS', -1).run?.paragraph).toBeUndefined()
  expect(make(true, 'PIXELS', 24, 'PLAIN', 'UNKNOWN').run?.paragraph).toBeUndefined()
})
