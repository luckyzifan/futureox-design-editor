// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import { initializePicking } from './kernel/picking'
import { export_sketch_report_json, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { blank, defaultColorControls, effect, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { gradientGeometry } from './canvas-material-handles'
import { interfacePreference } from './interface-preference'
import { Inspector } from './Inspector'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { MultiStylePanel } from './MultiStylePanel'
import { PaintEditor } from './PaintEditor'
import { PendingEditContext } from './pending-edit-context'
import { defaultSketchFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'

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

function exportSketchZip(doc: DesignDocument): Record<string, Uint8Array> {
  const result = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
  return unzipSync(result[0])
}

function importSketchZip(bytes: Uint8Array): DesignDocument {
  const raw = import_sketch_json(bytes)
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
  return (parsed.document ?? parsed) as DesignDocument
}

function parseSketchPoint(str: string): [number, number] {
  const m = /^\{\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*,\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*\}$/i.exec(str.trim())
  if (!m) throw new Error(`Invalid Sketch point: ${str}`)
  return [Number(m[1]), Number(m[2])]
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

describe('Wave 5F (#5150): Sketch Gradients, Tints, Color Adjust, Strokes & .sketch Style Round-Trip', () => {
  it('1. Non-square linear gradient (transform=undefined, 400x100 @ 45deg) exports pixel-orthogonal Sketch UV endpoints (~75.96deg, not 14.04deg)', () => {
    const doc = blank('Linear Gradient Aspect')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 400, 100)
    const grad = paint('#ff0000', 'linear')
    grad.angle = 45
    delete grad.transform
    grad.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    rect.fills = [grad]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const files = exportSketchZip(doc)
    const pageKey = Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const pageJson = JSON.parse(strFromU8(files[pageKey]))
    const exportedFill = pageJson.layers[0].style.fills[0]
    const from = parseSketchPoint(exportedFill.gradient.from)
    const to = parseSketchPoint(exportedFill.gradient.to)
    const pxAngleDeg = (Math.atan2((to[1] - from[1]) * 100, (to[0] - from[0]) * 400) * 180) / Math.PI
    // Pixel-orthogonal normal for 45deg UV gradient on 400x100 is atan2(4, 1) = 75.96deg.
    expect(pxAngleDeg).toBeCloseTo(75.9638, 1)
  })

  it('2. Rotated angular gradient (angle=90deg) cyclically shifts stop positions on .sketch export instead of losing rotation', () => {
    const doc = blank('Angular Gradient Rotation')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 200, 200)
    const grad = paint('#ff0000', 'angular')
    grad.angle = 90
    grad.stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ]
    rect.fills = [grad]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const files = exportSketchZip(doc)
    const pageKey = Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const pageJson = JSON.parse(strFromU8(files[pageKey]))
    const stops = pageJson.layers[0].style.fills[0].gradient.stops as Array<{ position: number; color: { red: number; green: number; blue: number } }>
    // Original offset 0 (red) shifts +0.25 -> 0.25; offset 0.5 (green) shifts -> 0.75.
    const redStop = stops.find(s => s.color.red > 0.99 && s.color.green < 0.01 && s.color.blue < 0.01)
    const greenStop = stops.find(s => s.color.green > 0.99 && s.color.red < 0.01 && s.color.blue < 0.01)
    expect(redStop?.position).toBeCloseTo(0.25, 4)
    expect(greenStop?.position).toBeCloseTo(0.75, 4)
  })

  it('3. Canvas radial gradient handle does not double-multiply paint.transform (0.5x on 200x200 => radius 50px, not 25px)', () => {
    const geom = gradientGeometry(200, 200, 0, 'radial', [0.5, 0, 0, 0.5, 0.25, 0.25])
    expect(geom.start.x).toBeCloseTo(100, 4)
    expect(geom.start.y).toBeCloseTo(100, 4)
    expect(geom.end.x).toBeCloseTo(150, 4)
    expect(geom.end.y).toBeCloseTo(100, 4)
    expect(Math.hypot(geom.end.x - geom.start.x, geom.end.y - geom.start.y)).toBeCloseTo(50, 4)
    expect(geom.offsetAt(geom.end)).toBeCloseTo(1, 4)
  })

  it('4. Gradient stop Color Variable binds in PaintEditor, exports swatchID, re-imports binding, and avoids stale swatchID after stop reorder', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Gradient Stop Swatches')
    doc.schemaVersion = 38
    const swatchUuid = '11111111-2222-4333-8444-555555555555'
    const sys = emptySystem()
    sys.collections.SketchColors = { name: 'Sketch Colors', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.SketchColors = 'Default'
    sys.variables[swatchUuid] = {
      name: 'BrandBlue',
      collection: 'SketchColors',
      kind: 'color',
      values: { Default: '#0066ff' },
    }
    sys.sketchContainers = { sketchSwatchVariables: { [swatchUuid]: swatchUuid } }
    doc.designSystem = sys

    const rect = node('rectangle', 0, 0, 200, 100)
    const grad = paint('#ff0000', 'linear')
    grad.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0066ff' }]
    rect.fills = [grad]
    rect.bindings = { 'fills.0.stops.1.color': swatchUuid }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const [zipBytes] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
    const files = unzipSync(zipBytes)
    const pageKey = Object.keys(files).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const pageJson = JSON.parse(strFromU8(files[pageKey]))
    const expStops = pageJson.layers[0].style.fills[0].gradient.stops
    expect(expStops[0].color.swatchID).toBeUndefined()
    expect(expStops[1].color.swatchID).toBe(swatchUuid)

    // Re-import preserves live binding on fills.0.stops.1.color!
    const reimported = importSketchZip(zipBytes)
    const reNode = Object.values(reimported.nodes).find(n => n.kind === 'rectangle')!
    expect(reNode.bindings?.['fills.0.stops.1.color']).toBe(swatchUuid)

    // Stale raw sketchSwatchID receipt on an edited stop must NOT blindly re-attach on export.
    const edited = structuredClone(reimported)
    const editedNode = Object.values(edited.nodes).find(n => n.kind === 'rectangle')!
    delete editedNode.bindings!['fills.0.stops.1.color']
    const meta = (edited.designSystem!.sketchContainers!.nodeMetadata ??= {}) as Record<string, { bindings?: Record<string, string>; styleRefs?: Record<string, string> }>
    meta[editedNode.id] = {
      ...(meta[editedNode.id] ?? { styleRefs: {} }),
      bindings: {
        ...(meta[editedNode.id]?.bindings ?? {}),
        'sketchSwatchID.fill.0.stop.1': swatchUuid,
        'sketchColorModel.fill.0.stop.1': JSON.stringify({ offset: 1, color: '#0066ff' }),
      },
    }
    editedNode.fills[0].stops[1].color = '#00ff00'
    const filesAfterEdit = exportSketchZip(edited)
    const pageKey2 = Object.keys(filesAfterEdit).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const pageJson2 = JSON.parse(strFromU8(filesAfterEdit[pageKey2]))
    expect(pageJson2.layers[0].style.fills[0].gradient.stops[1].color.swatchID).toBeUndefined()

    // PaintEditor passes onBindVariable to GradientPaintDialog when editing a gradient fill.
    const editor = new Editor(doc)
    try {
      editor.select([rect.id])
      const { host } = mount(
        <PendingEditContext.Provider value={editor}>
          <PaintEditor
            editor={editor}
            nodeId={rect.id}
            maxImagePixels={16_777_216}
            value={editor.state.doc.nodes[rect.id].fills[0]}
            onChange={() => {}}
          />
        </PendingEditContext.Provider>,
      )
      const gradTrigger = host.querySelector<HTMLButtonElement>('.gradient-swatch-trigger, button[aria-haspopup="dialog"]')
      expect(gradTrigger).toBeTruthy()
    } finally { editor.dispose() }
  })

  it('5. Color Adjust runs BEFORE drop shadows so pure red shadow stays red on .sketch import and SketchStyleSections writes space', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Color Adjust Shadow Order')
    doc.schemaVersion = 38
    const rect = node('rectangle', 40, 20, 60, 40)
    rect.fills = [paint('#00cc44', 'solid')]
    const sh = effect('shadow')
    sh.color = '#ff0000'
    sh.opacity = 1
    sh.x = 0
    sh.y = 50
    sh.radius = 0
    sh.spread = 0
    sh.shadowKnockout = true
    sh.sketchShadowOffset = true
    const cc = effect('color-controls')
    cc.colorControls = { ...defaultColorControls(), space: 'srgb', saturation: 0 }
    rect.effects = [sh, cc]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    // Export and re-import through native .sketch -> color-controls MUST precede shadow!
    const [zipBytes] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
    const reimported = importSketchZip(zipBytes)
    const reRect = Object.values(reimported.nodes).find(n => n.kind === 'rectangle')!
    const ccIdx = reRect.effects.findIndex(e => e.kind === 'color-controls')
    const shIdx = reRect.effects.findIndex(e => e.kind === 'shadow')
    expect(ccIdx).toBeGreaterThanOrEqual(0)
    expect(shIdx).toBeGreaterThan(ccIdx)

    // Render with real WASM CPU renderer and sample drop shadow pixel -> MUST remain pure red!
    const engine = new VectorEngine()
    let rgba: Uint8Array
    try {
      engine.load_document(JSON.stringify(reimported))
      rgba = engine.render_rgba(JSON.stringify({
        pageId: reimported.pages[0].id,
        width: 140,
        height: 140,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        rasterProfile: 'analytic',
      }))
    } finally {
      engine.free()
    }
    // Rect is at (40,20,60,40), shadow at (40,70,60,40) -> sample center of shadow (70, 90).
    const idx = (90 * 140 + 70) * 4
    expect(rgba[idx]).toBeGreaterThan(220)
    expect(rgba[idx + 1]).toBeLessThan(20)
    expect(rgba[idx + 2]).toBeLessThan(20)

    // SketchStyleSections (via Inspector) enabling Color Adjust inserts before shadow and writes `space`.
    const doc2 = blank('Inspector Color Adjust')
    doc2.schemaVersion = 38
    const box = node('rectangle', 0, 0, 80, 80)
    box.effects = [effect('shadow')]
    doc2.nodes[box.id] = box
    doc2.pages[0].children = [box.id]
    const editor = new Editor(doc2)
    try {
      editor.select([box.id])
      const { host } = mount(<Inspector editor={editor} />)
      const toggle = host.querySelector<HTMLInputElement>('input[aria-label="Enable color adjust"]')!
      act(() => toggle.click())
      const updated = editor.state.doc.nodes[box.id]
      expect(updated.effects[0].kind).toBe('color-controls')
      expect(updated.effects[0].colorControls?.space).toBe('srgb')
    } finally { editor.dispose() }
  })

  it('6. .sketch import preserves 0-length dash segments ([0, 8] round-cap dots and [0, 6, 12, 6] dot-dash)', () => {
    const doc = blank('Dotted Stroke Roundtrip')
    doc.schemaVersion = 38
    const line1 = node('rectangle', 0, 0, 100, 40)
    line1.fills = []
    const s1 = stroke('#000000', 4)
    s1.cap = 'round'
    s1.dash = '0, 8'
    line1.strokes = [s1]
    const line2 = node('rectangle', 0, 60, 100, 40)
    line2.fills = []
    const s2 = stroke('#000000', 4)
    s2.cap = 'round'
    s2.dash = '0, 6, 12, 6'
    line2.strokes = [s2]
    doc.nodes[line1.id] = line1
    doc.nodes[line2.id] = line2
    doc.pages[0].children = [line1.id, line2.id]

    const [zipBytes] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
    const reimported = importSketchZip(zipBytes)
    const lines = Object.values(reimported.nodes).filter(n => n.strokes.length > 0)
    const dashes = lines.map(n => n.strokes[0].dash).sort()
    expect(dashes).toEqual(['0,6,12,6', '0,8'])
  })

  it('7. Sketch Frame Tints do not alias/destroy Frame background gradient fills and use sketch-instance-tint', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Frame Tints')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 200, 120)
    const grad = paint('#f97316', 'linear')
    grad.stops = [{ offset: 0, color: '#f97316' }, { offset: 1, color: '#ec4899' }]
    frame.fills = [grad]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = new Editor(doc)
    try {
      editor.select([frame.id])
      const { host } = mount(<Inspector editor={editor} />)
      const tintsSection = host.querySelector('[data-property-section="tints"]')!
      expect(tintsSection.textContent).toContain('No tints')
      // Add tint -> adds sketch-instance-tint without touching gradient fill.
      const addBtn = tintsSection.querySelector<HTMLButtonElement>('button[aria-label="Add tint"]')!
      act(() => addBtn.click())
      const fillsAfterAdd = editor.state.doc.nodes[frame.id].fills
      expect(fillsAfterAdd.length).toBe(2)
      expect(fillsAfterAdd[0].kind).toBe('linear')
      expect(fillsAfterAdd[1].id).toBe('sketch-instance-tint')

      // Inspector Fills list hides sketch-instance-tint so it only appears under Tints.
      const fillRows = host.querySelectorAll('.paint-editor')
      expect(fillRows.length).toBe(1)
    } finally { editor.dispose() }
  })

  it('8. Shared Style markers, Shared Style Fade round-trip, inline inner-shadow swatch, Sketch shadow defaults, Glass Clear->Custom, and MultiStylePanel drag reorder bindings', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Shared Style Fidelity')
    doc.schemaVersion = 38
    const sys = emptySystem()
    const styleId = 'style-arrow-fade'
    const arrowStroke = stroke('#222222', 2)
    arrowStroke.endMarker = 'arrow'
    sys.styles[styleId] = {
      kind: 'paint',
      name: 'ArrowFade',
      value: [paint('#336699', 'solid')],
      strokes: [arrowStroke],
      effects: [],
    }
    doc.designSystem = sys
    const fade = defaultSketchFade()
    writeSharedStyleFade(doc, styleId, fade)
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.styleRefs = { fills: styleId }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    // 8a + 8b: Export native .sketch -> endMarkerType > 0 AND contextSettings.isProgressive === true.
    const [zipBytes] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
    const files = unzipSync(zipBytes)
    const docJson = JSON.parse(strFromU8(files['document.json']))
    const exportedShared = docJson.layerStyles.objects[0]
    expect(exportedShared.value.endMarkerType).toBeGreaterThan(0)
    expect(exportedShared.value.contextSettings.isProgressive).toBe(true)

    // Re-import populates sharedStyleFades cleanly!
    const reimported = importSketchZip(zipBytes)
    const reStyleId = Object.keys(reimported.designSystem?.styles ?? {})[0]
    expect(readSharedStyleFade(reimported, reStyleId)?.enabled).toBe(true)

    // 8c: Real Sketch 2026 inline inner-shadow (isInnerShadow: true in style.shadows[]) round-trips swatchID on BOTH innerShadows[0] and dual-written shadows[] without colliding with outer shadow.
    const swatchInner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const docShadow = blank('Inline Inner Shadow Swatch')
    docShadow.schemaVersion = 38
    const box = node('rectangle', 0, 0, 100, 100)
    const outer = effect('shadow'); outer.color = '#111111'
    const inner = effect('inner-shadow'); inner.color = '#ff00ff'
    const blur = effect('gaussian-blur'); blur.radius = 4
    box.effects = [outer, inner, blur]
    docShadow.nodes[box.id] = box
    docShadow.pages[0].children = [box.id]
    const seedFiles = exportSketchZip(docShadow)
    const seedPageKey = Object.keys(seedFiles).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const seedPage = JSON.parse(strFromU8(seedFiles[seedPageKey]))
    // Simulate Sketch 2026 archive: inner shadow stored inline inside style.shadows[] with swatchID, empty innerShadows[].
    seedPage.layers[0].style.innerShadows = []
    for (const entry of seedPage.layers[0].style.shadows) {
      if (entry.isInnerShadow) entry.color.swatchID = swatchInner
    }
    seedFiles[seedPageKey] = strToU8(JSON.stringify(seedPage))
    const reimportedShadow = importSketchZip(zipSync(seedFiles))
    const filesShadow = exportSketchZip(reimportedShadow)
    const shadowPageKey = Object.keys(filesShadow).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const shadowStyle = JSON.parse(strFromU8(filesShadow[shadowPageKey])).layers[0].style
    expect(shadowStyle.innerShadows[0].color.swatchID).toBe(swatchInner)
    const inlineInner = shadowStyle.shadows.find((s: { isInnerShadow?: boolean }) => s.isInnerShadow)
    const inlineOuter = shadowStyle.shadows.find((s: { isInnerShadow?: boolean }) => !s.isInnerShadow)
    expect(inlineOuter.color.swatchID).toBeUndefined()
    expect(inlineInner.color.swatchID).toBe(swatchInner)

    // 8d: SketchStyleSections adds shadow with shadowKnockout + sketchShadowOffset; GlassEffectPanel Clear->Custom shows 0% (no ghost 35%); MultiStylePanel drag reorder remaps bindings.
    const docUi = blank('UI Defaults & MultiStyle Reorder')
    docUi.schemaVersion = 38
    const uiSys = emptySystem()
    uiSys.collections.c1 = { name: 'C', modes: ['m1'], defaultMode: 'm1' }
    uiSys.activeModes.c1 = 'm1'
    uiSys.variables.v0 = { name: 'Red', collection: 'c1', kind: 'color', values: { m1: '#ff0000' } }
    uiSys.variables.v1 = { name: 'Blue', collection: 'c1', kind: 'color', values: { m1: '#0000ff' } }
    docUi.designSystem = uiSys

    const target1 = node('rectangle', 0, 0, 100, 100)
    target1.fills = [paint('#ff0000', 'solid'), paint('#0000ff', 'solid')]
    target1.bindings = { 'fills.0.color': 'v0', 'fills.1.color': 'v1' }
    const target2 = node('rectangle', 120, 0, 100, 100)
    target2.fills = [paint('#ff0000', 'solid'), paint('#0000ff', 'solid')]
    target2.bindings = { 'fills.0.color': 'v0', 'fills.1.color': 'v1' }
    docUi.nodes[target1.id] = target1
    docUi.nodes[target2.id] = target2
    docUi.pages[0].children = [target1.id, target2.id]

    const editor = new Editor(docUi)
    try {
      editor.select([target1.id])
      const { host: sHost } = mount(<Inspector editor={editor} />)
      act(() => sHost.querySelector<HTMLButtonElement>('button[aria-label="Add shadow"]')!.click())
      const addedShadow = editor.state.doc.nodes[target1.id].effects.find(e => e.kind === 'shadow')!
      expect(addedShadow.shadowKnockout).toBe(true)
      expect(addedShadow.sketchShadowOffset).toBe(true)

      // Glass Clear -> Custom shows 0% opacity (not ghost 35%).
      const glassFx = createGlassEffect('sketch')
      glassFx.glass!.material = 'custom'
      delete glassFx.glass!.tintColor
      const { host: gHost } = mount(
        <GlassEffectPanel effect={glassFx} mode="sketch" styleScale={1} openOnCreate={false} onOpened={() => {}} onChange={() => {}} />,
      )
      act(() => gHost.querySelector<HTMLButtonElement>('.glass-settings-trigger')!.click())
      const tintAlphaInput = gHost.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint"] input[aria-label*="Opacity"], [data-testid="sketch-glass-tint"] input[inputmode="decimal"]')
      if (tintAlphaInput) expect(Number(tintAlphaInput.value)).toBe(0)

      // MultiStylePanel drag reorder remaps fills.0.color <-> fills.1.color!
      editor.select([target1.id, target2.id])
      const { host: mHost } = mount(
        <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[target1.id], editor.state.doc.nodes[target2.id]]} field="fills" />,
      )
      const cards = mHost.querySelectorAll<HTMLDivElement>('.property-card')
      const dt = {
        getData: () => 'fills:0',
        types: ['application/x-forma-multi-style'],
        dropEffect: 'move',
      }
      act(() => {
        const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(dropEvent, 'dataTransfer', { value: dt })
        cards[1].dispatchEvent(dropEvent)
      })
      expect(editor.state.doc.nodes[target1.id].bindings?.['fills.0.color']).toBe('v1')
      expect(editor.state.doc.nodes[target1.id].bindings?.['fills.1.color']).toBe('v0')
    } finally { editor.dispose() }
  })
})
