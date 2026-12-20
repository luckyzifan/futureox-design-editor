import { expect, test } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { VectorEngine, binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument } from './model'

function renderRgba(document: DesignDocument, tiled = false): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    const options = JSON.stringify({
      pageId: document.pages[0].id,
      width: 180,
      height: 160,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true,
      grid: false,
      rasterProfile: 'figma',
    })
    return tiled ? engine.assemble_tiled_rgba(options, 'null') : engine.render_rgba(options)
  } finally {
    engine.free()
  }
}

function pixelAt(rgba: Uint8Array, x: number, y: number, width = 180): number[] {
  const offset = (y * width + x) * 4
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2], rgba[offset + 3]]
}

async function createRedBooleanUnionFixture() {
  const doc = blank('Boolean union mask')
  const rect = node('rectangle', 20, 20, 100, 80)
  rect.fills = [paint('#E85D4C')]
  rect.radii = [16, 16, 16, 16]
  rect.strokes = [stroke('#303344', 2)]

  const cornerEllipse = node('ellipse', 80, 60, 80, 80)
  cornerEllipse.fills = [paint('#D9D9D9')]

  doc.nodes = { [rect.id]: rect, [cornerEllipse.id]: cornerEllipse }
  // Figma union inherits the front-most operand; keep the red rectangle on top.
  doc.pages[0].children = [cornerEllipse.id, rect.id]

  const editor = new Editor(doc)
  editor.select([rect.id, cornerEllipse.id])
  await editor.geometry('union')
  const unionId = editor.state.selection[0]
  expect(editor.authoredDocument.nodes[unionId]).toMatchObject({
    name: '联集',
    booleanOperation: 'union',
  })
  return { editor, unionId }
}

test('#1461: Figma mask-selection clips upper red boolean union by lower gray ellipse and survives undo and .fd round-trip', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { editor, unionId } = await createRedBooleanUnionFixture()
  try {
    const maskEllipse = node('ellipse', 50, 30, 90, 90)
    maskEllipse.fills = [paint('#D9D9D9')]
    editor.change(
      '放置底层椭圆蒙版',
      (draft) => {
        draft.nodes[maskEllipse.id] = maskEllipse
        draft.pages[0].children = [maskEllipse.id, unionId]
      },
      [unionId, maskEllipse.id],
    )
    const beforeMask = editor.authoredDocument

    await dispatchEditorCommand(editor, 'mask-selection')
    const afterMask = editor.authoredDocument
    expect(editor.state.message).toBe('用作蒙版')
    expect(afterMask.pages[0].children).toHaveLength(1)
    expect(afterMask.nodes[afterMask.pages[0].children[0]].children).toEqual([maskEllipse.id, unionId])
    expect(afterMask.nodes[maskEllipse.id]).toMatchObject({
      mask: true,
      maskType: 'alpha',
      maskChain: 'start',
    })
    expect(afterMask.nodes[unionId].mask).toBe(false)

    const direct = renderRgba(afterMask, false)
    const tiled = renderRgba(afterMask, true)
    expect(Buffer.compare(direct, tiled)).toBe(0)
    // Overlap inside both ellipse and union keeps the union's #E85D4C red fill.
    expect(pixelAt(direct, 90, 70)).toEqual([232, 93, 76, 255])
    // Inside union but outside ellipse is clipped away.
    expect(pixelAt(direct, 35, 35)).toEqual([0, 0, 0, 0])
    // Inside ellipse but outside union is transparent.
    expect(pixelAt(direct, 130, 40)).toEqual([0, 0, 0, 0])

    // .fd binary encode/decode round-trip preserves identical structure and pixels.
    const reopened = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(afterMask)))) as DesignDocument
    expect(reopened.nodes[unionId].booleanOperation).toBe('union')
    expect(reopened.nodes[maskEllipse.id]).toMatchObject({
      mask: true,
      maskType: 'alpha',
      maskChain: 'start',
    })
    expect(Buffer.compare(renderRgba(reopened), direct)).toBe(0)

    // Single undo restores the pre-mask scene and red union outside the ellipse.
    editor.undo()
    expect(editor.authoredDocument).toEqual(beforeMask)
    expect(pixelAt(renderRgba(editor.authoredDocument), 35, 35)).toEqual([232, 93, 76, 255])
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})

test('#1461: Figma bottom-up rule uses lower boolean union as alpha mask when gray ellipse sits above it', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { editor, unionId } = await createRedBooleanUnionFixture()
  try {
    const upperEllipse = node('ellipse', 50, 30, 90, 90)
    upperEllipse.fills = [paint('#D9D9D9')]
    editor.change(
      '放置上层灰色椭圆',
      (draft) => {
        draft.nodes[upperEllipse.id] = upperEllipse
        draft.pages[0].children = [unionId, upperEllipse.id]
      },
      [unionId, upperEllipse.id],
    )
    const beforeMask = editor.authoredDocument

    await dispatchEditorCommand(editor, 'mask-selection')
    const afterMask = editor.authoredDocument
    expect(afterMask.pages[0].children).toHaveLength(1)
    expect(afterMask.nodes[afterMask.pages[0].children[0]].children).toEqual([unionId, upperEllipse.id])
    expect(afterMask.nodes[unionId]).toMatchObject({
      booleanOperation: 'union',
      mask: true,
      maskType: 'alpha',
      maskChain: 'start',
    })
    expect(afterMask.nodes[upperEllipse.id].mask).toBe(false)

    const direct = renderRgba(afterMask, false)
    const tiled = renderRgba(afterMask, true)
    expect(Buffer.compare(direct, tiled)).toBe(0)
    // Lower union acts as invisible alpha stencil; upper #D9D9D9 ellipse paints in the overlap.
    expect(pixelAt(direct, 90, 70)).toEqual([217, 217, 217, 255])
    expect(pixelAt(direct, 35, 35)).toEqual([0, 0, 0, 0])
    expect(pixelAt(direct, 130, 40)).toEqual([0, 0, 0, 0])

    const reopened = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(afterMask)))) as DesignDocument
    expect(Buffer.compare(renderRgba(reopened), direct)).toBe(0)

    editor.undo()
    expect(editor.authoredDocument).toEqual(beforeMask)
    expect(pixelAt(renderRgba(editor.authoredDocument), 35, 35)).toEqual([232, 93, 76, 255])
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})
