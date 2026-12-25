import { describe, expect, test } from 'vitest'
import { gradientStopColor, insertGradientStop } from './canvas-material-handles'
import { validColor, withDocumentSpace } from './color'
import { generateDevCode } from './dev-codegen'
import { emptySystem } from './design-system'
import { epsFromSvg } from './export-eps'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { blank, defaultLayout, defaultTextStyle, effect, node, paint, stroke } from './model'
import { exportDesignTailwindHtml, tailwindClassesForNode } from './tailwind-handoff'

// Valid 1x1 opaque red PNG for <image> tests in #7181.
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('#7181 EPS export fails closed on unsupported SVG mask, filter, and mix-blend-mode', () => {
  test('throws fail-closed error on combined mask, filter, and mix-blend-mode instead of silently stripping them', () => {
    const maskedSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">',
      '  <defs>',
      '    <mask id="m1"><rect x="0" y="0" width="50" height="50" fill="#ffffff" /></mask>',
      '    <filter id="f1"><feGaussianBlur stdDeviation="5" /></filter>',
      '  </defs>',
      '  <rect x="0" y="0" width="100" height="100" fill="#ff0000" mask="url(#m1)" filter="url(#f1)" style="mix-blend-mode: multiply" />',
      '</svg>',
    ].join('\n')

    expect(() => epsFromSvg(maskedSvg, 'MaskedTest')).toThrow(
      /SVG mask 蒙版.*SVG filter 滤镜.*mix-blend-mode 混合模式.*PDF 或 PNG/,
    )
  })

  test('fails closed individually for mask, filter, backdrop-filter, and mix-blend-mode across shapes, groups, use/symbol, text/tspan, image, and svg', () => {
    const cases: Array<[string, string, RegExp]> = [
      [
        'shape mask attribute',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><mask id="m1"><rect width="50" height="50" fill="#fff"/></mask></defs><rect width="100" height="100" fill="#ff0000" mask="url(#m1)"/></svg>',
        /SVG mask 蒙版/,
      ],
      [
        'shape inline style mask-image',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#ff0000" style="mask-image: linear-gradient(black, transparent)"/></svg>',
        /SVG mask 蒙版/,
      ],
      [
        'shape filter attribute',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><filter id="f1"><feGaussianBlur stdDeviation="4"/></filter></defs><rect width="100" height="100" fill="#ff0000" filter="url(#f1)"/></svg>',
        /SVG filter 滤镜/,
      ],
      [
        'backdrop-filter alongside filter="none"',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#ff0000" filter="none" style="backdrop-filter: blur(8px)"/></svg>',
        /SVG filter 滤镜/,
      ],
      [
        'mix-blend-mode on group',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><g style="mix-blend-mode: screen"><rect width="40" height="40" fill="#00ff00"/></g></svg>',
        /mix-blend-mode 混合模式/,
      ],
      [
        'mask on <use>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><rect id="r" width="40" height="40" fill="#00f"/><mask id="m"><rect width="20" height="20" fill="#fff"/></mask></defs><use href="#r" mask="url(#m)"/></svg>',
        /SVG mask 蒙版/,
      ],
      [
        'filter on <symbol> referenced by <use>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><symbol id="sym" viewBox="0 0 20 20" filter="url(#f1)"><rect width="20" height="20" fill="#00f"/></symbol><filter id="f1"><feGaussianBlur stdDeviation="2"/></filter></defs><use href="#sym" width="20" height="20"/></svg>',
        /SVG filter 滤镜/,
      ],
      [
        'mix-blend-mode on <text>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text x="10" y="20" fill="#000" style="mix-blend-mode: overlay">Hello</text></svg>',
        /mix-blend-mode 混合模式/,
      ],
      [
        'filter on <tspan>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text x="10" y="20" fill="#000">A <tspan style="filter: blur(2px)">B</tspan></text></svg>',
        /SVG filter 滤镜/,
      ],
      [
        'mask on <image>',
        `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><image x="0" y="0" width="20" height="20" href="${TINY_PNG_DATA_URI}" mask="url(#m1)"/></svg>`,
        /SVG mask 蒙版/,
      ],
      [
        'filter on nested <svg>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><svg x="0" y="0" width="50" height="50" filter="url(#f1)"><rect width="50" height="50" fill="#f00"/></svg></svg>',
        /SVG filter 滤镜/,
      ],
      [
        'mix-blend-mode on root <svg>',
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" style="mix-blend-mode: darken"><rect width="50" height="50" fill="#f00"/></svg>',
        /mix-blend-mode 混合模式/,
      ],
    ]

    for (const [label, svg, pattern] of cases) {
      expect(() => epsFromSvg(svg, label), label).toThrow(pattern)
    }
  })

  test('allows inert values, unused defs, hidden nodes, and native clip-path without false failures', () => {
    const safeSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">',
      '  <defs>',
      '    <mask id="unusedMask"><rect width="50" height="50" fill="#fff"/></mask>',
      '    <filter id="unusedFilter"><feGaussianBlur stdDeviation="5"/></filter>',
      '    <clipPath id="cp1"><rect x="0" y="0" width="50" height="50"/></clipPath>',
      '  </defs>',
      '  <rect x="0" y="0" width="100" height="100" fill="#ff0000" clip-path="url(#cp1)" mask="none" filter="none" style="mix-blend-mode: normal" />',
      '  <rect x="10" y="10" width="20" height="20" fill="#00ff00" filter="url(#unusedFilter)" style="filter: none" />',
      '  <rect x="20" y="20" width="20" height="20" fill="#0000ff" display="none" mask="url(#unusedMask)" filter="url(#unusedFilter)" style="mix-blend-mode: multiply" />',
      '  <rect x="30" y="30" width="20" height="20" fill="#0000ff" visibility="hidden" filter="url(#unusedFilter)" />',
      '  <rect x="40" y="40" width="20" height="20" fill="#0000ff" opacity="0" style="mix-blend-mode: multiply" />',
      '</svg>',
    ].join('\n')

    const eps = new TextDecoder().decode(epsFromSvg(safeSvg, 'SafeEps'))
    expect(eps).toContain('%!PS-Adobe-3.0 EPSF-3.0')
    expect(eps).toContain('clip\nnewpath')
    expect(eps).toContain('1 0 0 setrgbcolor')
  })
})

describe('#7178 gradientStopColor & insertGradientStop unmanaged validation, Display P3 hex, and wide-gamut promotion', () => {
  test('unmanaged documents canonicalize 8-digit/4-digit/3-digit hex stops and pass real Rust WASM validate_document_json', () => {
    const translucentStops = [
      { offset: 0, color: '#ff000080' },
      { offset: 1, color: '#0000ff80' },
    ]
    const mid = gradientStopColor(translucentStops, 0.5, 'rgb', undefined)
    expect(mid).toBe('color(srgb 0.5 0 0.5 / 0.50196078)')
    expect(validColor(mid, false)).toBe(true)

    // Endpoint sampling canonicalizes non-6-digit hex to Rust-accepted form.
    expect(gradientStopColor(translucentStops, 0, 'rgb', undefined)).toBe('color(srgb 1 0 0 / 0.50196078)')
    expect(gradientStopColor([{ offset: 0, color: '#f00' }, { offset: 1, color: '#00f' }], 0, 'rgb', undefined)).toBe('#ff0000')

    // Opaque 8-digit and 4-digit hex pairs emit compact #rrggbb instead of redundant color(srgb ... / 1).
    expect(gradientStopColor(
      [{ offset: 0, color: '#ff0000ff' }, { offset: 1, color: '#0000ffff' }],
      0.5,
      'rgb',
      undefined,
    )).toBe('#800080')
    expect(gradientStopColor(
      [{ offset: 0, color: '#f00f' }, { offset: 1, color: '#00ff' }],
      0.5,
      'rgb',
      undefined,
    )).toBe('#800080')

    // insertGradientStop returns a complete Rust-valid stop array for unmanaged documents.
    const inserted = insertGradientStop(translucentStops, 0.5, 'rgb', undefined)
    expect(inserted).toEqual([
      { offset: 0, color: 'color(srgb 1 0 0 / 0.50196078)' },
      { offset: 0.5, color: 'color(srgb 0.5 0 0.5 / 0.50196078)' },
      { offset: 1, color: 'color(srgb 0 0 1 / 0.50196078)' },
    ])
    const doc = blank('Unmanaged 8-hex gradient')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [{ ...paint('#ff0000', 'linear'), stops: inserted ?? [] }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('Display P3 documents interpret untagged #hex as display-p3 in rgb interpolation with zero channel drift', () => {
    const forward = gradientStopColor(
      [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: 'color(display-p3 0 1 0)' },
      ],
      0.5,
      'rgb',
      'display-p3',
    )
    expect(forward).toBe('color(display-p3 0.5 0.5 0)')

    const reversed = gradientStopColor(
      [
        { offset: 0, color: 'color(display-p3 0 1 0)' },
        { offset: 1, color: '#ff0000' },
      ],
      0.5,
      'rgb',
      'display-p3',
    )
    expect(reversed).toBe('color(display-p3 0.5 0.5 0)')

    const alphaHexP3 = gradientStopColor(
      [
        { offset: 0, color: '#ff000080' },
        { offset: 1, color: 'color(display-p3 0 1 0)' },
      ],
      0.5,
      'rgb',
      'display-p3',
    )
    expect(alphaHexP3).toBe('color(display-p3 0.5 0.5 0 / 0.75098039)')

    const doc = blank('Display P3 gradient')
    doc.schemaVersion = 43
    doc.rasterProfile = 'figma'
    doc.colorManagement = withDocumentSpace(undefined, 'display-p3')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: forward },
        { offset: 1, color: 'color(display-p3 0 1 0)' },
      ],
    }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('mixed srgb + display-p3 stops promote to display-p3 in oklab, oklch, and rgb without truncating wide gamut', () => {
    const mixedStops = [
      { offset: 0, color: 'color(srgb 1 0 0)' },
      { offset: 1, color: 'color(display-p3 0 1 0)' },
    ]
    const reversedStops = [
      { offset: 0, color: 'color(display-p3 0 1 0)' },
      { offset: 1, color: 'color(srgb 1 0 0)' },
    ]

    for (const mode of ['oklab', 'oklch', 'rgb'] as const) {
      const sample = gradientStopColor(mixedStops, 0.9, mode, 'display-p3')
      const symmetric = gradientStopColor(reversedStops, 0.1, mode, 'display-p3')
      expect(sample, `${mode} should stay in display-p3`).toMatch(/^color\(display-p3 /)
      expect(sample, `${mode} should be order-symmetric`).toBe(symmetric)
      expect(validColor(sample, true)).toBe(true)

      const doc = blank(`P3 mixed ${mode}`)
      doc.schemaVersion = 43
      doc.rasterProfile = 'figma'
      doc.colorManagement = withDocumentSpace(undefined, 'display-p3')
      const rect = node('rectangle', 0, 0, 120, 80)
      rect.fills = [{
        ...paint('color(display-p3 0 1 0)', 'linear'),
        colorInterpolation: mode,
        stops: [
          { offset: 0, color: 'color(srgb 1 0 0)' },
          { offset: 0.9, color: sample },
          { offset: 1, color: 'color(display-p3 0 1 0)' },
        ],
      }]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
    }
  })
})

describe('#7172 Tailwind handoff & Dev Mode codegen stroke[1+] tokens, remBase, sketchFade geometry, and 0-opacity shadows', () => {
  test('preserves variable tokens and dark:* when strokes[0] is hidden and strokes[1] is visible', () => {
    const doc = blank('Hidden first stroke token')
    doc.schemaVersion = 6
    const system = emptySystem()
    system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.variables.borderVar = {
      name: 'color/border',
      kind: 'color',
      collection: 'theme',
      codeSyntax: { WEB: 'var(--color-border)' },
      values: { Light: '#112233', Dark: '#ddeeff' },
    }
    system.variables.darkOnlyBorder = {
      name: 'color/border-dark-only',
      kind: 'color',
      collection: 'theme',
      values: { Light: '#223344', Dark: '#aabbcc' },
    }
    doc.designSystem = system

    const box = node('rectangle', 0, 0, 160, 80)
    box.name = 'FadeStrokeBox'
    box.fills = [paint('#ffffff')]
    box.strokes = [
      { ...stroke('#ff0000', 2), visible: false },
      { ...stroke('#112233', 1), visible: true },
    ]
    box.bindings = { 'strokes.1.paint.color': 'borderVar' }

    const darkOnlyBox = node('rectangle', 0, 100, 160, 80)
    darkOnlyBox.fills = [paint('#ffffff')]
    darkOnlyBox.strokes = [
      { ...stroke('#ff0000', 2), visible: false },
      { ...stroke('#223344', 2), visible: true },
    ]
    darkOnlyBox.bindings = { 'strokes.1.paint.color': 'darkOnlyBorder' }

    const outsideBox = node('rectangle', 0, 200, 160, 80)
    outsideBox.fills = [paint('#ffffff')]
    outsideBox.strokes = [
      { ...stroke('#ff0000', 2), visible: false },
      { ...stroke('#112233', 2), visible: true, align: 'outside' },
    ]
    outsideBox.bindings = { 'strokes.1.paint.color': 'borderVar' }

    const strokedText = node('text', 0, 300, 200, 32)
    strokedText.text = 'Outlined'
    strokedText.fills = [paint('#000000')]
    strokedText.strokes = [
      { ...stroke('#ff0000', 2), visible: false },
      { ...stroke('#112233', 2), visible: true },
    ]
    strokedText.bindings = { 'strokes.1.paint.color': 'borderVar' }

    doc.nodes = {
      [box.id]: box,
      [darkOnlyBox.id]: darkOnlyBox,
      [outsideBox.id]: outsideBox,
      [strokedText.id]: strokedText,
    }
    doc.pages[0].children = [box.id, darkOnlyBox.id, outsideBox.id, strokedText.id]
    const pageId = doc.pages[0].id

    const handoffClasses = tailwindClassesForNode(box, false, null, doc)
    expect(handoffClasses).toContain('border-[color:var(--color-border)]')
    expect(handoffClasses).toContain('dark:border-[#ddeeff]')
    expect(handoffClasses).not.toContain('border-[#112233]')

    const handoffDarkOnly = tailwindClassesForNode(darkOnlyBox, false, null, doc)
    expect(handoffDarkOnly).toContain('border-[#223344]')
    expect(handoffDarkOnly).toContain('dark:border-[#aabbcc]')

    const handoffTextClasses = tailwindClassesForNode(strokedText, false, null, doc)
    expect(handoffTextClasses).toContain('[-webkit-text-stroke:2px_var(--color-border)]')
    expect(handoffTextClasses).toContain('dark:[-webkit-text-stroke:2px_#ddeeff]')

    const handoffHtml = exportDesignTailwindHtml(doc, { pageId })
    expect(handoffHtml.classesByNode[box.id]).toContain('border-[color:var(--color-border)]')
    expect(handoffHtml.classesByNode[box.id]).toContain('dark:border-[#ddeeff]')

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const code = generateDevCode(doc, { pageId, nodeIds: [box.id], platform, unit: 'px' })
      expect(code).toContain('border-[color:var(--color-border)]')
      expect(code).toContain('dark:border-[#ddeeff]')
      expect(code).not.toContain('border-[#112233]')

      const outsideCode = generateDevCode(doc, { pageId, nodeIds: [outsideBox.id], platform, unit: 'px' })
      expect(outsideCode).toContain('outline-[color:var(--color-border)]')
      expect(outsideCode).toContain('dark:outline-[#ddeeff]')

      const textCode = generateDevCode(doc, { pageId, nodeIds: [strokedText.id], platform, unit: 'px' })
      expect(textCode).toContain('[-webkit-text-stroke:2px_var(--color-border)]')
      expect(textCode).toContain('dark:[-webkit-text-stroke:2px_#ddeeff]')
    }
  })

  test('consumes TailwindExportOptions.remBase across layout, sizing, typography, borders, radii, effects, and regions', () => {
    const doc = blank('RemBase Export')
    doc.schemaVersion = 43
    const card = node('frame', 16, 32, 320, 160)
    card.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      gap: 16,
      padding: [24, 24, 24, 24],
    }
    card.radii = [16, 16, 16, 16]
    card.fills = [paint('#ffffff')]
    card.strokes = [stroke('#112233', 2)]
    card.effects = [
      { ...effect('shadow'), x: 0, y: 4, radius: 8, spread: 0, color: '#000000', opacity: 0.25 },
      { ...effect('background-blur'), radius: 12 },
    ]
    const label = node('text', 0, 0, 200, 40)
    label.text = 'Hello Rem'
    label.fontSize = 32
    label.textStyle = { ...defaultTextStyle(), lineHeightPixels: 40, letterSpacing: 2 }
    label.textRuns = [{ start: 0, end: 5, fontSize: 24, letterSpacing: 1, baselineOffset: 4 }]
    label.fills = [paint('#000000')]
    card.children = [label.id]
    doc.nodes = { [card.id]: card, [label.id]: label }
    doc.pages[0].children = [card.id]
    const pageId = doc.pages[0].id

    const pxResult = exportDesignTailwindHtml(doc, { pageId })
    const rem16Result = exportDesignTailwindHtml(doc, { pageId, remBase: 16 })
    const rem10Result = exportDesignTailwindHtml(doc, { pageId, remBase: 10 })

    expect(rem16Result.html).not.toBe(pxResult.html)
    expect(rem16Result.classesByNode[card.id]).toContain('w-[20rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('h-[10rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('left-[1rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('top-[2rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('gap-[1rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('p-[1.5rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('rounded-[1rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('border-[0.125rem]')
    expect(rem16Result.classesByNode[card.id]).toContain('shadow-[0rem_0.25rem_0.5rem_0rem_rgba(0,0,0,0.25)]')
    expect(rem16Result.classesByNode[card.id]).toContain('backdrop-blur-[0.75rem]')
    expect(rem16Result.classesByNode[label.id]).toContain('text-[2rem]')
    expect(rem16Result.classesByNode[label.id]).toContain('leading-[2.5rem]')
    expect(rem16Result.classesByNode[label.id]).toContain('tracking-[0.125rem]')
    expect(rem16Result.html).toContain('text-[1.5rem]')
    expect(rem16Result.html).toContain('tracking-[0.0625rem]')
    expect(rem16Result.html).toContain('align-[0.25rem]')

    // Custom remBase: 10 uses the supplied base cleanly.
    expect(rem10Result.classesByNode[card.id]).toContain('w-[32rem]')
    expect(rem10Result.classesByNode[label.id]).toContain('text-[3.2rem]')

    // Region bounds also convert to rem when remBase is specified.
    const regionRem = exportDesignTailwindHtml(doc, {
      pageId,
      remBase: 16,
      region: { bounds: { x: 16, y: 32, width: 320, height: 160 } },
    })
    expect(regionRem.snippet).toContain('w-[20rem] h-[10rem]')
    expect(regionRem.snippet).toContain('left-[-1rem] top-[-2rem]')
  })

  test('computes pixel-space sketchFade linear angle, partial-span stop positions, and radial center/radius/ellipse', () => {
    const doc = blank('SketchFade Geometry')
    const linearBanner = node('rectangle', 0, 0, 400, 100)
    linearBanner.fills = [paint('#ff0000')]
    linearBanner.sketchFade = {
      enabled: true,
      radial: false,
      from: [0, 0],
      to: [1, 1],
      ellipse: 0,
      stops: [
        { position: 0, alpha: 1 },
        { position: 1, alpha: 0 },
      ],
    }

    const partialLinear = node('rectangle', 0, 120, 400, 100)
    partialLinear.fills = [paint('#ff0000')]
    partialLinear.sketchFade = {
      enabled: true,
      radial: false,
      from: [0.25, 0.5],
      to: [0.75, 0.5],
      ellipse: 0,
      stops: [
        { position: 0, alpha: 1 },
        { position: 1, alpha: 0 },
      ],
    }

    const radialElliptical = node('rectangle', 0, 240, 400, 100)
    radialElliptical.fills = [paint('#ff0000')]
    radialElliptical.sketchFade = {
      enabled: true,
      radial: true,
      from: [0.25, 0.5],
      to: [0.75, 0.5],
      ellipse: 0.5,
      stops: [
        { position: 0, alpha: 1 },
        { position: 1, alpha: 0 },
      ],
    }

    const radialCircle = node('rectangle', 0, 360, 400, 100)
    radialCircle.fills = [paint('#ff0000')]
    radialCircle.sketchFade = {
      enabled: true,
      radial: true,
      from: [0.5, 0.5],
      to: [0.5, 1],
      ellipse: 1,
      stops: [
        { position: 0, alpha: 1 },
        { position: 1, alpha: 0 },
      ],
    }

    doc.nodes = {
      [linearBanner.id]: linearBanner,
      [partialLinear.id]: partialLinear,
      [radialElliptical.id]: radialElliptical,
      [radialCircle.id]: radialCircle,
    }
    doc.pages[0].children = [linearBanner.id, partialLinear.id, radialElliptical.id, radialCircle.id]

    const linearCls = tailwindClassesForNode(linearBanner, false, null, doc)
    expect(linearCls).toContain('[mask-image:linear-gradient(104.04deg,rgba(0,0,0,1)_0%,rgba(0,0,0,0)_100%)]')
    expect(linearCls).not.toContain('135deg')

    const partialCls = tailwindClassesForNode(partialLinear, false, null, doc)
    expect(partialCls).toContain('[mask-image:linear-gradient(90deg,rgba(0,0,0,1)_25%,rgba(0,0,0,0)_75%)]')

    const radialEllipticalCls = tailwindClassesForNode(radialElliptical, false, null, doc)
    expect(radialEllipticalCls).toContain(
      '[mask-image:radial-gradient(ellipse_50%_100%_at_25%_50%,rgba(0,0,0,1)_0%,rgba(0,0,0,0)_100%)]',
    )
    expect(radialEllipticalCls).not.toContain('radial-gradient(circle,')

    const radialCircleCls = tailwindClassesForNode(radialCircle, false, null, doc)
    expect(radialCircleCls).toContain(
      '[mask-image:radial-gradient(ellipse_12.5%_50%_at_50%_50%,rgba(0,0,0,1)_0%,rgba(0,0,0,0)_100%)]',
    )
  })

  test('omits 0-opacity and 0-alpha ghost shadows while preserving visible sibling shadows', () => {
    const doc = blank('Ghost Shadow')
    const ghostOnly = node('rectangle', 0, 0, 120, 60)
    ghostOnly.fills = [paint('#ffffff')]
    ghostOnly.effects = [
      { ...effect('shadow'), x: 0, y: 4, radius: 10, spread: 0, color: '#000000', opacity: 0 },
      { ...effect('inner-shadow'), x: 0, y: 2, radius: 6, spread: 0, color: '#000000', opacity: 0 },
      { ...effect('shadow'), x: 0, y: 6, radius: 12, spread: 0, color: 'color(srgb 0 0 0 / 0)', opacity: 1 },
    ]

    const mixed = node('rectangle', 0, 80, 120, 60)
    mixed.fills = [paint('#ffffff')]
    mixed.effects = [
      { ...effect('shadow'), x: 0, y: 4, radius: 10, spread: 0, color: '#000000', opacity: 0 },
      { ...effect('shadow'), x: 0, y: 2, radius: 8, spread: 0, color: '#000000', opacity: 0.25 },
    ]

    doc.nodes = { [ghostOnly.id]: ghostOnly, [mixed.id]: mixed }
    doc.pages[0].children = [ghostOnly.id, mixed.id]
    const pageId = doc.pages[0].id

    expect(tailwindClassesForNode(ghostOnly, false, null, doc)).not.toContain('shadow-[')
    expect(exportDesignTailwindHtml(doc, { pageId }).classesByNode[ghostOnly.id]).not.toContain('shadow-[')
    expect(tailwindClassesForNode(mixed, false, null, doc)).toContain('shadow-[0px_2px_8px_0px_rgba(0,0,0,0.25)]')
    expect(tailwindClassesForNode(mixed, false, null, doc)).not.toContain('rgba(0,0,0,0)')

    for (const platform of ['tailwind', 'react-tailwind'] as const) {
      const ghostCode = generateDevCode(doc, { pageId, nodeIds: [ghostOnly.id], platform, unit: 'px' })
      expect(ghostCode).not.toContain('shadow-[')
      expect(ghostCode).not.toContain('rgba(0,0,0,0)')

      const mixedCode = generateDevCode(doc, { pageId, nodeIds: [mixed.id], platform, unit: 'px' })
      expect(mixedCode).toContain('shadow-[0px_2px_8px_0px_rgba(0,0,0,0.25)]')
      expect(mixedCode).not.toContain('rgba(0,0,0,0)')
    }

    expect(generateDevCode(doc, { pageId, nodeIds: [ghostOnly.id], platform: 'swiftui', unit: 'pt' })).not.toContain('.shadow(')
    expect(generateDevCode(doc, { pageId, nodeIds: [ghostOnly.id], platform: 'compose', unit: 'dp' })).not.toContain('.shadow(')
  })
})
