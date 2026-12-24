import { expect, test } from 'vitest'
import { importFigTextLists } from './import-fig-text'
import { blank, defaultTextStyle, node, validateDocument, type DesignDocument } from './model'

test('#6051 ordered list start offsets, segment restarts, and checklist checks import without warnings', () => {
  const ordered = node('text', 0, 0, 200, 120)
  ordered.text = 'One\nTwo\nThree\nFour'
  ordered.textStyle = defaultTextStyle()
  const warnings = new Set<string>()
  importFigTextLists(ordered, {
    textData: {
      characters: ordered.text,
      lines: [
        { lineType: 'ORDERED_LIST', indentationLevel: 0, listStartOffset: 5, isFirstLineOfList: true },
        { lineType: 'ORDERED_LIST', indentationLevel: 0 },
        { lineType: 'ORDERED_LIST', indentationLevel: 0, listStartOffset: 1, isFirstLineOfList: true },
        { lineType: 'ORDERED_LIST', indentationLevel: 0 },
      ],
    },
  }, warnings)
  expect(warnings.size).toBe(0)
  expect(ordered.textStyle?.list).toBeUndefined()
  expect(ordered.textRuns?.map(run => run.paragraph)).toMatchObject([
    { list: 'ordered', listStartOffset: 5, isFirstLineOfList: true },
    { list: 'ordered' },
    { list: 'ordered', listStartOffset: 1, isFirstLineOfList: true },
    { list: 'ordered' },
  ])

  const checks = node('text', 0, 0, 200, 80)
  checks.text = 'Todo\nDone'
  checks.textStyle = defaultTextStyle()
  const checkWarnings = new Set<string>()
  importFigTextLists(checks, {
    textData: {
      characters: checks.text,
      lines: [
        { lineType: 'CHECKLIST', indentationLevel: 0 },
        { lineType: 'CHECKLIST', indentationLevel: 0, isLineChecked: true },
      ],
    },
  }, checkWarnings)
  expect(checkWarnings.size).toBe(0)
  expect(checks.textStyle?.list).toBeUndefined()
  expect(checks.textRuns?.map(run => run.paragraph)).toMatchObject([
    { list: 'checklist', checklistChecked: false },
    { list: 'checklist', checklistChecked: true },
  ])

  const uniformCheck = node('text', 0, 0, 200, 40)
  uniformCheck.text = 'Done\nDone too'
  uniformCheck.textStyle = defaultTextStyle()
  importFigTextLists(uniformCheck, {
    textData: { lines: [{ lineType: 'CHECKLIST', isLineChecked: true }, { lineType: 'CHECKLIST', isLineChecked: true }] },
  })
  expect(uniformCheck.textStyle?.list).toBe('checklist')
  expect(uniformCheck.textStyle?.checklistChecked).toBe(true)

  const uniformOffset = node('text', 0, 0, 200, 40)
  uniformOffset.text = 'Five\nSix'
  uniformOffset.textStyle = defaultTextStyle()
  importFigTextLists(uniformOffset, {
    textData: { lines: [{ lineType: 'ORDERED_LIST', listStartOffset: 7 }, { lineType: 'ORDERED_LIST' }] },
  })
  expect(uniformOffset.textStyle?.list).toBe('ordered')
  expect(uniformOffset.textStyle?.listStartOffset).toBe(7)
})

test('#6051 model validates list metadata and rejects invalid offsets', () => {
  const doc = blank('List metadata')
  doc.schemaVersion = 43
  const text = node('text', 0, 0, 100, 40)
  text.text = 'A\nB'
  text.textStyle = { ...defaultTextStyle(), list: 'ordered', listStartOffset: 5 }
  text.textRuns = [
    { start: 0, end: 1, paragraph: { align: 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 0, indent: 0, list: 'ordered', listStartOffset: 3, isFirstLineOfList: true } },
    { start: 2, end: 3, paragraph: { align: 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: 0, indent: 0, list: 'checklist', checklistChecked: true } },
  ]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  expect(() => validateDocument(doc as DesignDocument)).not.toThrow()
  const invalid = structuredClone(doc)
  invalid.nodes[text.id].textStyle!.listStartOffset = 0
  expect(() => validateDocument(invalid as DesignDocument)).toThrow()
})
