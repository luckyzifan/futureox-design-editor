// @vitest-environment jsdom
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { export_sketch_json, import_sketch_json, forma_encode_json, forma_decode_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke, validateDocument, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { preciseHit } from './geometry'

function pixels(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 64, height: 64,
      transparent: true, rasterProfile: 'analytic', view: { x: 0, y: 0, zoom: 1 } }))
  } finally { engine.free() }
}

test('Sketch Inspector edits each border independently, preserves history and switches layouts without a document edit', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Borders')
  const a = node('rectangle', 4, 4, 48, 48), b = node('frame', 64, 4, 48, 48)
  for (const n of [a, b]) {
    n.fills = []
    n.strokes = [stroke('#ff0000', 2), stroke('#0000ff', 4)].map(s => ({ ...s, align: 'inside' }))
    doc.nodes[n.id] = n
    doc.pages[0].children.push(n.id)
  }
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const select = (row: number) => host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="Border ${row} sides"]`)
  const sideValue = (row: number) => select(row)?.querySelector('.app-select-label')?.textContent
  const set = async (row: number, side: string) => {
    const field = select(row)!
    expect(host.querySelector(`select[aria-label="Border ${row} sides"]`)).toBeNull()
    await act(async () => { field.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Border ${row} sides"] [role="option"][data-value="${side}"]`)!.click()
    })
  }
  const layers = () => editor.authoredDocument.nodes
  try {
    editor.select([a.id])
    await act(async () => root.render(<PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>))
    await set(1, 'bottom')
    await set(2, 'right')
    expect(editor.authoredDocument.schemaVersion).toBe(38)
    expect(layers()[a.id].strokeWeights).toBeUndefined()
    expect(layers()[a.id].strokes.map(s => s.sideWeights)).toEqual([[0, 0, 2, 0], [0, 4, 0, 0]])
    expect(preciseHit(layers()[a.id], { x: 20, y: 1 }, 0)).toBe(false)
    expect(preciseHit(layers()[a.id], { x: 46, y: 20 }, 0)).toBe(true)
    const version = editor.state.version
    await act(async () => interfacePreference.set({ uiMode: 'figma' }))
    expect(select(1)).toBeNull()
    await act(async () => interfacePreference.set({ uiMode: 'sketch' }))
    expect(sideValue(1)).toBe('Bottom')
    expect(sideValue(2)).toBe('Right')
    expect(editor.state.version).toBe(version)
    await set(2, 'custom')
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Top stroke weight"]')!
    await act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '6')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(layers()[a.id].strokes[1].sideWeights).toEqual([6, 4, 0, 0])
    await act(async () => editor.undo())
    expect(layers()[a.id].strokes[1].sideWeights).toEqual([0, 4, 0, 0])
    await act(async () => editor.redo())
    const authored = editor.authoredDocument
    const fd = forma_decode_json(forma_encode_json(JSON.stringify(authored)))
    const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(fd))).document as DesignDocument
    expect(reopened.nodes[a.id].strokes[1].sideWeights).toEqual([6, 4, 0, 0])
    expect(pixels(reopened)).toEqual(pixels(authored))
    expect(() => validateDocument({ ...authored, schemaVersion: 37 })).toThrow()
    await act(async () => editor.select([a.id, b.id]))
    await set(2, 'left')
    expect(layers()[a.id].strokes[1].sideWeights).toEqual([0, 0, 0, 6])
    expect(layers()[b.id].strokes[1].sideWeights).toEqual([0, 0, 0, 4])
    expect(layers()[a.id].strokes[0].sideWeights).toEqual([0, 0, 2, 0])
    expect(layers()[b.id].strokes[0].sideWeights).toBeUndefined()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
    interfacePreference.reset()
    vi.unstubAllGlobals()
  }
})

test('Sketch corner picker renders each shape, survives native re-open and targets the focused individual corner', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Corners')
  const a = node('rectangle', 8, 8, 48, 48)
  a.radii = [16, 16, 16, 16]
  a.strokes = []
  doc.nodes[a.id] = a
  doc.pages[0].children.push(a.id)
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const control = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!
  const shape = () => editor.authoredDocument.nodes[a.id]
  const set = async (name: string) => {
    expect(host.querySelector('select[aria-label="Corner style"]')).toBeNull()
    const trigger = control('Corner style') as HTMLButtonElement
    expect(trigger.getAttribute('role')).toBe('combobox')
    await act(async () => { trigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Corner style"] [role="option"][data-value="${name}"]`)!.click()
    })
  }
  try {
    editor.select([a.id])
    await act(async () => root.render(<PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>))
    for (const [style, alpha] of [
      ['angled', [0, 255, 255]],
      ['inside-square', [0, 0, 0]],
      ['inside-arc', [0, 0, 255]],
      ['rounded', [255, 255, 255]],
    ] as const) {
      await set(style)
      const authored = editor.authoredDocument
      expect(shape().cornerStyle).toBe(style === 'rounded' ? undefined : style)
      const actual = pixels(authored)
      expect([6, 9, 12].map(i => actual[((8 + i) * 64 + i + 8) * 4 + 3])).toEqual(alpha)
      const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(authored)))).document
      const reopenedPixels = pixels(reopened)
      expect([6, 9, 12].map(i => reopenedPixels[((8 + i) * 64 + i + 8) * 4 + 3])).toEqual(alpha)
      if (style === 'rounded') {
        delete reopened.designSystem?.sketchContainers?.nodeMetadata?.[a.id]?.bindings?.sketchSourceRoundedFill
      }
      expect(pixels(reopened)).toEqual(actual)
    }
    await set('smooth')
    await act(async () => control('Corner settings').click())
    expect(control('Smoothing')).toBeTruthy()
    await set('inside-square')
    expect(control('Smoothing')).toBeNull()
    await act(async () => control('Independent corners').click())
    await act(async () => {
      control('Top left').focus()
      control('Toggle maximum corner radius').click()
    })
    expect(shape().radii).toEqual([1e7, 16, 16, 16])
    await act(async () => editor.undo())
    expect(shape().radii).toEqual([16, 16, 16, 16])
    const version = editor.state.version
    await act(async () => interfacePreference.set({ uiMode: 'figma' }))
    expect(control('Corner style')).toBeNull()
    expect(editor.state.version).toBe(version)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
    interfacePreference.reset()
    vi.unstubAllGlobals()
  }
})

test('Auto corners follow a container edit and child placement, and typing a radius exits Auto', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Auto')
  const parent = node('frame', 8, 8, 48, 48)
  const child = node('rectangle', 4, 4, 40, 40)
  parent.radii = [16, 16, 16, 16]
  parent.children = [child.id]
  doc.nodes = { [parent.id]: parent, [child.id]: child }
  doc.pages[0].children = [parent.id]
  const editor = new Editor(doc)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const childNow = () => editor.state.doc.nodes[child.id]
  try {
    editor.select([child.id])
    await act(async () => root.render(<PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>))
    expect(host.querySelector('select[aria-label="Corner style"]')).toBeNull()
    const style = host.querySelector<HTMLButtonElement>('[aria-label="Corner style"]')!
    expect(style.getAttribute('role')).toBe('combobox')
    await act(async () => { style.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Corner style"] [role="option"][data-value="auto"]')!.click()
    })
    expect(editor.authoredDocument.schemaVersion).toBe(38)
    expect(childNow().autoCorners).toBe(true)
    expect(childNow().radii).toEqual([12, 12, 12, 12])
    await act(async () => editor.update([parent.id], { radii: [16, 20, 10, 0], cornerStyle: 'angled' }, 'Parent corner'))
    expect(childNow().radii).toEqual([16, 16, 16, 16])
    expect(childNow().cornerStyle).toBe('angled')
    await act(async () => editor.update([child.id], { transform: [1, 0, 0, 1, 2, 4] }, 'Move'))
    expect(childNow().radii).toEqual([18, 18, 18, 18])
    const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(editor.authoredDocument)))).document
    expect(reopened.nodes[child.id].autoCorners).toBe(true)
    expect(reopened.nodes[child.id].cornerStyle).toBe('angled')
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Corner radius"]')!
    expect(field.placeholder).toBe('18')
    await act(async () => {
      field.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '7')
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(childNow().autoCorners).toBeFalsy()
    expect(childNow().radii).toEqual([7, 7, 7, 7])
    await act(async () => editor.undo())
    expect(childNow().autoCorners).toBe(true)
    expect(childNow().radii).toEqual([18, 18, 18, 18])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
    interfacePreference.reset()
    vi.unstubAllGlobals()
  }
})

test('one-corner editing preserves the other three shapes, native point order, and undo history', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Point corners')
  const a = node('rectangle', 8, 8, 48, 48)
  a.radii = [16, 16, 16, 16]
  a.strokes = []
  doc.nodes[a.id] = a
  doc.pages[0].children = [a.id]
  const editor = new Editor(doc), host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const control = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!
  const shape = () => editor.authoredDocument.nodes[a.id]
  try {
    editor.select([a.id])
    await act(async () => root.render(<PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>))
    await act(async () => control('Independent corners').click())
    const input = control('Top left')
    await act(async () => {
      input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await act(async () => document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="Inside Square"]')!.click())
    expect(shape().cornerStyles).toEqual(['inside-square', null, null, null])
    expect(shape().radii).toEqual([16, 16, 16, 16])
    const bytes = export_sketch_json(JSON.stringify(editor.authoredDocument))
    const reopened = parseDocumentJson(import_sketch_json(bytes)).document
    expect(reopened.nodes[a.id].cornerStyles).toEqual(shape().cornerStyles)
    expect(pixels(reopened)).toEqual(pixels(editor.authoredDocument))
    await act(async () => editor.undo())
    expect(shape().cornerStyles).toBeUndefined()
    await act(async () => editor.redo())
    expect(shape().cornerStyles?.[0]).toBe('inside-square')
    await act(async () => interfacePreference.set({ uiMode: 'figma' }))
    expect(control('Corner style')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
    interfacePreference.reset()
    vi.unstubAllGlobals()
  }
})
