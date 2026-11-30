import { expect, test, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { isEmbeddedRasterUri } from './embedded-raster'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, node, paint } from './model'

/** Same CPU worker stand-in the export tests use. Production still constructs Worker. */
class CpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  private engine = new VectorEngine()
  terminated = false
  postMessage(request: { id?: number; document?: string; options?: { pageId?: string; exportRegion?: object; rasterProfile?: unknown; colorOutput?: unknown } }) {
    const options = request.options
    if (!options?.exportRegion || request.id === undefined) return
    const id = request.id
    queueMicrotask(() => {
      if (this.terminated) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const bytes = this.engine.render_region_png(JSON.stringify({
          pageId: options.pageId,
          ...options.exportRegion,
          rasterProfile: options.rasterProfile,
          colorOutput: options.colorOutput,
        }))
        this.onmessage?.({ data: { id, buffer: bytes.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

test('Sketch Flatten Selection to Bitmap replaces the selection with one image and undoes once', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('bitmap flatten')
  const back = node('rectangle', 8, 8, 30, 18)
  const middle = node('rectangle', 0, 0, 56, 40)
  const front = node('rectangle', 26, 8, 24, 18)
  back.name = 'A'
  middle.name = 'B'
  front.name = 'C'
  back.fills = [paint('#ff0000')]
  middle.fills = [paint('#0000ff')]
  front.fills = [paint('#00ff00')]
  doc.nodes[back.id] = back
  doc.nodes[middle.id] = middle
  doc.nodes[front.id] = front
  doc.pages[0].children = [back.id, middle.id, front.id]
  const editor = new Editor(doc)
  vi.stubGlobal('Worker', CpuWorker)
  try {
    editor.select([front.id, back.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'flatten')
    const bitmap = editor.state.selection[0]
    const layer = editor.state.doc.nodes[bitmap]
    expect(layer).toMatchObject({ kind: 'rectangle', name: 'C' })
    expect(layer.fills).toHaveLength(1)
    expect(layer.fills[0].kind).toBe('image')
    expect(layer.fills[0].fit).toBe('stretch')
    expect(isEmbeddedRasterUri(layer.fills[0].image ?? '')).toBe(true)
    expect(editor.state.doc.nodes[back.id]).toBeUndefined()
    expect(editor.state.doc.nodes[front.id]).toBeUndefined()
    expect(editor.state.doc.nodes[middle.id]?.name).toBe('B')
    expect(editor.state.doc.pages[0].children).toEqual([middle.id, bitmap])
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    const reopenedId = editor.state.selection[0]
    expect(editor.state.doc.nodes[reopenedId].fills[0].kind).toBe('image')
    const reopened = new Editor(JSON.parse(JSON.stringify(editor.state.doc)))
    expect(reopened.state.doc.nodes[reopenedId].fills[0]).toMatchObject({ kind: 'image', fit: 'stretch' })
    expect(isEmbeddedRasterUri(reopened.state.doc.nodes[reopenedId].fills[0].image ?? '')).toBe(true)
    reopened.dispose()
    expect(editor.state.busy).toBe(false)
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
    vi.unstubAllGlobals()
  }
}, 120_000)

test('Sketch bitmap flatten refuses a component source and does not write history', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('component flatten')
  const source = node('frame', 0, 0, 40, 20)
  source.component = { variants: {}, properties: {} }
  doc.nodes[source.id] = source
  doc.pages[0].children = [source.id]
  const editor = new Editor(doc)
  try {
    editor.select([source.id])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'flatten')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    expect(editor.state.message).toContain('组件源')
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})
