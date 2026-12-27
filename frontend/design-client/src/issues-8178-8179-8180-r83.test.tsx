// @vitest-environment jsdom
import { act, useSyncExternalStore, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { initializePicking } from './kernel/picking'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { pose } from './animation'
import { blank, defaultTextStyle, effect, node, paint, validateDocument, type Effect } from './model'
import { PendingEditContext } from './pending-edit-context'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { PreserveDepthControl, SpatialEffectRow } from './SpatialEffectsPanel'
import { MeshGradientEditor } from './MeshGradientEditor'
import { createMeshPreset } from './mesh-gradient'
import { CanvasGuides } from './CanvasGuides'
import { resetRulerOrigin, setRulerOrigin } from './guides-preferences'
import {
  SketchSmartLayoutEditor,
  applySketchSmartLayoutDirection,
  readSketchSmartLayoutDirection,
  readSketchSmartLayoutLimits,
} from './SketchSmartLayoutEditor'
import {
  applyClipboardSemantics,
  applyPasteReplaceSemantics,
  captureClipboardSemantics,
  pruneClipboardTargets,
} from './clipboard-semantics'
import { mirrorAutoLayoutNode, mirrorFlippedFrameNode } from './figma-flip'
import {
  cancelQuadTransform,
  isQuadTransformActive,
  moveQuadCorner,
  moveQuadEdge,
  requestQuadTransform,
} from './quad-transform-session'
import {
  applyRuntimeVariantVariableBindings,
  clearVariantBoundInstanceStates,
  propagateCrossFrameInstanceStates,
} from './prototype-state-sync'
import type { PrototypeState } from './prototype'
import {
  adjustListIndent,
  adjustTextIndentation,
  adjustTextNode,
  levelAt,
  setTextAlignment,
} from './figma-text-shortcuts'
import {
  cropImageNode,
  dataUrlImageSize,
  imageCursorMatrix,
  imageFrameSize,
  resizeImageTransform,
} from './image-crop'
import { parseSvgStylesheet, svgPresentation, svgRootPresentation } from './svg-presentation'
import {
  applySharedStyleInDraft,
  compatibleSharedStyle,
  deleteSharedStyleInDraft,
} from './shared-style-apply'
import { colorPlan, documentColorChoices, replaceDocumentColors } from './sketch-find-color'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import { selectionParentBounds } from './canvas-view'

let mounted: { host: HTMLDivElement; root: Root } | null = null
const editors: Editor[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function mount(element: ReactElement) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (mounted) {
    act(() => mounted?.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function commitNumberInput(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    setInputValue(input, value)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    input.blur()
  })
}

function buildWebpVp8xWithExif(width: number, height: number, orientation: number, withExifPrefix = true): string {
  // Minimal little-endian TIFF with IFD0 Orientation tag (274, SHORT=3, count=1).
  const tiff = new Uint8Array(26)
  tiff[0] = 0x49; tiff[1] = 0x49; tiff[2] = 0x2a; tiff[3] = 0x00 // II*\0
  tiff[4] = 8; tiff[5] = 0; tiff[6] = 0; tiff[7] = 0 // IFD offset = 8
  tiff[8] = 1; tiff[9] = 0 // 1 entry
  tiff[10] = 0x12; tiff[11] = 0x01 // tag 274 (0x0112)
  tiff[12] = 3; tiff[13] = 0 // type SHORT
  tiff[14] = 1; tiff[15] = 0; tiff[16] = 0; tiff[17] = 0 // count 1
  tiff[18] = orientation & 0xff; tiff[19] = (orientation >> 8) & 0xff // value
  // next IFD offset = 0 (bytes 22..25)

  const prefix = withExifPrefix ? new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]) : new Uint8Array(0)
  const exifPayload = new Uint8Array(prefix.length + tiff.length)
  exifPayload.set(prefix, 0)
  exifPayload.set(tiff, prefix.length)
  const exifPad = exifPayload.length & 1

  const vp8xPayloadSize = 10
  const riffPayloadSize = 4 + (8 + vp8xPayloadSize) + (8 + exifPayload.length + exifPad)
  const out = new Uint8Array(8 + riffPayloadSize)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i)
  }
  const writeU32Le = (offset: number, v: number) => {
    out[offset] = v & 0xff
    out[offset + 1] = (v >>> 8) & 0xff
    out[offset + 2] = (v >>> 16) & 0xff
    out[offset + 3] = (v >>> 24) & 0xff
  }
  writeAscii(0, 'RIFF')
  writeU32Le(4, riffPayloadSize)
  writeAscii(8, 'WEBP')
  writeAscii(12, 'VP8X')
  writeU32Le(16, vp8xPayloadSize)
  out[20] = 0x08 // EXIF flag
  const w1 = width - 1
  const h1 = height - 1
  out[24] = w1 & 0xff; out[25] = (w1 >>> 8) & 0xff; out[26] = (w1 >>> 16) & 0xff
  out[27] = h1 & 0xff; out[28] = (h1 >>> 8) & 0xff; out[29] = (h1 >>> 16) & 0xff
  writeAscii(30, 'EXIF')
  writeU32Le(34, exifPayload.length)
  out.set(exifPayload, 38)
  return `data:image/webp;base64,${Buffer.from(out).toString('base64')}`
}

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm')),
    font: readFileSync(resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf')),
  })
})

afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  while (editors.length) {
    const ed = editors.pop()
    if (ed) {
      cancelQuadTransform(ed)
      ed.dispose()
    }
  }
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#8178 (R83-G1) UI Panels', () => {
  test('GlassEffectPanel: preserves srgb default when documentSpace is undefined, unbinds tintColor via onChange on tinted switch, and resets expanded on fx.id/mode change', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 200, top: 80, right: 228, bottom: 108, width: 28, height: 28, x: 200, y: 80, toJSON() {},
    } as DOMRect)

    // 1. Undefined documentSpace preserves 'srgb' default
    const fxA = createGlassEffect('sketch')
    fxA.glass = { ...(fxA.glass ?? { depth: 8, refraction: 0.5, dispersion: 0, lightAngle: 45, lightIntensity: 0.5 }), material: 'custom' }
    const captured: Effect[] = []
    const viewA = mount(
      <GlassEffectPanel
        effect={fxA}
        mode="sketch"
        styleScale={1}
        openOnCreate={false}
        onOpened={() => {}}
        onChange={apply => {
          const clone = structuredClone(fxA)
          apply(clone)
          captured.push(clone)
        }}
      />,
    )
    const triggerA = viewA.host.querySelector<HTMLButtonElement>('.glass-settings-trigger')
    expect(triggerA).not.toBeNull()
    act(() => { triggerA?.click() })
    expect(triggerA?.getAttribute('aria-expanded')).toBe('true')

    const satInput = viewA.host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="Saturation %"]')
    expect(satInput).not.toBeNull()
    commitNumberInput(satInput as HTMLInputElement, '25')
    expect(captured.length).toBeGreaterThan(0)
    expect(captured[0].colorControls?.space).toBe('srgb')

    // 2. Switching fx.id or mode resets expanded state
    const fxB = createGlassEffect('sketch')
    act(() => {
      viewA.root.render(
        <GlassEffectPanel effect={fxB} mode="sketch" styleScale={1} openOnCreate={false} onOpened={() => {}} onChange={() => {}} />,
      )
    })
    expect(viewA.host.querySelector<HTMLButtonElement>('.glass-settings-trigger')?.getAttribute('aria-expanded')).toBe('false')

    act(() => { viewA.host.querySelector<HTMLButtonElement>('.glass-settings-trigger')?.click() })
    expect(viewA.host.querySelector<HTMLButtonElement>('.glass-settings-trigger')?.getAttribute('aria-expanded')).toBe('true')
    act(() => {
      viewA.root.render(
        <GlassEffectPanel effect={fxB} mode="figma" styleScale={1} openOnCreate={false} onOpened={() => {}} onChange={() => {}} />,
      )
    })
    expect(viewA.host.querySelector<HTMLButtonElement>('.glass-settings-trigger')?.getAttribute('aria-expanded')).toBe('false')

    // 3. Material switch to 'tinted' unbinds tintColor AND invokes onChange in one atomic undo step
    const doc = blank('Glass Tinted Unbind')
    doc.schemaVersion = 8
    const system = (doc.designSystem = emptySystem())
    system.collections.colors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.colors = 'Default'
    system.variables.vTint = {
      name: 'Tint',
      collection: 'colors',
      kind: 'color',
      values: { Default: 'color(srgb 0.2 0.4 0.8 / 0.5)' },
    }
    const card = node('rectangle', 0, 0, 120, 80)
    const fxBound = createGlassEffect('sketch')
    fxBound.glass = {
      depth: 8, refraction: 0.5, dispersion: 0, lightAngle: 45, lightIntensity: 0.5, material: 'custom',
    }
    card.effects = [fxBound]
    card.bindings = { 'effects.0.glass.tintColor': 'vTint' }
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const editor = track(new Editor(doc))
    const onChangeSpy = vi.fn((apply: (e: Effect) => void) => {
      editor.updateProperties([card.id], target => {
        const cur = target.effects.find(item => item.id === fxBound.id)
        if (cur?.glass) apply(cur)
      }, '修改玻璃效果')
    })

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const currentFx = snap.doc.nodes[card.id].effects[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <GlassEffectPanel
            effect={currentFx}
            editor={editor}
            nodeId={card.id}
            effectIndex={0}
            mode="sketch"
            styleScale={1}
            openOnCreate
            onOpened={() => {}}
            onChange={onChangeSpy}
          />
        </PendingEditContext.Provider>
      )
    }

    mount(<Harness />)
    const matBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-material"] button.app-select-trigger')
    expect(matBtn).not.toBeNull()
    act(() => { matBtn?.click() })
    const tintedOpt = document.querySelector<HTMLButtonElement>('[role="option"][data-value="tinted"]')
    expect(tintedOpt).not.toBeNull()
    act(() => { tintedOpt?.click() })

    expect(onChangeSpy).toHaveBeenCalledTimes(1)
    expect(editor.authoredDocument.nodes[card.id].bindings?.['effects.0.glass.tintColor']).toBeUndefined()
    expect(editor.state.doc.nodes[card.id].effects[0].glass?.material).toBe('tinted')
    expect(editor.state.doc.nodes[card.id].effects[0].glass?.tintColor).toBeTruthy()
    validate_document_json(JSON.stringify(editor.state.doc))

    // Single undo restores BOTH material and tintColor binding atomically
    act(() => { editor.undo() })
    expect(editor.authoredDocument.nodes[card.id].bindings?.['effects.0.glass.tintColor']).toBe('vTint')
    expect(editor.state.doc.nodes[card.id].effects[0].glass?.material).toBe('custom')
  })

  test('SpatialEffectsPanel: isolates external transactions, guards :popover-open on unmount, and handles ArrowUp/ArrowDown in PreserveDepthControl', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Spatial')
    doc.schemaVersion = 25
    const box = node('frame', 0, 0, 100, 100)
    box.spatial = {
      pose: { rotateX: 10, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    const editor = track(new Editor(doc))

    const view = mount(
      <PendingEditContext.Provider value={editor}>
        <SpatialEffectRow editor={editor} layer={editor.state.doc.nodes[box.id]} kind="pose" open onOpen={() => {}} />
      </PendingEditContext.Provider>,
    )

    const xRot = view.host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="X rotation"]')
    expect(xRot).not.toBeNull()
    expect(xRot?.disabled).toBe(false)

    // External transaction disables NumberField inputs
    act(() => { editor.begin('External canvas drag') })
    expect(xRot?.disabled).toBe(true)
    act(() => { editor.cancel() })
    expect(xRot?.disabled).toBe(false)

    // Guarded :popover-open selector check on unmount
    const panelEl = view.host.querySelector<HTMLDivElement>('[role="dialog"]')
    expect(panelEl).not.toBeNull()
    if (panelEl) {
      panelEl.hidePopover = vi.fn()
      vi.spyOn(panelEl, 'matches').mockImplementation(() => {
        throw new DOMException('Unsupported selector', 'SyntaxError')
      })
    }
    expect(() => {
      act(() => { view.root.unmount() })
    }).not.toThrow()
    mounted = null

    // PreserveDepthControl handles ArrowUp and ArrowDown
    const depthView = mount(
      <PendingEditContext.Provider value={editor}>
        <PreserveDepthControl editor={editor} layer={editor.state.doc.nodes[box.id]} />
      </PendingEditContext.Provider>,
    )
    const group = depthView.host.querySelector<HTMLElement>('[role="radiogroup"]')
    expect(group).not.toBeNull()
    act(() => { group?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
    expect(editor.state.doc.nodes[box.id].spatial?.preserve3d).toBe(true)
    act(() => { group?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
    expect(editor.state.doc.nodes[box.id].spatial?.preserve3d).toBeUndefined()
  })

  test('MeshGradientEditor: Figma vs Sketch lock parity, external transaction isolation, and no-op grid resize', () => {
    const doc = blank('Mesh Parity')
    doc.schemaVersion = 38
    const locked = node('rectangle', 0, 0, 120, 120)
    locked.locked = true
    const mesh = createMeshPreset('aurora')
    locked.fills = [{ ...paint('#4f46e5'), kind: 'mesh', mesh }]
    doc.nodes[locked.id] = locked
    doc.pages[0].children = [locked.id]
    const editor = track(new Editor(validateDocument(doc)))

    // Figma mode allows editing locked layer's mesh in inspector
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const onChange = vi.fn()
    const view = mount(
      <PendingEditContext.Provider value={editor}>
        <MeshGradientEditor
          editor={editor}
          nodeId={locked.id}
          channel="fill"
          paintId={locked.fills[0].id}
          mesh={mesh}
          onChange={onChange}
        />
      </PendingEditContext.Provider>,
    )
    const rowsInput = view.host.querySelector<HTMLInputElement>('input[role="spinbutton"][aria-label="Rows"]')
    expect(rowsInput).not.toBeNull()
    expect(rowsInput?.disabled).toBe(false)

    // External transaction disables NumberField inputs
    act(() => { editor.begin('External canvas drag') })
    expect(rowsInput?.disabled).toBe(true)
    act(() => { editor.cancel() })
    expect(rowsInput?.disabled).toBe(false)

    // Select vertex 2, then submit no-op rows=2 (current rows): selection stays 2 and onChange is NOT called
    const pt2 = view.host.querySelector<HTMLButtonElement>('[data-mesh-point="2"]')
    act(() => { pt2?.click() })
    expect(pt2?.getAttribute('aria-pressed')).toBe('true')
    commitNumberInput(rowsInput as HTMLInputElement, String(mesh.rows))
    expect(onChange).not.toHaveBeenCalled()
    expect(view.host.querySelector<HTMLButtonElement>('[data-mesh-point="2"]')?.getAttribute('aria-pressed')).toBe('true')

    // Switching to Sketch mode blocks locked layer editing
    act(() => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    expect(rowsInput?.disabled).toBe(true)
    expect(view.host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')?.disabled).toBe(true)
  })

  test('CanvasGuides: Reset ruler origin checks pageRulerOrigin (not frameRulerOrigin) and live-checks owner lock before edit/delete', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const doc = blank('Guides')
    doc.schemaVersion = 11
    const frameAtOrigin = node('frame', 0, 0, 200, 200)
    const frameOffset = node('frame', 200, 300, 200, 200)
    frameOffset.guides = [{ id: 'g-frame', axis: 'x', position: 40 }]
    doc.nodes[frameAtOrigin.id] = frameAtOrigin
    doc.nodes[frameOffset.id] = frameOffset
    doc.pages[0].children = [frameAtOrigin.id, frameOffset.id]
    const editor = track(new Editor(doc))
    editor.set({ rulers: true })

    function GuidesHarness() {
      return (
        <PendingEditContext.Provider value={editor}>
          <CanvasGuides
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            intercept={() => false}
          />
        </PendingEditContext.Provider>
      )
    }

    const view = mount(<GuidesHarness />)
    const guideLayer = view.host.querySelector<HTMLElement>('.canvas-guide-layer')
    if (guideLayer) {
      guideLayer.getBoundingClientRect = () => ({
        left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {},
      } as DOMRect)
    }
    const openRulerMenu = () => {
      const ruler = view.host.querySelector<HTMLElement>('[data-testid="horizontal-ruler"]')
      expect(ruler).not.toBeNull()
      act(() => {
        ruler?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 10 }))
      })
      return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent?.includes('Reset Ruler Origins'))
    }

    // Frame at (200, 300) selected, pageRulerOrigin = (0, 0) -> Reset must be DISABLED
    act(() => { editor.select([frameOffset.id]) })
    let resetBtn = openRulerMenu()
    expect(resetBtn).toBeDefined()
    expect(resetBtn?.disabled).toBe(true)

    // Frame at (0, 0) selected, pageRulerOrigin = (50, 50) -> Reset must be ENABLED
    act(() => {
      setRulerOrigin(editor, { x: 50, y: 50 })
      editor.select([frameAtOrigin.id])
    })
    resetBtn = openRulerMenu()
    expect(resetBtn).toBeDefined()
    expect(resetBtn?.disabled).toBe(false)
    act(() => { resetBtn?.click() })
    resetRulerOrigin(editor)

    // Select frame guide, then lock its owner frame -> Delete button & keyboard Delete must be blocked
    act(() => { editor.select([]) })
    const guideHitLine = view.host.querySelector<SVGLineElement>('[data-guide-id="g-frame"] line[stroke="transparent"]')
    expect(guideHitLine).not.toBeNull()
    if (guideHitLine) {
      guideHitLine.setPointerCapture = vi.fn()
      guideHitLine.releasePointerCapture = vi.fn()
    }
    act(() => {
      const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
      const down = new EventCtor('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 240, clientY: 350 })
      Object.defineProperty(down, 'pointerId', { value: 1 })
      Object.defineProperty(down, 'isPrimary', { value: true })
      guideHitLine?.dispatchEvent(down)
      const up = new EventCtor('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 240, clientY: 350 })
      Object.defineProperty(up, 'pointerId', { value: 1 })
      view.host.querySelector('.canvas-guide-layer')?.dispatchEvent(up)
    })
    const propsBar = view.host.querySelector<HTMLElement>('.guide-properties')
    expect(propsBar).not.toBeNull()
    expect(propsBar?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false)

    // Externally lock the owner frame
    act(() => { editor.update([frameOffset.id], { locked: true }, 'Lock frame') })
    const deleteBtn = view.host.querySelector<HTMLButtonElement>('.guide-properties button')
    const posInput = view.host.querySelector<HTMLInputElement>('.guide-properties input[role="spinbutton"]')
    expect(deleteBtn?.disabled).toBe(true)
    expect(posInput?.disabled).toBe(true)

    // Keyboard Delete must NOT delete the locked frame's guide
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[frameOffset.id].guides?.map(g => g.id)).toEqual(['g-frame'])
  })

  test('SketchSmartLayoutEditor: rejects inverted limits, preserves per-node directions in multi-selection, and clears 0 to Auto on blur', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Smart Layout')
    const gA = node('group', 0, 0, 100, 40)
    const gB = node('group', 150, 0, 100, 80)
    const gNone = node('group', 300, 0, 100, 80)
    doc.nodes[gA.id] = gA
    doc.nodes[gB.id] = gB
    doc.nodes[gNone.id] = gNone
    doc.pages[0].children = [gA.id, gB.id, gNone.id]
    applySketchSmartLayoutDirection(doc, gA, 'ltr', { minSize: 50, maxSize: 200 })
    applySketchSmartLayoutDirection(doc, gB, 'ttb', { minSize: 40, maxSize: 180 })

    // 1. Inverted limits rejected atomically
    expect(() => applySketchSmartLayoutDirection(doc, gA, 'ltr', { minSize: 300, maxSize: 100 })).toThrow()
    expect(readSketchSmartLayoutLimits(doc, gA)).toEqual({ minSize: 50, maxSize: 200 })

    const editor = track(new Editor(doc))
    function SmartLayoutHarness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <SketchSmartLayoutEditor
            editor={editor}
            doc={snap.doc}
            node={snap.doc.nodes[gA.id]}
            ids={[gA.id, gB.id, gNone.id]}
          />
        </PendingEditContext.Provider>
      )
    }

    const view = mount(<SmartLayoutHarness />)
    const minInput = view.host.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')
    expect(minInput).not.toBeNull()

    // 2. Multi-selection limit commit preserves gB's 'ttb' and leaves gNone as 'none'
    act(() => {
      minInput?.focus()
      setInputValue(minInput as HTMLInputElement, '80')
      minInput?.blur()
    })
    expect(readSketchSmartLayoutDirection(editor.state.doc, editor.state.doc.nodes[gA.id])).toBe('ltr')
    expect(readSketchSmartLayoutDirection(editor.state.doc, editor.state.doc.nodes[gB.id])).toBe('ttb')
    expect(readSketchSmartLayoutDirection(editor.state.doc, editor.state.doc.nodes[gNone.id])).toBe('none')
    expect(readSketchSmartLayoutLimits(editor.state.doc, editor.state.doc.nodes[gA.id]).minSize).toBe(80)
    expect(readSketchSmartLayoutLimits(editor.state.doc, editor.state.doc.nodes[gB.id]).minSize).toBe(80)

    // 3. Explicit '0' clears input display to '' (Auto placeholder) on blur
    act(() => {
      minInput?.focus()
      setInputValue(minInput as HTMLInputElement, '0')
      minInput?.blur()
    })
    expect(readSketchSmartLayoutLimits(editor.state.doc, editor.state.doc.nodes[gA.id]).minSize).toBe(0)
    expect(minInput?.value).toBe('')
  })
})

describe('#8179 (R83-G2) Canvas & Editor Semantics', () => {
  test('clipboard-semantics: optional instance-swap defaultValue, cycle guard, distinct key triggers, emptied overrideInteractions prune, and nested animated root paste', () => {
    // 1. Optional instance-swap with defaultValue: undefined does not throw
    const doc1 = blank('Swap Copy')
    const comp = node('frame', 0, 0, 100, 100)
    comp.component = {
      variants: {},
      properties: {
        icon: { name: 'Icon', kind: 'instance-swap', defaultValue: undefined as unknown as string, targetKey: 'slot' },
      },
    }
    doc1.nodes[comp.id] = comp
    doc1.pages[0].children = [comp.id]
    expect(() => captureClipboardSemantics(doc1, [comp], [comp.id], { external: true })).not.toThrow()

    // 2. Cyclic parent-child graph terminates cleanly
    const cycDoc = blank('Cycle')
    const a = node('frame', 0, 0, 50, 50)
    const b = node('frame', 0, 0, 50, 50)
    a.children = [b.id]
    b.children = [a.id]
    cycDoc.nodes[a.id] = a
    cycDoc.nodes[b.id] = b
    cycDoc.pages[0].children = [a.id]
    expect(() => captureClipboardSemantics(cycDoc, [a], [a.id], { external: false })).not.toThrow()

    // 3. applyPasteReplaceSemantics preserves distinct 'key' interactions while deduplicating identical key
    const repDoc = blank('Paste Replace Keys')
    const oldNode = node('rectangle', 0, 0, 50, 50)
    const newNode = node('rectangle', 100, 0, 50, 50)
    const dest = node('frame', 200, 0, 100, 100)
    repDoc.nodes[oldNode.id] = oldNode
    repDoc.nodes[newNode.id] = newNode
    repDoc.nodes[dest.id] = dest
    repDoc.pages[0].children = [oldNode.id, newNode.id, dest.id]
    repDoc.prototype = {
      interactions: {
        [oldNode.id]: [
          { trigger: 'key', key: 'a', actions: [{ kind: 'navigate', target: dest.id }] },
          { trigger: 'key', key: 'b', actions: [{ kind: 'back' }] },
        ],
        [newNode.id]: [
          { trigger: 'key', key: 'b', actions: [{ kind: 'navigate', target: dest.id }] },
        ],
      },
    }
    applyPasteReplaceSemantics(repDoc, oldNode.id, newNode.id)
    const mergedKeys = repDoc.prototype.interactions[newNode.id]?.map(e => e.key)
    expect(mergedKeys).toEqual(['b', 'a'])
    expect(repDoc.prototype.interactions[newNode.id]?.[0].actions[0].kind).toBe('navigate')

    // 4. pruneClipboardTargets removes emptied overrideInteractions entries
    const sem = {
      overrideInteractions: [
        {
          owner: 'inst1',
          path: 'btn',
          events: [{ trigger: 'click' as const, actions: [{ kind: 'navigate' as const, target: 'dropped-dest' }] }],
        },
      ],
      animations: [],
      variables: new Set<string>(),
      collectionModes: new Map<string, string>(),
      retainedTargets: new Set<string>(['dropped-dest']),
    }
    pruneClipboardTargets(sem, new Set(['dropped-dest']))
    expect(sem.overrideInteractions).toEqual([])

    // 5. applyClipboardSemantics locates animated roots pasted inside a Frame container
    const srcDoc = blank('Anim Src')
    const animRect = node('rectangle', 10, 10, 40, 40)
    srcDoc.nodes[animRect.id] = animRect
    srcDoc.pages[0].children = [animRect.id]
    srcDoc.animations = [{
      id: 'clip1',
      name: 'Slide',
      pageId: srcDoc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [{
        nodeId: animRect.id,
        rotationTurns: 0,
        keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: pose(animRect) }],
      }],
    }]
    const animSem = captureClipboardSemantics(srcDoc, [animRect], [animRect.id], { external: false })

    const dstDoc = blank('Anim Dst')
    const container = node('frame', 100, 100, 300, 300)
    const clonedRect = { ...structuredClone(animRect), id: 'cloned-rect' }
    container.children = [clonedRect.id]
    dstDoc.nodes[container.id] = container
    dstDoc.nodes[clonedRect.id] = clonedRect
    dstDoc.pages[0].children = [container.id]
    const rootIds = applyClipboardSemantics(
      dstDoc,
      srcDoc,
      [animRect.id],
      new Map([[animRect.id, clonedRect.id]]),
      { collections: new Map(), variables: new Map(), styles: new Map() },
      animSem,
      dstDoc.pages[0].id,
      20,
      { internal: true },
    )
    const wrapperId = rootIds.get(animRect.id)
    expect(wrapperId).toBeDefined()
    expect(wrapperId).not.toBe(clonedRect.id)
    expect(dstDoc.nodes[container.id].children).toEqual([wrapperId])
    expect(dstDoc.nodes[wrapperId as string]?.children).toEqual([clonedRect.id])
  })

  test('figma-flip: refuses locked frames atomically, materializes implicit gridColumns, guards NaN columns, and keeps mesh double-flip precision', () => {
    // 1. Locked frame is not partially mutated
    const lockDoc = blank('Locked Flip')
    const frame = node('frame', 0, 0, 100, 100)
    frame.locked = true
    frame.radii = [10, 0, 0, 0]
    const child = node('rectangle', 10, 10, 20, 20)
    child.constraints = { horizontal: 'start', vertical: 'start' }
    frame.children = [child.id]
    lockDoc.nodes[frame.id] = frame
    lockDoc.nodes[child.id] = child
    lockDoc.pages[0].children = [frame.id]
    expect(mirrorFlippedFrameNode(frame, 'horizontal', lockDoc)).toBe(false)
    expect(frame.radii).toEqual([10, 0, 0, 0])
    expect(child.constraints.horizontal).toBe('start')

    // 2. Horizontal grid flip materializes implicit columns symmetrically with gridRows
    const gridDoc = blank('Grid Flip')
    gridDoc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 100)
    const gridLayout = {
      mode: 'grid' as const,
      gap: 8,
      lineGap: 8,
      padding: [0, 0, 0, 0] as [number, number, number, number],
      wrap: false,
      justify: 'start' as const,
      align: 'start' as const,
      columns: 3,
      fillRows: false,
      gridColumns: [{ mode: 'fixed' as const, value: 80 }],
    }
    grid.layout = gridLayout
    const item = node('rectangle', 0, 0, 40, 40)
    grid.children = [item.id]
    gridDoc.nodes[grid.id] = grid
    gridDoc.nodes[item.id] = item
    gridDoc.pages[0].children = [grid.id]
    expect(mirrorAutoLayoutNode(grid, 'horizontal', gridDoc)).toBe(true)
    expect(grid.layout?.gridColumns).toEqual([
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
      { mode: 'fixed', value: 80 },
    ])
    expect(item.sizing?.columnStart).toBe(3)
    validate_document_json(JSON.stringify(gridDoc))

    // 3. NaN grid columns fails closed instead of throwing RangeError
    if (grid.layout) grid.layout.columns = Number.NaN
    expect(() => mirrorAutoLayoutNode(grid, 'horizontal', gridDoc)).not.toThrow()
    expect(mirrorAutoLayoutNode(grid, 'horizontal', gridDoc)).toBe(false)

    // 4. Mesh gradient double-flip preserves 0.1234 without 3-decimal drift
    const meshFrame = node('frame', 0, 0, 100, 100)
    const mesh = createMeshPreset('aurora')
    mesh.points[0] = { ...mesh.points[0], x: 0.1234, y: 0.2345 }
    meshFrame.fills = [{ ...paint('#4f46e5'), kind: 'mesh', mesh }]
    expect(mirrorFlippedFrameNode(meshFrame, 'horizontal')).toBe(true)
    expect(mirrorFlippedFrameNode(meshFrame, 'horizontal')).toBe(true)
    expect(meshFrame.fills[0].mesh?.points[0].x).toBe(0.1234)
    expect(meshFrame.fills[0].mesh?.points[0].y).toBe(0.2345)
  })

  test('quad-transform-session: invalidates armed session on external lock and rejects fractional corner/edge indices', () => {
    const doc = blank('Quad')
    const rect = node('rectangle', 10, 10, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    expect(requestQuadTransform(editor)).toBe(true)
    expect(isQuadTransformActive(editor)).toBe(true)

    // Fractional indices do not throw TypeError and do not mutate
    const beforeTransform = [...editor.state.doc.nodes[rect.id].transform]
    expect(() => moveQuadCorner(editor, 1.5, { x: 200, y: 50 })).not.toThrow()
    expect(() => moveQuadEdge(editor, 0.5, { x: 200, y: 50 })).not.toThrow()
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(beforeTransform)

    // External lock while armed cancels session and prevents moveQuadCorner/moveQuadEdge mutations
    editor.update([rect.id], { locked: true }, 'Lock externally')
    expect(isQuadTransformActive(editor)).toBe(false)
    moveQuadCorner(editor, 1, { x: 250, y: 10 })
    moveQuadEdge(editor, 0, { x: 50, y: -20 })
    expect(editor.state.doc.nodes[rect.id].transform).toEqual(beforeTransform)
  })

  test('prototype-state-sync: extra same-path name fallback, extended-collection mode switch invalidation, and unmatched bound axis preservation', () => {
    const doc = blank('Proto Sync')
    const system = (doc.designSystem = emptySystem())
    system.collections.baseCol = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.collections.extCol = {
      name: 'Ext',
      modes: ['Light', 'Dark'],
      defaultMode: 'Light',
      extendsCollectionId: 'baseCol',
      overrides: { vBase: { Dark: 'Hover' } },
    }
    system.collections.unrelatedCol = { name: 'Other', modes: ['A', 'B'], defaultMode: 'A' }
    system.activeModes = { baseCol: 'Light', extCol: 'Light', unrelatedCol: 'A' }
    system.variables.vBase = { name: 'State', kind: 'string', collection: 'baseCol', values: { Light: 'Default', Dark: 'Default' } }
    system.variables.vSize = { name: 'Size', kind: 'string', collection: 'unrelatedCol', values: { A: 'Large', B: 'Small' } }
    system.variables.vMissing = { name: 'BadState', kind: 'string', collection: 'unrelatedCol', values: { A: 'MissingValue', B: 'MissingValue' } }

    const set = node('frame', 0, 0, 400, 100)
    set.componentSet = true
    const vSmDef = node('frame', 0, 0, 80, 40)
    vSmDef.component = { variants: { Size: 'Small', State: 'Default' }, properties: {} }
    const vLgHov = node('frame', 100, 0, 120, 40)
    vLgHov.component = { variants: { Size: 'Large', State: 'Hover' }, properties: {} }
    const vLgDef = node('frame', 240, 0, 120, 40)
    vLgDef.component = { variants: { Size: 'Large', State: 'Default' }, properties: {} }
    set.children = [vSmDef.id, vLgHov.id, vLgDef.id]

    // 1. Extra same-path destination falls back to name matching
    const fromFrame = node('frame', 0, 200, 300, 200)
    const toFrame = node('frame', 400, 200, 300, 200)
    const s1 = node('frame', 0, 0, 80, 40); s1.name = 'Btn'; s1.instance = { componentId: vSmDef.id, overrides: {}, propertyValues: {} }
    const holder = node('frame', 0, 60, 100, 60); holder.name = 'Group'
    const s2 = node('frame', 0, 0, 80, 40); s2.name = 'Btn'; s2.instance = { componentId: vSmDef.id, overrides: {}, propertyValues: {} }
    holder.children = [s2.id]
    fromFrame.children = [s1.id, holder.id]

    const d1 = node('frame', 0, 0, 80, 40); d1.name = 'Btn'; d1.instance = { componentId: vSmDef.id, overrides: {}, propertyValues: {} }
    const d2 = node('frame', 0, 60, 80, 40); d2.name = 'Btn'; d2.instance = { componentId: vSmDef.id, overrides: {}, propertyValues: {} }
    toFrame.children = [d1.id, d2.id]

    for (const n of [set, vSmDef, vLgHov, vLgDef, fromFrame, toFrame, s1, holder, s2, d1, d2]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children = [set.id, fromFrame.id, toFrame.id]

    const runtimeState: PrototypeState = {
      current: fromFrame.id,
      history: [],
      overlays: [],
      values: {},
      transitionMs: 0,
      instanceStates: { [s1.id]: vLgDef.id, [s2.id]: vLgHov.id },
    }
    propagateCrossFrameInstanceStates(doc, doc, runtimeState, fromFrame.id, toFrame.id)
    expect(runtimeState.instanceStates?.[d1.id]).toBe(vLgDef.id)
    expect(runtimeState.instanceStates?.[d2.id]).toBe(vLgHov.id)

    // 2. Extended collection mode switch invalidates base-variable variant cache (even if override collection is standalone)
    d1.bindings = { 'componentVariants.State': 'vBase' }
    d2.bindings = { 'componentVariants.Size': 'vSize' }
    const cacheState: PrototypeState = {
      current: toFrame.id,
      history: [],
      overlays: [],
      values: {},
      transitionMs: 0,
      instanceStates: { [d1.id]: vSmDef.id, [d2.id]: vSmDef.id },
    }
    clearVariantBoundInstanceStates(doc, cacheState, undefined, 'extCol')
    expect(cacheState.instanceStates?.[d1.id]).toBeUndefined()
    expect(cacheState.instanceStates?.[d2.id]).toBe(vSmDef.id)

    // 3. Unmatched bound axis preserves source's State='Default' instead of picking arbitrary vLgHov
    const partialInst = node('frame', 0, 450, 80, 40)
    partialInst.instance = { componentId: vSmDef.id, overrides: {}, propertyValues: {} }
    partialInst.bindings = {
      'componentVariants.Size': 'vSize',
      'componentVariants.State': 'vMissing',
    }
    doc.nodes[partialInst.id] = partialInst
    doc.pages[0].children.push(partialInst.id)
    const swapped = applyRuntimeVariantVariableBindings(
      doc,
      doc.nodes,
      system,
      undefined,
      (_d, spec, targetId) => ({ ...spec, componentId: targetId }),
    )
    expect(swapped[partialInst.id].instance?.componentId).toBe(vLgDef.id)
  })

  test('figma-text-shortcuts: supports empty middle paragraph alignment/list-indent and guards NaN metrics', () => {
    const doc = blank('Empty Para')
    doc.schemaVersion = 33
    const txt = node('text', 0, 0, 200, 100)
    txt.text = 'Hello\n\nWorld'
    txt.fontSize = 16
    txt.textStyle = { ...defaultTextStyle(), list: 'bullet' }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    setTextAlignment(txt, 'center', [6, 6])
    expect(txt.textRuns?.some(r => r.start <= 6 && 6 < r.end && r.paragraph?.align === 'center')).toBe(true)
    expect(adjustListIndent(txt, [6, 6], 1)).toBe(true)
    expect(levelAt(txt, 6)).toBe(1)
    validate_document_json(JSON.stringify(doc))

    // Malformed NaN metrics fail closed without propagating NaN
    const bad = node('text', 0, 0, 100, 40)
    bad.text = 'Metrics'
    bad.fontSize = 16
    bad.textStyle = { ...defaultTextStyle(), letterSpacing: Number.NaN, paragraphIndent: Number.NaN }
    expect(adjustTextNode(bad, 'increase-letter-spacing', 'all', 'figma')).toBe(false)
    expect(adjustTextIndentation(bad, 'all', 1)).toBe(false)
  })
})

describe('#8180 (R83-G3) Geometry & Styling', () => {
  test('image-crop: aspect-locked resize clamps shorter edge, micro-crop at right edge rejected, non-finite dims rejected, and WebP VP8X EXIF orientation applied', () => {
    // 1. Aspect-locked resize on 1000x10 clamps shorter edge >= 1 px
    const resized = resizeImageTransform([1, 0, 0, 1, 0, 0], 'se', -2000, -2000, 1000, 10, true)
    const frame = imageFrameSize(resized, 1000, 10)
    expect(frame.height).toBeGreaterThanOrEqual(1 - 1e-6)
    expect(frame.width).toBeGreaterThanOrEqual(100 - 1e-4)

    // 2. Out-of-bounds micro-crop at right edge is rejected
    expect(() => cropImageNode(
      { width: 100, height: 100, transform: [1, 0, 0, 1, 0, 0] },
      { fit: 'stretch' },
      { x: 100, y: 0, width: 1e-10, height: 50 },
    )).toThrow()
    expect(() => cropImageNode(
      { width: 100, height: 100, transform: [1, 0, 0, 1, 0, 0] },
      { fit: 'stretch' },
      { x: 99.9999999999, y: 0, width: 1e-9, height: 50 },
    )).toThrow()

    // 3. Non-finite / non-positive dimensions throw in imageCursorMatrix and imageFrameSize
    expect(() => imageCursorMatrix([1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], Number.NaN, 100)).toThrow()
    expect(() => imageFrameSize([1, 0, 0, 1, 0, 0], 100, 0)).toThrow()
    expect(() => imageFrameSize([Number.NaN, 0, 0, 1, 0, 0], 100, 100)).toThrow()

    // 4. WebP VP8X EXIF Orientation=6 transposes 100x50 -> 50x100; Orientation=1 stays 100x50
    expect(dataUrlImageSize(buildWebpVp8xWithExif(100, 50, 6, true))).toEqual({ width: 50, height: 100 })
    expect(dataUrlImageSize(buildWebpVp8xWithExif(100, 50, 6, false))).toEqual({ width: 50, height: 100 })
    expect(dataUrlImageSize(buildWebpVp8xWithExif(100, 50, 1, true))).toEqual({ width: 100, height: 50 })
  })

  test('svg-presentation: backtracks nested combinators, rejects empty selector items, allows quoted @, inherits parentElement opacity, and allows root filter="inherit"', () => {
    // 1. Backtracking on `#root > g path` with nested <g><g><path/></g></g>
    const sheet = parseSvgStylesheet('#root > g path { fill: #123456; }')
    const rootEl = { localName: 'svg', getAttribute: (n: string) => (n === 'id' ? 'root' : null), parentElement: null }
    const outerG = { localName: 'g', getAttribute: () => null, parentElement: rootEl }
    const innerG = { localName: 'g', getAttribute: () => null, parentElement: outerG }
    const pathEl = { localName: 'path', getAttribute: () => null, parentElement: innerG }
    expect(svgPresentation(pathEl, {}, sheet).style.fill).toBe('#123456')

    // Negative control: wrong root ID must not match
    const wrongRoot = { localName: 'svg', getAttribute: (n: string) => (n === 'id' ? 'other' : null), parentElement: null }
    const wrongOuter = { localName: 'g', getAttribute: () => null, parentElement: wrongRoot }
    const wrongInner = { localName: 'g', getAttribute: () => null, parentElement: wrongOuter }
    const wrongPath = { localName: 'path', getAttribute: () => null, parentElement: wrongInner }
    expect(svgPresentation(wrongPath, {}, sheet).style.fill).toBeUndefined()

    // 2. Malformed selector lists rejected fail-closed
    expect(() => parseSvgStylesheet(', path { fill: #00ff00; }')).toThrow()
    expect(() => parseSvgStylesheet('path, { fill: #00ff00; }')).toThrow()
    expect(() => parseSvgStylesheet('path,,rect { fill: #00ff00; }')).toThrow()

    // 3. Quoted '@' accepted while real at-rule rejected
    const quotedAt = parseSvgStylesheet('text { font-family: "My@Font"; }')
    expect(quotedAt.rules[0].declarations['font-family']).toBe('"My@Font"')
    expect(() => parseSvgStylesheet('@media screen { path { fill: #ff0000; } }')).toThrow()

    // 4. opacity="inherit" walks parentElement when parentOpacity is omitted
    const parentG = { localName: 'g', getAttribute: (n: string) => (n === 'opacity' ? '0.4' : null), parentElement: null }
    const childRect = { localName: 'rect', getAttribute: (n: string) => (n === 'opacity' ? 'inherit' : null), parentElement: parentG }
    expect(svgPresentation(childRect).opacity).toBeCloseTo(0.4, 6)

    // 5. Valid root filter="inherit" accepted, unsupported filter="url(#blur)" still rejected
    expect(() => svgRootPresentation({ localName: 'svg', getAttribute: (n: string) => (n === 'filter' ? 'inherit' : null), parentElement: null })).not.toThrow()
    expect(() => svgRootPresentation({ localName: 'svg', getAttribute: (n: string) => (n === 'filter' ? 'url(#blur)' : null), parentElement: null })).toThrow()
  })

  test('shared-style-apply: rejects non-array fills style, clears opacity binding on textStyle switch, merges preserved instance override bindings, and respects master fill style on textStyle delete', () => {
    // 1. Corrupt non-array paint style rejected
    expect(compatibleSharedStyle('fills', { name: 'Bad', kind: 'paint', value: null as unknown as [] })).toBe(false)

    // 2. Stale opacity binding cleared when switching textStyle
    const doc = blank('Shared Styles')
    const system = (doc.designSystem = emptySystem())
    system.styles.ts1 = { name: 'Body', kind: 'text', value: { fontSize: 16, color: '#222222' } }
    system.styles.fs1 = { name: 'BrandFill', kind: 'paint', value: [paint('#0000ff')] }
    const txt = node('text', 0, 0, 100, 30)
    txt.bindings = { opacity: 'vOp', 'textStyle.weight': 'vWeight' }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    expect(applySharedStyleInDraft(doc, txt.id, 'textStyle', 'ts1')).toBe(true)
    expect(txt.bindings?.opacity).toBeUndefined()
    expect(txt.bindings?.['textStyle.weight']).toBeUndefined()

    // 3. Instance child override bindings preserved when clearedBindings === true
    const master = node('frame', 0, 0, 100, 100)
    master.component = { variants: {}, properties: {} }
    const masterChild = node('rectangle', 0, 0, 50, 50)
    masterChild.componentKey = 'box'
    masterChild.bindings = { 'fills.0.color': 'vFill' }
    master.children = [masterChild.id]

    const inst = node('frame', 150, 0, 100, 100)
    const instChild = node('rectangle', 0, 0, 50, 50)
    instChild.instanceOrigin = { owner: inst.id, key: 'box', source: masterChild.id }
    instChild.bindings = { 'fills.0.color': 'vFill' }
    inst.children = [instChild.id]
    inst.instance = {
      componentId: master.id,
      overrides: { box: { bindings: { opacity: 'vCustomOpacity', 'fills.0.color': 'vFill' } } },
      propertyValues: {},
    }
    doc.nodes[master.id] = master
    doc.nodes[masterChild.id] = masterChild
    doc.nodes[inst.id] = inst
    doc.nodes[instChild.id] = instChild
    doc.pages[0].children.push(master.id, inst.id)

    expect(applySharedStyleInDraft(doc, instChild.id, 'fills', 'fs1')).toBe(true)
    expect(doc.nodes[inst.id].instance?.overrides.box.bindings).toEqual({ opacity: 'vCustomOpacity' })

    // 4. Master fill style not clobbered by literal fields.fills on textStyle deletion
    const delDoc = blank('Delete Text Style')
    const delSys = (delDoc.designSystem = emptySystem())
    delSys.styles.fillBrand = { name: 'FillBrand', kind: 'paint', value: [paint('#00aa00')] }
    delSys.styles.textHeading = { name: 'Heading', kind: 'text', value: { fontSize: 24, color: '#ff0000' } }
    const mComp = node('frame', 0, 0, 100, 50)
    mComp.component = { variants: {}, properties: {} }
    const mLabel = node('text', 0, 0, 100, 30)
    mLabel.componentKey = 'label'
    mLabel.styleRefs = { fills: 'fillBrand' }
    mComp.children = [mLabel.id]
    const instOwner = node('frame', 200, 0, 100, 50)
    instOwner.instance = {
      componentId: mComp.id,
      overrides: { label: { styleRefs: { textStyle: 'textHeading' } } },
      propertyValues: {},
    }
    delDoc.nodes[mComp.id] = mComp
    delDoc.nodes[mLabel.id] = mLabel
    delDoc.nodes[instOwner.id] = instOwner
    delDoc.pages[0].children = [mComp.id, instOwner.id]

    expect(deleteSharedStyleInDraft(delDoc, 'textHeading')).toBe(true)
    expect(delDoc.nodes[instOwner.id].instance?.overrides.label.fills).toBeUndefined()
  })

  test('sketch-find-color: variable-bound glass tintColor is not skipped, noise.secondaryColor isolates primary opacity, and base variables normalize hex casing', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Find Color R83')
    doc.schemaVersion = 8
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Palette', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.c = 'Default'
    system.variables.vRed = { name: 'Red', kind: 'color', collection: 'c', values: { Default: '#FF0000' } }

    // 1. documentColorChoices normalizes base variable hex casing
    const choices = documentColorChoices(doc)
    expect(choices.find(item => item.variable === 'vRed')?.color).toBe('#ff0000')

    // 2. Variable-bound glass tintColor is NOT skipped
    const glassRect = node('rectangle', 0, 0, 100, 100)
    const glassFx = createGlassEffect('sketch')
    glassFx.glass = {
      depth: 8, refraction: 0.5, dispersion: 0, lightAngle: 45, lightIntensity: 0.5, material: 'tinted', tintColor: '#ff0000',
    }
    glassRect.effects = [glassFx]
    glassRect.bindings = { 'effects.0.glass.tintColor': 'vRed' }

    // 3. Duotone noise secondaryColor isolates primary opacity on preserveOpacity: false
    const noiseRect = node('rectangle', 140, 0, 100, 100)
    const noiseFx = effect('noise')
    noiseFx.color = '#0000ff'
    noiseFx.opacity = 0.8
    noiseFx.noise = { mode: 'duotone', density: 0.5, noiseSize: [4, 4], secondaryColor: '#aa1122' }
    noiseRect.effects = [noiseFx]

    doc.nodes[glassRect.id] = glassRect
    doc.nodes[noiseRect.id] = noiseRect
    doc.pages[0].children = [glassRect.id, noiseRect.id]

    const glassPlan = colorPlan(doc, {
      find: { color: '#ff0000', opacity: 1, variable: 'vRed' },
      replace: { color: '#00ff00', opacity: 1 },
      allOpacities: true,
      preserveOpacity: false,
    })
    expect(glassPlan.changes).toHaveLength(1)
    expect(glassPlan.skipped).toBe(0)

    const editor = track(new Editor(doc))
    expect(replaceDocumentColors(editor, editor.state.doc, {
      find: { color: '#ff0000', opacity: 1, variable: 'vRed' },
      replace: { color: '#00ff00', opacity: 1 },
      allOpacities: true,
      preserveOpacity: false,
    })).toBe(true)
    expect(editor.state.doc.nodes[glassRect.id].effects[0].glass?.tintColor).toBe('#00ff00')
    expect(editor.authoredDocument.nodes[glassRect.id].bindings?.['effects.0.glass.tintColor']).toBeUndefined()

    // Replacing noise.secondaryColor with lower opacity keeps e.opacity (0.8) and e.color (#0000ff) untouched
    expect(replaceDocumentColors(editor, editor.state.doc, {
      find: { color: '#aa1122', opacity: 1 },
      replace: { color: '#00cc88', opacity: 0.2 },
      allOpacities: true,
      preserveOpacity: false,
    })).toBe(true)
    const updatedNoise = editor.state.doc.nodes[noiseRect.id].effects[0]
    expect(updatedNoise.opacity).toBe(0.8)
    expect(updatedNoise.color).toBe('#0000ff')
    expect(updatedNoise.noise?.secondaryColor).toContain('/ 0.25')
    validate_document_json(JSON.stringify(editor.state.doc))
  })

  test('sketch-pixel-alignment: scaled axis-aligned vector snaps right/bottom edges and empty groups never get fractional scale matrices', () => {
    const doc = blank('Pixel Alignment R83')
    const vec = node('vector', 0.2, 0.3, 10, 10)
    vec.transform = [1.33, 0, 0, 1.33, 0.2, 0.3]
    vec.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 10, y: 0 },
        { id: 'v2', x: 10, y: 10 },
        { id: 'v3', x: 0, y: 10 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
    }

    const emptyGroup = node('group', 10.4, 20.6, 30.4, 40.7)
    emptyGroup.children = []

    doc.nodes[vec.id] = vec
    doc.nodes[emptyGroup.id] = emptyGroup
    doc.pages[0].children = [vec.id, emptyGroup.id]
    const editor = track(new Editor(doc))

    // 1. Fit scaled vector snaps all 4 parent bounds edges to integers and is idempotent
    editor.select([vec.id])
    fitSelectionToPixelBounds(editor)
    const afterVec = editor.state.doc.nodes[vec.id]
    const fittedBounds = selectionParentBounds(editor.state.doc, vec.id, afterVec.transform)
    expect(Math.abs(fittedBounds.x - Math.round(fittedBounds.x))).toBeLessThan(1e-6)
    expect(Math.abs(fittedBounds.y - Math.round(fittedBounds.y))).toBeLessThan(1e-6)
    expect(Math.abs((fittedBounds.x + fittedBounds.width) - Math.round(fittedBounds.x + fittedBounds.width))).toBeLessThan(1e-6)
    expect(Math.abs((fittedBounds.y + fittedBounds.height) - Math.round(fittedBounds.y + fittedBounds.height))).toBeLessThan(1e-6)
    const revAfterFirstFit = editor.state.version
    fitSelectionToPixelBounds(editor)
    expect(editor.state.version).toBe(revAfterFirstFit)

    // 2. Round empty group snaps origin without fractional scale
    editor.select([emptyGroup.id])
    roundSelectionToPixels(editor)
    const afterGroup = editor.state.doc.nodes[emptyGroup.id]
    expect(afterGroup.transform[0]).toBe(1)
    expect(afterGroup.transform[1]).toBe(0)
    expect(afterGroup.transform[2]).toBe(0)
    expect(afterGroup.transform[3]).toBe(1)
    expect(afterGroup.transform[4]).toBe(10)
    expect(afterGroup.transform[5]).toBe(21)
    validate_document_json(JSON.stringify(editor.state.doc))
  })
})
