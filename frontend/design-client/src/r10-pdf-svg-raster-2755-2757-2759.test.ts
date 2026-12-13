import { deflateSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is the installed CPU XML test host.
import { JSDOM } from 'jsdom'
import { blank, effect, node, paint, validateDocument } from './model'
import { defaultColorSettings } from './color'
import { pdfVectorIssues } from './export-metadata'
import { svgSource } from './export'
import { importSvg } from './import-svg'
import { admitRasterDataUrl, hasKnownStillRasterMagic, imageData } from './image-import'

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

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) {
    c ^= byte
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

function makeMinimalPng(bitDepth: 8 | 16): string {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, 2, false)
  view.setUint32(4, 2, false)
  ihdr[8] = bitDepth
  ihdr[9] = 6 // RGBA
  const rowBytes = 1 + 2 * 4 * (bitDepth === 16 ? 2 : 1)
  const raw = new Uint8Array(rowBytes * 2)
  raw.fill(0xff)
  raw[0] = 0
  raw[rowBytes] = 0
  const chunks = [
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', new Uint8Array(deflateSync(raw))),
    pngChunk('IEND', new Uint8Array(0)),
  ]
  const total = chunks.reduce((sum, c) => sum + c.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    bytes.set(c, offset)
    offset += c.length
  }
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

describe('#2755 pdfVectorIssues transparent & unsupported gradients', () => {
  test('flags unmanaged premultiplied varying-color + varying-alpha sRGB gradients', () => {
    for (const stops of [
      [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff80' },
      ],
      [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: 'color(srgb 0 0 1 / 0.5)' },
      ],
    ]) {
      const doc = blank('grad-alpha')
      const rect = node('rectangle', 0, 0, 100, 50)
      rect.name = 'Rect'
      rect.fills = [{ ...paint('#000000'), kind: 'linear', stops }]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      expect(pdfVectorIssues(doc, doc.pages[0].id)).toContain('透明渐变')
    }
  })

  test('allows unmanaged zero-alpha fade and flags angular/diamond gradients', () => {
    const fadeDoc = blank('grad-fade')
    const fadeRect = node('rectangle', 0, 0, 100, 50)
    fadeRect.name = 'Fade'
    fadeRect.fills = [
      {
        ...paint('#000000'),
        kind: 'linear',
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: 'color(srgb 0 0 1 / 0)' },
        ],
      },
    ]
    fadeDoc.nodes[fadeRect.id] = fadeRect
    fadeDoc.pages[0].children = [fadeRect.id]
    expect(pdfVectorIssues(fadeDoc, fadeDoc.pages[0].id)).not.toContain('透明渐变')

    for (const kind of ['angular', 'diamond'] as const) {
      const doc = blank(`grad-${kind}`)
      const rect = node('rectangle', 0, 0, 100, 50)
      rect.name = 'Unsupported'
      rect.fills = [
        {
          ...paint('#000000'),
          kind,
          stops: [
            { offset: 0, color: '#ff0000' },
            { offset: 1, color: '#0000ff' },
          ],
        },
      ]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      expect(pdfVectorIssues(doc, doc.pages[0].id)).toContain('角向/菱形渐变')
    }
  })
})

describe('#2757 live SVG exporter filter & paint exactness', () => {
  test('inner-shadow spread uses erode for positive spread and dilate for negative spread', () => {
    const posDoc = blank('inner-pos')
    const posRect = node('rectangle', 0, 0, 80, 80)
    posRect.name = 'Pos'
    posRect.fills = [paint('#ffffff')]
    posRect.effects = [{ ...effect('inner-shadow'), color: '#000000', radius: 4, spread: 10, x: 0, y: 0 }]
    posDoc.nodes[posRect.id] = posRect
    posDoc.pages[0].children = [posRect.id]
    const posSvg = svgSource(posDoc, posDoc.pages[0].id).source
    expect(posSvg).toContain('operator="erode" radius="10"')
    expect(posSvg).not.toContain('operator="dilate" radius="10"')

    const negDoc = blank('inner-neg')
    const negRect = node('rectangle', 0, 0, 80, 80)
    negRect.name = 'Neg'
    negRect.fills = [paint('#ffffff')]
    negRect.effects = [{ ...effect('inner-shadow'), color: '#000000', radius: 4, spread: -4, x: 0, y: 0 }]
    negDoc.nodes[negRect.id] = negRect
    negDoc.pages[0].children = [negRect.id]
    const negSvg = svgSource(negDoc, negDoc.pages[0].id).source
    expect(negSvg).toContain('operator="dilate" radius="4"')
  })

  test('stacked drop shadows share pre-shadow silhouette and support shadow knockout', () => {
    const doc = blank('stacked-shadows')
    const rect = node('rectangle', 0, 0, 80, 80)
    rect.name = 'Card'
    rect.fills = [paint('#0000ff80')]
    rect.effects = [
      { ...effect('shadow'), color: '#ff0000', radius: 6, spread: 0, x: 0, y: 4, showShadowBehindNode: false },
      { ...effect('shadow'), color: '#00ff00', radius: 10, spread: 0, x: 0, y: 12 },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const svg = svgSource(doc, doc.pages[0].id).source
    // Both drop shadows must extract alpha from SourceGraphic, never from fx0.
    expect(svg.match(/in="SourceGraphic" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"/g)).toHaveLength(2)
    expect(svg).not.toContain('in="fx0" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"')
    expect(svg).toContain('operator="out"')
  })

  test('progressive blur does not collapse to stdDeviation=0.5 and unsupported paints emit no dangling url()', () => {
    const doc = blank('prog-and-paints')
    const prog = node('rectangle', 0, 0, 100, 100)
    prog.name = 'Prog'
    prog.fills = [paint('#ff0000')]
    prog.effects = [
      {
        ...effect('blur'),
        radius: 1,
        gradientBlur: { startCount: 4, endCount: 20, start: [0.5, 0], end: [0.5, 1], smooth: true },
      },
    ]
    const angular = node('rectangle', 120, 0, 60, 60)
    angular.name = 'Ang'
    angular.fills = [
      {
        ...paint('#112233'),
        kind: 'angular',
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#0000ff' },
        ],
      },
    ]
    const diamond = node('rectangle', 200, 0, 60, 60)
    diamond.name = 'Dia'
    diamond.fills = [
      {
        ...paint('#112233'),
        kind: 'diamond',
        stops: [
          { offset: 0, color: '#00ff00' },
          { offset: 1, color: '#0000ff' },
        ],
      },
    ]
    doc.nodes[prog.id] = prog
    doc.nodes[angular.id] = angular
    doc.nodes[diamond.id] = diamond
    doc.pages[0].children = [prog.id, angular.id, diamond.id]
    const svg = svgSource(doc, doc.pages[0].id).source
    expect(svg).not.toContain('stdDeviation="0.5"')
    expect(svg).toContain('stdDeviation="6"')
    for (const m of svg.matchAll(/url\(#([^)]+)\)/g)) {
      expect(svg).toContain(`id="${m[1]}"`)
    }
  })
})

describe('#2759 SVG import blend/clipPath & raster import admission', () => {
  test('maps CSS mix-blend-mode on shapes and groups and warns on unsupported blend modes', () => {
    const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
      <rect id="r1" width="40" height="40" fill="#ff0000" style="mix-blend-mode:multiply"/>
      <g id="g1" style="mix-blend-mode:screen"><rect id="r2" width="20" height="20" fill="#00ff00"/></g>
      <rect id="r3" width="10" height="10" fill="#0000ff" style="mix-blend-mode:plus-lighter"/>
    </svg>`
    const result = importSvg(xml)
    validateDocument(result.document)
    const byName = (name: string) => Object.values(result.document.nodes).find(n => n.name === name)!
    expect(byName('r1').blend).toBe('multiply')
    expect(byName('g1').blend).toBe('screen')
    expect(byName('r3').blend).toBe('normal')
    expect(result.warnings.some(w => w.includes('混合模式') || w.includes('blend'))).toBe(true)
  })

  test('strips CSS class styling from clipPath geometry while preserving clip-rule', () => {
    const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
      <style>.c { fill: none; stroke: #000000; stroke-width: 2; }</style>
      <defs>
        <clipPath id="cp">
          <path class="c" style="clip-rule:evenodd" d="M 0 0 H 80 V 80 H 0 Z M 20 20 H 60 V 60 H 20 Z"/>
        </clipPath>
      </defs>
      <rect id="target" width="100" height="100" fill="#ff0000" clip-path="url(#cp)"/>
    </svg>`
    const result = importSvg(xml)
    validateDocument(result.document)
    const maskGroup = Object.values(result.document.nodes).find(n => n.mask)!
    expect(maskGroup).toBeTruthy()
    expect(maskGroup.children).toHaveLength(1)
    const clipShape = result.document.nodes[maskGroup.children[0]]!
    expect(clipShape.fills.length).toBeGreaterThan(0)
    expect(clipShape.fills[0].color).toBe('#ffffff')
    expect(clipShape.strokes).toHaveLength(0)
    expect(clipShape.network?.fillRule).toBe('evenodd')
  })

  test('raster import admission rejects 16-bit PNG in unmanaged docs and admits in managed docs', async () => {
    const png8 = makeMinimalPng(8)
    const png16 = makeMinimalPng(16)
    expect(hasKnownStillRasterMagic(png8)).toBe(true)
    expect(hasKnownStillRasterMagic(png16)).toBe(true)
    expect(hasKnownStillRasterMagic('data:image/png;base64,EXACT+ORIGINAL==')).toBe(false)

    // Direct kernel admission check
    await expect(admitRasterDataUrl(png8, null)).resolves.toEqual({ width: 2, height: 2 })
    await expect(admitRasterDataUrl(png16, null)).rejects.toThrow(/High-precision bitmap/)
    await expect(admitRasterDataUrl(png16, defaultColorSettings())).resolves.toEqual({ width: 2, height: 2 })

    // End-to-end imageData() check with mocked browser FileReader/Image
    vi.stubGlobal(
      'FileReader',
      class {
        result = png16
        onload = () => {}
        readAsDataURL() {
          queueMicrotask(() => this.onload())
        }
      },
    )
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 2
        naturalHeight = 2
        src = ''
        async decode() {}
      },
    )
    const file = new File(['dummy'], 'deep16.png', { type: 'image/png' })
    await expect(imageData(file, undefined, null)).rejects.toThrow(/High-precision bitmap/)
    await expect(imageData(file, undefined, defaultColorSettings())).resolves.toEqual({
      data: png16,
      width: 2,
      height: 2,
    })
  })
})
