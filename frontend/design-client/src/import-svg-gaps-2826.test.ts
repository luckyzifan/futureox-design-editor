import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { importSvg } from './import-svg'
import { importDesignBytes } from './import-design-bytes'
import { importSvgArtifact } from './import-svg-artifact'
import { validateDocument, type DesignDocument, type DesignNode } from './model'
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

const VALID_GIF_B64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const VALID_JPG_B64 =
  '/9j/4AAQSkZJRgABAgAAAQABAAD/4gJ0SUNDX1BST0ZJTEUAAQEAAAJkAAAAAAQwAABtbnRyUkdCIFhZWiAH0AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA9sMAAQAAAADTIwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAtyWFlaAAABCAAAABRnWFlaAAABHAAAABRiWFlaAAABMAAAABRjaGFkAAABRAAAACxyVFJDAAABcAAAACBnVFJDAAABkAAAACBiVFJDAAABsAAAACB3dHB0AAAB0AAAABRjaWNwAAAB5AAAAAxkZXNjAAAB8AAAAD5jcHJ0AAACLgAAADZYWVogAAAAAAAAb5MAADjtAAADkVhZWiAAAAAAAABipAAAt48AABjfWFlaIAAAAAAAACSgAAAPgwAAts9zZjMyAAAAAAAA5SUAAEQz///Wrv//P/MAAbaoAAAJZQAACfX//+53AAEHlHBhcmEAAAAAAAMAAAACZmYAAPKnAAANWQAAE9AAAApbcGFyYQAAAAAAAwAAAAJmZgAA8qcAAA1ZAAAT0AAACltwYXJhAAAAAAADAAAAAmZmAADypwAADVkAABPQAAAKW1hZWiAAAAAAAADzPQABAAAAARaYY2ljcAAAAAABDQEAbWx1YwAAAAAAAAABAAAADGVuVVMAAAAiAAAAHABzAFIARwBCACAASQBFAEMANgAxADkANgA2AC0AMgAuADFtbHVjAAAAAAAAAAEAAAAMZW5VUwAAABoAAAAcAFAAdQBiAGwAaQBjACAARABvAG0AYQBpAG7/wAARCAABAAEDAREAAhEBAxEB/9sAQwABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB/9sAQwEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8X6/ynP8Av4P/2Q=='

function renderPixel(doc: DesignDocument, width: number, height: number, x: number, y: number, transparent = false): [number, number, number, number] {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const rgba = engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      transparent,
      grid: false,
      rasterProfile: 'analytic',
    }))
    const at = (y * width + x) * 4
    return [rgba[at], rgba[at + 1], rgba[at + 2], rgba[at + 3]]
  } finally {
    engine.free()
  }
}

describe('#2826-1: Figma <mask style="mask-type:alpha"> renders black alpha mask visibly', () => {
  test('inline style="mask-type:alpha" imports as alpha mask and renders red square at (25, 25)', () => {
    const figmaSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50">
      <mask id="m" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="50" height="50">
        <rect x="0" y="0" width="50" height="50" fill="#000000"/>
      </mask>
      <g mask="url(#m)">
        <rect x="0" y="0" width="50" height="50" fill="#ff0000"/>
      </g>
    </svg>`
    const result = importSvg(figmaSvg)
    const doc = validateDocument(result.document)
    expect(result.warnings).toEqual([])
    const maskNode = Object.values(doc.nodes).find(n => n.mask)
    expect(maskNode?.maskType).toBe('alpha')
    expect(renderPixel(doc, 50, 50, 25, 25)).toEqual([255, 0, 0, 255])

    // Negative control: luminance mask with black #000000 hides the red square completely!
    const lumSvg = figmaSvg.replace('style="mask-type:alpha"', 'style="mask-type:luminance"')
    const lumDoc = validateDocument(importSvg(lumSvg).document)
    expect(Object.values(lumDoc.nodes).find(n => n.mask)?.maskType).toBe('luminance')
    expect(renderPixel(lumDoc, 50, 50, 25, 25)).not.toEqual([255, 0, 0, 255])
  })

  test('stylesheet mask-type:alpha and strictTree inline mask-type:alpha are supported', () => {
    const styled = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
      <style>.alpha-mask { mask-type: alpha; }</style>
      <mask id="m" class="alpha-mask"><rect width="40" height="40" fill="#000"/></mask>
      <rect width="40" height="40" fill="#00ff00" mask="url(#m)"/>
    </svg>`
    const doc = validateDocument(importSvg(styled).document)
    expect(Object.values(doc.nodes).find(n => n.mask)?.maskType).toBe('alpha')
    expect(renderPixel(doc, 40, 40, 20, 20)).toEqual([0, 255, 0, 255])

    const strictSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
      <mask id="m" style="mask-type:alpha"><rect width="40" height="40" fill="#000"/></mask>
      <rect width="40" height="40" fill="#0000ff" mask="url(#m)"/>
    </svg>`
    const strictDoc = validateDocument(importSvgArtifact(new TextEncoder().encode(strictSvg), 'svg').document)
    expect(Object.values(strictDoc.nodes).find(n => n.mask)?.maskType).toBe('alpha')
  })
})

describe('#2826-2: standard %/em dimensions, case-insensitive currentcolor/none, alpha CSS colors, Illustrator stylesheets, and >8 MiB styled SVGs', () => {
  test('resolves % and em/rem dimensions on root <svg>, shapes, and <tspan>', () => {
    const pctSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 100 200">
      <rect id="bg" width="100%" height="100%" fill="#ff0000"/>
      <rect id="half" x="25%" y="10%" width="50%" height="50%" fill="#00ff00"/>
      <circle id="dot" cx="50%" cy="50%" r="10%" fill="#0000ff"/>
    </svg>`
    const doc = validateDocument(importSvg(pctSvg).document)
    const frame = doc.nodes[doc.pages[0].children[0]]
    expect(frame.width).toBe(100)
    expect(frame.height).toBe(200)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('bg')).toMatchObject({ width: 100, height: 200 })
    expect(byName('half')).toMatchObject({ width: 50, height: 100, transform: [1, 0, 0, 1, 25, 20] })
    const expectedR = (Math.hypot(100, 200) / Math.SQRT2) * 0.1
    expect(byName('dot').width).toBeCloseTo(expectedR * 2, 6)

    const emIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24">
      <rect id="box" width="24" height="24" fill="#111111"/>
    </svg>`
    const iconDoc = validateDocument(importSvg(emIcon).document)
    expect(iconDoc.nodes[iconDoc.pages[0].children[0]]).toMatchObject({ width: 16, height: 16 })
  })

  test('supports case-insensitive currentcolor and NONE', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" color="#123456" fill="NONE" stroke="currentcolor">
      <path id="p" d="M2 2 L22 22" stroke="CURRENTCOLOR" fill="None"/>
      <rect id="r" width="10" height="10" fill="currentcolor" stroke="NONE"/>
    </svg>`
    const doc = validateDocument(importSvg(source).document)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('p').fills).toEqual([])
    expect(byName('p').strokes[0].paint.color).toBe('#123456')
    expect(byName('r').fills[0].color).toBe('#123456')
    expect(byName('r').strokes).toEqual([])
  })

  test('supports rgba(), #rrggbbaa, #rgba, transparent, rgb(), hsl() in Worker/Canvas2D-free environment', () => {
    const prevDoc = globalThis.document
    const prevOffscreen = globalThis.OffscreenCanvas
    vi.stubGlobal('document', undefined)
    vi.stubGlobal('OffscreenCanvas', undefined)
    try {
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" viewBox="0 0 100 40">
        <rect id="rgba" x="0" y="0" width="20" height="40" fill="rgba(255, 0, 0, 0.5)"/>
        <rect id="hex8" x="20" y="0" width="20" height="40" fill="#00ff0080"/>
        <rect id="trans" x="40" y="0" width="20" height="40" fill="transparent"/>
        <rect id="rgb4" x="60" y="0" width="20" height="40" fill="rgb(0 0 255 / 50%)"/>
        <rect id="hsl" x="80" y="0" width="20" height="40" fill="hsl(120 100% 50%)"/>
      </svg>`
      const doc = validateDocument(importSvg(source).document)
      const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
      expect(byName('rgba').fills[0]).toMatchObject({ color: '#ff0000', opacity: 0.5 })
      expect(byName('hex8').fills[0].color).toBe('#00ff00')
      expect(byName('hex8').fills[0].opacity).toBeCloseTo(0x80 / 255, 6)
      expect(byName('trans').fills[0]).toMatchObject({ color: '#000000', opacity: 0 })
      expect(byName('rgb4').fills[0]).toMatchObject({ color: '#0000ff', opacity: 0.5 })
      expect(byName('hsl').fills[0]).toMatchObject({ color: '#00ff00', opacity: 1 })
      // Render check with transparent page: transparent rect stays alpha=0, rgba rect ~128 alpha!
      expect(renderPixel(doc, 100, 40, 50, 20, true)[3]).toBe(0)
      const rgbaPx = renderPixel(doc, 100, 40, 10, 20, true)
      expect(rgbaPx[0]).toBe(255)
      expect(rgbaPx[3]).toBeGreaterThan(110)
      expect(rgbaPx[3]).toBeLessThan(145)
    } finally {
      vi.stubGlobal('document', prevDoc)
      vi.stubGlobal('OffscreenCanvas', prevOffscreen)
    }
  })

  test('supports Illustrator <style> isolation, clip-path, tag selectors, ID selectors, and CSS specificity', () => {
    const illustrator = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">
      <defs>
        <style>
          rect { fill: #112233; }
          .cls-1 { isolation: isolate; fill: #445566; }
          .clipped { clip-path: url(#c); }
          #hero { fill: #ff00aa; }
        </style>
        <clipPath id="c"><rect x="0" y="0" width="40" height="40"/></clipPath>
      </defs>
      <rect id="plain" x="0" y="0" width="20" height="20"/>
      <rect id="hero" class="cls-1 clipped" x="0" y="0" width="80" height="80"/>
    </svg>`
    const doc = validateDocument(importSvg(illustrator).document)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('plain').fills[0].color).toBe('#112233')
    expect(byName('hero').fills[0].color).toBe('#ff00aa')
    expect(Object.values(doc.nodes).some(n => n.mask && n.maskType === 'alpha')).toBe(true)
  })

  test('imports >8 MiB valid SVG with <style> through importDesignBytes/importSvgArtifact while rejecting untrusted CSS', async () => {
    const padding = ' '.repeat(8 * 1024 * 1024 + 64 * 1024)
    const rects = Array.from({ length: 1700 }, (_, i) => `<rect class="cls-1" x="${i % 40}" y="${Math.floor(i / 40)}" width="2" height="2"/>`).join('')
    const largeStyled = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><defs><style>.cls-1 { fill: #ff0000; isolation: isolate; } rect { stroke: #0000ff; }</style></defs>${rects}<!--${padding}--></svg>`
    const bytes = new TextEncoder().encode(largeStyled)
    expect(bytes.byteLength).toBeGreaterThan(8 * 1024 * 1024)
    const imported = await importDesignBytes(bytes, 'svg', 'large-styled', 'image/svg+xml')
    const doc = validateDocument(imported.document)
    const rectNodes = Object.values(doc.nodes).filter(n => n.kind === 'rectangle')
    expect(rectNodes).toHaveLength(1700)
    expect(rectNodes[0].fills[0].color).toBe('#ff0000')
    expect(rectNodes[0].strokes[0].paint.color).toBe('#0000ff')

    // Untrusted @import inside >8 MiB SVG still fails closed!
    const malicious = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><style>@import url(https://evil.invalid/x.css);</style><rect width="5" height="5"/><!--${padding}--></svg>`
    await expect(importDesignBytes(new TextEncoder().encode(malicious), 'svg', 'bad', 'image/svg+xml')).rejects.toThrow()
  })
})

describe('#2826-3: font-size units, dominant-baseline, root <svg class>, stroke-miterlimit, <marker>, and gif/jpg/corrupt-png data URIs', () => {
  test('converts text font-size pt/em/%/rem accurately without compounding inherited em, and handles dominant-baseline', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200">
      <text id="pt" x="10" y="30" font-size="12pt">Point</text>
      <text id="em" x="10" y="60" font-size="1.5em"><tspan>Inherited Em</tspan></text>
      <text id="pct" x="10" y="90" font-size="150%">Percent</text>
      <text id="nested" x="10" y="120" font-size="20px">Base <tspan font-size="1.5em">Bigger</tspan></text>
      <text id="centered" x="10" y="150" font-size="20px" dominant-baseline="central">Centered</text>
    </svg>`
    const result = importSvg(source)
    const doc = validateDocument(result.document)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('pt').fontSize).toBeCloseTo(16, 6)
    expect(byName('em').fontSize).toBeCloseTo(24, 6)
    expect(byName('pct').fontSize).toBeCloseTo(24, 6)
    expect(byName('nested').fontSize).toBeCloseTo(20, 6)
    expect(byName('nested').textRuns?.some(r => r.fontSize === 30)).toBe(true)
    // dominant-baseline="central" centers around y=150 (top = 150 - 20*1.35/2 = 136.5) instead of 150-20 = 130
    expect(byName('centered').transform[5]).toBeCloseTo(150 - (20 * 1.35) / 2, 6)
    expect(result.warnings.some(w => w.includes('dominant-baseline=central'))).toBe(true)
  })

  test('applies root <svg class="root"> styles before computing rootPresentation', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" class="root" width="40" height="40" viewBox="0 0 40 40">
      <style>.root { fill: #cc3300; color: #00aa55; }</style>
      <rect id="r1" width="20" height="20"/>
      <rect id="r2" x="20" width="20" height="20" fill="currentcolor"/>
    </svg>`
    const doc = validateDocument(importSvg(source).document)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('r1').fills[0].color).toBe('#cc3300')
    expect(byName('r2').fills[0].color).toBe('#00aa55')
  })

  test('preserves stroke-miterlimit on <path>, expands custom <marker> & marker-mid, round-trips fx-marker-*, and warns on missing markers', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60">
      <defs>
        <marker id="fx-marker-circle" markerWidth="6" markerHeight="6" refX="0" refY="0" orient="auto">
          <circle cx="0" cy="0" r="1.5" fill="context-stroke"/>
        </marker>
        <marker id="fx-marker-triangle" markerWidth="6" markerHeight="6" refX="0" refY="0" orient="auto">
          <path d="M 0 0 L -3 1.732 L -3 -1.732 Z" fill="context-stroke"/>
        </marker>
        <marker id="dot" markerWidth="6" markerHeight="6" refX="3" refY="3">
          <circle cx="3" cy="3" r="3" fill="#ff0000"/>
        </marker>
        <marker id="custom" markerWidth="10" markerHeight="10">
          <rect width="4" height="4" fill="#00aa00"/><circle cx="6" cy="6" r="2" fill="#0000ff"/>
        </marker>
      </defs>
      <path id="miter" d="M10 10 L40 50 L70 10" fill="none" stroke="#111111" stroke-width="4" stroke-miterlimit="10" marker-start="url(#fx-marker-circle)" marker-end="url(#fx-marker-triangle)"/>
      <path id="custom-marker" d="M10 40 L50 40 L90 40" fill="none" stroke="#222222" stroke-width="2" marker-end="url(#custom)" marker-mid="url(#dot)"/>
      <path id="missing-marker" d="M10 55 L90 55" fill="none" stroke="#333333" stroke-width="2" marker-end="url(#does-not-exist)"/>
    </svg>`
    const result = importSvg(source)
    const doc = validateDocument(result.document)
    expect(doc.schemaVersion).toBeGreaterThanOrEqual(8)
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('miter').strokes[0]).toMatchObject({
      miterLimit: 10,
      startMarker: 'circle',
      endMarker: 'triangle',
    })
    const customGroup = byName('custom-marker')
    expect(customGroup.kind).toBe('group')
    expect(customGroup.children.length).toBeGreaterThanOrEqual(3)
    expect(Object.values(doc.nodes).some(n => n.kind === 'ellipse' && n.fills[0]?.color === '#ff0000')).toBe(true)
    expect(Object.values(doc.nodes).some(n => n.kind === 'rectangle' && n.fills[0]?.color === '#00aa00')).toBe(true)
    expect(result.warnings.some(w => w.includes('marker-end'))).toBe(true)
  })

  test('imports data:image/gif and data:image/jpg (canonicalized to image/jpeg) without placeholder, and rejects corrupted data:image/png', () => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20">
      <image id="gif-img" x="0" y="0" width="20" height="20" href="data:image/gif;base64,${VALID_GIF_B64}"/>
      <image id="jpg-img" x="20" y="0" width="20" height="20" href="data:image/jpg;base64,${VALID_JPG_B64}"/>
    </svg>`
    const result = importSvg(source)
    const doc = validateDocument(result.document)
    expect(result.warnings).toEqual([])
    const byName = (name: string): DesignNode => Object.values(doc.nodes).find(n => n.name === name)!
    expect(byName('gif-img').fills[0]).toMatchObject({ kind: 'image', image: `data:image/gif;base64,${VALID_GIF_B64}` })
    expect(byName('jpg-img').fills[0]).toMatchObject({ kind: 'image', image: `data:image/jpeg;base64,${VALID_JPG_B64}` })

    // Verify WASM renders the imported embedded images without error.
    expect(() => renderPixel(doc, 40, 20, 30, 10)).not.toThrow()

    // Corrupted PNG data URI must fail closed instead of entering the document!
    const corrupt = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><image width="20" height="20" href="data:image/png;base64,AAAA"/></svg>`
    expect(() => importSvg(corrupt)).toThrow(/内嵌图片数据无效或已损坏/)
  })
})
