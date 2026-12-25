// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import {
  applySketchDataMenu,
  insertSketchData,
  listSketchDatasets,
  parseJsonDataset,
  populateSketchDataOverride,
  registerSketchDataset,
} from './sketch-data'
import { SketchDataDialog } from './SketchDataDialog'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultColorControls,
  defaultTextStyle,
  effect,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type Paint,
} from './model'
import { decodeEmbeddedRasterRgba, encodePngDataUri } from './png-rgba'
import {
  applyImageToDropTarget,
  commandImageDropTarget,
  resolveImageDropTarget,
} from './image-drop-target'
import { arrangeDroppedImages } from './drop-image-layout'
import { appendDroppedFiles } from './append-drop-files'
import { canRemoveImageBackground, runHostBackgroundRemoval } from './sketch-image-commands'
import { sketchTextFeaturesForMenu } from './sketch-text-features'
import { trySwitchTextEdit } from './canvas-text-click'
import { CanvasTextEditor } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'

function png(width: number, height: number, rgba: [number, number, number, number] = [20, 120, 220, 255]) {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4)
  return encodePngDataUri(width, height, data)
}
function imageFill(image: string): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit: 'cover' }
}
function mount(element: ReactElement) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  return { host, root }
}

let mounted: { host: HTMLDivElement; root: Root } | null = null
let editor: Editor | null = null
afterEach(() => {
  if (mounted) { act(() => mounted!.root.unmount()); mounted.host.remove(); mounted = null }
  editor?.dispose(); editor = null
  document.body.replaceChildren()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('Sketch built-in Tile Patterns exists offline with valid PNGs and inserts image/data groups', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('data')
  doc.schemaVersion = 38
  editor = new Editor(doc)
  const datasets = listSketchDatasets(editor.state.doc, 'en')
  const tiles = datasets.find(dataset => dataset.id === 'builtin-tile-patterns')!
  expect(tiles).toMatchObject({ name: 'Tile Patterns', kind: 'images' })
  expect(tiles.items.length).toBeGreaterThanOrEqual(4)
  for (const item of tiles.items) expect(await decodeEmbeddedRasterRgba(item)).toMatchObject({ width: 64, height: 64 })
  const insertedImage = insertSketchData(editor, { datasetId: tiles.id, locale: 'en' })
  expect(insertedImage.inserted).toBe(1)
  expect(editor.state.doc.nodes[insertedImage.ids[0]].fills[0].kind).toBe('image')
  const insertedText = applySketchDataMenu(editor, 'builtin-names', { locale: 'en', insertOnly: true })
  expect(insertedText.mode).toBe('inserted')
  if (insertedText.mode === 'inserted') {
    const textNode = editor.state.doc.nodes[insertedText.ids[0]]
    expect(textNode.kind).toBe('text')
    expect(textNode.text).toBe('Alex Morgan')
    expect(textNode.sketchData?.datasetId).toBe('builtin-names')
  }
  const json = parseJsonDataset('People', JSON.stringify([{ name: 'Ada', avatar: png(2, 2) }]))
  const registered = registerSketchDataset(editor, json)
  const group = insertSketchData(editor, { datasetId: registered.id, locale: 'en' })
  const groupNode = editor.state.doc.nodes[group.ids[0]]
  expect(groupNode.kind).toBe('group')
  expect(groupNode.children).toHaveLength(2)
  expect(groupNode.sketchData?.datasetId).toBe(registered.id)
  expect(validateDocument(editor.authoredDocument)).toBeTruthy()
})

test('SketchDataDialog inserts a new layer when canvas selection is empty', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('dialog empty')
  doc.schemaVersion = 38
  editor = new Editor(doc)
  mounted = mount(<SketchDataDialog editor={editor} onClose={() => {}} />)
  const apply = document.body.querySelector<HTMLButtonElement>('[data-testid="sketch-data-apply"]')
  expect(apply?.disabled).toBe(false)
  await act(async () => { apply?.click() })
  expect(editor.state.doc.pages[0].children).toHaveLength(1)
  const inserted = editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]
  expect(inserted.kind).toBe('text')
  expect(inserted.sketchData?.datasetId).toBe('builtin-names')
})

test('override data helper populates text and image overrides', () => {
  const doc = blank('override data')
  doc.schemaVersion = 38
  const master = node('frame', 0, 0, 200, 120)
  master.component = { variants: {}, properties: {} }
  const title = node('text', 10, 10, 120, 24)
  title.name = 'name'
  title.text = 'Title'
  const avatar = node('rectangle', 140, 10, 40, 40)
  avatar.name = 'avatar'
  avatar.fills = [imageFill(png(2, 2))]
  master.children = [title.id, avatar.id]
  doc.nodes[master.id] = master
  doc.nodes[title.id] = title
  doc.nodes[avatar.id] = avatar
  const instance = node('frame', 220, 0, 200, 120)
  instance.instance = { componentId: master.id, propertyValues: {}, overrides: {} }
  doc.nodes[instance.id] = instance
  doc.pages[0].children = [master.id, instance.id]
  const ed = new Editor(doc)
  try {
    // Instance descendants are materialized through editor resolution.
    const child = Object.values(ed.state.doc.nodes).find(n => n.kind === 'text' && n.name === 'name' && n.id !== title.id)!
    expect(child).toBeTruthy()
    const result = populateSketchDataOverride(ed, child.id, { datasetId: 'builtin-names', locale: 'en' })
    expect(result.populated).toBe(1)
    expect(ed.state.doc.nodes[child.id].text).toBe('Alex Morgan')
  } finally { ed.dispose() }
})

test('multiple selected images remove backgrounds in one atomic update', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('multi bg')
  const a = node('rectangle', 0, 0, 40, 40), b = node('rectangle', 60, 0, 40, 40)
  a.fills = [imageFill(png(4, 4, [10, 20, 30, 255]))]
  b.fills = [imageFill(png(4, 4, [40, 50, 60, 255]))]
  doc.nodes[a.id] = a; doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  expect(canRemoveImageBackground(editor)).toBe(true)
  const cutA = png(4, 4, [200, 0, 0, 255]), cutB = png(4, 4, [0, 200, 0, 255])
  const removeBackground = vi.fn(async ({ image }: { image: string }) => ({
    status: 'ok' as const,
    image: image.includes(png(4, 4, [10, 20, 30, 255]).slice(-24)) ? cutA : cutB,
  }))
  // Use call order for deterministic distinct results.
  removeBackground.mockReset()
  let calls = 0
  removeBackground.mockImplementation(async () => ({ status: 'ok' as const, image: calls++ === 0 ? cutA : cutB }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    imageSegmentation: {
      status: vi.fn(async () => ({ status: 'ok' as const, available: true, modes: ['people', 'object'] })),
      removeBackground,
      cancel: vi.fn(async () => ({ status: 'ok' as const })),
    },
  }
  const result = await runHostBackgroundRemoval(editor, 'object')
  expect(result).toEqual({ status: 'ok' })
  expect(removeBackground).toHaveBeenCalledTimes(2)
  expect(editor.state.doc.nodes[a.id].fills[0].image).toBe(cutA)
  expect(editor.state.doc.nodes[b.id].fills[0].image).toBe(cutB)
  editor.undo()
  expect(editor.state.doc.nodes[a.id].fills[0].image).toBe(png(4, 4, [10, 20, 30, 255]))
  expect(editor.state.doc.nodes[b.id].fills[0].image).toBe(png(4, 4, [40, 50, 60, 255]))
})

test('masonry layout and multi-image drop use non-overlapping grid positions', async () => {
  const placements = arrangeDroppedImages([
    { width: 100, height: 100 }, { width: 100, height: 100 }, { width: 100, height: 100 }, { width: 100, height: 100 },
  ], { x: 10, y: 20 })
  expect(placements.map(p => [p.x, p.y])).toEqual([[10, 20], [130, 20], [10, 140], [130, 140]])
  const doc = blank('drop grid')
  const ed = new Editor(doc)
  try {
    const files = ['a.png', 'b.png', 'c.png', 'd.png'].map(name => new File(['x'], name, { type: 'image/png' }))
    const result = await appendDroppedFiles(ed, files, { x: 10, y: 20 }, async () => ({ uri: png(1, 1), width: 100, height: 100 }))
    expect(result.status).toBe('committed')
    const ids = ed.state.doc.pages[0].children
    expect(ids.map(id => [ed.state.doc.nodes[id].transform[4], ed.state.doc.nodes[id].transform[5]]))
      .toEqual([[10, 20], [130, 20], [10, 140], [130, 140]])
  } finally { ed.dispose() }
})

test('Text on Path keeps following its underlying shape geometry and transform', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('linked path')
  doc.schemaVersion = 38
  const shape = node('rectangle', 40, 60, 200, 80)
  shape.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 200, y: 0 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
    fillRule: 'nonzero',
  }
  const text = node('text', 40, 60, 200, 40)
  text.text = 'Path'
  doc.nodes[shape.id] = shape
  doc.nodes[text.id] = text
  doc.pages[0].children = [shape.id, text.id]
  editor = new Editor(doc)
  editor.select([text.id])
  await dispatchEditorCommand(editor, 'sketch-text-on-path')
  expect(editor.state.doc.nodes[text.id].textPath?.network.vertices[1]?.x).toBe(200)
  // Shape path geometry edit updates the linked text snapshot.
  editor.update([shape.id], n => {
    n.network = {
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 320, y: 0 }],
      edges: [{ id: 'e', from: 'a', to: 'b' }],
      fillRule: 'nonzero',
    }
  })
  expect(editor.state.doc.nodes[text.id].textPath?.network.vertices[1]?.x).toBe(320)
  // Moving the shape updates the text layer transform as well.
  editor.update([shape.id], n => { n.transform = [1, 0, 0, 1, 140, 90] })
  expect(editor.state.doc.nodes[text.id].transform.slice(4)).toEqual([140, 90])
  // Detach stops following.
  await dispatchEditorCommand(editor, 'sketch-text-on-path')
  expect(editor.state.doc.nodes[text.id].textPath).toBeUndefined()
  editor.update([shape.id], n => { n.transform = [1, 0, 0, 1, 0, 0] })
  expect(editor.state.doc.nodes[text.id].transform.slice(4)).toEqual([140, 90])
})

test('line height resolver treats empty input as Auto', () => {
  const doc = blank('line height')
  const text = node('text', 0, 0, 120, 32)
  text.text = 'Hi'
  text.textStyle = { ...defaultTextStyle(), lineHeight: 1.8, lineHeightAuto: false }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const ed = new Editor(doc)
  try {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    // Resolve the Sketch panel's NumberField resolver through a lightweight render.
    const host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(<TextStylePanel editor={ed} node={ed.state.doc.nodes[text.id]} ids={[text.id]} />))
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Line height (%)"]')
    expect(input).toBeTruthy()
    act(() => {
      input!.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(ed.state.doc.nodes[text.id].textStyle?.lineHeightAuto).toBe(true)
    act(() => root.unmount())
    host.remove()
  } finally { ed.dispose() }
})

test('single-image Color Adjust renders sliders and double-click resets them', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('adjust sliders')
  const rect = node('rectangle', 0, 0, 80, 80)
  const fx = { ...effect('color-controls'), colorControls: { ...defaultColorControls(), brightness: 0.25 } }
  rect.effects = [fx]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  const sliders = [...host.querySelectorAll<HTMLInputElement>('input[type="range"]')]
  expect(sliders).toHaveLength(4)
  const brightness = sliders.find(input => /brightness/i.test(input.getAttribute('aria-label') ?? ''))
  expect(brightness).toBeTruthy()
  await act(async () => { brightness!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(editor.state.doc.nodes[rect.id].effects[0].colorControls?.brightness).toBe(0)
  await act(async () => root.unmount())
  host.remove()
})

test('sketch text feature menu derives options from embedded GSUB and keeps static fallback', () => {
  const font = buildSyntheticGsubFont([{ tag: 'liga' }, { tag: 'ss04', name: 'Open four' }, { tag: 'tnum' }])
  const data = Buffer.from(font).toString('base64')
  const doc = blank('features')
  doc.fonts = { custom: { family: 'Custom', style: 'Regular', data } as never }
  const text = node('text', 0, 0, 120, 40)
  text.text = 'Hello'
  text.textStyle = { ...defaultTextStyle(), fontId: 'custom', features: ['ss04'] }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const features = sketchTextFeaturesForMenu(doc, [text.id])
  expect(features.map(f => f.tag)).toEqual(['liga', 'ss04', 'tnum'])
  expect(features.find(f => f.tag === 'ss04')).toMatchObject({ en: 'Open four', checked: true })
  const plain = node('text', 0, 0, 100, 30)
  plain.text = 'No features'
  doc.nodes[plain.id] = plain
  expect(sketchTextFeaturesForMenu(doc, [plain.id])).toEqual([])
})

test('click-switch text target resolves caret offset and TextEditor honours initialCaret', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('text click')
  const a = node('text', 0, 0, 120, 40), b = node('text', 200, 0, 220, 40)
  a.text = 'First'; b.text = 'Second'
  doc.nodes[a.id] = a; doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  const target = trySwitchTextEdit(editor, a.id, { x: 270, y: 20 }, () => b.id)
  expect(target?.id).toBe(b.id)
  expect(target?.caret).toBeGreaterThanOrEqual(0)
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  act(() => { root.render(<CanvasTextEditor node={editor!.state.doc.nodes[b.id]} document={editor!.state.doc} editor={editor!} matrix={[1, 0, 0, 1, 0, 0]} onPreview={() => {}} onClose={() => {}} initialCaret={2} />) })
  const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
  expect(document.activeElement).toBe(textarea)
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 2])
  expect(textarea.getAttribute('spellcheck')).toBe('true')
  act(() => root.unmount()); host.remove()
})

test('command-drag image applies to hit image/shape target and keeps fill behavior', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('cmd drop')
  const image = node('rectangle', 0, 0, 80, 80)
  image.fills = [imageFill(png(2, 2))]
  const shape = node('rectangle', 100, 0, 80, 80)
  shape.fills = [paint('#ff0000')]
  doc.nodes[image.id] = image; doc.nodes[shape.id] = shape
  doc.pages[0].children = [image.id, shape.id]
  editor = new Editor(doc)
  const newUri = png(3, 3, [200, 100, 50, 255])
  // Hit-testing depends on the picking kernel; verify the target resolution
  // contract directly with a stubbed editor hit where needed.
  const hit = vi.spyOn(editor, 'hit').mockReturnValueOnce(image.id).mockReturnValueOnce(shape.id).mockReturnValueOnce(null)
  expect(resolveImageDropTarget(editor, { x: 20, y: 20 })).toEqual({ nodeId: image.id, mode: 'replace' })
  expect(resolveImageDropTarget(editor, { x: 120, y: 20 })).toEqual({ nodeId: shape.id, mode: 'add-fill' })
  expect(resolveImageDropTarget(editor, { x: 300, y: 20 })).toBeNull()
  hit.mockRestore()
  expect(applyImageToDropTarget(editor, { nodeId: image.id, mode: 'replace' }, newUri)).toBe(true)
  expect(editor.state.doc.nodes[image.id].fills).toHaveLength(1)
  expect(editor.state.doc.nodes[image.id].fills[0].image).toBe(newUri)
  expect(applyImageToDropTarget(editor, { nodeId: shape.id, mode: 'add-fill' }, newUri)).toBe(true)
  expect(editor.state.doc.nodes[shape.id].fills.map(f => f.kind)).toEqual(['solid', 'image'])
  expect(editor.state.doc.nodes[shape.id].fills[1].fit).toBe('cover')
})

function buildSyntheticGsubFont(features: Array<{ tag: string; name?: string }>) {
  const nameEntries: Array<{ id: number; text: string }> = []
  features.forEach((feature, index) => { if (feature.name) nameEntries.push({ id: 256 + index, text: feature.name }) })
  const nameStringBytes: number[] = []
  for (const entry of nameEntries) for (const char of entry.text) {
    const code = char.charCodeAt(0); nameStringBytes.push(code >> 8, code & 0xff)
  }
  const nameRecordBytes: number[] = []
  let stringOffset = 0
  for (const entry of nameEntries) {
    const encodedLength = entry.text.length * 2
    for (const value of [3, 1, 0x0409, entry.id, encodedLength, stringOffset]) nameRecordBytes.push(value >> 8, value & 0xff)
    stringOffset += encodedLength
  }
  const nameLength = 6 + nameRecordBytes.length + nameStringBytes.length
  const nameTable = new Uint8Array(nameLength), nameView = new DataView(nameTable.buffer)
  nameView.setUint16(0, 0); nameView.setUint16(2, nameEntries.length); nameView.setUint16(4, 6 + nameRecordBytes.length)
  nameRecordBytes.forEach((byte, index) => { nameTable[6 + index] = byte })
  nameStringBytes.forEach((byte, index) => { nameTable[6 + nameRecordBytes.length + index] = byte })
  const featureCount = features.length
  const featureListSize = 2 + featureCount * 6 + features.reduce((sum, feature) => sum + 4 + (feature.name ? 4 : 0), 0)
  const gsub = new Uint8Array(12 + featureListSize), view = new DataView(gsub.buffer)
  view.setUint16(0, 1); view.setUint16(4, 10); view.setUint16(6, 12); view.setUint16(8, 12 + featureListSize); view.setUint16(12, featureCount)
  let featureCursor = 14 + featureCount * 6
  features.forEach((feature, index) => {
    const record = 14 + index * 6
    for (let i = 0; i < 4; i++) gsub[record + i] = feature.tag.charCodeAt(i)
    view.setUint16(record + 4, featureCursor - 12); view.setUint16(featureCursor, feature.name ? 4 : 0); view.setUint16(featureCursor + 2, 0)
    if (feature.name) { view.setUint16(featureCursor + 4, 0); view.setUint16(featureCursor + 6, 256 + index); featureCursor += 8 }
    else featureCursor += 4
  })
  const sfntHeader = 12 + 2 * 16, nameOffset = sfntHeader, gsubOffset = nameOffset + nameTable.length
  const out = new Uint8Array(gsubOffset + gsub.length), outView = new DataView(out.buffer)
  outView.setUint32(0, 0x00010000); outView.setUint16(4, 2)
  const writeRecord = (recordOffset: number, tag: string, offset: number, length: number) => {
    for (let i = 0; i < 4; i++) out[recordOffset + i] = tag.charCodeAt(i)
    outView.setUint32(recordOffset + 8, offset); outView.setUint32(recordOffset + 12, length)
  }
  writeRecord(12, 'GSUB', gsubOffset, gsub.length); writeRecord(28, 'name', nameOffset, nameTable.length)
  out.set(nameTable, nameOffset); out.set(gsub, gsubOffset)
  return out
}
