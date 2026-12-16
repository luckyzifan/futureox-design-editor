import { describe, expect, test } from 'vitest'
import { encode_png_rgba, VectorEngine } from './generated/design-kernel/design_kernel'
import { cropImageNode } from './image-crop'
import { blank, node, paint, validateDocument, type DesignDocument, type Matrix } from './model'

function fixtureImage(width: number, height: number): string {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = x * 3 / width, sy = y * 3 / height
      const colors = [
        [24, 34, 128, 255], [92, 44, 152, 255], [160, 64, 176, 255],
        [24, 118, 96, 255], [92, 138, 120, 255], [160, 158, 144, 255],
        [24, 202, 64, 255], [92, 222, 88, 255], [160, 242, 112, 255],
      ]
      rgba.set(colors[Math.min(2, sy | 0) * 3 + Math.min(2, sx | 0)], (y * width + x) * 4)
    }
  }
  const png = encode_png_rgba(width, height, rgba)
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`
}

function fixtureDocument(width: number, height: number): { doc: DesignDocument; id: string } {
  const doc = blank(`fit crop ${width}x${height}`)
  doc.schemaVersion = 13
  const shape = node('rectangle', 12, 14, 66, 54)
  shape.name = 'Fit image'
  shape.fills = [{ ...paint('#ffffff'), kind: 'image', image: fixtureImage(width, height), fit: 'contain' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, id: shape.id }
}

function render(doc: DesignDocument, width = 104, height = 88, zoom = 1): Uint8Array {
  const admitted = validateDocument(doc)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(admitted))
    return engine.render_rgba(JSON.stringify({
      pageId: admitted.pages[0].id, width, height,
      view: { x: 0, y: 0, zoom },
      transparent: true, grid: false, rasterProfile: 'analytic',
    }))
  } finally {
    engine.free()
  }
}

function pixel(rgba: Uint8Array, width: number, x: number, y: number): number[] {
  const offset = (y * width + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}

function cropDocument(doc: DesignDocument, id: string, natural: { width: number; height: number }): DesignDocument {
  const rect = { x: 7, y: 6, width: 35, height: 32 }
  const current = doc.nodes[id]
  const result = cropImageNode(
    { width: current.width, height: current.height, transform: current.transform },
    current.fills[0],
    rect,
    natural,
  )
  const next = structuredClone(doc)
  const nodeAfter = next.nodes[id]
  nodeAfter.transform = [...result.transform] as Matrix
  nodeAfter.width = result.width
  nodeAfter.height = result.height
  nodeAfter.fills[0].transform = [...result.fillTransform] as Matrix
  return next
}

describe('#3677 Fit image non-destructive crop keeps half-pixel edge pixels', () => {
  test.each([
    { label: 'landscape 80x40', width: 80, height: 40, opaqueEdge: { x: 21, y: 24 } },
    { label: 'portrait 40x80', width: 40, height: 80, opaqueEdge: { x: 31, y: 22 } },
  ])('$label keeps every interior RGBA byte stationary at 1x', ({ width, height, opaqueEdge }) => {
    const { doc, id } = fixtureDocument(width, height)
    const before = render(doc)
    const after = render(cropDocument(doc, id, { width, height }))
    // New crop frame: x 19..54, y 20..52. Exclude the frame's own 2px border.
    let transparentLosses = 0
    const changed: string[] = []
    for (let y = 22; y <= 49; y++) {
      for (let x = 21; x <= 51; x++) {
        const prior = pixel(before, 104, x, y)
        const cropped = pixel(after, 104, x, y)
        if (prior[3] !== 0 && cropped[3] === 0) transparentLosses++
        if (prior.some((value, index) => value !== cropped[index])) changed.push(`${x},${y}`)
      }
    }
    expect(changed).toEqual([])
    expect(transparentLosses).toBe(0)
    expect(pixel(after, 104, opaqueEdge.x, opaqueEdge.y)).toEqual([24, 34, 128, 255])
  })

  test('negative control: 2x rendering of the same crop stays pixel exact', () => {
    for (const [width, height] of [[80, 40], [40, 80]]) {
      const { doc, id } = fixtureDocument(width, height)
      const before = render(doc, 208, 176, 2)
      const after = render(cropDocument(doc, id, { width, height }), 208, 176, 2)
      // Crop frame at 2x is x 38..108, y 40..104; strip 4px of frame border.
      let transparentLosses = 0
      const changed: string[] = []
      for (let y = 44; y <= 99; y++) {
        for (let x = 42; x <= 103; x++) {
          const prior = pixel(before, 208, x, y)
          const cropped = pixel(after, 208, x, y)
          if (prior[3] !== 0 && cropped[3] === 0) transparentLosses++
          if (prior.some((value, index) => value !== cropped[index])) changed.push(`${x},${y}`)
        }
      }
      expect(changed).toEqual([])
      expect(transparentLosses).toBe(0)
    }
  })
})
