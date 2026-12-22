import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { svgSource } from './export'
import { importSvg } from './import-svg'
import { importSvgArtifact } from './import-svg-artifact'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { installDom } from './test-dom'

const DEFAULT_FONT = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
let host: ReturnType<typeof installDom>

beforeAll(() => {
  host = installDom(['DOMParser', 'document'])
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})

function renderRgba(doc: DesignDocument, width = 480, height = 160) {
  const engine = new VectorEngine()
  try {
    engine.load_font(DEFAULT_FONT)
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'analytic',
    })).slice()
  } finally {
    engine.free()
  }
}

function countAlphas(rgba: Uint8Array) {
  let opaque = 0, red = 0, green = 0, blue = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3]
    if (a > 0) opaque++
    if (a > 200 && r > g + 60 && r > b + 60) red++
    if (a > 200 && g > r + 40 && g > b + 20) green++
    if (a > 200 && b > r + 40 && b > g + 20) blue++
  }
  return { opaque, red, green, blue }
}

function makeCover(layout: 'sketch' | 'figma') {
  const doc = blank(layout === 'sketch' ? 'Sketch Cover' : 'Figma Cover')
  doc.schemaVersion = 40
  const cover = node('frame', 0, 0, 480, 160)
  cover.name = 'Cover'
  cover.clip = true
  cover.fills = [paint('#f4f1ea')]

  const heading = node('text', 24, 24, 180, 48)
  heading.name = 'Cover Links'
  heading.text = 'Cover Link'
  heading.fontSize = 24
  heading.fills = [paint('#112233')]
  heading.textStyle = { ...defaultTextStyle() }
  heading.textRuns = [
    { start: 0, end: 5, color: '#c81e1e', link: 'https://example.com/cover' },
    { start: 5, end: 9, link: 'mailto:cover@example.com' },
  ]

  const card = node('rectangle', layout === 'sketch' ? 24 : 0, layout === 'sketch' ? 88 : 0, 160, 44)
  card.name = 'Card'
  card.radii = [8, 8, 8, 8]
  card.fills = [paint('#2255aa')]
  const dot = node('ellipse', layout === 'sketch' ? 220 : 0, layout === 'sketch' ? 88 : 0, 44, 44)
  dot.name = 'Dot'
  dot.fills = [paint('#22aa55')]

  if (layout === 'figma') {
    cover.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16, padding: [24, 24, 24, 24], align: 'center' }
    heading.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    card.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    dot.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    cover.children = [heading.id, card.id, dot.id]
  } else {
    cover.children = [card.id, dot.id, heading.id]
  }
  for (const item of [cover, heading, card, dot]) doc.nodes[item.id] = item
  doc.pages[0].children = [cover.id]
  return { doc: validateDocument(doc), coverId: cover.id }
}

function appCoverSvg(layout: 'sketch' | 'figma') {
  const { doc, coverId } = makeCover(layout)
  return { doc, source: svgSource(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [coverId] }).source }
}

test('#5205 Sketch layout: app-exported Cover SVG with two <a> wrappers imports and cold-renders identically', () => {
  const { doc, source } = appCoverSvg('sketch')
  expect(source.match(/<a\b/g)).toHaveLength(2)
  expect(source).toContain('href="https://example.com/cover"')
  expect(source).toContain('href="mailto:cover@example.com"')

  const imported = validateDocument(importSvg(source, 'sketch-cover.svg').document)
  const cold = validateDocument(decodeDocumentBinary(encodeDocumentBinary(imported)) as DesignDocument)
  expect(Object.values(cold.nodes).some(item => item.kind === 'vector')).toBe(true)
  const expected = renderRgba(doc)
  const actual = renderRgba(cold)
  let maxDelta = 0
  for (let i = 0; i < expected.length; i++) {
    const delta = Math.abs(expected[i] - actual[i])
    if (delta > maxDelta) maxDelta = delta
  }
  expect(maxDelta).toBeLessThanOrEqual(2)
  expect(countAlphas(actual).opaque).toBe(countAlphas(expected).opaque)
  expect(countAlphas(actual).opaque).toBe(480 * 160)

  const artifact = importSvgArtifact(new TextEncoder().encode(source), 'svg')
  expect(Object.values(artifact.document.nodes).some(item => item.kind === 'vector')).toBe(true)
})

test('#5207 Figma layout: app-exported Cover SVG with two <a> wrappers imports and cold-renders Cover content', () => {
  const { source } = appCoverSvg('figma')
  expect(source.match(/<a\b/g)).toHaveLength(2)
  expect(source).toContain('href="https://example.com/cover"')
  expect(source).toContain('href="mailto:cover@example.com"')

  const imported = validateDocument(importSvg(source, 'figma-cover.svg').document)
  expect(Object.values(imported.nodes).filter(item => item.name === 'a').length).toBeGreaterThanOrEqual(2)
  const cold = validateDocument(decodeDocumentBinary(encodeDocumentBinary(imported)) as DesignDocument)
  const pixels = renderRgba(cold)
  const counts = countAlphas(pixels)
  expect(counts.opaque).toBe(480 * 160)
  expect(counts.red).toBeGreaterThan(0)
  expect(counts.green).toBeGreaterThan(0)
  expect(counts.blue).toBeGreaterThan(0)

  const artifact = importSvgArtifact(new TextEncoder().encode(source), 'svg')
  expect(Object.values(artifact.document.nodes).filter(item => item.kind === 'vector').length).toBeGreaterThan(0)
})

test('SVG <a> wrappers preserve nested shapes, xlink/namespaced text links and drop local targets safely', () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="220" height="100">
    <a href="https://example.com/outer" target="_blank" rel="noopener noreferrer">
      <rect id="wrapped-rect" x="10" y="10" width="30" height="20" fill="#ff0000"/>
      <a xlink:href="https://example.com/inner">
        <circle id="wrapped-dot" cx="70" cy="20" r="10" fill="#00ff00"/>
        <text id="outer-text" x="90" y="24" font-size="16" fill="#0000ff"><a xlink:href="mailto:text@example.com">Mail</a></text>
      </a>
    </a>
    <a xlink:href="HTTPS://Example.com/Case"><text id="upper-link" x="60" y="50" font-size="16">Upper</text></a>
    <a href="#local"><text id="local-link" x="60" y="74" font-size="14">Local</text></a>
  </svg>`
  const doc = validateDocument(importSvg(source, 'anchors.svg').document)
  const byName = (name: string): DesignNode | undefined => Object.values(doc.nodes).find(item => item.name === name)
  expect(byName('wrapped-rect')?.fills[0].color).toBe('#ff0000')
  expect(byName('wrapped-dot')?.fills[0].color).toBe('#00ff00')
  const mailText = Object.values(doc.nodes).find(item => item.kind === 'text' && item.text === 'Mail')
  expect(mailText?.textRuns).toEqual([{ start: 0, end: 4, link: 'mailto:text@example.com' }])
  const upperText = Object.values(doc.nodes).find(item => item.kind === 'text' && item.text === 'Upper')
  expect(upperText?.textRuns).toEqual([{ start: 0, end: 5, link: 'https://Example.com/Case' }])
  const localText = Object.values(doc.nodes).find(item => item.kind === 'text' && item.text === 'Local')
  expect(localText).toBeDefined()
  expect(localText?.textRuns).toBeUndefined()
  expect(() => importSvgArtifact(new TextEncoder().encode(source), 'svg')).not.toThrow()
})

test.each([
  ['javascript href', '<a href="javascript:alert(1)"><path d="M0 0L10 0L10 10Z"/></a>'],
  ['entity-obfuscated scheme', '<a href="java&#10;script:alert(1)"><path d="M0 0L10 0L10 10Z"/></a>'],
  ['data xlink href', '<a xlink:href="data:text/html,alert(1)"><path d="M0 0L10 0L10 10Z"/></a>'],
  ['vbscript href', '<a href="vbscript:msgbox(1)"><rect width="10" height="10"/></a>'],
  ['nested malicious anchor', '<a href="https://example.com/safe"><a xlink:href="file:///etc/passwd"><rect width="10" height="10"/></a></a>'],
  ['uppercase javascript scheme', '<a href="JAVASCRIPT:alert(1)"><rect width="10" height="10"/></a>'],
])('malicious SVG anchor %s fails closed in regular and strict imports', (_name, anchor) => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20">${anchor}</svg>`
  expect(() => importSvg(source)).toThrow(/SVG 链接地址不安全或不支持/)
  expect(() => importSvgArtifact(new TextEncoder().encode(source), 'svg')).toThrow(/SVG 链接地址不安全或不支持/)
})
