import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { expect, test, vi } from 'vitest'
import { encodePngFromRgba } from './animation-export'
import { emptySystem } from './design-system'
import { createGraphHistory } from './kernel/graph-history'
import { blank, type DesignDocument } from './model'
import { historyResourceCounter } from './retained-document-bytes'
import { estimateTabHistoryBytes, parkTabHistory } from './tab-history-budget'

const key = 'fd-raster:513c51c0-c660-42d4-886b-cfa6397fefff'
function color(red: number) {
  const bytes = encodePngFromRgba(new Uint8Array([red, 32, 63, 255]), 1, 1)
  return 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
}
const png = color(127)
function face(style: 'Regular' | 'Italic') {
  const file = new FileURL('../public/fonts/abeezee/ABeeZee-' + style + '.ttf', import.meta.url)
  return { family: 'ABeeZee ' + style, data: readFileSync(file).toString('base64') }
}
const font = face('Regular')

function scene() {
  const doc = blank('Resource history')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  return doc
}

function park(core: ReturnType<typeof createGraphHistory>, maxBytes: number) {
  const histories = new Map()
  const id = core.document.id
  const retained = parkTabHistory(histories, id, { undo: [], redo: [], core }, core.document, { maxBytes })
  return { retained, bytes: histories.get(id)?.bytes }
}

test.each(['undo', 'redo'])('#8067 count fonts and raster assets that only the %s stack owns', direction => {
  for (const kind of ['font', 'raster']) {
    const empty = scene()
    const full: DesignDocument = kind === 'font' ? { ...empty, fonts: { body: font } }
      : { ...empty, designSystem: { ...emptySystem(), rasterAssets: { [key]: png } } }
    const core = createGraphHistory(direction === 'undo' ? full : empty)
    const free = vi.spyOn(core, 'free')
    try {
      core.apply(core.revision, direction === 'undo' ? empty : full)
      if (direction === 'redo') core.undo()
      expect(estimateTabHistoryBytes(core.document)).toBe(0)
      const payload = kind === 'font' ? font.data.length : png.length
      const result = park(core, payload - 1)
      expect.soft(result.bytes).toBeUndefined()
      expect.soft(free).toHaveBeenCalledOnce()
    } finally { if (!free.mock.calls.length) core.free() }
  }
})

test('#8067 only charge additional bytes across both stacks and preserve undo at the exact budget', () => {
  const base = scene()
  const doc = {
    ...base, fonts: { body: font },
    designSystem: { ...emptySystem(), rasterAssets: { [key]: png } },
  }
  const core = createGraphHistory(doc)
  try {
    core.apply(core.revision, { ...doc, name: 'First rename' })
    core.apply(core.revision, base)
    core.apply(core.revision, { ...doc, fonts: { body: { ...font, family: 'New label' } },
      designSystem: { ...emptySystem(), rasterAssets: { [key]: png } } })
    core.undo()
    const limit = png.length + font.data.length
    const result = park(core, limit)
    expect(result.retained === core).toBe(true)
    expect(result.bytes).toBe(limit)
    expect(core.undo().document.fonts?.body.family).toBe(font.family)
    expect(core.redo().document.fonts).toBeUndefined()
    expect(core.redo().document.fonts?.body.family).toBe('New label')
  } finally { core.free() }
})

test('#8067 a new raster with the same ID and length is a separate history payload', () => {
  const doc = scene()
  const photo = (uri: string) => ({ ...doc, designSystem: { ...emptySystem(), rasterAssets: { [key]: uri } } })
  const changed = color(128)
  expect(changed).not.toBe(png)
  expect(changed.length).toBe(png.length)
  const core = createGraphHistory(photo(png))
  try {
    core.apply(core.revision, photo(changed))
    core.apply(core.revision, photo(png))
    core.undo()
    const result = park(core, 2 * png.length)
    expect(result.retained === core).toBe(true)
    expect(result.bytes).toBe(2 * png.length)
    expect(core.document.designSystem?.rasterAssets?.[key]).toBe(changed)
    expect(core.undo().document.designSystem?.rasterAssets?.[key]).toBe(png)
    expect(core.redo().document.designSystem?.rasterAssets?.[key]).toBe(changed)
  } finally { core.free() }
})

test('#8067 a partial scan cannot hide later resources or count unchanged active entries twice', () => {
  const doc = scene()
  doc.fonts = { body: font }
  const alt = face('Italic')
  const core = createGraphHistory({ ...doc, fonts: { body: font, other: alt },
    designSystem: { ...emptySystem(), rasterAssets: { [key]: png }, sketchContainers: { sketchAssetImageBytes: { 'images/x': 'YWJj' } } } })
  try {
    core.apply(core.revision, { ...doc, fonts: { body: { ...font, family: 'Relabeled' } } })
    expect(core.additionalHistoryBytes(1)).toBe(alt.data.length)
    const limit = font.data.length + alt.data.length + png.length + 4
    expect(park(core, limit).bytes).toBe(limit)
    expect(core.undo().document.fonts?.other.family).toBe(alt.family)
  } finally { core.free() }
})

test('#8067 stop at the first over-budget resource and never inspect inactive nodes', () => {
  const current = scene()
  const assets = Object.create({ inherited: png })
  assets[key] = png
  Object.defineProperty(assets, 'later', { enumerable: true, get() { throw Error('unneeded payload') } })
  const previous = {
    ...current, designSystem: { ...emptySystem(), rasterAssets: assets },
    get nodes(): never { throw Error('unexpected node access') },
  }
  expect(historyResourceCounter(current)(previous, png.length - 1)).toBe(png.length)
})
