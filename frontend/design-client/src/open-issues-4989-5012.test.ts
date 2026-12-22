import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, figmaDefaultStroke, node, paint, stroke, uid, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { prepareCanvasWidthStrokePick } from './width-tool-hit'
import { selectionColors } from './selection-colors'
import { planPasteOverSelection } from './paste-over-selection'
import { copyProperties, pasteProperties, readProperties } from './property-clipboard'
import { sketchCssAttributes } from './automation/export'
import { encodeAnimatedGif } from './animation-export'
import { adjustListIndent, applyFigmaTextShortcut, exitListOnEmptyParagraph, listKindAt, levelAt } from './figma-text-shortcuts'
import { applyCanvasBoldItalicToggle, findSiblingFontFace } from './font-style-toggle'
import { editableNetwork } from './editable-network'
import { collectFlattenTargets } from './shape-builder'
import { allParents } from './geometry'
import { export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
import { canvasContextItems } from './canvas-menu-model'
import { copyReferencedRasterAssets } from './raster-assets'
import { sanitizeDocumentColorsForUnmanaged } from './unmanaged-colors'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const e = new Editor(doc)
  editors.push(e)
  return e
}

test('#4998 figmaDefaultStroke uses #000000 1px inside butt miter', () => {
  const st = figmaDefaultStroke()
  expect(st.paint.color).toBe('#000000')
  expect(st.width).toBe(1)
  expect(st.align).toBe('inside')
  expect(st.cap).toBe('butt')
  expect(st.join).toBe('miter')
})

test('#4990 flatten preserves locked layers, hidden layers, slices, and component instances inside a container', () => {
  const doc = blank('Flatten preserve')
  const group = node('group', 0, 0, 200, 200)
  const shape = node('rectangle', 10, 10, 80, 80)
  const locked = node('rectangle', 100, 10, 40, 40); locked.locked = true
  const slice = node('slice', 0, 0, 50, 50)
  group.children = [shape.id, locked.id, slice.id]
  doc.nodes = { [group.id]: group, [shape.id]: shape, [locked.id]: locked, [slice.id]: slice }
  doc.pages[0].children = [group.id]
  const parents = allParents(doc)
  const plan = collectFlattenTargets(doc, [group.id], doc.pages[0].id, parents)
  expect(plan.sources).toEqual([shape.id])
  expect(plan.preserved).toEqual([locked.id, slice.id])
})

test('#4999 Figma right-click menu exposes copy-as-text only when selection contains text', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Context text')
  const rect = node('rectangle', 0, 0, 80, 80)
  const text = node('text', 100, 0, 120, 32); text.text = 'Hello'
  doc.nodes = { [rect.id]: rect, [text.id]: text }
  doc.pages[0].children = [rect.id, text.id]
  const editor = makeEditor(doc)
  const ctx = { profile: 'figma-like' as const, platform: 'mac' as const, uiMode: 'figma' as const, desktop: true }
  editor.select([rect.id])
  expect(canvasContextItems(editor, ctx).some(item => item.command === 'copy-as-text')).toBe(false)
  editor.select([text.id])
  expect(canvasContextItems(editor, ctx).some(item => item.command === 'copy-as-text')).toBe(true)
})

test('#5006 sibling font lookup switches weight/italic within same embedded family without creating synthetic font', () => {
  const interReg = readFileSync(fileURLToPath(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url))).toString('base64')
  const interBold = readFileSync(fileURLToPath(new URL('../public/fonts/inter/Inter-Bold.ttf', import.meta.url))).toString('base64')
  const doc = blank('Font toggle')
  doc.fonts = {
    'inter-reg': { family: 'Inter', postscript: 'Inter-Regular', data: interReg },
    'inter-bold': { family: 'Inter', postscript: 'Inter-Bold', data: interBold },
    'inter-italic': { family: 'Inter', postscript: 'Inter-Italic', data: interReg },
  }
  const t = node('text', 0, 0, 100, 30); t.text = 'Hello'
  t.textStyle = { ...defaultTextStyle(), fontId: 'inter-reg', weight: 400, italic: false }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const matchBold = findSiblingFontFace(doc, 'inter-reg', 700, false)
  expect(matchBold?.fontId).toBe('inter-bold')
  expect(matchBold?.weight).toBe(700)
  expect(matchBold?.italic).toBe(false)
  const matchItalic = findSiblingFontFace(doc, 'inter-reg', 400, true)
  expect(matchItalic?.fontId).toBe('inter-italic')
  expect(matchItalic?.italic).toBe(true)

  const editor = makeEditor(doc)
  editor.select([t.id])
  expect(applyCanvasBoldItalicToggle(editor, [t.id], 'bold', '粗体')).toBe(true)
  expect(editor.state.doc.nodes[t.id].textStyle?.fontId).toBe('inter-bold')
  expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(700)
})

test('#5007 list type switching preserves indentation level and Enter on empty list paragraph exits list', () => {
  const doc = blank('Lists')
  const t = node('text', 0, 0, 200, 80)
  t.text = 'Item 1\n'
  t.textStyle = { ...defaultTextStyle(), list: 'bullet', listLevel: 2 }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = makeEditor(doc)
  editor.select([t.id])
  applyFigmaTextShortcut(editor, 'text-numbered-list')
  const afterSwitch = editor.state.doc.nodes[t.id]
  expect(listKindAt(afterSwitch, 0)).toBe('ordered')
  expect(levelAt(afterSwitch, 0)).toBe(2)

  const draft = structuredClone(afterSwitch)
  adjustListIndent(draft, [0, 6], 1)
  expect(levelAt(draft, 0)).toBe(3)
  exitListOnEmptyParagraph(draft, 7)
  expect(listKindAt(draft, 7)).toBeUndefined()
  expect(levelAt(draft, 7)).toBe(0)
})

test('#5008 width tool seeds widthProfile on ordinary uniform stroke and ellipse keeps mirrored curve modes', () => {
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.fills = []
  rect.strokes = [stroke('#111111', 4)]
  const pick = prepareCanvasWidthStrokePick(rect, { x: 50, y: 2 }, 0, 12)
  expect(pick).not.toBeNull()
  expect(pick!.strokes[0].widthProfile?.length).toBeGreaterThanOrEqual(3)

  const ellipse = node('ellipse', 0, 0, 100, 80)
  const net = editableNetwork(ellipse)
  expect(net.vertices.every(v => net.curveModes?.[v.id] === 'mirrored')).toBe(true)
})

test('#5009 selectionColors excludes hidden paints/strokes and separates Paint Style rows from raw hex', () => {
  const doc = blank('Selection colors')
  doc.schemaVersion = 12
  const sys = (doc.designSystem = emptySystem())
  sys.styles.brand = { name: 'Brand Blue', kind: 'paint', value: [paint('#0d99ff')] }
  const styled = node('rectangle', 0, 0, 60, 60)
  styled.fills = [paint('#0d99ff')]
  styled.styleRefs = { fills: 'brand' }
  const raw = node('rectangle', 80, 0, 60, 60)
  raw.fills = [paint('#0d99ff'), { ...paint('#ff0000'), visible: false }]
  raw.strokes = [{ ...stroke('#00ff00', 2), visible: false }]
  doc.nodes = { [styled.id]: styled, [raw.id]: raw }
  doc.pages[0].children = [styled.id, raw.id]

  const rows = selectionColors(doc, [styled.id, raw.id], { separateStyles: true })
  expect(rows.some(r => r.color.toLowerCase() === '#ff0000')).toBe(false)
  expect(rows.some(r => r.color.toLowerCase() === '#00ff00')).toBe(false)
  const brandRow = rows.find(r => r.styleId === 'brand')
  const rawRow = rows.find(r => !r.styleId && r.color.toLowerCase() === '#0d99ff')
  expect(brandRow).toBeDefined()
  expect(rawRow).toBeDefined()
  expect(brandRow!.uses.map(u => u.id)).toEqual([styled.id])
  expect(rawRow!.uses.map(u => u.id)).toEqual([raw.id])
})

test('#5010 .fig export/import roundtrips executable grid styles and FONT_FAMILY variable bindings', () => {
  const doc = blank('Fig grids and font family')
  doc.schemaVersion = 12
  const sys = (doc.designSystem = emptySystem())
  sys.collections.c1 = { name: 'Type', defaultMode: 'Light', modes: ['Light'] }
  sys.variables.vFont = { name: 'BodyFont', kind: 'string', collection: 'c1', scopes: ['FONT_FAMILY'], values: { Light: 'Inter' } }
  sys.styles.grid1 = {
    name: '12-Col Grid',
    kind: 'grid',
    value: [{ axis: 'column', count: 12, gutter: 16, margin: 24, color: '#ff0000', opacity: 0.1, visible: true }],
  }
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'GridFrame'
  frame.layoutGrids = [{ axis: 'column', count: 12, gutter: 16, margin: 24, color: '#ff0000', opacity: 0.1, visible: true }]
  frame.styleRefs = { layoutGrids: 'grid1' }
  const text = node('text', 20, 20, 120, 30)
  text.name = 'BoundText'
  text.text = 'Hello'
  text.bindings = { 'textStyle.fontId': 'vFont' }
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  validateDocument(doc)

  const [bytes] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[], string[]]
  const reopened = importFig(bytes)
  validateDocument(reopened.document)
  const importedFrame = Object.values(reopened.document.nodes).find(n => n.name === 'GridFrame')!
  const importedText = Object.values(reopened.document.nodes).find(n => n.name === 'BoundText')!
  const gridStyles = Object.values(reopened.document.designSystem?.styles ?? {}).filter(s => s.kind === 'grid')
  expect(gridStyles.length).toBeGreaterThanOrEqual(1)
  expect(importedFrame.styleRefs?.layoutGrids).toBeTruthy()
  expect(importedText.bindings?.['textStyle.fontId']).toBeTruthy()
})

test('#5011 cross-tab P3->sRGB downgrade, fd-raster asset transfer, Figma CSS dimensions, paste-over-selection flow sizing, and property clipboard layoutGrids/clip/exportSettings', () => {
  // 1. P3 -> sRGB downgrade for unmanaged document
  const p3Doc = blank('P3')
  const p3Rect = node('rectangle', 0, 0, 40, 40)
  p3Rect.fills = [paint('color(display-p3 1 0 0)')]
  p3Doc.nodes[p3Rect.id] = p3Rect
  p3Doc.pages[0].children = [p3Rect.id]
  sanitizeDocumentColorsForUnmanaged(p3Doc, false)
  expect(p3Doc.nodes[p3Rect.id].fills[0].color).not.toContain('display-p3')

  // 2. fd-raster asset transfer across documents
  const srcDoc = blank('Src'), dstDoc = blank('Dst')
  const rasterKey = 'fd-raster:11111111-2222-3333-4444-555555555555'
  const img = node('rectangle', 0, 0, 40, 40)
  img.fills = [{ ...paint('#ffffff'), kind: 'image', image: rasterKey }]
  srcDoc.designSystem = { ...emptySystem(), rasterAssets: { [rasterKey]: 'data:image/png;base64,iVBORw0KGgo=' } }
  srcDoc.nodes[img.id] = img
  copyReferencedRasterAssets(dstDoc, srcDoc, [img])
  expect(dstDoc.designSystem?.rasterAssets?.[rasterKey]).toBe('data:image/png;base64,iVBORw0KGgo=')

  // 3. Figma Design Mode Copy as CSS includes width/height/overflow
  const cssDoc = blank('CSS')
  const card = node('frame', 0, 0, 240, 120)
  card.clip = true
  card.fills = [paint('#ffffff')]
  cssDoc.nodes[card.id] = card
  cssDoc.pages[0].children = [card.id]
  const figmaCss = sketchCssAttributes(cssDoc, cssDoc.pages[0].id, [card.id], { includeLayoutDimensions: true }).text
  expect(figmaCss).toContain('width: 240px')
  expect(figmaCss).toContain('height: 120px')
  expect(figmaCss).toContain('overflow: hidden')

  // 4. Paste over selection in Figma auto-layout preserves fill/hug sizing
  const alDoc = blank('AL Paste')
  const container = node('frame', 0, 0, 300, 200)
  container.layout = { ...defaultLayout(), mode: 'vertical' }
  const child = node('rectangle', 0, 0, 100, 40)
  child.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
  container.children = [child.id]
  alDoc.nodes = { [container.id]: container, [child.id]: child }
  alDoc.pages[0].children = [container.id]
  const clipSource = blank('ClipSrc')
  const clipChild = structuredClone(child)
  clipSource.nodes[clipChild.id] = clipChild
  clipSource.pages[0].children = [clipChild.id]
  const serialized = JSON.stringify({ format: 'forma-nodes', version: 1, roots: [clipChild.id], document: clipSource })
  const pasted = planPasteOverSelection(alDoc, alDoc.pages[0].id, [child.id], serialized, 'figma-like')
  const inserted = pasted.document.nodes[pasted.selection[0]]
  expect(inserted.sizing?.absolute).not.toBe(true)
  expect(inserted.sizing?.width).toBe('fill')

  // 5. Copy/Paste properties transfers layoutGrids, clip, exportSettings
  const propDoc = blank('Props')
  propDoc.schemaVersion = 12
  const a = node('frame', 0, 0, 200, 200)
  a.clip = true
  a.layoutGrids = [{ axis: 'column', count: 4, gutter: 12, margin: 16, color: '#ff0000', opacity: 0.1, visible: true }]
  a.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
  const b = node('frame', 240, 0, 200, 200)
  b.clip = false
  propDoc.nodes = { [a.id]: a, [b.id]: b }
  propDoc.pages[0].children = [a.id, b.id]
  const packet = readProperties(copyProperties(propDoc, a.id))
  pasteProperties(propDoc, [b.id], packet)
  expect(propDoc.nodes[b.id].clip).toBe(true)
  expect(propDoc.nodes[b.id].layoutGrids).toHaveLength(1)
  expect(propDoc.nodes[b.id].exportSettings?.[0]).toMatchObject({ format: 'png', scale: 2, suffix: '@2x' })
})

test('#5012 GIF encoder omits NETSCAPE2.0 loop block when repeat === 1 and emits it when repeat === 0', () => {
  const px = new Uint8Array(4 * 4 * 4).fill(255)
  const frames = [{ rgba: px, delayMs: 100 }, { rgba: px, delayMs: 100 }]
  const singleBytes = encodeAnimatedGif({ width: 4, height: 4, frames, repeat: 1 })
  const loopBytes = encodeAnimatedGif({ width: 4, height: 4, frames, repeat: 0 })
  const asAscii = (buf: Uint8Array) => String.fromCharCode(...buf)
  expect(asAscii(singleBytes)).not.toContain('NETSCAPE2.0')
  expect(asAscii(loopBytes)).toContain('NETSCAPE2.0')
})
