import { afterEach, describe, expect, test } from 'vitest'
import { createClip } from './animation'
import { exportDesignCode } from './automation/export'
import { insertInstance, stampKeys } from './components'
import { checkDesigns } from './design-ai/check-designs'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { renameDimensionScaleAsset } from './export-panel-scale'
import { collectFrequentDocumentColors } from './frequent-colors'
import { blank, defaultLayout, defaultSizing, effect, node, paint, uid, validateDocument, type DesignDocument } from './model'
import { parsePluginManifest, type PluginBundle } from './plugins/rich-host/manifest'
import {
  applyNodeNavigationReactions,
  readNodeNavigationReactions,
  writeNavigationReactions,
} from './plugins/rich-host/prototype-reactions'
import { openPlugin } from './plugins/rich-host/runtime'
import { copyProperties, pasteSelectiveProperties, readProperties } from './property-clipboard'
import { pruneDemotedFrameTargets, prunePrototypeReferences, type PrototypeState } from './prototype'
import {
  readPrototypeExtendedKey,
  resolvePrototypeInteractionKey,
  writePrototypeInteractionKey,
} from './prototype-key-bindings'
import { clearVariantBoundInstanceStates } from './prototype-state-sync'
import {
  pageCandidateSliceLayers,
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  setSliceLayerMode,
} from './slice-export-layers'
import { serializeDocumentJson } from './document-compact-json'
import { validate_document_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(serializeDocumentJson(doc))
}

function makePluginBundle(main: string): PluginBundle {
  return {
    manifest: parsePluginManifest({
      name: 'R16 Reactions Probe',
      id: 'r16.reactions.probe',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      networkAccess: { allowedDomains: ['none'] },
    }),
    main,
    ui: null,
  }
}

describe('#7340 SCSS extended collection override & checkDesigns page.variableModes', () => {
  test('SCSS export emits extended collection override color (#123456) and keeps dual base/extended frames distinct', () => {
    const doc = blank('Extended SCSS')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = {
      name: 'Theme',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    system.collections['theme-ext'] = {
      name: 'Brand',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'theme',
      overrides: {
        'v-bg': { Dark: '#123456' },
      },
    }
    system.activeModes = { theme: 'Light', 'theme-ext': 'Light' }
    system.variables['v-bg'] = {
      name: 'surface/bg',
      collection: 'theme',
      kind: 'color',
      values: { Light: '#ffffff', Dark: '#111111' },
    }
    system.variables['v-alias'] = {
      name: 'surface/card',
      collection: 'theme',
      kind: 'color',
      values: { Light: { alias: 'v-bg' }, Dark: { alias: 'v-bg' } },
    }

    const extFrame = node('frame', 0, 0, 120, 80)
    extFrame.name = 'ExtFrame'
    extFrame.variableModes = { 'theme-ext': 'Dark' }
    extFrame.fills = [paint('#123456')]
    extFrame.bindings = { 'fills.0.color': 'v-bg' }

    const aliasBox = node('rectangle', 10, 10, 40, 40)
    aliasBox.fills = [paint('#123456')]
    aliasBox.bindings = { 'fills.0.color': 'v-alias' }
    extFrame.children = [aliasBox.id]

    const baseFrame = node('frame', 160, 0, 120, 80)
    baseFrame.name = 'BaseFrame'
    baseFrame.variableModes = { theme: 'Dark' }
    baseFrame.fills = [paint('#111111')]
    baseFrame.bindings = { 'fills.0.color': 'v-bg' }

    doc.nodes = {
      [extFrame.id]: extFrame,
      [aliasBox.id]: aliasBox,
      [baseFrame.id]: baseFrame,
    }
    doc.pages[0].children = [extFrame.id, baseFrame.id]
    assertWasmValid(doc)

    // Extended-only selection must emit #123456 (NOT #111111) with zero color mismatch warnings.
    const extOnly = exportDesignCode(doc, { syntax: 'scss', nodeIds: [extFrame.id] })
    expect(extOnly.css).toContain('#123456')
    expect(extOnly.scss).toContain('$surface-bg: #123456;')
    expect(extOnly.scss).not.toContain('#111111')
    expect(extOnly.scss).toContain('$surface-card: $surface-bg;')
    expect(extOnly.warnings.some(w => w.code === 'SCSS_COLOR_MISMATCH')).toBe(false)

    // Combined base + extended selection must emit BOTH #111111 and #123456 under distinct SCSS vars.
    const both = exportDesignCode(doc, { syntax: 'scss', nodeIds: [extFrame.id, baseFrame.id] })
    expect(both.scss).toContain('#123456')
    expect(both.scss).toContain('#111111')
    expect(both.warnings.some(w => w.code === 'SCSS_COLOR_MISMATCH')).toBe(false)
  })

  test('checkDesigns merges page.variableModes so dark-mode page nodes match Dark token exactly', () => {
    const doc = blank('Page Mode Check')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = {
      name: 'Theme',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
    }
    system.activeModes = { theme: 'Light' }
    system.variables['v-bg'] = {
      name: 'surface/bg',
      collection: 'theme',
      kind: 'color',
      values: { Light: '#ffffff', Dark: '#111111' },
    }
    doc.pages[0].variableModes = { theme: 'Dark' }

    const darkBox = node('rectangle', 0, 0, 80, 60)
    darkBox.fills = [paint('#111111')]
    doc.nodes = { [darkBox.id]: darkBox }
    doc.pages[0].children = [darkBox.id]
    assertWasmValid(doc)

    const report = checkDesigns(doc, {
      pageId: doc.pages[0].id,
      nodeIds: [darkBox.id],
      libraries: new Set(),
      contrast: null,
    })
    expect(report.status).toBe('ok')
    if (report.status !== 'ok') return
    const colorRow = report.rows.colors.find(row => row.field === 'fills.0.color')
    expect(colorRow).toBeDefined()
    expect(colorRow?.choices[0]).toMatchObject({
      id: 'v-bg',
      value: '#111111',
      exact: true,
    })
  })
})

describe('#7339 collectFrequentDocumentColors accuracy', () => {
  test('excludes library/internal pages & boolean operands, counts rich-text runs without occluded fallback, and merges equivalent colors', () => {
    const doc = blank('Frequent Colors 7339')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())

    // External read-only library page with color #DE1234
    const libPageId = uid()
    const libComp = node('frame', 0, 0, 40, 40)
    libComp.fills = [paint('#DE1234')]
    doc.pages.push({ id: libPageId, name: 'External Library', children: [libComp.id], background: '#ffffff' })
    system.libraries['ext-lib'] = {
      name: 'UI Kit',
      version: 1,
      digest: 'abc',
      componentIds: [libComp.id],
      nodeMap: { [libComp.id]: libComp.id },
      pageId: libPageId,
    }

    // Internal hidden Figma page with color #DEAD00
    const internalPageId = uid()
    const internalNode = node('rectangle', 0, 0, 20, 20)
    internalNode.fills = [paint('#DEAD00')]
    doc.pages.push({ id: internalPageId, name: 'Internal', children: [internalNode.id], background: '#ffffff' })
    system.sketchContainers = { figDocument: { source: 'figma', internalPages: [internalPageId] } }

    // Boolean union: green parent with two hidden blue operands
    const opA = node('rectangle', 0, 0, 30, 30)
    opA.fills = [paint('#0000EE')]
    const opB = node('rectangle', 10, 10, 30, 30)
    opB.fills = [paint('#0000EE')]
    const boolNode = node('group', 0, 0, 40, 40)
    boolNode.booleanOperation = 'union'
    boolNode.fills = [paint('#11AA11')]
    boolNode.children = [opA.id, opB.id]

    // Full-coverage rich text: occluded fallback #AAAAAA, visible run #9900CC
    const richText = node('text', 50, 0, 100, 30)
    richText.text = 'Hello'
    richText.fills = [paint('#AAAAAA')]
    richText.textRuns = [{ start: 0, end: 5, color: '#9900CC' }]

    // Partial-coverage rich text: both fallback #223344 and run #556677 are visible
    const partialText = node('text', 50, 40, 100, 30)
    partialText.text = 'Hello'
    partialText.fills = [paint('#223344')]
    partialText.textRuns = [{ start: 0, end: 2, color: '#556677' }]

    // Equivalent reds: #FF0000 and color(srgb 1 0 0) must merge into 1 bucket (count 2)
    const redHex = node('rectangle', 0, 60, 20, 20)
    redHex.fills = [paint('#FF0000')]
    const redSrgb = node('rectangle', 30, 60, 20, 20)
    redSrgb.fills = [paint('color(srgb 1 0 0)')]

    // Glass tint & mesh gradient color points
    const fxBox = node('rectangle', 0, 100, 40, 40)
    fxBox.fills = [{
      ...paint('#000000', 'mesh'),
      mesh: {
        rows: 2,
        columns: 2,
        points: [
          { x: 0, y: 0, color: '#ABCDEF', opacity: 1 },
          { x: 1, y: 0, color: '#ABCDEF', opacity: 1 },
          { x: 0, y: 1, color: '#ABCDEF', opacity: 1 },
          { x: 1, y: 1, color: '#ABCDEF', opacity: 1 },
        ],
      },
    }]
    fxBox.effects = [{
      ...effect('glass'),
      glass: { material: 'tinted', tintColor: '#12AB34', refraction: 0.5, depth: 8, dispersion: 0, lightAngle: 45, lightIntensity: 0.5 },
    }]

    doc.nodes = {
      [libComp.id]: libComp,
      [internalNode.id]: internalNode,
      [opA.id]: opA,
      [opB.id]: opB,
      [boolNode.id]: boolNode,
      [richText.id]: richText,
      [partialText.id]: partialText,
      [redHex.id]: redHex,
      [redSrgb.id]: redSrgb,
      [fxBox.id]: fxBox,
    }
    doc.pages[0].children = [boolNode.id, richText.id, partialText.id, redHex.id, redSrgb.id, fxBox.id]

    const entries = collectFrequentDocumentColors(doc, { limit: 32 })
    const byColor = new Map(entries.map(item => [item.color, item.count]))

    expect(byColor.has('#DE1234')).toBe(false)
    expect(byColor.has('#DEAD00')).toBe(false)
    expect(byColor.has('#0000EE')).toBe(false)
    expect(byColor.has('#AAAAAA')).toBe(false)
    expect(byColor.get('#11AA11')).toBe(1)
    expect(byColor.get('#9900CC')).toBe(1)
    expect(byColor.get('#223344')).toBe(1)
    expect(byColor.get('#556677')).toBe(1)
    expect(byColor.get('#FF0000')).toBe(2)
    expect(byColor.has('color(srgb 1 0 0)')).toBe(false)
    expect(byColor.get('#ABCDEF')).toBe(4)
    expect(byColor.get('#12AB34')).toBe(1)
  })
})

describe('#7338 dimension scale naming, slice Cmd+D duplication, and instanceOrigin candidates', () => {
  test('renameDimensionScaleAsset preserves trailing color-space tags without emitting double suffixes', () => {
    expect(renameDimensionScaleAsset('Hero@2x.png', { unit: 'w', value: 100 })).toBe('Hero@100w.png')
    expect(renameDimensionScaleAsset('Hero@2x-p3.png', { unit: 'w', value: 100 })).toBe('Hero@100w-p3.png')
    expect(renameDimensionScaleAsset('Hero@2x-display-p3.png', { unit: 'h', value: 200 })).toBe('Hero@200h-display-p3.png')
    expect(renameDimensionScaleAsset('Hero-display-p3@2x.png', { unit: 'w', value: 100 })).toBe('Hero-display-p3@100w.png')
    expect(renameDimensionScaleAsset('Hero@2x-srgb.png', { unit: 'w', value: 120 })).toBe('Hero@120w-srgb.png')
    expect(renameDimensionScaleAsset('Hero@1.5x-rec2100-pq.png', { unit: 'h', value: 64 })).toBe('Hero@64h-rec2100-pq.png')
    expect(renameDimensionScaleAsset('Hero.png', { unit: 'w', value: 100 })).toBe('Hero@100w.png')
  })

  test('Cmd+D duplicating a slice preserves layerOptions:2 / layerOptions:1 and remaps co-duplicated includedLayerIds', () => {
    const doc = blank('Slice Duplicate 7338')
    doc.schemaVersion = 10
    const targetRect = node('rectangle', 0, 0, 80, 60)
    targetRect.name = 'ExportTarget'
    targetRect.fills = [paint('#336699')]

    const sliceSpec = node('slice', 0, 0, 80, 60)
    sliceSpec.name = 'SpecSlice'
    sliceSpec.fills = []

    const sliceGroup = node('slice', 100, 0, 80, 60)
    sliceGroup.name = 'GroupSlice'
    sliceGroup.fills = []

    doc.nodes = {
      [targetRect.id]: targetRect,
      [sliceSpec.id]: sliceSpec,
      [sliceGroup.id]: sliceGroup,
    }
    doc.pages[0].children = [targetRect.id, sliceSpec.id, sliceGroup.id]
    setSliceLayerMode(doc, sliceSpec, 2, [targetRect.id])
    setSliceLayerMode(doc, sliceGroup, 1)
    assertWasmValid(doc)

    const editor = makeEditor(doc)

    // 1. Solo duplicate of layerOptions:2 slice preserves mode=2 and targetRect.id.
    editor.select([sliceSpec.id])
    editor.duplicate()
    const soloDupId = editor.state.selection[0]
    expect(soloDupId).toBeTruthy()
    expect(soloDupId).not.toBe(sliceSpec.id)
    const soloDup = editor.state.doc.nodes[soloDupId]
    expect(readSliceLayerMode(editor.state.doc, soloDup)).toBe(2)
    expect(readSliceIncludedLayerIds(editor.state.doc, soloDup)).toEqual([targetRect.id])

    // 2. Solo duplicate of layerOptions:1 slice preserves mode=1.
    editor.select([sliceGroup.id])
    editor.duplicate()
    const groupDupId = editor.state.selection[0]
    expect(readSliceLayerMode(editor.state.doc, editor.state.doc.nodes[groupDupId])).toBe(1)

    // 3. Multi-select duplicate of [targetRect, sliceSpec] remaps includedLayerIds to duplicated rect.
    editor.select([targetRect.id, sliceSpec.id])
    editor.duplicate()
    const dupIds = editor.state.selection
    expect(dupIds).toHaveLength(2)
    const dupRectId = dupIds.find(id => editor.state.doc.nodes[id]?.kind === 'rectangle')
    const dupSliceId = dupIds.find(id => editor.state.doc.nodes[id]?.kind === 'slice')
    expect(dupRectId).toBeTruthy()
    expect(dupSliceId).toBeTruthy()
    expect(dupRectId).not.toBe(targetRect.id)
    const dupSlice = editor.state.doc.nodes[dupSliceId ?? '']
    expect(readSliceLayerMode(editor.state.doc, dupSlice)).toBe(2)
    expect(readSliceIncludedLayerIds(editor.state.doc, dupSlice)).toEqual([dupRectId])
    assertWasmValid(editor.state.doc)
  })

  test('pageCandidateSliceLayers excludes materialized instanceOrigin children while keeping the instance itself', () => {
    const doc = blank('Slice Candidates 7338')
    doc.schemaVersion = 10
    const pageId = doc.pages[0].id
    const comp = node('frame', 0, 0, 120, 48)
    comp.name = 'ButtonMaster'
    comp.component = { variants: {}, properties: {} }
    const label = node('text', 8, 8, 80, 24)
    label.name = 'InternalLabel'
    label.text = 'Submit'
    comp.children = [label.id]
    doc.nodes = { [comp.id]: comp, [label.id]: label }
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)

    const instId = insertInstance(doc, comp.id, pageId, { x: 200, y: 0 })
    const slice = node('slice', 200, 0, 120, 48)
    slice.fills = []
    doc.nodes[slice.id] = slice
    doc.pages[0].children.push(slice.id)
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const candidates = pageCandidateSliceLayers(editor.state.doc, pageId, slice.id)
    const leaked = candidates.filter(entry => Boolean(editor.state.doc.nodes[entry.id]?.instanceOrigin))
    expect(leaked).toEqual([])
    expect(candidates.some(entry => entry.id === instId)).toBe(true)
    expect(candidates.some(entry => entry.name === 'InternalLabel' && entry.id !== label.id)).toBe(false)
  })
})

describe('#7337 pasteSelectiveProperties position/size/layout synchronization', () => {
  test('paste position rebases animation keyframes and paste size scales textPath.network, attached review.position, and keyframes', () => {
    const doc = blank('Selective Paste PosSize 7337')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id

    const src = node('rectangle', 300, 200, 200, 120)
    src.name = 'SourceBox'
    src.fills = [paint('#2266aa')]

    const animRect = node('rectangle', 20, 30, 100, 60)
    animRect.name = 'AnimRect'
    animRect.fills = [paint('#cc4422')]

    const textPathNode = node('text', 0, 0, 100, 100)
    textPathNode.name = 'CurvedTitle'
    textPathNode.text = 'Path Text'
    textPathNode.textPath = {
      network: {
        vertices: [
          { id: 'v0', x: 0, y: 50 },
          { id: 'v1', x: 100, y: 50 },
        ],
        edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 30, y: 0 }, c2: { x: 70, y: 100 } }],
        fillRule: 'nonzero',
      },
      offset: 0,
      normal: 0,
      reverse: false,
    }

    doc.nodes = {
      [src.id]: src,
      [animRect.id]: animRect,
      [textPathNode.id]: textPathNode,
    }
    doc.pages[0].children = [src.id, animRect.id, textPathNode.id]

    const clip = createClip(doc, pageId, [animRect.id])
    doc.animations = [clip]
    doc.reviews = [{
      id: uid(),
      pageId,
      nodeId: animRect.id,
      kind: 'comment',
      resolved: false,
      position: { x: 50, y: 30 },
      messages: [{ id: uid(), author: 'QA', text: 'Center pin', createdAt: 1 }],
    }]
    assertWasmValid(doc)

    const srcPacket = readProperties(copyProperties(doc, src.id, 'all'))
    const editor = makeEditor(doc)

    // 1. Paste position -> animation keyframes rebased by (+280, +170)
    expect(editor.change('paste-pos', draft => {
      pasteSelectiveProperties(draft, [animRect.id], srcPacket, 'position')
    }).status).toBe('committed')
    expect(editor.state.doc.nodes[animRect.id].transform).toEqual([1, 0, 0, 1, 300, 200])
    expect(editor.state.doc.animations?.[0].tracks[0].keyframes[0].value.transform).toEqual([1, 0, 0, 1, 300, 200])
    assertWasmValid(editor.state.doc)

    // 2. Paste size -> scales textPath.network, attached review.position, and animation keyframe sizes
    expect(editor.change('paste-size', draft => {
      pasteSelectiveProperties(draft, [animRect.id, textPathNode.id], srcPacket, 'size')
    }).status).toBe('committed')
    const afterAnim = editor.state.doc.nodes[animRect.id]
    expect([afterAnim.width, afterAnim.height]).toEqual([200, 120])
    const kf0 = editor.state.doc.animations?.[0].tracks[0].keyframes[0].value
    expect([kf0?.width, kf0?.height]).toEqual([200, 120])
    expect(editor.state.doc.reviews?.[0].position).toEqual({ x: 100, y: 60 })

    const afterTextPath = editor.state.doc.nodes[textPathNode.id]
    expect([afterTextPath.width, afterTextPath.height]).toEqual([200, 120])
    const xs = afterTextPath.textPath?.network.vertices.map(v => v.x) ?? []
    expect(Math.max(...xs)).toBe(200)
    expect(afterTextPath.textPath?.network.edges[0].c2).toEqual({ x: 140, y: 120 })
    assertWasmValid(editor.state.doc)
  })

  test('paste layout mode:none and Flex onto Grid frames cleans illegal child fill and grid placement sizing', () => {
    const doc = blank('Selective Paste Layout 7337')
    doc.schemaVersion = 38

    const freeSrc = node('frame', 0, 200, 200, 100)
    freeSrc.layout = { ...defaultLayout(), mode: 'none' }

    const flexSrc = node('frame', 240, 200, 200, 100)
    flexSrc.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }

    const gridChildA = node('rectangle', 0, 0, 60, 40)
    gridChildA.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'fixed',
      alignSelf: 'center',
      justifySelf: 'end',
      columnSpan: 2,
      rowSpan: 2,
      columnStart: 1,
      rowStart: 1,
    }
    const gridFrameA = node('frame', 0, 340, 200, 100)
    gridFrameA.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    gridFrameA.children = [gridChildA.id]

    const gridChildB = node('rectangle', 0, 0, 60, 40)
    gridChildB.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'fixed',
      columnSpan: 2,
      rowSpan: 2,
      columnStart: 1,
      justifySelf: 'center',
    }
    const gridFrameB = node('frame', 240, 340, 200, 100)
    gridFrameB.layout = { ...defaultLayout(), mode: 'grid', columns: 2 }
    gridFrameB.children = [gridChildB.id]

    doc.nodes = {
      [freeSrc.id]: freeSrc,
      [flexSrc.id]: flexSrc,
      [gridChildA.id]: gridChildA,
      [gridFrameA.id]: gridFrameA,
      [gridChildB.id]: gridChildB,
      [gridFrameB.id]: gridFrameB,
    }
    doc.pages[0].children = [freeSrc.id, flexSrc.id, gridFrameA.id, gridFrameB.id]
    assertWasmValid(doc)

    const freePacket = readProperties(copyProperties(doc, freeSrc.id, 'all'))
    const flexPacket = readProperties(copyProperties(doc, flexSrc.id, 'all'))
    const editor = makeEditor(doc)

    // 1. Paste mode:'none' onto Grid frame cleans child illegal fill & grid placement
    expect(editor.change('paste-none-layout', draft => {
      pasteSelectiveProperties(draft, [gridFrameA.id], freePacket, 'layout')
    }).status).toBe('committed')
    expect(editor.state.doc.nodes[gridFrameA.id].layout?.mode).toBe('none')
    expect(editor.state.doc.nodes[gridChildA.id].sizing).toMatchObject({
      width: 'fixed',
      height: 'fixed',
      columnSpan: 1,
      rowSpan: 1,
      absolute: false,
    })
    expect(editor.state.doc.nodes[gridChildA.id].sizing?.columnStart).toBeUndefined()
    expect(editor.state.doc.nodes[gridChildA.id].sizing?.justifySelf).toBeUndefined()

    // 2. Paste Flex onto Grid frame cleans grid placement while keeping fill
    expect(editor.change('paste-flex-layout', draft => {
      pasteSelectiveProperties(draft, [gridFrameB.id], flexPacket, 'layout')
    }).status).toBe('committed')
    expect(editor.state.doc.nodes[gridFrameB.id].layout?.mode).toBe('horizontal')
    expect(editor.state.doc.nodes[gridChildB.id].sizing).toMatchObject({
      width: 'fill',
      columnSpan: 1,
      rowSpan: 1,
    })
    expect(editor.state.doc.nodes[gridChildB.id].sizing?.columnStart).toBeUndefined()
    expect(editor.state.doc.nodes[gridChildB.id].sizing?.justifySelf).toBeUndefined()
    assertWasmValid(editor.state.doc)
  })
})

describe('#7336 clearVariantBoundInstanceStates & prototypeExtendedKeys lifecycle', () => {
  test('clearVariantBoundInstanceStates follows alias chains and extended collections', () => {
    const doc = blank('Variant Sync 7336')
    doc.schemaVersion = 15
    const system = (doc.designSystem = emptySystem())
    system.collections['base-col'] = { name: 'Base', modes: ['Default', 'Active'], defaultMode: 'Default' }
    system.collections['ext-col'] = {
      name: 'Extended',
      modes: ['Default', 'Active'],
      defaultMode: 'Default',
      extendsCollectionId: 'base-col',
      overrides: { 'v-base': { Active: 'Active' } },
    }
    system.collections['grand-col'] = {
      name: 'GrandExtended',
      modes: ['Default', 'Active'],
      defaultMode: 'Default',
      extendsCollectionId: 'ext-col',
    }
    system.collections['sem-col'] = { name: 'Semantic', modes: ['Mode1'], defaultMode: 'Mode1' }
    system.collections['other-col'] = { name: 'Other', modes: ['A'], defaultMode: 'A' }
    system.variables['v-base'] = {
      name: 'state/base',
      collection: 'base-col',
      kind: 'string',
      values: { Default: 'Default', Active: 'Active' },
    }
    system.variables['v-alias'] = {
      name: 'state/semantic',
      collection: 'sem-col',
      kind: 'string',
      values: { Mode1: { alias: 'v-base' } },
    }
    system.variables['v-other'] = {
      name: 'state/other',
      collection: 'other-col',
      kind: 'string',
      values: { A: 'Idle' },
    }

    const compSet = node('frame', 0, 0, 200, 100)
    compSet.componentSet = true
    const vDefault = node('frame', 0, 0, 80, 40)
    vDefault.component = { variants: { State: 'Default' }, properties: {} }
    const vActive = node('frame', 100, 0, 80, 40)
    vActive.component = { variants: { State: 'Active' }, properties: {} }
    compSet.children = [vDefault.id, vActive.id]

    const instAlias = node('frame', 0, 140, 80, 40)
    instAlias.instance = { componentId: vDefault.id, overrides: {}, propertyValues: {} }
    instAlias.bindings = { 'componentVariants.State': 'v-alias' }

    const instExt = node('frame', 100, 140, 80, 40)
    instExt.instance = { componentId: vDefault.id, overrides: {}, propertyValues: {} }
    instExt.bindings = { 'componentVariants.State': 'v-base' }

    const instUnrelated = node('frame', 200, 140, 80, 40)
    instUnrelated.instance = { componentId: vDefault.id, overrides: {}, propertyValues: {} }
    instUnrelated.bindings = { 'componentVariants.State': 'v-other' }

    doc.nodes = {
      [compSet.id]: compSet,
      [vDefault.id]: vDefault,
      [vActive.id]: vActive,
      [instAlias.id]: instAlias,
      [instExt.id]: instExt,
      [instUnrelated.id]: instUnrelated,
    }
    doc.pages[0].children = [compSet.id, instAlias.id, instExt.id, instUnrelated.id]

    const makeState = (): PrototypeState => ({
      current: compSet.id,
      history: [],
      overlays: [],
      values: {},
      transitionMs: 0,
      instanceStates: {
        [instAlias.id]: vDefault.id,
        [instExt.id]: vDefault.id,
        [instUnrelated.id]: vDefault.id,
      },
    })

    // 1. set-variable on v-base clears BOTH direct and aliased instances, leaves unrelated intact.
    const state1 = makeState()
    clearVariantBoundInstanceStates(doc, state1, 'v-base')
    expect(state1.instanceStates?.[instAlias.id]).toBeUndefined()
    expect(state1.instanceStates?.[instExt.id]).toBeUndefined()
    expect(state1.instanceStates?.[instUnrelated.id]).toBe(vDefault.id)

    // 2. set-variable-mode on base-col clears aliased instance too.
    const state2 = makeState()
    clearVariantBoundInstanceStates(doc, state2, undefined, 'base-col')
    expect(state2.instanceStates?.[instAlias.id]).toBeUndefined()
    expect(state2.instanceStates?.[instExt.id]).toBeUndefined()
    expect(state2.instanceStates?.[instUnrelated.id]).toBe(vDefault.id)

    // 3. set-variable-mode on ext-col (extends base-col) clears base-bound AND aliased instances.
    const state3 = makeState()
    clearVariantBoundInstanceStates(doc, state3, undefined, 'ext-col')
    expect(state3.instanceStates?.[instExt.id]).toBeUndefined()
    expect(state3.instanceStates?.[instAlias.id]).toBeUndefined()
    expect(state3.instanceStates?.[instUnrelated.id]).toBe(vDefault.id)

    // 4. Multi-level grand-col -> ext-col -> base-col clears base-bound instance too.
    const state4 = makeState()
    clearVariantBoundInstanceStates(doc, state4, undefined, 'grand-col')
    expect(state4.instanceStates?.[instExt.id]).toBeUndefined()
    expect(state4.instanceStates?.[instUnrelated.id]).toBe(vDefault.id)
  })

  test('prototypeExtendedKeys survives target deletion/demotion pruning, Cmd+D duplicate, and selective paste without hijacking', () => {
    const doc = blank('Extended Keys Lifecycle 7336')
    doc.schemaVersion = 37
    const frameA = node('frame', 0, 0, 300, 300)
    const frameB = node('frame', 340, 0, 300, 300)
    const btn = node('rectangle', 20, 20, 80, 40)
    const plainTarget = node('rectangle', 20, 80, 80, 40)
    const hijackTarget = node('rectangle', 20, 140, 80, 40)
    const plainSrc = node('rectangle', 20, 200, 80, 40)
    frameA.children = [btn.id, plainTarget.id, hijackTarget.id, plainSrc.id]

    doc.nodes = {
      [frameA.id]: frameA,
      [frameB.id]: frameB,
      [btn.id]: btn,
      [plainTarget.id]: plainTarget,
      [hijackTarget.id]: hijackTarget,
      [plainSrc.id]: plainSrc,
    }
    doc.pages[0].children = [frameA.id, frameB.id]
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [btn.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id }] },
          { trigger: 'key', key: 'K', actions: [{ kind: 'back' }] },
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'back' }] },
        ],
        [hijackTarget.id]: [
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'back' }] },
        ],
        [plainSrc.id]: [
          { trigger: 'key', key: 'A', actions: [{ kind: 'back' }] },
        ],
      },
    }
    writePrototypeInteractionKey(doc, btn.id, 1, 'Cmd+K')
    writePrototypeInteractionKey(doc, btn.id, 2, 'F5')
    writePrototypeInteractionKey(doc, hijackTarget.id, 0, 'Cmd+Shift+F5')
    assertWasmValid(doc)

    const editor = makeEditor(doc)

    // 1. Cmd+D duplicate preserves Cmd+K and F5 on duplicated button
    editor.select([btn.id])
    editor.duplicate()
    const dupBtnId = editor.state.selection[0]
    expect(dupBtnId).not.toBe(btn.id)
    const dupEvents = editor.state.doc.prototype?.interactions[dupBtnId] ?? []
    expect(resolvePrototypeInteractionKey(editor.state.doc, dupBtnId, dupEvents[1], 1)).toBe('Cmd+K')
    expect(resolvePrototypeInteractionKey(editor.state.doc, dupBtnId, dupEvents[2], 2)).toBe('F5')

    // 2. Copy/paste interactions onto plainTarget preserves Cmd+K and F5
    const btnPacket = readProperties(copyProperties(editor.state.doc, btn.id, 'all'))
    expect(editor.change('paste-ext-keys', draft => {
      pasteSelectiveProperties(draft, [plainTarget.id], btnPacket, 'interactions')
    }).status).toBe('committed')
    const pastedEvents = editor.state.doc.prototype?.interactions[plainTarget.id] ?? []
    expect(resolvePrototypeInteractionKey(editor.state.doc, plainTarget.id, pastedEvents[1], 1)).toBe('Cmd+K')
    expect(resolvePrototypeInteractionKey(editor.state.doc, plainTarget.id, pastedEvents[2], 2)).toBe('F5')

    // 3. Copy/paste plain 'A' onto hijackTarget clears old Cmd+Shift+F5 (zero hijacking)
    const plainPacket = readProperties(copyProperties(editor.state.doc, plainSrc.id, 'all'))
    expect(editor.change('paste-plain-key', draft => {
      pasteSelectiveProperties(draft, [hijackTarget.id], plainPacket, 'interactions')
    }).status).toBe('committed')
    const hijackEvents = editor.state.doc.prototype?.interactions[hijackTarget.id] ?? []
    expect(resolvePrototypeInteractionKey(editor.state.doc, hijackTarget.id, hijackEvents[0], 0)).toBe('A')
    expect(readPrototypeExtendedKey(editor.state.doc, hijackTarget.id, 0)).toBeUndefined()

    // 4. Deleting FrameB prunes [0] and shifts Cmd+K -> index 0 and F5 -> index 1
    const beforeDelete = editor.authoredDocument
    const delRes = editor.change('delete-frame-b', draft => {
      delete draft.nodes[frameB.id]
      draft.pages[0].children = draft.pages[0].children.filter(id => id !== frameB.id)
      prunePrototypeReferences(beforeDelete, draft)
    })
    expect(delRes).toMatchObject({ status: 'committed' })
    const prunedEvents = editor.state.doc.prototype?.interactions[btn.id] ?? []
    expect(prunedEvents).toHaveLength(2)
    expect(resolvePrototypeInteractionKey(editor.state.doc, btn.id, prunedEvents[0], 0)).toBe('Cmd+K')
    expect(resolvePrototypeInteractionKey(editor.state.doc, btn.id, prunedEvents[1], 1)).toBe('F5')
    expect(readPrototypeExtendedKey(editor.state.doc, btn.id, 2)).toBeUndefined()
    assertWasmValid(editor.state.doc)

    // 5. pruneDemotedFrameTargets also remaps extended keys when an earlier interaction is pruned
    const doc2 = structuredClone(doc)
    pruneDemotedFrameTargets(doc2, [frameB.id])
    const demotedEvents = doc2.prototype?.interactions[btn.id] ?? []
    expect(demotedEvents).toHaveLength(2)
    expect(resolvePrototypeInteractionKey(doc2, btn.id, demotedEvents[0], 0)).toBe('Cmd+K')
    expect(resolvePrototypeInteractionKey(doc2, btn.id, demotedEvents[1], 1)).toBe('F5')
    assertWasmValid(doc2)
  })
})

describe('#7335 Figma plugin API prototype reactions bidirectional roundtrip (unit + real QuickJS + real Rust WASM)', () => {
  test('unit roundtrip handles alpha COLOR, swap-with, while-hovering/pressing endActions, pointer delay, and extended keyCodes', () => {
    const doc = blank('Reactions Unit 7335')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes = { c1: 'Default' }
    system.variables.vColor = { name: 'Tint', collection: 'c1', kind: 'color', values: { Default: '#000000' } }
    system.variables.vLabel = { name: 'Label', collection: 'c1', kind: 'string', values: { Default: '#000000' } }

    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 240, 0, 200, 200)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]

    const input = [
      {
        trigger: { type: 'MOUSE_ENTER', delay: 0.75, deprecatedVersion: false },
        actions: [
          { type: 'SET_VARIABLE', variableId: 'vColor', variableValue: { type: 'COLOR', value: { r: 1, g: 0, b: 0, a: 0.5 } } },
          { type: 'SET_VARIABLE', variableId: 'vLabel', variableValue: { type: 'STRING', value: '#00ff00' } },
          { type: 'NODE', destinationId: f2.id, navigation: 'SWAP_WITH', transition: null },
        ],
      },
      {
        trigger: { type: 'ON_HOVER', delay: 0.25, deprecatedVersion: false },
        actions: [{ type: 'NODE', destinationId: f2.id, navigation: 'OVERLAY', transition: null }],
        endActions: [{ type: 'CLOSE' }],
      },
      {
        trigger: { type: 'ON_KEY_DOWN', keyCodes: [91, 75] },
        actions: [{ type: 'BACK' }],
      },
      {
        trigger: { type: 'ON_KEY_DOWN', keyCodes: [116] },
        actions: [{ type: 'CLOSE' }],
      },
    ]

    const parsed = writeNavigationReactions(input)
    expect(parsed[0].delayMs).toBe(750)
    expect(parsed[0].actions[0]).toMatchObject({ kind: 'set-variable', target: 'vColor', value: 'color(srgb 1 0 0 / 0.5)' })
    expect(parsed[0].actions[2]).toMatchObject({ kind: 'swap-with', target: f2.id })
    expect(parsed[1].delayMs).toBe(250)
    expect(parsed[1].endActions).toEqual([{ kind: 'close-overlay' }])
    expect(parsed[2].key).toBe('Cmd+K')
    expect(parsed[3].key).toBe('F5')

    applyNodeNavigationReactions(doc, f1.id, parsed)
    assertWasmValid(doc)

    const roundtripped = readNodeNavigationReactions(doc, f1.id)
    expect(roundtripped).toHaveLength(4)
    expect(roundtripped[0].trigger).toEqual({ type: 'MOUSE_ENTER', delay: 0.75, deprecatedVersion: false })
    expect(roundtripped[0].actions[0]).toEqual({
      type: 'SET_VARIABLE',
      variableId: 'vColor',
      variableValue: { type: 'COLOR', resolvedType: 'COLOR', value: { r: 1, g: 0, b: 0, a: 0.5 } },
    })
    expect(roundtripped[0].actions[1]).toEqual({
      type: 'SET_VARIABLE',
      variableId: 'vLabel',
      variableValue: { type: 'STRING', resolvedType: 'STRING', value: '#00ff00' },
    })
    expect(roundtripped[0].actions[2]).toMatchObject({ type: 'NODE', destinationId: f2.id, navigation: 'SWAP_WITH' })
    expect(roundtripped[1].trigger).toEqual({ type: 'ON_HOVER', delay: 0.25, deprecatedVersion: false })
    expect(roundtripped[1].endActions).toEqual([{ type: 'CLOSE' }])
    expect(roundtripped[2].trigger).toEqual({ type: 'ON_KEY_DOWN', keyCodes: [91, 75] })
    expect(roundtripped[3].trigger).toEqual({ type: 'ON_KEY_DOWN', keyCodes: [116] })

    // Fail closed on endActions on non-hover/press triggers and invalid pointer delay.
    expect(() => writeNavigationReactions([{
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'BACK' }],
      endActions: [{ type: 'CLOSE' }],
    }])).toThrow()
    expect(() => writeNavigationReactions([{
      trigger: { type: 'MOUSE_ENTER', delay: -0.5 },
      actions: [{ type: 'BACK' }],
    }])).toThrow()
    expect(() => writeNavigationReactions([{
      trigger: { type: 'ON_KEY_DOWN', keyCodes: [91, 91, 75] },
      actions: [{ type: 'BACK' }],
    }])).toThrow()
  })

  test('real QuickJS plugin host roundtrips alpha COLOR, swap-with, endActions, delay, and extended keys through Rust WASM Editor', async () => {
    const doc = blank('QuickJS Reactions 7335')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes = { c1: 'Light' }
    system.variables.vTint = { name: 'Tint', collection: 'c1', kind: 'color', values: { Light: '#ffffff' } }

    const srcFrame = node('frame', 0, 0, 200, 200)
    srcFrame.name = 'Source'
    const dstFrame = node('frame', 240, 0, 200, 200)
    dstFrame.name = 'Dest'
    doc.nodes = { [srcFrame.id]: srcFrame, [dstFrame.id]: dstFrame }
    doc.pages[0].children = [srcFrame.id, dstFrame.id]
    doc.prototype = {
      startNode: srcFrame.id,
      interactions: {
        [srcFrame.id]: [
          {
            trigger: 'while-pressing',
            delayMs: 400,
            actions: [{ kind: 'swap-with', target: dstFrame.id }],
            endActions: [{ kind: 'set-variable', target: 'vTint', value: 'color(srgb 0.25 0.5 1 / 0.5)' }],
          },
          {
            trigger: 'key',
            key: 'K',
            actions: [{ kind: 'back' }],
          },
          {
            trigger: 'key',
            key: 'Enter',
            actions: [{ kind: 'close-overlay' }],
          },
        ],
      },
    }
    writePrototypeInteractionKey(doc, srcFrame.id, 1, 'Cmd+K')
    writePrototypeInteractionKey(doc, srcFrame.id, 2, 'F5')
    assertWasmValid(doc)

    const editor = makeEditor(doc)
    const posted: unknown[] = []
    const run = await openPlugin(
      editor,
      makePluginBundle(`
        (async () => {
          const src = figma.currentPage.children[0]
          const firstRead = src.reactions
          await src.setReactionsAsync(firstRead)
          const secondRead = src.reactions
          figma.ui.postMessage({ firstRead, secondRead })
          figma.closePlugin()
        })().catch(err => {
          figma.ui.postMessage({ error: String(err && err.message || err) })
          figma.closePlugin()
        })
      `),
      { onPostMessage: message => posted.push(message) },
    )
    expect(run.closed).toBe(true)
    expect(posted).toHaveLength(1)
    const payload = posted[0] as {
      error?: string
      firstRead?: Array<Record<string, unknown>>
      secondRead?: Array<Record<string, unknown>>
    }
    expect(payload.error).toBeUndefined()
    expect(payload.firstRead).toHaveLength(3)
    expect(payload.secondRead).toEqual(payload.firstRead)

    const afterEvents = editor.state.doc.prototype?.interactions[srcFrame.id] ?? []
    expect(afterEvents).toHaveLength(3)
    expect(afterEvents[0].delayMs).toBe(400)
    expect(afterEvents[0].actions[0]).toMatchObject({ kind: 'swap-with', target: dstFrame.id })
    expect(afterEvents[0].endActions?.[0]).toMatchObject({
      kind: 'set-variable',
      target: 'vTint',
      value: 'color(srgb 0.25 0.5 1 / 0.5)',
    })
    expect(resolvePrototypeInteractionKey(editor.state.doc, srcFrame.id, afterEvents[1], 1)).toBe('Cmd+K')
    expect(resolvePrototypeInteractionKey(editor.state.doc, srcFrame.id, afterEvents[2], 2)).toBe('F5')
    assertWasmValid(editor.state.doc)
  })
})
