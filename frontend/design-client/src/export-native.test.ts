import { beforeAll, expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initializePicking, kernelSvgPaths } from './kernel/picking'
import { blank, node, paint } from './model'
import { svgSource, exportBounds, svgExportIssues } from './export'
import { figmaFixture } from './figma-fixtures'
import { copiedScene, deepScene } from './stress-fixtures'
beforeAll(async () =>
  initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  }),
)
test('SVG ellipse export retains exact arc geometry at every display scale', () => {
  const doc = blank(),
    n = node('ellipse', 0, 0, 64, 48)
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  const paths = kernelSvgPaths(n)!
  expect(paths.fill.match(/A/g)).toHaveLength(2)
  expect(paths.fill).toContain('A32 24')
  expect(paths.fill).not.toContain('L')
  expect(svgSource(doc, doc.pages[0].id).source).toContain(paths.fill)
})
test('SVG text uses the same Rust font outlines without relying on a viewer font', () => {
  const doc = blank(),
    n = node('text', 0, 0, 240, 60)
  n.text = '核心 SVG'
  n.fontSize = 24
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  const source = svgSource(doc, doc.pages[0].id).source
  expect(source).not.toContain('<text')
  expect(kernelSvgPaths(n)!.fill.length).toBeGreaterThan(100)
  expect(source).toContain(kernelSvgPaths(n)!.fill)
})
test('unwrapped text ink outside its logical box remains inside export bounds', () => {
  const doc = blank(),
    n = node('text', 0, 0, 10, 20)
  n.text = 'Hello Forma '.repeat(8)
  n.fontSize = 20
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  expect(exportBounds(doc, doc.pages[0].id).width).toBeGreaterThan(500)
})
test('copied deep SVG scenes keep definitions local and every reference resolves', () => {
  const original = deepScene(),
    doc = copiedScene(original),
    source = svgSource(doc, doc.pages[0].id).source
  const ids = [...source.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]),
    known = new Set(ids)
  expect(known.size).toBe(ids.length)
  for (const match of source.matchAll(/(?:href="#|url\(#)([^"\)]+)/g))
    expect(known.has(match[1])).toBe(true)
  for (const id of Object.keys(original.nodes)) expect(source).not.toContain(id)
})
test('offscreen mask geometry does not enlarge a clipped frame export', () => {
  for (const kind of ['mask-overlap', 'mask-outside'] as const) {
    const doc = figmaFixture(kind),
      box = exportBounds(doc, doc.pages[0].id)
    expect(box).toEqual({ x: -40, y: -40, width: 208, height: 208 })
    expect(svgExportIssues(doc, doc.pages[0].id)).toEqual([])
  }
})
test('SVG capability reporting rejects effects and non-isolated translucent groups explicitly', () => {
  const doc = blank(),
    g = node('group', 0, 0, 100, 100),
    r = node('rectangle', 0, 0, 30, 30)
  g.blend = 'pass-through'
  g.opacity = 0.5
  g.children = [r.id]
  doc.nodes[g.id] = g
  doc.nodes[r.id] = r
  doc.pages[0].children = [g.id]
  expect(svgExportIssues(doc, doc.pages[0].id)).toContain('带透明度或蒙版的穿透组')
})

test('kernel-only blends and native-period tiled or adjusted images are explicit SVG issues', () => {
  const doc = blank(), blend = node('rectangle', 0, 0, 40, 30), image = node('rectangle', 50, 0, 40, 30)
  doc.schemaVersion = 38
  blend.blend = 'linear-burn'
  // A native-size period (0 = decoded image extent) has no export-time cell.
  const tiled = { ...paint('#ffffff', 'image'), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII=', tile: { mode: 'grid' as const, size: [0, 0] as [number, number], offset: [0, 0] as [number, number] } }
  image.fills = [tiled]
  doc.nodes = { [blend.id]: blend, [image.id]: image }
  doc.pages[0].children = [blend.id, image.id]
  const issues = svgExportIssues(doc, doc.pages[0].id)
  expect(issues).toContain('线性加深/减淡混合')
  expect(issues).toContain('扩展渐变或图片裁切')
  expect(() => svgSource(doc, doc.pages[0].id)).toThrow(/线性加深|SVG 暂不能无损保留/)
})

test('real WASM SVG export applies viewport scale and opt-in precision without mutating native geometry', () => {
  const doc = blank(), n = node('rectangle', 1.23456, 2.34567, 64.12345, 48.56789)
  doc.nodes[n.id] = n; doc.pages[0].children = [n.id]
  const before = JSON.stringify(doc)
  const original = svgSource(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [n.id] })
  const rounded = svgSource(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [n.id] }, 2, 2)
  expect(original.source).toContain(`translate(${-original.box.x} ${-original.box.y})`)
  expect(rounded.source).toContain(`translate(${Number((-original.box.x).toFixed(2))} ${Number((-original.box.y).toFixed(2))})`)
  expect(rounded.source).toContain(`width="${Number((original.box.width * 2).toFixed(2))}"`)
  expect(rounded.source).not.toBe(original.source)
  expect(JSON.stringify(doc)).toBe(before)
})

test('an authored-period image tile exports as an exact SVG pattern (#2627)', () => {
  const doc = blank()
  doc.schemaVersion = 14
  const n = node('rectangle', 0, 0, 200, 120)
  const fill = paint('#000000', 'image')
  fill.image = 'data:image/png;base64,iVBORw0KGgo='
  fill.tile = {
    mode: 'stagger_horizontal', size: [40, 30], offset: [6, 4],
    alignment: ['start', 'start'], scale: 1, rotation: 90, spacing: [4, 2],
  }
  n.fills = [fill]
  doc.nodes[n.id] = n
  doc.pages[0].children = [n.id]
  expect(svgExportIssues(doc, doc.pages[0].id)).toEqual([])
  const source = svgSource(doc, doc.pages[0].id).source
  expect(source).toContain('<pattern')
  // Authored image size 40×30 is independent of its 4×2 gap.
  expect(source).toContain('width="88" height="64"')
  expect(source).toMatch(/patternTransform="matrix\(6\.123[^)]*\)"/)
  expect(source.match(/<image\b/g)).toHaveLength(5)
  // The even row band carries the half-period brick offset; the odd band
  // keeps the authored phase.
  expect(source).toContain('x="-22" y="0"')
  expect(source).toContain('x="44" y="32"')
  // A native-size period has no decoded extent in the exporter and stays a
  // strict-SVG issue instead of guessing a cell.
  fill.tile = { mode: 'grid', size: [0, 0], offset: [0, 0] }
  expect(svgExportIssues(doc, doc.pages[0].id)).toContain('扩展渐变或图片裁切')
  fill.tile = { mode: 'grid', size: [40, 30], offset: [0, 0] }
  fill.adjust = { exposure: 0.2, contrast: 0, temperature: 0, tint: 0, highlights: 0, shadows: 0, color: 0 }
  expect(svgExportIssues(doc, doc.pages[0].id)).toContain('扩展渐变或图片裁切')
})
