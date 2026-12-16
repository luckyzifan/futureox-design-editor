import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is the installed CPU XML test host.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { validateDocument, type DesignDocument, type DesignNode } from './model'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'

const host = new JSDOM('')
beforeAll(() => {
  vi.stubGlobal('DOMParser', host.window.DOMParser)
  vi.stubGlobal('document', host.window.document)
})
afterAll(() => {
  host.window.close()
  vi.unstubAllGlobals()
})
afterEach(() => {
  vi.restoreAllMocks()
})

function renderRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const rgba = engine.render_rgba(
      JSON.stringify({
        pageId: doc.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        grid: false,
        rasterProfile: 'analytic',
      }),
    )
    return rgba instanceof Uint8Array ? rgba : Uint8Array.from(rgba as ArrayLike<number>)
  } finally {
    engine.free()
  }
}

function visiblePixelStats(doc: DesignDocument, width: number, height: number) {
  const rgba = renderRgba(doc, width, height)
  let count = 0
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = rgba[(y * width + x) * 4 + 3]
      if (alpha === 0) continue
      count++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return { count, minX, maxX, minY, maxY, rgba }
}

function pixel(rgba: Uint8Array, width: number, x: number, y: number): number[] {
  const at = (y * width + x) * 4
  return [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]]
}

function nodeByName(doc: DesignDocument, name: string): DesignNode {
  return Object.values(doc.nodes).find(n => n.name === name)!
}

function groupClipSvg({
  outerTransform = '',
  innerTransform = '',
  binding = 'clip-path="url(#qa-clip)"',
}: {
  outerTransform?: string
  innerTransform?: string
  binding?: string
} = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="96" viewBox="0 0 128 96">
    <defs>
      <clipPath id="qa-clip" clipPathUnits="objectBoundingBox">
        <rect x=".25" y=".25" width=".5" height=".5"/>
      </clipPath>
    </defs>
    <g id="outer"${outerTransform ? ` transform="${outerTransform}"` : ''}>
      <g id="inner"${innerTransform ? ` transform="${innerTransform}"` : ''} ${binding}>
        <rect id="target" x="18" y="16" width="64" height="44" fill="#d34b68"/>
      </g>
    </g>
  </svg>`
}

describe('#3549 SVG group objectBoundingBox clip paths', () => {
  test.each([
    {
      name: 'presentation attribute + translate',
      outerTransform: 'translate(11 7)',
      binding: 'clip-path="url(#qa-clip)"',
      expected: { count: 704, minX: 45, maxX: 76, minY: 34, maxY: 55 },
    },
    {
      name: 'inline style + translate',
      outerTransform: 'translate(11 7)',
      binding: 'style="clip-path:url(#qa-clip)"',
      expected: { count: 704, minX: 45, maxX: 76, minY: 34, maxY: 55 },
    },
    {
      name: 'presentation attribute + horizontal mirror on outer group',
      outerTransform: 'translate(90 7) scale(-1 1)',
      binding: 'clip-path="url(#qa-clip)"',
      expected: { count: 704, minX: 24, maxX: 55, minY: 34, maxY: 55 },
    },
    {
      name: 'inline style + vertical mirror on outer group',
      outerTransform: 'translate(11 70) scale(1 -1)',
      binding: 'style="clip-path:url(#qa-clip)"',
      expected: { count: 704, minX: 45, maxX: 76, minY: 21, maxY: 42 },
    },
    {
      name: 'presentation attribute + mirror on the clipped group itself',
      innerTransform: 'translate(90 7) scale(-1 1)',
      binding: 'clip-path="url(#qa-clip)"',
      expected: { count: 704, minX: 24, maxX: 55, minY: 34, maxY: 55 },
    },
  ])('imports and renders the issue sample: $name', ({ outerTransform, innerTransform, binding, expected }) => {
    const result = importSvg(groupClipSvg({ outerTransform, innerTransform, binding }))
    const doc = validateDocument(result.document)
    expect(result.warnings).toEqual([])

    const outer = nodeByName(doc, 'outer')
    const inner = nodeByName(doc, 'inner')
    const target = nodeByName(doc, 'target')
    const wrapper = nodeByName(doc, 'inner / 裁剪')
    const mask = Object.values(doc.nodes).find(n => n.mask)!

    expect(outer.kind).toBe('group')
    expect(inner.kind).toBe('group')
    expect(target.kind).toBe('rectangle')
    expect(target.fills[0].color).toBe('#d34b68')
    expect(wrapper.kind).toBe('group')
    expect(wrapper.children).toEqual([mask.id, inner.id])
    expect(outer.children).toEqual([wrapper.id])
    expect(inner.children).toEqual([target.id])
    expect(mask.kind).toBe('group')
    expect(mask.maskType).toBe('alpha')
    expect(mask.transform).toEqual([64, 0, 0, 44, 18, 16])
    expect(mask.children).toHaveLength(1)
    const clipShape = doc.nodes[mask.children[0]]
    expect(clipShape.fills[0].color).toBe('#ffffff')
    expect(clipShape.strokes).toHaveLength(0)

    const stats = visiblePixelStats(doc, 128, 96)
    expect(stats.count).toBe(expected.count)
    expect({ minX: stats.minX, maxX: stats.maxX, minY: stats.minY, maxY: stats.maxY }).toEqual({
      minX: expected.minX,
      maxX: expected.maxX,
      minY: expected.minY,
      maxY: expected.maxY,
    })
    const [r, g, b, a] = pixel(stats.rgba, 128, expected.minX + 4, expected.minY + 4)
    expect([r, g, b, a]).toEqual([0xd3, 0x4b, 0x68, 255])

    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc)))
    const reopenedStats = visiblePixelStats(reopened, 128, 96)
    expect(reopenedStats.rgba).toEqual(stats.rgba)
    const reopenedMask = Object.values(reopened.nodes).find(n => n.mask)!
    expect(reopenedMask.transform).toEqual(mask.transform)
    expect(nodeByName(reopened, 'target').kind).toBe('rectangle')
  })

  test('unions nested group content bounds in the clipped group local space', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="80" viewBox="0 0 140 80">
      <defs>
        <clipPath id="c" clipPathUnits="objectBoundingBox">
          <rect x="0" y="0" width=".5" height=".5"/>
        </clipPath>
      </defs>
      <g id="outer" clip-path="url(#c)">
        <rect id="first" x="10" y="10" width="40" height="40" fill="#ff0000"/>
        <g id="nested" transform="translate(50 10)">
          <rect id="second" x="0" y="0" width="60" height="40" fill="#0000ff"/>
        </g>
      </g>
    </svg>`
    const doc = validateDocument(importSvg(svg).document)
    const mask = Object.values(doc.nodes).find(n => n.mask)!
    expect(mask.transform).toEqual([100, 0, 0, 40, 10, 10])
    expect(nodeByName(doc, 'nested').transform).toEqual([1, 0, 0, 1, 50, 10])
    expect(nodeByName(doc, 'second').fills[0].color).toBe('#0000ff')

    const stats = visiblePixelStats(doc, 140, 80)
    expect(stats.count).toBe(1000)
    expect({ minX: stats.minX, maxX: stats.maxX, minY: stats.minY, maxY: stats.maxY }).toEqual({
      minX: 10,
      maxX: 59,
      minY: 10,
      maxY: 29,
    })
    expect(pixel(stats.rgba, 140, 30, 20)).toEqual([255, 0, 0, 255])
    expect(pixel(stats.rgba, 140, 55, 20)).toEqual([0, 0, 255, 255])
  })

  test('uses exact transformed geometry extrema for the bounding box', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">
      <defs>
        <clipPath id="c" clipPathUnits="objectBoundingBox">
          <rect x="0" y="0" width="1" height="1"/>
        </clipPath>
      </defs>
      <g id="clipped" clip-path="url(#c)">
        <ellipse id="e" cx="0" cy="0" rx="20" ry="10" transform="rotate(45)"/>
      </g>
    </svg>`
    const doc = validateDocument(importSvg(svg).document)
    const mask = Object.values(doc.nodes).find(n => n.mask)!
    // A 40x20 ellipse rotated 45° has a tight AABB of 2*sqrt(20²+10²)/sqrt(2) = sqrt(1000),
    // not the larger AABB of transformed local-box corners.
    expect(mask.transform[0]).toBeCloseTo(Math.sqrt(1000), 4)
    expect(mask.transform[3]).toBeCloseTo(Math.sqrt(1000), 4)
    expect(mask.transform[4]).toBeCloseTo(-Math.sqrt(250), 4)
    expect(mask.transform[5]).toBeCloseTo(-Math.sqrt(250), 4)
  })

  test('keeps the explicit diagnostic for objectBoundingBox masks on groups', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">
      <defs>
        <mask id="m" maskContentUnits="objectBoundingBox">
          <rect x="0" y="0" width="1" height="1" fill="#ffffff"/>
        </mask>
      </defs>
      <g mask="url(#m)">
        <rect x="10" y="10" width="40" height="20" fill="#ff0000"/>
      </g>
    </svg>`
    expect(() => importSvg(svg)).toThrow(/objectBoundingBox 蒙版/)
  })

  test('keeps explicit diagnostics for empty, degenerate, and unmeasurable group bounds', () => {
    const wrap = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">
      <defs>
        <clipPath id="c" clipPathUnits="objectBoundingBox">
          <rect x="0" y="0" width="1" height="1"/>
        </clipPath>
      </defs>
      ${body}
    </svg>`
    expect(() => importSvg(wrap('<g clip-path="url(#c)"></g>'))).toThrow(
      /objectBoundingBox 裁剪边界为空或无法可靠计算/,
    )
    expect(() => importSvg(wrap('<g clip-path="url(#c)"><rect x="10" y="10" width="0" height="20" fill="#ff0000"/></g>'))).toThrow(
      /objectBoundingBox 裁剪边界为空或无法可靠计算/,
    )
    expect(() => importSvg(wrap('<g clip-path="url(#c)"><text x="10" y="20">Text</text></g>'))).toThrow(
      /objectBoundingBox 裁剪边界为空或无法可靠计算/,
    )
  })
})
