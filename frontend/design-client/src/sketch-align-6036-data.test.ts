import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument } from './model'
import { decodePngDataUriBytes } from './png-color-metadata'
import { encodePngDataUri } from './png-rgba'
import {
  mountLocalDataFiles,
  mountLocalDataFile,
  mountLocalImageFiles,
  parseJsonDataset,
  populateSketchData,
  registerSketchDataset,
} from './sketch-data'

function makePngBytes(width: number, height: number, rgb: [number, number, number]): ArrayBuffer {
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) rgba.set([...rgb, 255], i * 4)
  const bytes = decodePngDataUriBytes(encodePngDataUri(width, height, rgba))
  if (!bytes) throw new Error('failed to encode PNG')
  return bytes.slice().buffer as ArrayBuffer
}

function withRelativePath(file: File, relativePath: string): File {
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath, configurable: true })
  return file
}

test('Linked Data JSON resolves same-folder relative image paths and nested object fields', async () => {
  const png = makePngBytes(2, 2, [30, 120, 200])
  const json = withRelativePath(
    new File([JSON.stringify([
      { name: 'Ada', social: { handle: '@ada', avatar: 'images/ada.png' } },
      { name: 'Grace', social: { handle: '@grace', avatar: './images/grace.png' } },
    ])], 'people.json', { type: 'application/json' }),
    'pack/people.json',
  )
  const ada = withRelativePath(new File([png], 'ada.png', { type: 'image/png' }), 'pack/images/ada.png')
  const grace = withRelativePath(new File([png], 'grace.png', { type: 'image/png' }), 'pack/images/grace.png')
  const datasets = await mountLocalDataFiles([json, ada, grace])
  expect(datasets).toHaveLength(1)
  const dataset = datasets[0]
  expect(dataset.fields).toEqual(['name', 'social.handle', 'social.avatar'])
  const first = dataset.records?.[0]
  expect(first?.['social.handle']).toBe('@ada')
  expect(first?.['social.avatar']).toMatch(/^data:image\/png;base64,/)

  const doc = blank('Nested data')
  doc.schemaVersion = 38
  const card = node('frame', 0, 0, 200, 120)
  const handle = node('text', 8, 8, 120, 24)
  handle.name = 'handle'
  handle.text = 'placeholder'
  const avatar = node('rectangle', 140, 8, 48, 48)
  avatar.name = 'avatar'
  card.children = [handle.id, avatar.id]
  doc.nodes[card.id] = card
  doc.nodes[handle.id] = handle
  doc.nodes[avatar.id] = avatar
  doc.pages[0].children = [card.id]
  const editor = new Editor(doc)
  try {
    registerSketchDataset(editor, dataset)
    populateSketchData(editor, { datasetId: dataset.id, targetIds: [card.id], order: 'sequential', seed: 1 })
    expect(editor.state.doc.nodes[handle.id].text).toBe('@ada')
    expect(editor.state.doc.nodes[avatar.id].fills.some(fill => fill.kind === 'image' && fill.image?.startsWith('data:image/png;base64,'))).toBe(true)
    expect(validateDocument(editor.authoredDocument)).toBeTruthy()
  } finally {
    editor.dispose()
  }
})

test('JSON relative image resolution fails closed for traversal, remote URLs and missing companions', async () => {
  const resolver = (path: string) => path === 'ok.png' ? 'data:image/png;base64,AA==' : undefined
  expect(() => parseJsonDataset('bad', JSON.stringify([{ avatar: '../secret.png' }]), { resolveImagePath: resolver }))
    .toThrow(/不安全的本地图片路径/)
  expect(() => parseJsonDataset('remote', JSON.stringify([{ avatar: 'https://example.invalid/a.png' }]), { resolveImagePath: resolver }))
    .toThrow(/不安全的本地图片路径/)
  expect(() => parseJsonDataset('missing', JSON.stringify([{ avatar: 'missing.png' }]), { resolveImagePath: resolver }))
    .toThrow(/本地图片不存在/)
  const json = new File([JSON.stringify([{ avatar: 'images/a.png' }])], 'people.json', { type: 'application/json' })
  await expect(mountLocalDataFile(json)).rejects.toThrow(/未随数据集挂载/)
})

test('mountLocalImageFiles accepts GIF and TIFF headers and rejects empty-selection data insertion', async () => {
  const gif = new File([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0])], 'dot.gif', { type: 'image/gif' })
  const tiff = new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0])], 'plate.tiff', { type: 'image/tiff' })
  const images = await mountLocalImageFiles('formats', [gif, tiff])
  expect(images.items).toHaveLength(2)
  expect(images.items[0]).toMatch(/^data:image\/gif;base64,/)
  expect(images.items[1]).toMatch(/^data:image\/tiff;base64,/)

  const dataset = parseJsonDataset('People', JSON.stringify([{ name: 'Ada' }]))
  const doc = blank('Empty targets')
  doc.schemaVersion = 38
  const text = node('text', 0, 0, 100, 24)
  text.name = 'name'
  text.text = 'Keep'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  try {
    const registered = registerSketchDataset(editor, dataset)
    editor.select([text.id])
    const before = editor.authoredDocument
    expect(() => populateSketchData(editor, { datasetId: registered.id, targetIds: [] })).toThrow(/请先选择/)
    expect(editor.authoredDocument).toBe(before)
    editor.clearSelection()
    expect(() => populateSketchData(editor, { datasetId: registered.id })).toThrow(/请先选择/)
  } finally {
    editor.dispose()
  }
})
