import { afterEach, describe, expect, test } from 'vitest'
import { createClip, pose } from './animation'
import { exportAnimationCss, exportAnimationSvgSmil } from './animation-export'
import { planBatchRename, safeRegex } from './batch-rename'
import { commitEditedBitmapToLayer, encodeRgbaToPngDataUrl } from './bitmap-pixel-edit'
import { defaultColorSettings } from './color'
import { createMain, insertInstance } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  applyExportPresetToNode,
  createExportPresetsStore,
  EXPORT_PRESET_FORMATS,
} from './export-presets'
import { rotate } from './geometry'
import {
  canReplaceLayerFindTarget,
  layerFindRegexStatus,
  replaceLayerFindTextDetailed,
} from './layer-find'
import {
  blank,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  type DesignDocument,
} from './model'
import { collectPrintableSheets } from './print-setup'
import {
  copyProperties,
  pasteImageAsFill,
  pasteProperties,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import {
  replaceSelectionColor,
  resetSelectionColorOverrides,
  selectionColors,
  selectionGradients,
} from './selection-colors'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { sizeSelectionToFill } from './sketch-sizing-commands'
import { writeSketchSourceOverrides } from './sketch-source-overrides'
import { createSketchSymbol } from './sketch-symbol'
import { SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.dispose())
})

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function solidPngDataUrl(width: number, height: number): string {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 220
    data[i + 1] = 40
    data[i + 2] = 60
    data[i + 3] = 255
  }
  return encodeRgbaToPngDataUrl(data, width, height)
}

// ---------------------------------------------------------------------------
// Issue #6914: Bitmap crop & Sketch resizeGroupWithoutShear variable unbind
// ---------------------------------------------------------------------------
describe('#6914 bitmap crop and Sketch group size-to-fill unbind dimension variables', () => {
  test('commitEditedBitmapToLayer with crop unbinds width/height variables and keeps cropped bounds', () => {
    const doc = blank('Bitmap crop bound')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.dim = 'Default'
    doc.designSystem.variables['v-w'] = { name: 'W', kind: 'number', collection: 'dim', values: { Default: 200 } }
    doc.designSystem.variables['v-h'] = { name: 'H', kind: 'number', collection: 'dim', values: { Default: 120 } }
    doc.designSystem.variables['v-op'] = { name: 'Op', kind: 'number', collection: 'dim', values: { Default: 0.8 } }

    const img = node('rectangle', 50, 50, 200, 120)
    const imgFill = { ...paint('#ffffff', 'image'), image: solidPngDataUrl(40, 20), fit: 'cover' as const }
    img.fills = [imgFill]
    img.bindings = { width: 'v-w', height: 'v-h', opacity: 'v-op' }
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]

    const editor = makeEditor(doc)
    const croppedPng = solidPngDataUrl(20, 10)
    const committed = commitEditedBitmapToLayer(
      editor,
      { nodeId: img.id, paintId: imgFill.id },
      croppedPng,
      { sourceWidth: 40, sourceHeight: 20, rect: { x: 10, y: 5, width: 20, height: 10 } },
    )
    expect(committed).toBe(true)

    const after = editor.state.doc.nodes[img.id]
    expect(after.transform[4]).toBeCloseTo(90, 3)
    expect(after.transform[5]).toBeCloseTo(80, 3)
    expect(after.width).toBeCloseTo(120, 3)
    expect(after.height).toBeCloseTo(60, 3)
    expect(after.bindings?.width).toBeUndefined()
    expect(after.bindings?.height).toBeUndefined()
    expect(after.bindings?.opacity).toBe('v-op')
    expect(after.opacity).toBeCloseTo(0.8, 3)
  })

  test('sizeSelectionToFill unbinds width/height variables on groups and nested groups without bounce-back', () => {
    const doc = blank('Group size to fill')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.dim = 'Default'
    doc.designSystem.variables['v-w'] = { name: 'GW', kind: 'number', collection: 'dim', values: { Default: 80 } }
    doc.designSystem.variables['v-h'] = { name: 'GH', kind: 'number', collection: 'dim', values: { Default: 40 } }
    doc.designSystem.variables['v-cw'] = { name: 'CW', kind: 'number', collection: 'dim', values: { Default: 80 } }
    doc.designSystem.variables['v-ch'] = { name: 'CH', kind: 'number', collection: 'dim', values: { Default: 40 } }

    const frame = node('frame', 0, 0, 400, 300)
    const group = node('group', 20, 10, 80, 40)
    group.bindings = { width: 'v-w', height: 'v-h' }
    const nested = node('group', 0, 0, 80, 40)
    nested.bindings = { width: 'v-cw', height: 'v-ch' }
    const rect = node('rectangle', 0, 0, 80, 40)
    nested.children = [rect.id]
    group.children = [nested.id]
    frame.children = [group.id]
    doc.nodes = { [frame.id]: frame, [group.id]: group, [nested.id]: nested, [rect.id]: rect }
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([group.id])
    expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)

    const resolvedGroup = editor.state.doc.nodes[group.id]
    const resolvedNested = editor.state.doc.nodes[nested.id]
    const resolvedRect = editor.state.doc.nodes[rect.id]
    expect(resolvedGroup.width).toBeCloseTo(400, 2)
    expect(resolvedGroup.height).toBeCloseTo(300, 2)
    expect(resolvedGroup.bindings?.width).toBeUndefined()
    expect(resolvedGroup.bindings?.height).toBeUndefined()
    expect(resolvedNested.width).toBeCloseTo(400, 2)
    expect(resolvedNested.height).toBeCloseTo(300, 2)
    expect(resolvedNested.bindings?.width).toBeUndefined()
    expect(resolvedNested.bindings?.height).toBeUndefined()
    expect(resolvedRect.width).toBeCloseTo(400, 2)
    expect(resolvedRect.height).toBeCloseTo(300, 2)
  })

  test('sizeSelectionToFill on a 90deg rotated group fills width and unbinds scaled local height axis', () => {
    const doc = blank('Rotated group size to fill')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.dim = 'Default'
    doc.designSystem.variables['v-w'] = { name: 'GW', kind: 'number', collection: 'dim', values: { Default: 80 } }
    doc.designSystem.variables['v-h'] = { name: 'GH', kind: 'number', collection: 'dim', values: { Default: 40 } }

    const frame = node('frame', 0, 0, 400, 300)
    const group = node('group', 100, 100, 80, 40)
    group.transform = rotate(90)
    group.transform[4] = 100
    group.transform[5] = 50
    group.bindings = { width: 'v-w', height: 'v-h' }
    const rect = node('rectangle', 0, 0, 80, 40)
    group.children = [rect.id]
    frame.children = [group.id]
    doc.nodes = { [frame.id]: frame, [group.id]: group, [rect.id]: rect }
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([group.id])
    expect(sizeSelectionToFill(editor, ['width'])).toBe(true)

    const resolvedGroup = editor.state.doc.nodes[group.id]
    expect(resolvedGroup.height).toBeCloseTo(400, 1)
    expect(resolvedGroup.bindings?.height).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #6911: Sketch shared layer style selective paste, Tint, root sizing
// ---------------------------------------------------------------------------
describe('#6911 Sketch shared layer style paste overrides, container tint, and root layout sizing', () => {
  function sharedStylePasteFixture() {
    const doc = blank('Shared style paste')
    doc.schemaVersion = 26
    doc.designSystem = emptySystem()
    doc.designSystem.styles['st-layer'] = {
      name: 'Card / Shared',
      kind: 'paint',
      value: [paint('#ff0000')],
      strokes: [stroke('#0000ff', 2)],
      effects: [{ ...effect('shadow'), color: '#000000', opacity: 0.5, x: 0, y: 2, radius: 4, spread: 0, visible: true }],
    }
    const source = node('rectangle', 0, 0, 100, 100)
    source.fills = [paint('#00aa00')]
    source.strokes = [stroke('#00ff00', 6)]
    source.effects = [
      { ...effect('shadow'), color: '#ffaa00', opacity: 0.7, x: 2, y: 4, radius: 8, spread: 0, visible: true },
      { ...effect('inner-shadow'), color: '#22cc88', opacity: 0.6, x: 1, y: 1, radius: 3, spread: 0, visible: true },
      { ...effect('blur'), radius: 10, visible: true },
    ]
    const target = node('rectangle', 150, 0, 100, 100)
    target.fills = [paint('#ff0000')]
    target.strokes = [stroke('#0000ff', 2)]
    target.effects = [{ ...effect('shadow'), color: '#000000', opacity: 0.5, x: 0, y: 2, radius: 4, spread: 0, visible: true }]
    target.styleRefs = { fills: 'st-layer' }
    doc.nodes = { [source.id]: source, [target.id]: target }
    doc.pages[0].children = [source.id, target.id]
    return { doc, source, target }
  }

  test('all 6 border/shadow/effect/image paste paths mark sketchLayerStyleOverridden and persist through WASM', () => {
    const { doc, source, target } = sharedStylePasteFixture()
    const allPacket = readProperties(copyProperties(doc, source.id, 'all'))
    const strokePacket = readProperties(copyProperties(doc, source.id, 'strokes'))
    const effectPacket = readProperties(copyProperties(doc, source.id, 'effects'))

    // 1. borders-replace
    {
      const ed = makeEditor(structuredClone(doc))
      const res = ed.change('borders-replace', (draft) => pasteSelectiveProperties(draft, [target.id], allPacket, 'borders-replace'))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.strokes).toHaveLength(1)
      expect(after.strokes[0].paint.color).toBe('#00ff00')
      expect(after.strokes[0].width).toBe(6)
    }

    // 2. borders-append
    {
      const ed = makeEditor(structuredClone(doc))
      const res = ed.change('borders-append', (draft) => pasteSelectiveProperties(draft, [target.id], allPacket, 'borders-append'))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.strokes.map((s) => s.paint.color)).toEqual(['#0000ff', '#00ff00'])
    }

    // 3. shadows-replace & inner-shadows-replace
    {
      const ed = makeEditor(structuredClone(doc))
      const res = ed.change('shadows-replace', (draft) => pasteSelectiveProperties(draft, [target.id], allPacket, 'shadows-replace'))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.effects.filter((e) => e.kind === 'shadow').map((e) => e.color)).toEqual(['#ffaa00'])

      const res2 = ed.change('inner-shadows-replace', (draft) => pasteSelectiveProperties(draft, [target.id], allPacket, 'inner-shadows-replace'))
      expect(res2.status).toBe('committed')
      expect(ed.state.doc.nodes[target.id].effects.some((e) => e.kind === 'inner-shadow' && e.color === '#22cc88')).toBe(true)
    }

    // 4. selective effects
    {
      const ed = makeEditor(structuredClone(doc))
      const res = ed.change('effects', (draft) => pasteSelectiveProperties(draft, [target.id], allPacket, 'effects'))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.effects.map((e) => e.kind)).toEqual(['shadow', 'blur'])
    }

    // 5. pasteProperties('strokes')
    {
      const ed = makeEditor(structuredClone(doc))
      const res = ed.change('paste-strokes', (draft) => pasteProperties(draft, [target.id], strokePacket))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.strokes[0].paint.color).toBe('#00ff00')
      expect(after.strokes[0].width).toBe(6)
    }

    // 6. pasteProperties('effects')
    {
      const ed = makeEditor(structuredClone(doc))
      const res = ed.change('paste-effects', (draft) => pasteProperties(draft, [target.id], effectPacket))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.effects.map((e) => e.kind)).toEqual(['shadow', 'inner-shadow', 'blur'])
    }

    // 7. pasteImageAsFill
    {
      const ed = makeEditor(structuredClone(doc))
      const imgDataUrl = solidPngDataUrl(4, 4)
      const res = ed.change('paste-image-fill', (draft) => pasteImageAsFill(draft, [target.id], imgDataUrl))
      expect(res.status).toBe('committed')
      const after = ed.state.doc.nodes[target.id]
      expect(after.sketchLayerStyleOverridden).toBe(true)
      expect(after.fills.map((f) => f.kind)).toEqual(['solid', 'image'])
    }
  })

  test('Figma fill-only paint style stays live when pasting strokes via pasteProperties', () => {
    const doc = blank('Figma fill style')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.styles['figma-fill'] = { name: 'Brand Red', kind: 'paint', value: [paint('#ff0000')] }
    const src = node('rectangle', 0, 0, 50, 50)
    src.strokes = [stroke('#00ff00', 4)]
    const dst = node('rectangle', 80, 0, 50, 50)
    dst.fills = [paint('#ff0000')]
    dst.styleRefs = { fills: 'figma-fill' }
    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]

    const ed = makeEditor(doc)
    const strokePacket = readProperties(copyProperties(doc, src.id, 'strokes'))
    const res = ed.change('paste-strokes', (draft) => pasteProperties(draft, [dst.id], strokePacket))
    expect(res.status).toBe('committed')
    const after = ed.state.doc.nodes[dst.id]
    expect(after.strokes[0].paint.color).toBe('#00ff00')
    expect(after.sketchLayerStyleOverridden).toBeUndefined()
  })

  test('fills-replace and fills-append preserve target sketch-instance-tint and never leak source tint', () => {
    const doc = blank('Tint preservation')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c = { name: 'C', modes: ['Light'], defaultMode: 'Light' }
    doc.designSystem.activeModes.c = 'Light'
    doc.designSystem.variables.tintVar = { name: 'TintVar', kind: 'color', collection: 'c', values: { Light: '#3366ff' } }

    const src = node('frame', 0, 0, 100, 100)
    src.fills = [paint('#00aa00'), { ...paint('#ff00ff'), id: SKETCH_INSTANCE_TINT_ID }]
    const dst = node('frame', 150, 0, 100, 100)
    dst.fills = [paint('#111111'), { ...paint('#3366ff'), id: SKETCH_INSTANCE_TINT_ID }]
    dst.bindings = { 'fills.1.color': 'tintVar' }
    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]

    const packet = readProperties(copyProperties(doc, src.id, 'all'))

    // fills-replace
    {
      const ed = makeEditor(structuredClone(doc))
      expect(ed.change('fills-replace', (draft) => pasteSelectiveProperties(draft, [dst.id], packet, 'fills-replace')).status).toBe('committed')
      const after = ed.state.doc.nodes[dst.id]
      expect(after.fills).toHaveLength(2)
      expect(after.fills[0].color).toBe('#00aa00')
      expect(after.fills[0].id).not.toBe(SKETCH_INSTANCE_TINT_ID)
      expect(after.fills[1].id).toBe(SKETCH_INSTANCE_TINT_ID)
      expect(after.fills[1].color).toBe('#3366ff')
      expect(after.bindings?.['fills.1.color']).toBe('tintVar')
      expect(after.fills.some((f) => f.color === '#ff00ff')).toBe(false)
    }

    // fills-append
    {
      const ed = makeEditor(structuredClone(doc))
      expect(ed.change('fills-append', (draft) => pasteSelectiveProperties(draft, [dst.id], packet, 'fills-append')).status).toBe('committed')
      const after = ed.state.doc.nodes[dst.id]
      expect(after.fills).toHaveLength(3)
      expect(after.fills[0].color).toBe('#111111')
      expect(after.fills[1].color).toBe('#00aa00')
      expect(after.fills[2].id).toBe(SKETCH_INSTANCE_TINT_ID)
      expect(after.fills[2].color).toBe('#3366ff')
      expect(after.bindings?.['fills.2.color']).toBe('tintVar')
    }
  })

  test('pasteSelectiveProperties layout strips invalid flow/absolute sizing on root layers while preserving it in stacks', () => {
    const doc = blank('Root layout paste')
    const stack = node('frame', 0, 0, 300, 100)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const srcChild = node('rectangle', 0, 0, 80, 40)
    srcChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', absolute: true }
    const stackTarget = node('rectangle', 100, 0, 60, 40)
    stack.children = [srcChild.id, stackTarget.id]
    const rootTarget = node('rectangle', 400, 0, 60, 40)
    doc.nodes = { [stack.id]: stack, [srcChild.id]: srcChild, [stackTarget.id]: stackTarget, [rootTarget.id]: rootTarget }
    doc.pages[0].children = [stack.id, rootTarget.id]

    const packet = readProperties(copyProperties(doc, srcChild.id, 'all'))
    const ed = makeEditor(doc)
    const res = ed.change('paste-layout', (draft) =>
      pasteSelectiveProperties(draft, [rootTarget.id, stackTarget.id], packet, 'layout'),
    )
    expect(res.status).toBe('committed')

    const afterRoot = ed.state.doc.nodes[rootTarget.id]
    expect(afterRoot.sizing?.width).toBe('fixed')
    expect(afterRoot.sizing?.absolute).toBe(false)

    const afterStackChild = ed.state.doc.nodes[stackTarget.id]
    expect(afterStackChild.sizing?.width).toBe('fill')
    expect(afterStackChild.sizing?.absolute).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Issue #6907: Export presets 'eps' & multi-selection print union bbox
// ---------------------------------------------------------------------------
describe('#6907 EPS export presets and multi-selection printable sheet union bounds', () => {
  test('EXPORT_PRESET_FORMATS includes eps and store create/update/import/apply round-trip cleanly', () => {
    expect(EXPORT_PRESET_FORMATS).toContain('eps')
    const mem = new Map<string, string>()
    const store = createExportPresetsStore(() => ({
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => { mem.set(k, v) },
      removeItem: (k) => { mem.delete(k) },
    }))
    const created = store.createPreset('Sketch Print EPS', [{ scale: 1, suffix: '', format: 'eps' }])
    expect(created.items[0].format).toBe('eps')

    const exported = store.exportJson()
    const mem2 = new Map<string, string>()
    const store2 = createExportPresetsStore(() => ({
      getItem: (k) => mem2.get(k) ?? null,
      setItem: (k, v) => { mem2.set(k, v) },
      removeItem: (k) => { mem2.delete(k) },
    }))
    const imported = store2.importJson(exported)
    expect(imported.imported).toBeGreaterThanOrEqual(1)
    expect(store2.getSnapshot().some((p) => p.name === 'Sketch Print EPS' && p.items[0].format === 'eps')).toBe(true)

    const doc = blank('Apply EPS preset')
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    applyExportPresetToNode(doc, rect, created)
    expect(rect.exportSettings?.[0].format).toBe('eps')
  })

  test('collectPrintableSheets selection computes multi-selection union world bounds and rotated world bounds', () => {
    const doc = blank('Print selection bounds')
    const r1 = node('rectangle', 0, 0, 100, 50)
    const r2 = node('rectangle', 250, 100, 80, 60)
    const rotated = node('rectangle', 0, 0, 100, 50)
    rotated.transform = rotate(90)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [rotated.id]: rotated }
    doc.pages[0].children = [r1.id, r2.id, rotated.id]

    const multi = collectPrintableSheets(doc, doc.pages[0].id, [r1.id, r2.id], 'selection', true)
    expect(multi).toHaveLength(1)
    expect(multi[0].width).toBeCloseTo(330, 3)
    expect(multi[0].height).toBeCloseTo(160, 3)

    const singleRotated = collectPrintableSheets(doc, doc.pages[0].id, [rotated.id], 'selection', true)
    expect(singleRotated).toHaveLength(1)
    expect(singleRotated[0].width).toBeCloseTo(50, 3)
    expect(singleRotated[0].height).toBeCloseTo(100, 3)
  })
})

// ---------------------------------------------------------------------------
// Issue #6906: Selection Colors Sketch shared layer style & glass color sync
// ---------------------------------------------------------------------------
describe('#6906 Selection Colors Sketch shared layer style links and glass tint effect.color sync', () => {
  test('selectionColors marks borders, shadows, and glass tint under Sketch shared layer style as linked with styleId', () => {
    const doc = blank('Sketch selection colors')
    doc.schemaVersion = 26
    doc.designSystem = emptySystem()
    const glassFx = {
      ...effect('glass'),
      color: '#0ea5e9',
      glass: { ...effect('glass').glass!, material: 'tinted' as const, tintColor: '#0ea5e9' },
    }
    doc.designSystem.styles['st-layer'] = {
      name: 'Card / Elevated',
      kind: 'paint',
      value: [paint('#e11d48')],
      strokes: [stroke('#16a34a', 2)],
      effects: [
        { ...effect('shadow'), color: '#2563eb', opacity: 0.4, x: 0, y: 4, radius: 8, spread: 0, visible: true },
        glassFx,
      ],
    }
    doc.designSystem.styles['figma-fill'] = {
      name: 'Figma Fill Only',
      kind: 'paint',
      value: [paint('#f59e0b')],
    }

    const r1 = node('rectangle', 0, 0, 120, 80)
    r1.fills = [paint('#e11d48')]
    r1.strokes = [stroke('#16a34a', 2)]
    r1.effects = [
      { ...effect('shadow'), color: '#2563eb', opacity: 0.4, x: 0, y: 4, radius: 8, spread: 0, visible: true },
      structuredClone(glassFx),
    ]
    r1.styleRefs = { fills: 'st-layer' }

    const figmaRect = node('rectangle', 150, 0, 120, 80)
    figmaRect.fills = [paint('#f59e0b')]
    figmaRect.strokes = [stroke('#9333ea', 2)]
    figmaRect.styleRefs = { fills: 'figma-fill' }

    doc.nodes = { [r1.id]: r1, [figmaRect.id]: figmaRect }
    doc.pages[0].children = [r1.id, figmaRect.id]

    const groups = selectionColors(doc, [r1.id], { separateStyles: true })
    const byPath = new Map(groups.flatMap((g) => g.uses.map((u) => [u.path, { group: g, use: u }])))

    for (const path of ['fills.0.color', 'strokes.0.paint.color', 'effects.0.color', 'effects.1.glass.tintColor']) {
      const entry = byPath.get(path)
      expect(entry, `missing ${path}`).toBeDefined()
      expect(entry?.group.styleId).toBe('st-layer')
      expect(entry?.use.linked).toBe(true)
    }

    // Negative control: Figma fill-only paint style does not hijack local border color
    const figmaGroups = selectionColors(doc, [figmaRect.id], { separateStyles: true })
    const figmaStroke = figmaGroups.find((g) => g.uses.some((u) => u.path === 'strokes.0.paint.color'))
    expect(figmaStroke?.styleId).toBeUndefined()
    expect(figmaStroke?.uses[0].linked).toBe(false)

    // Detaching a Sketch border color detaches styleRefs.fills and commits via real WASM Editor
    const borderUses = byPath.get('strokes.0.paint.color')?.group.uses ?? []
    expect(() => replaceSelectionColor(r1, borderUses, '#00ffaa', false, doc)).toThrow('本地')

    const ed = makeEditor(structuredClone(doc))
    expect(
      ed.change('detach-border', (draft) => {
        const target = draft.nodes[r1.id]
        replaceSelectionColor(target, borderUses, '#00ffaa', true, draft)
      }).status,
    ).toBe('committed')
    const afterDetach = ed.state.doc.nodes[r1.id]
    expect(afterDetach.styleRefs).toBeUndefined()
    expect(afterDetach.strokes[0].paint.color).toBe('#00ffaa')

    // Resetting overrides restores border color from shared layer style
    const resetDoc = structuredClone(doc)
    resetDoc.nodes[r1.id].strokes[0].paint.color = '#123456'
    resetDoc.nodes[r1.id].sketchLayerStyleOverridden = true
    resetSelectionColorOverrides(resetDoc, resetDoc.nodes[r1.id], borderUses)
    expect(resetDoc.nodes[r1.id].strokes[0].paint.color).toBe('#16a34a')

    // Gradient strokes under shared layer style also report linked: true
    const gradDoc = blank('Grad shared stroke')
    gradDoc.designSystem = emptySystem()
    const gradPaint = { ...paint('#111111'), kind: 'linear' as const, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }
    gradDoc.designSystem.styles['st-grad'] = {
      name: 'Grad Layer',
      kind: 'paint',
      value: [paint('#ffffff')],
      strokes: [{ ...stroke('#111111', 2), paint: gradPaint }],
    }
    const gNode = node('rectangle', 0, 0, 80, 80)
    gNode.fills = [paint('#ffffff')]
    gNode.strokes = [{ ...stroke('#111111', 2), paint: structuredClone(gradPaint) }]
    gNode.styleRefs = { fills: 'st-grad' }
    gradDoc.nodes[gNode.id] = gNode
    gradDoc.pages[0].children = [gNode.id]
    const grads = selectionGradients(gradDoc, [gNode.id])
    expect(grads[0].uses[0].linked).toBe(true)
  })

  test('replaceSelectionColor updates both glass.tintColor and effect.color in lockstep', () => {
    const doc = blank('Glass tint sync')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = []
    rect.effects = [{
      ...effect('glass'),
      color: '#112233',
      glass: { ...effect('glass').glass!, material: 'tinted', tintColor: '#112233' },
    }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const groups = selectionColors(doc, [rect.id])
    const glassGroup = groups.find((g) => g.uses.some((u) => u.path === 'effects.0.glass.tintColor'))
    expect(glassGroup).toBeDefined()
    replaceSelectionColor(rect, glassGroup?.uses ?? [], '#abcdef', true, doc)
    expect(rect.effects[0].glass?.tintColor).toBe('#abcdef')
    expect(rect.effects[0].color).toBe('#abcdef')
  })
})

// ---------------------------------------------------------------------------
// Issue #6905: CSS @keyframes & SVG SMIL Display P3, text-shadow, SMIL opacity, 3D spatial
// ---------------------------------------------------------------------------
describe('#6905 CSS @keyframes and SVG SMIL wide-gamut opacity, text-shadow, and 3D spatial export', () => {
  test('CSS export preserves Display P3/sRGB opacity, uses text-shadow for text, and emits 3D spatial transforms', () => {
    const doc = blank('P3 text + 3D animation')
    doc.schemaVersion = 25
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }

    const title = node('text', 10, 20, 200, 40)
    title.name = 'Hero Title'
    title.text = 'Hello P3'
    title.fills = [{ ...paint('color(display-p3 1 0 0)'), opacity: 0.25 }]
    title.strokes = [{ ...stroke('color(display-p3 0 1 0)', 2), paint: { ...paint('color(display-p3 0 1 0)'), opacity: 0.4 } }]
    title.effects = [
      { ...effect('shadow'), color: 'color(display-p3 0 0 1)', opacity: 0.3, x: 0, y: 4, radius: 8, spread: 0, visible: true },
    ]
    title.spatial = {
      pose: { rotateX: 0, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true },
    }

    const card = node('frame', 0, 100, 160, 120)
    card.name = 'Card3D'
    card.fills = [{ ...paint('color(srgb 0.2 0.4 0.6 / 0.5)'), opacity: 0.5 }]
    card.effects = [
      { ...effect('shadow'), color: 'color(display-p3 0 0 1)', opacity: 0.3, x: 0, y: 4, radius: 8, spread: 2, visible: true },
    ]
    card.spatial = {
      perspective: { distance: 800, visible: true },
      preserve3d: true,
      pose: { rotateX: 45, rotateY: 20, rotateZ: 10, depth: 50, origin: [0.5, 0.5], backfaceVisible: false, visible: true },
    }

    doc.nodes = { [title.id]: title, [card.id]: card }
    doc.pages[0].children = [title.id, card.id]
    const clip = createClip(doc, doc.pages[0].id, [title.id, card.id], false)
    const titleEnd = pose(title)
    titleEnd.spatial = { rotateX: 45, rotateY: 20, rotateZ: 0, depth: 50, origin: [0.5, 0.5], backfaceVisible: true, visible: true }
    const titleTrack = clip.tracks.find((t) => t.nodeId === title.id)
    expect(titleTrack).toBeDefined()
    if (titleTrack) {
      titleTrack.keyframes = [
        { timeMs: 0, value: pose(title), easing: { kind: 'linear' } },
        { timeMs: 500, value: titleEnd, easing: { kind: 'linear' } },
      ]
    }

    const css = exportAnimationCss(doc, clip)
    expect(css.css).toContain('color: color(display-p3 1 0 0 / 0.25);')
    expect(css.css).toContain('-webkit-text-stroke: 2px color(display-p3 0 1 0 / 0.4);')
    expect(css.css).toContain('text-shadow: 0px 4px 8px color(display-p3 0 0 1 / 0.3);')
    expect(css.css).toContain('background-color: color(srgb 0.2 0.4 0.6 / 0.25);')
    expect(css.css).toContain('box-shadow: 0px 4px 8px 2px color(display-p3 0 0 1 / 0.3);')
    expect(css.css).toContain('rotateX(45deg)')
    expect(css.css).toContain('rotateY(20deg)')
    expect(css.css).toContain('rotateZ(10deg)')
    expect(css.css).toContain('translateZ(50px)')
    expect(css.css).toContain('backface-visibility: hidden;')
    expect(css.css).toContain('perspective: 800px;')
    expect(css.css).toContain('transform-style: preserve-3d;')

    // Title keyframes specifically must not emit box-shadow
    const titleBlock = css.css.split('@keyframes').find((b) => b.includes('hero-title')) ?? ''
    expect(titleBlock).not.toContain('box-shadow:')
  })

  test('SVG SMIL export emits static/animated fill-opacity and stroke-opacity and warns on 3D spatial', () => {
    const doc = blank('SMIL opacity and spatial')
    const box = node('rectangle', 0, 0, 100, 60)
    box.name = 'FadeBox'
    box.fills = [{ ...paint('#2563eb'), opacity: 0.25 }]
    box.strokes = [{ ...stroke('#16a34a', 3), paint: { ...paint('#16a34a'), opacity: 0.4 } }]
    box.spatial = {
      pose: { rotateX: 30, rotateY: 0, rotateZ: 0, depth: 20, origin: [0.5, 0.5], backfaceVisible: true, visible: true },
    }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id], false)
    clip.durationMs = 400
    const startPose = pose(box)
    const endPose = pose(box)
    endPose.fills = [{ ...paint('#2563eb'), opacity: 0.75 }]
    endPose.strokes = [{ ...stroke('#16a34a', 3), paint: { ...paint('#16a34a'), opacity: 0.9 } }]
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: startPose, easing: { kind: 'linear' } },
      { timeMs: 400, value: endPose, easing: { kind: 'linear' } },
    ]

    const smil = exportAnimationSvgSmil(doc, clip)
    expect(smil.svg).toContain('fill-opacity="0.25"')
    expect(smil.svg).toContain('<animate attributeName="fill-opacity"')
    expect(smil.svg).toContain('values="0.25;0.75"')
    expect(smil.svg).toContain('stroke-opacity="0.4"')
    expect(smil.svg).toContain('<animate attributeName="stroke-opacity"')
    expect(smil.svg).toContain('values="0.4;0.9"')
    expect(smil.warnings.some((w) => /3D spatial/i.test(w))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Issue #6904: createSketchSymbol auto-layout sizing & Ignore Stack
// ---------------------------------------------------------------------------
describe('#6904 createSketchSymbol preserves auto-layout sizing and Ignore Stack on replacement instance', () => {
  test.each(['frame', 'rectangle'] as const)(
    'Fill child (%s) and Ignore Stack badge keep exact Stack layout while master clears sizing',
    (childKind) => {
      const doc = blank(`Sketch symbol ${childKind}`)
      const stack = node('frame', 0, 0, 300, 100)
      stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [0, 0, 0, 0] }
      const fillChild = node(childKind, 0, 0, 100, 60)
      fillChild.name = 'FillChild'
      fillChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
      const fixedChild = node('rectangle', 0, 0, 80, 60)
      fixedChild.name = 'FixedChild'
      const absBadge = node(childKind, 240, 10, 20, 20)
      absBadge.name = 'AbsBadge'
      absBadge.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }

      stack.children = [fillChild.id, fixedChild.id, absBadge.id]
      doc.nodes = {
        [stack.id]: stack,
        [fillChild.id]: fillChild,
        [fixedChild.id]: fixedChild,
        [absBadge.id]: absBadge,
      }
      doc.pages[0].children = [stack.id]

      const ed = makeEditor(doc)
      expect(ed.state.doc.nodes[fillChild.id].width).toBeCloseTo(210, 1)
      expect(ed.state.doc.nodes[fixedChild.id].transform[4]).toBeCloseTo(220, 1)
      expect(ed.state.doc.nodes[absBadge.id].transform[4]).toBeCloseTo(240, 1)
      expect(ed.state.doc.nodes[absBadge.id].transform[5]).toBeCloseTo(10, 1)

      // Convert FillChild into a Sketch Symbol on Components page
      let fillInstanceId = ''
      expect(
        ed.change('Create FillChild symbol', (draft) => {
          fillInstanceId = createSketchSymbol(draft, [fillChild.id], draft.pages[0].id, 'FillSymbol', '', 'Components')
        }).status,
      ).toBe('committed')

      const fillInst = ed.state.doc.nodes[fillInstanceId]
      const fillMasterId = fillInst.instance?.componentId ?? ''
      const fillMaster = ed.state.doc.nodes[fillMasterId]
      expect(fillInst.sizing?.width).toBe('fill')
      expect(fillInst.width).toBeCloseTo(210, 1)
      expect(ed.state.doc.nodes[fixedChild.id].transform[4]).toBeCloseTo(220, 1)
      expect(fillMaster.sizing).toBeUndefined()

      // Convert AbsBadge (Ignore Stack) into a Sketch Symbol on Components page
      let badgeInstanceId = ''
      expect(
        ed.change('Create AbsBadge symbol', (draft) => {
          badgeInstanceId = createSketchSymbol(draft, [absBadge.id], draft.pages[0].id, 'BadgeSymbol', '', 'Components')
        }).status,
      ).toBe('committed')

      const badgeInst = ed.state.doc.nodes[badgeInstanceId]
      const badgeMasterId = badgeInst.instance?.componentId ?? ''
      const badgeMaster = ed.state.doc.nodes[badgeMasterId]
      expect(badgeInst.sizing?.absolute).toBe(true)
      expect(badgeInst.transform[4]).toBeCloseTo(240, 1)
      expect(badgeInst.transform[5]).toBeCloseTo(10, 1)
      expect(ed.state.doc.nodes[fillInstanceId].width).toBeCloseTo(210, 1)
      expect(ed.state.doc.nodes[fixedChild.id].transform[4]).toBeCloseTo(220, 1)
      expect(badgeMaster.sizing).toBeUndefined()

      // Resizing the stack confirms the FillChild instance responds dynamically
      ed.update([stack.id], { width: 400 })
      expect(ed.state.doc.nodes[fillInstanceId].width).toBeCloseTo(310, 1)
      expect(ed.state.doc.nodes[fixedChild.id].transform[4]).toBeCloseTo(320, 1)
    },
  )
})

// ---------------------------------------------------------------------------
// Issue #6903: safeRegex precision & Layer Find sketchSourceDisabledFields guard
// ---------------------------------------------------------------------------
describe('#6903 safeRegex linear-time patterns and Layer Find disabled override guard', () => {
  const SAFE_PATTERNS = [
    '(card|btn)?',
    '(hover|active)?',
    '(?:px|rem)?',
    '(foo|bar){0,1}',
    '^([a-z]+)(\\d+)$',
    '(\\D+)(\\d+)',
    '([A-Z]+)([a-z]+)',
    '(\\S+)(\\s+)',
    '((icon)_)?16',
  ] as const

  const UNSAFE_PATTERNS = [
    '(a+)+b',
    '((a+))+',
    '(a*)*',
    '(a|aa)+',
    '((a|aa))+',
    '(a|b)+',
    '(a|b){0,2}',
    '(a?)+',
    '((a|b)?)+',
    '.*.*',
    '.+\\w+',
    '.*a+.*a+.*a+.*a+.*a+X',
    'a+(?:)a+(?:)a+X',
    'a+(?=a)a+X',
    '([a-z]+)([a-z]+)',
    '([a-z]+)([a-z0-9]+)',
    '(\\w+)(\\d+)',
    'a+b?a+',
    '(a)\\1',
    '(?<g>a+)\\k<g>',
    '(?<=a)b',
    'a?'.repeat(15),
  ] as const

  test.each(SAFE_PATTERNS)('accepts linear O(n) pattern %s in safeRegex and layerFindRegexStatus', (pattern) => {
    expect(safeRegex(pattern)).toBe(true)
    expect(layerFindRegexStatus(pattern, true, false, true)).toBe('ok')
  })

  test.each(UNSAFE_PATTERNS)('rejects ReDoS/unsafe pattern %s fail-closed', (pattern) => {
    expect(safeRegex(pattern)).toBe(false)
    expect(layerFindRegexStatus(pattern, true, false, true)).toBe('unsafe')
  })

  test('batch rename splits icon24/icon32 with ^([a-z]+)(\\d+)$ -> $1-$2', () => {
    const doc = blank('Batch rename regex')
    const a = node('rectangle', 0, 0, 24, 24)
    a.name = 'icon24'
    const b = node('rectangle', 40, 0, 32, 32)
    b.name = 'icon32'
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const plan = planBatchRename(doc, doc.pages[0].id, [a.id, b.id], {
      find: '^([a-z]+)(\\d+)$',
      replace: '$1-$2',
      useRegex: true,
    })
    expect(plan.entries.map((e) => [e.from, e.to])).toEqual([
      ['icon32', 'icon-32'],
      ['icon24', 'icon-24'],
    ])
  })

  test('replaceLayerFindTextDetailed and canReplaceLayerFindTarget honor sketchSourceDisabledFields', () => {
    const doc = blank('Disabled symbol text override')
    const pageId = doc.pages[0].id
    const masterFrame = node('frame', 0, 0, 200, 100)
    const lockedText = node('text', 10, 10, 160, 24)
    lockedText.name = 'LockedLabel'
    lockedText.text = 'Hello Master'
    const editableText = node('text', 10, 44, 160, 24)
    editableText.name = 'EditableLabel'
    editableText.text = 'Hello Editable'
    masterFrame.children = [lockedText.id, editableText.id]
    doc.nodes = { [masterFrame.id]: masterFrame, [lockedText.id]: lockedText, [editableText.id]: editableText }
    doc.pages[0].children = [masterFrame.id]

    const masterId = createMain(doc, [masterFrame.id], pageId)
    const master = doc.nodes[masterId]
    const lockedKey = doc.nodes[lockedText.id].componentKey ?? lockedText.id
    const editableKey = doc.nodes[editableText.id].componentKey ?? editableText.id
    writeSketchSourceOverrides(doc, master, [
      { overrideName: `${lockedKey}_stringValue`, canOverride: false },
      { overrideName: `${editableKey}_stringValue`, canOverride: true },
    ])
    const instId = insertInstance(doc, masterId, pageId, { x: 260, y: 0 })

    const ed = makeEditor(doc)
    const resolvedDoc = ed.state.doc
    const instLocked = Object.values(resolvedDoc.nodes).find(
      (n) => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === lockedKey,
    )
    const instEditable = Object.values(resolvedDoc.nodes).find(
      (n) => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === editableKey,
    )
    expect(instLocked).toBeDefined()
    expect(instEditable).toBeDefined()

    const parents = ed.parentMap()
    expect(canReplaceLayerFindTarget(resolvedDoc, instLocked?.id ?? '', parents)).toBe(false)
    expect(canReplaceLayerFindTarget(resolvedDoc, instEditable?.id ?? '', parents)).toBe(true)
    expect(canReplaceLayerFindTarget(resolvedDoc, lockedText.id, parents)).toBe(true)

    // Attempting ⌘F replace on disabled instance text must do nothing and write no override
    const blocked = replaceLayerFindTextDetailed(
      ed,
      [{ id: instLocked?.id ?? '' }],
      'Hello',
      'Hacked',
      true,
      false,
      'all',
    )
    expect(blocked.changed).toBe(0)
    expect(blocked.editable).toBe(0)
    expect(ed.state.doc.nodes[instLocked?.id ?? '']?.text).toBe('Hello Master')
    expect(ed.state.doc.nodes[instId].instance?.overrides[lockedKey]).toBeUndefined()

    // Enabled sibling text on the same instance IS replaceable
    const allowed = replaceLayerFindTextDetailed(
      ed,
      [{ id: instEditable?.id ?? '' }],
      'Hello',
      'Updated',
      true,
      false,
      'all',
    )
    expect(allowed.changed).toBe(1)
    expect(allowed.editable).toBe(1)
    expect(ed.state.doc.nodes[instEditable?.id ?? '']?.text).toBe('Updated Editable')

    // Master-wide allowsOverrides: false blocks ALL instance text replacements
    const lockedAllDoc = structuredClone(doc)
    setSketchNodeBinding(lockedAllDoc, lockedAllDoc.nodes[masterId], 'sketchLayerFlags', JSON.stringify({ allowsOverrides: false }))
    const edAll = makeEditor(lockedAllDoc)
    const instEditable2 = Object.values(edAll.state.doc.nodes).find(
      (n) => n.instanceOrigin?.owner === instId && n.instanceOrigin.key === editableKey,
    )
    expect(canReplaceLayerFindTarget(edAll.state.doc, instEditable2?.id ?? '', edAll.parentMap())).toBe(false)
    const blockedAll = replaceLayerFindTextDetailed(
      edAll,
      [{ id: instEditable2?.id ?? '' }],
      'Hello',
      'Hacked',
      true,
      false,
      'all',
    )
    expect(blockedAll.changed).toBe(0)
    expect(blockedAll.editable).toBe(0)
    expect(edAll.state.doc.nodes[instEditable2?.id ?? '']?.text).toBe('Hello Editable')
  })
})
