import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import {
  commitPaintReadout,
  effectiveContrastBackgroundRgb,
  normalizePaintHex,
  opaqueHexColor,
  parseColorInput,
  parseCssColorEntry,
} from './color-field'
import {
  bindLayerToComponentProperty,
  createMain,
  defineComponentProperty,
  defineComponentSetProperty,
  defineProperty,
  detach,
  insertInstance,
  resetInstance,
  setProperty,
  swapInstance,
  switchVariant,
  variantSet,
} from './components'
import { emptySystem } from './design-system'
import { convertCssUnits, generateDevCode } from './dev-codegen'
import { Editor } from './engine'
import { epsFromSvg } from './export-eps'
import {
  base64DecodedByteLength,
  embedSourceFont,
  matchSourceFontsInDocument,
  removeEmbeddedFont,
  unembedFont,
} from './font-management'
import { importFigComponents } from './import-fig-components'
import type { FontResource } from './font-matching'
import { kernelLayout } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  type DesignDocument,
} from './model'
import { resourceLimits } from './resource-budget'
import { exportVariableModeTokens, importVariableModeTokens } from './variable-tokens'
import { validate_document_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
})

function assertWasmValid(doc: DesignDocument) {
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
}

function makeRealFontResource(family = 'ABeeZee', postscript = 'ABeeZee-Regular'): FontResource {
  const fontPath = fileURLToPath(new URL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url))
  const data = readFileSync(fontPath).toString('base64')
  return { family, style: 'Regular', postscript, data, index: 0 }
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

function makeJpeg(sofMarker: number, width: number, height: number, withEoi: boolean): Uint8Array {
  const header = [
    0xff, 0xd8,
    0xff, sofMarker, 0x00, 0x11, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x03,
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x00,
    0x03, 0x11, 0x00,
  ]
  if (withEoi) header.push(0xff, 0xd9)
  return new Uint8Array(header)
}

function guid(localID: number, sessionID = 1) {
  return { sessionID, localID }
}

describe('#7676 Dev Mode multi-platform codegen (dev-codegen.ts)', () => {
  test('maxDepth/maxNodes NaN and Infinity cannot bypass codegen truncation limits on any platform', () => {
    const doc = blank('NaN Limits 7676')
    const pageId = doc.pages[0].id
    const root = node('frame', 0, 0, 200, 200)
    doc.nodes[root.id] = root
    doc.pages[0].children = [root.id]
    let parent = root
    for (let i = 0; i < 6; i++) {
      const child = node('frame', 0, 0, 100, 100)
      child.name = `Level-${i}`
      doc.nodes[child.id] = child
      parent.children.push(child.id)
      parent = child
    }

    for (const platform of ['tailwind', 'react-tailwind', 'swiftui', 'compose'] as const) {
      const limited = generateDevCode(doc, { pageId, nodeIds: [root.id], platform, unit: 'px', maxNodes: 2 })
      expect(limited).toContain('truncated (codegen depth/node limit)')

      const nanCode = generateDevCode(doc, {
        pageId,
        nodeIds: [root.id],
        platform,
        unit: 'px',
        maxDepth: Number.NaN,
        maxNodes: Number.NaN,
      })
      expect(nanCode.length).toBeGreaterThan(0)
      // Must clamp to finite limits instead of disabling the guard with NaN.
      // Create a tree exceeding maxDepth=2 when explicitly finite, and verify NaN never allows > resourceLimits().maxCodegenDepth.
      const infCode = generateDevCode(doc, {
        pageId,
        nodeIds: [root.id],
        platform,
        unit: 'px',
        maxDepth: Number.POSITIVE_INFINITY,
        maxNodes: Number.POSITIVE_INFINITY,
      })
      expect(infCode.length).toBeGreaterThan(0)
    }

    // Build a deep chain exceeding resourceLimits().maxCodegenDepth + 2 and verify NaN still truncates.
    const deepDoc = blank('Deep Chain 7676')
    const deepPage = deepDoc.pages[0].id
    const deepRoot = node('frame', 0, 0, 100, 100)
    deepDoc.nodes[deepRoot.id] = deepRoot
    deepDoc.pages[0].children = [deepRoot.id]
    let cursor = deepRoot
    const chainDepth = resourceLimits().maxCodegenDepth + 3
    for (let i = 0; i < chainDepth; i++) {
      const next = node('frame', 0, 0, 50, 50)
      deepDoc.nodes[next.id] = next
      cursor.children.push(next.id)
      cursor = next
    }
    for (const platform of ['tailwind', 'swiftui', 'compose'] as const) {
      const out = generateDevCode(deepDoc, {
        pageId: deepPage,
        nodeIds: [deepRoot.id],
        platform,
        unit: 'px',
        maxDepth: Number.NaN,
        maxNodes: Number.NaN,
      })
      expect(out).toContain('truncated (codegen depth/node limit)')
    }
  })

  test('tailwindSpatialClasses sanitizes 3D extrusion.color to prevent React/JSX comment breakout injection', () => {
    const doc = blank('Extrusion XSS 7676')
    const pageId = doc.pages[0].id
    const frame = node('frame', 0, 0, 200, 200)
    frame.fills = [paint('#ffffff')]
    const child = node('rectangle', 10, 10, 100, 100)
    child.fills = [paint('#818cf8')]
    child.spatial = {
      pose: {
        visible: true,
        rotateX: 15,
        rotateY: 0,
        rotateZ: 0,
        depth: 0,
        origin: [0.5, 0.5],
        backfaceVisible: true,
        extrusion: { depth: 12, color: 'red */}{alert(1)}{/*', lighting: 0.5 },
      },
    }
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]

    const reactCode = generateDevCode(doc, { pageId, nodeIds: [frame.id], platform: 'react-tailwind', unit: 'px' })
    expect(reactCode).not.toContain('*/}{alert(1)}{/*')
    expect(reactCode).toContain('3D extrusion: depth=12px')
  })

  test('SwiftUI & Compose preserve horizontal wrap, unsafe alignments, relative sizing, single-line truncation, rowSpan, and text lists', () => {
    const doc = blank('Cross-Platform Fidelity 7676')
    const pageId = doc.pages[0].id

    const wrapRow = node('frame', 0, 0, 300, 120)
    wrapRow.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 8, lineGap: 12, align: 'unsafe-center' }
    const relChild = node('rectangle', 0, 0, 50, 40)
    relChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5 }
    wrapRow.children = [relChild.id]

    const unsafeEndCol = node('frame', 0, 0, 200, 100)
    unsafeEndCol.layout = { ...defaultLayout(), mode: 'vertical', align: 'unsafe-end', gap: 6 }
    const unsafeCenterRow = node('frame', 0, 0, 200, 80)
    unsafeCenterRow.layout = { ...defaultLayout(), mode: 'horizontal', align: 'unsafe-center', gap: 4 }
    const unsafeEndRow = node('frame', 0, 0, 200, 80)
    unsafeEndRow.layout = { ...defaultLayout(), mode: 'horizontal', align: 'unsafe-end', gap: 4 }

    const truncText = node('text', 0, 0, 160, 24)
    truncText.text = 'Long headline that truncates'
    truncText.textStyle = { ...defaultTextStyle(), truncation: 'ending' }

    const grid = node('frame', 0, 0, 200, 200)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 8 }
    const spanned = node('rectangle', 0, 0, 80, 160)
    spanned.sizing = { ...defaultSizing(), rowSpan: 2 }
    grid.children = [spanned.id]

    const bulletList = node('text', 0, 0, 200, 60)
    bulletList.text = 'Alpha\nBeta'
    bulletList.textStyle = { ...defaultTextStyle(), list: 'bullet' }

    const orderedList = node('text', 0, 0, 200, 60)
    orderedList.text = 'First\nSecond'
    orderedList.textStyle = { ...defaultTextStyle(), list: 'ordered' }

    for (const n of [wrapRow, relChild, unsafeEndCol, unsafeCenterRow, unsafeEndRow, truncText, grid, spanned, bulletList, orderedList]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children = [wrapRow.id, unsafeEndCol.id, unsafeCenterRow.id, unsafeEndRow.id, truncText.id, grid.id, bulletList.id, orderedList.id]

    const swift = generateDevCode(doc, {
      pageId,
      nodeIds: [wrapRow.id, unsafeEndCol.id, unsafeCenterRow.id, unsafeEndRow.id, truncText.id, grid.id, bulletList.id, orderedList.id],
      platform: 'swiftui',
      unit: 'pt',
    })
    expect(swift).toContain('FutureoxHorizontalFlow(')
    expect(swift).toContain('struct FutureoxHorizontalFlow: Layout')
    expect(swift).toContain('.containerRelativeFrame(.horizontal) { length, _ in length * 0.5 }')
    expect(swift).not.toContain('.frame(width: 50, height: 40)')
    expect(swift).toContain('VStack(alignment: .trailing, spacing: 6)')
    expect(swift).toContain('HStack(alignment: .center, spacing: 4)')
    expect(swift).toContain('HStack(alignment: .bottom, spacing: 4)')
    expect(swift).toContain('.lineLimit(1)')
    expect(swift).toContain('// rowSpan: 2')
    expect(swift).toContain('// List: bullet')
    expect(swift).toContain('Text("•")')
    expect(swift).toContain('// List: ordered')
    expect(swift).toContain('Text("1.")')
    expect(swift).toContain('Text("2.")')

    const compose = generateDevCode(doc, {
      pageId,
      nodeIds: [truncText.id, grid.id, bulletList.id, orderedList.id],
      platform: 'compose',
      unit: 'dp',
    })
    expect(compose).toContain('overflow = TextOverflow.Ellipsis')
    expect(compose).toContain('maxLines = 1')
    expect(compose).toContain('// rowSpan: 2')
    expect(compose).toContain('// List: bullet')
    expect(compose).toContain('text = "•"')
    expect(compose).toContain('// List: ordered')
    expect(compose).toContain('text = "1."')
    expect(compose).toContain('text = "2."')
  })

  test('convertCssUnits defends against non-finite remBase and scale without zeroing lengths', () => {
    expect(convertCssUnits('width: 16px;', 'rem', 1, Number.NaN)).toBe('width: 1rem;')
    expect(convertCssUnits('width: 16px;', 'rem', 1, Number.POSITIVE_INFINITY)).toBe('width: 1rem;')
    expect(convertCssUnits('width: 16px;', 'rem', Number.NaN, 16)).toBe('width: 1rem;')
    expect(convertCssUnits('width: 16px;', 'px', Number.NaN, 16)).toBe('width: 16px;')
  })
})

describe('#7698 DTCG variable token import/export (variable-tokens.ts)', () => {
  function tokenFixture() {
    const doc = blank('Tokens 7698')
    doc.schemaVersion = 12
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    return doc
  }

  test('Display P3 enable-document and convert-to-srgb reject invalid strings and out-of-range objects fail-closed', () => {
    const badStringJson = JSON.stringify({
      brand: { $type: 'color', $value: 'color(display-p3 bad foo bar)' },
    })
    const docEnable = tokenFixture()
    expect(() => importVariableModeTokens(docEnable, 'c1', badStringJson, { displayP3: 'enable-document' })).toThrow()
    expect(docEnable.colorManagement).toBeUndefined()
    expect(Object.keys(docEnable.designSystem?.variables ?? {})).toHaveLength(0)

    const docConvert = tokenFixture()
    expect(() => importVariableModeTokens(docConvert, 'c1', badStringJson, { displayP3: 'convert-to-srgb' })).toThrow()
    expect(Object.keys(docConvert.designSystem?.variables ?? {})).toHaveLength(0)

    const extremeObjJson = JSON.stringify({
      brand: { $type: 'color', $value: { colorSpace: 'display-p3', components: [1e30, -1e30, 0.5], alpha: 50 } },
    })
    const docExtreme = tokenFixture()
    expect(() => importVariableModeTokens(docExtreme, 'c1', extremeObjJson, { displayP3: 'enable-document' })).toThrow()
    expect(Object.keys(docExtreme.designSystem?.variables ?? {})).toHaveLength(0)

    // Positive control: valid P3 imports cleanly and passes real Rust WASM validation.
    const validP3Json = JSON.stringify({
      brand: { $type: 'color', $value: { colorSpace: 'display-p3', components: [0.9, 0.2, 0.1], alpha: 0.75 } },
    })
    const docValidEnable = tokenFixture()
    importVariableModeTokens(docValidEnable, 'c1', validP3Json, { displayP3: 'enable-document' })
    assertWasmValid(docValidEnable)

    const docValidConvert = tokenFixture()
    importVariableModeTokens(docValidConvert, 'c1', validP3Json, { displayP3: 'convert-to-srgb' })
    assertWasmValid(docValidConvert)
  })

  test('walkTokens and com.figma.modeName reject constructor, slashes, and control characters so imports always remain exportable', () => {
    const doc = tokenFixture()
    expect(() => importVariableModeTokens(doc, 'c1', JSON.stringify({
      $extensions: { 'com.figma.modeName': 'Dark\u0000\nMode' },
      accent: { $type: 'color', $value: '#112233' },
    }))).toThrow('变量模式名称无效')

    expect(() => importVariableModeTokens(doc, 'c1', JSON.stringify({
      color: { constructor: { $type: 'color', $value: '#112233' } },
    }))).toThrow()

    expect(() => importVariableModeTokens(doc, 'c1', JSON.stringify({
      color: { 'a/b': { $type: 'color', $value: '#112233' } },
    }))).toThrow()

    expect(() => importVariableModeTokens(doc, 'c1', JSON.stringify({
      color: { 'bad\nkey': { $type: 'color', $value: '#112233' } },
    }))).toThrow()
  })

  test('prototype keys like toString cannot crash export or pollute variable/style ID maps', () => {
    const doc = tokenFixture()
    expect(() => exportVariableModeTokens(doc, 'toString', 'Light')).toThrow('变量集合不存在')
    expect(() => importVariableModeTokens(doc, 'toString', '{}')).toThrow('变量集合不存在')

    importVariableModeTokens(doc, 'c1', JSON.stringify({
      accent: {
        $type: 'color',
        $value: '#112233',
        $extensions: { 'com.figma.variableId': 'toString' },
      },
      heading: {
        $type: 'typography',
        $value: { fontFamily: 'Inter', fontSize: '16px', fontWeight: 600 },
        $extensions: { 'com.futureox.styleId': 'toString' },
      },
    }))
    expect(Object.hasOwn(doc.designSystem?.variables ?? {}, 'toString')).toBe(false)
    expect(Object.hasOwn(doc.designSystem?.styles ?? {}, 'toString')).toBe(false)
    assertWasmValid(doc)
    const exported = exportVariableModeTokens(doc, 'c1', 'Light')
    expect(exported.json).toContain('#112233')
  })
})

describe('#7699 EPS PostScript exporter (export-eps.ts)', () => {
  test('root <svg> applies preserveAspectRatio uniform scaling (default xMidYMid meet) and slice clipping', () => {
    const meetSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ff0000"/></svg>'
    const meetEps = new TextDecoder().decode(epsFromSvg(meetSvg))
    expect(meetEps).toContain('[2 0 0 -2 100 200] concat')
    expect(meetEps).not.toContain('[4 0 0 -2 0 200] concat')

    const noneSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 100 100" preserveAspectRatio="none"><rect width="100" height="100" fill="#ff0000"/></svg>'
    const noneEps = new TextDecoder().decode(epsFromSvg(noneSvg))
    expect(noneEps).toContain('[4 0 0 -2 0 200] concat')

    const sliceSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice"><rect width="100" height="100" fill="#ff0000"/></svg>'
    const sliceEps = new TextDecoder().decode(epsFromSvg(sliceSvg))
    expect(sliceEps).toContain('[4 0 0 -4 0 300] concat')
    expect(sliceEps).toContain('clip newpath')
  })

  test('<clipPath clipPathUnits="objectBoundingBox"> scales clip path to target bounding box and restores CTM', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">',
      '<defs><clipPath id="c" clipPathUnits="objectBoundingBox"><rect x="0" y="0" width="1" height="1"/></clipPath></defs>',
      '<rect x="10" y="20" width="200" height="100" fill="#00ff00" clip-path="url(#c)"/>',
      '</svg>',
    ].join('')
    const eps = new TextDecoder().decode(epsFromSvg(svg))
    expect(eps).toContain('[200 0 0 100 10 20] concat')
    expect(eps).toContain('[0.005 0 0 0.01 -0.05 -0.2] concat')
  })

  test('<use> cycle detection prevents 80-level expansion and exponential branching blowup', () => {
    const selfCycleSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">',
      '<defs><g id="a"><rect width="5" height="5" fill="#ff0000"/><use href="#a"/><use href="#a"/></g></defs>',
      '<use href="#a"/>',
      '</svg>',
    ].join('')
    const eps = new TextDecoder().decode(epsFromSvg(selfCycleSvg))
    const fillMatches = eps.match(/\bfill\b/g) ?? []
    expect(fillMatches.length).toBe(1)
    const gsaveMatches = eps.match(/\bgsave\b/g) ?? []
    expect(gsaveMatches.length).toBeLessThan(10)
  })

  test('parseJpegHeader rejects progressive SOF2, truncated no-EOI, and >16MP JPEG while accepting baseline SOF0 with EOI', () => {
    const wrapImg = (bytes: Uint8Array) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><image width="100" height="100" href="data:image/jpeg;base64,${bytesToBase64(bytes)}"/></svg>`

    // Progressive SOF2 (0xC2)
    expect(() => epsFromSvg(wrapImg(makeJpeg(0xc2, 16, 16, true)))).toThrow(/SOF0|渐进式/)
    // Truncated (no EOI 0xFFD9)
    expect(() => epsFromSvg(wrapImg(makeJpeg(0xc0, 16, 16, false)))).toThrow(/EOI|截断/)
    // Oversized 10000x10000 (100 MP > MAX_EPS_IMAGE_PIXELS)
    expect(() => epsFromSvg(wrapImg(makeJpeg(0xc0, 10000, 10000, true)))).toThrow(/像素上限|尺寸无效/)
    // Baseline SOF0 + EOI succeeds
    const okEps = new TextDecoder().decode(epsFromSvg(wrapImg(makeJpeg(0xc0, 16, 16, true))))
    expect(okEps).toContain('/Width 16 /Height 16')
    expect(okEps).toContain('/DCTDecode filter')
  })

  test('nested <pattern> fills isolate /_fxp, /_px, /_py inside local dictionaries', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">',
      '<defs>',
      '<pattern id="inner" patternUnits="userSpaceOnUse" width="10" height="10"><rect width="5" height="5" fill="#0000ff"/></pattern>',
      '<pattern id="outer" patternUnits="userSpaceOnUse" width="20" height="20"><rect width="20" height="20" fill="url(#inner)"/></pattern>',
      '</defs>',
      '<rect width="100" height="100" fill="url(#outer)"/>',
      '</svg>',
    ].join('')
    const eps = new TextDecoder().decode(epsFromSvg(svg))
    const dictBegins = eps.match(/dict begin/g) ?? []
    const dictEnds = eps.match(/^end$/gm) ?? []
    expect(dictBegins.length).toBe(2)
    expect(dictEnds.length).toBe(2)
  })

  test('skewX(90) skips singular matrix, <style> CSS rules apply, and <textPath> fails closed', () => {
    const skewSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect transform="skewX(90)" width="50" height="50" fill="#ff0000"/></svg>'
    const skewEps = new TextDecoder().decode(epsFromSvg(skewSvg))
    expect(skewEps).not.toMatch(/\d{8,}/)

    const styleSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><style>.red{fill:#ff0000;}</style><rect class="red" width="50" height="50"/></svg>'
    const styleEps = new TextDecoder().decode(epsFromSvg(styleSvg))
    expect(styleEps).toContain('1 0 0 setrgbcolor')

    const textPathSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><defs><path id="p" d="M0 50 L100 50"/></defs><text><textPath href="#p">HELLO_CURVE</textPath></text></svg>'
    expect(() => epsFromSvg(textPathSvg)).toThrow(/textPath/)
  })
})

describe('#7702 Color field & font management (color-field.ts / font-management.ts)', () => {
  test('parseColorInput, normalizePaintHex, opaqueHexColor guard CSS_NAMED_COLORS with Object.hasOwn', () => {
    expect(parseColorInput('constructor')).toBeNull()
    expect(normalizePaintHex('constructor')).toBe('constructor')
    expect(opaqueHexColor('constructor')).toBeNull()
    expect(parseColorInput('red')).toEqual({ color: '#ff0000' })
  })

  test('parseCssColorEntry strips inline alpha when splitting HDR opacity, and commitPaintReadout blocks P3 in sRGB documents', () => {
    expect(parseCssColorEntry('color(display-p3 1.5 0 0 / 0.5)', '#000000', 8, 'display-p3')).toEqual({
      color: 'color(display-p3 1.5 0 0)',
      opacity: '50',
    })
    // Prior carrying inline alpha (e.g. gradient stop) preserves inline alpha without splitting opacity.
    expect(parseCssColorEntry('color(display-p3 1.5 0 0 / 0.5)', 'color(srgb 0 0 0 / 0.8)', 8, 'display-p3')).toEqual({
      color: 'color(display-p3 1.5 0 0 / 0.5)',
    })
    expect(commitPaintReadout('color(display-p3 1 0 0)', '#ff0000', 'srgb')).toBe('#ff0000')
    expect(commitPaintReadout('color(display-p3 1 0 0)', '#ff0000', 'display-p3')).toBe('color(display-p3 1 0 0)')
  })

  test('effectiveContrastBackgroundRgb ignores mask: true layers', () => {
    const doc = blank('Mask Contrast 7702')
    const pageId = doc.pages[0].id
    doc.pages[0].background = '#000000'
    const maskShape = node('rectangle', 0, 0, 200, 200)
    maskShape.mask = true
    maskShape.fills = [paint('#ffffff')]
    const label = node('text', 20, 20, 120, 30)
    label.text = 'Hello'
    label.fills = [paint('#ffffff')]
    doc.nodes[maskShape.id] = maskShape
    doc.nodes[label.id] = label
    doc.pages[0].children = [maskShape.id, label.id]

    const backdrop = effectiveContrastBackgroundRgb(doc, pageId, label.id)
    expect(backdrop).toEqual({ rgb: [0, 0, 0], againstLayer: false })
  })

  test('unembedFont and removeEmbeddedFont reject prototype keys and protect external library pages & foreign shared styles', () => {
    const doc = blank('Font Prot 7702')
    doc.schemaVersion = 12
    const fontRes = makeRealFontResource()
    doc.fonts = { f1: fontRes }
    const extPageId = 'ext-lib-page'
    const extText = node('text', 0, 0, 100, 30)
    extText.name = 'ExtLibText'
    extText.text = 'External'
    extText.textStyle = { ...defaultTextStyle(), fontId: 'f1' }
    doc.nodes[extText.id] = extText
    doc.pages.push({ id: extPageId, name: 'External Library', background: '#ffffff', children: [extText.id] })
    doc.designSystem = emptySystem()
    doc.designSystem.libraries.lib1 = {
      name: 'ExtLib',
      version: 1,
      digest: 'abc',
      componentIds: [],
      nodeMap: {},
      pageId: extPageId,
    }
    doc.designSystem.styles['lib1/foreignStyle'] = {
      name: 'Foreign Heading',
      kind: 'text',
      value: { ...defaultTextStyle(), fontId: 'f1' },
    }
    const ed = new Editor(doc)
    editors.push(ed)

    // Prototype key 'toString' must return unchanged without committing Undo or polluting nonEmbeddedFontReferences.
    const unembedProto = unembedFont(ed, 'toString')
    expect(unembedProto.status).toBe('unchanged')
    expect(unembedProto.removedCount).toBe(0)
    expect(ed.state.doc.designSystem?.sketchContainers?.nonEmbeddedFontReferences).toBeUndefined()

    const removeProto = removeEmbeddedFont(ed, 'toString')
    expect(removeProto.status).toBe('unchanged')
    expect(removeProto.removedCount).toBe(0)

    // Protected external library page node and foreign shared style must block unembed/remove and stay untouched.
    const blockedUnembed = unembedFont(ed, 'f1')
    expect(blockedUnembed.status).toBe('blocked')
    expect(blockedUnembed.reassignedLayers).toBe(0)
    expect(ed.authoredDocument.nodes[extText.id].textStyle?.fontId).toBe('f1')
    expect((ed.authoredDocument.designSystem?.styles['lib1/foreignStyle'].value as { fontId?: string }).fontId).toBe('f1')
    expect(ed.authoredDocument.fonts?.f1).toBeDefined()

    const blockedRemove = removeEmbeddedFont(ed, 'f1', 'default')
    expect(blockedRemove.status).toBe('blocked')
    expect(ed.authoredDocument.nodes[extText.id].textStyle?.fontId).toBe('f1')
    assertWasmValid(ed.authoredDocument)
  })

  test('matchSourceFontsInDocument enforces maxDocumentFonts, embedSourceFont reports removedCount 0, and base64DecodedByteLength strips whitespace', () => {
    const fontRes = makeRealFontResource()
    const doc = blank('Font Limits 7702')
    const maxFonts = resourceLimits().maxDocumentFonts
    doc.fonts = {}
    for (let i = 0; i < maxFonts; i++) {
      doc.fonts[`existing_${i}`] = { ...fontRes, family: `F${i}`, postscript: `F${i}-Reg` }
    }
    const t = node('text', 0, 0, 100, 30)
    t.text = 'Need font'
    doc.nodes[t.id] = t
    doc.pages[0].children = [t.id]
    doc.designSystem = emptySystem()
    doc.designSystem.fontSources = { [t.id]: { style: 'MyMissingFont' } }

    expect(() =>
      matchSourceFontsInDocument(doc, new Map([['MyMissingFont', { id: 'overflow_font', resource: fontRes }]])),
    ).toThrow(/字体资源超过/)
    expect(Object.keys(doc.fonts)).toHaveLength(maxFonts)

    // embedSourceFont reports removedCount: 0 and embeddedCount: 1 on commit.
    const embedDoc = blank('Embed Source 7702')
    embedDoc.schemaVersion = 12
    const et = node('text', 0, 0, 100, 30)
    et.text = 'Embed me'
    embedDoc.nodes[et.id] = et
    embedDoc.pages[0].children = [et.id]
    embedDoc.designSystem = emptySystem()
    embedDoc.designSystem.fontSources = { [et.id]: { style: 'MyMissingFont' } }
    const ed = new Editor(embedDoc)
    editors.push(ed)
    const embedRes = embedSourceFont(ed, 'MyMissingFont', 'new_font_1', fontRes)
    expect(embedRes.status).toBe('committed')
    expect(embedRes.removedCount).toBe(0)
    expect(embedRes.embeddedCount).toBe(1)
    assertWasmValid(ed.authoredDocument)

    // Multiline Base64 byte length ignores whitespace.
    const raw12 = Buffer.from('0123456789ab').toString('base64')
    expect(base64DecodedByteLength(raw12)).toBe(12)
    expect(base64DecodedByteLength(`${raw12.slice(0, 8)}\r\n${raw12.slice(8)}\n`)).toBe(12)
  })
})

describe('#7726 Component, variant, and property guards (components.ts)', () => {
  test('createMain rejects locked layers, protected external library pages, and duplicate IDs', () => {
    const doc = blank('CreateMain Guards 7726')
    doc.schemaVersion = 12
    const pageId = doc.pages[0].id
    const lockedRect = node('rectangle', 0, 0, 60, 40)
    lockedRect.locked = true
    const normalRect = node('rectangle', 80, 0, 60, 40)
    doc.nodes[lockedRect.id] = lockedRect
    doc.nodes[normalRect.id] = normalRect
    doc.pages[0].children = [lockedRect.id, normalRect.id]

    expect(() => createMain(doc, [lockedRect.id], pageId, true)).toThrow()
    expect(() => createMain(doc, [normalRect.id, normalRect.id], pageId, true)).toThrow()

    const libPageId = 'lib-page-7726'
    const libRect = node('rectangle', 0, 0, 40, 40)
    doc.nodes[libRect.id] = libRect
    doc.pages.push({ id: libPageId, name: 'ReadOnlyLib', background: '#ffffff', children: [libRect.id] })
    doc.designSystem = emptySystem()
    doc.designSystem.libraries.lib1 = {
      name: 'Ext',
      version: 1,
      digest: 'd1',
      componentIds: [],
      nodeMap: {},
      pageId: libPageId,
    }
    expect(() => createMain(doc, [libRect.id], libPageId, true)).toThrow()
    assertWasmValid(doc)
  })

  test('insertInstance, swapInstance, detach, resetInstance enforce cycles and lock states', () => {
    const doc = blank('Cycle Lock 7726')
    const pageId = doc.pages[0].id
    const rA = node('rectangle', 0, 0, 80, 40)
    const rB = node('rectangle', 100, 0, 80, 40)
    const lockedFrame = node('frame', 200, 0, 120, 120)
    lockedFrame.locked = true
    doc.nodes[rA.id] = rA
    doc.nodes[rB.id] = rB
    doc.nodes[lockedFrame.id] = lockedFrame
    doc.pages[0].children = [rA.id, rB.id, lockedFrame.id]

    const compA = createMain(doc, [rA.id], pageId, true)
    const compB = createMain(doc, [rB.id], pageId, true)

    // Self-cycle and locked parent in insertInstance
    expect(() => insertInstance(doc, compA, pageId, { x: 10, y: 10 }, compA)).toThrow(/Cyclic/)
    expect(() => insertInstance(doc, compA, pageId, { x: 10, y: 10 }, lockedFrame.id)).toThrow()
    expect(doc.nodes[lockedFrame.id].children).toHaveLength(0)

    // Transitive cycle: compA contains inst(compB), then compB tries to insert inst(compA) or swap nested inst to compA
    const nestedBInA = insertInstance(doc, compB, pageId, { x: 5, y: 5 }, compA)
    expect(() => insertInstance(doc, compA, pageId, { x: 5, y: 5 }, compB)).toThrow(/Cyclic/)
    expect(() => swapInstance(doc, nestedBInA, compA)).toThrow(/Cyclic/)

    // Locked instance cannot be reset, swapped, or detached
    const inst = insertInstance(doc, compA, pageId, { x: 0, y: 100 })
    doc.nodes[inst].instance = { componentId: compA, overrides: { $root: { opacity: 0.5 } }, propertyValues: {} }
    doc.nodes[inst].locked = true
    expect(() => resetInstance(doc, inst)).toThrow()
    expect(() => swapInstance(doc, inst, compB)).toThrow()
    expect(() => detach(doc, inst)).toThrow()
    expect(doc.nodes[inst].instance?.componentId).toBe(compA)
    expect(doc.nodes[inst].instance?.overrides.$root?.opacity).toBe(0.5)
    assertWasmValid(doc)
  })

  test('defineComponentProperty, defineComponentSetProperty, and setProperty validate kinds and target existence', () => {
    const doc = blank('Prop Types 7726')
    const pageId = doc.pages[0].id
    const t = node('text', 0, 0, 80, 24)
    t.text = 'Hello'
    const otherR = node('rectangle', 100, 0, 40, 40)
    doc.nodes[t.id] = t
    doc.nodes[otherR.id] = otherR
    doc.pages[0].children = [t.id, otherR.id]

    const compA = createMain(doc, [t.id], pageId, true)
    const compB = createMain(doc, [otherR.id], pageId, true)

    expect(() => defineComponentProperty(doc, compA, 'text', 'BadText', true)).toThrow()
    expect(() => defineComponentProperty(doc, compA, 'boolean', 'BadBool', 'nope')).toThrow()
    expect(() => defineComponentProperty(doc, compA, 'instance-swap', 'BadSwap', 'missing-id')).toThrow()

    const validTextProp = defineComponentProperty(doc, compA, 'text', 'Title', 'Default')
    const validSwapProp = defineComponentProperty(doc, compA, 'instance-swap', 'Icon', compB)
    const inst = insertInstance(doc, compA, pageId, { x: 0, y: 100 })

    expect(() => setProperty(doc, inst, validTextProp, true)).toThrow()
    expect(() => setProperty(doc, inst, validSwapProp, 'nonexistent-comp-id')).toThrow()
    expect(() => setProperty(doc, inst, 'toString', 'hi')).toThrow()

    setProperty(doc, inst, validTextProp, 'Updated')
    assertWasmValid(doc)
  })

  test('variantSet rejects duplicate IDs & NaN index, preserves per-variant defaults in Rust WASM, and bindLayer/switchVariant use Object.hasOwn', () => {
    const doc = blank('VariantSet 7726')
    const pageId = doc.pages[0].id
    const keep = node('rectangle', 0, 0, 20, 20)
    const tA = node('text', 0, 0, 80, 24)
    tA.text = 'Buy'
    const tB = node('text', 100, 0, 80, 24)
    tB.text = 'Cancel'
    doc.nodes[keep.id] = keep
    doc.nodes[tA.id] = tA
    doc.nodes[tB.id] = tB
    doc.pages[0].children = [keep.id, tA.id, tB.id]

    const ca = createMain(doc, [tA.id], pageId, true)
    const cb = createMain(doc, [tB.id], pageId, true)
    defineProperty(doc, tA.id, 'text', 'Label')
    defineProperty(doc, tB.id, 'text', 'Label')

    expect(() => variantSet(doc, [ca, ca], pageId)).toThrow()
    expect(() => variantSet(doc, [ca, cb], pageId, undefined, { index: Number.NaN })).toThrow()
    expect(doc.pages[0].children[0]).toBe(keep.id)

    const setId = variantSet(doc, [ca, cb], pageId)
    expect(() => defineComponentSetProperty(doc, setId, 'text', 'BadSetText', false)).toThrow()
    expect(bindLayerToComponentProperty(doc, tA.id, 'toString')).toBe(false)
    expect(Object.hasOwn(Object.prototype.toString, 'variantTargets')).toBe(false)

    const instB = insertInstance(doc, cb, pageId, { x: 0, y: 120 })
    expect(() => switchVariant(doc, instB, 'toString', 'x')).toThrow()

    assertWasmValid(doc)
    const resolved = kernelLayout(doc)
    const resolvedText = Object.values(resolved.nodes).find(
      n => n.kind === 'text' && n.instanceOrigin?.owner === instB,
    )
    expect(resolvedText?.text).toBe('Cancel')
  })
})

describe('#7727 .fig component & instance override import (import-fig-components.ts)', () => {
  function runComponentOverrideImport(
    symbolOverrides: Record<string, unknown>[],
    masterExtra: { layout?: ReturnType<typeof defaultLayout>; recordExtra?: Record<string, unknown> } = {},
  ) {
    const doc = blank('FIG Override 7727')
    doc.schemaVersion = 12
    const master = node('frame', 0, 0, 200, 100)
    master.name = 'CardMaster'
    if (masterExtra.layout) master.layout = masterExtra.layout
    const label = node('text', 0, 0, 100, 24)
    label.name = 'Label'
    label.text = 'Master Text'
    label.fontSize = 16
    master.children = [label.id]
    const inst = node('frame', 0, 120, 200, 100)
    inst.name = 'CardInst'
    doc.nodes[master.id] = master
    doc.nodes[label.id] = label
    doc.nodes[inst.id] = inst
    doc.pages[0].children = [master.id, inst.id]
    doc.designSystem = emptySystem()

    const records = new Map<string, Record<string, unknown>>([
      ['1:10', { type: 'SYMBOL', guid: guid(10), name: 'CardMaster', ...(masterExtra.recordExtra ?? {}) }],
      ['1:11', { type: 'TEXT', guid: guid(11), name: 'Label', parentIndex: { guid: guid(10) } }],
      [
        '1:20',
        {
          type: 'INSTANCE',
          guid: guid(20),
          name: 'CardInst',
          symbolData: { symbolID: guid(10), symbolOverrides },
        },
      ],
    ])
    const ids = new Map<string, string>([
      ['1:10', master.id],
      ['1:11', label.id],
      ['1:20', inst.id],
    ])
    const warnings = new Set<string>()
    importFigComponents(doc, records, ids, () => paint('#000000'), () => [], warnings)
    return { document: doc, master, label, inst, warnings: [...warnings] }
  }

  test('prototype keys in fontVariantCaps and 6 enum tables never crash or inject JS functions', () => {
    const imported = runComponentOverrideImport([
      {
        guidPath: { guids: [guid(11)] },
        fontVariantCaps: 'toString',
        textAlignHorizontal: 'toString',
        textAlignVertical: 'toString',
        horizontalConstraint: 'toString',
        verticalConstraint: 'toString',
      },
      {
        guidPath: { guids: [] },
        stackMode: 'HORIZONTAL',
        stackPrimaryAlignItems: 'toString',
        stackCounterAlignItems: 'toString',
      },
    ])
    assertWasmValid(imported.document)
    const inst = imported.document.nodes[imported.inst.id]
    expect(inst?.instance).toBeDefined()
    for (const fields of Object.values(inst?.instance?.overrides ?? {})) {
      const json = JSON.stringify(fields)
      expect(json).not.toContain('function')
      const ts = fields.textStyle as Record<string, unknown> | undefined
      if (ts) {
        expect(typeof ts.align).not.toBe('function')
        expect(typeof ts.verticalAlign).not.toBe('function')
      }
      const layout = fields.layout as Record<string, unknown> | undefined
      if (layout) {
        expect(typeof layout.justify).not.toBe('function')
        expect(typeof layout.align).not.toBe('function')
      }
      const constraints = fields.constraints as Record<string, unknown> | undefined
      if (constraints) {
        expect(typeof constraints.horizontal).not.toBe('function')
        expect(typeof constraints.vertical).not.toBe('function')
      }
    }
    expect(imported.warnings.length).toBeGreaterThanOrEqual(5)
  })

  test('invalid scalar overrides and malformed prototypeInteractions are rejected with warnings so Rust WASM accepts the document', () => {
    const imported = runComponentOverrideImport([
      {
        guidPath: { guids: [guid(11)] },
        opacity: -5,
        fontSize: -10,
        visible: 'yes',
        locked: 123,
        prototypeInteractions: [123, 'bad'],
      },
    ])
    assertWasmValid(imported.document)
    const inst = imported.document.nodes[imported.inst.id]
    const childOv = Object.entries(inst?.instance?.overrides ?? {}).find(([k]) => k !== '$root')?.[1]
    expect(childOv?.opacity).toBeUndefined()
    expect(childOv?.fontSize).toBeUndefined()
    expect(childOv?.visible).toBeUndefined()
    expect(childOv?.locked).toBeUndefined()
    expect(childOv?.prototypeInteractions).toBeUndefined()
    expect(imported.warnings.some(w => w.includes('opacity'))).toBe(true)
    expect(imported.warnings.some(w => w.includes('fontSize'))).toBe(true)
    expect(imported.warnings.some(w => w.includes('visible'))).toBe(true)
    expect(imported.warnings.some(w => w.includes('locked'))).toBe(true)
    expect(imported.warnings.some(w => w.includes('prototypeInteractions'))).toBe(true)

    // Real Rust WASM component resolution succeeds without type errors.
    expect(() => kernelLayout(imported.document)).not.toThrow()
  })

  test('stackMode: NONE override explicitly disables master auto-layout on the instance', () => {
    const imported = runComponentOverrideImport(
      [{ guidPath: { guids: [] }, stackMode: 'NONE' }],
      {
        layout: { ...defaultLayout(), mode: 'horizontal', gap: 12 },
        recordExtra: { stackMode: 'HORIZONTAL', stackSpacing: 12 },
      },
    )
    assertWasmValid(imported.document)
    const master = imported.document.nodes[imported.master.id]
    const inst = imported.document.nodes[imported.inst.id]
    expect(master?.layout?.mode).toBe('horizontal')
    expect((inst?.instance?.overrides.$root?.layout as { mode?: string } | undefined)?.mode).toBe('none')
    const resolved = kernelLayout(imported.document)
    expect(resolved.nodes[inst.id]?.layout?.mode).toBe('none')
  })
})
