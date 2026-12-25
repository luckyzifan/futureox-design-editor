/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { URL as FileURL } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { originNode } from './component-fixtures'
import * as Components from './components'
import { admitDocumentSync } from './document-admission'
import { documentPatch } from './document-patch'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import {
  VectorEngine,
  forma_decode_json,
  forma_encode_json,
} from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { prepareDocumentJsonForEditing } from './kernel/picking'
import { blank, node, paint, type DesignDocument } from './model'

let renderer: VectorEngine

beforeAll(async () => {
  const font = new Uint8Array(
    await readFile(new FileURL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
  )
  renderer = new VectorEngine()
  renderer.load_font(font)
})

afterAll(() => {
  renderer?.free()
})

const VIEWPORT = { width: 400, height: 180 }

function renderPageRgba(doc: DesignDocument, pageId = doc.pages[0].id): Uint8Array {
  renderer.load_document(JSON.stringify(doc))
  return new Uint8Array(
    renderer.render_rgba(
      JSON.stringify({
        pageId,
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: false,
        grid: false,
      }),
    ),
  )
}

function countRegionColors(
  rgba: Uint8Array,
  box: { x: number; y: number; width: number; height: number },
) {
  let green22c55e = 0
  let green16a34a = 0
  let indigoGlyph = 0
  let nonBackground = 0
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      const idx = (y * VIEWPORT.width + x) * 4
      const r = rgba[idx]
      const g = rgba[idx + 1]
      const b = rgba[idx + 2]
      const isBg = Math.abs(r - 0xf5) <= 3 && Math.abs(g - 0xf5) <= 3 && Math.abs(b - 0xf5) <= 3
      if (!isBg) nonBackground++
      if (Math.abs(r - 0x22) <= 8 && Math.abs(g - 0xc5) <= 8 && Math.abs(b - 0x5e) <= 8) {
        green22c55e++
      } else if (Math.abs(r - 0x16) <= 8 && Math.abs(g - 0xa3) <= 8 && Math.abs(b - 0x4a) <= 8) {
        green16a34a++
      } else if (b > r + 20 && b > g + 10) {
        indigoGlyph++
      }
    }
  }
  return { green22c55e, green16a34a, indigoGlyph, nonBackground }
}

test('reproduces #1465: text component instance at (122, 102) after open page mask-selection renders glyphs immediately, syncs #22C55E main fill, and survives .fd round-trip', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const editor = new Editor(blank('Issue 1465'))
  const pageId = editor.state.page
  editor.set({ view: { x: 38, y: 38, zoom: 1 } })

  // 1. Earlier on the same page, two top-level layers at (10, 10) were masked via Figma mask-selection,
  // leaving an open sibling maskChain: 'start' on page.children.
  const maskBase = node('rectangle', 10, 10, 240, 32)
  maskBase.fills = [paint('#ffffff')]
  const maskedBar = node('rectangle', 10, 10, 240, 60)
  maskedBar.fills = [paint('#ef4444')]
  editor.change('添加蒙版图层', (d) => {
    d.nodes[maskBase.id] = maskBase
    d.nodes[maskedBar.id] = maskedBar
    d.pages[0].children.push(maskBase.id, maskedBar.id)
  })
  editor.select([maskBase.id, maskedBar.id])
  await dispatchEditorCommand(editor, 'mask-selection')
  expect(editor.state.doc.nodes[maskBase.id]).toMatchObject({
    mask: true,
    maskType: 'alpha',
    maskChain: 'start',
  })

  // 2. Paste/insert mixed-CJK text at (10, 10), 240x32, fontSize 28, #818cf8 fill, then create main component.
  const hello = node('text', 10, 10, 240, 32)
  hello.text = 'Hello 中文'
  hello.fontSize = 28
  hello.fills = [paint('#818cf8')]
  editor.change('粘贴文字', (d) => {
    d.nodes[hello.id] = hello
    d.pages[0].children.push(hello.id)
  })
  editor.select([hello.id])
  const mainId = editor.createComponent()
  const mainBox = { x: 10, y: 10, width: 240, height: 32 }
  expect(editor.state.doc.nodes[mainId]).toMatchObject({
    kind: 'frame',
    width: 240,
    height: 32,
    transform: [1, 0, 0, 1, 10, 10],
  })
  expect(editor.state.doc.nodes[mainId].component).toBeDefined()

  // 3. Click Create Instance -> editor.insertComponent(mainId) places instance at X 122, Y 102, 240x32.
  const instanceId = editor.insertComponent(mainId)
  const instBox = { x: 122, y: 102, width: 240, height: 32 }
  const instAfterCreate = editor.state.doc.nodes[instanceId]
  expect(instAfterCreate).toMatchObject({
    kind: 'frame',
    width: 240,
    height: 32,
    transform: [1, 0, 0, 1, 122, 102],
  })
  expect(instAfterCreate.instance?.componentId).toBe(mainId)
  const helloKey = editor.state.doc.nodes[hello.id].componentKey!
  expect(originNode(editor.state.doc, instanceId, helloKey).text).toBe('Hello 中文')

  // Immediately after creating the instance, (122, 102) must render mixed-CJK text glyphs (not an empty box),
  // while maskedBar's overflow at (10, 50) remains clipped by maskBase.
  const rgbaInitial = renderPageRgba(editor.state.doc, pageId)
  const initialInstStats = countRegionColors(rgbaInitial, instBox)
  expect(initialInstStats.indigoGlyph).toBeGreaterThan(400)
  const clippedOverflow = countRegionColors(rgbaInitial, { x: 10, y: 46, width: 240, height: 20 })
  expect(clippedOverflow.nonBackground).toBe(0)

  // 4. Add fill on main component and preview + commit #22C55E via property preview (ColorPickerPopover)
  // and incremental render-engine patching.
  const snapBeforeFill = editor.state.doc
  renderer.load_document(JSON.stringify(snapBeforeFill))
  editor.select([mainId])
  editor.updateProperties([mainId], (n) => {
    n.fills = [paint('#818cf8')]
  }, '添加填充')
  const fillId = editor.state.doc.nodes[mainId].fills[0].id
  const lease = editor.acquirePropertyPreview([
    { kind: 'solid-fill', nodeId: mainId, fillId, fillIndex: 0 },
  ])
  expect(lease).not.toBeNull()
  expect(editor.previewProperty(lease!, { color: '#22c55e' })).toBe('preview')

  // Live preview already updates both main component and instance pixels to #22C55E + CJK text.
  const rgbaPreview = renderPageRgba(editor.state.doc, pageId)
  const previewMain = countRegionColors(rgbaPreview, mainBox)
  const previewInst = countRegionColors(rgbaPreview, instBox)
  expect(previewMain.green22c55e).toBeGreaterThan(5000)
  expect(previewMain.indigoGlyph).toBeGreaterThan(400)
  expect(previewInst.green22c55e).toBe(previewMain.green22c55e)
  expect(previewInst.indigoGlyph).toBe(previewMain.indigoGlyph)

  expect(editor.commitProperty(lease!)).toBe('committed')

  // Verify incremental patch path on VectorEngine produces identical pixels to full load.
  renderer.load_document(JSON.stringify(snapBeforeFill))
  renderer.apply_document_patch_with_damage(
    JSON.stringify(documentPatch(snapBeforeFill, editor.state.doc)),
  )
  const rgbaPatched = new Uint8Array(
    renderer.render_rgba(
      JSON.stringify({
        pageId,
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: false,
        grid: false,
      }),
    ),
  )
  const rgbaCommitted = renderPageRgba(editor.state.doc, pageId)
  expect(Buffer.from(rgbaPatched).equals(Buffer.from(rgbaCommitted))).toBe(true)
  const committedMain = countRegionColors(rgbaCommitted, mainBox)
  const committedInst = countRegionColors(rgbaCommitted, instBox)
  expect(committedInst.green22c55e).toBe(committedMain.green22c55e)
  expect(committedInst.indigoGlyph).toBe(committedMain.indigoGlyph)

  // 5. Creating another new instance when main component is ALREADY #22C55E immediately draws green + glyphs.
  const secondInstanceId = editor.insertComponent(mainId, { x: 122, y: 140 })
  const secondBox = { x: 122, y: 140, width: 240, height: 32 }
  const rgbaWithSecond = renderPageRgba(editor.state.doc, pageId)
  const secondStats = countRegionColors(rgbaWithSecond, secondBox)
  expect(secondStats.green22c55e).toBe(committedMain.green22c55e)
  expect(secondStats.indigoGlyph).toBe(committedMain.indigoGlyph)
  expect(secondInstanceId).toBeTruthy()

  // 6. Updating main component fill again (#16A34A -> #22C55E) updates all instances and keeps glyphs.
  editor.updateProperties([mainId], (n) => {
    n.fills[0].color = '#16a34a'
  }, '修改填充')
  const rgbaRecolored = renderPageRgba(editor.state.doc, pageId)
  const recoloredMain = countRegionColors(rgbaRecolored, mainBox)
  const recoloredInst = countRegionColors(rgbaRecolored, instBox)
  expect(recoloredMain.green16a34a).toBeGreaterThan(5000)
  expect(recoloredInst.green16a34a).toBe(recoloredMain.green16a34a)
  expect(recoloredInst.indigoGlyph).toBe(recoloredMain.indigoGlyph)

  editor.updateProperties([mainId], (n) => {
    n.fills[0].color = '#22c55e'
  }, '修改填充')
  const rgbaBeforeSave = renderPageRgba(editor.state.doc, pageId)

  // 7. Save to .fd binary format and reopen: structure and rendered pixels remain identical.
  const fdBytes = forma_encode_json(JSON.stringify(editor.authoredDocument))
  const decodedJson = forma_decode_json(fdBytes)
  const reopenedDoc = prepareDocumentJsonForEditing(decodedJson)
  expect(() => admitDocumentSync(reopenedDoc)).not.toThrow()
  const reopenedEditor = new Editor(reopenedDoc)
  expect(reopenedEditor.state.doc).toEqual(editor.state.doc)
  const rgbaAfterReopen = renderPageRgba(reopenedEditor.state.doc, pageId)
  expect(Buffer.from(rgbaAfterReopen).equals(Buffer.from(rgbaBeforeSave))).toBe(true)
})

test('instance appended after a later open page mask chain breaks the chain and preserves maskChain across main edits', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const editor = new Editor(blank('Later mask chain'))
  const pageId = editor.state.page
  editor.set({ view: { x: 38, y: 38, zoom: 1 } })

  // Main component is created BEFORE any mask chain exists, so main.maskChain is undefined.
  const hello = node('text', 10, 10, 240, 32)
  hello.text = 'Hello 中文'
  hello.fontSize = 28
  hello.fills = [paint('#818cf8')]
  editor.change('添加文字', (d) => {
    d.nodes[hello.id] = hello
    d.pages[0].children.push(hello.id)
  })
  editor.select([hello.id])
  const mainId = editor.createComponent()
  expect(editor.state.doc.nodes[mainId].maskChain).toBeUndefined()

  // Now create an open sibling mask chain at (10, 55) on page.children AFTER mainId.
  const maskShape = node('rectangle', 10, 55, 80, 30)
  maskShape.mask = true
  maskShape.maskType = 'alpha'
  maskShape.maskChain = 'start'
  const maskedShape = node('rectangle', 10, 55, 160, 30)
  maskedShape.fills = [paint('#ef4444')]
  editor.change('添加页面蒙版对', (d) => {
    d.schemaVersion = Math.max(d.schemaVersion, 4) as typeof d.schemaVersion
    d.nodes[maskShape.id] = maskShape
    d.nodes[maskedShape.id] = maskedShape
    d.pages[0].children.push(maskShape.id, maskedShape.id)
  })

  // Insert an instance of mainId onto page.children at (122, 102):
  // mainId has maskChain === undefined, so the instance itself must carry and retain maskChain: 'break'.
  const instanceId = editor.insertComponent(mainId)
  expect(editor.state.doc.nodes[instanceId].maskChain).toBe('break')

  editor.updateProperties([mainId], (n) => {
    n.fills = [paint('#22c55e')]
  }, '主组件改绿')
  expect(editor.state.doc.nodes[instanceId].maskChain).toBe('break')

  const rgba = renderPageRgba(editor.state.doc, pageId)
  const mainStats = countRegionColors(rgba, { x: 10, y: 10, width: 240, height: 32 })
  const instStats = countRegionColors(rgba, { x: 122, y: 102, width: 240, height: 32 })
  expect(instStats.green22c55e).toBeGreaterThan(5000)
  expect(instStats.green22c55e).toBe(mainStats.green22c55e)
  expect(instStats.indigoGlyph).toBe(mainStats.indigoGlyph)
  // Masked shape outside maskShape (x: 100..160, y: 55..85) stays clipped!
  expect(countRegionColors(rgba, { x: 100, y: 55, width: 60, height: 30 }).nonBackground).toBe(0)
})

test('container mask groups stay intact and nested instances do not inherit top-level maskChain', () => {
  const doc = blank('Container mask group')
  doc.schemaVersion = 4
  const group = node('group', 10, 10, 200, 100)
  const mask = node('rectangle', 0, 0, 60, 60)
  mask.mask = true
  mask.maskType = 'alpha'
  mask.maskChain = 'start'
  const clipped = node('rectangle', 0, 0, 150, 60)
  clipped.fills = [paint('#22c55e')]
  group.children = [mask.id, clipped.id]
  const host = node('frame', 220, 10, 200, 100)
  for (const n of [group, mask, clipped, host]) doc.nodes[n.id] = n
  doc.pages[0].children = [group.id, host.id]

  // Wrapping `clipped` inside `group` must NOT inject maskChain: 'break' into an intentional mask group.
  const innerComp = Components.createMain(doc, [clipped.id], doc.pages[0].id)
  expect(doc.nodes[innerComp].maskChain).toBeUndefined()

  // A top-level main component with maskChain: 'break' must not leak maskChain onto nested container instances.
  const topText = node('text', 10, 130, 120, 32)
  topText.text = 'Nested'
  const topMask = node('rectangle', 10, 130, 40, 32)
  topMask.mask = true
  topMask.maskType = 'alpha'
  topMask.maskChain = 'start'
  doc.nodes[topMask.id] = topMask
  doc.nodes[topText.id] = topText
  doc.pages[0].children.push(topMask.id, topText.id)
  const topComp = Components.createMain(doc, [topText.id], doc.pages[0].id)
  expect(doc.nodes[topComp].maskChain).toBe('break')

  const nestedInst = Components.insertInstance(doc, topComp, doc.pages[0].id, { x: 230, y: 20 }, host.id)
  expect(doc.nodes[nestedInst].maskChain).toBeUndefined()

  const editor = new Editor(doc)
  expect(editor.state.doc.nodes[nestedInst].maskChain).toBeUndefined()
  const rgba = renderPageRgba(editor.state.doc)
  // `innerComp` inside `group` is still clipped outside `mask` (x: 100..150, y: 10..70 -> 0 green pixels).
  expect(countRegionColors(rgba, { x: 100, y: 15, width: 50, height: 40 }).green22c55e).toBe(0)
})
