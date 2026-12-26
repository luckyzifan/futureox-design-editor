// jsdom DOM boundary for the editable-SVG text model reader; no browser layout.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { expect, test } from 'vitest'
import { readEditableSvgText } from './svg-editable-text'
import { defaultTextStyle, node } from './model'

function editableText(metadata: Record<string, unknown>, text: string) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const el = dom.window.document.createElementNS('http://www.w3.org/2000/svg', 'text')
  el.setAttribute('data-editable-text', '1')
  el.setAttribute('data-text-model', JSON.stringify(metadata))
  el.textContent = text
  return { el, dom }
}

test('reimport accepts its own italic, list and ending-truncation model instead of capping schema 21', () => {
  const text = 'Italic item'
  const { el, dom } = editableText({
    text,
    fontSize: 20,
    textStyle: { ...defaultTextStyle(), list: 'bullet', truncation: 'ending', maxLines: 1 },
    textRuns: [{ start: 0, end: 6, italic: true }, { start: 6, end: text.length }],
    width: 120,
    height: 30,
  }, text)
  try {
    const target = node('text')
    expect(readEditableSvgText(el, target, {}, () => {})).toBe(true)
    expect(target.textRuns).toEqual([{ start: 0, end: 6, italic: true }, { start: 6, end: text.length }])
    expect(target.textStyle?.list).toBe('bullet')
    expect(target.textStyle?.truncation).toBe('ending')
  } finally {
    dom.window.close()
  }
})

test('#7881 malformed runs are rejected before font resolution and leave the target untouched', () => {
  for (const textRuns of [[null], [1], [[]], [{ color: 3 }], {}]) {
    const { el, dom } = editableText({ text: 'x', textRuns }, 'x')
    try {
      const target = node('text'), before = structuredClone(target)
      expect(() => readEditableSvgText(el, target, {}, () => {})).toThrow('Invalid editable SVG text metadata')
      expect(target).toEqual(before)
    } finally { dom.window.close() }
  }
})

test('#7881 CRLF metadata retains original run offsets while tspans omit line breaks', () => {
  const text = 'A\r\nB', textRuns = [{ start: 3, end: 4, italic: true }]
  const { el, dom } = editableText({ text, textRuns }, 'AB')
  try {
    const target = node('text')
    expect(readEditableSvgText(el, target, {}, () => {})).toBe(true)
    expect(target).toMatchObject({ text, textRuns })
    el.textContent = 'AC'
    expect(() => readEditableSvgText(el, target, {}, () => {})).toThrow('does not match')
  } finally { dom.window.close() }
})

test('empty arrays are not editable text models', () => {
  const { el, dom } = editableText({}, '')
  el.setAttribute('data-text-model', '[]')
  try {
    expect(() => readEditableSvgText(el, node('text'), {}, () => {})).toThrow('Invalid editable SVG text metadata')
  } finally { dom.window.close() }
})
