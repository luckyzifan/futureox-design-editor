import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { appendDroppedFiles } from './append-drop-files'
import { appendImageFiles } from './append-image-files'
import { Editor } from './engine'
import { imageData } from './image-import'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'

// Node's test realm has File/Blob but not FileReader. This transport writes the
// real bytes into a data URL; dimensions and admission still come from WASM.
vi.stubGlobal('FileReader', class {
  result: string | null = null
  error: Error | null = null
  onload: null | (() => void) = null
  onerror: null | (() => void) = null
  onabort: null | (() => void) = null
  readAsDataURL(file: Blob) {
    file.arrayBuffer().then(buffer => {
      const type = file.type || 'application/octet-stream'
      this.result = `data:${type};base64,${Buffer.from(buffer).toString('base64')}`
      this.onload?.()
    }, error => {
      this.error = error instanceof Error ? error : new Error(String(error))
      this.onerror?.()
    })
  }
})
vi.stubGlobal('Image', class {
  src = ''
  naturalWidth = 24
  naturalHeight = 18
  async decode() {}
})

const animatedBytes = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/design/io/animated-24x18.webp', import.meta.url)))
const staticBytes = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/design/io/static-red-24x18.webp', import.meta.url)))
const losslessBytes = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/design/io/lossless.webp', import.meta.url)))
const anchor = { x: 12, y: 9 }

function dataUrl(mime: string, bytes: Uint8Array) {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

function webpFile(bytes: Uint8Array<ArrayBuffer>, name: string, type = 'image/webp') {
  return new File([bytes], name, { type })
}

function renderDocument(doc: DesignDocument): Uint8Array {
  const admitted = validateDocument(doc)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(admitted))
    return engine.render_rgba(JSON.stringify({
      pageId: admitted.pages[0].id, width: 24, height: 18,
      view: { x: 0, y: 0, zoom: 1 },
      transparent: true, grid: false, rasterProfile: 'analytic',
    }))
  } finally { engine.free() }
}

test('animated WebP import reports first-frame only, preserves exact bytes and draws first-frame pixels', async () => {
  const animatedFile = webpFile(animatedBytes, 'animated.webp')
  const staticFile = webpFile(staticBytes, 'same-first-frame.webp')
  const animatedImage = await imageData(animatedFile)
  const staticImage = await imageData(staticFile)
  expect(animatedImage).toMatchObject({
    width: 24, height: 18, animation: 'first-frame',
    data: dataUrl('image/webp', animatedBytes),
  })
  expect(staticImage).toEqual({ data: dataUrl('image/webp', staticBytes), width: 24, height: 18 })
  expect(staticImage.animation).toBeUndefined()
  expect((await imageData(webpFile(losslessBytes, 'lossless.webp'))).animation).toBeUndefined()

  const editor = new Editor(blank('animated webp import'))
  try {
    const result = await appendImageFiles(editor, [animatedFile], anchor)
    expect(result).toEqual({ count: 1, status: 'committed' })
    expect(editor.state.message).toContain('已导入 1 张图片。')
    expect(editor.state.message).toContain('动画 WebP 只导入并绘制首帧')
    expect(editor.state.message).toContain('后续帧不参与画布')
    const nodes = editor.state.doc.pages[0].children.map(id => editor.state.doc.nodes[id])
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ width: 24, height: 18 })
    expect(nodes[0].fills[0].image).toBe(dataUrl('image/webp', animatedBytes))
    const rgba = renderDocument(editor.state.doc)
    expect(Array.from(rgba.slice(0, 4))).toEqual([213, 37, 70, 255])
    expect(Array.from(rgba.slice(-4))).toEqual([213, 37, 70, 255])
    expect(rgba).toEqual(renderDocument(staticDocumentFrom(staticImage.data)))
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc.pages[0].children).toEqual([])
  } finally { editor.dispose() }
})

test('animated WebP dropped onto the canvas reports first-frame only; static WebP has no spurious warning', async () => {
  const animatedEditor = new Editor(blank('animated webp drop'))
  const staticEditor = new Editor(blank('static webp drop'))
  try {
    const animatedResult = await appendDroppedFiles(
      animatedEditor, [webpFile(animatedBytes, 'animated.webp', '')], { x: 0, y: 0 })
    expect(animatedResult).toEqual({ count: 1, status: 'committed' })
    expect(animatedEditor.state.message).toContain('已导入 1 个图层。')
    expect(animatedEditor.state.message).toContain('动画 WebP 只导入并绘制首帧')
    expect(animatedEditor.state.message).toContain('后续帧不参与画布')
    const dropped = Object.values(animatedEditor.state.doc.nodes)[0]
    expect(dropped.fills[0].image).toBe(dataUrl('image/webp', animatedBytes))
    expect(Array.from(renderDocument(animatedEditor.state.doc).slice(0, 4))).toEqual([213, 37, 70, 255])

    const staticResult = await appendDroppedFiles(
      staticEditor, [webpFile(staticBytes, 'static.webp')], { x: 0, y: 0 })
    expect(staticResult).toEqual({ count: 1, status: 'committed' })
    expect(staticEditor.state.message).toBe('已导入 1 个图层')
    expect(staticEditor.state.message).not.toContain('动画')
    expect(staticEditor.state.message).not.toContain('首帧')
  } finally {
    animatedEditor.dispose()
    staticEditor.dispose()
  }
})

test('negative control: static WebP through appendImageFiles keeps the plain completion message', async () => {
  const editor = new Editor(blank('static webp import'))
  try {
    const result = await appendImageFiles(editor, [webpFile(staticBytes, 'static.webp')], anchor)
    expect(result).toEqual({ count: 1, status: 'committed' })
    expect(editor.state.message).toBe('已导入 1 张图片')
    expect(editor.state.message).not.toContain('动画')
    expect(editor.state.message).not.toContain('首帧')
  } finally { editor.dispose() }
})

function staticDocumentFrom(uri: string): DesignDocument {
  const doc = blank('static reference')
  doc.schemaVersion = 13
  const shape = node('rectangle', 0, 0, 24, 18)
  shape.name = '图片'
  shape.fills = [{ ...paint('#ffffff'), kind: 'image', image: uri, fit: 'cover' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return doc
}
