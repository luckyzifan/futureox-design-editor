import { expect, test, describe } from 'vitest'
import { createClip, recordKeyframe, recordPropertyKeyframe } from './animation'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { scene } from './geometry'
import { prepareDocumentJsonForEditing } from './kernel/picking'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { initialPrototype, prototypeEvent, stepPrototypeFrameState, type PrototypeState } from './prototype'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { applyConcurrentAnimations } from './prototype-player-animations'
import { canStepPrototype, collectActiveKeyScope, hasGamepadKeyInteraction, resolvePrototypeStep } from './prototype-player-helpers'
import { orderedSteppablePreviewFrames } from './prototype-preview-layout'
import { sketchPreviewSnapshot } from './prototype-snapshot'
import { translateProfessional } from './professional-dialog-messages'
import { nextSketchFrame } from './sketch-auto-link'
import { authorSketchHotspot } from './sketch-hotspot'
import { setSketchFlowOverlay, setSketchOverlay, sketchBackdrop, sketchBackdropSwatchColor, writeSketchBackdrop } from './sketch-overlay'
import { sketchWireSources } from './sketch-prototype-actions'
import { validate_document_json, VectorEngine } from './generated/design-kernel/design_kernel'

const ONE_PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('#6666 & #6711 sketchPreviewSnapshot closure and real WASM admission', () => {
  test('#6666.1 retains pattern fill sourceNodeId, overlay swatch variables & sketchSwatchVariables, and instance override prototypeInteractions variables', () => {
    const doc = blank('Snapshot closure 6666')
    doc.schemaVersion = 40
    const page = doc.pages[0]

    const patSrc = node('rectangle', 500, 0, 24, 24)
    patSrc.name = 'Pattern Source'
    patSrc.fills = [paint('#ff00aa')]

    const home = node('frame', 0, 0, 320, 240)
    home.name = 'Home'
    home.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patSrc.id }]

    const overlay = node('frame', 0, 300, 200, 120)
    overlay.name = 'Modal'

    const trigger = node('rectangle', 10, 10, 80, 40)
    trigger.name = 'Open Modal'

    const comp = node('frame', 700, 0, 80, 40)
    comp.name = 'ButtonMaster'
    comp.component = { variants: {}, properties: {} }
    comp.componentKey = '$root'

    const inst = node('frame', 10, 60, 80, 40)
    inst.name = 'ButtonInst'
    inst.instance = {
      componentId: comp.id,
      propertyValues: {},
      overrides: {
        $root: {
          prototypeInteractions: [
            {
              trigger: 'click',
              actions: [{ kind: 'set-variable', target: 'secretVar', value: true }],
            },
          ],
        },
      },
    }

    home.children = [trigger.id, inst.id]
    doc.nodes = {
      [patSrc.id]: patSrc,
      [home.id]: home,
      [overlay.id]: overlay,
      [trigger.id]: trigger,
      [comp.id]: comp,
      [inst.id]: inst,
    }
    page.children = [home.id, overlay.id, patSrc.id, comp.id]
    setSketchOverlay(doc, overlay.id, 1)

    const system = (doc.designSystem ??= emptySystem())
    const swatchWire = '11111111-1111-4111-8111-111111111111'
    system.collections = {
      theme: { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' },
    }
    system.activeModes = { theme: 'Dark' }
    system.variables = {
      brandBg: { name: 'Brand BG', kind: 'color', collection: 'theme', values: { Light: '#ff0000', Dark: '#00ff00' } },
      flowBg: { name: 'Flow BG', kind: 'color', collection: 'theme', values: { Light: '#0000ff', Dark: '#ffff00' } },
      secretVar: { name: 'Secret', kind: 'boolean', collection: 'theme', values: { Light: false, Dark: false } },
      unusedVar: { name: 'Unused', kind: 'color', collection: 'theme', values: { Light: '#123456', Dark: '#654321' } },
    }
    system.sketchContainers = {
      ...(system.sketchContainers ?? {}),
      sketchSwatchVariables: { brandBg: swatchWire, unusedVar: '22222222-2222-4222-8222-222222222222' },
    }
    writeSketchBackdrop(doc, overlay, { enabled: true, opacity: 0.7, swatchID: 'brandBg' })
    setSketchFlowOverlay(doc, trigger, {
      backdrop: {
        fill: { isEnabled: true, color: { alpha: 0.5, red: 0, green: 0, blue: 1, swatchID: 'flowBg' } },
      },
    })
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }],
      },
    }

    validateDocument(doc)
    validate_document_json(JSON.stringify(doc))

    const snap = sketchPreviewSnapshot(doc, home.id)
    validateDocument(snap)
    validate_document_json(JSON.stringify(snap))
    const prepared = prepareDocumentJsonForEditing(JSON.stringify(snap))
    expect(prepared.nodes[patSrc.id]).toBeDefined()
    expect(snap.designSystem?.variables.brandBg).toBeDefined()
    expect(snap.designSystem?.variables.flowBg).toBeDefined()
    expect(snap.designSystem?.variables.secretVar).toBeDefined()
    expect(snap.designSystem?.variables.unusedVar).toBeUndefined()
    expect((snap.designSystem?.sketchContainers?.sketchSwatchVariables as Record<string, string>)?.brandBg).toBe(swatchWire)
    expect((snap.designSystem?.sketchContainers?.sketchSwatchVariables as Record<string, string>)?.unusedVar).toBeUndefined()

    // Switching mode to Light resolves brandBg dynamically to #ff0000 instead of stale #00ff00
    snap.designSystem!.activeModes.theme = 'Light'
    expect(sketchBackdropSwatchColor(snap, swatchWire)).toBe('#ff0000')
    expect(sketchBackdrop(undefined, snap)).toBeDefined()

    // Executing instance override prototypeInteraction on snapshot works without missing variable error
    const state = initialPrototype(snap, home.id, page.id, true)
    const after = prototypeEvent(snap, state, inst.id, 'click')
    expect(after.values.secretVar).toBe(true)
  })

  test('#6711.2 preserves pages[*].variableModes, animation keyframe fd-raster assets (WASM load_document), and designSystem.motionTextStyles', () => {
    const doc = blank('Snapshot 6711')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    page.variableModes = { col1: 'Dark' }

    const rasterKey = 'fd-raster:99999999-9999-4999-8999-999999999999'
    const strokeRasterKey = 'fd-raster:88888888-8888-4888-8888-888888888888'
    const propRasterKey = 'fd-raster:77777777-7777-4777-8777-777777777777'
    const unusedRasterKey = 'fd-raster:66666666-6666-4666-8666-666666666666'

    const f1 = node('frame', 0, 0, 320, 240)
    const box = node('rectangle', 20, 20, 100, 80)
    box.fills = [paint('#ffffff')]
    f1.children = [box.id]
    doc.nodes = { [f1.id]: f1, [box.id]: box }
    page.children = [f1.id]

    const system = (doc.designSystem = emptySystem())
    system.collections = { col1: { name: 'Mode', modes: ['Light', 'Dark'], defaultMode: 'Light' } }
    system.activeModes = { col1: 'Light' }
    system.variables = {
      bg: { name: 'BG', kind: 'color', collection: 'col1', values: { Light: '#ffffff', Dark: '#111111' } },
    }
    box.bindings = { 'fills.0.color': 'bg' }
    system.rasterAssets = {
      [rasterKey]: ONE_PIXEL_PNG,
      [strokeRasterKey]: ONE_PIXEL_PNG,
      [propRasterKey]: ONE_PIXEL_PNG,
      [unusedRasterKey]: ONE_PIXEL_PNG,
    }
    system.motionTextStyles = {
      fadeIn: {
        name: 'Fade In',
        effects: [{ property: 'opacity', unit: 'character', amount: 1, durationMs: 300, staggerMs: 20, reverse: false, exit: false, easing: { kind: 'linear' } }],
      },
    }

    const linear = { kind: 'linear' as const }
    const clip = createClip(doc, page.id, [box.id])
    clip.durationMs = 1000
    box.fills = [{ ...paint('#ffffff', 'image'), image: rasterKey }]
    box.strokes = [{ ...stroke('#000000', 2), paint: { ...paint('#ffffff', 'image'), image: strokeRasterKey } }]
    recordKeyframe(doc, clip, [box.id], 500, linear)
    box.fills = [{ ...paint('#ffffff', 'image'), image: propRasterKey }]
    recordPropertyKeyframe(doc, clip, [box.id], 'fills', 1000, linear)
    // Restore base node fills so the ONLY references to those rasters are inside animation keyframes
    box.fills = [paint('#ffffff')]
    box.strokes = []
    doc.animations = [clip]

    validateDocument(doc)

    const snap = sketchPreviewSnapshot(doc, f1.id)
    expect(snap.pages[0].variableModes).toEqual({ col1: 'Dark' })
    expect(Object.keys(snap.designSystem?.rasterAssets ?? {}).sort()).toEqual([propRasterKey, strokeRasterKey, rasterKey].sort())
    expect(snap.designSystem?.motionTextStyles?.fadeIn?.name).toBe('Fade In')
    validateDocument(snap)

    // Real WASM admission: snapshot with page variableModes, motionTextStyles, node fd-raster,
    // and animation property-track fd-raster loads cleanly in VectorEngine.load_document.
    const wasmDoc = blank('Snapshot 6711 WASM')
    wasmDoc.schemaVersion = 40
    const wasmPage = wasmDoc.pages[0]
    wasmPage.variableModes = { col1: 'Dark' }
    const wf = node('frame', 0, 0, 320, 240)
    const wbox = node('rectangle', 10, 10, 80, 60)
    wbox.fills = [{ ...paint('#ffffff', 'image'), image: rasterKey }]
    wf.children = [wbox.id]
    wasmDoc.nodes = { [wf.id]: wf, [wbox.id]: wbox }
    wasmPage.children = [wf.id]
    const wsys = (wasmDoc.designSystem = emptySystem())
    wsys.collections = { col1: { name: 'Mode', modes: ['Light', 'Dark'], defaultMode: 'Light' } }
    wsys.activeModes = { col1: 'Light' }
    wsys.rasterAssets = { [rasterKey]: ONE_PIXEL_PNG, [propRasterKey]: ONE_PIXEL_PNG, [unusedRasterKey]: ONE_PIXEL_PNG }
    wsys.motionTextStyles = structuredClone(system.motionTextStyles)
    const wclip = createClip(wasmDoc, wasmPage.id, [wbox.id])
    wclip.durationMs = 1000
    wclip.tracks[0].keyframes.forEach(kf => { kf.value.fills = [{ ...paint('#ffffff', 'image'), image: ONE_PIXEL_PNG }] })
    wclip.tracks[0].properties = { fills: [{ timeMs: 500, value: [{ ...paint('#ffffff', 'image'), image: propRasterKey }], easing: linear }] }
    wasmDoc.animations = [wclip]

    validateDocument(wasmDoc)
    validate_document_json(JSON.stringify(wasmDoc))
    const wasmSnap = sketchPreviewSnapshot(wasmDoc, wf.id)
    expect(wasmSnap.pages[0].variableModes).toEqual({ col1: 'Dark' })
    expect(Object.keys(wasmSnap.designSystem?.rasterAssets ?? {}).sort()).toEqual([propRasterKey, rasterKey].sort())
    expect(wasmSnap.designSystem?.motionTextStyles?.fadeIn?.name).toBe('Fade In')
    validateDocument(wasmSnap)
    validate_document_json(JSON.stringify(wasmSnap))
    const engine = new VectorEngine()
    try {
      expect(() => engine.load_document(JSON.stringify(wasmSnap))).not.toThrow()
    } finally {
      engine.free()
    }
  })
})

describe('#6666 orderedSteppablePreviewFrames, authorSketchHotspot, nested fixed scroll, auto-link, key/gamepad scope & concurrent animations', () => {
  test('#6666.2B orderedSteppablePreviewFrames includes swap-with, master component, and instance override reachable screens', () => {
    const doc = blank('Steppable 6666')
    const page = doc.pages[0]
    const s1 = node('frame', 0, 0, 320, 480); s1.name = 'Screen1'
    const s2 = node('frame', 400, 0, 320, 480); s2.name = 'Screen2'
    const s3 = node('frame', 800, 0, 320, 480); s3.name = 'Screen3'
    const s4 = node('frame', 1200, 0, 320, 480); s4.name = 'Screen4'
    const unrelated = node('frame', 1600, 0, 320, 480); unrelated.name = 'Unrelated'

    const swapBtn = node('rectangle', 10, 10, 80, 40)
    const master = node('frame', 0, 600, 80, 40)
    master.component = { variants: {}, properties: {} }
    master.componentKey = '$root'
    const masterChild = node('rectangle', 0, 0, 80, 40)
    masterChild.componentKey = 'cta'
    master.children = [masterChild.id]

    const instOverride = node('frame', 10, 70, 80, 40)
    instOverride.instance = {
      componentId: master.id,
      propertyValues: {},
      overrides: {
        $root: {
          prototypeInteractions: [{ trigger: 'click', actions: [{ kind: 'navigate', target: s3.id }] }],
        },
      },
    }
    const instInherited = node('frame', 10, 130, 80, 40)
    instInherited.instance = { componentId: master.id, propertyValues: {}, overrides: {} }

    s1.children = [swapBtn.id, instOverride.id, instInherited.id]
    doc.nodes = {
      [s1.id]: s1, [s2.id]: s2, [s3.id]: s3, [s4.id]: s4, [unrelated.id]: unrelated,
      [swapBtn.id]: swapBtn, [master.id]: master, [masterChild.id]: masterChild,
      [instOverride.id]: instOverride, [instInherited.id]: instInherited,
    }
    page.children = [s1.id, s2.id, s3.id, s4.id, unrelated.id, master.id]
    doc.prototype = {
      startNode: s1.id,
      interactions: {
        [swapBtn.id]: [{ trigger: 'click', actions: [{ kind: 'swap-with', target: s2.id }] }],
        [masterChild.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: s4.id }] }],
      },
    }

    const frames = orderedSteppablePreviewFrames(doc, page.id, s1.id, false)
    expect(frames.map(f => f.name)).toEqual(['Screen1', 'Screen2', 'Screen3', 'Screen4'])
  })

  test('#6666.3 authorSketchHotspot prunes inbound prototype & animation refs and strips invalid bindings (real WASM)', () => {
    const doc = blank('Hotspot WASM 6666')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const frame = node('frame', 0, 0, 400, 400)
    const group = node('group', 20, 20, 120, 80)
    const inner = node('rectangle', 10, 10, 40, 40)
    group.children = [inner.id]
    const otherBtn = node('rectangle', 200, 20, 80, 40)

    const labeledText = node('text', 20, 140, 120, 40)
    labeledText.text = 'Hello'
    labeledText.fills = [paint('#112233')]
    labeledText.bindings = {
      text: 'labelVar',
      'fills.0.color': 'colorVar',
      width: 'widthVar',
    }
    frame.children = [group.id, otherBtn.id, labeledText.id]
    doc.nodes = { [frame.id]: frame, [group.id]: group, [inner.id]: inner, [otherBtn.id]: otherBtn, [labeledText.id]: labeledText }
    page.children = [frame.id]

    const system = (doc.designSystem = emptySystem())
    system.collections = { c: { name: 'C', modes: ['M'], defaultMode: 'M' } }
    system.activeModes = { c: 'M' }
    system.variables = {
      labelVar: { name: 'Label', kind: 'string', collection: 'c', values: { M: 'Hi' } },
      colorVar: { name: 'Color', kind: 'color', collection: 'c', values: { M: '#ff0000' } },
      widthVar: { name: 'Width', kind: 'number', collection: 'c', values: { M: 120 } },
    }
    const clip = createClip(doc, page.id, [inner.id])
    doc.animations = [clip]
    doc.prototype = {
      startNode: frame.id,
      interactions: {
        [otherBtn.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'scroll-to', target: inner.id },
            { kind: 'play-animation', clipId: clip.id },
          ],
        }],
      },
    }

    validate_document_json(JSON.stringify(doc))
    authorSketchHotspot(doc, group)
    expect(doc.nodes[inner.id]).toBeUndefined()
    expect(doc.prototype.interactions[otherBtn.id]).toBeUndefined()
    expect(doc.animations).toEqual([])
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

    // Also strip stale prototypeOverflow / sketchOverlay / invalid bindings on hotspot conversion
    labeledText.prototypeOverflow = 'vertical'
    authorSketchHotspot(doc, labeledText)
    expect(labeledText.kind).toBe('rectangle')
    expect(labeledText.prototypeOverflow).toBeUndefined()
    expect(labeledText.bindings?.text).toBeUndefined()
    expect(labeledText.bindings?.['fills.0.color']).toBeUndefined()
    expect(labeledText.bindings?.width).toBe('widthVar')
    expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()
  })

  test('#6666.4.1 nestedPrototypeView keeps non-direct fixedToViewport layers pinned inside scrollable containers', () => {
    const doc = blank('Nested fixed')
    const page = doc.pages[0]
    const scroller = node('frame', 0, 0, 320, 300)
    scroller.prototypeOverflow = 'vertical'
    const wrapper = node('group', 0, 0, 320, 600)
    const fixedHeader = node('rectangle', 0, 10, 320, 44)
    fixedHeader.fixedToViewport = true
    const tallBody = node('rectangle', 0, 60, 320, 600)
    wrapper.children = [fixedHeader.id, tallBody.id]
    scroller.children = [wrapper.id]
    doc.nodes = { [scroller.id]: scroller, [wrapper.id]: wrapper, [fixedHeader.id]: fixedHeader, [tallBody.id]: tallBody }
    page.children = [scroller.id]

    const view = nestedPrototypeView(doc, scroller.id, { [scroller.id]: { x: 0, y: 150 } }, true, true)
    const entries = scene(view.doc, page.id)
    const headerEntry = entries.find(e => e.id === fixedHeader.id)!
    const bodyEntry = entries.find(e => e.id === tallBody.id)!
    expect(headerEntry.bounds.y).toBe(10)
    expect(bodyEntry.bounds.y).toBe(60 - 150)
  })

  test('#6666.4.2 nextSketchFrame skips sketchOverlay and componentSet frames', () => {
    const doc = blank('AutoLink exclusions')
    const page = doc.pages[0]
    const s1 = node('frame', 0, 0, 300, 400); s1.name = 'Screen1'
    const modal = node('frame', 400, 0, 200, 200); modal.name = 'ModalOverlay'
    const set = node('section', 550, 0, 120, 200); set.componentSet = true
    const variant = node('frame', 10, 10, 80, 80); variant.component = { variants: {}, properties: {} }
    set.children = [variant.id]
    const s2 = node('frame', 700, 0, 300, 400); s2.name = 'Screen2'
    doc.nodes = { [s1.id]: s1, [modal.id]: modal, [set.id]: set, [variant.id]: variant, [s2.id]: s2 }
    page.children = [s1.id, modal.id, set.id, s2.id]
    setSketchOverlay(doc, modal.id, 1)

    expect(nextSketchFrame(doc, s1.id, 'ltr')).toBe(s2.id)
    expect(nextSketchFrame(doc, s2.id, 'rtl')).toBe(s1.id)
  })

  test('#6666.4.3 key scope honors non-blocking Sketch overlays (interaction === 2) and gamepad scan includes instance overrides', () => {
    const doc = blank('Key & Gamepad')
    const base = node('frame', 0, 0, 320, 480)
    const baseKey = node('rectangle', 0, 0, 40, 40)
    const ovAllow = node('frame', 400, 0, 120, 80)
    const ovBlock = node('frame', 600, 0, 120, 80)
    const master = node('frame', 0, 600, 80, 40); master.component = { variants: {}, properties: {} }
    const inst = node('frame', 20, 20, 80, 40)
    inst.instance = {
      componentId: master.id,
      propertyValues: {},
      overrides: {
        $root: {
          prototypeInteractions: [{ trigger: 'key', key: 'Gamepad:0', actions: [{ kind: 'back' }] }],
        },
      },
    }
    base.children = [baseKey.id, inst.id]
    doc.nodes = { [base.id]: base, [baseKey.id]: baseKey, [ovAllow.id]: ovAllow, [ovBlock.id]: ovBlock, [master.id]: master, [inst.id]: inst }
    doc.pages[0].children = [base.id, ovAllow.id, ovBlock.id, master.id]

    const descendants = new Set([base.id, baseKey.id, inst.id])
    const allowScope = collectActiveKeyScope(doc, [{ id: ovAllow.id, interaction: 2 }], descendants)
    expect(allowScope.has(baseKey.id)).toBe(true)
    expect(allowScope.has(ovAllow.id)).toBe(true)

    const blockScope = collectActiveKeyScope(doc, [{ id: ovBlock.id, interaction: 0 }, { id: ovAllow.id, interaction: 2 }], descendants)
    expect(blockScope.has(baseKey.id)).toBe(false)
    expect(blockScope.has(ovBlock.id)).toBe(true)
    expect(blockScope.has(ovAllow.id)).toBe(true)

    expect(hasGamepadKeyInteraction(doc)).toBe(true)
  })

  test('#6666.4.5B applyConcurrentAnimations composes non-primary clips respecting delayMs', () => {
    const doc = blank('Concurrent anim')
    const page = doc.pages[0]
    const frame = node('frame', 0, 0, 300, 200)
    const boxA = node('rectangle', 0, 0, 50, 50)
    const boxB = node('rectangle', 0, 80, 50, 50)
    frame.children = [boxA.id, boxB.id]
    doc.nodes = { [frame.id]: frame, [boxA.id]: boxA, [boxB.id]: boxB }
    page.children = [frame.id]

    const linear = { kind: 'linear' as const }
    const clipA = createClip(doc, page.id, [boxA.id])
    clipA.durationMs = 1000
    clipA.delayMs = 100
    boxA.transform = [1, 0, 0, 1, 200, 0]
    recordKeyframe(doc, clipA, [boxA.id], 1000, linear)
    boxA.transform = [1, 0, 0, 1, 0, 0]

    const clipB = createClip(doc, page.id, [boxB.id])
    clipB.durationMs = 1000
    boxB.transform = [1, 0, 0, 1, 100, 80]
    recordKeyframe(doc, clipB, [boxB.id], 1000, linear)
    boxB.transform = [1, 0, 0, 1, 0, 80]

    doc.animations = [clipA, clipB]
    const composed = applyConcurrentAnimations(doc, page.id, [
      { clipId: clipA.id, timeMs: 600 }, // 500ms after 100ms delay -> x = 100
      { clipId: clipB.id, timeMs: 500 },
    ], clipB.id)
    expect(composed.nodes[boxA.id].transform[4]).toBeCloseTo(100, 3)
    expect(composed.nodes[boxB.id].transform[4]).toBe(0) // primary clip stays for native WASM rendering
  })
})

describe('#6711 i18n/readOnly and #6726 visited history stepping', () => {
  test('#6711.3 translates Invalid external prototype URL or target in zh-CN and keeps English in en', () => {
    expect(translateProfessional('Invalid external prototype URL or target', 'zh-CN')).toBe('无效的外部原型链接或目标')
    expect(translateProfessional('Invalid external prototype URL or target', 'en')).toBe('Invalid external prototype URL or target')
    expect(translateProfessional('无效的外部原型链接或目标', 'en')).toBe('Invalid external prototype URL or target')
  })

  test('#6711.4 sketchWireSources returns empty when editor is readOnly', () => {
    const doc = blank('ReadOnly wire')
    const frame = node('frame', 0, 0, 300, 200)
    const rect = node('rectangle', 10, 10, 80, 40)
    frame.children = [rect.id]
    doc.nodes = { [frame.id]: frame, [rect.id]: rect }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      editor.select([rect.id])
      expect(sketchWireSources(editor)).toEqual([rect.id])
      editor.setMutationRestriction('Read-only')
      expect(editor.readOnly).toBe(true)
      expect(sketchWireSources(editor)).toEqual([])
    } finally {
      editor.dispose()
    }
  })

  test('#6726 resolvePrototypeStep & stepPrototypeFrameState follow visited history back/forward and clear on new navigation or restart', () => {
    const doc = blank('Checkout 6726')
    const a = node('frame', 0, 0, 300, 400); a.name = 'Cart'
    const b = node('frame', 400, 0, 300, 400); b.name = 'No Gift Wrap'
    const c = node('frame', 800, 0, 300, 400); c.name = 'Order Placed'
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const frames = [{ id: a.id }, { id: b.id }, { id: c.id }]

    // Simulated A -> C (skipping B)
    let state: PrototypeState = { current: c.id, history: [a.id], overlays: [], values: {}, transitionMs: 0 }
    expect(canStepPrototype(doc, state, frames, 2, -1, false)).toBe(true)
    expect(canStepPrototype(doc, state, frames, 2, 1, false)).toBe(false)

    // Step back from C -> lands on A (not B), recording C in forwardHistory
    const back = resolvePrototypeStep(doc, state, frames, 2, -1, false)!
    expect(back.targetId).toBe(a.id)
    expect(back.history).toEqual([])
    expect(back.forwardHistory).toEqual([c.id])
    state = stepPrototypeFrameState(doc, state, initialPrototype(doc, back.targetId), back)
    expect(state.current).toBe(a.id)
    expect(state.history).toEqual([])
    expect(state.forwardHistory).toEqual([c.id])
    expect(canStepPrototype(doc, state, frames, 0, -1, false)).toBe(false)
    expect(canStepPrototype(doc, state, frames, 0, 1, false)).toBe(true)

    // Step forward from A -> retraces to C (not B)
    const forward = resolvePrototypeStep(doc, state, frames, 0, 1, false)!
    expect(forward.targetId).toBe(c.id)
    expect(forward.history).toEqual([a.id])
    expect(forward.forwardHistory).toEqual([])
    state = stepPrototypeFrameState(doc, state, initialPrototype(doc, forward.targetId), forward)
    expect(state.current).toBe(c.id)
    expect(state.history).toEqual([a.id])
    expect(state.forwardHistory).toBeUndefined()

    // Navigate from C back to A via link: at index 0, Prev is still enabled because history=[A, C]
    const looped: PrototypeState = { current: a.id, history: [a.id, c.id], overlays: [], values: {}, transitionMs: 0 }
    expect(canStepPrototype(doc, looped, frames, 0, -1, false)).toBe(true)
    expect(resolvePrototypeStep(doc, looped, frames, 0, -1, false)?.targetId).toBe(c.id)

    // Restart clears visited & forward history so ArrowRight from A goes sequentially to B
    const restarted = initialPrototype(doc, a.id)
    expect(restarted.history).toEqual([])
    expect(restarted.forwardHistory).toBeUndefined()
    expect(resolvePrototypeStep(doc, restarted, frames, 0, 1, false)?.targetId).toBe(b.id)
  })
})
