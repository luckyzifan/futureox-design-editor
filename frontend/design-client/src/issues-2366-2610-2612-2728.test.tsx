// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import {
  export_fig_json,
  export_fig_report_json,
  export_sketch_json,
  import_sketch_json,
  VectorEngine,
} from './generated/design-kernel/design_kernel'
import { decodeFig, importFig } from './import-fig'
import {
  blank,
  defaultLayout,
  defaultSizing,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { Editor } from './engine'
import { PreserveDepthControl } from './SpatialEffectsPanel'
import { MultiStylePanel } from './MultiStylePanel'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import {
  copyProperties,
  pasteProperties,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { kernelLayout, kernelSpatialRasterDocument, requiresSpatialRaster } from './kernel/picking'
import { pdfVectorIssues } from './export-metadata'
import { svgSource } from './export'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLSelectElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setReactInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function renderRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const laidOut = kernelLayout(doc)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(laidOut))
    return engine.render_rgba(
      JSON.stringify({
        pageId: laidOut.pages[0].id,
        width,
        height,
        transparent: true,
        view: { x: 0, y: 0, zoom: 1 },
      }),
    )
  } finally {
    engine.free()
  }
}

function pixelAt(pixels: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const offset = (y * width + x) * 4
  return [pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3]]
}

function unzipSketchPage(bytes: Uint8Array) {
  const files = unzipSync(bytes)
  const pageKey = Object.keys(files).find(k => /^pages\/.+\.json$/.test(k))
  expect(pageKey).toBeDefined()
  return JSON.parse(strFromU8(files[pageKey!]))
}

function findSketchLayer(layers: any[], name: string): any {
  for (const layer of layers ?? []) {
    if (layer.name === name) return layer
    const nested = findSketchLayer(layer.layers, name)
    if (nested) return nested
  }
  return undefined
}

describe('Issue #2366: .sketch rounded rectangle editable corner radius in Sketch 2026.4.1+', () => {
  test('exports MSImmutableStyleCorners, fixedRadius, per-point cornerRadius, and hasConvertedToNewRoundCorners while preserving plain/open paths', () => {
    const doc = blank('Corners-2366')
    doc.schemaVersion = 38

    const art = node('frame', 0, 0, 400, 300)
    art.name = 'Art'
    art.clip = true

    const panel = node('rectangle', 16, 22, 208, 190)
    panel.name = 'Panel'
    panel.fills = [paint('#625aff')]
    panel.radii = [12, 12, 12, 12]

    const mixed = node('rectangle', 240, 22, 120, 90)
    mixed.name = 'MixedCorners'
    mixed.fills = [paint('#ff9e68')]
    mixed.radii = [12, 4, 8, 0]

    const angled = node('rectangle', 240, 130, 120, 90)
    angled.name = 'AngledPerCorner'
    angled.fills = [paint('#2ecc71')]
    angled.radii = [10, 10, 10, 10]
    angled.cornerStyles = ['angled', 'angled', 'angled', 'angled']

    const plain = node('rectangle', 16, 230, 80, 40)
    plain.name = 'PlainRect'
    plain.fills = [paint('#333333')]
    plain.radii = [0, 0, 0, 0]

    const openPath = node('vector', 120, 230, 80, 40)
    openPath.name = 'OpenLine'
    openPath.fills = []
    openPath.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 80, y: 0 },
        { id: 'v2', x: 80, y: 40 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
      ],
      fillRule: 'nonzero',
    }

    art.children = [panel.id, mixed.id, angled.id, plain.id, openPath.id]
    doc.nodes = Object.fromEntries([art, panel, mixed, angled, plain, openPath].map(n => [n.id, n]))
    doc.pages[0].children = [art.id]
    validateDocument(doc)

    const bytes = export_sketch_json(JSON.stringify(doc))
    const page = unzipSketchPage(bytes)

    const exportedPanel = findSketchLayer(page.layers, 'Panel')
    expect(exportedPanel._class).toBe('rectangle')
    expect(exportedPanel.isClosed).toBe(true)
    expect(exportedPanel.fixedRadius).toBe(12)
    expect(exportedPanel.hasConvertedToNewRoundCorners).toBe(true)
    expect(exportedPanel.points.map((p: any) => p.cornerRadius)).toEqual([12, 12, 12, 12])
    expect(exportedPanel.style.corners).toEqual({
      _class: 'MSImmutableStyleCorners',
      style: 0,
      radii: [12],
      smoothing: 0,
      prefersConcentric: false,
    })

    const exportedMixed = findSketchLayer(page.layers, 'MixedCorners')
    expect(exportedMixed._class).toBe('rectangle')
    expect(exportedMixed.isClosed).toBe(true)
    expect(exportedMixed.fixedRadius).toBe(0)
    expect(exportedMixed.hasConvertedToNewRoundCorners).toBe(true)
    expect(exportedMixed.points.map((p: any) => p.cornerRadius)).toEqual([12, 4, 8, 0])
    expect(exportedMixed.style.corners).toEqual({
      _class: 'MSImmutableStyleCorners',
      style: 0,
      radii: [12, 4, 8, 0],
      smoothing: 0,
      prefersConcentric: false,
    })

    const exportedAngled = findSketchLayer(page.layers, 'AngledPerCorner')
    expect(exportedAngled.style.corners).toMatchObject({
      _class: 'MSImmutableStyleCorners',
      style: 2,
      radii: [10],
    })

    const exportedPlain = findSketchLayer(page.layers, 'PlainRect')
    expect(exportedPlain._class).toBe('rectangle')
    expect(exportedPlain.isClosed).toBe(true)
    expect(exportedPlain.fixedRadius).toBe(0)
    expect(exportedPlain.style.corners).toBeUndefined()

    const exportedOpen = findSketchLayer(page.layers, 'OpenLine')
    expect(exportedOpen._class).toBe('shapePath')
    expect(exportedOpen.isClosed).toBe(false)

    const reimported = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
    const rePanel = Object.values(reimported.nodes).find(n => n.name === 'Panel')!
    const reMixed = Object.values(reimported.nodes).find(n => n.name === 'MixedCorners')!
    expect(rePanel.radii).toEqual([12, 12, 12, 12])
    expect(reMixed.radii).toEqual([12, 4, 8, 0])
  })
})

describe('Issue #2610: 2.5D / 3D Spatial transforms', () => {
  test('1. Preserve 3D keeps higher v26-v39 schemaVersion intact instead of downgrading to 25', async () => {
    const doc = blank('Preserve3D-v38')
    doc.schemaVersion = 38
    const devFrame = node('frame', 0, 0, 200, 120)
    devFrame.name = 'ReadyFrame'
    devFrame.devStatus = 'ready'

    const perspFrame = node('frame', 240, 0, 200, 120)
    perspFrame.name = 'PerspFrame'
    const child3d = node('rectangle', 20, 20, 80, 60)
    child3d.spatial = {
      pose: { rotateX: 30, rotateY: 15, rotateZ: 0, depth: 10, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    perspFrame.children = [child3d.id]
    doc.nodes = { [devFrame.id]: devFrame, [perspFrame.id]: perspFrame, [child3d.id]: child3d }
    doc.pages[0].children = [devFrame.id, perspFrame.id]
    validateDocument(doc)

    const editor = new Editor(doc)
    try {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <PreserveDepthControl editor={editor} layer={editor.state.doc.nodes[perspFrame.id]} />
          </PendingEditContext.Provider>,
        )
      })
      const keep3dBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="保留嵌套图层 3D"]')!
      expect(keep3dBtn).toBeTruthy()
      await act(async () => {
        keep3dBtn.click()
      })

      expect(editor.authoredDocument.schemaVersion).toBe(38)
      expect(editor.authoredDocument.nodes[perspFrame.id].spatial?.preserve3d).toBe(true)
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('2. Multi-selection 3D Mixed fields do not zero out on blur and refresh DOM input value on Undo', async () => {
    const doc = blank('Multi3D')
    doc.schemaVersion = 24
    const r1 = node('rectangle', 0, 0, 80, 60)
    r1.spatial = {
      pose: { rotateX: 55, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    const r2 = node('rectangle', 100, 0, 80, 60)
    r2.spatial = {
      pose: { rotateX: 20, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    validateDocument(doc)

    const editor = new Editor(doc)
    editor.select([r1.id, r2.id])
    try {
      const renderPanel = async () => {
        await act(async () => {
          root.render(
            <PendingEditContext.Provider value={editor}>
              <MultiStylePanel
                editor={editor}
                nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]}
                field="effects"
              />
            </PendingEditContext.Provider>,
          )
        })
      }
      await renderPanel()
      const rotateXInput = () => mount.querySelector<HTMLInputElement>('input[aria-label="3D 旋转 X °"]')!

      expect(rotateXInput().value).toBe('')
      const beforeBlur = editor.authoredDocument

      // Focus + blur without typing must NEVER overwrite [55, 20] to [0, 0] or push undo history
      await act(async () => {
        rotateXInput().focus()
        rotateXInput().blur()
      })
      expect(editor.authoredDocument).toBe(beforeBlur)
      expect([
        editor.authoredDocument.nodes[r1.id].spatial?.pose?.rotateX,
        editor.authoredDocument.nodes[r2.id].spatial?.pose?.rotateX,
      ]).toEqual([55, 20])

      // Type 75 + blur -> both become 75; Undo -> reverts to [55, 20] and input clears back to ''
      await act(async () => {
        rotateXInput().focus()
        setReactInputValue(rotateXInput(), '75')
        rotateXInput().blur()
      })
      await renderPanel()
      expect([
        editor.authoredDocument.nodes[r1.id].spatial?.pose?.rotateX,
        editor.authoredDocument.nodes[r2.id].spatial?.pose?.rotateX,
      ]).toEqual([75, 75])
      expect(rotateXInput().value).toBe('75')

      await act(async () => {
        editor.undo()
      })
      await renderPanel()
      expect([
        editor.authoredDocument.nodes[r1.id].spatial?.pose?.rotateX,
        editor.authoredDocument.nodes[r2.id].spatial?.pose?.rotateX,
      ]).toEqual([55, 20])
      expect(rotateXInput().value).toBe('')

      // Relative expression +=10 keeps mixed values [65, 30] and immediately resets input to ''
      await act(async () => {
        rotateXInput().focus()
        setReactInputValue(rotateXInput(), '+=10')
        rotateXInput().blur()
      })
      await renderPanel()
      expect([
        editor.authoredDocument.nodes[r1.id].spatial?.pose?.rotateX,
        editor.authoredDocument.nodes[r2.id].spatial?.pose?.rotateX,
      ]).toEqual([65, 30])
      expect(rotateXInput().value).toBe('')
    } finally {
      editor.dispose()
    }
  })

  test('3. Copy/Paste Properties & Selective Paste include spatial, and the 3D creation shortcut respects the active layout', async () => {
    const doc = blank('Clipboard3D')
    doc.schemaVersion = 25
    const rect3d = node('rectangle', 0, 0, 80, 60)
    rect3d.fills = [paint('#e74c3c')]
    rect3d.spatial = {
      pose: { rotateX: 40, rotateY: -20, rotateZ: 10, depth: 24, origin: [0.25, 0.75], visible: true, backfaceVisible: false },
    }
    const frame3d = node('frame', 200, 0, 200, 160)
    frame3d.spatial = {
      perspective: { distance: 640, visible: true },
      preserve3d: true,
    }
    doc.nodes = { [rect3d.id]: rect3d, [frame3d.id]: frame3d }
    doc.pages[0].children = [rect3d.id, frame3d.id]
    validateDocument(doc)

    // Paste onto low-schema target document promotes to 24 (pose) and 25 (preserve3d)
    const targetDoc = blank('TargetLowSchema')
    const plainRect = node('rectangle', 10, 10, 100, 80)
    const plainFrame = node('frame', 150, 10, 160, 120)
    targetDoc.nodes = { [plainRect.id]: plainRect, [plainFrame.id]: plainFrame }
    targetDoc.pages[0].children = [plainRect.id, plainFrame.id]

    pasteProperties(targetDoc, [plainRect.id], readProperties(copyProperties(doc, rect3d.id)))
    expect(targetDoc.nodes[plainRect.id].fills[0].color).toBe('#e74c3c')
    expect(targetDoc.nodes[plainRect.id].spatial).toEqual(rect3d.spatial)
    expect(targetDoc.schemaVersion).toBe(24)
    validateDocument(targetDoc)

    // Selective paste effects also transfers spatial and promotes schemaVersion
    const targetSelective = blank('TargetSelective')
    const dstRect = node('rectangle', 0, 0, 90, 90)
    const dstFrame = node('frame', 120, 0, 160, 120)
    targetSelective.nodes = { [dstRect.id]: dstRect, [dstFrame.id]: dstFrame }
    targetSelective.pages[0].children = [dstRect.id, dstFrame.id]
    pasteSelectiveProperties(targetSelective, [dstFrame.id], readProperties(copyProperties(doc, frame3d.id)), 'effects')
    expect(targetSelective.nodes[dstFrame.id].spatial).toEqual(frame3d.spatial)
    expect(targetSelective.schemaVersion).toBe(25)
    validateDocument(targetSelective)

    // #6064 keeps spatial transforms in the Figma inspector only.
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const sketchDoc = blank('Sketch3DEntry')
    const sketchRect = node('rectangle', 20, 20, 100, 80)
    sketchDoc.nodes = { [sketchRect.id]: sketchRect }
    sketchDoc.pages[0].children = [sketchRect.id]
    const editor = new Editor(sketchDoc)
    editor.select([sketchRect.id])
    try {
      await act(async () => {
        root.render(
          <PendingEditContext.Provider value={editor}>
            <Inspector editor={editor} />
          </PendingEditContext.Provider>,
        )
      })
      expect(mount.querySelector('select[aria-label="添加 3D 效果"]')).toBeNull()
      const quick = () => mount.querySelector<HTMLButtonElement>('[data-testid="inspector-3d-quick-entry"]')
      expect(quick()).toBeNull()
      expect(editor.authoredDocument.nodes[sketchRect.id].spatial).toBeUndefined()
      await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
      // #8190: Figma Effects header omits the non-native 3D pill; 3D transform lives in the Effects "+" menu.
      expect(quick()).toBeNull()
      const effectsTrigger = mount.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')
      if (!effectsTrigger) throw new Error('Missing Figma effects + trigger')
      await act(async () => effectsTrigger.click())
      const poseOption = document.querySelector<HTMLButtonElement>('.figma-effects-menu [data-effect-kind="pose"]')
      if (!poseOption) throw new Error('Missing Figma 3D transform menu item')
      await act(async () => poseOption.click())
      expect(editor.authoredDocument.nodes[sketchRect.id].spatial?.pose).toMatchObject({
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        visible: true,
      })
    } finally {
      editor.dispose()
    }
  })

  test('4. .fig export does not fabricate ghost perspective on preserve3d-only frame, and projective 3D gradient gates requiresSpatialRaster', () => {
    const doc = blank('SpatialExport')
    doc.schemaVersion = 25
    const p3dOnly = node('frame', 0, 0, 200, 150)
    p3dOnly.name = 'Preserve3DOnlyFrame'
    p3dOnly.spatial = { preserve3d: true }

    const camFrame = node('frame', 240, 0, 240, 180)
    camFrame.name = 'CameraFrame'
    camFrame.spatial = { perspective: { distance: 500, visible: true } }
    const gradCard = node('rectangle', 40, 30, 120, 80)
    gradCard.name = 'TiltedGradient'
    gradCard.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    }]
    gradCard.spatial = {
      pose: { rotateX: 30, rotateY: 25, rotateZ: 0, depth: 20, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    camFrame.children = [gradCard.id]
    doc.nodes = { [p3dOnly.id]: p3dOnly, [camFrame.id]: camFrame, [gradCard.id]: gradCard }
    doc.pages[0].children = [p3dOnly.id, camFrame.id]
    validateDocument(doc)

    const [figBytes] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[]]
    const reimported = importFig(figBytes).document
    const reP3d = Object.values(reimported.nodes).find(n => n.name === 'Preserve3DOnlyFrame')!
    expect(reP3d.spatial).toEqual({ preserve3d: true })
    expect(reP3d.spatial?.perspective).toBeUndefined()

    // Projective 3D tilted gradient requires spatial rasterization (never flattened to 2D SVG/PDF gradient)
    expect(requiresSpatialRaster(doc, [gradCard.id])).toBe(true)
    expect(requiresSpatialRaster(doc, [camFrame.id])).toBe(true)
    expect(requiresSpatialRaster(doc, [p3dOnly.id])).toBe(false)
    expect(() => svgSource(doc, doc.pages[0].id, { kind: 'selection', nodeIds: [gradCard.id] })).toThrow(/3D/)
    const rasterView = kernelSpatialRasterDocument(doc, [gradCard.id], true)
    expect(rasterView.document.nodes[gradCard.id].spatial?.pose).toBeDefined()
  })
})

describe('Issue #2612: .sketch 2026 & .fig layout constraint round-trip', () => {
  test('1 & 2. .fig round-trips single-axis minWidth/minHeight, bordersAffectLayout, and unbounded +Infinity maxHeight', () => {
    const doc = blank('FigLayout2612')
    doc.schemaVersion = 38
    const stack = node('frame', 0, 0, 360, 120)
    stack.name = 'StackFrame'
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [8, 8, 8, 8], bordersAffectLayout: true }

    const childMinW = node('rectangle', 8, 8, 90, 40)
    childMinW.name = 'OnlyMinWidth'
    childMinW.sizing = { ...defaultSizing(), minWidth: 80 }

    const childMaxW = node('rectangle', 110, 8, 120, 40)
    childMaxW.name = 'OnlyMaxWidth'
    childMaxW.sizing = { ...defaultSizing(), maxWidth: 240 }

    const childMinH = node('rectangle', 240, 8, 60, 50)
    childMinH.name = 'OnlyMinHeight'
    childMinH.sizing = { ...defaultSizing(), minHeight: 48 }

    stack.children = [childMinW.id, childMaxW.id, childMinH.id]
    doc.nodes = Object.fromEntries([stack, childMinW, childMaxW, childMinH].map(n => [n.id, n]))
    doc.pages[0].children = [stack.id]
    validateDocument(doc)

    const figBytes = export_fig_json(JSON.stringify(doc))
    const rawChanges = decodeFig(figBytes).data.nodeChanges
    const rawStack = rawChanges.find((c: any) => c.name === 'StackFrame')!
    const rawMaxW = rawChanges.find((c: any) => c.name === 'OnlyMaxWidth')!
    expect(rawStack.bordersTakeSpace).toBe(true)
    expect(rawMaxW.maxSize?.value?.x).toBe(240)
    // Unconstrained axis MUST be IEEE-754 +Infinity, NEVER finite 10000000 (1e7)
    expect(rawMaxW.maxSize?.value?.y).toBe(Infinity)

    const reimported = importFig(figBytes).document
    const reStack = Object.values(reimported.nodes).find(n => n.name === 'StackFrame')!
    const reMinW = Object.values(reimported.nodes).find(n => n.name === 'OnlyMinWidth')!
    const reMaxW = Object.values(reimported.nodes).find(n => n.name === 'OnlyMaxWidth')!
    const reMinH = Object.values(reimported.nodes).find(n => n.name === 'OnlyMinHeight')!
    expect(reStack.layout?.bordersAffectLayout).toBe(true)
    expect(reMinW.sizing).toMatchObject({ minWidth: 80, minHeight: 0.01 })
    expect(reMaxW.sizing).toMatchObject({ maxWidth: 240, maxHeight: 1e7 })
    expect(reMinH.sizing).toMatchObject({ minWidth: 0.01, minHeight: 48 })
    const meta = reimported.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>
    expect(meta[reMaxW.id]?.bindings?.figUntranslated).toContain('maxSize=240,+Infinity')
  })

  test('3. .sketch 2026 export preserves newly authored Stack child alignSelf and constrained-only minSize/maxSize', () => {
    const doc = blank('Sketch2026Stack')
    doc.schemaVersion = 38
    const stack = node('frame', 0, 0, 320, 100)
    stack.name = 'StackFrame'
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [8, 8, 8, 8] }

    const child1 = node('rectangle', 8, 8, 100, 40)
    child1.name = 'StackChild1'
    child1.sizing = { ...defaultSizing(), alignSelf: 'center', minWidth: 80, maxWidth: 240 }

    const child2 = node('rectangle', 118, 8, 60, 50)
    child2.name = 'StackChild2'
    child2.sizing = { ...defaultSizing(), alignSelf: 'end', minHeight: 36, maxHeight: 96 }

    stack.children = [child1.id, child2.id]
    doc.nodes = { [stack.id]: stack, [child1.id]: child1, [child2.id]: child2 }
    doc.pages[0].children = [stack.id]
    validateDocument(doc)

    const bytes = export_sketch_json(JSON.stringify(doc))
    const page = unzipSketchPage(bytes)

    const rawChild1 = findSketchLayer(page.layers, 'StackChild1')
    expect(rawChild1.flexItem).toEqual({
      _class: 'MSImmutableFlexItem',
      alignSelf: 1,
      ignoreLayout: false,
      preserveSpaceWhenHidden: false,
    })
    // Sketch's NSSize string uses zero for an unconstrained axis (#4615).
    expect(rawChild1.minSize).toBe('{80, 0}')
    expect(rawChild1.maxSize).toBe('{240, 0}')

    const rawChild2 = findSketchLayer(page.layers, 'StackChild2')
    expect(rawChild2.flexItem).toMatchObject({
      _class: 'MSImmutableFlexItem',
      alignSelf: 2,
      ignoreLayout: false,
    })
    expect(rawChild2.minSize).toBe('{0, 36}')
    expect(rawChild2.maxSize).toBe('{0, 96}')

    const reimported = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
    const reChild1 = Object.values(reimported.nodes).find(n => n.name === 'StackChild1')!
    const reChild2 = Object.values(reimported.nodes).find(n => n.name === 'StackChild2')!
    expect(reChild1.sizing).toMatchObject({
      alignSelf: 'center',
      minWidth: 80,
      maxWidth: 240,
      minHeight: 0.01,
      maxHeight: 1e7,
    })
    expect(reChild2.sizing).toMatchObject({
      alignSelf: 'end',
      minHeight: 36,
      maxHeight: 96,
      minWidth: 0.01,
      maxWidth: 1e7,
    })
  })
})

describe('Issue #2728: Official-manual Masking parity (⌃⌘M, Alpha/Luminance/Outline & Ignore Underlying Mask)', () => {
  test('1.1 & 1.2 [P0]: Non-maskChain mask leaves lower siblings unclipped and honors Ignore Underlying Mask across WASM, Editor.hit, and SVG', () => {
    const doc = blank('NonChainMaskOrder')
    doc.schemaVersion = 4
    const frame = node('frame', 0, 0, 100, 100)
    frame.fills = []

    const bgBelow = node('rectangle', 0, 0, 100, 100)
    bgBelow.name = 'BG_BELOW'
    bgBelow.fills = [paint('#00ff00')]

    const mask = node('rectangle', 25, 25, 50, 50)
    mask.name = 'MASK'
    mask.mask = true
    mask.maskType = 'alpha'
    mask.fills = [paint('#ffffff')]

    const photoAbove = node('rectangle', 0, 0, 100, 100)
    photoAbove.name = 'PHOTO_ABOVE'
    photoAbove.fills = [paint('#ff0000')]

    const badgeBreak = node('rectangle', 0, 0, 20, 20)
    badgeBreak.name = 'BADGE_BREAK'
    badgeBreak.fills = [paint('#0000ff')]
    badgeBreak.maskChain = 'break'

    frame.children = [bgBelow.id, mask.id, photoAbove.id, badgeBreak.id]
    doc.nodes = Object.fromEntries([frame, bgBelow, mask, photoAbove, badgeBreak].map(n => [n.id, n]))
    doc.pages[0].children = [frame.id]
    validateDocument(doc)

    const rgba = renderRgba(doc, 100, 100)
    expect(pixelAt(rgba, 100, 5, 5)).toEqual([0, 0, 255, 255])
    expect(pixelAt(rgba, 100, 90, 5)).toEqual([0, 255, 0, 255])
    expect(pixelAt(rgba, 100, 50, 50)).toEqual([255, 0, 0, 255])

    const editor = new Editor(doc)
    try {
      expect(editor.hit({ x: 5, y: 5 }, true)).toBe(badgeBreak.id)
      expect(editor.hit({ x: 90, y: 5 }, true)).toBe(bgBelow.id)
      expect(editor.hit({ x: 50, y: 50 }, true)).toBe(photoAbove.id)
    } finally {
      editor.dispose()
    }

    const svg = svgSource(doc, doc.pages[0].id).source
    const maskGroupMatch = /<g[^>]*mask="url\(#mask-[^"]+\)"[^>]*>([\s\S]*?)<\/g>/.exec(svg)
    expect(maskGroupMatch).toBeTruthy()
    expect(maskGroupMatch![1]).toContain(`href="#visual-${photoAbove.id}"`)
    expect(maskGroupMatch![1]).not.toContain(`href="#visual-${bgBelow.id}"`)
    expect(maskGroupMatch![1]).not.toContain(`href="#visual-${badgeBreak.id}"`)
  })

  test('1.3 [P0]: Horizontal Auto Layout mask does not push masked siblings out of the mask region', () => {
    const doc = blank('AutoLayoutMask')
    doc.schemaVersion = 4
    const frame = node('frame', 0, 0, 120, 60)
    frame.fills = []
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [0, 0, 0, 0] }

    const mask = node('rectangle', 0, 0, 50, 50)
    mask.mask = true
    mask.maskType = 'alpha'
    mask.fills = [paint('#ffffff')]

    const child = node('rectangle', 0, 0, 50, 50)
    child.fills = [paint('#ff0000')]

    frame.children = [mask.id, child.id]
    doc.nodes = { [frame.id]: frame, [mask.id]: mask, [child.id]: child }
    doc.pages[0].children = [frame.id]
    validateDocument(doc)

    const rgba = renderRgba(doc, 120, 60)
    expect(pixelAt(rgba, 120, 25, 25)).toEqual([255, 0, 0, 255])
    expect(pixelAt(rgba, 120, 75, 25)).toEqual([0, 0, 0, 0])
  })

  test('2.1, 2.2 & 2.3 [P1]: Hidden Figma ⌃⌘M mask stays inactive, page-level Luminance mask exports PDF /S /Luminosity, and Sketch single-layer unmask clears maskType', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('FigmaHiddenMask')
    doc.schemaVersion = 4
    const maskShape = node('rectangle', 25, 25, 50, 50)
    maskShape.fills = [paint('#ffffff')]
    const photo = node('rectangle', 0, 0, 100, 100)
    photo.fills = [paint('#ff0000')]
    doc.nodes = { [maskShape.id]: maskShape, [photo.id]: photo }
    doc.pages[0].children = [maskShape.id, photo.id]

    const editor = new Editor(doc)
    try {
      editor.select([maskShape.id, photo.id])
      await dispatchEditorCommand(editor, 'mask-selection')
      expect(editor.authoredDocument.nodes[maskShape.id]).toMatchObject({
        mask: true,
        maskType: 'alpha',
        maskChain: 'start',
      })
      const visiblePixels = renderRgba(editor.authoredDocument, 100, 100)
      expect(pixelAt(visiblePixels, 100, 5, 5)).toEqual([0, 0, 0, 0])
      expect(pixelAt(visiblePixels, 100, 50, 50)).toEqual([255, 0, 0, 255])

      editor.update([maskShape.id], { visible: false }, '隐藏蒙版')
      const hiddenPixels = renderRgba(editor.authoredDocument, 100, 100)
      expect(pixelAt(hiddenPixels, 100, 5, 5)).toEqual([255, 0, 0, 255])
      expect(editor.hit({ x: 5, y: 5 }, true)).toBe(photo.id)
    } finally {
      editor.dispose()
    }

    const lumDoc = blank('PageLuminancePdf')
    lumDoc.schemaVersion = 4
    const lumMask = node('rectangle', 0, 0, 100, 100)
    lumMask.mask = true
    lumMask.maskType = 'luminance'
    lumMask.maskChain = 'start'
    lumMask.fills = [paint('#000000')]
    const redPhoto = node('rectangle', 0, 0, 100, 100)
    redPhoto.fills = [paint('#ff0000')]
    lumDoc.nodes = { [lumMask.id]: lumMask, [redPhoto.id]: redPhoto }
    lumDoc.pages[0].children = [lumMask.id, redPhoto.id]
    validateDocument(lumDoc)

    expect(pixelAt(renderRgba(lumDoc, 100, 100), 100, 50, 50)).toEqual([0, 0, 0, 0])
    expect(pdfVectorIssues(lumDoc, lumDoc.pages[0].id)).toEqual([])
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(lumDoc))
      const pdfBytes = engine.export_pdf_vector(
        JSON.stringify({ pageId: lumDoc.pages[0].id, width: 100, height: 100, view: { x: 0, y: 0, zoom: 1 } }),
      )
      const pdfText = new TextDecoder().decode(pdfBytes)
      expect(pdfText).toContain('/SMask << /S /Luminosity')
      expect(pdfText).not.toContain('/SMask << /S /Alpha')
    } finally {
      engine.free()
    }

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const sketchDoc = blank('SketchUnmask')
    const single = node('rectangle', 10, 10, 60, 60)
    sketchDoc.nodes = { [single.id]: single }
    sketchDoc.pages[0].children = [single.id]
    const sketchEditor = new Editor(sketchDoc)
    try {
      sketchEditor.select([single.id])
      await dispatchEditorCommand(sketchEditor, 'mask-selection')
      expect(sketchEditor.authoredDocument.nodes[single.id]).toMatchObject({ mask: true, maskType: 'shape' })
      await dispatchEditorCommand(sketchEditor, 'mask-selection')
      const afterUnmask = sketchEditor.authoredDocument.nodes[single.id] as DesignNode
      expect(afterUnmask.mask).toBe(false)
      expect(afterUnmask.maskType).toBeUndefined()
      expect(afterUnmask.maskChain).toBeUndefined()
    } finally {
      sketchEditor.dispose()
    }
  })

  test('3 [P1]: Cross-format .fig & .sketch mask export preserves unpainted outline mask and fails closed on unrepresentable break / painted shape / luminance', () => {
    const unpaintedShapeDoc = blank('UnpaintedShapeToFig')
    unpaintedShapeDoc.schemaVersion = 4
    const group = node('group', 0, 0, 100, 100)
    const shapeMask = node('rectangle', 25, 25, 50, 50)
    shapeMask.name = 'ShapeMask'
    shapeMask.mask = true
    shapeMask.maskType = 'shape'
    shapeMask.fills = []
    const red = node('rectangle', 0, 0, 100, 100)
    red.name = 'ClippedRed'
    red.fills = [paint('#ff0000')]
    group.children = [shapeMask.id, red.id]
    unpaintedShapeDoc.nodes = { [group.id]: group, [shapeMask.id]: shapeMask, [red.id]: red }
    unpaintedShapeDoc.pages[0].children = [group.id]
    validateDocument(unpaintedShapeDoc)

    const figBytes = export_fig_json(JSON.stringify(unpaintedShapeDoc))
    const reFig = importFig(figBytes).document
    const reMask = Object.values(reFig.nodes).find(n => n.name === 'ShapeMask')!
    expect(reMask.maskType).toBe('outline')
    expect(pixelAt(renderRgba(reFig, 100, 100), 100, 50, 50)).toEqual([255, 0, 0, 255])
    expect(pixelAt(renderRgba(reFig, 100, 100), 100, 5, 5)).toEqual([0, 0, 0, 0])

    const withBreak = structuredClone(unpaintedShapeDoc)
    const blueBreak = node('rectangle', 0, 0, 100, 100)
    blueBreak.fills = [paint('#0000ff')]
    blueBreak.maskChain = 'break'
    withBreak.nodes[blueBreak.id] = blueBreak
    withBreak.nodes[group.id].children.push(blueBreak.id)
    expect(() => export_fig_json(JSON.stringify(withBreak))).toThrow(/Ignore Underlying Mask/i)

    const paintedShape = structuredClone(unpaintedShapeDoc)
    paintedShape.nodes[shapeMask.id].fills = [paint('#00ff00')]
    expect(() => export_fig_json(JSON.stringify(paintedShape))).toThrow(/outline mask/i)

    const lumToSketch = blank('LuminanceToSketch')
    lumToSketch.schemaVersion = 4
    const lumGroup = node('group', 0, 0, 100, 100)
    const lumMask = node('rectangle', 0, 0, 100, 100)
    lumMask.mask = true
    lumMask.maskType = 'luminance'
    lumMask.fills = [paint('#000000')]
    const lumChild = node('rectangle', 0, 0, 100, 100)
    lumChild.fills = [paint('#ff0000')]
    lumGroup.children = [lumMask.id, lumChild.id]
    lumToSketch.nodes = { [lumGroup.id]: lumGroup, [lumMask.id]: lumMask, [lumChild.id]: lumChild }
    lumToSketch.pages[0].children = [lumGroup.id]
    validateDocument(lumToSketch)

    expect(() => export_sketch_json(JSON.stringify(lumToSketch))).toThrow(/Luminance mask/i)
  })
})
