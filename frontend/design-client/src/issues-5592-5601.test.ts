import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, validateDocument, type DesignDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'

const W = 33.44486618041992
const H = 19.43405914306641

afterEach(() => interfacePreference.reset())

function vectorRect(name: string, left: number, y: number, flipped: boolean) {
  const n = node('vector', 0, 0, W, H)
  n.name = name
  n.transform = flipped ? [-1, 0, 0, 1, left + W, y] : [1, 0, 0, 1, left, y]
  n.strokes = []
  n.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [
      { move: [0, 0] },
      { line: [W, 0] },
      { line: [W, H] },
      { line: [0, H] },
      'close',
    ],
  }
  return n
}

function fixture() {
  const doc = blank('117')
  doc.schemaVersion = 16
  const frame117 = node('frame', 0, 0, 1922, 1080)
  frame117.name = '117'
  // The 542.146 px gap exceeds the inference threshold, so adding auto layout
  // keeps the default Figma gap 12 and padding 16, matching the 117 document.
  const rect3 = vectorRect('矩形 3', 672.1849365234375, 70.56591796875, false)
  const rect4 = vectorRect('矩形 4', 1214.331298828125, 70.56591796875, true)
  rect4.sizing = { ...defaultSizing(), height: 'fill' }
  frame117.children = [rect3.id, rect4.id]
  doc.nodes = { [frame117.id]: frame117, [rect3.id]: rect3, [rect4.id]: rect4 }
  doc.pages[0].children = [frame117.id]
  validateDocument(doc)
  return { doc, frame117, rect3, rect4 }
}

const pathMaxY = (n: DesignNode) =>
  Math.max(...n.vectorGeometry!.fill.flatMap(curve => typeof curve === 'string' ? [] :
    Object.values(curve).map(([x, y]: number[]) => [x, y] as const)).filter(([x, y]) => x >= 0 && y >= 0).map(([, y]) => y))
const left = (n: DesignNode) => n.transform[4] + Math.min(0, n.transform[0] * n.width + n.transform[2] * n.height)
const top = (n: DesignNode) => n.transform[5] + Math.min(0, n.transform[1] * n.width + n.transform[3] * n.height)

test('#5592/#5601 wrapping fill-height flipped vector keeps geometry and vertical hug covers children, gap and padding', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const { doc, frame117, rect3, rect4 } = fixture()
  const editor = new Editor(doc)
  try {
    editor.select([rect4.id, rect3.id])
    const before = structuredClone(editor.state.doc)
    const originalPath = structuredClone(before.nodes[rect4.id].vectorGeometry!)

    expect(editor.autoLayout()).toMatchObject({ status: 'committed' })
    const wrapperId = editor.state.selection[0]
    const horizontal = editor.state.doc
    const wrapperH = horizontal.nodes[wrapperId]
    expect(wrapperH).toMatchObject({
      kind: 'frame', name: '自动布局',
      layout: { mode: 'horizontal', gap: 12, padding: [16, 16, 16, 16] },
      sizing: { width: 'hug', height: 'hug' },
    })
    expect(wrapperH.width).toBeCloseTo(16 + W + 12 + W + 16, 9)
    expect(wrapperH.height).toBeCloseTo(16 + H + 16, 9)
    expect(horizontal.nodes[rect3.id]).toMatchObject({ width: W, transform: [1, 0, 0, 1, 16, 16] })
    expect(horizontal.nodes[rect3.id].height).toBeCloseTo(H, 9)
    // A new Hug wrapper must not inherit stale Fill sizing from its outer parent (#6975).
    expect(horizontal.nodes[rect4.id]).toMatchObject({ width: W, sizing: { width: 'fixed', height: 'fixed', minHeight: 0.01 } })
    expect(horizontal.nodes[rect4.id].height).toBeCloseTo(H, 9)
    expect(horizontal.nodes[rect4.id].transform[0]).toBe(-1)
    expect(horizontal.nodes[rect4.id].transform.slice(1, 4)).toEqual([0, 0, 1])
    expect(left(horizontal.nodes[rect4.id])).toBeCloseTo(16 + W + 12, 9)
    expect(top(horizontal.nodes[rect4.id])).toBeCloseTo(16, 9)
    expect(pathMaxY(horizontal.nodes[rect4.id])).toBeCloseTo(H, 9)
    expect(horizontal.nodes[rect4.id].vectorGeometry!.fill).toHaveLength(originalPath.fill.length)
    const horizontalSnapshot = structuredClone(horizontal)

    expect(editor.autoLayout('vertical')).toMatchObject({ status: 'committed' })
    const vertical = editor.state.doc
    const wrapperV = vertical.nodes[wrapperId]
    expect(wrapperV.layout).toMatchObject({ mode: 'vertical', gap: 12, padding: [16, 16, 16, 16] })
    expect(wrapperV.sizing).toMatchObject({ width: 'hug', height: 'hug' })
    expect(wrapperV.width).toBeCloseTo(16 + W + 16, 9)
    expect(wrapperV.height).toBeCloseTo(16 + H + 12 + H + 16, 9)
    expect(vertical.nodes[rect3.id].transform).toEqual([1, 0, 0, 1, 16, 16])
    expect(vertical.nodes[rect3.id].width).toBeCloseTo(W, 9)
    expect(vertical.nodes[rect3.id].height).toBeCloseTo(H, 9)
    const rect4V = vertical.nodes[rect4.id]
    expect(rect4V).toMatchObject({ width: W, sizing: { width: 'fixed', height: 'fixed' } })
    expect(rect4V.height).toBeCloseTo(H, 9)
    expect(left(rect4V)).toBeCloseTo(16, 9)
    expect(top(rect4V)).toBeCloseTo(16 + H + 12, 9)
    expect(rect4V.transform.slice(0, 4)).toEqual([-1, 0, 0, 1])
    expect(pathMaxY(rect4V)).toBeCloseTo(H, 9)
    const verticalSnapshot = structuredClone(vertical)

    editor.undo()
    expect(editor.state.doc).toEqual(horizontalSnapshot)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.doc.nodes[rect4.id]).toMatchObject({
      width: W, sizing: { width: 'fixed', height: 'fill' },
      transform: [-1, 0, 0, 1, 1214.331298828125 + W, 70.56591796875],
    })
    expect(editor.state.doc.nodes[rect4.id].height).toBeCloseTo(H, 9)
    expect(editor.state.doc.nodes[rect4.id].vectorGeometry!.fill).toEqual(originalPath.fill)
    expect(editor.state.doc.nodes[frame117.id].children).toEqual([rect3.id, rect4.id])
    expect(editor.state.doc).not.toHaveProperty(`nodes.${wrapperId}`)

    editor.redo()
    expect(editor.state.doc).toEqual(horizontalSnapshot)
    editor.redo()
    expect(editor.state.doc).toEqual(verticalSnapshot)
  } finally {
    editor.dispose()
  }
})

test('existing hug/fill cycle still resolves against a sufficient authored size', () => {
  const doc = blank('Hug fill cycle')
  const frame = node('frame', 0, 0, 200, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
  frame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  const child = node('rectangle', 0, 0, 30, 20)
  child.sizing = { ...defaultSizing(), width: 'fill' }
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc as DesignDocument)
  try {
    expect(editor.state.doc.nodes[frame.id]).toMatchObject({ width: 200, height: 40, sizing: { width: 'hug', height: 'hug' } })
    expect(editor.state.doc.nodes[child.id].width).toBeCloseTo(180, 9)
  } finally {
    editor.dispose()
  }
})
