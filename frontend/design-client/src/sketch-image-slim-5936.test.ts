import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultPatternTile, node, paint, stroke, type DesignDocument, type Paint, type PatternTile } from './model'
import { emptySystem } from './design-system'
import { encodePngBytes, encodePngDataUri, dataUriByteLength, decodeEmbeddedRasterRgba } from './png-rgba'
import { kernelTranscodeExportPngWithQuality } from './kernel/picking'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  canReduceFileSize,
  subscribeReduceSizeDialog,
} from './sketch-image-commands'
import { dispatchEditorCommand } from './editor-commands'
import { commandSearchEntries } from './command-search'
import { interfacePreference } from './interface-preference'

const decodedJpegs = vi.hoisted(
  () => new Map<string, { width: number; height: number; rgba: Uint8Array }>(),
)

vi.mock('./png-rgba', async importOriginal => {
  const actual = await importOriginal<typeof import('./png-rgba')>()
  return {
    ...actual,
    decodeEmbeddedRasterRgba: async (uri: string) => {
      if (uri.startsWith('data:image/jpeg;base64,')) {
        const known = decodedJpegs.get(uri)
        if (known) return known
      }
      return actual.decodeEmbeddedRasterRgba(uri)
    },
  }
})

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  decodedJpegs.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

const noise = (x: number, y: number): [number, number, number, number] => [
  (x * 37 + y * 13) & 255,
  (x * 19 + y * 53) & 255,
  (x * 71 + y * 29) & 255,
  255,
]

function makeRgba(width: number, height: number, painter: (x: number, y: number) => [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set(painter(x, y), (y * width + x) * 4)
  }
  return rgba
}

function makePng(width: number, height: number, painter = noise) {
  return encodePngDataUri(width, height, makeRgba(width, height, painter))
}

function imagePaint(image: string, fit: Paint['fit'] = 'cover', extra: Partial<Paint> = {}): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit, ...extra }
}

function addRect(doc: DesignDocument, x: number, y: number, width: number, height: number, fills: Paint[]) {
  const rect = node('rectangle', x, y, width, height)
  rect.fills = fills
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  return rect
}

function makeJpeg(width: number, height: number, painter = noise) {
  const rgba = makeRgba(width, height, painter)
  const png = encodePngBytes(width, height, rgba)
  const bytes = kernelTranscodeExportPngWithQuality(png, 'jpeg', 1, 90)
  const uri = `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`
  decodedJpegs.set(uri, { width, height, rgba })
  return { uri, rgba }
}

function tilePeriod(tile: PatternTile, natural: [number, number]) {
  const scale = tile.scale ?? 1
  return tile.size.map((value, axis) => (value > 0 ? value : natural[axis]) * scale)
}

describe('#5936 image reduction geometry and encoding', () => {
  test('intrinsic tiling whose displayed extent needs full 2x resolution is skipped, not silently re-tiled', async () => {
    const uri = makePng(400, 400)
    const doc = blank('Intrinsic tile')
    addRect(doc, 0, 0, 100, 100, [imagePaint(uri, 'cover', { tile: { ...defaultPatternTile(), size: [0, 0] } })])
    const plan = await analyzeImageSizeReduction(doc)
    // A 400px tile shown at 400 node px still needs 800px at maxScale 2; shrinking to
    // 200px without fixing the native-sized period would quadruple tile density.
    expect(plan.items).toHaveLength(0)
  })

  test('intrinsic tiling that does shrink calibrates tile.size so the repeat period and content box stay identical', async () => {
    const uri = makePng(400, 400)
    const tile: PatternTile = { ...defaultPatternTile(), size: [0, 0], scale: 0.25 }
    const doc = blank('Scaled intrinsic tile')
    const rect = addRect(doc, 0, 0, 100, 100, [imagePaint(uri, 'cover', { tile })])
    const plan = await analyzeImageSizeReduction(doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0]).toMatchObject({ targetWidth: 200, targetHeight: 200 })

    const editor = makeEditor(doc)
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    const after = editor.state.doc.nodes[rect.id].fills[0].tile!
    expect(after.size).toEqual([400, 400])
    expect(after.scale).toBe(0.25)
    expect(tilePeriod(after, [200, 200])).toEqual(tilePeriod(tile, [400, 400]))
  })

  test('thin line image strokes include the stroke width envelope in their target resolution', async () => {
    const uri = makePng(400, 400)
    const doc = blank('Image stroke envelope')
    const line = node('line', 0, 0, 400, 0.5)
    line.name = 'LineStroke60'
    line.fills = []
    line.strokes = [{
      ...stroke('#ffffff', 60),
      paint: imagePaint(uri, 'contain'),
      width: 60,
      align: 'center',
      cap: 'butt',
      join: 'miter',
      dash: '',
      visible: true,
    }]
    doc.nodes[line.id] = line
    doc.pages[0].children.push(line.id)

    const plan = await analyzeImageSizeReduction(doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0].targetWidth).toBeGreaterThanOrEqual(100)
    expect(plan.items[0].targetHeight).toBeGreaterThanOrEqual(100)
    const editor = makeEditor(doc)
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    const decoded = await decodeEmbeddedRasterRgba(editor.state.doc.nodes[line.id].strokes[0].paint.image!)
    expect(decoded?.width).toBeGreaterThan(2)
    expect(decoded?.height).toBeGreaterThan(2)
  })

  test('opaque JPEG sources are re-encoded as JPEG and actually save bytes', async () => {
    const source = makeJpeg(160, 120)
    const doc = blank('JPEG reduction')
    const rect = addRect(doc, 0, 0, 20, 15, [imagePaint(source.uri, 'cover')])
    const plan = await analyzeImageSizeReduction(doc)
    expect(plan.items).toHaveLength(1)
    const item = plan.items[0]
    expect(item).toMatchObject({ targetWidth: 40, targetHeight: 30 })
    expect(item.reducedUri.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(item.afterBytes).toBeLessThan(item.beforeBytes)
    const reducedBytes = Buffer.from(item.reducedUri.slice('data:image/jpeg;base64,'.length), 'base64')
    expect([reducedBytes[0], reducedBytes[1], reducedBytes[2]]).toEqual([0xff, 0xd8, 0xff])

    const editor = makeEditor(doc)
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    expect(editor.state.doc.nodes[rect.id].fills[0].image?.startsWith('data:image/jpeg;base64,')).toBe(true)
  })

  test('JPEG sources whose decoded pixels need transparency fall back to PNG', async () => {
    const source = makeJpeg(160, 120)
    const translucent = source.rgba.slice()
    translucent[3] = 128
    decodedJpegs.set(source.uri, { width: 160, height: 120, rgba: translucent })
    const doc = blank('JPEG alpha fallback')
    addRect(doc, 0, 0, 20, 15, [imagePaint(source.uri, 'cover')])
    const plan = await analyzeImageSizeReduction(doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0].reducedUri.startsWith('data:image/png;base64,')).toBe(true)
  })
})

describe('#5936 document coverage and command entry', () => {
  test('duplicate inline references multiply the reported and applied savings', async () => {
    const big = makePng(160, 160)
    const doc = blank('Duplicate inline')
    const a = addRect(doc, 0, 0, 20, 20, [imagePaint(big, 'cover')])
    const b = addRect(doc, 30, 0, 20, 20, [imagePaint(big, 'cover')])
    const plan = await analyzeImageSizeReduction(doc)
    expect(plan.items).toHaveLength(1)
    const item = plan.items[0]
    expect(item.references).toBe(2)
    const singleBefore = dataUriByteLength(big)
    const singleAfter = dataUriByteLength(item.reducedUri)
    expect(item.beforeBytes).toBe(singleBefore * 2)
    expect(item.afterBytes).toBe(singleAfter * 2)
    expect(plan.totalSavedBytes).toBe((singleBefore - singleAfter) * 2)

    const editor = makeEditor(doc)
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    expect(editor.state.doc.nodes[a.id].fills[0].image).toBe(item.reducedUri)
    expect(editor.state.doc.nodes[b.id].fills[0].image).toBe(item.reducedUri)
  })

  test('shared paint styles are scanned, sized from their consumer layers, and rewritten atomically', async () => {
    const big = makePng(160, 160)
    const doc = blank('Shared style')
    doc.schemaVersion = 6
    doc.designSystem = {
      ...emptySystem(),
      styles: {
        brand: { name: 'Brand Image', kind: 'paint', value: [imagePaint(big, 'cover')] },
      },
    }
    const rect = node('rectangle', 0, 0, 20, 20)
    rect.fills = []
    rect.styleRefs = { fills: 'brand' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)

    const editor = makeEditor(doc)
    expect(canReduceFileSize(editor)).toBe(true)
    const plan = await analyzeImageSizeReduction(editor.state.doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0]).toMatchObject({ targetWidth: 40, targetHeight: 40 })
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    const style = editor.state.doc.designSystem!.styles.brand
    const paints = style.value as Paint[]
    expect(paints[0].image).toBe(plan.items[0].reducedUri)
  })

  test('orphaned rasterAssets entries are detected and removed in document scope', async () => {
    const big = makePng(160, 160)
    const key = 'fd-raster:11111111-2222-4333-8444-555555555555'
    const doc = blank('Orphan raster')
    doc.schemaVersion = 28
    doc.designSystem = { ...emptySystem(), rasterAssets: { [key]: big } }
    addRect(doc, 0, 0, 10, 10, [])

    const editor = makeEditor(doc)
    expect(canReduceFileSize(editor)).toBe(true)
    const plan = await analyzeImageSizeReduction(editor.state.doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0]).toMatchObject({
      sourceUri: key,
      removed: true,
      targetWidth: 0,
      targetHeight: 0,
      savedBytes: dataUriByteLength(big),
    })
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    expect(editor.state.doc.designSystem?.rasterAssets?.[key]).toBeUndefined()
  })

  test('instance image overrides are sized by the overridden descendant, not the larger parent instance', async () => {
    const big = makePng(160, 160)
    const doc = blank('Instance override size')
    const master = node('frame', 0, 0, 200, 200)
    master.name = 'Card'
    const photo = node('rectangle', 0, 0, 20, 20)
    photo.name = 'Photo'
    photo.fills = [paint('#ffffff')]
    master.children = [photo.id]
    doc.nodes[master.id] = master
    doc.nodes[photo.id] = photo
    doc.pages[0].children = [master.id]

    const editor = makeEditor(doc)
    editor.select([master.id])
    editor.createComponent()
    const componentId = editor.state.selection[0]
    editor.insertComponent(componentId)
    const instanceId = editor.state.selection[0]
    const child = Object.values(editor.state.doc.nodes).find(
      candidate => candidate.instanceOrigin?.owner === instanceId && candidate.kind === 'rectangle',
    )!
    editor.updateProperties([child.id], candidate => {
      candidate.fills = [imagePaint(big, 'cover')]
    }, '覆盖实例图片')

    const plan = await analyzeImageSizeReduction(editor.state.doc)
    expect(plan.items).toHaveLength(1)
    expect(plan.items[0]).toMatchObject({ targetWidth: 40, targetHeight: 40 })
    expect(applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )).toBe(true)
    const request = Object.values(editor.state.doc.nodes[instanceId].instance!.overrides)
      .find(fields => Array.isArray(fields.fills))!
    expect((request.fills as Paint[])[0].image).toBe(plan.items[0].reducedUri)
  })

  test('read-only documents reject the command explicitly instead of opening a dialog or claiming stale state', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Read only')
    addRect(doc, 0, 0, 20, 20, [imagePaint(makePng(160, 160), 'cover')])
    const editor = makeEditor(doc)
    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    expect(canReduceFileSize(editor)).toBe(false)

    const notify = vi.spyOn(editor, 'notify')
    const requested = vi.fn()
    const unsubscribe = subscribeReduceSizeDialog(requested)
    try {
      await dispatchEditorCommand(editor, 'sketch-reduce-file-size')
    } finally {
      unsubscribe()
    }
    expect(requested).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('只读文档无法修改'), { key: 'imageReduceReadOnly' })
    expect(notify.mock.calls.some(call => String(call[0]).includes('已变化'))).toBe(false)

    const context = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
    const entry = commandSearchEntries(editor, context, 'zh-CN').find(row => row.id === 'sketch-reduce-file-size')
    expect(entry?.disabled).toBe(true)
    expect(entry?.reason).toContain('只读')
  })

  test('empty or vector-only documents give explicit feedback instead of a dead menu click', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Vector only')
    addRect(doc, 0, 0, 20, 20, [paint('#ffffff')])
    const editor = makeEditor(doc)
    expect(canReduceFileSize(editor)).toBe(false)
    const notify = vi.spyOn(editor, 'notify')
    const requested = vi.fn()
    const unsubscribe = subscribeReduceSizeDialog(requested)
    try {
      await dispatchEditorCommand(editor, 'sketch-reduce-file-size')
    } finally {
      unsubscribe()
    }
    expect(requested).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('没有可优化的嵌入图像'), { key: 'imageReduceNoImages' })
  })

  test('applyImageSizeReduction fails closed on a read-only editor without notifying a stale document change', () => {
    const big = makePng(160, 160)
    const doc = blank('Read only apply')
    const rect = addRect(doc, 0, 0, 20, 20, [imagePaint(big, 'cover')])
    const editor = makeEditor(doc)
    return analyzeImageSizeReduction(editor.state.doc).then(plan => {
      expect(plan.items).toHaveLength(1)
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      const notify = vi.spyOn(editor, 'notify')
      expect(applyImageSizeReduction(
        editor,
        plan,
        editor.state.doc,
        editor.sessionGeneration,
        editor.state.version,
      )).toBe(false)
      expect(editor.state.doc.nodes[rect.id].fills[0].image).toBe(big)
      expect(notify.mock.calls.some(call => String(call[0]).includes('已变化'))).toBe(false)
    })
  })
})
