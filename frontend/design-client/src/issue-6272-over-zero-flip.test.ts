import { expect, test } from 'vitest'
import { allParents, around, inverse, multiply, rotate } from './geometry'
import { blank, node, type Matrix } from './model'
import { resizedNode } from './selection-properties'
import { selectionGesturePatches } from './selection-transform'

const determinant = (m: Matrix) => m[0] * m[3] - m[1] * m[2]
const degrees = (m: Matrix) => Math.atan2(m[1], m[0]) * 180 / Math.PI
function rotatedNode(kind: 'frame' | 'text' | 'section', angle: number) {
  const source = node(kind, 100, 100, 200, 100)
  if (kind === 'text') source.text = 'Rotated text'
  const r = rotate(angle)
  source.transform = [r[0], r[1], r[2], r[3], 100, 100]
  return source
}
function requiredPatch(patch: ReturnType<typeof resizedNode>) {
  if (!patch.transform || patch.width === undefined || patch.height === undefined) throw new Error('Resize patch is incomplete')
  return { transform: patch.transform, width: patch.width, height: patch.height }
}

test.each(['frame', 'text', 'section'] as const)(
  '#6272 over-zero multi-selection scaling keeps rotated %s upright and continuous across 45°',
  kind => {
    for (const axis of ['x', 'y'] as const) {
      const scale: Matrix = axis === 'x'
        ? around({ x: 50, y: 150 }, [-0.5, 0, 0, 1, 0, 0])
        : around({ x: 150, y: 50 }, [1, 0, 0, -0.5, 0, 0])
      for (const angle of [44, 45, 46, 89, 90, 91]) {
        const source = rotatedNode(kind, angle)
        const patch = requiredPatch(resizedNode(source, multiply(scale, source.transform), ['width', 'height']))
        expect(determinant(patch.transform)).toBeCloseTo(1, 8)
        expect(patch.width).toBeGreaterThan(0)
        expect(patch.height).toBeGreaterThan(0)
        expect(degrees(patch.transform)).toBeCloseTo(-angle, 6)
      }
    }
  },
)

test.each(['frame', 'text', 'section'] as const)(
  '#6272 local-axis over-zero crossing of a rotated %s keeps its authored angle',
  kind => {
    for (const angle of [44, 45, 46]) {
      for (const axis of ['width', 'height'] as const) {
        const source = rotatedNode(kind, angle)
        const scale: Matrix = axis === 'width' ? [-0.5, 0, 0, 1, 0, 0] : [1, 0, 0, -0.5, 0, 0]
        const patch = requiredPatch(resizedNode(source, multiply(source.transform, scale), [axis]))
        expect(determinant(patch.transform)).toBeGreaterThan(0)
        expect(degrees(patch.transform)).toBeCloseTo(angle, 6)
      }
    }
  },
)

test('#6272 multi-selection resize gesture keeps rotated frame orientations continuous across 45° and 90°', () => {
  for (const angle of [44, 45, 46, 90]) {
    const frame = rotatedNode('frame', angle)
    const other = node('rectangle', 320, 100, 80, 80)
    const doc = blank('Over-zero flip')
    doc.nodes[frame.id] = frame
    doc.nodes[other.id] = other
    doc.pages[0].children = [frame.id, other.id]
    const parents = allParents(doc)
    const ids = [frame.id, other.id]
    const identity: Matrix = [1, 0, 0, 1, 0, 0]
    const drag = {
      kind: 'resize' as const,
      ids,
      matrices: { [frame.id]: frame.transform, [other.id]: other.transform },
      parentMatrices: Object.fromEntries(ids.map(id => [id, identity])),
      sourceDocument: doc,
      sourceParents: parents,
      handle: 5,
    }
    const patches = selectionGesturePatches(
      drag as Parameters<typeof selectionGesturePatches>[0],
      around({ x: 50, y: 150 }, [-0.5, 0, 0, 1, 0, 0]),
      doc,
      parents,
      { ctrlKey: false, shiftKey: false },
    )
    expect(determinant(patches[frame.id].transform!)).toBeGreaterThan(0)
    expect(degrees(patches[frame.id].transform!)).toBeCloseTo(-angle, 6)
  }
})

test('#6272 fitted-basis single-selection crossing at 90° keeps the frame angle upright', () => {
  for (const angle of [44, 45, 46, 90]) {
    const frame = rotatedNode('frame', angle)
    const doc = blank('Fitted basis')
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const parents = allParents(doc)
    const basis = frame.transform
    const localScale: Matrix = [-0.5, 0, 0, 1, 0, 0]
    const worldDelta = multiply(basis, multiply(localScale, inverse(basis)))
    const drag = {
      kind: 'resize' as const,
      ids: [frame.id],
      matrices: { [frame.id]: basis },
      parentMatrices: { [frame.id]: [1, 0, 0, 1, 0, 0] as Matrix },
      sourceDocument: doc,
      sourceParents: parents,
      basis,
      localBox: { x: 0, y: 0, width: frame.width, height: frame.height },
      handle: 5,
    }
    const patches = selectionGesturePatches(
      drag as Parameters<typeof selectionGesturePatches>[0],
      worldDelta,
      doc,
      parents,
      { ctrlKey: false, shiftKey: false },
    )
    expect(determinant(patches[frame.id].transform!)).toBeGreaterThan(0)
    expect(degrees(patches[frame.id].transform!)).toBeCloseTo(angle, 6)
  }
})
