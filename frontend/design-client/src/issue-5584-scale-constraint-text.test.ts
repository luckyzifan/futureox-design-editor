import { expect, test } from 'vitest'
import { Editor } from './engine'
import { kernelLayout } from './kernel/picking'
import { blank, defaultSizing, defaultTextStyle, node, type Constraints, type DesignDocument } from './model'
import { resizeNodeDimension } from './selection-properties'

function scaleConstraints(width: number, height: number): Constraints {
  return { horizontal: 'scale', vertical: 'scale', referenceWidth: width, referenceHeight: height }
}

function fixture() {
  const doc = blank('Issue 5584 scaled text constraints')
  doc.schemaVersion = 39
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'
  frame.constrainProportions = true

  // 117.sketch text layers use Hug boxes and Sketch legacy mask 45. In the
  // Figma layout's Scale constraint they must scale their box and type, not
  // keep their size while only moving the center.
  const clock = node('text', 83, 704, 35, 22)
  clock.name = '9:00'
  clock.text = '9:00'
  clock.fontSize = 16
  clock.textStyle = { ...defaultTextStyle(), lineHeight: 1.375 }
  clock.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  clock.bindings = {
    sketchLegacyConstraints: JSON.stringify({
      mask: 45,
      model: { horizontal: 'scale', vertical: 'scale', referenceWidth: null, referenceHeight: null },
    }),
  }
  clock.constraints = scaleConstraints(1922, 1080)

  const title = node('text', 705.5, 18, 508, 51)
  title.name = '精品可视化素材淘宝店'
  title.text = '精品可视化素材淘宝店'
  title.fontSize = 46
  title.textStyle = { ...defaultTextStyle(), lineHeight: 1.1, wrap: true }
  title.sizing = { ...defaultSizing(), width: 'hug', height: 'hug', maxWidth: 600 }
  title.constraints = scaleConstraints(1922, 1080)

  const fixed = node('text', 40, 120, 120, 40)
  fixed.name = 'Fixed text'
  fixed.text = 'Fixed box'
  fixed.fontSize = 20
  fixed.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  fixed.constraints = scaleConstraints(1922, 1080)

  const rect = node('rectangle', 1214.331298828125, 70.56591796875, 33.44486618041992, 19.43405914306641)
  rect.name = '矩形 4'
  rect.constraints = {
    horizontal: 'start',
    vertical: 'start',
    referenceWidth: 1922,
    referenceHeight: 1080,
  }

  const endPinned = node('rectangle', 1700, 900, 100, 80)
  endPinned.name = 'End pinned'
  endPinned.constraints = {
    horizontal: 'end',
    vertical: 'start',
    referenceWidth: 1922,
    referenceHeight: 1080,
  }

  doc.nodes = {
    [frame.id]: frame,
    [clock.id]: clock,
    [title.id]: title,
    [fixed.id]: fixed,
    [rect.id]: rect,
    [endPinned.id]: endPinned,
  }
  frame.children = [clock.id, title.id, fixed.id, rect.id, endPinned.id]
  doc.pages[0].children = [frame.id]
  return { doc, frame, clock, title, fixed, rect, endPinned }
}

test('#5584 Figma Scale constraints resize text geometry and fontSize with undo/redo', () => {
  const { doc, frame, clock, title, fixed, rect, endPinned } = fixture()
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    editor.select([frame.id])
    const resizeLabel = 'Resize frame width'
    editor.updateProperties(
      [frame.id],
      target => resizeNodeDimension(target, 'width', 1942, editor.state.doc),
      resizeLabel,
    )
    const after = editor.state.doc
    const ratio = 1942 / 1922
    expect(after.nodes[frame.id].width).toBe(1942)
    expect(after.nodes[frame.id].height).toBeCloseTo(1080 * ratio, 8)

    for (const id of [clock.id, title.id, fixed.id]) {
      const previous = before.nodes[id]
      const current = after.nodes[id]
      expect(current.width).toBeCloseTo(previous.width * ratio, 4)
      expect(current.height).toBeCloseTo(previous.height * ratio, 4)
      expect(current.fontSize).toBeCloseTo(previous.fontSize * ratio, 8)
      expect(current.transform[4]).toBeCloseTo(previous.transform[4] * ratio, 8)
      expect(current.transform[5]).toBeCloseTo(previous.transform[5] * ratio, 8)
      expect(current.width).toBeGreaterThan(previous.width)
      expect(current.height).toBeGreaterThan(previous.height)
      expect(current.fontSize).toBeGreaterThan(previous.fontSize)
      expect(current.bindings?.sketchLegacyConstraints).toBe(previous.bindings?.sketchLegacyConstraints)
      expect(current.constraints).toMatchObject({
        horizontal: 'scale',
        vertical: 'scale',
        referenceWidth: 1942,
        referenceHeight: 1080 * ratio,
      })
    }
    expect(after.nodes[title.id].textStyle?.letterSpacing).toBe(
      before.nodes[title.id].textStyle?.letterSpacing,
    )
    expect(after.nodes[title.id].sizing?.maxWidth).toBeCloseTo(600 * ratio, 8)
    expect(after.nodes[clock.id].textStyle?.lineHeightPixels).toBeUndefined()

    // Left/top remains anchored and end/start keeps its width while following
    // the right edge; only Scale text layers resize and grow their type.
    expect(after.nodes[rect.id]).toMatchObject({
      transform: before.nodes[rect.id].transform,
      width: before.nodes[rect.id].width,
      height: before.nodes[rect.id].height,
      constraints: {
        horizontal: 'start',
        vertical: 'start',
        referenceWidth: 1942,
        referenceHeight: 1080 * ratio,
      },
    })
    expect(after.nodes[endPinned.id]).toMatchObject({
      transform: [1, 0, 0, 1, before.nodes[endPinned.id].transform[4] + 20, before.nodes[endPinned.id].transform[5]],
      width: before.nodes[endPinned.id].width,
      height: before.nodes[endPinned.id].height,
    })

    // The scaled source box and font metrics stay stable on another solve.
    expect(kernelLayout(after)).toEqual(after)

    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc).toEqual(after)
  } finally {
    editor.dispose()
  }
})

test('#5584 source-retained text boxes scale with their font without remeasuring', () => {
  const doc: DesignDocument = blank('Issue 5584 retained text box')
  doc.schemaVersion = 39
  const frame = node('frame', -410, 358, 1922, 1080)
  frame.name = '117'
  frame.constrainProportions = true
  const title = node('text', 705.5, 18, 508, 51)
  title.name = '精品可视化素材淘宝店'
  title.text = '系统名称系统名称系统名称'
  title.fontSize = 46
  title.textStyle = { ...defaultTextStyle(), lineHeight: 1.103565216064453, lineHeightPixels: 50.76399993896484, wrap: true, align: 'center' }
  title.sizing = { ...defaultSizing(), width: 'hug', height: 'hug', maxWidth: 508 }
  title.constraints = scaleConstraints(1922, 1080)
  const rect = node('rectangle', 1214.331298828125, 70.56591796875, 33.44486618041992, 19.43405914306641)
  rect.name = '矩形 4'
  rect.constraints = { horizontal: 'start', vertical: 'start', referenceWidth: 1922, referenceHeight: 1080 }
  doc.nodes = { [frame.id]: frame, [title.id]: title, [rect.id]: rect }
  frame.children = [title.id, rect.id]
  doc.pages[0].children = [frame.id]
  // Match 117.sketch: the imported FIG/Sketch measurement is retained as the
  // authored source box until an edit changes the layout inputs.
  doc.designSystem = {
    collections: {},
    variables: {},
    activeModes: {},
    styles: {},
    libraries: {},
    sketchContainers: {
      textSourceLayouts: {
        [title.id]: {
          width: title.width,
          height: title.height,
          transform: title.transform,
          signature: {
            text: title.text,
            fontSize: title.fontSize,
            textStyle: title.textStyle,
            textRuns: [],
            sizing: title.sizing,
          },
        },
      },
    },
  }
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    expect(before.nodes[title.id]).toMatchObject({ width: 508, height: 51 })
    editor.select([frame.id])
    editor.updateProperties(
      [frame.id],
      target => resizeNodeDimension(target, 'width', 1942, editor.state.doc),
      'Resize source-retained frame',
    )
    const after = editor.state.doc
    const ratio = 1942 / 1922
    expect(after.nodes[title.id].width).toBeCloseTo(508 * ratio, 6)
    expect(after.nodes[title.id].height).toBeCloseTo(51 * ratio, 6)
    expect(after.nodes[title.id].fontSize).toBeCloseTo(46 * ratio, 8)
    expect(after.nodes[title.id].sizing?.maxWidth).toBeCloseTo(508 * ratio, 6)
    expect(after.nodes[rect.id].transform).toEqual(before.nodes[rect.id].transform)
    expect(after.nodes[rect.id].width).toBe(before.nodes[rect.id].width)
    expect(after.nodes[rect.id].height).toBe(before.nodes[rect.id].height)
    expect(kernelLayout(after).nodes[title.id]).toMatchObject({
      width: after.nodes[title.id].width,
      height: after.nodes[title.id].height,
      fontSize: after.nodes[title.id].fontSize,
    })
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    editor.redo()
    expect(editor.state.doc).toEqual(after)
  } finally {
    editor.dispose()
  }
})
