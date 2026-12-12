import { expect, it } from 'vitest'
import { adjustTextNode } from './figma-text-shortcuts'
import { blank, defaultTextStyle, node } from './model'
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
