import { describe, expect, test } from 'vitest'
import { blank, effect, node, paint, stroke } from './model'
import { svgSource } from './export'
import { pdfVectorIssues } from './export-metadata'
import { importSvg } from './import-svg'
import { translateProperty } from './property-interface-messages'

describe('Round-5 SVG export/import & PDF preflight regressions (#4572, #4573, #4574)', () => {
  test('#4572: clipPath uses clip-rule, outside stroke mask uses padded userSpaceOnUse, open path ignores inside clip', () => {
    const doc = blank()
    const pageId = doc.pages[0].id

    const eoVec = node('vector', 0, 0, 100, 100)
    eoVec.network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }, { id: 'v2', x: 100, y: 100 }, { id: 'v3', x: 0, y: 100 },
        { id: 'v4', x: 25, y: 25 }, { id: 'v5', x: 75, y: 25 }, { id: 'v6', x: 75, y: 75 }, { id: 'v7', x: 25, y: 75 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v0' },
        { id: 'e4', from: 'v4', to: 'v5' }, { id: 'e5', from: 'v5', to: 'v6' }, { id: 'e6', from: 'v6', to: 'v7' }, { id: 'e7', from: 'v7', to: 'v4' },
      ],
    }
    eoVec.fills = [paint('#3366ff')]
    eoVec.strokes = [{ ...stroke('#000000', 6), align: 'inside' }]

    const thinBar = node('rectangle', 0, 140, 200, 4)
    thinBar.fills = [paint('#ff0000')]
    thinBar.strokes = [{ ...stroke('#000000', 10), align: 'outside' }]

    const openLine = node('line', 0, 200, 100, 1)
    openLine.fills = []
    openLine.strokes = [{ ...stroke('#00aa00', 8), align: 'inside' }]

    doc.nodes[eoVec.id] = eoVec
    doc.nodes[thinBar.id] = thinBar
    doc.nodes[openLine.id] = openLine
    doc.pages[0].children = [eoVec.id, thinBar.id, openLine.id]

    const { source } = svgSource(doc, pageId)
    expect(source).toContain(`<clipPath id="clip-${eoVec.id}"><path`)
    const clipMatch = source.match(new RegExp(`<clipPath id="clip-${eoVec.id}">([\\s\\S]*?)</clipPath>`))
    expect(clipMatch?.[1]).toContain('clip-rule="evenodd"')
    expect(clipMatch?.[1]).not.toContain('fill-rule=')

    const maskMatch = source.match(new RegExp(`<mask id="outside-${thinBar.id}"[^>]*>`))
    expect(maskMatch?.[0]).toContain('maskUnits="userSpaceOnUse"')
    expect(maskMatch?.[0]).not.toContain('-100%')

    expect(source).not.toContain(`id="clip-${openLine.id}"`)
    expect(source).not.toContain(`clip-path="url(#clip-${openLine.id})"`)
  })

  test('#4572: frame strokes paint above children, unclipped group filter covers overflowing child, P3 editable text exports cleanly', () => {
    const doc = blank()
    doc.schemaVersion = 40
    doc.colorManagement = { documentSpace: 'display-p3', compositingSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 203 }
    delete doc.rasterProfile
    const pageId = doc.pages[0].id

    const frame = node('frame', 0, 0, 100, 100)
    frame.clip = true
    frame.fills = [paint('#ffffff')]
    frame.strokes = [stroke('#ff0000', 4)]
    const child = node('rectangle', 0, 0, 100, 100)
    child.fills = [paint('#0000ff')]
    frame.children = [child.id]

    const grp = node('group', 150, 0, 40, 40)
    grp.fills = []
    grp.effects = [{ ...effect('shadow'), radius: 4, y: 2 }]
    const overflowChild = node('rectangle', 0, 0, 220, 180)
    overflowChild.fills = [paint('#00ff00')]
    grp.children = [overflowChild.id]

    const p3Text = node('text', 0, 220, 180, 32)
    p3Text.text = 'Hello P3'
    p3Text.fills = [paint('#112233')]
    p3Text.textRuns = [
      { start: 0, end: 5, color: '#ff0000' },
      { start: 5, end: 8, color: 'color(display-p3 0 1 0)' },
    ]

    doc.nodes[child.id] = child
    doc.nodes[frame.id] = frame
    doc.nodes[overflowChild.id] = overflowChild
    doc.nodes[grp.id] = grp
    doc.nodes[p3Text.id] = p3Text
    doc.pages[0].children = [frame.id, grp.id, p3Text.id]

    const { source } = svgSource(doc, pageId, { kind: 'page' }, 1, undefined, 'editable')
    const visualFrame = source.match(new RegExp(`<g id="visual-${frame.id}"[\\s\\S]*?</g></g>`))?.[0] ?? ''
    const childUseIdx = visualFrame.indexOf(`href="#visual-${child.id}"`)
    const strokeUseIdx = visualFrame.indexOf(`href="#surface-strokes-${frame.id}"`)
    expect(childUseIdx).toBeGreaterThan(-1)
    expect(strokeUseIdx).toBeGreaterThan(childUseIdx)

    const filterTag = source.match(new RegExp(`<filter id="effects-${grp.id}"[^>]*>`))?.[0] ?? ''
    const widthMatch = filterTag.match(/\bwidth="([0-9.]+)"/)
    expect(Number(widthMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(220)

    expect(source).toContain('data-editable-text="1"')
    expect(source).toContain('color(display-p3 1 0 0)')
  })

  test('#4573: <use x y clip-path> preserves userSpaceOnUse clip alignment, <use href="#svg"> overrides size, <tspan dx>, opacity="inherit" & empty <style/>', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
      <style></style>
      <defs>
        <clipPath id="cp"><rect x="100" y="0" width="80" height="80"/></clipPath>
        <rect id="r" x="0" y="0" width="80" height="80" fill="#ff0000"/>
        <svg id="icon" viewBox="0 0 100 100"><rect x="0" y="0" width="100" height="100" fill="#00ff00"/></svg>
      </defs>
      <use id="u1" href="#r" x="100" y="0" clip-path="url(#cp)"/>
      <use id="u2" href="#icon" x="0" y="100" width="50" height="50"/>
      <g opacity="0.5"><rect id="inh" x="0" y="200" width="20" height="20" fill="#0000ff" opacity="inherit"/></g>
      <text id="t1" x="10" y="260" font-size="16">Hello<tspan dx="40">World</tspan></text>
    </svg>`

    const { document } = importSvg(svg, 'r5-4573')
    const nodes = Object.values(document.nodes)

    // 1. <use x="100" clip-path="url(#cp)">: wrapper has tx=0, clip rect and target rect both sit at tx=100.
    const clipWrapper = nodes.find(n => n.name === 'u1 / 裁剪')
    expect(clipWrapper).toBeDefined()
    expect(clipWrapper!.transform[4]).toBeCloseTo(0, 5)
    const maskGroup = document.nodes[clipWrapper!.children[0]]
    const clipRect = document.nodes[maskGroup.children[0]]
    const useGroup = document.nodes[clipWrapper!.children[1]]
    const targetRect = document.nodes[useGroup.children[0]]
    expect(clipRect.transform[4]).toBeCloseTo(100, 5)
    expect(targetRect.transform[4]).toBeCloseTo(100, 5)

    // 2. <use href="#icon" width="50" height="50"> creates a 50x50 viewport frame.
    const u2 = nodes.find(n => n.name === 'u2')
    expect(u2).toBeDefined()
    const u2Viewport = document.nodes[u2!.children[0]]
    expect(u2Viewport.width).toBeCloseTo(50, 5)
    expect(u2Viewport.height).toBeCloseTo(50, 5)

    // 3. opacity="inherit" inside <g opacity="0.5"> imports with opacity 0.5 instead of throwing.
    const inh = nodes.find(n => n.name === 'inh')
    expect(inh?.opacity).toBeCloseTo(0.5, 5)

    // 4. <tspan dx="40"> creates a second text chunk shifted past "Hello" + 40.
    const helloNode = nodes.find(n => n.kind === 'text' && n.text === 'Hello')
    const worldNode = nodes.find(n => n.kind === 'text' && n.text === 'World')
    expect(helloNode).toBeDefined()
    expect(worldNode).toBeDefined()
    expect(worldNode!.transform[4]).toBeGreaterThan(helloNode!.transform[4] + 40)
  })

  test('#4574: pdfVectorIssues flags unsupported PDF blend modes and pattern fills with English translations', () => {
    for (const blend of ['linear-burn', 'linear-dodge', 'plus-darker', 'plus-lighter'] as const) {
      const doc = blank()
      const rect = node('rectangle', 0, 0, 60, 60)
      rect.blend = blend
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      expect(pdfVectorIssues(doc, doc.pages[0].id)).toContain('混合模式')
    }

    const patDoc = blank()
    const patRect = node('rectangle', 0, 0, 60, 60)
    patRect.fills = [paint('#000000', 'pattern')]
    patDoc.nodes[patRect.id] = patRect
    patDoc.pages[0].children = [patRect.id]
    expect(pdfVectorIssues(patDoc, patDoc.pages[0].id)).toContain('图案填充')

    expect(translateProperty('混合模式', 'en')).not.toMatch(/[\u4e00-\u9fff]/)
    expect(translateProperty('图案填充', 'en')).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
