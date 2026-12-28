// @vitest-environment jsdom
// Regression suite for #5024, #5034, and #5038 (Export UI, shape handles,
// arrow preview & reversed-triangle marker, multi-selection controls,
// repeat transform pivot & lock guard, boolean menu guard, slice auto-layout & export).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { blank, defaultLayout, effect, node, paint, stroke, uid, type DesignDocument } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { ExportPanel } from './ExportPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { Inspector } from './Inspector'
import { RepeatPanel } from './RepeatPanel'
import { CanvasCreationGhostSvg } from './CanvasCreationGhostSvg'
import { createShapeSeed, resolveShapeCreation } from './shape-creation'
import { polygonCornerRadiusHandlePoint, starInnerRadiusAfterDrag } from './shape-control-handles'
import { layerExportNamingSetting } from './layer-export-choices'
import { formatLayerExportPath, readLayerExportOptions, setLayerExportOptions, setSketchExportSize } from './export-metadata'
import { layerExportTarget } from './export'
import { validStroke } from './stroke-profile'
import { figStrokeCap } from './import-fig-stroke'
import { FIGMA_ARROW_STROKE_CAPS, toFigmaStrokeCap } from './plugins/rich-host/figma-session-values'
import { selectionGesturePatches } from './selection-transform'
import { setNodePosition } from './selection-properties'
import { bakeRepeatsInDocument } from './repeat-transforms'
import { prepareBooleanCreate } from './commands/boolean-command'
import { restoreCanvasDropSizing } from './layout-sizing'
import { kernelLayout } from './kernel/picking'

const dir = path.dirname(fileURLToPath(import.meta.url))
const readCss = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')

const editors: Editor[] = []
let mount: HTMLDivElement
let root: Root
let originalPref: ReturnType<typeof interfacePreference.getSnapshot>

function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

beforeEach(() => {
  originalPref = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  mount.remove()
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.set(originalPref)
})

describe('#5024 ExportPanel assets batch mode, NodeExportPanel preview/512w+512h, shapes/arrows & repeat', () => {
  test('ExportPanel hides quick-apply presets card and HTML/Tailwind buttons in assets mode', async () => {
    const doc = blank('BatchExport')
    const r = node('rectangle', 0, 0, 80, 60)
    r.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(<ExportPanel editor={ed} initialTarget="assets" onClose={() => {}} />)
    })
    // Figma 126 compact floating card (#8165): also omits presets card and HTML/Tailwind buttons.
    expect(mount.querySelector('[data-testid="export-panel-presets-card"]')).toBeNull()
    expect(mount.textContent).not.toContain('复制为 HTML')
    expect(mount.textContent).not.toContain('预览 HTML')
    expect(mount.textContent).not.toContain('复制 Tailwind HTML')

    // In full ExportPanel (Sketch mode assets target), switching to page target restores presets card and HTML handoff controls.
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    })
    expect(mount.querySelector('[data-testid="export-panel-presets-card"]')).toBeNull()
    const pageRadio = [...mount.querySelectorAll<HTMLInputElement>('input[name="export-target"]')][0]
    await act(async () => { pageRadio.click() })
    expect(mount.querySelector('[data-testid="export-panel-presets-card"]')).not.toBeNull()
    expect(mount.textContent).toContain('复制为 HTML')
  })

  test('NodeExportPanel SVG preview with backdrop-blur clears loading spinner and displays an error', async () => {
    const doc = blank('BlurSvgPreview')
    const r = node('rectangle', 0, 0, 120, 80)
    r.name = 'BlurBox'
    r.fills = [paint('#3b82f6')]
    r.effects = [effect('background-blur')]
    r.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <NodeExportPanel editor={ed} node={ed.state.doc.nodes[r.id]} figmaMode />
        </PendingEditContext.Provider>,
      )
    })
    const details = mount.querySelector<HTMLDetailsElement>('details.node-export-live-preview')!
    await act(async () => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    // Wait past preview debounce (180ms) and async rejection.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350))
    })
    const errorEl = mount.querySelector('[data-testid="node-export-live-preview-error"]')
    expect(errorEl).not.toBeNull()
    expect(mount.textContent).not.toContain('正在生成预览…')
  })

  test('512w and 512h presets produce distinct filenames without collision and pill width fits 512w', () => {
    const doc = blank('SizePresets')
    const r = node('rectangle', 0, 0, 120, 80)
    r.name = 'Rect1'
    r.exportSettings = [
      { id: uid(), format: 'png', scale: 1, suffix: '' },
      { id: uid(), format: 'png', scale: 1, suffix: '' },
    ]
    setSketchExportSize(doc, r, 0, { unit: 'w', value: 512 })
    setSketchExportSize(doc, r, 1, { unit: 'h', value: 512 })
    const nameW = formatLayerExportPath(r.name, layerExportNamingSetting(r.exportSettings[0], { unit: 'w', value: 512 }, true, 'png'))
    const nameH = formatLayerExportPath(r.name, layerExportNamingSetting(r.exportSettings[1], { unit: 'h', value: 512 }, true, 'png'))
    expect(nameW).toBe('Rect1@512w.png')
    expect(nameH).toBe('Rect1@512h.png')
    expect(nameW).not.toBe(nameH)

    // Custom suffix stays respected verbatim.
    const custom = formatLayerExportPath(r.name, layerExportNamingSetting({ format: 'png', scale: 0, suffix: '-hero' }, { unit: 'w', value: 512 }, true, 'png'))
    expect(custom).toBe('Rect1-hero.png')

    const css = readCss('figma-editor-workspace.css')
    const comboMatch = /\.figma-export-scale-combo\s*\{[^}]*flex:\s*0\s+0\s+(\d+)px/.exec(css)
    expect(comboMatch).not.toBeNull()
    expect(Number(comboMatch?.[1])).toBeGreaterThanOrEqual(70)
  })

  test('star innerRadius handle clamps monotonically at 0 past center without bouncing back up', () => {
    // 120x120 5-point star centered at (60, 60); inner-handle axis angle = pi/5 - pi/2 = -54 deg (upper-right).
    const atCenter = starInnerRadiusAfterDrag(120, 120, 5, { x: 60, y: 60 })
    expect(atCenter).toBeCloseTo(0, 6)
    const pastCenterDown = starInnerRadiusAfterDrag(120, 120, 5, { x: 60, y: 110 })
    expect(pastCenterDown).toBe(0)
    const pastCenterOpposite = starInnerRadiusAfterDrag(120, 120, 5, { x: 20, y: 115 })
    expect(pastCenterOpposite).toBe(0)
    // Along positive handle axis at half radius:
    const angle = Math.PI / 5 - Math.PI / 2
    const atHalf = starInnerRadiusAfterDrag(120, 120, 5, {
      x: 60 + Math.cos(angle) * 60 * 0.5,
      y: 60 + Math.sin(angle) * 60 * 0.5,
    })
    expect(atHalf).toBeCloseTo(0.5, 6)
  })

  test('small polygon (<=36px) corner radius handle moves proportionally with cornerRadius', () => {
    const p0 = polygonCornerRadiusHandlePoint(32, 32, 3, 'polygon', 0, 0, 0)
    const p4 = polygonCornerRadiusHandlePoint(32, 32, 3, 'polygon', 0, 4, 0)
    const p10 = polygonCornerRadiusHandlePoint(32, 32, 3, 'polygon', 0, 10, 0)
    expect(p4.y).toBeGreaterThan(p0.y)
    expect(p10.y).toBeGreaterThan(p4.y)
    expect(p10.y).toBeLessThan(16)
  })

  test('arrow drag preview renders arrowhead marker and reversed-triangle is supported across TS models/maps', async () => {
    const arrowSeed = createShapeSeed('arrow')
    const resolved = resolveShapeCreation(arrowSeed, {
      anchor: { x: 10, y: 20 },
      pointer: { x: 110, y: 20 },
      screenDistance: 100,
    })
    await act(async () => {
      root.render(
        <svg>
          <CanvasCreationGhostSvg
            creationGhost={resolved.node}
            creationGhostTransform={resolved.node.transform}
            creationPolygonPoints={null}
            displayView={{ x: 0, y: 0 }}
            zoom={1}
            panMarker={undefined}
            uiMode="figma"
          />
        </svg>,
      )
    })
    const line = mount.querySelector('line')
    const marker = mount.querySelector('marker[data-testid="creation-line-end-marker"]')
    expect(line).not.toBeNull()
    expect(marker).not.toBeNull()
    expect(marker?.getAttribute('data-marker')).toBe('arrow')
    expect(line?.getAttribute('marker-end')).toBe('url(#fx-creation-end-arrow)')

    // Reversed triangle validation & mappings.
    const revStroke = { ...stroke('#111111', 2), startMarker: 'reversed-triangle' as const, endMarker: 'reversed-triangle' as const }
    expect(validStroke(revStroke)).toBe(true)
    const warnings = new Set<string>()
    expect(figStrokeCap('REVERSED_TRIANGLE', warnings)).toEqual({ cap: 'butt', endMarker: 'reversed-triangle' })
    expect(warnings.size).toBe(0)
    expect(FIGMA_ARROW_STROKE_CAPS.REVERSED_TRIANGLE.endMarker).toBe('reversed-triangle')
    expect(toFigmaStrokeCap(revStroke, undefined)).toBe('REVERSED_TRIANGLE')
  })

  test('MultiSelectionInspector exposes individual corners + smoothing for rectangles, points + innerRadius for stars, and markers for arrows', async () => {
    const doc = blank('MultiProps')
    const r1 = node('rectangle', 0, 0, 80, 60)
    const r2 = node('rectangle', 100, 0, 80, 60)
    const s1 = node('star', 0, 100, 80, 80)
    const s2 = node('star', 100, 100, 80, 80)
    const a1 = createShapeSeed('arrow')
    const a2 = createShapeSeed('arrow')
    doc.nodes = Object.fromEntries([r1, r2, s1, s2, a1, a2].map(n => [n.id, n]))
    doc.pages[0].children = [r1.id, r2.id, s1.id, s2.id, a1.id, a2.id]
    const ed = makeEditor(doc)

    // 1. Multi-selected rectangles: independent corners toggle + smoothing
    ed.select([r1.id, r2.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionInspector editor={ed} nodes={[r1, r2].map(n => ed.state.doc.nodes[n.id])} />
        </PendingEditContext.Provider>,
      )
    })
    const indToggle = mount.querySelector<HTMLButtonElement>('[data-testid="multi-independent-corners-toggle"]')
    expect(indToggle).not.toBeNull()
    expect(mount.querySelector('[data-testid="multi-corner-smoothing"]')).toBeNull()
    await act(async () => { indToggle!.click() })
    expect(mount.querySelector('[data-testid="multi-independent-corners"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="multi-corner-smoothing"]')).not.toBeNull()
    const cornerFields = mount.querySelectorAll('[data-testid="multi-independent-corners"] input[aria-label]')
    expect(Array.from(cornerFields, input => input.getAttribute('aria-label'))).toEqual(['左上','右上','左下','右下'])
    expect(mount.querySelector('input[aria-label="左上"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="右下"]')).not.toBeNull()

    // 2. Multi-selected stars: point count + innerRadius
    ed.select([s1.id, s2.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionInspector editor={ed} nodes={[s1, s2].map(n => ed.state.doc.nodes[n.id])} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('[data-testid="multi-primitive-shape-fields"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="顶点数量"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="内半径 %"]')).not.toBeNull()

    // 3. Multi-selected arrows: start & end markers including reversed-triangle
    ed.select([a1.id, a2.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionInspector editor={ed} nodes={[a1, a2].map(n => ed.state.doc.nodes[n.id])} />
        </PendingEditContext.Provider>,
      )
    })
    const startSel = mount.querySelector('[data-testid="multi-stroke-startMarker"]')
    const endSel = mount.querySelector<HTMLElement>('[data-testid="multi-stroke-endMarker"]')
    expect(startSel).not.toBeNull()
    const button = endSel?.matches('[role="combobox"]') ? endSel : endSel?.querySelector<HTMLElement>('[role="combobox"]')
    if (!button) throw new Error('Missing end marker selector')
    await act(async () => button.click())
    const list = document.getElementById(button.getAttribute('aria-controls') ?? '')
    const option = list?.querySelector<HTMLButtonElement>('[role="option"][data-value="reversed-triangle"]')
    if (!option) throw new Error('Missing reversed triangle marker')
    await act(async () => option.click())
    expect(ed.state.doc.nodes[a1.id].strokes[0].endMarker).toBe('reversed-triangle')
    expect(ed.state.doc.nodes[a2.id].strokes[0].endMarker).toBe('reversed-triangle')
  })

  test('RepeatTransform translates pivot with moved source node and disables bake button when locked', async () => {
    const doc = blank('RepeatPivot')
    const r = node('rectangle', 240, 200, 40, 40)
    r.repeat = {
      count: 6,
      translation: { x: 0, y: 0 },
      pivot: { x: 300, y: 280 },
      rotation: Math.PI / 3,
      scale: { x: 1, y: 1 },
    }
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const ed = makeEditor(doc)

    // 1. Canvas drag move patches translate pivot by +120, +30.
    const patches = selectionGesturePatches(
      {
        kind: 'move',
        ids: [r.id],
        matrices: { [r.id]: [...r.transform] },
        parentMatrices: { [r.id]: [1, 0, 0, 1, 0, 0] },
        sourceDocument: ed.state.doc,
        sourceParents: ed.parentMap(),
      },
      [1, 0, 0, 1, 120, 30],
      ed.state.doc,
      ed.parentMap(),
      { ctrlKey: false, shiftKey: false },
    )
    expect(patches[r.id].transform?.[4]).toBeCloseTo(360, 6)
    expect(patches[r.id].repeat?.pivot).toEqual({ x: 420, y: 310 })

    // 2. Keyboard nudge via transformSelection translates pivot too.
    ed.select([r.id])
    ed.transformSelection([1, 0, 0, 1, 50, -20], '微移图层')
    expect(ed.state.doc.nodes[r.id].transform[4]).toBeCloseTo(290, 6)
    expect(ed.state.doc.nodes[r.id].repeat?.pivot).toEqual({ x: 350, y: 260 })

    // 3. Inspector setNodePosition translates pivot.
    const copy = structuredClone(ed.state.doc)
    setNodePosition(copy.nodes[r.id], 'x', 390, copy)
    expect(copy.nodes[r.id].repeat?.pivot.x).toBeCloseTo(450, 6)

    // 4. Locking the node disables bake-repeat-button in RepeatPanel.
    ed.updateProperties([r.id], target => { target.locked = true }, '锁定')
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <RepeatPanel editor={ed} node={ed.state.doc.nodes[r.id]} />
        </PendingEditContext.Provider>,
      )
    })
    const bakeBtn = mount.querySelector<HTMLButtonElement>('[data-testid="bake-repeat-button"]')
    expect(bakeBtn).not.toBeNull()
    expect(bakeBtn!.disabled).toBe(true)

    // 5. Ancestor lock also prevents baking in bakeRepeatsInDocument.
    const lockedDoc = blank('AncestorLock')
    const grp = node('group', 0, 0, 100, 100)
    grp.locked = true
    const child = node('rectangle', 10, 10, 30, 30)
    child.repeat = { count: 3, translation: { x: 40, y: 0 }, pivot: { x: 10, y: 10 }, rotation: 0, scale: { x: 1, y: 1 } }
    grp.children = [child.id]
    lockedDoc.nodes = { [grp.id]: grp, [child.id]: child }
    lockedDoc.pages[0].children = [grp.id]
    expect(bakeRepeatsInDocument(lockedDoc, [child.id])).toEqual([])
  })
})

describe('#5034 Boolean menu guard & fail-closed existing-fill admission', () => {
  test('Boolean admission allows frames on existing-fill only, preserving children and rejecting verified-fill', async () => {
    const doc = blank('BoolFrames')
    const f1 = node('frame', 0, 0, 120, 80)
    f1.name = 'BoolFrame1'
    const label = node('text', 10, 10, 60, 20)
    label.text = 'Hello'
    f1.children = [label.id]
    const f2 = node('frame', 40, 20, 120, 80)
    f2.name = 'BoolFrame2'
    const dot = node('ellipse', 10, 10, 24, 24)
    f2.children = [dot.id]
    doc.nodes = Object.fromEntries([f1, label, f2, dot].map(n => [n.id, n]))
    doc.pages[0].children = [f1.id, f2.id]
    const ed = makeEditor(doc)

    ed.select([f1.id, f2.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionInspector editor={ed} nodes={[f1, f2].map(n => ed.state.doc.nodes[n.id])} />
        </PendingEditContext.Provider>,
      )
    })
    const boolBtn = mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-boolean"]')
    expect(boolBtn).not.toBeNull()
    expect(boolBtn!.disabled).toBe(false)
    // Existing-fill now supports non-component frames. The stricter
    // verified-fill path must still reject them without changing the tree.
    const options = { operation: 'union' as const }
    expect(() => prepareBooleanCreate(doc, [f1.id, f2.id], options, { fresh: true }, 'verified-fill')).toThrow(/frames/)
    expect(() => prepareBooleanCreate(doc, [f1.id, f2.id], options, { fresh: true }, 'existing-fill')).not.toThrow()
    await ed.geometry('union')
    expect(ed.state.doc.nodes[f1.id].children).toEqual([label.id])
    expect(ed.state.doc.nodes[f2.id].children).toEqual([dot.id])
    expect(ed.state.doc.nodes[ed.state.selection[0]].booleanOperation).toBe('union')
  })

  test('negative control: two shapes keep figma-quick-boolean enabled and union cleanly', async () => {
    const doc = blank('BoolShapes')
    const a = node('rectangle', 0, 0, 60, 60)
    const b = node('ellipse', 30, 0, 60, 60)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const ed = makeEditor(doc)

    ed.select([a.id, b.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionInspector editor={ed} nodes={[a, b].map(n => ed.state.doc.nodes[n.id])} />
        </PendingEditContext.Provider>,
      )
    })
    const boolBtn = mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-boolean"]')
    expect(boolBtn!.disabled).toBe(false)
    await ed.geometry('union')
    expect(ed.state.doc.nodes[ed.state.selection[0]]?.booleanOperation).toBe('union')
  })
})

describe('#5038 Slice auto-layout exemption and accurate Include background export option', () => {
  test('slice inside auto-layout frame stays at exact coordinates and Inspector exposes exempt status + enabled X/Y', async () => {
    const doc = blank('SliceAutoLayout')
    doc.schemaVersion = 10
    const frame = node('frame', 0, 0, 220, 100)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
    const item1 = node('rectangle', 0, 0, 60, 40)
    const item2 = node('rectangle', 0, 0, 60, 40)
    const sl = node('slice', 55, 15, 50, 40)
    frame.children = [item1.id, item2.id, sl.id]
    doc.nodes = Object.fromEntries([frame, item1, item2, sl].map(n => [n.id, n]))
    doc.pages[0].children = [frame.id]

    const laid = kernelLayout(doc)
    expect(laid.nodes[sl.id].transform[4]).toBeCloseTo(55, 6)
    expect(laid.nodes[sl.id].transform[5]).toBeCloseTo(15, 6)
    expect(laid.nodes[item1.id].transform[4]).toBeCloseTo(10, 6)
    expect(laid.nodes[item2.id].transform[4]).toBeCloseTo(80, 6)

    // restoreCanvasDropSizing keeps slice absolute in auto-layout parents.
    const dropDoc = structuredClone(doc)
    restoreCanvasDropSizing(dropDoc, new Map([[sl.id, undefined]]), [sl.id], false)
    expect(dropDoc.nodes[sl.id].sizing?.absolute).toBe(true)

    const ed = makeEditor(doc)
    ed.select([sl.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <Inspector editor={ed} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('[data-testid="slice-auto-layout-exempt"]')).not.toBeNull()
    const posFieldset = mount.querySelector<HTMLFieldSetElement>('fieldset.geometry-position')
    expect(posFieldset?.disabled).toBe(false)
  })

  test('Figma slice export popover shows Include background (not Ignore overlapping layers) and honors toggle truthfully', async () => {
    const doc = blank('SliceBgOption')
    doc.pages[0].background = '#ffe4b5'
    const box = node('rectangle', 10, 10, 80, 60)
    box.fills = [paint('#ff0000')]
    const sl = node('slice', 0, 0, 120, 100)
    sl.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    doc.nodes = { [box.id]: box, [sl.id]: sl }
    doc.pages[0].children = [box.id, sl.id]
    const ed = makeEditor(doc)

    // Default: includePageBackground is true in Figma mode.
    expect(readLayerExportOptions(ed.state.doc, ed.state.doc.nodes[sl.id], 0).includePageBackground).toBe(true)
    const defaultTarget = layerExportTarget(ed.state.doc, doc.pages[0].id, ed.state.doc.nodes[sl.id], 0, true)
    expect(defaultTarget).toMatchObject({ kind: 'slice', includePageBackground: true })

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <NodeExportPanel editor={ed} node={ed.state.doc.nodes[sl.id]} figmaMode />
        </PendingEditContext.Provider>,
      )
    })
    const optsBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="导出选项 1"]')!
    await act(async () => { optsBtn.click() })
    const popover = mount.querySelector('[aria-label="导出选项面板 1"]')!
    expect(popover.textContent).toContain('包含背景色')
    expect(popover.textContent).not.toContain('忽略重叠图层')

    // Unchecking Include background clears includePageBackground on the slice export target.
    const checkbox = popover.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.checked).toBe(true)
    await act(async () => { checkbox.click() })
    expect(readLayerExportOptions(ed.state.doc, ed.state.doc.nodes[sl.id], 0).includePageBackground).toBe(false)
    const transparentTarget = layerExportTarget(ed.state.doc, doc.pages[0].id, ed.state.doc.nodes[sl.id], 0, true)
    expect(transparentTarget).toMatchObject({ kind: 'slice' })
    expect('includePageBackground' in transparentTarget && transparentTarget.includePageBackground).toBeFalsy()

    // Even if legacy contentsOnly=false is set on a slice, includePageBackground=true stays respected.
    const legacyDoc = structuredClone(doc)
    setLayerExportOptions(legacyDoc, legacyDoc.nodes[sl.id], 0, { contentsOnly: false, includePageBackground: true })
    expect(layerExportTarget(legacyDoc, doc.pages[0].id, legacyDoc.nodes[sl.id], 0, true)).toMatchObject({
      kind: 'slice',
      includePageBackground: true,
    })
  })
})
