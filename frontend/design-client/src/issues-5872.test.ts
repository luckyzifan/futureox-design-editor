import { expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { export_sketch_report_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { inferPins } from './layout-constraints'
import { blank, node } from './model'

test('#5872 centered Auto-Pin is fixed/unpinned scale rather than proportional center mapping', () => {
  const parent = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 130, 85, 40, 30)
  const pins = inferPins(parent, { x: 0, y: 0, width: 300, height: 200 }, { x: 130, y: 85, width: 40, height: 30 })
  expect(pins).toMatchObject({ horizontal: 'scale', vertical: 'scale', referenceWidth: 300, referenceHeight: 200 })
  // Non-centered axes still pin to their authored edges.
  const corner = inferPins(parent, { x: 0, y: 0, width: 300, height: 200 }, { x: 246, y: 137, width: 40, height: 30 })
  expect(corner).toMatchObject({ horizontal: 'end', vertical: 'end' })
  expect(child.width).toBe(40)
})

test('#5872 centered Auto-Pin exports fixed-size unpinned Sketch constraints (45), not proportional scale (63)', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Auto-Pin centered export')
  doc.schemaVersion = 31
  const frame = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 130, 85, 40, 30)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.select([child.id])
    await dispatchEditorCommand(editor, 'auto-pin-selection')
    const pinned = editor.state.doc.nodes[child.id]
    expect(pinned.constraints).toMatchObject({ horizontal: 'scale', vertical: 'scale' })
    expect(pinned.bindings).toMatchObject({ sketchFixedUnpinnedAxes: '[true,true]' })

    const [bytes, notes] = export_sketch_report_json(JSON.stringify(editor.state.doc)) as [Uint8Array, string[]]
    expect(notes).not.toContain('constraint-center->scale')
    const zip = unzipSync(bytes)
    const pageName = Object.keys(zip).find(name => name.startsWith('pages/') && name.endsWith('.json'))!
    const page = JSON.parse(strFromU8(zip[pageName]))
    const exportedChild = page.layers[0].layers[0]
    expect(exportedChild.resizingConstraint).toBe(45)
    expect(exportedChild.horizontalPins).toBe(0)
    expect(exportedChild.verticalPins).toBe(0)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})
