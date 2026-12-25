// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { DevCodeConnectEntry } from './CodeConnectPanel'
import { SketchPinControls } from './SketchPinControls'
import {
  clearCodeConnectStore,
  codeConnectSelectionTarget,
  codeConnectTargetForNode,
  listCodeConnectMappings,
  resolveCodeConnectMappingsForNode,
  saveCodeConnectMapping,
} from './code-connect'
import { apply, inverse } from './commands/affine'
import * as Components from './components'
import { emptySystem } from './design-system'
import { parseDocumentJson } from './document-compact-json'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { dataUrlImageSize, imageFrameSize, rotateImageTransform } from './image-crop'
import { interfacePreference } from './interface-preference'
import { encodeDocumentBinary } from './kernel/binfmt'
import { editSketchPin, setSketchAxisPin, setSketchEdgePin } from './layout-constraints'
import { documentNeedsMaskIntervals, maskCropBySibling } from './mask-crop'
import { blank, defaultLayout, node, paint, stroke, validateDocument, type DesignDocument, type Matrix } from './model'
import { isMultiFrameSelection, multiFrameAlignPatches, multiFrameLocalTransform } from './multi-edit'
import { clearMultiEditVariants, multiEditVariantsStatus, toggleMultiEditVariants } from './multi-edit-variants'
import { pastePreviewDesignLayers } from './preview-design-layers'
import {
  bindSketchDetachPrompt,
  canDetachSketchSymbols,
  deleteSketchPages,
  deleteSketchSelection,
  detachSketchSymbols,
  type SketchDetachPrompt,
} from './sketch-detach'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom> | undefined
const roots: Root[] = []
const editors: Editor[] = []

function makeEditor(doc = blank('R11 Regression')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'localStorage',
  ])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  clearCodeConnectStore()
  interfacePreference.reset()
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const editor of editors.splice(0)) {
    clearMultiEditVariants(editor)
    editor.dispose()
  }
  clearCodeConnectStore()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom?.window.close()
  dom = undefined
})

// ============================================================================
// #7089 — Code Connect Component Set mapping & variant inheritance
// ============================================================================
describe('#7089 Code Connect Component Set mapping and variant inheritance', () => {
  function buttonComponentSetFixture() {
    const doc = blank('CodeConnectSet')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 320, 120)
    set.name = 'Button'
    set.componentSet = true
    const vDefault = node('frame', 20, 20, 120, 44)
    vDefault.name = 'State=Default'
    vDefault.component = { variants: { State: 'Default' }, properties: {} }
    vDefault.fills = [paint('#2563eb')]
    const vHover = node('frame', 160, 20, 120, 44)
    vHover.name = 'State=Hover'
    vHover.component = { variants: { State: 'Hover' }, properties: {} }
    vHover.fills = [paint('#1d4ed8')]
    set.children = [vDefault.id, vHover.id]
    doc.nodes[set.id] = set
    doc.nodes[vDefault.id] = vDefault
    doc.nodes[vHover.id] = vHover
    doc.pages[0].children = [set.id]
    const instId = Components.insertInstance(doc, vDefault.id, doc.pages[0].id, { x: 40, y: 180 })
    const instChild = node('rectangle', 8, 8, 16, 16)
    instChild.name = 'Dot'
    doc.nodes[instChild.id] = instChild
    doc.nodes[instId].children.push(instChild.id)
    return { doc, set, vDefault, vHover, instId, instChild }
  }

  test('preserves Component Set mappings in pastePreviewDesignLayers for root and child nodes and resolves variant targets', () => {
    const { doc, set, vDefault, vHover } = buttonComponentSetFixture()
    const saved = saveCodeConnectMapping(doc, {
      nodeId: set.id,
      label: 'React',
      componentName: 'Button',
      source: "import { Button } from './Button'",
      snippet: '<Button />',
    })
    expect(saved.ok).toBe(true)

    const editor = makeEditor(doc)
    const before = editor.authoredDocument

    // Root itself matches the Component Set mapping -> restores default variant instance.
    const rootReport = pastePreviewDesignLayers(
      editor,
      {
        width: 120,
        height: 44,
        root: {
          tag: 'button',
          name: 'Button',
          component: 'Button',
          nodeId: set.id,
          rect: { x: 0, y: 0, width: 120, height: 44 },
          style: { display: 'flex', 'background-color': '#2563eb' },
          children: [],
        },
      },
      { mappings: listCodeConnectMappings(doc.id) },
    )
    expect(rootReport.codeConnectInstances).toEqual(['Button'])
    const pastedRoot = editor.authoredDocument.nodes[rootReport.rootId]
    expect(pastedRoot?.instance?.componentId).toBe(vDefault.id)

    // Child matching the Component Set with specific variant name restores that variant;
    // child matching a variant nodeId also inherits the Component Set mapping.
    const nestedReport = pastePreviewDesignLayers(
      editor,
      {
        width: 300,
        height: 160,
        root: {
          tag: 'div',
          name: 'Toolbar',
          rect: { x: 0, y: 0, width: 300, height: 160 },
          style: { display: 'flex', 'background-color': '#ffffff' },
          children: [
            {
              tag: 'button',
              name: 'State=Hover',
              component: 'Button',
              rect: { x: 10, y: 10, width: 120, height: 44 },
              style: {},
              children: [],
            },
            {
              tag: 'button',
              name: 'DefaultBtn',
              nodeId: vDefault.id,
              rect: { x: 150, y: 10, width: 120, height: 44 },
              style: {},
              children: [],
            },
          ],
        },
      },
      { mappings: listCodeConnectMappings(doc.id) },
    )
    expect(nestedReport.codeConnectInstances).toHaveLength(2)
    const container = editor.authoredDocument.nodes[nestedReport.rootId]
    const childInstances = container.children.map(id => editor.authoredDocument.nodes[id])
    expect(childInstances[0]?.instance?.componentId).toBe(vHover.id)
    expect(childInstances[1]?.instance?.componentId).toBe(vDefault.id)

    editor.undo()
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  test('variants and variant instances inherit parent Component Set Code Connect mappings in code-connect and DevCodeConnectEntry', async () => {
    const { doc, set, vDefault, vHover, instId, instChild } = buttonComponentSetFixture()
    expect(saveCodeConnectMapping(doc, {
      nodeId: set.id,
      label: 'React',
      componentName: 'Button',
      source: "import { Button } from './Button'",
      snippet: '<Button />',
    }).ok).toBe(true)
    expect(saveCodeConnectMapping(doc, {
      nodeId: set.id,
      label: 'Vue',
      componentName: 'VButton',
      source: "import VButton from './VButton.vue'",
    }).ok).toBe(true)

    expect(codeConnectSelectionTarget(doc, [instId])).toMatchObject({
      nodeId: instId,
      componentId: vDefault.id,
      componentSetId: set.id,
      role: 'instance',
    })
    expect(codeConnectTargetForNode(doc, instChild.id)).toMatchObject({
      nodeId: instId,
      componentId: vDefault.id,
      componentSetId: set.id,
      role: 'instance',
    })
    expect(codeConnectTargetForNode(doc, vHover.id)).toMatchObject({
      nodeId: vHover.id,
      componentId: vHover.id,
      componentSetId: set.id,
      role: 'component',
    })

    const inheritedForInstance = resolveCodeConnectMappingsForNode(doc, instId)
    expect(inheritedForInstance.map(entry => [entry.mapping.label, entry.mapping.componentName, entry.inheritedFrom])).toEqual([
      ['React', 'Button', 'componentSet'],
      ['Vue', 'VButton', 'componentSet'],
    ])

    // Direct mapping on a specific variant overrides that label while keeping inherited labels.
    expect(saveCodeConnectMapping(doc, {
      nodeId: vDefault.id,
      label: 'React',
      componentName: 'DefaultButton',
      source: "import { DefaultButton } from './DefaultButton'",
    }).ok).toBe(true)
    const overridden = resolveCodeConnectMappingsForNode(doc, instId)
    expect(overridden.map(entry => [entry.mapping.label, entry.mapping.componentName, entry.inheritedFrom])).toEqual([
      ['React', 'DefaultButton', 'component'],
      ['Vue', 'VButton', 'componentSet'],
    ])

    // Mounted DevCodeConnectEntry displays inherited Component Set mappings for variant instances.
    const editor = makeEditor(doc)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    await act(async () => {
      root.render(<DevCodeConnectEntry editor={editor} document={editor.state.doc} selection={[vHover.id]} locale="en" />)
    })
    const items = [...host.querySelectorAll<HTMLElement>('[data-testid="dev-code-connect-resolved-item"]')]
    expect(items).toHaveLength(2)
    expect(items[0].dataset.inheritedFrom).toBe('componentSet')
    expect(items[0].textContent).toContain('Button')
    expect(items[0].textContent).toContain('Inherited from component set')
  })
})

// ============================================================================
// #7088 — Sketch detach zombie componentSet, readOnly guard, maskCropBySibling
// ============================================================================
describe('#7088 Sketch variant detach cleanup, readOnly guard, and boolean mask skip', () => {
  test('detaching the last (or all) variants dissolves the empty componentSet and empty nested sections', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('DetachLastVariant')
    doc.schemaVersion = 39
    const set = node('section', 40, 40, 260, 120)
    set.name = 'ButtonSet'
    set.componentSet = true
    const nestedSection = node('section', 10, 10, 120, 80)
    nestedSection.name = 'Group'
    const v1 = node('frame', 12, 14, 90, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    nestedSection.children = [v1.id]
    set.children = [nestedSection.id]
    doc.nodes[set.id] = set
    doc.nodes[nestedSection.id] = nestedSection
    doc.nodes[v1.id] = v1
    doc.pages[0].children = [set.id]

    const editor = makeEditor(doc)
    const before = editor.authoredDocument
    editor.select([v1.id])
    const unbind = bindSketchDetachPrompt(editor, prompt => prompt.remove())
    try {
      detachSketchSymbols(editor, 'instance', [v1.id])
    } finally {
      unbind()
    }
    const after = editor.authoredDocument
    expect(after.nodes[v1.id]?.component).toBeUndefined()
    expect(after.nodes[set.id]).toBeUndefined()
    expect(after.nodes[nestedSection.id]).toBeUndefined()
    expect(after.pages[0].children).toEqual([v1.id])
    // World position preserved (40 + 10 + 12 = 62, 40 + 10 + 14 = 64).
    expect(after.nodes[v1.id].transform[4]).toBeCloseTo(62, 6)
    expect(after.nodes[v1.id].transform[5]).toBeCloseTo(64, 6)

    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  })

  test('blocks detach and destructive delete confirm prompts when editor.readOnly is true', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('ReadOnlyDetach')
    const comp = node('frame', 0, 0, 100, 40)
    comp.name = 'Btn'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    const instId = Components.insertInstance(doc, comp.id, doc.pages[0].id, { x: 160, y: 0 })

    const editor = makeEditor(doc)
    editor.setMutationRestriction('Read only', 'file-readonly')
    expect(editor.readOnly).toBe(true)
    editor.select([comp.id])

    let promptsShown = 0
    const unbind = bindSketchDetachPrompt(editor, () => { promptsShown += 1 })
    try {
      expect(canDetachSketchSymbols(editor, [comp.id])).toBe(false)
      expect(canDetachSketchSymbols(editor, [instId])).toBe(false)
      detachSketchSymbols(editor, 'instance', [comp.id])
      deleteSketchSelection(editor)
      let pageRemoved = false
      deleteSketchPages(editor, [doc.pages[0].id], () => { pageRemoved = true })
      expect(promptsShown).toBe(0)
      expect(pageRemoved).toBe(false)
      expect(editor.state.doc.nodes[comp.id]?.component).toBeDefined()
    } finally {
      unbind()
    }
  })

  test('maskCropBySibling skips booleanOperation containers to match documentNeedsMaskIntervals', () => {
    const doc = blank('BooleanMask')
    const boolNode = node('vector', 0, 0, 100, 100)
    boolNode.booleanOperation = 'union'
    const op1 = node('rectangle', 0, 0, 60, 60)
    op1.mask = true
    const op2 = node('ellipse', 20, 20, 60, 60)
    boolNode.children = [op1.id, op2.id]
    // Regular group sibling mask still works.
    const grp = node('group', 200, 0, 100, 100)
    const m = node('rectangle', 0, 0, 50, 50)
    m.mask = true
    const cropped = node('rectangle', 10, 10, 40, 40)
    grp.children = [m.id, cropped.id]
    for (const item of [boolNode, op1, op2]) doc.nodes[item.id] = item
    doc.pages[0].children = [boolNode.id]

    expect(documentNeedsMaskIntervals(doc)).toBe(false)
    expect(maskCropBySibling(doc).has(op2.id)).toBe(false)
    expect(maskCropBySibling(doc).size).toBe(0)

    for (const item of [grp, m, cropped]) doc.nodes[item.id] = item
    doc.pages[0].children.push(grp.id)
    expect(maskCropBySibling(doc).get(cropped.id)).toEqual({ maskId: m.id })
    expect(maskCropBySibling(doc).has(op2.id)).toBe(false)
  })
})

// ============================================================================
// #7087 — image-crop.ts 90° rotate zoom/pan preservation & HEIC ispe parsing
// ============================================================================
describe('#7087 rotateImageTransform zoom/pan preservation and HEIC ISO-BMFF sizing', () => {
  function u32be(value: number): number[] {
    return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
  }
  function u16be(value: number): number[] {
    return [(value >>> 8) & 0xff, value & 0xff]
  }
  function box(type: string, payload: number[]): number[] {
    return [...u32be(8 + payload.length), ...Buffer.from(type, 'ascii'), ...payload]
  }
  function ispeBox(width: number, height: number): number[] {
    return box('ispe', [0, 0, 0, 0, ...u32be(width), ...u32be(height)])
  }
  function irotBox(turns: number): number[] {
    return box('irot', [turns & 0x03])
  }
  function heicUrl(bytes: number[]): string {
    return `data:image/heic;base64,${Buffer.from(bytes).toString('base64')}`
  }

  test('rotateImageTransform preserves zoom and pan framing across 90° turns', () => {
    const zoomed: Matrix = [2, 0, 0, 2, -0.2, -0.3]
    const cw = rotateImageTransform(zoomed, 100, 100, true, 'cover')
    const size = imageFrameSize(cw, 100, 100)
    expect(size.width).toBeCloseTo(200, 6)
    expect(size.height).toBeCloseTo(200, 6)
    // Frame center (0.5, 0.5) keeps sampling the exact same image texel (0.35, 0.40).
    const beforeCenterUv = apply(inverse(zoomed), { x: 0.5, y: 0.5 })
    const afterCenterUv = apply(inverse(cw), { x: 0.5, y: 0.5 })
    expect(afterCenterUv.x).toBeCloseTo(beforeCenterUv.x, 8)
    expect(afterCenterUv.y).toBeCloseTo(beforeCenterUv.y, 8)
    // Counter-clockwise undoes clockwise; 4 clockwise turns return exact original.
    const back = rotateImageTransform(cw, 100, 100, false, 'cover')
    back.forEach((v, i) => expect(v).toBeCloseTo(zoomed[i], 8))
    let cur = zoomed
    for (let turn = 0; turn < 4; turn++) cur = rotateImageTransform(cur, 100, 100, true, 'cover')
    cur.forEach((v, i) => expect(v).toBeCloseTo(zoomed[i], 8))
  })

  test('dataUrlImageSize reads primary item ispe/irot from ISO-BMFF meta and resists trailing thumbnail ispe', () => {
    // 1. Minimal flat HEIC with primary 4032x3024 followed by thumbnail 320x240 (#7087 repro).
    const flatBytes = [
      ...box('ftyp', [...Buffer.from('heic', 'ascii')]),
      ...ispeBox(4032, 3024),
      ...ispeBox(320, 240),
    ]
    expect(dataUrlImageSize(heicUrl(flatBytes))).toEqual({ width: 4032, height: 3024 })

    // 2. Full ISO-BMFF meta with pitm + iprp/ipco/ipma where primary item 1 is 4032x3024 + irot=1
    // and thumbnail item 2 is 320x240 + irot=0.
    const ipco = box('ipco', [
      ...ispeBox(4032, 3024), // prop 1
      ...ispeBox(320, 240),   // prop 2
      ...irotBox(1),          // prop 3
    ])
    const ipma = box('ipma', [
      0, 0, 0, 0,             // version=0, flags=0
      ...u32be(2),            // 2 items
      ...u16be(1), 2, 1, 3,   // item 1 -> prop 1 (ispe 4032x3024), prop 3 (irot 1)
      ...u16be(2), 1, 2,      // item 2 -> prop 2 (ispe 320x240)
    ])
    const meta = box('meta', [
      0, 0, 0, 0, // FullBox header
      ...box('pitm', [0, 0, 0, 0, ...u16be(1)]),
      ...box('iprp', [...ipco, ...ipma]),
    ])
    const fullBytes = [...box('ftyp', [...Buffer.from('heic', 'ascii')]), ...meta]
    expect(dataUrlImageSize(heicUrl(fullBytes))).toEqual({ width: 3024, height: 4032 })

    // 3. Full ISO-BMFF where pitm points to item 2 (1920x1080) even when item 1 is larger (4032x3024).
    const metaPrimary2 = box('meta', [
      0, 0, 0, 0,
      ...box('pitm', [0, 0, 0, 0, ...u16be(2)]),
      ...box('iprp', [
        ...box('ipco', [...ispeBox(4032, 3024), ...ispeBox(1920, 1080)]),
        ...box('ipma', [0, 0, 0, 0, ...u32be(2), ...u16be(1), 1, 1, ...u16be(2), 1, 2]),
      ]),
    ])
    expect(dataUrlImageSize(heicUrl([...box('ftyp', [...Buffer.from('heic', 'ascii')]), ...metaPrimary2])))
      .toEqual({ width: 1920, height: 1080 })
  })
})

// ============================================================================
// #7086 — Sketch single-edge pin untouched axis preservation & UI display
// ============================================================================
describe('#7086 Sketch single-edge pin preserves untouched axis and aligns UI display', () => {
  test('SketchPinControls reflects default top-left pin and single-edge horizontal edits never corrupt vertical axis', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('SketchPinAxis')
    const frame = node('frame', 0, 0, 200, 200)
    const c1 = node('rectangle', 20, 20, 40, 40)
    const c2 = node('rectangle', 90, 20, 40, 40)
    const c3 = node('rectangle', 140, 20, 40, 40)
    frame.children = [c1.id, c2.id, c3.id]
    for (const item of [frame, c1, c2, c3]) doc.nodes[item.id] = item
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([c2.id])

    function LivePins() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return <SketchPinControls editor={editor} node={snap.doc.nodes[c2.id]} disabled={false} />
    }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    await act(async () => { root.render(<LivePins />) })

    const btn = (cls: string) => host.querySelector<HTMLButtonElement>(`.${cls}`)
    // Before any edit, default undefined constraints match kernel top-left pin.
    expect(btn('edge-top')?.getAttribute('aria-pressed')).toBe('true')
    expect(btn('edge-left')?.getAttribute('aria-pressed')).toBe('true')
    expect(btn('edge-right')?.getAttribute('aria-pressed')).toBe('false')
    expect(btn('edge-bottom')?.getAttribute('aria-pressed')).toBe('false')

    // Click right edge (horizontal only): vertical must remain 'start' with no sketchFixedUnpinnedAxes.
    await act(async () => { btn('edge-right')?.click() })
    expect(editor.state.doc.nodes[c2.id].constraints).toMatchObject({ horizontal: 'stretch', vertical: 'start' })
    expect(editor.state.doc.nodes[c2.id].bindings?.sketchFixedUnpinnedAxes).toBeUndefined()

    // Direct helper edits on c3 (setSketchEdgePin / setSketchAxisPin / editSketchPin alternate).
    await act(async () => {
      editor.updateProperties([c3.id], target => editSketchPin(target, 'horizontal', 'end', true), 'Alt pin right')
    })
    expect(editor.state.doc.nodes[c3.id].constraints).toMatchObject({ horizontal: 'end', vertical: 'start' })
    expect(editor.state.doc.nodes[c3.id].bindings?.sketchFixedUnpinnedAxes).toBeUndefined()

    // Double parent height 200 -> 400: c1, c2, c3 must ALL remain at Y = 20 (zero vertical drift!).
    await act(async () => {
      editor.update([frame.id], target => { target.height = 400 }, 'Grow height')
    })
    expect(editor.state.doc.nodes[c1.id].transform[5]).toBeCloseTo(20, 6)
    expect(editor.state.doc.nodes[c2.id].transform[5]).toBeCloseTo(20, 6)
    expect(editor.state.doc.nodes[c3.id].transform[5]).toBeCloseTo(20, 6)

    // Direct pure helper check on fresh undefined-constraints nodes.
    const freshA = node('rectangle', 20, 20, 40, 40)
    setSketchEdgePin(freshA, 'horizontal', 'end', true)
    expect(freshA.constraints).toEqual({ horizontal: 'stretch', vertical: 'start' })
    expect(freshA.bindings?.sketchFixedUnpinnedAxes).toBeUndefined()

    const freshB = node('rectangle', 20, 20, 40, 40)
    setSketchAxisPin(freshB, 'horizontal', 'end')
    expect(freshB.constraints).toEqual({ horizontal: 'end', vertical: 'start' })
    expect(freshB.bindings?.sketchFixedUnpinnedAxes).toBeUndefined()

    const freshC = node('rectangle', 20, 20, 40, 40)
    editSketchPin(freshC, 'horizontal', 'start', false)
    expect(freshC.constraints).toEqual({ horizontal: 'scale', vertical: 'start' })
    expect(freshC.bindings?.sketchFixedUnpinnedAxes).toBe('[true,false]')
  })
})

// ============================================================================
// #7085 — Figma Q multi-edit variants & multiFrameLocalTransform dedup
// ============================================================================
describe('#7085 Figma Q multi-edit variants and multiFrameLocalTransform ancestor dedup', () => {
  function threeVariantFixture() {
    const doc = blank('ThreeVariants')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 520, 160)
    set.name = 'Button'
    set.componentSet = true
    const variants = ['Default', 'Hover', 'Pressed'].map((state, idx) => {
      const v = node('frame', 20 + idx * 160, 20, 120, 60)
      v.name = `State=${state}`
      v.component = { variants: { State: state }, properties: {} }
      const icon = node('rectangle', 10, 10, 20, 20)
      icon.name = 'Icon'
      v.children = [icon.id]
      doc.nodes[v.id] = v
      doc.nodes[icon.id] = icon
      return { v, icon }
    })
    set.children = variants.map(entry => entry.v.id)
    doc.nodes[set.id] = set
    doc.pages[0].children = [set.id]
    return { doc, set, variants }
  }

  test('active variants align to their union bounds instead of ComponentSet border (#7295), nested children use multiFrameAlignPatches, and Q expands 2/3 variants and nested children', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc, variants } = threeVariantFixture()
    const [a, b, c] = variants
    const editor = makeEditor(doc)

    // 1. Activate multi-edit variants from 1 variant -> Q expands all 3 peer variants;
    // peer variants in one Component Set align mutually rather than snapping to the set border (#7295).
    editor.select([a.v.id])
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.v.id, b.v.id, c.v.id])
    expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: true, kind: 'variants' })
    expect(isMultiFrameSelection(editor.state.doc, editor.state.selection)).toBe(false)
    expect(multiFrameAlignPatches(editor.state.doc, editor.state.page, editor.state.selection, 'align-left')).toBeNull()

    // 2. Selecting 2 of 3 variants offers Q expansion to all 3, then Q restores 2.
    editor.select([a.v.id, b.v.id])
    expect(multiEditVariantsStatus(editor)).toMatchObject({
      available: true,
      active: false,
      kind: 'variants',
      targets: [a.v.id, b.v.id, c.v.id],
    })
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.v.id, b.v.id, c.v.id])
    expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: true, kind: 'variants' })
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.v.id, b.v.id])

    // 3. Selecting 2 of 3 nested Icon children offers Q expansion to all 3 (never collapses to 1),
    // and nested children across distinct variant frames DO qualify for multi-frame local alignment.
    editor.select([a.icon.id, b.icon.id])
    expect(multiEditVariantsStatus(editor)).toMatchObject({
      available: true,
      active: false,
      kind: 'variants',
      targets: [a.icon.id, b.icon.id, c.icon.id],
    })
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.icon.id, b.icon.id, c.icon.id])
    expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: true, kind: 'variants' })
    expect(isMultiFrameSelection(editor.state.doc, editor.state.selection)).toBe(true)
    expect(multiFrameAlignPatches(editor.state.doc, editor.state.page, editor.state.selection, 'align-left')).not.toBeNull()
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.icon.id, b.icon.id])
  })

  test('multiFrameLocalTransform deduplicates ancestor+descendant selections so children are never double-rotated', () => {
    const doc = blank('DedupRotate')
    const fA = node('frame', 0, 0, 100, 100)
    const rA = node('rectangle', 10, 10, 30, 20)
    fA.children = [rA.id]
    const fB = node('frame', 200, 0, 100, 100)
    const rB = node('rectangle', 10, 10, 30, 20)
    fB.children = [rB.id]
    for (const item of [fA, rA, fB, rB]) doc.nodes[item.id] = item
    doc.pages[0].children = [fA.id, fB.id]

    const editor = makeEditor(doc)
    const origChildA = [...rA.transform]
    const origChildB = [...rB.transform]
    expect(multiFrameLocalTransform(editor, [fA.id, rA.id, fB.id, rB.id], 'rotate-90-right')).toBe(true)
    const afterFrameA = editor.state.doc.nodes[fA.id].transform
    const afterChildA = editor.state.doc.nodes[rA.id].transform
    const afterChildB = editor.state.doc.nodes[rB.id].transform
    expect(afterFrameA[0]).toBeCloseTo(0, 6)
    expect(afterFrameA[1]).toBeCloseTo(1, 6)
    expect(afterFrameA[2]).toBeCloseTo(-1, 6)
    expect(afterFrameA[3]).toBeCloseTo(0, 6)
    expect(afterChildA).toEqual(origChildA)
    expect(afterChildB).toEqual(origChildB)
  })
})

// ============================================================================
// #7064 — Upright Frame flip mirrors radii, individual strokes, gradients & unsafe-end
// ============================================================================
describe('#7064 upright frame flip mirrors asymmetric radii, strokes, gradients and unsafe-end', () => {
  test('childless asymmetric frame flips radii, cornerStyles, individual strokes, bindings, and gradients identically to a rectangle', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('AsymFrameFlip')
    doc.schemaVersion = 38
    const system = emptySystem()
    system.collections['col-1'] = { name: 'Metrics', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes['col-1'] = 'Default'
    system.variables['var-r0'] = { collection: 'col-1', name: 'corner-lg', kind: 'number', values: { Default: 40 } }
    system.variables['var-sw3'] = { collection: 'col-1', name: 'border-lg', kind: 'number', values: { Default: 12 } }
    doc.designSystem = system
    const frame = node('frame', 0, 0, 200, 100)
    frame.name = 'AsymFrame'
    frame.radii = [40, 0, 0, 0]
    frame.cornerStyles = ['angled', 'rounded', 'rounded', 'inside-arc']
    frame.strokeWeights = [0, 0, 0, 12]
    const linearFill = paint('#ff0000', 'linear')
    linearFill.angle = 0
    linearFill.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    frame.fills = [linearFill]
    const sideStroke = stroke('#eab308', 12)
    sideStroke.sideWeights = [0, 0, 0, 12]
    sideStroke.strokeSide = 'left'
    sideStroke.paint = { ...paint('#eab308', 'linear'), angle: 45, stops: [{ offset: 0, color: '#eab308' }, { offset: 1, color: '#22c55e' }] }
    frame.strokes = [sideStroke]
    frame.bindings = { 'radii.0': 'var-r0', 'strokeWeights.3': 'var-sw3' }

    const rect = node('rectangle', 0, 0, 200, 100)
    rect.name = 'AsymRectControl'
    rect.radii = [40, 0, 0, 0]
    rect.cornerStyles = ['angled', 'rounded', 'rounded', 'inside-arc']
    rect.strokeWeights = [0, 0, 0, 12]
    rect.fills = [structuredClone(linearFill)]
    rect.strokes = [structuredClone(sideStroke)]

    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    const beforeBin = encodeDocumentBinary(editor.authoredDocument)
    const versionBefore = editor.state.version
    editor.select([frame.id])

    await dispatchEditorCommand(editor, 'flip-horizontal')
    expect(editor.state.version).toBeGreaterThan(versionBefore)
    const afterH = editor.state.doc.nodes[frame.id]
    expect(afterH.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(afterH.radii).toEqual([0, 40, 0, 0])
    expect(afterH.cornerStyles).toEqual(['rounded', 'angled', 'inside-arc', 'rounded'])
    expect(afterH.strokeWeights).toEqual([0, 12, 0, 0])
    expect(afterH.strokes[0].sideWeights).toEqual([0, 12, 0, 0])
    expect(afterH.strokes[0].strokeSide).toBe('right')
    expect(afterH.fills[0].angle).toBeCloseTo(180, 6)
    expect(afterH.strokes[0].paint.angle).toBeCloseTo(135, 6)
    expect(afterH.bindings).toEqual({ 'radii.1': 'var-r0', 'strokeWeights.1': 'var-sw3' })

    // Verify Rust WASM pixel parity between flipped upright Frame and flipped Rectangle!
    const rectDoc = blank('RectControl')
    rectDoc.schemaVersion = 38
    rectDoc.nodes[rect.id] = rect
    rectDoc.pages[0].children = [rect.id]
    const rectEditor = makeEditor(rectDoc)
    rectEditor.select([rect.id])
    await dispatchEditorCommand(rectEditor, 'flip-horizontal')

    const renderOpts = (pageId: string) => JSON.stringify({
      pageId, width: 200, height: 100, view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic',
    })
    const kFrame = new VectorEngine()
    const kRect = new VectorEngine()
    try {
      kFrame.load_document(JSON.stringify(editor.authoredDocument))
      kRect.load_document(JSON.stringify(rectEditor.authoredDocument))
      const framePx = kFrame.render_rgba(renderOpts(editor.authoredDocument.pages[0].id))
      const rectPx = kRect.render_rgba(renderOpts(rectEditor.authoredDocument.pages[0].id))
      let diff = 0
      for (let i = 0; i < framePx.length; i++) if (Math.abs(framePx[i] - rectPx[i]) > 1) diff++
      expect(diff).toBe(0)
    } finally {
      kFrame.free()
      kRect.free()
    }

    // Vertical flip mirrors top <-> bottom corners, stroke weights, bindings, and gradient angles.
    await dispatchEditorCommand(editor, 'flip-vertical')
    const afterV = editor.state.doc.nodes[frame.id]
    expect(afterV.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(afterV.radii).toEqual([0, 0, 40, 0])
    expect(afterV.cornerStyles).toEqual(['rounded', 'inside-arc', 'angled', 'rounded'])
    expect(afterV.strokeWeights).toEqual([0, 12, 0, 0])
    expect(afterV.fills[0].angle).toBeCloseTo(180, 6)
    expect(afterV.strokes[0].paint.angle).toBeCloseTo(225, 6)
    expect(afterV.bindings).toEqual({ 'radii.2': 'var-r0', 'strokeWeights.1': 'var-sw3' })

    editor.undo()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBin)
  })

  test('auto-layout unsafe-end alignment flips properly on horizontal and vertical flips alongside frame appearance', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('AutoUnsafeFlip')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 240, 140)
    frame.layout = {
      ...defaultLayout(),
      mode: 'horizontal',
      padding: [10, 20, 30, 40],
      justify: 'unsafe-end',
      align: 'unsafe-end',
    }
    frame.radii = [32, 0, 0, 0]
    const st = stroke('#f59e0b', 8)
    st.sideWeights = [0, 0, 0, 8]
    st.strokeSide = 'left'
    frame.strokes = [st]
    const grad = paint('#ff0000', 'linear')
    grad.angle = 0
    grad.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    frame.fills = [grad]
    const child = node('rectangle', 0, 0, 40, 40)
    frame.children = [child.id]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    editor.select([frame.id])
    await dispatchEditorCommand(editor, 'flip-horizontal')
    const h = editor.state.doc.nodes[frame.id]
    expect(h.layout?.padding).toEqual([10, 40, 30, 20])
    expect(h.layout?.justify).toBe('start')
    expect(h.layout?.align).toBe('unsafe-end')
    expect(h.radii).toEqual([0, 32, 0, 0])
    expect(h.strokes[0].strokeSide).toBe('right')
    expect(h.fills[0].angle).toBeCloseTo(180, 6)

    await dispatchEditorCommand(editor, 'flip-vertical')
    const v = editor.state.doc.nodes[frame.id]
    expect(v.layout?.padding).toEqual([30, 40, 10, 20])
    expect(v.layout?.align).toBe('start')
    expect(v.radii).toEqual([0, 0, 32, 0])
  })

  test('mirrors gradient paint.transform, angular gradients, and multiFrameLocalTransform frame flips', () => {
    const doc = blank('MultiFrameAsymFlip')
    doc.schemaVersion = 38
    const makeFrame = (x: number) => {
      const f = node('frame', x, 0, 160, 80)
      f.radii = [24, 0, 0, 0]
      f.strokeWeights = [0, 0, 0, 6]
      const radial = paint('#ff0000', 'radial')
      radial.transform = [0.8, 0, 0, 0.8, 0.2, 0.1]
      radial.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
      const angular = paint('#00ff00', 'angular')
      angular.angle = 30
      angular.stops = [{ offset: 0, color: '#00ff00' }, { offset: 1, color: '#0000ff' }]
      f.fills = [radial, angular]
      return f
    }
    const f1 = makeFrame(0)
    const f2 = makeFrame(240)
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]

    const editor = makeEditor(doc)
    expect(multiFrameLocalTransform(editor, [f1.id, f2.id], 'flip-horizontal')).toBe(true)
    for (const id of [f1.id, f2.id]) {
      const f = editor.state.doc.nodes[id]
      expect(f.radii).toEqual([0, 24, 0, 0])
      expect(f.strokeWeights).toEqual([0, 6, 0, 0])
      expect(f.fills[0].transform).toEqual([-0.8, 0, 0, 0.8, 0.8, 0.1])
      expect(f.fills[1].transform).toEqual([-1, 0, 0, 1, 1, 0])
    }
    // Second horizontal flip is an exact involution.
    expect(multiFrameLocalTransform(editor, [f1.id, f2.id], 'flip-horizontal')).toBe(true)
    for (const id of [f1.id, f2.id]) {
      const f = editor.state.doc.nodes[id]
      expect(f.radii).toEqual([24, 0, 0, 0])
      expect(f.strokeWeights).toEqual([0, 0, 0, 6])
      expect(f.fills[0].transform?.[0]).toBeCloseTo(0.8, 8)
      expect(f.fills[0].transform?.[4]).toBeCloseTo(0.2, 8)
      expect(f.fills[1].transform).toEqual([1, 0, 0, 1, 0, 0])
    }
  })
})

// ============================================================================
// #7091 — Verification on real 117.sketch Rectangle 4 (no CPU ghost pixels)
// ============================================================================
describe('#7091 real 117.sketch Rectangle 4 CPU render & undo verification', () => {
  test('resizing, moving, and undoing Rectangle 4 keeps exact 117.sketch state and 0-byte CPU render diff', () => {
    const raw = readFileSync(resolve(process.cwd(), '../../testing/fixtures/user-regression-20261109/117.sketch'))
    if (raw.subarray(0, 40).toString().startsWith('version https://git-lfs')) return
    const doc = validateDocument(parseDocumentJson(import_sketch_json(raw)).document as DesignDocument)
    const id = 'DF2123FA-F0A2-42F7-9870-9A0B36ADB664'
    const pageId = doc.pages[0].id
    const editor = makeEditor(doc)
    const initialBin = encodeDocumentBinary(editor.authoredDocument)

    // 1. Resize height 19.43 -> 21, then move (+1.95, +1.57), then undo both cleanly.
    editor.update([id], target => {
      const sy = 21 / target.height
      target.height = 21
      if (target.network) {
        for (const v of target.network.vertices) v.y *= sy
      }
    }, 'Resize H=21')
    expect(editor.authoredDocument.nodes[id].height).toBeCloseTo(21, 6)
    editor.update([id], target => {
      target.transform = [
        target.transform[0], target.transform[1], target.transform[2], target.transform[3],
        target.transform[4] + 1.95, target.transform[5] + 1.57,
      ]
    }, 'Move R4')
    editor.undo()
    expect(editor.authoredDocument.nodes[id].height).toBeCloseTo(21, 6)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initialBin)

    // 2. Live VectorEngine CPU damage + render_rgba at 2628.2% zoom has 0-byte diff vs fresh engine.
    const font = readFileSync(resolve(process.cwd(), 'public/fonts/inter/Inter-Regular.ttf'))
    const zoom = 26.282
    const view = { x: 512 - 821 * zoom, y: 384 - 438.5 * zoom, zoom }
    const opts = JSON.stringify({
      pageId, view: { x: view.x - 512, y: view.y - 512, zoom }, width: 256, height: 256,
      grid: false, checkerboard: false, transparent: false, rasterProfile: 'analytic',
    })
    const live = new VectorEngine()
    const fresh = new VectorEngine()
    try {
      live.load_font(font)
      fresh.load_font(font)
      live.load_document(JSON.stringify(doc))
      fresh.load_document(JSON.stringify(doc))
      const beforeTile = live.render_rgba(opts)
      const movedNode = structuredClone(doc.nodes[id])
      movedNode.transform[4] += 1.95
      movedNode.transform[5] += 1.57
      live.apply_document_patch_with_damage(JSON.stringify({ fields: {}, nodes: { [id]: movedNode } }))
      live.render_rgba(opts)
      live.apply_document_patch_with_damage(JSON.stringify({ fields: {}, nodes: { [id]: doc.nodes[id] } }))
      const undoneTile = live.render_rgba(opts)
      const freshTile = fresh.render_rgba(opts)
      expect(Buffer.compare(undoneTile, beforeTile)).toBe(0)
      expect(Buffer.compare(undoneTile, freshTile)).toBe(0)
    } finally {
      live.free()
      fresh.free()
    }
  })
})
