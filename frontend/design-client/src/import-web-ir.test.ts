import { describe, expect, it } from 'vitest'
import { importDesignBytes } from './import-design-bytes'
import {
  MAX_WEB_IR_DEPTH,
  WEB_CLIPPER_IR_VERSION,
  importWebClipperIr,
  isWebClipperIr,
  type WebClipperIr,
} from './import-web-ir'
import { blank } from './model'

// 1x1 transparent PNG data URI (strictly valid embedded raster).
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function sampleWebIr(): WebClipperIr {
  return {
    version: WEB_CLIPPER_IR_VERSION,
    source: { url: 'https://example.com/pricing', title: 'Example Pricing' },
    fonts: [{ family: 'Inter' }],
    root: {
      type: 'FRAME',
      name: 'Pricing Page',
      x: 100,
      y: 200,
      width: 1200,
      height: 800,
      clipsContent: true,
      fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
      children: [
        {
          type: 'FRAME',
          name: 'Hero Card',
          x: 140,
          y: 260,
          width: 400,
          height: 220,
          cornerRadius: 16,
          fills: [{ type: 'SOLID', color: '#f8fafc', opacity: 0.95 }],
          strokes: [{ color: '#e2e8f0' }],
          strokeWeight: 1,
          effects: [
            {
              type: 'DROP_SHADOW',
              color: { r: 0, g: 0, b: 0, a: 0.12 },
              offset: { x: 0, y: 8 },
              radius: 24,
              spread: 0,
            },
          ],
          children: [
            {
              type: 'TEXT',
              name: 'Headline',
              x: 164,
              y: 284,
              width: 320,
              height: 40,
              characters: 'Pro Plan',
              style: {
                fontFamily: 'Inter',
                fontSize: 28,
                fontWeight: 700,
                lineHeight: { value: 36, unit: 'PIXELS' },
                letterSpacing: -0.5,
                textAlign: 'LEFT',
                color: '#0f172a',
              },
            },
            {
              type: 'RECTANGLE',
              name: 'Preview Image',
              x: 164,
              y: 340,
              width: 120,
              height: 80,
              rectangleCornerRadii: [8, 8, 4, 4],
              fills: [{ type: 'IMAGE', dataUri: TINY_PNG_DATA_URI, scaleMode: 'FIT' }],
            },
          ],
        },
      ],
    },
  }
}

describe('importWebClipperIr (Web Clipper IR -> native DesignDocument)', () => {
  it('converts nested Web IR into a validated DesignDocument with parent-relative transforms', () => {
    const ir = sampleWebIr()
    expect(isWebClipperIr(ir)).toBe(true)
    expect(isWebClipperIr(blank())).toBe(false)

    const { document: doc, warnings } = importWebClipperIr(ir)
    expect(doc.name).toBe('Example Pricing')
    expect(doc.schemaVersion).toBe(4)
    expect(doc.pages).toHaveLength(1)
    expect(warnings.some(w => w.includes('Inter'))).toBe(true)

    const root = doc.nodes[doc.pages[0].children[0]]
    expect(root.kind).toBe('frame')
    expect(root.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(root.width).toBe(1200)

    const card = doc.nodes[root.children[0]]
    expect(card.kind).toBe('frame')
    // Parent-relative offset: (140 - 100, 260 - 200) = (40, 60)
    expect(card.transform).toEqual([1, 0, 0, 1, 40, 60])
    expect(card.radii).toEqual([16, 16, 16, 16])
    expect(card.strokes).toHaveLength(1)
    expect(card.effects).toHaveLength(1)
    expect(card.effects[0].kind).toBe('shadow')

    const headline = doc.nodes[card.children[0]]
    expect(headline.kind).toBe('text')
    // Parent-relative offset: (164 - 140, 284 - 260) = (24, 24)
    expect(headline.transform).toEqual([1, 0, 0, 1, 24, 24])
    expect(headline.text).toBe('Pro Plan')
    expect(headline.fontSize).toBe(28)
    expect(headline.textStyle?.weight).toBe(700)
    expect(headline.fills[0].color).toBe('#0f172a')

    const img = doc.nodes[card.children[1]]
    expect(img.kind).toBe('rectangle')
    expect(img.radii).toEqual([8, 8, 4, 4])
    expect(img.fills[0].kind).toBe('image')
    expect(img.fills[0].fit).toBe('contain')
    expect(img.fills[0].image).toBe(TINY_PNG_DATA_URI)
  })

  it('routes Web Clipper IR JSON through importDesignBytes while preserving native JSON documents', async () => {
    const irBytes = new TextEncoder().encode(JSON.stringify(sampleWebIr()))
    const imported = await importDesignBytes(irBytes, 'json', 'capture.json', 'application/json')
    expect(imported.document.name).toBe('Example Pricing')
    expect(Object.keys(imported.document.nodes)).toHaveLength(4)

    const nativeDoc = blank('Native Doc')
    const nativeBytes = new TextEncoder().encode(JSON.stringify(nativeDoc))
    const nativeImported = await importDesignBytes(nativeBytes, 'json', 'native.json', 'application/json')
    expect(nativeImported.document.name).toBe('Native Doc')
  })

  it('fails closed on unsupported versions, bad image schemes, non-finite geometry, and excessive depth', () => {
    expect(() => importWebClipperIr({ ...sampleWebIr(), version: 99 })).toThrow(/Unsupported Web Clipper IR version/)

    const badImg: WebClipperIr = {
      version: 1,
      root: {
        type: 'RECTANGLE',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        fills: [{ type: 'IMAGE', dataUri: 'https://evil.example/a.png' }],
      },
    }
    expect(() => importWebClipperIr(badImg)).toThrow(/validated embedded raster data URI/)

    const svgImg: WebClipperIr = {
      version: 1,
      root: {
        type: 'RECTANGLE',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        fills: [{ type: 'IMAGE', dataUri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }],
      },
    }
    expect(() => importWebClipperIr(svgImg)).toThrow(/validated embedded raster data URI/)

    const badGeo: WebClipperIr = {
      version: 1,
      root: { type: 'FRAME', x: 0, y: 0, width: Number.NaN, height: 100 },
    }
    expect(() => importWebClipperIr(badGeo)).toThrow(/Invalid Web Clipper IR dimensions/)

    // Build depth MAX_WEB_IR_DEPTH + 2 tree -> must throw.
    let nodeTree: WebClipperIr['root'] = { type: 'RECTANGLE', x: 0, y: 0, width: 10, height: 10 }
    for (let i = 0; i <= MAX_WEB_IR_DEPTH + 1; i++) {
      nodeTree = { type: 'FRAME', x: 0, y: 0, width: 100, height: 100, children: [nodeTree] }
    }
    expect(() => importWebClipperIr({ version: 1, root: nodeTree })).toThrow(/depth exceeds limit/)
  })
})

it('rejects malformed clip, image scale and line height settings before emitting a document', () => {
  const ir = sampleWebIr()
  const withRoot = (patch: object) => importWebClipperIr({ ...ir, root: { ...ir.root, ...patch } })
  expect(() => withRoot({ clipsContent:'false' })).toThrow(/clipsContent/)
  expect(() => withRoot({ fills:[{type:'IMAGE', dataUri:TINY_PNG_DATA_URI, scaleMode:'unknown'}] })).toThrow(/scaleMode/)
  expect(() => withRoot({children:[{type:'TEXT',name:'Label',x:0,y:0,width:120,height:24,characters:'Hello',
    style:{fontSize:16,lineHeight:{value:32,unit:'UNKNOWN'}}}]})).toThrow(/lineHeight/)
})

it('retains explicit P3 colors while keeping ordinary hex colors in sRGB', () => {
  const ir = sampleWebIr()
  const { document } = importWebClipperIr({ ...ir, root:{...ir.root, fills:[
    {type:'SOLID',color:'color(display-p3 1 0 0)'},{type:'SOLID',color:'#123456'},
  ]} })
  const root = document.nodes[document.pages[0].children[0]]
  expect(document.colorManagement?.documentSpace).toBe('srgb')
  expect(root.fills[0].color).toContain('display-p3')
  expect(root.fills[1].color).toBe('#123456')
  expect(importWebClipperIr(ir).document.colorManagement).toBeUndefined()
})
