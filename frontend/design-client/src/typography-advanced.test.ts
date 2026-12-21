import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, validateDocument, type Network } from './model'
import { applyWholeTextStyle, styleTextRange } from './text'
import {
  buildTextPathPolyline,
  clampListLevel,
  listLevelPreviewMarker,
  MAX_LIST_LEVEL,
  MAX_OPENTYPE_FEATURES,
  OPENTYPE_GROUPS,
  openTypeFeatureState,
  projectPointOntoTextPath,
  sampleTextPathAtDistance,
  toggleOpenTypeFeature,
} from './typography-advanced'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
})

const specByTag = (tag: string) => OPENTYPE_GROUPS.flatMap(g => g.items).find(s => s.tag === tag)!

describe('OpenType visual feature toggles', () => {
  test('default-on features toggle to negative tags and clean back to undefined', () => {
    const liga = specByTag('liga')
    expect(openTypeFeatureState(undefined, 'liga', true)).toBe(true)

    const disabled = toggleOpenTypeFeature(undefined, liga)
    expect(disabled).toEqual(['-liga'])
    expect(openTypeFeatureState(disabled, 'liga', true)).toBe(false)

    const reenabled = toggleOpenTypeFeature(disabled, liga)
    expect(reenabled).toBeUndefined()
    expect(openTypeFeatureState(reenabled, 'liga', true)).toBe(true)
  })

  test('mutually exclusive number and vertical-position groups swap cleanly', () => {
    const tnum = specByTag('tnum')
    const pnum = specByTag('pnum')
    const sups = specByTag('sups')
    const subs = specByTag('subs')

    const withTabular = toggleOpenTypeFeature(undefined, tnum)
    expect(withTabular).toEqual(['tnum'])
    const withProp = toggleOpenTypeFeature(withTabular, pnum)
    expect(withProp).toEqual(['pnum'])

    const withSups = toggleOpenTypeFeature(withProp, sups)
    expect(withSups).toEqual(['pnum', 'sups'])
    const withSubs = toggleOpenTypeFeature(withSups, subs)
    expect(withSubs).toEqual(['pnum', 'subs'])

    // Toggling active non-default feature removes it while keeping unrelated tags
    const backToPnum = toggleOpenTypeFeature(withSubs, subs)
    expect(backToPnum).toEqual(['pnum'])
  })

  test('respects 16-tag kernel validation cap and passes validateDocument', () => {
    const full = Array.from({ length: MAX_OPENTYPE_FEATURES }, (_, i) => `ss${String(i + 1).padStart(2, '0')}`)
    const unchanged = toggleOpenTypeFeature(full, specByTag('frac'))
    expect(unchanged).toHaveLength(MAX_OPENTYPE_FEATURES)

    const doc = blank('opentype-doc')
    const text = node('text', 20, 20, 200, 40)
    text.text = '1/2 fi 0123'
    text.textStyle = { ...defaultTextStyle(), features: ['tnum', 'frac', 'smcp', '-liga'] }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    expect(validateDocument(structuredClone(doc))).toBeTruthy()
  })
})

test('#4500 HarfBuzz feature syntax validates on styles and runs; whole-layer features clear run overrides', () => {
  const doc = blank('opentype-harfbuzz')
  doc.schemaVersion = 38
  const text = node('text', 20, 20, 200, 40)
  text.text = '1/2 Office'
  text.textStyle = { ...defaultTextStyle(), features: ['+smcp', 'salt=2', 'liga=off', 'kern[0:2]=0', 'kern[5:]'] }
  text.textRuns = [{ start: 0, end: 3, features: ['+liga', 'cv01=on', 'salt=2'] }]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  expect(validateDocument(structuredClone(doc)).nodes[text.id].textStyle?.features).toEqual(['+smcp', 'salt=2', 'liga=off', 'kern[0:2]=0', 'kern[5:]'])
  for (const invalid of ['salt=bad', 'toolong', 'salt[0:2', '=']) {
    const bad = structuredClone(doc)
    bad.nodes[text.id].textStyle = { ...defaultTextStyle(), features: [invalid] }
    expect(() => validateDocument(bad)).toThrow('文字样式或字体引用无效')
  }
  const runBad = structuredClone(doc)
  runBad.nodes[text.id].textStyle = defaultTextStyle()
  runBad.nodes[text.id].textRuns = [{ start: 0, end: 3, features: ['salt=2 extra'] }]
  expect(() => validateDocument(runBad)).toThrow('文字样式区间必须位于完整字素边界')
  applyWholeTextStyle(text, { features: ['salt=2'] })
  expect(text.textStyle?.features).toEqual(['salt=2'])
  expect(text.textRuns?.[0].features).toBeUndefined()
})

describe('multi-level nested list helpers and document persistence', () => {
  test('clamps list levels 0..4 and formats distinct markers per nesting level', () => {
    expect(clampListLevel(-2)).toBe(0)
    expect(clampListLevel(9)).toBe(MAX_LIST_LEVEL)
    expect([0, 1, 2, 3, 4].map(l => listLevelPreviewMarker('bullet', l))).toEqual(['•', '◦', '▪', '▸', '–'])
    expect([0, 1, 2, 3, 4].map(l => listLevelPreviewMarker('ordered', l))).toEqual(['1.', 'a.', 'i.', '(1)', '(a)'])
  })

  test('supports per-paragraph nested list indentation in a multi-line text node', () => {
    const doc = blank('nested-list')
    const text = node('text', 20, 20, 260, 120)
    text.text = 'Top item\nChild item\nGrandchild item'
    text.textStyle = { ...defaultTextStyle(), list: 'ordered' }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const editor = new Editor(doc)
    editors.push(editor)
    const before = editor.state.doc

    editor.change('嵌套段落列表', draft => {
      const n = draft.nodes[text.id]
      styleTextRange(n, 9, 19, {
        paragraph: { align: 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 0, indent: 0, list: 'ordered', listLevel: 1 },
      })
      styleTextRange(n, 20, n.text.length, {
        paragraph: { align: 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 0, indent: 0, list: 'bullet', listLevel: 2 },
      })
    })

    const updated = editor.state.doc.nodes[text.id]
    expect(validateDocument(structuredClone(editor.state.doc))).toBeTruthy()
    expect(updated.textRuns?.some(r => r.paragraph?.list === 'ordered' && r.paragraph?.listLevel === 1)).toBe(true)
    expect(updated.textRuns?.some(r => r.paragraph?.list === 'bullet' && r.paragraph?.listLevel === 2)).toBe(true)

    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })
})

describe('Text on Path visual sampling and handle projection', () => {
  const straightPath: Network = {
    vertices: [
      { id: 'v0', x: 0, y: 50 },
      { id: 'v1', x: 200, y: 50 },
    ],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    fillRule: 'nonzero',
  }

  const curvedPath: Network = {
    vertices: [
      { id: 'v0', x: 0, y: 100 },
      { id: 'v1', x: 200, y: 100 },
    ],
    edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 60, y: 0 }, c2: { x: 140, y: 0 } }],
    fillRule: 'nonzero',
  }

  test('samples anchor, tangent, baseline normal, and reversed direction accurately', () => {
    const sample = sampleTextPathAtDistance(straightPath, 50, 12, false)!
    expect(sample.totalLength).toBeCloseTo(200, 3)
    expect(sample.anchor.x).toBeCloseTo(50, 3)
    expect(sample.anchor.y).toBeCloseTo(50, 3)
    expect(sample.tangent.x).toBeCloseTo(1, 3)
    expect(sample.tangent.y).toBeCloseTo(0, 3)
    expect(sample.baselinePoint.x).toBeCloseTo(50, 3)
    expect(sample.baselinePoint.y).toBeCloseTo(62, 3)

    const rev = sampleTextPathAtDistance(straightPath, 50, 12, true)!
    expect(rev.anchor.x).toBeCloseTo(150, 3)
    expect(rev.tangent.x).toBeCloseTo(-1, 3)
    expect(rev.baselinePoint.y).toBeCloseTo(38, 3)
  })

  test('projects pointer drag coordinates onto path offset and perpendicular baseline offset', () => {
    const projected = projectPointOntoTextPath(straightPath, { x: 80, y: 35 }, false)!
    expect(projected.offset).toBeCloseTo(80, 1)
    expect(projected.normal).toBeCloseTo(-15, 1)

    const curvePoly = buildTextPathPolyline(curvedPath, false)
    expect(curvePoly.totalLength).toBeGreaterThan(200)
    const apex = sampleTextPathAtDistance(curvedPath, curvePoly.totalLength / 2, 0, false)!
    expect(apex.anchor.x).toBeCloseTo(100, 1)
    expect(apex.anchor.y).toBeLessThan(40)
    const back = projectPointOntoTextPath(curvedPath, apex.anchor, false)!
    expect(back.offset).toBeCloseTo(curvePoly.totalLength / 2, 0)
    expect(Math.abs(back.normal)).toBeLessThan(1)
  })

  test('keeps the first authored line forward even when the end vertex is first', () => {
    const network = { ...straightPath, vertices: [...straightPath.vertices].reverse() }
    expect(buildTextPathPolyline(network, false).points).toMatchObject([{ x: 0, y: 50 }, { x: 200, y: 50 }])
  })
})
