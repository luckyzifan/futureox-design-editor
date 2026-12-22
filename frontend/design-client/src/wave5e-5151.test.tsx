// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { initializePicking, kernelSvgPaths } from './kernel/picking'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, paint, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { prepareSelectionScaleBake } from './selection-scale'
import {
  cancelQuadTransform,
  endQuadTransform,
  finishQuadDrag,
  moveQuadCorner,
  moveQuadEdge,
  quadTransformSnapshot,
  requestQuadTransform,
} from './quad-transform-session'
import { sketchSourceOverrideInventory, writeSketchSourceOverrides } from './sketch-source-overrides'
import { ComponentPanel } from './ComponentPanel'
import { Inspector } from './Inspector'
import { LayoutPanel } from './LayoutPanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { Layers } from './Layers'
import { NodeExportPanel } from './NodeExportPanel'
import { SketchPinControls } from './SketchPinControls'
import { SketchCornerControls } from './SketchCornerControls'
import { interfacePreference } from './interface-preference'
import { setSketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'
import { selectionColors, replaceSelectionColor } from './selection-colors'
import { canSizeToFill, sizeSelectionToFill } from './sketch-sizing-commands'
import { sketchAutoPin } from './sketch-auto-pin'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { defaultSketchFade, writeSharedStyleFade } from './sketch-shared-fade'
import { defaultSharedCorners } from './sketch-shared-corners'
import { populateSketchData, registerSketchDataset, removeSketchDataset } from './sketch-data'
import { dispatchEditorCommand } from './editor-commands'
import { bindSketchSymbolDialog } from './sketch-symbol'
import { canDetachSketchSymbols, detachSketchSymbols } from './sketch-detach'
import { createMain, insertInstance } from './components'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let mounted: { host: HTMLDivElement; root: Root } | null = null
const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT

function mount(element: ReactElement) {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

beforeAll(async () => {
  await initializePicking()
})

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
})

describe('Wave 5E (#5151): Sketch editing, Scale, Quad Transform, Overrides, Layout & Hierarchy', () => {
  it('1. Scale (K) preserves MAX_SKETCH_RADIUS (1e7) at 200% and 50% while scaling normal radii', () => {
    const doc = blank('Scale Max Radius')
    const pill = node('rectangle', 0, 0, 120, 40)
    pill.radii = [MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS]
    pill.cornerRadius = MAX_SKETCH_RADIUS
    const normal = node('rectangle', 150, 0, 100, 50)
    normal.radii = [12, 12, 12, 12]
    doc.nodes[pill.id] = pill
    doc.nodes[normal.id] = normal
    doc.pages[0].children = [pill.id, normal.id]

    const bake200 = prepareSelectionScaleBake(doc, doc.pages[0].id, [pill.id, normal.id], 2)
    expect(bake200.patches[pill.id]?.radii).toEqual([1e7, 1e7, 1e7, 1e7])
    expect(bake200.patches[pill.id]?.cornerRadius).toBe(1e7)
    expect(bake200.patches[normal.id]?.radii).toEqual([24, 24, 24, 24])

    const bake50 = prepareSelectionScaleBake(doc, doc.pages[0].id, [pill.id, normal.id], 0.5)
    expect(bake50.patches[pill.id]?.radii).toEqual([1e7, 1e7, 1e7, 1e7])
    expect(bake50.patches[pill.id]?.cornerRadius).toBe(1e7)
    expect(bake50.patches[normal.id]?.radii).toEqual([6, 6, 6, 6])

    // Verify real WASM kernel accepts committing the 200% scale cleanly.
    const editor = new Editor(doc)
    try {
      editor.select([pill.id])
      editor.change('Scale 200%', draft => {
        Object.assign(draft.nodes[pill.id], bake200.patches[pill.id])
      })
      expect(editor.state.doc.nodes[pill.id].radii).toEqual([1e7, 1e7, 1e7, 1e7])
    } finally { editor.dispose() }
  })

  it('2. Quad Transform (⌃⌘T) supports affine-only layers, rolls back multi-drag on Esc, and enforces guards', () => {
    const doc = blank('Quad Transform')
    const frame = node('frame', 0, 0, 100, 100)
    const lockedParent = node('frame', 200, 0, 100, 100)
    lockedParent.locked = true
    const lockedChild = node('rectangle', 10, 10, 40, 40)
    lockedParent.children = [lockedChild.id]
    const section = node('section', 400, 0, 150, 150)
    const comp = node('frame', 600, 0, 80, 80)
    const inner = node('rectangle', 5, 5, 30, 30)
    comp.children = [inner.id]
    doc.nodes[frame.id] = frame
    doc.nodes[lockedParent.id] = lockedParent
    doc.nodes[lockedChild.id] = lockedChild
    doc.nodes[section.id] = section
    doc.nodes[comp.id] = comp
    doc.nodes[inner.id] = inner
    doc.pages[0].children = [frame.id, lockedParent.id, section.id, comp.id]
    const compId = createMain(doc, [comp.id], doc.pages[0].id)
    const instId = insertInstance(doc, compId, doc.pages[0].id, { x: 700, y: 0 })

    const editor = new Editor(doc)
    try {
      // Guards: locked parent, ancestor-locked child, section, instanceOrigin descendant.
      editor.select([lockedParent.id])
      expect(requestQuadTransform(editor)).toBe(false)
      editor.select([lockedChild.id])
      expect(requestQuadTransform(editor)).toBe(false)
      editor.select([section.id])
      expect(requestQuadTransform(editor)).toBe(false)
      const instChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId)!
      editor.select([instChild.id])
      expect(requestQuadTransform(editor)).toBe(false)

      // Affine-only frame skew drag succeeds and produces valid affine matrix.
      editor.select([frame.id])
      expect(requestQuadTransform(editor)).toBe(true)
      expect(quadTransformSnapshot()?.affineOnly).toBe(true)
      const origTransform = [...editor.state.doc.nodes[frame.id].transform]
      moveQuadCorner(editor, 0, { x: 15, y: 0 })
      expect(quadTransformSnapshot()?.error).toBeUndefined()
      expect(editor.state.doc.nodes[frame.id].transform[4]).toBeCloseTo(15, 5)
      finishQuadDrag(editor)
      // Second drag in same session via edge midpoint.
      moveQuadEdge(editor, 1, { x: 120, y: 50 })
      finishQuadDrag(editor)
      // Esc cancels ALL drags from this session back to initial state!
      cancelQuadTransform(editor)
      expect(editor.state.doc.nodes[frame.id].transform).toEqual(origTransform)

      // Re-open, drag, and Enter commits as one undoable entry.
      expect(requestQuadTransform(editor)).toBe(true)
      moveQuadCorner(editor, 0, { x: 20, y: 0 })
      finishQuadDrag(editor)
      endQuadTransform(editor)
      expect(editor.state.doc.nodes[frame.id].transform[4]).toBeCloseTo(20, 5)
      editor.undo()
      expect(editor.state.doc.nodes[frame.id].transform).toEqual(origTransform)
    } finally {
      cancelQuadTransform(editor)
      editor.dispose()
    }
  })

  it('3. Component source override inventory discovers nested group layers, deduplicates UI, resets Default overrides cleanly, applies Shared Corners/Fade, and enforces ancestor locks', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch Overrides')
    doc.schemaVersion = 38
    const sys = emptySystem()
    const layerStyleId = 'ls-card'
    sys.styles[layerStyleId] = {
      kind: 'paint',
      name: 'Card Style',
      value: [paint('#00aa55', 'solid')],
      sketchCorners: { ...defaultSharedCorners(), enabled: true, radii: [16, 16, 16, 16], style: 0 },
    }
    const textStyleId = 'ts-title'
    sys.styles[textStyleId] = {
      kind: 'text',
      name: 'Heading',
      value: { fontId: 'default', fontSize: 28, weight: 700, color: '#ff0055' },
    }
    const colId = 'col-1'
    sys.collections[colId] = { name: 'Colors', modes: ['m1'], defaultMode: 'm1' }
    sys.activeModes[colId] = 'm1'
    const varId = 'var-accent'
    sys.variables[varId] = { name: 'Accent', collection: colId, kind: 'color', values: { m1: '#2244ff' } }
    doc.designSystem = sys
    const sharedFade = defaultSketchFade()
    writeSharedStyleFade(doc, layerStyleId, sharedFade)

    const sym = node('frame', 0, 0, 200, 120)
    sym.name = 'CardSym'
    const directText = node('text', 10, 10, 100, 20)
    directText.name = 'DirectText'
    directText.text = 'Direct'
    const innerGroup = node('group', 10, 40, 180, 60)
    innerGroup.name = 'InnerGroup'
    const nestedText = node('text', 0, 0, 120, 24)
    nestedText.name = 'TitleText'
    nestedText.text = 'Nested Title'
    const bgRect = node('rectangle', 0, 30, 180, 30)
    bgRect.name = 'BgRect'
    bgRect.fills = [paint('#cccccc', 'solid')]
    innerGroup.children = [nestedText.id, bgRect.id]
    sym.children = [directText.id, innerGroup.id]
    doc.nodes[sym.id] = sym
    doc.nodes[directText.id] = directText
    doc.nodes[innerGroup.id] = innerGroup
    doc.nodes[nestedText.id] = nestedText
    doc.nodes[bgRect.id] = bgRect
    doc.pages[0].children = [sym.id]
    const symId = createMain(doc, [sym.id], doc.pages[0].id)

    // 3a. Nested layer inside group is discovered in sketchSourceOverrideInventory!
    const inv = sketchSourceOverrideInventory(doc, doc.nodes[symId])
    expect(inv).toBeTruthy()
    expect(inv!.rows.some(r => r.name.includes('DirectText'))).toBe(true)
    expect(inv!.rows.some(r => r.name.includes('TitleText'))).toBe(true)

    const instId = insertInstance(doc, symId, doc.pages[0].id, { x: 260, y: 0 })
    const editor = new Editor(doc)
    try {
      // 3b. ComponentPanel renders SketchSourceOverrideSettings without duplicate sketch-manage-overrides.
      editor.select([symId])
      const { host: srcHost } = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[symId]} ids={[symId]} />)
      expect(srcHost.querySelector('.sketch-source-override-settings')).toBeTruthy()
      expect(srcHost.querySelector('[data-testid="sketch-manage-overrides"]')).toBeNull()

      // 3c. Instance override: apply Layer Style (with Shared Corners + Fade), Text Style, Color Var, then switch back to Default.
      editor.select([instId])
      const { host } = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />)
      const bgChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.name === 'BgRect')!
      const titleChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId && n.name === 'TitleText')!

      const layerSelect = host.querySelector<HTMLSelectElement>(`select[aria-label="Layer style override ${bgChild.name}"]`)!
      act(() => {
        layerSelect.value = layerStyleId
        layerSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      const afterLayer = editor.state.doc.nodes[bgChild.id]
      expect(afterLayer.styleRefs?.fills).toBe(layerStyleId)
      expect(afterLayer.radii).toEqual([16, 16, 16, 16])
      expect(afterLayer.sketchFade?.enabled).toBe(true)

      // Switch Layer Style back to Default -> removes override entry & restores master gray fill + [0,0,0,0] radii!
      act(() => {
        layerSelect.value = ''
        layerSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(editor.state.doc.nodes[instId].instance?.overrides[bgChild.instanceOrigin!.key]).toBeUndefined()
      expect(editor.state.doc.nodes[bgChild.id].fills[0].color).toBe('#cccccc')
      expect(editor.state.doc.nodes[bgChild.id].radii).toEqual([0, 0, 0, 0])
      expect(editor.state.doc.nodes[bgChild.id].sketchFade).toBeUndefined()

      // Switch Text Style override -> Default.
      const textSelect = host.querySelector<HTMLSelectElement>(`select[aria-label="Text style override ${titleChild.name}"]`)!
      act(() => {
        textSelect.value = textStyleId
        textSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(editor.state.doc.nodes[titleChild.id].fontSize).toBe(28)
      act(() => {
        textSelect.value = ''
        textSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(editor.state.doc.nodes[instId].instance?.overrides[titleChild.instanceOrigin!.key]).toBeUndefined()
      expect(editor.state.doc.nodes[titleChild.id].fontSize).toBe(nestedText.fontSize)

      // Switch Color Variable override -> Default.
      const colorSelect = host.querySelector<HTMLSelectElement>(`select[aria-label="Color variable override ${bgChild.name}"]`)!
      act(() => {
        colorSelect.value = varId
        colorSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(editor.state.doc.nodes[bgChild.id].bindings?.['fills.0.color']).toBe(varId)
      act(() => {
        colorSelect.value = ''
        colorSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(editor.state.doc.nodes[instId].instance?.overrides[bgChild.instanceOrigin!.key]).toBeUndefined()

      // 3d. Ancestor lock disables all SketchSymbolOverrides inputs even when instance.locked is false.
      const lockWrapper = node('frame', 240, 0, 260, 160)
      lockWrapper.locked = true
      editor.change('Wrap instance in locked ancestor', draft => {
        draft.nodes[lockWrapper.id] = lockWrapper
        const page = draft.pages[0]
        page.children = page.children.filter(cid => cid !== instId)
        lockWrapper.children = [instId]
        page.children.push(lockWrapper.id)
      })
      editor.select([instId])
      const { host: lockedHost } = mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />)
      const inputs = [...lockedHost.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('.sketch-symbol-overrides input, .sketch-symbol-overrides select, .sketch-symbol-overrides button')]
      expect(inputs.length).toBeGreaterThan(0)
      expect(inputs.every(el => el.disabled)).toBe(true)
    } finally { editor.dispose() }
  })

  it('4. resizesContent=false preserves relative %, Sketch boolean inherits bottom style, and Inspector allows switching back to Add Shapes', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Resize and Boolean')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 400, 400)
    setSketchFrameAdjustsContent(doc, frame, false)
    const child = node('rectangle', 0, 0, 200, 100)
    child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'relative', heightRatio: 0.25 }
    frame.children = [child.id]
    const bottomRed = node('rectangle', 500, 0, 80, 80)
    bottomRed.fills = [paint('#ff0000', 'solid')]
    const topBlue = node('ellipse', 520, 20, 80, 80)
    topBlue.fills = [paint('#0000ff', 'solid')]
    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.nodes[bottomRed.id] = bottomRed
    doc.nodes[topBlue.id] = topBlue
    doc.pages[0].children = [frame.id, bottomRed.id, topBlue.id]

    const patches = sketchFrameContentPatches(doc, frame.id, { width: 500, height: 400 })
    expect(patches?.[child.id]?.sizing?.width).toBe('relative')
    expect(patches?.[child.id]?.sizing?.widthRatio).toBeCloseTo(0.4, 6)
    expect(patches?.[child.id]?.sizing?.height).toBe('relative')
    expect(patches?.[child.id]?.sizing?.heightRatio).toBeCloseTo(0.25, 6)

    const editor = new Editor(doc)
    try {
      editor.select([bottomRed.id, topBlue.id])
      await dispatchEditorCommand(editor, 'boolean-union')
      const boolId = editor.state.selection[0]
      const boolNode = editor.state.doc.nodes[boolId]
      expect(boolNode.booleanOperation).toBe('union')
      expect(boolNode.fills[0].color).toBe('#ff0000')

      // Inspector in Sketch mode shows operation select even when currently 'union' so user can switch back to Add Shapes.
      const { host } = mount(<Inspector editor={editor} />)
      const section = host.querySelector('[data-testid="boolean-inspector-section"]')!
      expect(section.querySelector('button[aria-label="Boolean operation"]')).toBeTruthy()
    } finally { editor.dispose() }
  })

  it('5.1 Selection colors resolves styleRefs.textStyle and enforces Sketch override locks', () => {
    const doc = blank('Selection Colors')
    doc.schemaVersion = 38
    const sys = emptySystem()
    const tsId = 'ts-body'
    sys.styles[tsId] = { kind: 'text', name: 'Body', value: { fontId: 'default', fontSize: 16, weight: 400, color: '#112233' } }
    doc.designSystem = sys
    const txt = node('text', 0, 0, 100, 24)
    txt.text = 'Hello'
    txt.fills = [paint('#112233', 'solid')]
    txt.styleRefs = { textStyle: tsId }
    txt.textRuns = [{ start: 0, end: 5, color: '#112233' }]
    doc.nodes[txt.id] = txt

    const sym = node('frame', 200, 0, 100, 100)
    const swatch = node('rectangle', 0, 0, 50, 50)
    swatch.fills = [paint('#abcdef', 'solid')]
    sym.children = [swatch.id]
    doc.nodes[sym.id] = sym
    doc.nodes[swatch.id] = swatch
    doc.pages[0].children = [txt.id, sym.id]
    const symId = createMain(doc, [sym.id], doc.pages[0].id)
    doc.nodes[symId].component!.disabledOverrides = [swatch.id]
    const instId = insertInstance(doc, symId, doc.pages[0].id, { x: 400, y: 0 })

    const editor = new Editor(doc)
    try {
      const textColors = selectionColors(editor.state.doc, [txt.id], { separateStyles: true })
      expect(textColors[0]?.styleId).toBe(tsId)
      expect(textColors[0]?.uses.every(u => u.linked)).toBe(true)

      const instColors = selectionColors(editor.state.doc, [instId], { separateStyles: true })
      const swatchColor = instColors.find(g => g.color === '#abcdef')!
      expect(swatchColor.uses.every(u => u.overrideLocked)).toBe(true)
      const instChild = editor.state.doc.nodes[swatchColor.uses[0].id]
      expect(() => replaceSelectionColor(instChild, swatchColor.uses, '#000000')).toThrow()
    } finally { editor.dispose() }
  })

  it('5.2 Size to Fill scales axis-aligned vectors & groups and rejects ancestor-locked layers', () => {
    const doc = blank('Size To Fill')
    const frame = node('frame', 0, 0, 400, 200)
    const vec = node('vector', 20, 20, 100, 50)
    vec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 100, y: 50 },
        { id: 'v3', x: 0, y: 50 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'evenodd',
    }
    const grp = node('group', 10, 10, 100, 50)
    const grpRect = node('rectangle', 0, 0, 100, 50)
    grp.children = [grpRect.id]
    frame.children = [vec.id, grp.id]

    const lockedOuter = node('frame', 500, 0, 200, 200)
    lockedOuter.locked = true
    const innerFrame = node('frame', 0, 0, 100, 100)
    const innerChild = node('rectangle', 0, 0, 50, 50)
    innerFrame.children = [innerChild.id]
    lockedOuter.children = [innerFrame.id]

    for (const n of [frame, vec, grp, grpRect, lockedOuter, innerFrame, innerChild]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id, lockedOuter.id]

    const editor = new Editor(doc)
    try {
      expect(canSizeToFill(editor.state.doc, [innerChild.id], editor.parentMap())).toBe(false)

      editor.select([vec.id])
      expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)
      const scaledVec = editor.state.doc.nodes[vec.id]
      expect(scaledVec.width).toBeCloseTo(400, 3)
      expect(scaledVec.height).toBeCloseTo(200, 3)
      expect(Math.max(...scaledVec.network!.vertices.map(v => v.x))).toBeCloseTo(400, 3)
      expect(Math.max(...scaledVec.network!.vertices.map(v => v.y))).toBeCloseTo(200, 3)

      editor.select([grp.id])
      expect(sizeSelectionToFill(editor, ['width', 'height'])).toBe(true)
      expect(editor.state.doc.nodes[grpRect.id].width).toBeCloseTo(400, 3)
      expect(editor.state.doc.nodes[grpRect.id].height).toBeCloseTo(200, 3)
    } finally { editor.dispose() }
  })

  it('5.3 SketchPinControls un-stretches on W click, LayoutPanel stack relative % converts 100/400 -> 25%, and sketchAutoPin syncs sketchFixedUnpinnedAxes', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Pinning and Stack Percent')
    const frame = node('frame', 0, 0, 400, 400)
    const stretched = node('rectangle', 20, 20, 200, 80)
    stretched.constraints = { horizontal: 'stretch', vertical: 'scale' }
    frame.children = [stretched.id]

    const stack = node('frame', 500, 0, 400, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0] }
    const item = node('rectangle', 0, 0, 100, 50)
    item.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    stack.children = [item.id]

    for (const n of [frame, stretched, stack, item]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id, stack.id]

    const editor = new Editor(doc)
    try {
      // Pinning: clicking W on horizontal stretch clears stretch and fixes width.
      const { host } = mount(<SketchPinControls editor={editor} node={editor.state.doc.nodes[stretched.id]} disabled={false} />)
      const wBtn = host.querySelector<HTMLButtonElement>('.pin-sizing-width')!
      expect(wBtn.getAttribute('aria-pressed')).toBe('false')
      act(() => wBtn.click())
      expect(editor.state.doc.nodes[stretched.id].constraints?.horizontal).toBe('start')
      expect(editor.state.doc.nodes[stretched.id].sizing?.width ?? 'fixed').toBe('fixed')

      // sketchAutoPin syncs sketchFixedUnpinnedAxes.
      editor.select([stretched.id])
      sketchAutoPin(editor, 'selection')
      expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[stretched.id], 'sketchFixedUnpinnedAxes')).toBeUndefined()

      // Stack child 100px inside 400px stack -> relative converts to 0.25 (25%), not 1 (100%).
      editor.select([item.id])
      const { host: layoutHost } = mount(<LayoutPanel editor={editor} node={editor.state.doc.nodes[item.id]} ids={[item.id]} uiMode="sketch" />)
      const widthMenuTrigger = layoutHost.querySelector<HTMLButtonElement>('[data-axis="width"] button')!
      act(() => widthMenuTrigger.click())
      const relativeOpt = document.querySelector<HTMLButtonElement>('[role="option"][data-value="relative"]')!
      act(() => relativeOpt.click())
      expect(editor.state.doc.nodes[item.id].sizing?.width).toBe('relative')
      expect(editor.state.doc.nodes[item.id].sizing?.widthRatio).toBeCloseTo(0.25, 4)
    } finally { editor.dispose() }
  })

  it('5.4 Sketch Data handles nested instances, disabled overrides, multi-fill stacks, single explicit field on cards, and Frame avatar slots', () => {
    const doc = blank('Sketch Data')
    // Inner symbol with text + multi-fill avatar.
    const innerSym = node('frame', 0, 0, 100, 100)
    innerSym.name = 'BadgeSym'
    const badgeText = node('text', 0, 0, 80, 20)
    badgeText.name = 'Name'
    badgeText.text = 'Old'
    const blockedText = node('text', 0, 24, 80, 20)
    blockedText.name = 'Role'
    blockedText.text = 'LockedRole'
    const avatar = node('rectangle', 0, 50, 40, 40)
    avatar.name = 'Avatar'
    avatar.fills = [paint('#111111', 'solid'), Object.assign(paint('#ffffff', 'image'), { image: PNG_1X1 })]
    innerSym.children = [badgeText.id, blockedText.id, avatar.id]
    for (const n of [innerSym, badgeText, blockedText, avatar]) doc.nodes[n.id] = n
    doc.pages[0].children = [innerSym.id]
    const innerSymId = createMain(doc, [innerSym.id], doc.pages[0].id)
    writeSketchSourceOverrides(doc, doc.nodes[innerSymId], [
      { _class: 'overrideProperty', overrideName: `${badgeText.id}_stringValue`, canOverride: true },
      { _class: 'overrideProperty', overrideName: `${blockedText.id}_stringValue`, canOverride: false },
      { _class: 'overrideProperty', overrideName: `${avatar.id}_image`, canOverride: true },
    ])

    // Outer symbol containing nested instance of innerSym.
    const outerSym = node('frame', 200, 0, 140, 140)
    outerSym.name = 'OuterCard'
    doc.nodes[outerSym.id] = outerSym
    doc.pages[0].children.push(outerSym.id)
    const nestedInstId = insertInstance(doc, innerSymId, doc.pages[0].id, { x: 10, y: 10 }, outerSym.id)
    const outerSymId = createMain(doc, [outerSym.id], doc.pages[0].id)
    const outerInstId = insertInstance(doc, outerSymId, doc.pages[0].id, { x: 400, y: 0 })

    // Plain card frame with two texts and a Frame-kind Avatar slot.
    const card = node('frame', 600, 0, 200, 120)
    const cardName = node('text', 10, 10, 100, 20); cardName.name = 'Name'; cardName.text = 'OldName'
    const cardRole = node('text', 10, 40, 100, 20); cardRole.name = 'Role'; cardRole.text = 'KeepRole'
    const frameAvatar = node('frame', 120, 10, 60, 60); frameAvatar.name = 'Avatar'
    card.children = [cardName.id, cardRole.id, frameAvatar.id]
    for (const n of [card, cardName, cardRole, frameAvatar]) doc.nodes[n.id] = n
    doc.pages[0].children.push(card.id)

    const editor = new Editor(doc)
    const ds = registerSketchDataset(editor, {
      id: 'wave5e-test-json',
      name: 'Users',
      kind: 'json',
      items: ['Alice'],
      fields: ['name', 'role', 'avatar'],
      records: [{ name: 'Alice', role: 'Engineer', avatar: PNG_1X1 }],
    })
    try {
      populateSketchData(editor, { datasetId: ds.id, targetIds: [outerInstId], order: 'sequential' })
      const nestedKey = doc.nodes[nestedInstId].componentKey || nestedInstId
      const overrides = editor.state.doc.nodes[outerInstId].instance!.overrides
      expect(overrides[`${nestedKey}/${badgeText.id}`]?.text).toBe('Alice')
      expect(overrides[`${nestedKey}/${blockedText.id}`]).toBeUndefined()
      const avatarFills = overrides[`${nestedKey}/${avatar.id}`]?.fills as DesignNode['fills']
      expect(avatarFills.length).toBe(2)
      expect(avatarFills[0].kind).toBe('solid')
      expect(avatarFills[1].kind).toBe('image')

      // Card with explicitField='name' only updates Name, NOT Role.
      populateSketchData(editor, { datasetId: ds.id, targetIds: [card.id], field: 'name', order: 'sequential' })
      expect(editor.state.doc.nodes[cardName.id].text).toBe('Alice')
      expect(editor.state.doc.nodes[cardRole.id].text).toBe('KeepRole')

      // Card with explicitField='avatar' fills the Frame-kind Avatar slot!
      populateSketchData(editor, { datasetId: ds.id, targetIds: [card.id], field: 'avatar', order: 'sequential' })
      expect(editor.state.doc.nodes[frameAvatar.id].fills.some(f => f.kind === 'image')).toBe(true)
    } finally {
      removeSketchDataset(editor, ds.id)
      editor.dispose()
    }
  })

  it('5.5 Text on Path enforces ancestor-lock/instance/hidden guards and accepts boolean shapes', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Text on Path')
    const hiddenRect = node('rectangle', 0, 0, 120, 40)
    hiddenRect.visible = false
    const a = node('rectangle', 0, 0, 60, 60)
    const b = node('ellipse', 30, 0, 60, 60)
    const txt = node('text', 0, 0, 100, 24); txt.text = 'Curved'
    const lockedWrap = node('frame', 300, 0, 200, 100); lockedWrap.locked = true
    const lockedTxt = node('text', 0, 0, 80, 20); lockedTxt.text = 'Locked'
    const lockedShape = node('rectangle', 0, 0, 100, 40)
    lockedWrap.children = [lockedShape.id, lockedTxt.id]

    for (const n of [hiddenRect, a, b, txt, lockedWrap, lockedTxt, lockedShape]) doc.nodes[n.id] = n
    doc.pages[0].children = [a.id, b.id, hiddenRect.id, txt.id, lockedWrap.id]

    const editor = new Editor(doc)
    try {
      // Ancestor-locked text must not attach textPath or switch tool.
      editor.select([lockedTxt.id])
      await dispatchEditorCommand(editor, 'sketch-text-on-path')
      expect(editor.state.doc.nodes[lockedTxt.id].textPath).toBeUndefined()

      // Create boolean union and verify Text on Path skips hiddenRect and attaches to the boolean shape!
      editor.select([a.id, b.id])
      await dispatchEditorCommand(editor, 'boolean-union')
      const boolId = editor.state.selection[0]
      editor.select([boolId, txt.id])
      await dispatchEditorCommand(editor, 'sketch-text-on-path')
      expect(editor.state.doc.nodes[txt.id].textPath?.network.vertices.length).toBeGreaterThanOrEqual(2)
    } finally { editor.dispose() }
  })

  it('5.6 MultiSelectionInspector exposes Sketch layout & corner style and routes Create Symbol through dialog', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Multi Selection')
    const r1 = node('rectangle', 0, 0, 80, 80); r1.radii = [8, 8, 8, 8]
    const r2 = node('rectangle', 100, 0, 80, 80); r2.radii = [8, 8, 8, 8]
    doc.nodes[r1.id] = r1
    doc.nodes[r2.id] = r2
    doc.pages[0].children = [r1.id, r2.id]

    const editor = new Editor(doc)
    let dialogOpened = false
    const unbind = bindSketchSymbolDialog(editor, () => { dialogOpened = true; return true })
    try {
      editor.select([r1.id, r2.id])
      const { host } = mount(<MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]} />)
      expect(host.querySelector('[data-property-section="layout"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="multi-sketch-corner-style"]')).toBeTruthy()
      const createBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => /create (component|symbol)/i.test(b.textContent ?? ''))!
      act(() => createBtn.click())
      expect(dialogOpened).toBe(true)
    } finally {
      unbind()
      editor.dispose()
    }
  })

  it('5.7 Mask indicators in Sketch Layers, Create Slice inside instance/componentSet, per-corner Rounded preserving Smooth, and sketch-detach variant/setProps', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Mask Slice Corner Detach')
    doc.schemaVersion = 38
    const grp = node('frame', 0, 0, 120, 120)
    const maskLayer = node('rectangle', 0, 0, 100, 100); maskLayer.mask = true
    const clipped = node('rectangle', 10, 10, 80, 80)
    grp.children = [maskLayer.id, clipped.id]
    const smoothRect = node('rectangle', 200, 0, 100, 100)
    smoothRect.radii = [16, 16, 16, 16]
    smoothRect.smoothing = 0.6

    // Variant set (section) containing a nested Section containing a Variant, plus set-level property.
    const setNode = node('section', 400, 0, 300, 200)
    setNode.componentSet = true
    const sec = node('section', 10, 10, 260, 160)
    const variant = node('frame', 20, 20, 100, 60)
    const vText = node('text', 5, 5, 80, 20); vText.text = 'Default'; vText.componentKey = 'label-key'
    variant.children = [vText.id]
    variant.component = { variants: { State: 'Default' }, properties: {} }
    sec.children = [variant.id]
    setNode.children = [sec.id]
    setNode.componentSetProperties = {
      prop1: { name: 'Label', kind: 'text', defaultValue: 'Default', targetKey: 'label-key' },
    }
    const directSet = node('frame', 400, 260, 160, 100)
    directSet.componentSet = true
    const directVariant = node('frame', 10, 10, 80, 50)
    directVariant.component = { variants: { State: 'Default' }, properties: {} }
    directSet.children = [directVariant.id]
    const outerSet = node('frame', 800, 0, 200, 160)
    outerSet.componentSet = true
    const outerSym = node('frame', 10, 10, 160, 120)
    outerSym.component = { variants: { Kind: 'Primary' }, properties: {} }
    outerSet.children = [outerSym.id]

    for (const n of [grp, maskLayer, clipped, smoothRect, setNode, sec, variant, vText, directSet, directVariant, outerSet, outerSym]) doc.nodes[n.id] = n
    doc.pages[0].children = [grp.id, smoothRect.id, setNode.id, directSet.id, outerSet.id]
    const nestedVarInstId = insertInstance(doc, variant.id, doc.pages[0].id, { x: 10, y: 10 }, outerSym.id)
    const nestedKey = doc.nodes[nestedVarInstId].componentKey || nestedVarInstId
    outerSet.componentSetProperties = {
      outerProp: { name: 'OuterLabel', kind: 'text', defaultValue: 'FromSetDefault', targetKey: `${nestedKey}/label-key` },
    }
    const outerInstId = insertInstance(doc, outerSym.id, doc.pages[0].id, { x: 1060, y: 0 })
    doc.nodes[outerInstId].instance!.propertyValues = { outerProp: 'FromSetProp' }

    const editor = new Editor(doc)
    try {
      // 5.7a Layers in Sketch mode shows mask & crop attributes.
      const { host: layersHost } = mount(<Layers editor={editor} />)
      expect(layersHost.querySelector(`[data-testid="layer-${maskLayer.id}"]`)?.getAttribute('data-mask-role')).toBe('mask')
      expect(layersHost.querySelector(`[data-testid="layer-${clipped.id}"]`)?.getAttribute('data-mask-crop')).toBe('up')

      // 5.7b Create Slice from Layer succeeds for instance descendant and componentSet variant (placed on page root).
      const instChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === outerInstId)!
      const { host: exportHost1 } = mount(<NodeExportPanel editor={editor} node={instChild} />)
      const sliceBtn1 = exportHost1.querySelector<HTMLButtonElement>('button.create-slice-button')!
      act(() => sliceBtn1.click())
      const slice1Id = editor.state.selection[0]
      expect(editor.state.doc.nodes[slice1Id]?.kind).toBe('slice')
      expect(editor.state.doc.pages[0].children).toContain(slice1Id)

      const { host: exportHost2 } = mount(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[directVariant.id]} />)
      const sliceBtn2 = exportHost2.querySelector<HTMLButtonElement>('button.create-slice-button')!
      act(() => sliceBtn2.click())
      const slice2Id = editor.state.selection[0]
      expect(editor.state.doc.nodes[slice2Id]?.kind).toBe('slice')
      expect(editor.state.doc.pages[0].children).toContain(slice2Id)
      expect(editor.state.doc.nodes[directSet.id].children).not.toContain(slice2Id)

      // 5.7c SketchCornerControls changing corner 0 to Rounded keeps smoothing=0.6 on corners 1..3!
      editor.select([smoothRect.id])
      const update = (fn: (target: DesignNode) => void, label: string) => editor.updateProperties([smoothRect.id], fn, label)
      const { host: cornerHost } = mount(<SketchCornerControls node={editor.state.doc.nodes[smoothRect.id]} update={update} unitScale={1} />)
      // Enable separate corners first.
      const sepBtn = cornerHost.querySelector<HTMLButtonElement>('button[aria-label="Independent corners"]')!
      act(() => sepBtn.click())
      const firstInput = cornerHost.querySelector<HTMLInputElement>('.sketch-corner-values input')!
      act(() => {
        firstInput.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
      })
      const roundedItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.getAttribute('aria-label') === 'Rounded')!
      act(() => roundedItem.click())
      const afterCorner = editor.state.doc.nodes[smoothRect.id]
      expect(afterCorner.smoothing).toBeCloseTo(0.6, 5)
      expect(afterCorner.cornerStyles).toEqual(['rounded', null, null, null])
      expect(kernelSvgPaths(afterCorner)?.fill.length).toBeGreaterThan(10)

      // 5.7d sketch-detach rejects variant inside Section inside ComponentSet, and preserves componentSetProperties on promote().
      expect(canDetachSketchSymbols(editor, [variant.id])).toBe(false)
      editor.select([outerInstId])
      detachSketchSymbols(editor, 'instance')
      const promotedNested = editor.state.doc.nodes[editor.state.doc.nodes[outerInstId].children[0]]
      expect(promotedNested?.instance?.componentId).toBe(variant.id)
      expect(promotedNested?.instanceOrigin).toBeUndefined()
      const promotedText = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === promotedNested.id && n.kind === 'text')
      expect(promotedText?.text).toBe('FromSetProp')
    } finally { editor.dispose() }
  })
})
