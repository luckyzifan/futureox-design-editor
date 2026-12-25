import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { importSvg } from './import-svg'
import { importSvgArtifact } from './import-svg-artifact'
import { pathNetwork, parseSvgPathCommands } from './path-network'
import { validateDocument, type DesignDocument, type DesignNode } from './model'
import { installDom } from './test-dom'

let host: ReturnType<typeof installDom>
beforeAll(() => {
  host = installDom(['DOMParser', 'document'])
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})
afterEach(() => vi.restoreAllMocks())

const svg = (content: string, attrs = 'width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${content}</svg>`
const importValid = (source: string): DesignDocument => validateDocument(importSvg(source).document)
const byName = (doc: DesignDocument, name: string): DesignNode =>
  Object.values(doc.nodes).find(node => node.name === name)!

test('#6159 pattern tiling bounds tiny and overflowing tiles before iteration', () => {
  for (const width of ['1e-14', '1e-300']) {
    const source = svg(`<defs><pattern id="p" width="${width}" height="10" patternUnits="userSpaceOnUse"><rect width="1" height="1" fill="red"/></pattern></defs><rect width="100" height="100" fill="url(#p)"/>`)
    const started = performance.now()
    const result = importSvg(source)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(result.warnings).toContain('SVG pattern 平铺数量超出上限，已跳过该图案填充')
    const doc = validateDocument(result.document)
    expect(Object.values(doc.nodes).some(node => node.name.endsWith(' / pattern'))).toBe(false)
  }
})

test('#6159 zero-size rect/circle/ellipse/image layers are omitted instead of producing invalid nodes', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
  const source = svg(`
    <defs><clipPath id="empty-clip"><rect width="0" height="20"/></clipPath></defs>
    <rect id="zero-rect" width="0" height="50" fill="#ff0000"/>
    <circle id="zero-circle" cx="10" cy="10" r="0" fill="#00ff00"/>
    <ellipse id="zero-rx" cx="20" cy="20" rx="0" ry="5" fill="#0000ff"/>
    <ellipse id="zero-ry" cx="30" cy="30" rx="5" ry="0" fill="#0000ff"/>
    <image id="zero-image" x="0" y="0" width="0" height="20" href="${png}"/>
    <rect id="kept" x="40" y="40" width="20" height="20" fill="#123456"/>
    <rect id="clipped" x="0" y="0" width="30" height="30" fill="#654321" clip-path="url(#empty-clip)"/>
  `)
  const doc = importValid(source)
  for (const name of ['zero-rect', 'zero-circle', 'zero-rx', 'zero-ry', 'zero-image']) {
    expect(Object.values(doc.nodes).some(node => node.name === name)).toBe(false)
  }
  expect(Object.values(doc.nodes).every(node => node.width > 0 && node.height > 0)).toBe(true)
  expect(byName(doc, 'kept').fills[0].color).toBe('#123456')
})

test('#6159 Display P3 in tspan run colors and filter effects promotes and tags the document', () => {
  const textDoc = importValid(svg(`<text id="p3-text" x="0" y="30" font-size="20" fill="#ff0000">Hi <tspan fill="color(display-p3 1 0 0)">P3</tspan></text>`))
  expect(textDoc.colorManagement?.documentSpace).toBe('display-p3')
  const text = byName(textDoc, 'p3-text')
  expect(text.fills[0].color).toBe('color(srgb 1 0 0)')
  expect(text.textRuns?.some(run => run.color === 'color(display-p3 1 0 0)')).toBe(true)

  const shadowDoc = importValid(svg(`
    <defs><filter id="p3-shadow"><feDropShadow dx="1" dy="2" stdDeviation="1" flood-color="color(display-p3 1 0 0)"/></filter></defs>
    <rect id="shadowed" width="20" height="20" fill="#0000ff" filter="url(#p3-shadow)"/>
  `))
  expect(shadowDoc.colorManagement?.documentSpace).toBe('display-p3')
  const shadowed = byName(shadowDoc, 'shadowed')
  expect(shadowed.fills[0].color).toBe('color(srgb 0 0 1)')
  expect(shadowed.effects[0].color).toBe('color(display-p3 1 0 0)')

  const taggedShadowDoc = importValid(svg(`
    <defs><filter id="srgb-shadow"><feDropShadow flood-color="#000000"/></filter></defs>
    <rect id="mixed" width="20" height="20" fill="color(display-p3 0 1 0)" filter="url(#srgb-shadow)"/>
  `))
  expect(byName(taggedShadowDoc, 'mixed').effects[0].color).toBe('color(srgb 0 0 0)')

  const floodDoc = importValid(svg(`
    <defs>
      <filter id="p3-flood">
        <feGaussianBlur in="SourceAlpha" stdDeviation="2"/>
        <feOffset dx="1" dy="1" result="offsetblur"/>
        <feFlood flood-color="color(display-p3 0 1 0)" flood-opacity=".5"/>
        <feComposite in2="offsetblur" operator="in"/>
        <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    </defs>
    <rect id="flood-p3" width="20" height="20" fill="#ffffff" filter="url(#p3-flood)"/>
  `))
  expect(byName(floodDoc, 'flood-p3').fills[0].color).toBe('color(srgb 1 1 1)')
  expect(byName(floodDoc, 'flood-p3').effects[0]).toMatchObject({
    color: 'color(display-p3 0 1 0)',
    opacity: 0.5,
  })
})

test('#6159 SVG 2 arc normalization handles coincident endpoints, negative radii, extreme radii and non-finite coordinates', () => {
  const coincident = pathNetwork('M 10 10 A 20 20 0 1 0 10 10 L 50 50')
  expect(coincident.vertices.map(v => [v.x, v.y])).toEqual([[10, 10], [50, 50]])
  expect(coincident.edges).toHaveLength(1)

  const positive = parseSvgPathCommands('M 0 0 A 10 20 0 0 1 50 50')
  expect(parseSvgPathCommands('M 0 0 A -10 -20 0 0 1 50 50')).toEqual(positive)
  expect(parseSvgPathCommands('M0 0a-10-20 0 0 1 50 50')).toEqual(positive)

  for (const d of [
    'M 0 0 A 1e20 1e20 0 0 1 50 50',
    'M 0 0 A 1e155 1e155 0 0 1 50 50',
    'M 0 0 A 1e155 1e155 0 1 0 50 50',
  ]) {
    const commands = parseSvgPathCommands(d)
    expect(commands.length).toBeGreaterThan(1)
    expect(JSON.stringify(commands)).not.toContain('null')
    expect(commands.some(c => c.type === 32 && c.x === 50 && c.y === 50)).toBe(true)
    for (const command of commands) {
      for (const value of Object.values(command)) {
        if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true)
      }
    }
  }

  expect(() => parseSvgPathCommands('M 0 0 L 1e309 10')).toThrow(/路径数值/)
  expect(() => importSvg(svg('<path d="M 0 0 L 1e309 10"/>'))).toThrow(/路径数值/)
})

test('#6159 tspan fills become run overrides and per-span stroke differences fail closed', () => {
  const doc = importValid(svg(`
    <text id="two-fills" x="10" y="40" font-size="24" fill="#ff0000">
      <tspan fill="none">A</tspan><tspan fill="#00ff00">B</tspan>
    </text>
  `))
  const text = byName(doc, 'two-fills')
  expect(text.kind).toBe('text')
  expect(text.text).toBe('AB')
  expect(text.fills[0].color).toBe('#ff0000')
  expect(text.textRuns).toEqual([
    { start: 0, end: 1, color: 'color(srgb 0 0 0 / 0)' },
    { start: 1, end: 2, color: '#00ff00' },
  ])

  const single = importValid(svg(`
    <text id="one-stroke" x="10" y="40" font-size="24" fill="#000000">
      <tspan stroke="#ff0000" stroke-width="2">A</tspan>
    </text>
  `))
  expect(byName(single, 'one-stroke').strokes[0]).toMatchObject({ width: 2, paint: { color: '#ff0000' } })

  expect(() => importSvg(svg(`
    <text id="mixed-stroke" x="10" y="40" font-size="24" fill="#000000">
      <tspan stroke="#ff0000" stroke-width="2">A</tspan><tspan>B</tspan>
    </text>
  `))).toThrow(/描边样式不一致/)
})

test('#6159 filter flood-color resolves currentColor and inline style', () => {
  const inherited = importValid(svg(`
    <defs><filter id="f"><feDropShadow dx="1" dy="2" stdDeviation="1" flood-color="currentColor"/></filter></defs>
    <rect id="inherited" width="20" height="20" filter="url(#f)"/>
  `, 'width="100" height="100" color="#123456"'))
  expect(byName(inherited, 'inherited').effects[0]).toMatchObject({ color: '#123456', opacity: 1 })

  const inline = importValid(svg(`
    <defs>
      <filter id="drop" color="#111111">
        <feDropShadow flood-color="currentColor" style="color: #00aa00; flood-color: currentColor; flood-opacity: .5"/>
      </filter>
      <filter id="flood">
        <feGaussianBlur in="SourceAlpha" stdDeviation="2"/>
        <feOffset dx="1" dy="1" result="offsetblur"/>
        <feFlood flood-color="currentColor" style="color: #0000ff; flood-opacity: .25"/>
        <feComposite in2="offsetblur" operator="in"/>
        <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    </defs>
    <rect id="drop-rect" width="20" height="20" filter="url(#drop)"/>
    <rect id="flood-rect" x="30" width="20" height="20" filter="url(#flood)"/>
  `))
  expect(byName(inline, 'drop-rect').effects[0]).toMatchObject({ color: '#00aa00', opacity: 0.5 })
  expect(byName(inline, 'flood-rect').effects[0]).toMatchObject({ color: '#0000ff', opacity: 0.25 })

  const targetColor = importValid(svg(`
    <defs><filter id="f"><feDropShadow flood-color="currentColor"/></filter></defs>
    <rect id="colored-target" width="20" height="20" color="#abcdef" filter="url(#f)"/>
  `))
  expect(byName(targetColor, 'colored-target').effects[0]).toMatchObject({ color: '#abcdef', opacity: 1 })

  const strict = importSvgArtifact(new TextEncoder().encode(svg(`
    <defs><filter id="f"><feDropShadow flood-color="currentColor" style="color: #00aa00; flood-opacity: .5"/></filter></defs>
    <rect id="strict-drop" width="20" height="20" filter="url(#f)"/>
  `)), 'svg')
  expect(byName(validateDocument(strict.document), 'strict-drop').effects[0]).toMatchObject({ color: '#00aa00', opacity: 0.5 })
})
