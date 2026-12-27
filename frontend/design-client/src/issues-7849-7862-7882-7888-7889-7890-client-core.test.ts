import { afterEach, describe, expect, test, vi } from 'vitest'
import { createScssColorSession } from './automation/scss-export'
import { exportDesignCode } from './automation/export'
import { applyDuplication, prepareDuplication } from './commands/duplication-command'
import { flattenEditableNetworks, flattenOperandNode, pickFlattenStyleDonor } from './commands/flatten-command'
import { applySelectionUnwrap, prepareSelectionUnwrap } from './commands/selection-command'
import { canConvertSlotToFrame, canResetSlot, convertSlotToFrame, resetSelectionSlot } from './component-slot-commands'
import { assignSlot, declareSlot } from './component-slots'
import { insertInstance, stampKeys } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import {
  applyExportPresetToNode,
  createExportPresetsStore,
  DEFAULT_EXPORT_PRESETS,
  formatExportPresetError,
  MAX_EXPORT_PRESETS,
  MAX_EXPORT_PRESETS_BYTES,
  normalizePresetList,
} from './export-presets'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { allParents, rotate } from './geometry'
import { cpuLeafTranslationPlan, gestureHoleColor } from './gesture-follow'
import { interfacePreference } from './interface-preference'
import { compositorModes } from './kernel/gpu/compositor-modes'
import { WINDOWS_NORMAL_BACKDROP } from './kernel/gpu/windows-normal-backdrop'
import { canProjectCoalescedZoom } from './kernel/navigation-backing'
import { kernelSvgPaths } from './kernel/picking'
import { applyLayoutWrap, reconcileWrappedSizing, restoreCanvasDropSizing } from './layout-sizing'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, effect, node, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { pathNetwork } from './path-network'
import { bakeRepeatsInDocument, defaultRepeat, executeBakeSelectionRepeats } from './repeat-transforms'
import { safeRegex } from './safe-regex'
import { previewShapeBuilder, remapPaintToTarget } from './shape-builder'
import {
  isolateSelectionWithAncestorClips,
  sketchClippedSelectionBounds,
  sketchScaledRasterBounds,
  sketchSvgSelectionBounds,
} from './sketch-export-bounds'
import { sketchStackArrowPlan, sketchStackMenuState } from './sketch-stack-commands'
import { readSliceIncludedLayerIds, setSliceLayerMode } from './slice-export-layers'
import { twColorUtility, twFormatCssColor, twSpacingValue, twTextDecoration } from './tailwind-code-utils'
import { effectiveVariantBindingMap, removeVariantAxisBindingPaths } from './variant-binding-paths'
import { defaultVectorBrush, extractBrushSourcePayload, isCompoundBrushCandidate, validateVectorBrush } from './vector-brush'

const editors: Editor[] = []

afterEach(() => {
  editors.splice(0).forEach(ed => ed.dispose())
  interfacePreference.reset()
})

function trackEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makeMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
  }
}

// ---------------------------------------------------------------------------
// Issue #7849: safe-regex / flatten-command / shape-builder / navigation-backing
// ---------------------------------------------------------------------------
describe('#7849 safeRegex, flatten-command, shape-builder, and navigation-backing', () => {
  test('safeRegex blocks unquantified exponential alternation chains and ES2025 inline modifiers while accepting literal \\\\1', () => {
    expect(safeRegex('(?:a|a)'.repeat(24) + '!')).toBe(false)
    expect(safeRegex('(|)'.repeat(24) + '!')).toBe(false)
    expect(safeRegex('(?:a|a|a)'.repeat(10) + '!')).toBe(false)
    expect(safeRegex('(?i:[a-z]+)[A-Z]+')).toBe(false)
    expect(safeRegex('(?-i:foo)+')).toBe(false)
    expect(safeRegex('(?m:^bar)')).toBe(false)

    // Literal backslash followed by digit is safe, whereas real backreferences stay rejected.
    expect(safeRegex('\\\\1')).toBe(true)
    expect(safeRegex('^item\\\\1$')).toBe(true)
    expect(safeRegex('(a)\\1')).toBe(false)
    expect(safeRegex('\\\\\\1')).toBe(false)

    // Negative controls
    expect(safeRegex('(a+)+')).toBe(false)
    expect(safeRegex('a+a+')).toBe(false)
    expect(safeRegex('(a|b|c|d|e|f|g|h|i|j|k|l|m|n)')).toBe(true)
    expect(safeRegex('Icon\\.(small|large)')).toBe(true)
  })

  test('flattenOperandNode & flattenEditableNetworks fail closed on singular parent matrix and pickFlattenStyleDonor skips zero/transparent strokes', () => {
    const doc = blank('Flatten Singular & Donor')
    const singularParent = node('frame', 0, 0, 100, 100)
    singularParent.transform = [0, 0, 0, 0, 0, 0]
    const child = node('rectangle', 10, 10, 40, 40)
    singularParent.children = [child.id]

    const back = node('rectangle', 0, 0, 50, 50)
    back.strokes = [stroke('#112233', 4)]
    const front = node('rectangle', 10, 10, 50, 50)
    front.strokes = [{ ...stroke('#999999', 0), paint: { ...paint('#999999'), opacity: 0 } }]
    const sideOnly = node('rectangle', 20, 20, 50, 50)
    sideOnly.strokes = [{ ...stroke('#2563eb', 0), sideWeights: [4, 0, 0, 0] }]

    doc.nodes = {
      [singularParent.id]: singularParent,
      [child.id]: child,
      [back.id]: back,
      [front.id]: front,
      [sideOnly.id]: sideOnly,
    }
    doc.pages[0].children = [singularParent.id, back.id, front.id, sideOnly.id]
    const parents = allParents(doc)

    expect(flattenOperandNode(doc, child.id, parents, singularParent.id)).toBeNull()
    const res = flattenEditableNetworks(doc, [child.id], singularParent.id, parents, child, child)
    expect('message' in res).toBe(true)

    expect(pickFlattenStyleDonor(doc, [back.id, front.id], front, front, 'stroke').id).toBe(back.id)
    expect(pickFlattenStyleDonor(doc, [back.id, sideOnly.id], sideOnly, sideOnly, 'stroke').id).toBe(sideOnly.id)
  })

  test('shape-builder accepts Schema 38 single-side stroked rectangles and guards singular targetWorldMatrix in remapPaintToTarget', () => {
    const doc = blank('Single-side Shape Builder')
    doc.schemaVersion = 38
    const sideRect = node('rectangle', 0, 0, 100, 60)
    sideRect.fills = []
    sideRect.strokes = [{ ...stroke('#111111', 0), sideWeights: [4, 0, 0, 0] }]
    const weightsRect = node('rectangle', 120, 0, 100, 60)
    weightsRect.fills = []
    weightsRect.strokeWeights = [0, 3, 0, 0]
    weightsRect.strokes = [stroke('#222222', 0)]
    doc.nodes = { [sideRect.id]: sideRect, [weightsRect.id]: weightsRect }
    doc.pages[0].children = [sideRect.id, weightsRect.id]

    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
    expect(() => previewShapeBuilder(doc, [sideRect.id])).not.toThrow()
    expect(() => previewShapeBuilder(doc, [weightsRect.id])).not.toThrow()

    const grad = paint('#ff0000', 'linear')
    grad.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    expect(() => remapPaintToTarget(grad, sideRect, [0, 0, 0, 0, 0, 0], 50, 50)).not.toThrow()
  })

  test('canProjectCoalescedZoom rejects zoom-out over non-empty previewGaps and non-positive backing zoom', () => {
    const committed = { x: 0, y: 0, zoom: 2 }
    const zoomOut = { x: 20, y: 20, zoom: 1.5 }
    const zoomIn = { x: -20, y: -20, zoom: 2.5 }
    const backingWithGap = {
      presentationId: 'ack:gap',
      view: { x: 0, y: 0, zoom: 2 },
      width: 800,
      height: 600,
      dpr: 2,
      interaction: false,
      preview: true,
      previewGaps: [{ x: 10, y: 10, width: 100, height: 100 }],
      ids: [1],
    }

    expect(canProjectCoalescedZoom(backingWithGap, zoomOut, committed, 800, 600, true)).toBe(false)
    expect(canProjectCoalescedZoom(backingWithGap, zoomIn, committed, 800, 600, true)).toBe(false)
    expect(canProjectCoalescedZoom({ ...backingWithGap, previewGaps: undefined }, zoomOut, committed, 800, 600, true)).toBe(false)
    expect(canProjectCoalescedZoom({ ...backingWithGap, previewGaps: [] }, zoomOut, committed, 800, 600, true)).toBe(true)
    expect(canProjectCoalescedZoom({ ...backingWithGap, preview: false, view: { x: 0, y: 0, zoom: 0 } }, zoomOut, committed, 800, 600, true)).toBe(false)

    // Negative control: compositorModes preserves Windows normal backdrop specialization.
    const normalScene = {
      nodes: {
        a: {
          blend: 'normal',
          fills: [],
          strokes: [],
          effects: [{ kind: 'background-blur', visible: true }],
        },
      },
    }
    const multiplyScene = {
      nodes: {
        a: {
          blend: 'multiply',
          fills: [],
          strokes: [],
          effects: [{ kind: 'background-blur', visible: true }],
        },
      },
    }
    expect(compositorModes(normalScene as never, true, true).has(WINDOWS_NORMAL_BACKDROP)).toBe(true)
    const multModes = compositorModes(multiplyScene as never, true, true)
    expect(multModes.has(25)).toBe(true)
    expect(multModes.has(WINDOWS_NORMAL_BACKDROP)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Issue #7862: scss-export / tailwind-code-utils / export-presets / slots / variant-binding-paths
// ---------------------------------------------------------------------------
describe('#7862 SCSS export, Tailwind utils, export presets, slots, and variant binding paths', () => {
  test('SCSS rejects out-of-range opacity variables, nests rules containing literal {, and inherits componentSet variableModes', () => {
    const doc = blank('SCSS Fidelity')
    doc.schemaVersion = 6
    const sys = (doc.designSystem = emptySystem())
    sys.collections.theme = { name: 'Theme', modes: ['light', 'dark'], defaultMode: 'light' }
    sys.activeModes.theme = 'light'
    sys.variables.over = { name: 'OverOpacity', kind: 'number', collection: 'theme', values: { light: 1.5, dark: 0.5 } }
    sys.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { light: '#111111', dark: '#222222' } }

    const rect = node('rectangle', 0, 0, 80, 40)
    rect.bindings = { opacity: 'over' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    let numberMismatches = 0
    const session = createScssColorSession(
      doc,
      c => c,
      { colorMismatch: () => {}, numberMismatch: () => { numberMismatches++ } },
      v => String(Math.round(v * 1e6) / 1e6),
    )
    expect(session.number(rect, 'opacity', 1.5, 'percent', '100%')).toBe('100%')
    expect(session.number(rect, 'opacity', 1.5, 'inverse-percent', '0%')).toBe('0%')
    expect(numberMismatches).toBe(2)

    // nestRules must open at the selector brace, not a literal `{` inside a font-family string.
    const parent = node('frame', 0, 0, 200, 100)
    const child = node('rectangle', 10, 10, 40, 40)
    parent.children = [child.id]
    const rendered = session.render(
      [
        { nodeId: parent.id, scss: '#p{font-family:"Foo{Bar}";width:200px}' },
        { nodeId: child.id, scss: '#c{width:40px}' },
      ],
      [
        { node: parent, parentId: null },
        { node: child, parentId: parent.id },
      ],
    )
    expect(rendered.scss).toContain('#p{font-family:"Foo{Bar}";width:200px;@at-root #c{width:40px}}')

    // Instance inherits owning componentSet.variableModes (separate clean doc without out-of-range opacity).
    const setDoc = blank('SCSS ComponentSet Modes')
    setDoc.schemaVersion = 6
    const setSys = (setDoc.designSystem = emptySystem())
    setSys.collections.theme = { name: 'Theme', modes: ['light', 'dark'], defaultMode: 'light' }
    setSys.activeModes.theme = 'light'
    setSys.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { light: '#111111', dark: '#222222' } }
    const set = node('section', 0, 120, 200, 120)
    set.componentSet = true
    set.variableModes = { theme: 'dark' }
    const master = node('frame', 10, 10, 80, 40)
    master.component = { variants: { State: 'Default' }, properties: {} }
    master.fills = [paint('#111111')]
    master.bindings = { 'fills.0.color': 'brand' }
    set.children = [master.id]
    setDoc.nodes[set.id] = set
    setDoc.nodes[master.id] = master
    setDoc.pages[0].children.push(set.id)
    stampKeys(setDoc, master.id)
    const instId = insertInstance(setDoc, master.id, setDoc.pages[0].id, { x: 240, y: 120 })
    const exported = exportDesignCode(setDoc, { syntax: 'scss', nodeIds: [instId] })
    expect(exported.css).toContain('#222222')
    expect(exported.scss).toContain('$Brand: #222222;')
    expect(exported.scss).toContain('background-color:$Brand')
    expect(exported.warnings.some(w => w.code === 'SCSS_COLOR_MISMATCH')).toBe(false)
  })

  test('Tailwind utilities preserve oklch/oklab syntax + alpha, handle 1.9999999 spacing, and block parent decoration when runs override false', () => {
    expect(twFormatCssColor('oklch(0.6 0.2 250)', 0.5)).toBe('oklch(0.6 0.2 250 / 0.5)')
    expect(twFormatCssColor('oklch(0.6 0.2 250)', 1)).toBe('oklch(0.6 0.2 250)')
    expect(twFormatCssColor('oklab(0.5 -0.1 0.1 / 0.8)', 0.5)).toBe('oklab(0.5 -0.1 0.1 / 0.4)')
    expect(twColorUtility('bg', 'oklch(0.6 0.2 250)', 0.5)).toBe('bg-[oklch(0.6_0.2_250)]/50')
    expect(twColorUtility('bg', 'oklab(0.5 -0.1 0.1 / 0.8)', 0.5)).toBe('bg-[oklab(0.5_-0.1_0.1)]/40')

    expect(twSpacingValue(1.9999999)).toBe('0.5')
    expect(twSpacingValue(2.0000001)).toBe('0.5')
    expect(twSpacingValue(3.9999999)).toBe('1')
    expect(twSpacingValue(3)).toBeUndefined()

    const txt = node('text', 0, 0, 120, 24)
    txt.text = 'hello world'
    txt.textStyle = { ...defaultTextStyle(), underline: true, strikethrough: true } as DesignNode['textStyle']
    txt.textRuns = [{ start: 0, end: 5, underline: false, strikethrough: false }]
    expect(twTextDecoration(txt)).toEqual({ underline: false, lineThrough: false })
  })

  test('export-presets upgrades schemaVersion to 10 for modern formats, wraps JSON syntax errors, reports max-presets, checks UTF-8 bytes, and rejects control/proto IDs', () => {
    const doc = blank('Modern Formats')
    doc.schemaVersion = 1
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]

    const webPreset = DEFAULT_EXPORT_PRESETS.find(p => p.id === 'web')
    expect(webPreset).toBeDefined()
    if (!webPreset) throw new Error('expected web preset')
    applyExportPresetToNode(doc, rect, webPreset)
    expect(doc.schemaVersion).toBe(10)
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    const avifDoc = blank('AVIF Format')
    avifDoc.schemaVersion = 1
    const avifRect = node('rectangle', 0, 0, 50, 50)
    avifDoc.nodes = { [avifRect.id]: avifRect }
    avifDoc.pages[0].children = [avifRect.id]
    applyExportPresetToNode(avifDoc, avifRect, {
      id: 'avif-1',
      name: 'AVIF',
      items: [{ scale: 1, suffix: '', format: 'avif' }],
    })
    expect(avifDoc.schemaVersion).toBe(10)
    expect(() => validate_document_json(JSON.stringify(avifDoc))).not.toThrow()

    const storage = makeMemoryStorage()
    const store = createExportPresetsStore(() => storage)

    let parseErr: unknown
    try {
      store.importJson('{not valid json')
    } catch (err) {
      parseErr = err
    }
    expect((parseErr as { code?: string })?.code).toBe('import-invalid')
    expect(formatExportPresetError(parseErr, 'en')).toBe('No valid export presets found')

    // Reject control-character and prototype-key IDs.
    const normalized = normalizePresetList([
      { id: 'bad\x00id', name: 'Ctrl', items: [{ scale: 1, suffix: '', format: 'png' }] },
      { id: '__proto__', name: 'Proto', items: [{ scale: 1, suffix: '', format: 'png' }] },
      { id: 'constructor', name: 'Ctor', items: [{ scale: 1, suffix: '', format: 'png' }] },
    ])
    expect(normalized.map(p => p.id).some(id => id.includes('\x00') || id === '__proto__' || id === 'constructor')).toBe(false)

    // UTF-8 byte ceiling (each CJK char is 3 UTF-8 bytes vs 1 UTF-16 code unit).
    const cjkPayload = JSON.stringify([{
      name: '中文预设',
      items: Array.from({ length: 1 }, () => ({ scale: 1, suffix: '', format: 'png' })),
    }]).replace('中文预设', '中'.repeat(Math.ceil(MAX_EXPORT_PRESETS_BYTES / 2)))
    expect(cjkPayload.length).toBeLessThan(MAX_EXPORT_PRESETS_BYTES)
    let sizeErr: unknown
    try {
      store.importJson(cjkPayload)
    } catch (err) {
      sizeErr = err
    }
    expect((sizeErr as { code?: string })?.code).toBe('import-size')

    // Filling store to MAX_EXPORT_PRESETS reports 'max-presets', not 'import-invalid'.
    while (store.getSnapshot().length < MAX_EXPORT_PRESETS) {
      store.createPreset(`P${store.getSnapshot().length}`, [{ scale: 1, suffix: '', format: 'png' }])
    }
    let fullErr: unknown
    try {
      store.importJson(JSON.stringify([{ name: 'Overflow', items: [{ scale: 1, suffix: '', format: 'png' }] }]))
    } catch (err) {
      fullErr = err
    }
    expect((fullErr as { code?: string })?.code).toBe('max-presets')
  })

  test('component-slot-commands detects deep locked descendants in convertSlotToFrame, ignores empty slotContents arrays, and supports resetting nested instance slots', () => {
    const doc = blank('Deep Lock Slot')
    doc.schemaVersion = 15
    const main = node('frame', 0, 0, 200, 160)
    main.component = { variants: {}, properties: {} }
    const slotGroup = node('group', 10, 10, 100, 100)
    slotGroup.componentKey = 'slot-group'
    const innerGroup = node('group', 10, 10, 60, 60)
    const lockedLeaf = node('rectangle', 5, 5, 20, 20)
    lockedLeaf.locked = true
    innerGroup.children = [lockedLeaf.id]
    slotGroup.children = [innerGroup.id]
    main.children = [slotGroup.id]
    doc.nodes = {
      [main.id]: main,
      [slotGroup.id]: slotGroup,
      [innerGroup.id]: innerGroup,
      [lockedLeaf.id]: lockedLeaf,
    }
    doc.pages[0].children = [main.id]
    declareSlot(doc, slotGroup.id, 'Slot', 's1')
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    expect(canConvertSlotToFrame(doc, [slotGroup.id])).toEqual({ ok: false, reason: 'locked' })
    const ed = trackEditor(doc)
    ed.select([slotGroup.id])
    expect(convertSlotToFrame(ed)).toBe(false)
    expect(ed.state.doc.nodes[slotGroup.id].kind).toBe('group')

    // Empty slotContents array is not treated as populated.
    const inst = node('frame', 240, 0, 200, 160)
    inst.instance = { componentId: main.id, overrides: {}, propertyValues: {}, slotContents: { s1: [] } }
    const emptyDoc = blank('Empty Slot Array')
    emptyDoc.schemaVersion = 15
    emptyDoc.nodes = { [main.id]: structuredClone(main), [slotGroup.id]: structuredClone(slotGroup), [innerGroup.id]: structuredClone(innerGroup), [lockedLeaf.id]: structuredClone(lockedLeaf), [inst.id]: inst }
    emptyDoc.pages[0].children = [main.id, inst.id]
    expect(canResetSlot(emptyDoc, [inst.id])).toEqual({ ok: false, reason: 'no-populated-slot' })

    // Nested instance with instanceOrigin and non-empty slotContents can be detected & reset.
    const nestedDoc = blank('Nested Instance Slot')
    nestedDoc.schemaVersion = 15
    const innerMain = node('frame', 0, 0, 100, 80)
    innerMain.component = { variants: {}, properties: {} }
    const innerSlotHostDef = node('frame', 5, 5, 90, 70)
    innerSlotHostDef.componentKey = 'body'
    innerMain.children = [innerSlotHostDef.id]
    const outerOwner = node('frame', 200, 0, 200, 160)
    outerOwner.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
    const nestedInst = node('frame', 10, 10, 100, 80)
    const nestedHost = node('frame', 5, 5, 90, 70)
    const slottedContent = node('rectangle', 0, 0, 30, 30)
    nestedHost.children = [slottedContent.id]
    nestedHost.instanceOrigin = { owner: nestedInst.id, key: 'body', source: innerSlotHostDef.id }
    nestedInst.children = [nestedHost.id]
    nestedInst.instance = { componentId: innerMain.id, overrides: {}, propertyValues: {}, slotContents: { body: [slottedContent.id] } }
    nestedInst.instanceOrigin = { owner: outerOwner.id, key: 'nested', source: innerMain.id }
    outerOwner.children = [nestedInst.id]
    nestedDoc.nodes = {
      [innerMain.id]: innerMain,
      [innerSlotHostDef.id]: innerSlotHostDef,
      [outerOwner.id]: outerOwner,
      [nestedInst.id]: nestedInst,
      [nestedHost.id]: nestedHost,
      [slottedContent.id]: slottedContent,
    }
    nestedDoc.pages[0].children = [innerMain.id, outerOwner.id]
    declareSlot(nestedDoc, innerSlotHostDef.id, 'Body', 'body')

    const nestedCheck = canResetSlot(nestedDoc, [nestedInst.id])
    expect(nestedCheck.ok).toBe(true)
    if (nestedCheck.ok) {
      expect(nestedCheck.targets).toEqual([{ instanceId: nestedInst.id, slotId: 'body', hostId: nestedHost.id }])
    }
    assignSlot(nestedDoc, nestedInst.id, 'body', null)
    expect(nestedDoc.nodes[nestedInst.id].instance?.slotContents).toEqual({})
    expect(nestedDoc.pages[0].children).toContain(slottedContent.id)
    // Non-empty assignment to nested instanceOrigin stays rejected.
    expect(() => assignSlot(nestedDoc, nestedInst.id, 'body', [slottedContent.id])).toThrow()
    // Unused resetSelectionSlot import sanity check on emptyDoc (no-op)
    const emptyEd = trackEditor(emptyDoc)
    emptyEd.select([inst.id])
    expect(resetSelectionSlot(emptyEd)).toBe(false)
  })

  test('variant-binding-paths prioritizes explicit override bindings over stale node.bindings and preserves empty bindings {} when source has bindings', () => {
    const doc = blank('Variant Binding Priority')
    doc.schemaVersion = 6
    const set = node('section', 0, 0, 200, 120)
    set.componentSet = true
    const variant = node('frame', 10, 10, 80, 40)
    variant.component = { variants: { Size: 'M' }, properties: {} }
    set.children = [variant.id]

    const outerMaster = node('frame', 0, 160, 120, 80)
    outerMaster.component = { variants: {}, properties: {} }
    const nestedTemplate = node('frame', 10, 10, 80, 40)
    nestedTemplate.componentKey = 'nested-key'
    nestedTemplate.instance = { componentId: variant.id, overrides: {}, propertyValues: {} }
    nestedTemplate.bindings = { opacity: 'var-op' }
    outerMaster.children = [nestedTemplate.id]

    const outerInst = node('frame', 240, 160, 120, 80)
    const matNested = node('frame', 10, 10, 80, 40)
    matNested.instance = { componentId: variant.id, overrides: {}, propertyValues: {} }
    matNested.instanceOrigin = { owner: outerInst.id, key: 'nested-key', source: nestedTemplate.id }
    matNested.bindings = { 'componentVariants.Size': 'var-stale-base' }
    outerInst.instance = {
      componentId: outerMaster.id,
      overrides: {
        'nested-key': { bindings: { 'componentVariants.Size': 'var-override' } },
      },
      propertyValues: {},
    }
    outerInst.children = [matNested.id]

    doc.nodes = {
      [set.id]: set,
      [variant.id]: variant,
      [outerMaster.id]: outerMaster,
      [nestedTemplate.id]: nestedTemplate,
      [outerInst.id]: outerInst,
      [matNested.id]: matNested,
    }
    doc.pages[0].children = [set.id, outerMaster.id, outerInst.id]

    // Explicit override beats stale node.bindings.
    expect(effectiveVariantBindingMap(doc, matNested)).toEqual({ 'componentVariants.Size': 'var-override' })

    // Explicit clear `{}` overrides stale node.bindings.
    outerInst.instance.overrides['nested-key'] = { bindings: {} }
    expect(effectiveVariantBindingMap(doc, matNested)).toEqual({})

    // Deleting the sole variant axis binding retains `bindings: {}` so `opacity: 'var-op'` on template does not resurrect.
    outerInst.instance.overrides['nested-key'] = { bindings: { 'componentVariants.Size': 'var-override' } }
    removeVariantAxisBindingPaths(doc, set.id, 'Size')
    expect(outerInst.instance.overrides['nested-key']).toEqual({ bindings: {} })
  })
})

// ---------------------------------------------------------------------------
// Issue #7882: duplication / selection-unwrap / sketch-stack / layout-sizing / gesture-follow
// ---------------------------------------------------------------------------
describe('#7882 duplication, unwrap, sketch stack, layout sizing, and gesture follow', () => {
  test('Figma top-level frame duplicate avoids overlapping same-row sections', () => {
    const doc = blank('Row Section Duplicate')
    const f1 = node('frame', 0, 0, 100, 100)
    const s1 = node('section', 140, 0, 200, 200)
    doc.nodes = { [f1.id]: f1, [s1.id]: s1 }
    doc.pages[0].children = [f1.id, s1.id]
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    const plan = prepareDuplication(doc, [f1.id], { kind: 'default' }, {
      fresh: true,
      singleStep: true,
      mutable: true,
      canvas: 'figma',
    })
    const created = applyDuplication(doc, plan)
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
    const copy = doc.nodes[created.roots[0]]
    expect(copy.transform[4]).toBe(380)
  })

  test('applySelectionUnwrap never assigns fill sizing onto an absolute:true child', () => {
    const doc = blank('Unwrap Fill + Absolute')
    const parent = node('frame', 0, 0, 400, 200)
    parent.layout = { ...defaultLayout(), mode: 'horizontal' }
    const wrapper = node('frame', 0, 0, 200, 100)
    wrapper.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
    const child = node('rectangle', 20, 20, 40, 40)
    child.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    wrapper.children = [child.id]
    parent.children = [wrapper.id]
    doc.nodes = { [parent.id]: parent, [wrapper.id]: wrapper, [child.id]: child }
    doc.pages[0].children = [parent.id]

    const plan = prepareSelectionUnwrap(doc, [wrapper.id], { fresh: true })
    applySelectionUnwrap(doc, plan)
    expect(doc.nodes[child.id].sizing?.absolute).toBe(true)
    expect(doc.nodes[child.id].sizing?.width).toBe('fixed')
  })

  test('sketchStackMenuState rejects instanceOrigin stacks and wrapStackArrowChildren moves multi-selected top row cleanly downward', () => {
    // 1. Instance-internal stack must report active: false
    const doc1 = blank('Instance Stack Menu')
    const master = node('frame', 0, 0, 200, 120)
    master.component = { variants: {}, properties: {} }
    const innerStack = node('frame', 10, 10, 160, 80)
    innerStack.layout = { ...defaultLayout(), mode: 'horizontal' }
    innerStack.componentKey = 'inner-stack'
    master.children = [innerStack.id]
    doc1.nodes = { [master.id]: master, [innerStack.id]: innerStack }
    doc1.pages[0].children = [master.id]
    stampKeys(doc1, master.id)
    const instId = insertInstance(doc1, master.id, doc1.pages[0].id, { x: 240, y: 0 })
    const ed1 = trackEditor(doc1)
    const generatedStackId = ed1.state.doc.nodes[instId].children[0]
    ed1.select([generatedStackId])
    expect(sketchStackMenuState(ed1).active).toBe(false)

    // 2. Multi-selected [a, b] on row 0 pressing ArrowDown over [c] on row 1
    const doc2 = blank('Wrap Stack ArrowDown')
    doc2.schemaVersion = 38
    const stack = node('frame', 0, 0, 240, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 10, lineGap: 10, padding: [10, 10, 10, 10] }
    const a = node('rectangle', 10, 10, 100, 40)
    const b = node('rectangle', 120, 10, 100, 40)
    const c = node('rectangle', 10, 60, 100, 40)
    stack.children = [a.id, b.id, c.id]
    doc2.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [c.id]: c }
    doc2.pages[0].children = [stack.id]

    const ed2 = trackEditor(doc2)
    ed2.select([a.id, b.id])
    const plan = sketchStackArrowPlan(ed2, 'ArrowDown', false)
    expect(plan?.get(stack.id)).toEqual([c.id, a.id, b.id])
  })

  test('layout-sizing normalizes Sketch wrap stretch, downgrades hug->relative, and strips grid placement on absolute drops', () => {
    // 1. Sketch wrap clears incompatible align: 'stretch'
    const stack = node('frame', 0, 0, 200, 100)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', align: 'stretch' }
    applyLayoutWrap(stack, true, false)
    expect(stack.layout.wrap).toBe(true)
    expect(stack.layout.align).toBe('start')

    // 2. Hug wrapper downgrades child relative sizing & strips ratio
    const doc = blank('Hug Relative Wrap')
    const wrapper = node('frame', 0, 0, 200, 100)
    wrapper.layout = { ...defaultLayout(), mode: 'horizontal' }
    wrapper.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const child = node('rectangle', 0, 0, 80, 40)
    child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'relative', heightRatio: 0.5 }
    wrapper.children = [child.id]
    doc.nodes = { [wrapper.id]: wrapper, [child.id]: child }
    doc.pages[0].children = [wrapper.id]
    reconcileWrappedSizing(doc, doc.pages[0].id, wrapper, [child.id])
    expect(child.sizing.width).toBe('fixed')
    expect(child.sizing.height).toBe('fixed')
    expect(child.sizing.widthRatio).toBeUndefined()
    expect(child.sizing.heightRatio).toBeUndefined()

    // 3. restoreCanvasDropSizing(..., true) clears stale Grid placement fields
    const gridDoc = blank('Absolute Grid Drop')
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 3 }
    const item = node('rectangle', 0, 0, 80, 40)
    grid.children = [item.id]
    gridDoc.nodes = { [grid.id]: grid, [item.id]: item }
    gridDoc.pages[0].children = [grid.id]
    const saved = new Map([[item.id, { ...defaultSizing(), columnStart: 2, rowStart: 2, columnSpan: 2, rowSpan: 2, justifySelf: 'center' as const }]])
    restoreCanvasDropSizing(gridDoc, saved, [item.id], true)
    expect(item.sizing?.absolute).toBe(true)
    expect(item.sizing?.columnStart).toBeUndefined()
    expect(item.sizing?.rowStart).toBeUndefined()
    expect(item.sizing?.columnSpan).toBe(1)
    expect(item.sizing?.rowSpan).toBe(1)
    expect(item.sizing?.justifySelf).toBeUndefined()
  })

  test('gestureHoleColor composites stacked translucent fills and cpuLeafTranslationPlan scales stroke padding by ancestor scale', () => {
    const doc = blank('Gesture Follow')
    doc.pages[0].background = '#ffffff'
    const parent = node('frame', 0, 0, 200, 200)
    parent.transform = [4, 0, 0, 4, 0, 0]
    parent.fills = [
      { ...paint('#000000'), opacity: 0.05 },
      { ...paint('#ffffff'), opacity: 1 },
    ]
    expect(gestureHoleColor(doc, doc.pages[0].id, parent)).toBe('#ffffff')

    parent.fills = [{ ...paint('#000000'), opacity: 0.05 }]
    expect(gestureHoleColor(doc, doc.pages[0].id, parent)).toBe('#f2f2f2')

    const leaf = node('rectangle', 0, 0, 20, 20)
    leaf.strokes = [{ ...stroke('#111111', 10), align: 'outside' }]
    parent.children = [leaf.id]
    doc.nodes = { [parent.id]: parent, [leaf.id]: leaf }
    doc.pages[0].children = [parent.id]

    const plan = cpuLeafTranslationPlan(doc, doc.pages[0].id, leaf.id, [
      { id: parent.id, bounds: { x: 0, y: 0, width: 800, height: 800 } },
      { id: leaf.id, bounds: { x: 0, y: 0, width: 80, height: 80 } },
    ])
    expect(plan?.box.x).toBe(-80)
    expect(plan?.box.y).toBe(-80)
  })
})

// ---------------------------------------------------------------------------
// Issue #7888: vector-brush.ts compound extraction fidelity
// ---------------------------------------------------------------------------
describe('#7888 vector-brush compound extraction opacity, multi-fill, vectorBrush/clip filtering, and degenerate bounds', () => {
  test('propagates ancestor opacity, rejects 0% opacity groups, retains multi-fill stacks, filters vectorBrush children, honors frame clip, and rejects collinear vectors', () => {
    const doc = blank('Compound Brush')
    doc.schemaVersion = 38

    // 1. Translucent & invisible groups
    const translucentGrp = node('group', 0, 0, 40, 40)
    translucentGrp.opacity = 0.25
    const tRect = node('rectangle', 0, 0, 40, 40)
    tRect.fills = [paint('#ff0000')]
    translucentGrp.children = [tRect.id]

    const invisibleGrp = node('group', 0, 0, 40, 40)
    invisibleGrp.opacity = 0
    const iRect = node('rectangle', 0, 0, 40, 40)
    iRect.fills = [paint('#ff0000')]
    invisibleGrp.children = [iRect.id]

    // 2. Multi-fill stamp (primary blue + 20% white highlight)
    const multiFillGrp = node('group', 0, 0, 40, 40)
    const multiRect = node('rectangle', 0, 0, 40, 40)
    multiRect.fills = [paint('#2563eb'), { ...paint('#ffffff'), opacity: 0.2 }]
    multiFillGrp.children = [multiRect.id]

    // 3. Group containing existing vectorBrush child + normal ellipse
    const brushHostGrp = node('group', 0, 0, 60, 60)
    const existingBrush = node('vector', 0, 0, 40, 40)
    existingBrush.network = pathNetwork('M0 0L40 0L40 40L0 40Z')
    existingBrush.fills = [paint('#9333ea')]
    existingBrush.vectorBrush = defaultVectorBrush(pathNetwork('M0 0L4 0L4 4L0 4Z'))
    const normalEllipse = node('ellipse', 10, 10, 30, 30)
    normalEllipse.fills = [paint('#10b981')]
    brushHostGrp.children = [existingBrush.id, normalEllipse.id]

    // 4. Clipped 100x100 frame with 300x60 overflowing bar
    const clippedFrame = node('frame', 0, 0, 100, 100)
    clippedFrame.clip = true
    clippedFrame.fills = []
    const overflowBar = node('rectangle', 0, 20, 300, 60)
    overflowBar.fills = [paint('#f97316')]
    clippedFrame.children = [overflowBar.id]

    // 5. Degenerate collinear closed vector
    const degGrp = node('group', 0, 0, 60, 10)
    const degVec = node('vector', 0, 0, 60, 10)
    degVec.fills = [paint('#111111')]
    degVec.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 30, y: 0 },
        { id: 'v2', x: 60, y: 0 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
    }
    degGrp.children = [degVec.id]

    const guide = node('vector', 0, 0, 100, 10)
    guide.network = pathNetwork('M0 0L100 0')

    doc.nodes = Object.fromEntries(
      [
        translucentGrp, tRect, invisibleGrp, iRect, multiFillGrp, multiRect,
        brushHostGrp, existingBrush, normalEllipse, clippedFrame, overflowBar, degGrp, degVec, guide,
      ].map(item => [item.id, item]),
    )
    doc.pages[0].children = [translucentGrp.id, invisibleGrp.id, multiFillGrp.id, brushHostGrp.id, clippedFrame.id, degGrp.id, guide.id]

    // Translucent propagates opacity; invisible rejected
    expect(isCompoundBrushCandidate(doc, translucentGrp, guide.id, kernelSvgPaths)).toBe(true)
    const tPayload = extractBrushSourcePayload(doc, translucentGrp.id, kernelSvgPaths, guide.id)
    expect(tPayload.layers?.[0].opacity).toBeCloseTo(0.25, 6)

    expect(isCompoundBrushCandidate(doc, invisibleGrp, guide.id, kernelSvgPaths)).toBe(false)
    expect(() => extractBrushSourcePayload(doc, invisibleGrp.id, kernelSvgPaths, guide.id)).toThrow()

    // Multi-fill preserves both bottom primary color and top highlight
    const mfPayload = extractBrushSourcePayload(doc, multiFillGrp.id, kernelSvgPaths, guide.id)
    expect(mfPayload.layers).toHaveLength(2)
    expect(mfPayload.layers?.[0]).toMatchObject({ color: '#2563eb', opacity: 1 })
    expect(mfPayload.layers?.[1]).toMatchObject({ color: '#ffffff', opacity: 0.2 })

    // Existing vectorBrush child skipped
    const bhPayload = extractBrushSourcePayload(doc, brushHostGrp.id, kernelSvgPaths, guide.id)
    expect(bhPayload.layers).toHaveLength(1)
    expect(bhPayload.layers?.[0].color).toBe('#10b981')

    // Clipped frame bounds stay [0, 20, 100, 80] and pass validateVectorBrush
    const clipPayload = extractBrushSourcePayload(doc, clippedFrame.id, kernelSvgPaths, guide.id)
    expect(clipPayload.sourceBounds).toEqual([0, 20, 100, 80])
    const brushHost = structuredClone(guide)
    brushHost.vectorBrush = {
      ...defaultVectorBrush(clipPayload.source),
      sourceBounds: clipPayload.sourceBounds,
      layers: clipPayload.layers,
    }
    expect(() => validateVectorBrush(brushHost)).not.toThrow()

    // Degenerate collinear vector rejected at both candidate and extraction stage
    expect(isCompoundBrushCandidate(doc, degGrp, guide.id, kernelSvgPaths)).toBe(false)
    expect(isCompoundBrushCandidate(doc, degVec, guide.id, kernelSvgPaths)).toBe(false)
    expect(() => extractBrushSourcePayload(doc, degGrp.id, kernelSvgPaths, guide.id)).toThrow()
  })
})

// ---------------------------------------------------------------------------
// Issue #7889: repeat-transforms.ts parent layout bake, negative vector bounds, slices, locale, busy guard
// ---------------------------------------------------------------------------
describe('#7889 repeat-transforms baking invariants, localization, and editor guards', () => {
  test('baking parent auto-layout frame wraps repeated child in a group so vertical repeat is preserved', () => {
    const doc = blank('Bake Parent Stack')
    doc.schemaVersion = 15
    const stack = node('frame', 0, 0, 300, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [12, 12, 12, 12] }
    const dot = node('rectangle', 0, 0, 30, 30)
    dot.repeat = { count: 3, translation: { x: 0, y: 40 }, pivot: { x: 0, y: 0 }, rotation: 0, scale: { x: 1, y: 1 } }
    stack.children = [dot.id]
    doc.nodes = { [stack.id]: stack, [dot.id]: dot }
    doc.pages[0].children = [stack.id]

    bakeRepeatsInDocument(doc, [stack.id])
    expect(doc.nodes[stack.id].children).toHaveLength(1)
    const wrapperId = doc.nodes[stack.id].children[0]
    const wrapper = doc.nodes[wrapperId]
    expect(wrapper.kind).toBe('group')
    expect(wrapper.children).toHaveLength(3)

    const ed = trackEditor(doc)
    const ys = ed.state.doc.nodes[wrapperId].children.map(id => ed.state.doc.nodes[id].transform[5])
    expect(ys).toEqual([0, 40, 80])
  })

  test('baking negative-vertex vector computes exact union bounds, updates Sketch slice includedLayerIds, localizes EN names/messages, and enforces busy/readOnly/interactionActive guards', () => {
    interfacePreference.set({ locale: 'en' })
    const doc = blank('Neg Vector + Slice')
    doc.schemaVersion = 15
    const negVec = node('vector', 100, 100, 40, 40)
    negVec.name = 'NegOriginVector'
    negVec.network = pathNetwork('M-50 -30L40 -30L40 40L-50 40Z')
    negVec.repeat = { count: 3, translation: { x: 100, y: 0 }, pivot: { x: 100, y: 100 }, rotation: 0, scale: { x: 1, y: 1 } }
    const slice = node('slice', 0, 0, 400, 200)
    doc.nodes = { [negVec.id]: negVec, [slice.id]: slice }
    doc.pages[0].children = [negVec.id, slice.id]
    setSliceLayerMode(doc, slice, 2, [negVec.id])

    const baked = bakeRepeatsInDocument(doc, [negVec.id])
    expect(baked).toHaveLength(1)
    const grp = doc.nodes[baked[0]]
    expect(grp.transform[4]).toBeCloseTo(50, 6)
    expect(grp.transform[5]).toBeCloseTo(70, 6)
    expect(grp.width).toBeCloseTo(290, 6)
    expect(grp.height).toBeCloseTo(70, 6)
    expect(grp.name).toBe('NegOriginVector (Baked Repeat)')
    expect(grp.name).not.toMatch(/[\u4e00-\u9fff]/)

    const included = readSliceIncludedLayerIds(doc, doc.nodes[slice.id])
    expect(included).toHaveLength(3)
    expect(new Set(included)).toEqual(new Set(grp.children))

    // Guard check: readOnly, busy, and interactionActive fail closed without calling editor.change
    const guardDoc = blank('Busy Guard')
    guardDoc.schemaVersion = 15
    const rep = node('rectangle', 0, 0, 20, 20)
    rep.repeat = defaultRepeat(rep)
    guardDoc.nodes = { [rep.id]: rep }
    guardDoc.pages[0].children = [rep.id]

    for (const flags of [
      { readOnly: true, busy: false, interactionActive: false },
      { readOnly: false, busy: true, interactionActive: false },
      { readOnly: false, busy: false, interactionActive: true },
    ]) {
      const changeSpy = vi.fn(() => ({ status: 'committed', revision: 1 }))
      const notifySpy = vi.fn()
      const res = executeBakeSelectionRepeats({
        readOnly: flags.readOnly,
        interactionActive: flags.interactionActive,
        state: { doc: guardDoc, version: 0, page: guardDoc.pages[0].id, busy: flags.busy },
        topSelection: () => [rep.id],
        change: changeSpy,
        notify: notifySpy,
      })
      expect(res?.status).toBe('rejected')
      expect(changeSpy).not.toHaveBeenCalled()
    }

    // EN locked notification and undo label contain no Chinese characters
    const lockedDoc = blank('EN Locked')
    lockedDoc.schemaVersion = 15
    const lockedRep = node('rectangle', 0, 0, 20, 20)
    lockedRep.locked = true
    lockedRep.repeat = defaultRepeat(lockedRep)
    lockedDoc.nodes = { [lockedRep.id]: lockedRep }
    lockedDoc.pages[0].children = [lockedRep.id]
    const notifyLocked = vi.fn()
    executeBakeSelectionRepeats({
      state: { doc: lockedDoc, version: 0, page: lockedDoc.pages[0].id, busy: false },
      topSelection: () => [lockedRep.id],
      change: vi.fn(() => ({ status: 'committed', revision: 1 })),
      notify: notifyLocked,
    })
    expect(notifyLocked).toHaveBeenCalledOnce()
    expect(notifyLocked.mock.calls[0][0]).not.toMatch(/[\u4e00-\u9fff]/)

    const changeLabelSpy = vi.fn((_label: string) => ({ status: 'committed' as const, revision: 1 }))
    executeBakeSelectionRepeats({
      state: { doc: guardDoc, version: 0, page: guardDoc.pages[0].id, busy: false },
      topSelection: () => [rep.id],
      change: changeLabelSpy,
      notify: vi.fn(),
    })
    expect(changeLabelSpy).toHaveBeenCalledOnce()
    expect(changeLabelSpy.mock.calls[0]?.[0]).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

// ---------------------------------------------------------------------------
// Issue #7890: sketch-export-bounds.ts rotated clip polygons, multi-select ink & rounding, mask shells
// ---------------------------------------------------------------------------
describe('#7890 sketch-export-bounds rotated clip polygons, multi-selection shadows/rounding, and sibling mask shells', () => {
  test('rotated clipping frame clips stroked rectangles and ellipses tightly and drops off-frame corner ellipses', () => {
    const doc = blank('Rotated Sketch Clip')
    doc.schemaVersion = 40
    doc.designSystem = { ...emptySystem(), sketchContainers: { sketchDocument: {} } }

    const frame = node('frame', 0, 0, 100, 100)
    frame.clip = true
    frame.transform = rotate(45)

    const plainRect = node('rectangle', -30, 10, 160, 80)
    plainRect.fills = [paint('#2563eb')]

    const strokedRect = node('rectangle', -30, 10, 160, 80)
    strokedRect.fills = [paint('#2563eb')]
    strokedRect.strokes = [stroke('#111111', 2)]

    const ellipseChild = node('ellipse', -30, 10, 160, 80)
    ellipseChild.fills = [paint('#10b981')]

    const offEllipse = node('ellipse', 110, 5, 15, 15)
    offEllipse.fills = [paint('#ef4444')]

    const shadowedSibling = node('rectangle', 500.3, 100.7, 60, 40)
    shadowedSibling.fills = [paint('#3b82f6')]
    shadowedSibling.effects = [{ ...effect('shadow'), visible: true, x: 10, y: 0, radius: 10, spread: 0 }]

    const secondSibling = node('rectangle', 570.4, 100.7, 60, 40)
    secondSibling.fills = [paint('#22c55e')]

    frame.children = [plainRect.id, strokedRect.id, ellipseChild.id, offEllipse.id]
    doc.nodes = Object.fromEntries(
      [frame, plainRect, strokedRect, ellipseChild, offEllipse, shadowedSibling, secondSibling].map(item => [item.id, item]),
    )
    doc.pages[0].children = [frame.id, shadowedSibling.id, secondSibling.id]
    const pageId = doc.pages[0].id

    const plainClip = sketchClippedSelectionBounds(doc, pageId, { kind: 'selection', nodeIds: [plainRect.id] }, { x: -100, y: -100, width: 300, height: 300 })
    const strokedClip = sketchClippedSelectionBounds(doc, pageId, { kind: 'selection', nodeIds: [strokedRect.id] }, { x: -100, y: -100, width: 300, height: 300 })
    const ellipseClip = sketchClippedSelectionBounds(doc, pageId, { kind: 'selection', nodeIds: [ellipseChild.id] }, { x: -100, y: -100, width: 300, height: 300 })

    expect(plainClip.bounds.width).toBeCloseTo(127.2792, 2)
    expect(ellipseClip.bounds.width).toBeCloseTo(127.2792, 2)
    expect(strokedClip.bounds.width).toBeLessThan(131)
    expect(strokedClip.bounds.width).toBeGreaterThan(127)

    // Off-frame ellipse in rotated frame's world-AABB corner contributes zero phantom area (#8143)
    const rawOff = { x: 63, y: 81, width: 22, height: 22 }
    const offSingle = sketchClippedSelectionBounds(doc, pageId, { kind: 'selection', nodeIds: [offEllipse.id] }, rawOff)
    expect(offSingle.clipped).toBe(true)
    expect(offSingle.empty).toBe(true)
    expect(offSingle.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })

    const offMulti = sketchClippedSelectionBounds(doc, pageId, { kind: 'selection', nodeIds: [plainRect.id, offEllipse.id] }, { x: -100, y: -100, width: 300, height: 300 })
    expect(offMulti.bounds.width).toBeCloseTo(plainClip.bounds.width, 2)

    // Multi-selection preserves unclipped sibling shadow (500.3 + 60 + 30 = 590.3, never truncated to 560.3)
    const multiWithShadow = sketchClippedSelectionBounds(
      doc,
      pageId,
      { kind: 'selection', nodeIds: [plainRect.id, shadowedSibling.id] },
      { x: -100, y: -100, width: 700, height: 300 },
    )
    expect(multiWithShadow.bounds.x + multiWithShadow.bounds.width).toBeCloseTo(590.3, 3)

    // Multi-selection Sketch raster and SVG bounds snap outward to integer points
    const rawMulti = { x: 500.3, y: 100.7, width: 130.1, height: 40 }
    const multiTarget = { kind: 'selection' as const, nodeIds: [shadowedSibling.id, secondSibling.id] }
    expect(sketchScaledRasterBounds(doc, pageId, multiTarget, rawMulti, 1)).toEqual({ x: 500, y: 100, width: 131, height: 41 })
    expect(sketchSvgSelectionBounds(doc, multiTarget, rawMulti, false)).toEqual({ x: 500, y: 100, width: 131, height: 41 })
  })

  test('isolateSelectionWithAncestorClips sets hasClipShells=true when retaining a non-clipping parent shell for sibling masks', () => {
    const doc = blank('Sibling Mask Non-Clip Host')
    doc.schemaVersion = 40
    doc.designSystem = { ...emptySystem(), sketchContainers: { sketchDocument: {} } }

    const maskHost = node('frame', 0, 0, 200, 200)
    maskHost.clip = false
    const maskShape = node('ellipse', 10, 10, 100, 100)
    maskShape.mask = true
    maskShape.fills = [paint('#000000')]
    const maskedContent = node('rectangle', 0, 0, 150, 150)
    maskedContent.fills = [paint('#2563eb')]
    maskHost.children = [maskShape.id, maskedContent.id]
    doc.nodes = { [maskHost.id]: maskHost, [maskShape.id]: maskShape, [maskedContent.id]: maskedContent }
    doc.pages[0].children = [maskHost.id]

    const iso = isolateSelectionWithAncestorClips(doc, doc.pages[0].id, new Set([maskedContent.id]))
    expect(iso.doc.nodes[maskHost.id].children).toEqual([maskShape.id, maskedContent.id])
    expect(iso.hasClipShells).toBe(true)
  })
})
