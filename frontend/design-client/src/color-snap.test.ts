import { describe, expect, test } from 'vitest'
import { blank, node } from './model'
import { buildDocumentColorPalette, hexToOklab, oklabDistance, snapColorForDocument } from './color-snap'

describe('OKLab perceptual color snapping (色彩吸附)', () => {
  test('snaps near-identical sampled colors to exact document variable tokens in OKLab space', () => {
    const doc = blank('Palette')
    doc.designSystem = {
      collections: { c1: { name: 'Brand', modes: ['Light'], defaultMode: 'Light' } },
      activeModes: { c1: 'Light' },
      variables: {
        v1: { name: 'brand/primary', collection: 'c1', kind: 'color', values: { Light: '#2563eb' } },
      },
      styles: {},
      libraries: {},
    }
    const card = node('rectangle', 0, 0, 100, 100)
    card.name = 'Card'
    card.fills = [{ ...card.fills[0], color: '#10b981' }]
    doc.nodes[card.id] = card
    doc.pages[0].children.push(card.id)

    // Slightly shifted antialiasing/compression sample near brand/primary (#2563eb -> #2865ec)
    const snapped = snapColorForDocument(doc, '#2865ec')
    expect(snapped.snapped).toBe(true)
    expect(snapped.color).toBe('#2563eb')
    expect(snapped.source).toBe('token')
    expect(snapped.name).toBe('brand/primary')
    expect(snapped.deltaE).toBeLessThan(0.02)

    // Document fill swatch snap
    const docSnap = snapColorForDocument(doc, '#12ba82')
    expect(docSnap.snapped).toBe(true)
    expect(docSnap.color).toBe('#10b981')
    expect(docSnap.source).toBe('document')

    // Unrelated color fails closed without false snap
    const unrelated = snapColorForDocument(doc, '#ff0000')
    expect(unrelated.snapped).toBe(false)
    expect(unrelated.color).toBe('#ff0000')
  })

  test('memoizes palette per immutable document and supports Tailwind fallback', () => {
    const doc = blank('Memo')
    const p1 = buildDocumentColorPalette(doc)
    const p2 = buildDocumentColorPalette(doc)
    expect(p1).toBe(p2)

    const tw = snapColorForDocument(doc, '#3c83f5', { includeTailwindPalette: true })
    expect(tw.snapped).toBe(true)
    expect(tw.color).toBe('#3b82f6')
    expect(tw.source).toBe('tailwind')
    expect(tw.name).toBe('blue-500')

    const white = hexToOklab('#ffffff')
    const black = hexToOklab('#000000')
    expect(white && black ? oklabDistance(white, black) : 0).toBeCloseTo(1, 3)
  })
})
