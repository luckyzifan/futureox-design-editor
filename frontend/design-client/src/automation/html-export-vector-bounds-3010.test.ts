import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { blank, node, paint } from '../model'
import { pathNetwork } from '../path-network'
import { codeExportZip } from '../html-handoff'
import { generateDevCode } from '../dev-codegen'
import { exportDesignCode } from './export'

// Regression fixture for #3010: the SVG-import representation (closed vector
// networks) for a blue rounded badge, a white F, a highlight and two grey
// rectangles authored at negative page coordinates.
function issueDocument() {
  const document = blank('futureox-desgin')
  document.schemaVersion = 38
  const frame = node('frame', 0, 0, 512, 512)
  frame.name = 'Sketch layout'
  frame.fills = [paint('#ffffff')]
  // The imported Sketch group is not a clipping frame: PNG/SVG/PDF show its
  // overflow to the left, so the HTML scene must too.
  frame.clip = false
  const badge = node('vector', 96, 88, 320, 320)
  badge.name = 'Blue rounded badge'
  badge.network = pathNetwork('M40 0 H280 C302 0 320 18 320 40 V280 C320 302 302 320 280 320 H40 C18 320 0 302 0 280 V40 C0 18 18 0 40 0 Z')
  badge.fills = [paint('#1f6feb')]
  const letter = node('vector', 140, 148, 120, 160)
  letter.name = 'White F'
  letter.network = pathNetwork('M0 0 H120 V40 H40 V70 H100 V110 H40 V160 H0 Z')
  letter.fills = [paint('#ffffff')]
  const highlight = node('vector', 120, 104, 272, 64)
  highlight.name = 'Top highlight'
  highlight.network = pathNetwork('M24 0 H248 C261 0 272 11 272 24 V40 C272 53 261 64 248 64 H24 C11 64 0 53 0 40 V24 C0 11 11 0 24 0 Z')
  const highlightPaint = paint('#ffffff', 'linear')
  highlightPaint.opacity = 0.18
  highlightPaint.angle = 90
  highlightPaint.stops = [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#ffffff' }]
  highlight.fills = [highlightPaint]
  const left = node('rectangle', -461, 200, 88, 88)
  left.name = 'Left rectangle A'
  left.fills = [paint('#9aa0a6')]
  const below = node('rectangle', -339, 320, 88, 88)
  below.name = 'Left rectangle B'
  below.fills = [paint('#c4c7c5')]
  frame.children = [badge.id, letter.id, highlight.id, left.id, below.id]
  document.nodes = { [frame.id]: frame, [badge.id]: badge, [letter.id]: letter, [highlight.id]: highlight, [left.id]: left, [below.id]: below }
  document.pages[0].children = [frame.id]
  return { document, frame, badge, letter, highlight, left, below }
}

function ruleFor(css: string, selector: string) {
  const start = css.indexOf(`${selector}{`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start) + 1)
}

describe('HTML export keeps geometry and off-scene layers (#3010)', () => {
  it('renders authored vector paths, includes negative layers and sizes the scene to content', () => {
    const { document, badge, letter, highlight, left, below } = issueDocument()
    const result = exportDesignCode(document)
    // The page box is 0..512 and the two left rectangles start at -461/-339.
    expect(result.bounds).toEqual({ x: -461, y: 0, width: 973, height: 512 })
    expect(result.css).toContain('.design-scene{width:973px;height:512px;')
    // Authored coordinates stay untouched and the wrapper brings them into view.
    expect(result.css).toContain('.design-scene-content{left:461px;top:0px}')
    for (const id of [badge.id, letter.id, highlight.id, left.id, below.id])
      expect(result.html).toContain(`data-node-id="${id}"`)
    expect(ruleFor(result.css, result.nodeIdMap[left.id].selector)).toContain('transform:matrix(1,0,0,1,-461,200)')
    expect(ruleFor(result.css, result.nodeIdMap[below.id].selector)).toContain('transform:matrix(1,0,0,1,-339,320)')

    for (const shape of [badge, letter, highlight]) {
      const rule = ruleFor(result.css, result.nodeIdMap[shape.id].selector)
      // The dashed bounding-box placeholder is gone; geometry lives in SVG.
      expect(rule).not.toContain('outline:1px dashed')
      const svg = result.html.slice(result.html.indexOf(`data-node-id="${shape.id}"`))
      expect(svg.slice(0, svg.indexOf('</svg>'))).toContain('<svg class="design-vector"')
    }
    // Rounded corners and the F outline are real curves/segments, not one box.
    const badgePath = /<svg class="design-vector"[^>]*>(?:<defs>[\s\S]*?<\/defs>)?<path d="([^"]+)"/.exec(result.html)?.[1]
    expect(badgePath).toBeTruthy()
    expect(badgePath).toMatch(/C/)
    expect(badgePath!.match(/[MLCQZ]/g)!.length).toBeGreaterThan(8)
    const badgeSvg = result.html.slice(result.html.indexOf(`data-node-id="${badge.id}"`))
    expect(badgeSvg.slice(0, badgeSvg.indexOf('</svg>'))).not.toContain('<image')
    expect(result.html).toContain('fill="#1f6feb"')
    expect(result.html).toContain('fill="#ffffff"')
    const highlightId = result.nodeIdMap[highlight.id].elementId
    expect(result.html).toContain(`<linearGradient id="${highlightId}-fill-0"`)
    expect(result.html).toContain(`fill="url(#${highlightId}-fill-0)"`)
    expect(result.html).toContain('fill="none" stroke=')
    expect(result.html).not.toContain('outline:1px dashed #999')
  })

  it('ships the corrected scene in the generated HTML package', () => {
    const { document, badge, left, below } = issueDocument()
    const result = exportDesignCode(document)
    const files = unzipSync(codeExportZip(result))
    expect(Object.keys(files).sort()).toEqual(['design-manifest.json', 'index.html', 'styles.css'])
    const html = strFromU8(files['index.html'])
    const css = strFromU8(files['styles.css'])
    const manifest = JSON.parse(strFromU8(files['design-manifest.json']))
    expect(html).toContain('<div class="design-scene-content">')
    for (const id of [badge.id, left.id, below.id]) expect(html).toContain(`data-node-id="${id}"`)
    expect(css).toContain('.design-scene{width:973px;height:512px;')
    expect(css).toContain('.design-scene-content{left:461px;top:0px}')
    expect(manifest.bounds).toEqual({ x: -461, y: 0, width: 973, height: 512 })
  })

  it('keeps Dev Mode CSS paint declarations while the HTML package uses SVG', () => {
    const { document, badge } = issueDocument()
    const css = generateDevCode(document, { pageId: document.pages[0].id, nodeIds: [badge.id], platform: 'css', unit: 'px' })
    expect(css).toContain('background-color:#1f6feb')
    const html = exportDesignCode(document).html
    expect(html).toContain('<svg class="design-vector"')
    expect(html).not.toContain('background-color:#1f6feb')
  })

  it('does not paint boolean operands or mask layers as independent boxes', () => {
    const document = blank('boolean children')
    document.schemaVersion = 38
    const shape = node('vector', 0, 0, 200, 200)
    shape.booleanOperation = 'union'
    shape.fills = [paint('#ffffff')]
    const first = node('rectangle', 0, 0, 120, 120)
    first.fills = [paint('#ff0000')]
    const second = node('rectangle', 80, 80, 120, 120)
    second.fills = [paint('#0000ff')]
    const offScene = node('rectangle', -600, 0, 40, 40)
    offScene.fills = [paint('#00ff00')]
    shape.children = [first.id, second.id, offScene.id]
    const mask = node('rectangle', 0, 0, 20, 20)
    mask.mask = true
    mask.fills = [paint('#000000')]
    const normal = node('frame', 220, 0, 100, 100)
    normal.children = [mask.id]
    document.nodes = { [shape.id]: shape, [first.id]: first, [second.id]: second, [offScene.id]: offScene, [mask.id]: mask, [normal.id]: normal }
    document.pages[0].children = [shape.id, normal.id]
    const result = exportDesignCode(document)
    // Composite inputs are not independent scene boxes: the hidden operand at
    // -600 must not inflate the scene bounds.
    expect(result.bounds.x).toBe(0)
    expect(result.html).toContain(`data-node-id="${shape.id}"`)
    for (const id of [first.id, second.id, offScene.id, mask.id])
      expect(result.html).not.toContain(`data-node-id="${id}"`)
  })
})
