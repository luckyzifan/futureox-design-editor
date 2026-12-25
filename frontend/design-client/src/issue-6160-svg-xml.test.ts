// Issue #6160: SVG XML 1.0 illegal C0 controls must never reach exported SVG.
import { afterEach, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import { blank, defaultTextStyle, node, paint } from './model'
import { svgSource } from './export'
import { importSvg } from './import-svg'
import { xmlSafeText } from './svg-xml'
import { createClip } from './animation'
import { exportAnimationSvgSmil } from './animation-export'

afterEach(() => vi.unstubAllGlobals())

const isXml10Char = (code: number) =>
  code === 0x9 || code === 0xa || code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff)

function illegalXmlCharacters(source: string): number[] {
  const found: number[] = []
  for (const character of source) {
    const code = character.codePointAt(0)!
    if (!isXml10Char(code)) found.push(code)
  }
  return found
}

test('xmlSafeText normalizes soft breaks and strips only XML 1.0 illegal characters', () => {
  expect(xmlSafeText('Soft\u000bBreak\u000cTitle\u0000\u0007\u001f')).toBe('Soft Break Title')
  expect(xmlSafeText('tab\tnewline\nreturn\rDEL\u007fC1\u0085\u009f')).toBe('tab\tnewline\nreturn\rDEL\u007fC1\u0085\u009f')
  expect(xmlSafeText('emoji😀')).toBe('emoji😀')
  expect(xmlSafeText('bad\ud800lone\udc00')).toBe('badlone')
  expect(xmlSafeText('nonchar\ufffe\uffff')).toBe('nonchar')
})

test('page SVG title and editable text normalize XML 1.0 C0 controls and remain parseable', () => {
  const dom = installDom(['DOMParser'])
  try {
    const doc = blank('Automation')
    doc.schemaVersion = 15
    doc.name = 'SoftBreak\u000bTitle\u0000\u0007\u000c'
    const text = node('text', 10, 20, 240, 60)
    text.text = 'A\u0000B\u000bC\u000cD\u0007E'
    text.fontSize = 20
    text.textStyle = { ...defaultTextStyle(), wrap: false }
    text.fills = [paint('#123456')]
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const outline = svgSource(doc, doc.pages[0].id).source
    expect(illegalXmlCharacters(outline)).toEqual([])
    expect(outline).toContain('<title>SoftBreak Title </title>')

    const editable = svgSource(doc, doc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable').source
    expect(illegalXmlCharacters(editable)).toEqual([])
    expect(editable).toContain('<title>SoftBreak Title </title>')
    const parsed = new dom.window.DOMParser().parseFromString(editable, 'image/svg+xml')
    expect(parsed.getElementsByTagName('parsererror')).toHaveLength(0)
    expect(parsed.querySelector('text[data-editable-text="1"]')?.textContent).toBe('AB C DE')

    const imported = importSvg(editable)
    expect(Object.values(imported.document.nodes).find(value => value.kind === 'text')?.text).toBe(text.text)
  } finally {
    dom.window.close()
  }
})

test('animated SMIL SVG title and text are XML 1.0 safe', () => {
  const doc = blank('Animation')
  const text = node('text', 0, 0, 120, 40)
  text.name = 'Title\u0000Layer'
  text.text = 'Animated\u000bText\u0007'
  text.fontSize = 20
  text.fills = [paint('#222222')]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const clip = createClip(doc, doc.pages[0].id, [text.id], false)
  clip.name = 'Clip\u000bName\u0000'
  clip.durationMs = 1000
  const result = exportAnimationSvgSmil(doc, clip)
  expect(illegalXmlCharacters(result.svg)).toEqual([])
  expect(result.svg).toContain('<title>Clip Name</title>')
  expect(result.svg).toContain('Animated Text')
})
