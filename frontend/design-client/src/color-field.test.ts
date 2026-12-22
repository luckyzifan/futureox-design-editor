import { expect, test } from 'vitest'
import { applyNotationChannel, colorWithNotation, colorWithRgbChannel, commitPaintEntry, commitPaintReadout, contrastAgainst, convertEncoded, documentPickerColor, downgradeColorForDocument, eyedropperReadout, formatCssColor, formatPickerColor, nearestStopIndex, normalizePaintHex, notationChannels, opaqueHexColor, parseColorInput, parseCssColorEntry, parsePickerColor, reencodeParsed, rewriteDocumentColorsForSpace, rewriteUntaggedHex, swatchPaint } from './color-field'

test('#4382 #4952 opaqueHexColor scales normalized 0..1 picker channels to bytes and converts Display P3 to sRGB', () => {
  expect(opaqueHexColor('color(srgb 0.1 0.8 0.3 / 0.5)')).toBe('#1acc4d')
  // Display P3 (0.2, 0.4, 0.6) converts via P3 -> sRGB gamut matrix (#4952).
  expect(opaqueHexColor('color(display-p3 0.2 0.4 0.6)')).toBe('#1b689d')
  expect(opaqueHexColor('color(display-p3 0.9175 0.2003 0.1386)')).toBe('#ff0000')
  expect(opaqueHexColor('#0a0b0c')).toBe('#0a0b0c')
  expect(opaqueHexColor('color(srgb 1 1 1 / 0)')).toBe('#ffffff')
})

test('Mac picker fields for #D9D9D9 are Hex D9D9D9, RGB 217 217 217 and HSB 0 0 85', () => {
  expect(eyedropperReadout('#d9d9d9', 'HEX')).toBe('D9D9D9')
  expect(eyedropperReadout('#D9D9D9', 'RGB')).toBe('RGB 217 217 217')
  expect(eyedropperReadout('#D9D9D9', 'HSB')).toBe('HSB 0° 0 85')
  expect(eyedropperReadout('#D9D9D9', 'HSL')).toBe('HSL 0° 0 85')
  expect(notationChannels('#D9D9D9', 'RGB')).toEqual([217, 217, 217])
  expect(notationChannels('#D9D9D9', 'HSB')).toEqual([0, 0, 85])
  expect(applyNotationChannel('#D9D9D9', 'RGB', 0, 10)).toBe('#0ad9d9')
})

test('eyedropper readout keeps primary hues and black', () => {
  expect(eyedropperReadout('#ff0000', 'HSB')).toBe('HSB 0° 100 100')
  expect(eyedropperReadout('#00ff00', 'HSL')).toBe('HSL 120° 100 50')
  expect(eyedropperReadout('#0000ff', 'HSB')).toBe('HSB 240° 100 100')
  expect(eyedropperReadout('#000000', 'HSB')).toBe('HSB 0° 0 0')
  expect(eyedropperReadout('#ffffff', 'HSB')).toBe('HSB 0° 0 100')
})

test('sRGB red converts to the kernel Display P3 coordinate', () => {
  const [r, g, b] = convertEncoded([1, 0, 0], 'srgb', 'display-p3')
  expect(r).toBeCloseTo(0.9174875573251657, 12)
  expect(g).toBeCloseTo(0.200286807740847, 12)
  expect(b).toBeCloseTo(0.138560591211114, 12)
  const back = convertEncoded([r, g, b], 'display-p3', 'srgb')
  expect(back[0]).toBeCloseTo(1, 8)
  expect(back[1]).toBeCloseTo(0, 8)
  expect(back[2]).toBeCloseTo(0, 8)
})

test('Display P3 in-gamut colors keep the saturation square and CSS stays a color expression', () => {
  const parsed = parsePickerColor('color(display-p3 1 0.15 0.1)')
  expect(parsed?.editable).toBe(true)
  expect(parsed?.space).toBe('display-p3')
  expect(parsePickerColor('color(srgb-linear 4 0 0)')).toBeNull()
  expect(parsePickerColor('color(display-p3 1.12 -.03 .61 / .37)')?.editable).toBe(false)
  expect(formatPickerColor('srgb', [0x12 / 255, 0x34 / 255, 0x56 / 255], 8)).toBe('#123456')
  expect(formatCssColor('#d9d9d9', '100')).toBe('rgba(217, 217, 217, 1)')
  expect(formatCssColor('color(display-p3 1 0.15 0.1)', '100')).toMatch(/^color\(display-p3 /)
  expect(parseCssColorEntry('rgba(217, 217, 217, 1)', '#000000', 8)).toEqual({ color: '#d9d9d9', opacity: '100' })
})

test('untagged hex follows the document profile and explicit color() does not', () => {
  expect(documentPickerColor('#ff0000', 'display-p3')?.space).toBe('display-p3')
  expect(documentPickerColor('#ff0000', 'srgb')?.space).toBe('srgb')
  expect(documentPickerColor('#ff0000', undefined)?.space).toBe('srgb')
  expect(documentPickerColor('color(srgb 1 0 0)', 'display-p3')?.space).toBe('srgb')
})

test('Display P3 documents keep the profile through swatches, edits, and sRGB conversion', () => {
  const space = 'display-p3'
  expect(swatchPaint('#ff0000', space)).toBe('color(display-p3 1 0 0)')
  expect(formatCssColor('#ff0000', '75', space)).toBe('color(display-p3 1 0 0 / 0.75)')
  expect(colorWithRgbChannel('#ff0000', 1, 51, 8, space)).toBe('color(display-p3 1 0.2 0)')
  expect(colorWithNotation('#ff0000', 'HSB', 0, 120, 8, space)).toBe('color(display-p3 0 1 0)')
  expect(reencodeParsed(documentPickerColor('#ff0000', space)!, 'srgb', 8, space)).toEqual({
    color: 'color(srgb 1 0 0)', clipped: true,
  })
  expect(parseCssColorEntry('rgba(255, 0, 0, 0.5)', '#000000', 8, space)).toEqual({
    color: 'color(srgb 1 0 0)', opacity: '50',
  })
  expect(parseCssColorEntry('color(srgb 0 1 0)', '#000000', 8, space)).toEqual({
    color: 'color(srgb 0 1 0)',
  })
})

test('convert rewrites untagged hex and leaves explicit color() unchanged', () => {
  const doc = {
    pages: [{ background: '#ff0000' }],
    nodes: { n: { fills: [{ color: '#00ff00' }], strokes: [{ paint: { color: 'color(display-p3 0 1 0)' } }] } },
    designSystem: { variables: { brand: { kind: 'color', values: { Light: '#0000ff' } } } },
  }
  rewriteUntaggedHex(doc, 'srgb', 'display-p3')
  expect(doc.pages[0].background.startsWith('color(display-p3 ')).toBe(true)
  expect(doc.nodes.n.fills[0].color.startsWith('color(display-p3 ')).toBe(true)
  expect(doc.nodes.n.strokes[0].paint.color).toBe('color(display-p3 0 1 0)')
  expect(String(doc.designSystem.variables.brand.values.Light).startsWith('color(display-p3 ')).toBe(true)
})

test('gradient stop selection picks the nearest offset', () => {
  const stops = [{ offset: 0 }, { offset: 0.5 }, { offset: 1 }]
  expect(nearestStopIndex(stops, 0.2)).toBe(0)
  expect(nearestStopIndex(stops, 0.4)).toBe(1)
  expect(nearestStopIndex(stops, 0.9)).toBe(2)
})

test('hex entry accepts #-less, 1/2/3/4/6/8 digit shorthand and splits alpha', () => {
  expect(parseColorInput('#F00')).toEqual({ color: '#ff0000' })
  expect(parseColorInput('F00')).toEqual({ color: '#ff0000' })
  expect(parseColorInput('F')).toEqual({ color: '#ffffff' })
  expect(parseColorInput('AB')).toEqual({ color: '#ababab' })
  expect(parseColorInput('00FF00')).toEqual({ color: '#00ff00' })
  expect(parseColorInput('#ff000080')).toEqual({ color: '#ff0000', opacity: '50.2' })
  expect(parseColorInput('FF000080')).toEqual({ color: '#ff0000', opacity: '50.2' })
  expect(parseColorInput('#f008')).toEqual({ color: '#ff0000', opacity: '53.3' })
  expect(parseColorInput('red')).toEqual({ color: '#ff0000' })
  expect(parseColorInput(' RebeccaPurple ')).toEqual({ color: '#663399' })
  expect(parseColorInput('transparent')).toBeNull()
  expect(parseColorInput('#12345')).toBeNull()
  expect(parseColorInput('zz')).toBeNull()
  expect(parseColorInput('')).toBeNull()
})

test('normalizePaintHex and commitPaintEntry canonicalize the same entry', () => {
  expect(normalizePaintHex('F00')).toBe('#ff0000')
  expect(normalizePaintHex('ff000080')).toBe('#ff0000')
  expect(normalizePaintHex('not-a-color')).toBe('not-a-color')
  expect(commitPaintReadout('red', '#123456')).toBe('#ff0000')
  expect(commitPaintReadout('#FF000080', '#123456')).toBe('#ff0000')
  expect(commitPaintEntry('FF000080', '#123456')).toEqual({ color: '#ff0000', opacity: 0.502 })
  expect(commitPaintEntry('00ff00', '#123456')).toEqual({ color: '#00ff00' })
  expect(commitPaintEntry('#zz', '#123456')).toBeNull()
})


test('#4487 Convert/Assign rewrite explicit P3 colors without promoting hex back to P3', () => {
  const doc = {
    pages: [{ background: '#ff0000' }],
    nodes: {
      a: { fills: [{ color: 'color(display-p3 1 0 0)' }] },
      b: { fills: [{ color: '#ff0000' }] },
      c: { fills: [{ color: 'color(display-p3 0.2 0.6 0.3 / 0.5)' }] },
    },
  }
  rewriteDocumentColorsForSpace(doc, 'display-p3', 'srgb', 'convert')
  expect(doc.nodes.a.fills[0].color).toMatch(/^color\(srgb /)
  expect(doc.nodes.a.fills[0].color).not.toContain('display-p3')
  expect(doc.nodes.b.fills[0].color).toMatch(/^color\(srgb /)
  expect(doc.nodes.c.fills[0].color).toMatch(/^color\(srgb .* \/ 0\.5\)$/)
  // Converting the extended sRGB coordinates back yields the original P3 color.
  const srgbChannels = doc.nodes.a.fills[0].color.slice(11, -1).trim().split(/\s+/).map(Number) as [number, number, number]
  const back = convertEncoded(srgbChannels, 'srgb', 'display-p3')
  expect(back[0]).toBeCloseTo(1, 6)
  expect(back[1]).toBeCloseTo(0, 6)
  expect(back[2]).toBeCloseTo(0, 6)

  const assigned = {
    nodes: {
      a: { fills: [{ color: 'color(display-p3 1 0 0)' }] },
      b: { fills: [{ color: '#ff0000' }] },
      c: { fills: [{ color: 'color(display-p3 0.2 0.6 0.3 / 0.5)' }] },
    },
  }
  rewriteDocumentColorsForSpace(assigned, 'display-p3', 'srgb', 'assign')
  expect(assigned.nodes.a.fills[0].color).toBe('#ff0000')
  expect(assigned.nodes.b.fills[0].color).toBe('#ff0000')
  expect(assigned.nodes.c.fills[0].color).toBe('color(srgb 0.2 0.6 0.3 / 0.5)')
})

test('#4487 oklch percentage chroma uses the 0.4 reference range and keeps P3 gamut', () => {
  const percent = parseCssColorEntry('oklch(70% 10% 145)', '#000000', 8, 'display-p3')
  const decimal = parseCssColorEntry('oklch(70% 0.04 145)', '#000000', 8, 'display-p3')
  expect(percent).not.toBeNull()
  expect(percent?.color).toBe(decimal?.color)
  expect(percent?.color).not.toBe('#00ff00')
  const wide = parseCssColorEntry('oklch(70% 0.28 145)', '#000000', 8, 'display-p3')
  expect(wide?.color).toMatch(/^color\(display-p3 /)
  expect(wide?.color).not.toContain('color(srgb 0 ')
  expect(parseCssColorEntry('oklch(70% 0.28 145)', '#000000', 8)?.color).toMatch(/^color\(display-p3 /)
})

test('#4487 Display P3 contrast composites alpha and matches P3 luminance', () => {
  const translucentBlack = contrastAgainst({ space: 'display-p3', rgb: [0, 0, 0], alpha: 0.1, editable: true }, [1, 1, 1])
  const expectedLinear = Math.max(0, ((0.9 + 0.055) / 1.055) ** 2.4)
  const expectedRatio = 1.05 / (expectedLinear + 0.05)
  expect(translucentBlack.ratio).toBeCloseTo(expectedRatio, 6)
  expect(translucentBlack.ratio).toBeLessThan(2)
  expect(translucentBlack.grade).not.toBe('AAA')
  const p3Red = contrastAgainst({ space: 'display-p3', rgb: [1, 0, 0], editable: true }, [1, 1, 1])
  const expectedRedRatio = 1.05 / (0.2289745640697488 + 0.05)
  expect(p3Red.ratio).toBeCloseTo(expectedRedRatio, 6)
})

test('#4487 unmanaged downgrade maps P3 colors to bounded sRGB', () => {
  expect(downgradeColorForDocument('color(display-p3 1 0 0)', false)).toBe('#ff0000')
  expect(downgradeColorForDocument('#123456', false)).toBe('#123456')
  expect(downgradeColorForDocument('color(display-p3 0.2 0.6 0.3 / 0.5)', false)).toBe('color(srgb 0 0.61017434 0.25943899 / 0.5)')
})
