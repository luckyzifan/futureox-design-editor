import { describe, expect, test } from 'vitest'
import { blank, node, paint, validateDocument } from './model'
import { assignPrototypeScrollBehavior, overlayBackdropPaint, readPrototypeScrollBehavior } from './prototype'
import { computeStickyScreenTop, offsetStickyDocument, prototypeStickySplit, stickyCameraDelta } from './prototype-sticky'
import { resolveDeviceFrame } from './prototype-device'

describe('sticky scroll preview', () => {
  test('pins at the viewport edge and releases at the parent bottom', () => {
    expect(computeStickyScreenTop(120, 500, 40)).toBe(80)
    expect(computeStickyScreenTop(120, 500, 120)).toBe(0)
    expect(computeStickyScreenTop(120, 500, 320)).toBe(0)
    expect(computeStickyScreenTop(120, 500, 540)).toBe(-40)
    expect(stickyCameraDelta(120, 500, 40)).toBe(-40)
    expect(stickyCameraDelta(120, 500, 320)).toBe(-120)
  })

  test('splits a sticky child onto one transparent surface and shifts it with scroll', () => {
    const doc = blank('sticky')
    const frame = node('frame', 0, 0, 390, 200)
    frame.prototypeOverflow = 'vertical'
    const header = node('rectangle', 0, 120, 390, 48)
    header.name = 'Sticky Header'
    header.fills = [paint('#112233')]
    const body = node('rectangle', 0, 200, 390, 800)
    frame.children = [header.id, body.id]
    doc.nodes = { [frame.id]: frame, [header.id]: header, [body.id]: body }
    doc.pages[0].children = [frame.id]
    assignPrototypeScrollBehavior(header, 'sticky')
    expect(readPrototypeScrollBehavior(header)).toBe('sticky')
    expect(header.fixedToViewport).toBeUndefined()
    expect(doc.schemaVersion).toBeLessThan(39)
    doc.schemaVersion = 39
    expect(validateDocument(structuredClone(doc))).toBeTruthy()

    const split = prototypeStickySplit(doc, doc, frame.id)
    expect(split?.layers.map(layer => layer.id)).toEqual([header.id])
    expect(split?.main.nodes[header.id].visible).toBe(false)
    expect(split?.sticky.nodes[header.id].visible).not.toBe(false)
    expect(split?.sticky.pages[0].background).toBe('color(srgb 0 0 0 / 0)')
    const moved = offsetStickyDocument(split!, 0, 320, { x: false, y: true })
    expect(moved.nodes[header.id].transform[5]).toBe(0)
    const released = offsetStickyDocument({
      ...split!,
      layers: [{ ...split!.layers[0], maxY: 500 }],
    }, 0, 540, { x: false, y: true })
    expect(released.nodes[header.id].transform[5]).toBeCloseTo(120 - 160)
  })

  test('sticky world offsets are converted through a scaled parent transform (#2707)', () => {
    const doc = blank('scaled sticky')
    const frame = node('frame', 0, 0, 390, 400)
    frame.prototypeOverflow = 'vertical'
    const scaled = node('frame', 0, 0, 390, 400)
    scaled.transform = [1, 0, 0, 2, 0, 0]
    const header = node('rectangle', 0, 120, 390, 48)
    header.fills = [paint('#112233')]
    header.name = 'Sticky Header'
    scaled.children = [header.id]
    frame.children = [scaled.id]
    doc.nodes = { [frame.id]: frame, [scaled.id]: scaled, [header.id]: header }
    doc.pages[0].children = [frame.id]
    assignPrototypeScrollBehavior(header, 'sticky')
    doc.schemaVersion = 39
    const split = prototypeStickySplit(doc, doc, frame.id)!
    const layer = split.layers[0]
    const before = split.sticky.nodes[header.id].transform[5]
    const moved = offsetStickyDocument(split, 0, 100, { x: false, y: true })
    const worldDelta = stickyCameraDelta(layer.naturalY, layer.maxY, 100)
    expect(moved.nodes[header.id].transform[5] - before).toBeCloseTo(worldDelta / 2)
  })

  test('a sticky child inside a default-clipped frame is not clipped by its scaffold ancestor', () => {
    const doc = blank('nested sticky')
    const frame = node('frame', 0, 0, 390, 400)
    frame.prototypeOverflow = 'vertical'
    const nested = node('frame', 0, 100, 390, 200)
    nested.clip = true
    const header = node('rectangle', 0, 40, 390, 48)
    header.fills = [paint('#112233')]
    nested.children = [header.id]
    frame.children = [nested.id]
    doc.nodes = { [frame.id]: frame, [nested.id]: nested, [header.id]: header }
    doc.pages[0].children = [frame.id]
    assignPrototypeScrollBehavior(header, 'sticky')
    doc.schemaVersion = 39
    const split = prototypeStickySplit(doc, doc, frame.id)!
    expect(split.layers.map(layer => layer.id)).toEqual([header.id])
    // Ancestors keep their transforms but must not clip the pinned surface.
    expect(split.sticky.nodes[nested.id].clip).toBe(false)
    expect(split.sticky.nodes[nested.id].fills).toEqual([])
    expect(split.sticky.nodes[frame.id].clip).toBe(false)
  })
})

describe('overlay scrim and device chrome', () => {
  test('keeps the historical scrim until a color or opacity is authored', () => {
    expect(overlayBackdropPaint(undefined)).toBe('transparent')
    expect(overlayBackdropPaint({ origin: 'center', padding: 0, background: false })).toBe('transparent')
    expect(overlayBackdropPaint({ origin: 'center', padding: 0, background: true })).toBe('#0005')
    expect(overlayBackdropPaint({ origin: 'center', padding: 0, background: true, backgroundColor: '#112233', backgroundOpacity: 0.5 })).toBe('rgba(17, 34, 51, 0.5)')
  })

  test('device presets stay none until the viewer chooses one', () => {
    expect(resolveDeviceFrame('none', 393, 852).id).toBe('none')
    expect(resolveDeviceFrame('auto', 393, 852).id).toBe('iphone-16-pro')
    expect(resolveDeviceFrame('desktop-1440', 393, 852).id).toBe('desktop-1440')
  })
})
