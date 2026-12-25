import { describe, expect, test } from 'vitest'
import { importFigTextRuns } from './import-fig-text'
import { blank, defaultTextStyle, node, validateDocument } from './model'
import { applyTextStyleToRange, applyWholeTextStyle, compactEmptyTextRuns, styleTextRange } from './text'

describe('#7227 rich-text italic inheritance and explicit upright override', () => {
  test('local color/fontSize/underline/link edits on an italic layer omit run.italic so runs inherit textStyle.italic', () => {
    const text = node('text', 0, 0, 240, 60)
    text.text = 'Hello World'
    text.fontSize = 28
    text.textStyle = { ...defaultTextStyle(), italic: true }

    applyTextStyleToRange(text, 6, 11, { color: '#dc2626', fontSize: 32, underline: true })
    expect(text.textStyle?.italic).toBe(true)
    expect(text.textRuns).toEqual([
      { start: 6, end: 11, color: '#dc2626', fontSize: 32, underline: true },
    ])
    expect(Object.hasOwn(text.textRuns![0], 'italic')).toBe(false)

    styleTextRange(text, 6, 11, { link: 'https://example.com' })
    expect(text.textRuns![0].link).toBe('https://example.com')
    expect(Object.hasOwn(text.textRuns![0], 'italic')).toBe(false)
  })

  test('explicit italic:false override on a subrange survives styleTextRange and compactEmptyTextRuns', () => {
    const text = node('text', 0, 0, 240, 60)
    text.text = 'Hello World'
    text.fontSize = 28
    text.textStyle = { ...defaultTextStyle(), italic: true }

    applyTextStyleToRange(text, 6, 11, { italic: false })
    compactEmptyTextRuns(text)
    expect(text.textRuns).toEqual([{ start: 6, end: 11, italic: false }])

    // Validate document keeps schema 4 (only explicit italic:true requires schema 27).
    const doc = blank('Italic override')
    doc.schemaVersion = 4
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('applyWholeTextStyle(node, { italic }) clears per-run italic overrides so runs follow textStyle.italic', () => {
    const text = node('text', 0, 0, 240, 60)
    text.text = 'Hello World'
    text.fontSize = 28
    text.textStyle = { ...defaultTextStyle(), italic: false }
    text.textRuns = [
      { start: 0, end: 5, color: '#dc2626' },
      { start: 6, end: 11, italic: false, fontSize: 32 },
    ]

    applyWholeTextStyle(text, { italic: true })
    expect(text.textStyle?.italic).toBe(true)
    expect(text.textRuns.every(run => run.italic === undefined)).toBe(true)
    expect(text.textRuns[0]).toEqual({ start: 0, end: 5, color: '#dc2626' })
    expect(text.textRuns[1]).toEqual({ start: 6, end: 11, fontSize: 32 })

    applyWholeTextStyle(text, { italic: false })
    expect(text.textStyle?.italic).toBe(false)
    expect(text.textRuns.every(run => run.italic === undefined)).toBe(true)
  })

  test('importFigTextRuns keeps italic inherited on color/size/link runs and writes italic:false on Regular override', () => {
    const text = node('text', 0, 0, 320, 60)
    text.text = 'Hello World Plain Bold'
    text.fontSize = 28
    text.textStyle = { ...defaultTextStyle(), italic: true }

    const warnings = new Set<string>()
    importFigTextRuns(
      text,
      {
        fontName: { family: 'Inter', style: 'Italic' },
        textData: {
          characterStyleIDs: [
            0, 0, 0, 0, 0, 0,
            1, 1, 1, 1, 1, 0,
            2, 2, 2, 2, 2, 0,
            3, 3, 3, 3,
          ],
          styleOverrideTable: [
            {
              styleID: 1,
              fontSize: 28,
              fillPaints: [{ type: 'SOLID', color: { r: 0.86, g: 0.15, b: 0.15, a: 1 } }],
              hyperlink: { type: 'URL', url: 'https://example.com' },
            },
            {
              styleID: 2,
              fontName: { family: 'Inter', style: 'Regular' },
            },
            {
              styleID: 3,
              fontName: { family: 'Inter', style: 'Bold Italic' },
            },
          ],
        },
      },
      warnings,
    )

    expect(text.textRuns).toHaveLength(3)
    const [colorRun, regularRun, boldItalicRun] = text.textRuns!
    expect(colorRun.start).toBe(6)
    expect(colorRun.end).toBe(11)
    expect(colorRun.italic).toBeUndefined()
    expect(Object.hasOwn(colorRun, 'italic')).toBe(false)
    expect(colorRun.link).toBe('https://example.com')

    expect(regularRun).toMatchObject({ start: 12, end: 17, weight: 400, italic: false })
    expect(boldItalicRun).toMatchObject({ start: 18, end: 22, weight: 700, italic: true })
  })

  test('importFigTextRuns does not emit redundant italic:false on non-italic layers', () => {
    const text = node('text', 0, 0, 240, 60)
    text.text = 'Hello Bold'
    text.fontSize = 24
    text.textStyle = { ...defaultTextStyle(), italic: false }

    importFigTextRuns(
      text,
      {
        fontName: { family: 'Inter', style: 'Regular' },
        textData: {
          characterStyleIDs: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1],
          styleOverrideTable: [
            { styleID: 1, fontName: { family: 'Inter', style: 'Bold' } },
          ],
        },
      },
      new Set<string>(),
    )

    expect(text.textRuns).toHaveLength(1)
    expect(text.textRuns![0]).toMatchObject({ start: 6, end: 10, weight: 700 })
    expect(Object.hasOwn(text.textRuns![0], 'italic')).toBe(false)
  })
})
