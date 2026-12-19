import { parseDocumentJson } from './document-compact-json'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { export_sketch_json, forma_decode_json, forma_encode_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, uid, type DesignDocument } from './model'
import { applySketchSmartLayoutDirection } from './SketchSmartLayoutEditor'

function oracle() {
  const root = new URL('../../../testing/fixtures/', import.meta.url)
  const reference = new URL('sketch-official/reference-files/files/123/groups/', root)
  const document = JSON.parse(readFileSync(new URL('document.json', reference), 'utf8'))
  const path = document.pages[0]._ref + '.json'
  const page = JSON.parse(readFileSync(new URL(path, reference), 'utf8'))
  const bitmapFile = unzipSync(readFileSync(new URL('regression/canvas-spatial-blur.sketch', root)))
  const bitmapPage = Object.keys(bitmapFile).find(path => path.startsWith('pages/'))!
  const image = JSON.parse(strFromU8(bitmapFile[bitmapPage])).layers[0].layers[0]
  const group = page.layers[0].layers[0], label = group.layers[0]
  group.groupLayout = { _class: 'MSImmutableInferredGroupLayout', axis: 1, layoutAnchor: 0 }
  Object.assign(group.frame, { x: 0, y: 0, width: 160, height: 128 })
  Object.assign(image.frame, { x: 0, y: 0, width: 100, height: 80 })
  Object.assign(label.frame, { x: 0, y: 104, width: 160, height: 24 })
  if (image.style?.blur) image.style.blur.isEnabled = false
  group.layers = [image, label]
  page.layers = [group]
  const archive = zipSync({
    'meta.json': readFileSync(new URL('meta.json', reference)),
    'document.json': strToU8(JSON.stringify(document)),
    [path]: strToU8(JSON.stringify(page)),
    [image.image._ref]: bitmapFile[image.image._ref],
  })
  const doc = parseDocumentJson(import_sketch_json(archive)).document as DesignDocument
  doc.id = uid()
  return { doc, group: group.do_objectID as string, image: image.do_objectID as string, label: label.do_objectID as string }
}

const editors: Editor[] = []
const editing = (doc: DesignDocument) => { const editor = new Editor(doc); editors.push(editor); return editor }
const pause = async (editor: Editor) => {
  const command = resolveDesktopEditorCommand('sketch-toggle-smart-layout-pause')
  expect(command).toBe('sketch-toggle-smart-layout-pause')
  await dispatchEditorCommand(editor, command!)
}
const box = (editor: Editor, scene: ReturnType<typeof oracle>) => {
  const { nodes } = editor.state.doc
  return [nodes[scene.image].height, nodes[scene.label].transform[5], nodes[scene.group].height]
}
const resize = (editor: Editor, id: string, height: number) => editor.updateProperties([id], layer => { layer.height = height }, 'Resize hero')

beforeEach(() => applyInterfaceLayout('sketch'))
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

test('native Sketch 2025 pause keeps the caption still, resumes from the edited gap and round-trips', async () => {
  const scene = oracle(), a = editing(scene.doc), b = editing(oracle().doc)
  const before = a.authoredDocument
  await pause(a)
  expect(a.authoredDocument).toBe(before)
  expect(a.canUndo).toBe(false)
  expect(a.state.sketchSmartLayoutPaused).toBe(true)
  expect(b.state.sketchSmartLayoutPaused).toBeFalsy()
  resize(b, scene.image, 60)
  expect(box(b, scene)).toEqual([60, 84, 108])
  resize(a, scene.image, 60)
  expect(box(a, scene)).toEqual([60, 104, 128])
  a.undo(); expect(box(a, scene)).toEqual([80, 104, 128])
  a.redo(); expect(box(a, scene)).toEqual([60, 104, 128])
  expect(a.state.sketchSmartLayoutPaused).toBe(true)

  const saved = JSON.stringify(a.authoredDocument)
  const scratch = mkdtempSync(join(tmpdir(), 'sketch-pause-roundtrip-'))
  try {
    const fd = join(scratch, 'paused.fd'), archive = join(scratch, 'paused.sketch')
    writeFileSync(fd, forma_encode_json(saved))
    writeFileSync(archive, export_sketch_json(saved))
    const sketch = readFileSync(archive)
    const page = Object.entries(unzipSync(sketch)).find(([name]) => name.startsWith('pages/'))!
    expect(JSON.parse(strFromU8(page[1])).layers[0].groupLayout).toMatchObject({ axis: 1, layoutAnchor: 0 })
    for (const document of [parseDocumentJson(forma_decode_json(readFileSync(fd))), parseDocumentJson(import_sketch_json(sketch)).document]) {
      const reopened = editing(document)
      expect(reopened.state.sketchSmartLayoutPaused).toBeFalsy()
      expect(box(reopened, scene)).toEqual([60, 104, 128])
      resize(reopened, scene.image, 50)
      expect(box(reopened, scene)).toEqual([50, 94, 118])
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  const final = a.authoredDocument, version = a.state.version
  await pause(a)
  expect(a.authoredDocument).toBe(final); expect(a.state.version).toBe(version)
  resize(a, scene.image, 50)
  expect(box(a, scene)).toEqual([50, 94, 118])
  a.undo(); expect(box(a, scene)).toEqual([60, 104, 128])
})

test('cancelled and committed handle resizing use the paused geometry; open tabs keep separate state', async () => {
  const scene = oracle(), secondPage = blank().pages[0]
  scene.doc.pages.push(secondPage)
  const editor = editing(scene.doc), before = editor.authoredDocument
  await pause(editor)
  editor.switchPage(secondPage.id)
  expect(editor.state.sketchSmartLayoutPaused).toBe(true)
  editor.switchPage(scene.doc.pages[0].id)
  expect(editor.state.sketchSmartLayoutPaused).toBe(true)
  editor.begin('Resize')
  editor.preview({ [scene.image]: { height: 60 } })
  expect(box(editor, scene)).toEqual([60, 104, 128])
  editor.cancel()
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
  editor.begin('Resize')
  editor.preview({ [scene.image]: { height: 54 } })
  editor.preview({ [scene.image]: { height: 60 } })
  editor.commit()
  expect(box(editor, scene)).toEqual([60, 104, 128])
  const saved = editor.authoredDocument
  const other = blank('Second tab')
  editor.load(other, false, true)
  expect(editor.state.sketchSmartLayoutPaused).toBeFalsy()
  editor.load(saved, false, true)
  expect(editor.state.sketchSmartLayoutPaused).toBe(true)
  editor.load(other, false, true)
  editor.forgetSketchSmartLayoutPause(saved.id)
  editor.load(saved, false, true)
  expect(editor.state.sketchSmartLayoutPaused).toBeFalsy()
  resize(editor, scene.image, 50)
  expect(box(editor, scene)).toEqual([50, 94, 118])
})

test.each(['string', 'font', 'size', 'style', 'run'] as const)('a changed %s measures a new caption slot', change => {
  const scene = oracle()
  const font = new URL('../../../design-studio/crates/design-kernel/tests/fixtures/sketch-fonts/font-0.ttf', import.meta.url)
  scene.doc.fonts = { ...scene.doc.fonts, alternate: { family: 'Regression face', data: readFileSync(font).toString('base64'), index: 0 } }
  const editor = editing(scene.doc)
  editor.updateProperties([scene.label], caption => {
    const style = caption.textStyle ??= defaultTextStyle()
    if (change === 'string') caption.text += ' changed'
    if (change === 'font') {
      style.fontId = 'alternate'
      for (const run of caption.textRuns ?? []) if (run.fontId) run.fontId = 'alternate'
    }
    if (change === 'size') caption.fontSize += 12
    if (change === 'style') style.letterSpacing += 2
    if (change === 'run') caption.textRuns = [{ start: 0, end: caption.text!.length, fontSize: 40 }]
  }, 'Change caption')
  resize(editor, scene.image, 60)
  const extent = editor.state.doc.nodes[scene.label].height
  expect(extent).not.toBe(24)
  expect(box(editor, scene)).toEqual([60, 84, 84 + extent])
})

test('a nested modern Stack still hugs its contents while the outer Smart Layout is paused', async () => {
  const doc = blank(), outer = node('group', 0, 0, 160, 128)
  const stack = node('frame', 0, 0, 100, 80), item = node('rectangle', 0, 0, 100, 80)
  const caption = node('rectangle', 0, 104, 160, 24)
  stack.layout = { ...defaultLayout(), mode: 'vertical', padding: [0, 0, 0, 0] }
  stack.sizing = { ...defaultSizing(), height: 'hug' }
  outer.children = [stack.id, caption.id]
  stack.children = [item.id]; doc.pages[0].children = [outer.id]
  for (const n of [outer, stack, item, caption]) doc.nodes[n.id] = n
  applySketchSmartLayoutDirection(doc, outer, 'ttb')
  const editor = editing(doc), control = editing(doc)
  const positions = (e: Editor) => [e.state.doc.nodes[stack.id].height, e.state.doc.nodes[caption.id].transform[5], e.state.doc.nodes[outer.id].height]
  expect(positions(editor)).toEqual([80, 104, 128])
  resize(control, item.id, 60)
  expect(positions(control)).toEqual([60, 84, 108])
  await pause(editor)
  resize(editor, item.id, 60)
  expect(positions(editor)).toEqual([60, 104, 128])
  await pause(editor)
  resize(editor, item.id, 50)
  expect(positions(editor)).toEqual([50, 94, 118])
})


test.each(['different extent', 'unknown format'] as const)('a %s cannot supply a native text slot', mismatch => {
  const scene = oracle()
  const sources = scene.doc.designSystem!.sketchContainers!.textSourceLayouts as Record<string, { height: number; format?: string }>
  if (mismatch === 'different extent') sources[scene.label].height = 99
  else sources[scene.label].format = 'another-format'
  const editor = editing(scene.doc)
  resize(editor, scene.image, 60)
  const measured = editor.state.doc.nodes[scene.label].height
  expect(measured).not.toBe(24)
  expect(box(editor, scene)).toEqual([60, 84, 84 + measured])
})

const sketchtool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
test.skipIf(!existsSync(sketchtool))('desktop Sketch reopens the paused edit with the original text slot and saved gap', async () => {
  const scene = oracle(), editor = editing(scene.doc)
  await pause(editor)
  resize(editor, scene.image, 60)
  const scratch = mkdtempSync(join(tmpdir(), 'sketch-pause-native-'))
  try {
    const encoded = join(scratch, 'paused.sketch'), reopened = join(scratch, 'native.sketch')
    writeFileSync(encoded, export_sketch_json(JSON.stringify(editor.authoredDocument)))
    execFileSync(sketchtool, ['migrate', encoded, '--output=' + reopened], { timeout: 60000 })
    const entries = unzipSync(readFileSync(reopened))
    const document = JSON.parse(strFromU8(entries['document.json']))
    const page = JSON.parse(strFromU8(entries[document.pages[0]._ref + '.json']))
    const group = page.layers[0]
    expect(group.groupLayout).toMatchObject({ _class: 'MSImmutableInferredGroupLayout', axis: 1, layoutAnchor: 0 })
    expect(group.frame.height).toBe(128)
    expect(group.layers.map((n: { frame: { y: number; height: number } }) => [n.frame.y, n.frame.height]))
      .toEqual([[0, 60], [104, 24]])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
