import { afterEach, expect, test } from 'vitest'
import { defaultColorSettings } from './color'
import { emptySystem, uninstallLibrary } from './design-system'
import { Editor } from './engine'
import { exportFramesToPdfBook } from './export-frames-pdf'
import {
  formatLayerExportPath,
  pdfVectorIssues,
  setSketchFrameFillIncludedInExport,
  setSliceExportGroupContentsOnly,
  sliceExportTarget,
  sliceRegionTarget,
} from './export-metadata'
import { exportPdfVector } from './export'
import { layerExportNamingSetting, nextFigmaExportSuffix } from './layer-export-choices'
import { renderHistoryPixelDiff } from './history-pixel-diff'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, validateDocument } from './model'
import {
  copyProperties,
  pasteImageAsFill,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import { unlinkAsset } from './sketch-library-links'
import { colorPlan, replaceDocumentColors } from './sketch-find-color'
import { createSketchSwatch } from './sketch-swatch'
import { removeSwatches } from './SketchSwatchActions'
import { sketchCssAttributes } from './automation/export'
import { previewAlignment } from './alignment-availability'
import { sourceSubtreeEdits } from './source-scene-patch'

afterEach(() => interfacePreference.reset())

const pdfContent = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')

test('#5262 duplicated layers with prototype interactions commit through sourceSubtreeEdits', () => {
  const doc = blank('Prototype duplicate')
  doc.schemaVersion = 41
  const group = node('frame', 0, 0, 320, 240)
  const target = node('frame', 0, 0, 100, 100)
  const layer = node('rectangle', 20, 20, 80, 60)
  layer.fills = [paint('#112233')]
  group.children = [layer.id, target.id]
  doc.nodes = { [group.id]: group, [target.id]: target, [layer.id]: layer }
  doc.pages[0].children = [group.id]
  doc.prototype = {
    interactions: {
      [layer.id]: [{
        trigger: 'click',
        delayMs: 0,
        actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }],
      }],
    },
  }
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    editor.select([layer.id])
    editor.duplicate()
    const after = editor.authoredDocument
    const copyId = editor.state.selection[0]
    expect(copyId).not.toBe(layer.id)
    const wire = sourceSubtreeEdits(before, after, group.id)
    expect(wire).toMatchObject({
      subtree: { [copyId]: { id: copyId } },
      prototypeInteractions: {
        [layer.id]: before.prototype!.interactions[layer.id],
        [copyId]: before.prototype!.interactions[layer.id],
      },
    })
    // The target is an owned existing child, so editing its interaction is
    // valid in the current source-subtree protocol.
    const edited = {
      ...after,
      nodes: { ...after.nodes },
      prototype: {
        ...after.prototype!,
        interactions: {
          ...after.prototype!.interactions,
          [target.id]: [{ trigger: 'click', delayMs: 0, actions: [{ kind: 'back' }] }],
        },
      },
    } as typeof after
    expect(sourceSubtreeEdits(before, edited, group.id)).toMatchObject({
      subtree: { [copyId]: { id: copyId } },
      nodePatches: { [target.id]: { set: {} } },
      prototypeInteractions: edited.prototype!.interactions,
    })
    // A source that belongs to neither snapshot is still rejected.
    const outside = node('frame', 0, 0, 10, 10)
    const outsideEdit = {
      ...edited,
      prototype: {
        ...edited.prototype!,
        interactions: {
          ...edited.prototype!.interactions,
          [outside.id]: [{ trigger: 'click', delayMs: 0, actions: [{ kind: 'back' }] }],
        },
      },
    } as typeof after
    expect(() => sourceSubtreeEdits(before, outsideEdit, group.id)).toThrow()
  } finally {
    editor.dispose()
  }
})

test('#5262 vector PDF and PDF book omit frame fills with Include fill in exports false', async () => {
  const doc = blank('Omit fills')
  doc.schemaVersion = 10
  const frame = node('frame', 0, 0, 100, 80)
  const child = node('rectangle', 10, 10, 20, 20)
  frame.clip = true
  frame.fills = [paint('#ff0000')]
  child.fills = [paint('#0000ff')]
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  setSketchFrameFillIncludedInExport(doc, frame, false)
  const single = await exportPdfVector(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [frame.id] })
  expect(single.fallback).toBeUndefined()
  const singleContent = pdfContent(new Uint8Array(await single.blob.arrayBuffer()))
  expect(singleContent).not.toContain('1 0 0 rg')
  expect(singleContent).toContain('0 0 1 rg')
  const book = await exportFramesToPdfBook(doc, { frameIds: [frame.id], pageId: doc.pages[0].id })
  const bookContent = pdfContent(new Uint8Array(await book.blob.arrayBuffer()))
  expect(bookContent).not.toContain('1 0 0 rg')
  expect(bookContent).toContain('0 0 1 rg')
})

test('#5262 pdfVectorIssues transforms rotated slices and filters group-only slices', () => {
  const doc = blank('Slice preflight')
  doc.schemaVersion = 10
  const slice = node('slice', 0, 0, 100, 100)
  const angle = Math.PI / 4
  slice.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 500, 500]
  const shadow = node('rectangle', 0, 0, 50, 50)
  shadow.effects = [effect('shadow')]
  doc.nodes = { [slice.id]: slice, [shadow.id]: shadow }
  doc.pages[0].children = [slice.id, shadow.id]
  const target = sliceExportTarget(doc, slice.id)
  expect(target.transform).toBeDefined()
  expect(pdfVectorIssues(doc, doc.pages[0].id, target)).toEqual([])

  const grouped = blank('Group slice preflight')
  grouped.schemaVersion = 10
  const group = node('frame', 0, 0, 300, 300)
  group.fills = []
  const groupSlice = node('slice', 50, 50, 100, 100)
  const groupContent = node('rectangle', 60, 60, 40, 40)
  groupContent.fills = [paint('#00cc00')]
  group.children = [groupSlice.id, groupContent.id]
  const outsideShadow = node('rectangle', 50, 50, 100, 100)
  outsideShadow.effects = [effect('shadow')]
  grouped.nodes = {
    [group.id]: group,
    [groupSlice.id]: groupSlice,
    [groupContent.id]: groupContent,
    [outsideShadow.id]: outsideShadow,
  }
  grouped.pages[0].children = [group.id, outsideShadow.id]
  setSliceExportGroupContentsOnly(grouped, groupSlice, true)
  const groupTarget = sliceExportTarget(grouped, groupSlice.id)
  expect(groupTarget.groupNodeId).toBe(group.id)
  expect(pdfVectorIssues(grouped, grouped.pages[0].id, groupTarget)).toEqual([])
  expect(sliceRegionTarget(grouped, groupTarget.bounds, {
    selectedSliceId: groupSlice.id,
    hasGroup: true,
    groupOnly: true,
    backgroundColor: '#00ff00',
    format: 'jpeg',
  }).backgroundColor).toBe('#00ff00')
})

test('#5262 prefix naming avoids @2x/@512w suffix duplication', () => {
  expect(nextFigmaExportSuffix('', { unit: 'x', value: 1 }, { unit: 'x', value: 2 }, 'prefix')).toBe('')
  expect(nextFigmaExportSuffix('@2x', { unit: 'x', value: 2 }, { unit: 'x', value: 1 }, 'prefix')).toBe('')
  expect(layerExportNamingSetting({ format: 'png', scale: 1, suffix: '' }, { unit: 'w', value: 512 }, false, 'png', 'prefix'))
    .toMatchObject({ suffix: '512w_' })
  expect(formatLayerExportPath('Button', { format: 'png', scale: 2, suffix: '@2x' }, 'prefix')).toBe('2x_Button.png')
  expect(formatLayerExportPath('Button', layerExportNamingSetting({ format: 'png', scale: 1, suffix: '' }, { unit: 'w', value: 512 }, false, 'png', 'prefix'), 'prefix')).toBe('512w_Button.png')
})

test('#5262 Copy CSS Attributes replaces only bound properties without hex substring corruption', () => {
  const doc = blank('Copy CSS bindings')
  doc.schemaVersion = 12
  const system = emptySystem()
  system.collections.brand = { name: 'Brand', modes: ['Default'], defaultMode: 'Default' }
  system.variables.brand = {
    name: 'Brand', collection: 'brand', kind: 'color', values: { Default: '#112233' },
    codeSyntax: { WEB: 'var(--brand)' },
  }
  doc.designSystem = system
  const shape = node('rectangle', 0, 0, 100, 80)
  shape.fills = [paint('#112233')]
  shape.bindings = { 'fills.0.color': 'brand' }
  shape.strokes = [{ id: 's', width: 2, align: 'center', cap: 'butt', join: 'miter', miterLimit: 4, dash: '', dashOffset: 0, visible: true, paint: { ...paint('#112233'), id: 'sp' } }]
  shape.effects = [{ ...effect('shadow'), color: '#112233' }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const css = sketchCssAttributes(doc, doc.pages[0].id, [shape.id]).text
  expect(css).toContain('background-color: var(--brand);')
  expect(css).toContain('border: 2px solid #112233;')
  expect(css).toMatch(/box-shadow: [^\n]*#112233/)

  const short = blank('Short hex boundary')
  short.schemaVersion = 12
  const shortShape = node('rectangle', 0, 0, 40, 40)
  shortShape.fills = [paint('#ffffff')]
  shortShape.strokes = [{ id: 's', width: 1, align: 'center', cap: 'butt', join: 'miter', miterLimit: 4, dash: '', dashOffset: 0, visible: true, paint: { ...paint('#ffffff'), id: 'sp' } }]
  short.designSystem = {
    ...emptySystem(),
    collections: { c: { name: 'C', modes: ['Default'], defaultMode: 'Default' } },
    variables: { c: { name: 'C', collection: 'c', kind: 'color', values: { Default: '#ffffff' }, codeSyntax: { WEB: 'var(--white)' } } },
  }
  shortShape.bindings = { 'fills.0.color': 'c' }
  short.nodes[shortShape.id] = shortShape
  short.pages[0].children = [shortShape.id]
  const shortCss = sketchCssAttributes(short, short.pages[0].id, [shortShape.id]).text
  expect(shortCss).toMatch(/border: 1px solid #ffffff;/)
})

test('#5262 external library cleanup, unlink style sync, P3 swatches, alias removal and 8-digit find color', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const libraryId = '12345678-1234-4123-8123-123456789abc'
  const libDoc = blank('Library cleanup')
  const system = emptySystem()
  system.libraries[libraryId] = { name: 'Lib', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
  const otherLibrary = '22345678-1234-4123-8123-123456789abc'
  system.sketchContainers = {
    foreignSwatches: [
      { libraryID: libraryId.toUpperCase(), remoteSwatchID: 'r1', localSwatch: { do_objectID: 'w1', name: 'A', value: {} } },
      { libraryID: otherLibrary, remoteSwatchID: 'r2', localSwatch: { do_objectID: 'w2', name: 'B', value: {} } },
    ],
    sketchSwatchVariables: { [`${libraryId}/a`]: 'w1', [`${otherLibrary}/b`]: 'w2' },
    sharedStyleFidelity: { [`${libraryId}/style`]: { model: {} }, [`${otherLibrary}/style`]: { model: {} } },
  }
  libDoc.designSystem = system
  uninstallLibrary(libDoc, libraryId)
  const containers = libDoc.designSystem?.sketchContainers as Record<string, unknown> | undefined
  expect(containers?.foreignSwatches).toEqual([expect.objectContaining({ libraryID: otherLibrary })])
  expect(containers?.sketchSwatchVariables).toEqual({ [`${otherLibrary}/b`]: 'w2' })
  expect(containers?.sharedStyleFidelity).toEqual({ [`${otherLibrary}/style`]: { model: {} } })

  // Unlink & Update Style syncs non-overridden sibling visuals.
  const linkedDoc = blank('Unlink style')
  linkedDoc.schemaVersion = 26
  const linkedSystem = emptySystem()
  const styleKey = `${libraryId}/shared`
  linkedSystem.styles[styleKey] = { kind: 'paint', name: 'Shared', value: [paint('#ff0000')], strokes: [], effects: [] }
  linkedDoc.designSystem = linkedSystem
  const source = node('rectangle', 0, 0, 40, 40)
  source.fills = [paint('#00ff00')]
  source.styleRefs = { fills: styleKey }
  source.sketchLayerStyleOverridden = true
  const sibling = node('rectangle', 60, 0, 40, 40)
  sibling.fills = [paint('#ff0000')]
  sibling.styleRefs = { fills: styleKey }
  linkedDoc.nodes = { [source.id]: source, [sibling.id]: sibling }
  linkedDoc.pages[0].children = [source.id, sibling.id]
  const linkedEditor = new Editor(linkedDoc)
  try {
    const base = linkedEditor.authoredDocument
    const resultId = unlinkAsset(linkedEditor, base, { library: libraryId, category: 'layer', id: styleKey, remote: 'shared' }, source.id)
    expect(resultId).toBeTruthy()
    expect(linkedEditor.authoredDocument.nodes[source.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(linkedEditor.authoredDocument.nodes[sibling.id].fills[0].color).toBe('#00ff00')
  } finally {
    linkedEditor.dispose()
  }

  // Display P3 swatches retain their value.
  const p3Doc = blank('P3 swatch')
  p3Doc.schemaVersion = 4
  p3Doc.colorManagement = defaultColorSettings()
  p3Doc.rasterProfile = 'figma'
  createSketchSwatch(p3Doc, 'P3Red', 'color(display-p3 1 0 0)')
  const swatch = (p3Doc.designSystem!.sketchContainers!.sharedSwatches as { objects: { name: string; value?: { colorSpace?: string; red?: number } }[] }).objects
  expect(swatch.find(entry => entry.name === 'P3Red')?.value).toMatchObject({ _class: 'color', colorSpace: 'display-p3', red: 1, green: 0, blue: 0, alpha: 1 })

  // Aliased swatch deletion resolves the alias instead of committing "[object Object]".
  const aliasDoc = blank('Alias swatch')
  const a = createSketchSwatch(aliasDoc, 'Red', '#ee0000')
  const b = createSketchSwatch(aliasDoc, 'Alias', '#ee0000')
  aliasDoc.designSystem!.variables[b].values.Default = { alias: a }
  const box = node('rectangle', 0, 0, 30, 30)
  box.fills = [paint('#ee0000')]
  box.bindings = { 'fills.0.color': b }
  aliasDoc.nodes[box.id] = box
  aliasDoc.pages[0].children = [box.id]
  const aliasEditor = new Editor(aliasDoc)
  try {
    expect(removeSwatches(aliasEditor, aliasEditor.authoredDocument, [{ id: b, name: 'Alias', color: '#ee0000' }])).toBe(true)
    expect(aliasEditor.authoredDocument.nodes[box.id].fills[0].color).toBe('#ee0000')
    expect(aliasEditor.authoredDocument.nodes[box.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(aliasEditor.authoredDocument.designSystem?.variables[b]).toBeUndefined()
    expect(aliasEditor.authoredDocument.designSystem?.variables[a]).toBeDefined()
  } finally {
    aliasEditor.dispose()
  }

  // Find and replace color accepts an 8-digit replacement hex and commits.
  const findDoc = blank('Find alpha')
  const target = node('rectangle', 0, 0, 40, 40)
  target.fills = [paint('#ff0000')]
  findDoc.nodes[target.id] = target
  findDoc.pages[0].children = [target.id]
  const options = {
    find: { color: '#ff0000', opacity: 1 },
    replace: { color: '#ff000080', opacity: 1 },
    allOpacities: false,
    preserveOpacity: false,
  }
  expect(colorPlan(findDoc, options).changes).toHaveLength(1)
  const findEditor = new Editor(findDoc)
  try {
    expect(replaceDocumentColors(findEditor, findEditor.authoredDocument, options)).toBe(true)
    const color = findEditor.authoredDocument.nodes[target.id].fills[0].color
    expect(color).not.toBe('#ff000080')
    expect(color).toMatch(/^color\(srgb 1 0 0 \/ 0\.50/)
  } finally {
    findEditor.dispose()
  }
})

test('#5262 selective paste marks linked style overrides and fd-raster image fills work', async () => {
  const doc = blank('Selective paste')
  doc.schemaVersion = 26
  const system = emptySystem()
  system.styles.shared = { kind: 'paint', name: 'Shared', value: [paint('#ff0000')], strokes: [], effects: [] }
  doc.designSystem = system
  const source = node('rectangle', 0, 0, 40, 40)
  source.fills = [paint('#00cc00')]
  const target = node('rectangle', 60, 0, 40, 40)
  target.fills = [paint('#ff0000')]
  target.styleRefs = { fills: 'shared' }
  doc.nodes = { [source.id]: source, [target.id]: target }
  doc.pages[0].children = [source.id, target.id]
  const packet = readProperties(copyProperties(doc, source.id, 'fills'))
  const editor = new Editor(doc)
  try {
    const result = editor.change('paste fills', draft => {
      pasteSelectiveProperties(draft, [target.id], packet, 'fills-append')
    })
    expect(result.status).toBe('committed')
    const pasted = editor.authoredDocument.nodes[target.id]
    expect(pasted.sketchLayerStyleOverridden).toBe(true)
    expect(pasted.fills.at(-1)?.color).toBe('#00cc00')
  } finally {
    editor.dispose()
  }

  const rasterRef = 'fd-raster:11111111-2222-3333-4444-555555555555'
  const rasterDoc = blank('Raster fill')
  rasterDoc.schemaVersion = 4
  rasterDoc.designSystem = {
    ...emptySystem(),
    rasterAssets: { [rasterRef]: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' },
  }
  const rasterTarget = node('rectangle', 0, 0, 30, 30)
  rasterDoc.nodes[rasterTarget.id] = rasterTarget
  rasterDoc.pages[0].children = [rasterTarget.id]
  pasteImageAsFill(rasterDoc, [rasterTarget.id], rasterRef)
  expect(rasterDoc.nodes[rasterTarget.id].fills.at(-1)?.image).toBe(rasterRef)
  validateDocument(rasterDoc)
})

test('#5262 history pixel diff requests 8-bit PNG for managed P3 documents and Option alignment previews inside a group', async () => {
  const before = blank('P3 history')
  before.schemaVersion = 10
  before.colorManagement = defaultColorSettings()
  before.rasterProfile = 'figma'
  const frame = node('frame', 0, 0, 32, 32)
  const fill = node('rectangle', 0, 0, 32, 32)
  fill.fills = [paint('color(display-p3 1 0 0)')]
  frame.children = [fill.id]
  before.nodes = { [frame.id]: frame, [fill.id]: fill }
  before.pages[0].children = [frame.id]
  const after = structuredClone(before)
  after.nodes[fill.id].fills = [paint('color(display-p3 0 0 1)')]
  const diff = await renderHistoryPixelDiff({
    before,
    after,
    pageId: before.pages[0].id,
    bounds: { x: 0, y: 0, width: 32, height: 32 },
    scale: 1,
  })
  expect(diff.width).toBe(32)
  expect(diff.changedPixels).toBeGreaterThan(0)

  interfacePreference.set({ uiMode: 'sketch' })
  const alignDoc = blank('Option align')
  const outer = node('frame', 0, 0, 300, 200)
  const group = node('group', 0, 0, 300, 200)
  const child = node('rectangle', 10, 20, 40, 30)
  group.children = [child.id]
  outer.children = [group.id]
  alignDoc.nodes = { [outer.id]: outer, [group.id]: group, [child.id]: child }
  alignDoc.pages[0].children = [outer.id]
  const editor = new Editor(alignDoc)
  try {
    editor.select([child.id])
    previewAlignment(editor, 'x', 'start', true)
    expect(editor.liveArrangement).not.toBeNull()
    expect(editor.liveArrangement?.patches[child.id]).toBeDefined()
  } finally {
    editor.dispose()
  }
})
