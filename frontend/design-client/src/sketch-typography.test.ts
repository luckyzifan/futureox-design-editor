import { expect, it } from 'vitest'
import { adjustTextNode } from './figma-text-shortcuts'
import { blank, defaultTextStyle, node, validateDocument } from './model'
import { editSketchTypography } from './sketch-typography'

it('uses the measured Sketch tracking step while preserving the Figma step', () => {
  const sketch = { ...node('text'), text: 'AV Office', fontSize: 40, textStyle: defaultTextStyle() }
  const figma = structuredClone(sketch)
  adjustTextNode(sketch, 'decrease-letter-spacing', 'all', 'sketch')
  expect(sketch.textStyle.letterSpacing).toBe(-.55)
  adjustTextNode(sketch, 'decrease-letter-spacing', [0, 2], 'sketch')
  expect(sketch.textRuns).toMatchObject([{ start: 0, end: 2, letterSpacing: -1.1 }])
  expect(sketch.textStyle.letterSpacing).toBe(-.55)
  adjustTextNode(figma, 'decrease-letter-spacing')
  expect(figma.textStyle.letterSpacing).toBe(-.4)
})

it('applies ligatures and paragraph alignment only to the requested ranges', () => {
  const doc = blank()
  const text = { ...node('text'), text: 'First\nSecond', textStyle: { ...defaultTextStyle(), features: ['kern', 'ss01'] } }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editSketchTypography(text, doc, 'text-ligature-none', [0, 5])
  expect(text.textRuns?.[0]).toMatchObject({ start: 0, end: 5, features: ['kern', 'ss01', '-liga', '-clig', '-dlig', '-hlig'] })
  expect(text.textStyle.features).toEqual(['kern', 'ss01'])
  editSketchTypography(text, doc, 'text-align-right', [6, 9])
  expect(text.textRuns?.find(run => run.start === 6)?.paragraph?.align).toBe('end')
  expect(text.textStyle.align).toBe('start')
  expect(text.text).toBe('First\nSecond')
})

it('handles collapsed carets, preserves tracking on kern-none, toggles ranged features off, and validates HarfBuzz run feature syntax (#2657)', () => {
  const doc = blank()
  const text = { ...node('text'), text: 'Office 01234', textStyle: { ...defaultTextStyle(), letterSpacing: 2.5 } }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]

  // Collapsed caret [3, 3] applies layer-level ligatures and features cleanly.
  editSketchTypography(text, doc, 'text-ligature-none', [3, 3])
  expect(text.textStyle.features).toEqual(['-liga', '-clig', '-dlig', '-hlig'])
  editSketchTypography(text, doc, 'text-ligature-all', [3, 3])
  expect(text.textStyle.features).toEqual(['liga', 'clig', 'dlig', 'hlig'])
  editSketchTypography(text, doc, 'text-feature-tnum', [3, 3])
  expect(text.textStyle.features).toContain('tnum')
  editSketchTypography(text, doc, 'text-feature-tnum', [3, 3])
  expect(text.textStyle.features).not.toContain('tnum')

  // text-kern-none writes -kern without wiping layer letterSpacing.
  editSketchTypography(text, doc, 'text-kern-none', [3, 3])
  expect(text.textStyle.letterSpacing).toBe(2.5)
  expect(text.textStyle.features).toContain('-kern')
  editSketchTypography(text, doc, 'text-kern-default', [3, 3])
  expect(text.textStyle.letterSpacing).toBe(0)
  expect(text.textStyle.features).not.toContain('-kern')

  // Ranged feature toggle turns ON on 1st click and OFF on 2nd click.
  editSketchTypography(text, doc, 'text-feature-tnum', [7, 12])
  expect(text.textRuns?.find(r => r.start === 7 && r.end === 12)?.features).toContain('tnum')
  editSketchTypography(text, doc, 'text-feature-tnum', [7, 12])
  expect(text.textRuns?.find(r => r.start === 7 && r.end === 12)?.features ?? []).not.toContain('tnum')

  // model.ts validation admits Rust/HarfBuzz run.features syntax (+liga, cv01=2, explicit []).
  text.textRuns = [
    { start: 0, end: 6, features: ['+liga', 'cv01=2'] },
    { start: 7, end: 12, features: [] },
  ]
  const validated = validateDocument(structuredClone(doc))
  expect(validated.nodes[text.id].textRuns?.[0].features).toEqual(['+liga', 'cv01=2'])
  expect(validated.nodes[text.id].textRuns?.[1].features).toEqual([])
})

it('writes real baseline offsets for super/subscript and increments raise/lower (#5879)', () => {
  const doc = blank('Baseline')
  doc.schemaVersion = 42
  const text = { ...node('text'), text: 'x2', fontSize: 20, textStyle: defaultTextStyle() }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editSketchTypography(text, doc, 'text-baseline-superscript', [1, 2])
  const raised = text.textRuns?.find(run => run.start === 1 && run.end === 2)!
  expect(raised.baselineOffset).toBeGreaterThan(0)
  expect(raised.features ?? []).not.toContain('sups')
  expect(doc.schemaVersion).toBe(43)
  editSketchTypography(text, doc, 'text-baseline-raise', [1, 2])
  const firstRaise = text.textRuns!.find(run => run.start === 1 && run.end === 2)!.baselineOffset!
  expect(firstRaise).toBeGreaterThan(raised.baselineOffset!)
  editSketchTypography(text, doc, 'text-baseline-raise', [1, 2])
  const secondRaise = text.textRuns!.find(run => run.start === 1 && run.end === 2)!.baselineOffset!
  expect(secondRaise).toBeGreaterThan(firstRaise)
  editSketchTypography(text, doc, 'text-baseline-lower', [1, 2])
  expect(text.textRuns!.find(run => run.start === 1 && run.end === 2)!.baselineOffset).toBe(firstRaise)
  editSketchTypography(text, doc, 'text-baseline-default', [1, 2])
  expect(text.textRuns?.find(run => run.start === 1 && run.end === 2)?.baselineOffset).toBeUndefined()
  editSketchTypography(text, doc, 'text-baseline-subscript', 'all')
  expect(text.textRuns?.length).toBeGreaterThan(0)
  expect(text.textRuns!.every(run => (run.baselineOffset ?? 0) < 0)).toBe(true)
})
