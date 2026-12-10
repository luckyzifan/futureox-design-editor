import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, uid } from './model'
import { allParents, worldMatrix } from './geometry'
import { emptySystem } from './design-system'
import { imageData } from './image-import'
import { import_pdf_report_json, VectorEngine } from './generated/design-kernel/design_kernel'

function twoPageMultiParentDoc() {
  const doc = blank('Cross-page paste test')
  const page1 = doc.pages[0]
  const page2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#f5f5f5' }
  doc.pages.push(page2)

  const frameA = node('frame', 20, 30, 200, 150)
  frameA.name = 'Frame A'
  const frameB = node('frame', 300, 30, 200, 150)
  frameB.name = 'Frame B'
  const childA = node('rectangle', 10, 15, 40, 30)
  childA.name = 'Child A'
  const childB = node('ellipse', 25, 35, 50, 50)
  childB.name = 'Child B'

  frameA.children = [childA.id]
  frameB.children = [childB.id]
  for (const n of [frameA, frameB, childA, childB]) doc.nodes[n.id] = n
  page1.children = [frameA.id, frameB.id]
  return { doc, page1, page2, frameA, frameB, childA, childB }
}

test('#2319: cross-page copy/paste of multi-parent selection lands on Page 2 via pasteToSelection() and paste(true)', () => {
  const { doc, page1, page2, frameA, frameB, childA, childB } = twoPageMultiParentDoc()
  const editor = new Editor(doc)
  try {
    editor.select([childA.id, childB.id])
    editor.copy()

    // Switch to Page 2 and run pasteToSelection()
    editor.set({ page: page2.id, selection: [] })
    expect(editor.state.page).toBe(page2.id)
    editor.pasteToSelection()

    const after1 = editor.state.doc
    const p1FrameA = after1.nodes[frameA.id]
    const p1FrameB = after1.nodes[frameB.id]
    const p2After1 = after1.pages.find(p => p.id === page2.id)!

    // Source frames on Page 1 must NOT be polluted.
    expect(p1FrameA.children).toEqual([childA.id])
    expect(p1FrameB.children).toEqual([childB.id])
    // Pasted nodes MUST land on Page 2 and be selected on Page 2.
    expect(p2After1.children).toHaveLength(2)
    expect(editor.state.selection).toEqual(p2After1.children)
    const parents1 = allParents(after1)
    for (const id of editor.state.selection) expect(parents1.get(id)).toBe(page2.id)

    // Paste-in-place (paste(true)) on Page 2 must ALSO land on Page 2!
    editor.select([])
    editor.paste(true)
    const after2 = editor.state.doc
    const p2After2 = after2.pages.find(p => p.id === page2.id)!
    expect(after2.nodes[frameA.id].children).toEqual([childA.id])
    expect(after2.nodes[frameB.id].children).toEqual([childB.id])
    expect(p2After2.children).toHaveLength(4)
    expect(editor.state.selection).toEqual(p2After2.children.slice(2))

    // Undo cleanly removes second paste without affecting Page 1.
    editor.undo()
    expect(editor.state.doc.pages.find(p => p.id === page2.id)!.children).toHaveLength(2)
    expect(editor.state.doc.nodes[frameA.id].children).toEqual([childA.id])
  } finally {
    editor.dispose()
  }
})

test('#2319: same-page multi-parent paste still stays under each source parent on Page 1', () => {
  const { doc, frameA, frameB, childA, childB } = twoPageMultiParentDoc()
  const editor = new Editor(doc)
  try {
    editor.select([childA.id, childB.id])
    editor.copy()
    editor.select([])
    editor.pasteToSelection()

    expect(editor.state.doc.nodes[frameA.id].children).toHaveLength(2)
    expect(editor.state.doc.nodes[frameB.id].children).toHaveLength(2)
    const parents = allParents(editor.state.doc)
    expect(editor.state.selection).toHaveLength(2)
    expect(parents.get(editor.state.selection[0])).toBe(frameA.id)
    expect(parents.get(editor.state.selection[1])).toBe(frameB.id)
  } finally {
    editor.dispose()
  }
})

test('#2319: cross-page copy/paste preserves component instances, mask chains, and variable modes on target page', () => {
  const doc = blank('Cross-page semantics')
  doc.schemaVersion = 6
  const page1 = doc.pages[0]
  const page2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#ffffff' }
  doc.pages.push(page2)

  const sys = emptySystem()
  const collectionId = uid()
  const darkModeId = uid()
  sys.collections[collectionId] = { name: 'Theme', modes: ['light', darkModeId], defaultMode: 'light' }
  doc.designSystem = sys

  const comp = node('frame', 0, 0, 80, 40)
  comp.name = 'Button'
  comp.component = { variants: {}, properties: {} }
  const label = node('rectangle', 5, 5, 30, 10)
  comp.children = [label.id]

  const maskGroup = node('group', 120, 0, 80, 80)
  const maskShape = node('ellipse', 0, 0, 80, 80)
  maskShape.mask = true
  maskShape.maskType = 'alpha'
  const maskedRect = node('rectangle', 0, 0, 80, 80)
  maskGroup.children = [maskShape.id, maskedRect.id]
  maskGroup.variableModes = { [collectionId]: darkModeId }

  for (const n of [comp, label, maskGroup, maskShape, maskedRect]) doc.nodes[n.id] = n
  page1.children = [comp.id, maskGroup.id]

  const editor = new Editor(doc)
  try {
    // Create an instance on Page 1, then copy instance + mask group across to Page 2.
    const instId = editor.insertComponent(comp.id, { x: 0, y: 100 })!
    expect(instId).toBeTruthy()
    editor.select([instId, maskGroup.id])
    editor.copy()
    editor.set({ page: page2.id, selection: [] })
    editor.pasteToSelection()

    const p2 = editor.state.doc.pages.find(p => p.id === page2.id)!
    expect(p2.children).toHaveLength(2)
    const pastedNodes = p2.children.map(id => editor.state.doc.nodes[id])
    expect(pastedNodes.some(n => n.instance?.componentId === comp.id)).toBe(true)
    const pastedMaskGroup = pastedNodes.find(n => n.kind === 'group')!
    expect(pastedMaskGroup.variableModes).toEqual({ [collectionId]: darkModeId })
    expect(editor.state.doc.nodes[pastedMaskGroup.children[0]].mask).toBe(true)
  } finally {
    editor.dispose()
  }
})

test('#2319: reparentMany blocks reparenting into component instances and preserves AutoLayout reflow + undo', () => {
  const doc = blank('Reparent hierarchy')
  const comp = node('frame', 0, 0, 100, 100)
  comp.component = { variants: {}, properties: {} }
  const innerFrame = node('frame', 10, 10, 80, 80)
  comp.children = [innerFrame.id]

  const loose = node('rectangle', 200, 20, 40, 40)
  const stack = node('frame', 200, 100, 200, 100)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
  const item1 = node('rectangle', 0, 0, 40, 40)
  item1.sizing = defaultSizing()
  stack.children = [item1.id]

  for (const n of [comp, innerFrame, loose, stack, item1]) doc.nodes[n.id] = n
  doc.pages[0].children = [comp.id, loose.id, stack.id]

  const editor = new Editor(doc)
  try {
    const instId = editor.insertComponent(comp.id, { x: 0, y: 150 })!
    const instChildId = editor.state.doc.nodes[instId].children[0]
    const beforeDoc = editor.state.doc

    // Reparenting into an instance root or generated instance descendant MUST be rejected.
    editor.reparentMany([loose.id], instId)
    expect(editor.state.doc).toBe(beforeDoc)
    editor.reparentMany([loose.id], instChildId)
    expect(editor.state.doc).toBe(beforeDoc)
    // Reparenting a generated instanceOrigin child out of its instance MUST also be rejected.
    editor.reparentMany([instChildId], stack.id)
    expect(editor.state.doc).toBe(beforeDoc)

    // Reparenting into an AutoLayout frame reflows the new flow child cleanly and undoes atomically.
    editor.reparentMany([loose.id], stack.id)
    expect(editor.state.doc.nodes[stack.id].children).toEqual([item1.id, loose.id])
    const movedWorld = worldMatrix(editor.state.doc, loose.id)
    expect(movedWorld[4]).toBeGreaterThan(worldMatrix(editor.state.doc, item1.id)[4])
    editor.undo()
    expect(editor.state.doc.nodes[stack.id].children).toEqual([item1.id])
  } finally {
    editor.dispose()
  }
})

test('#2319: flattenSelection rejects cross-parent selections without mutating the document', async () => {
  const { doc, childA, childB } = twoPageMultiParentDoc()
  const editor = new Editor(doc)
  try {
    editor.select([childA.id, childB.id])
    const before = editor.state.doc
    await editor.flattenSelection()
    expect(editor.state.doc).toBe(before)
    expect(editor.state.message).toContain('同一容器')
  } finally {
    editor.dispose()
  }
})

test('#2319: .heic fails closed on import and PDF vector export -> import_pdf round-trips cleanly', async () => {
  const heicFile = new File([new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], 'photo.heic', {
    type: 'image/heic',
  })
  await expect(imageData(heicFile)).rejects.toThrow()

  // Closed-loop PDF export -> import_pdf_report_json round-trip.
  const doc = blank('PDF Roundtrip')
  const rect = node('rectangle', 10, 15, 60, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const engine = new VectorEngine()
  let pdfBytes: Uint8Array
  try {
    engine.load_document(JSON.stringify(doc))
    pdfBytes = engine.export_pdf_vector(JSON.stringify({
      pageId: doc.pages[0].id, width: 100, height: 80, view: { x: 0, y: 0, zoom: 1 },
    }))
  } finally {
    engine.free()
  }
  const report = JSON.parse(import_pdf_report_json(pdfBytes))
  expect(report.document.pages).toHaveLength(1)
  expect(Object.keys(report.document.nodes).length).toBeGreaterThan(0)
})
