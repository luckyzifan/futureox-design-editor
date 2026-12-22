import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, effect, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { installDom } from './test-dom'
import { openPlugin } from './plugins/rich-host/index'
import { buildSketchPluginBundle } from './plugins/rich-host/sketch-plugin'
import { createAdaptedSketchFitterBundle } from './plugins/rich-host/sketch-fitter-adapted'
import { prototypeStickySplit } from './prototype-sticky'
import { writePrototypeScrollBehavior } from './prototype-presentation'
import { endPrototypeMaintainedTrigger, initialPrototype, prototypeDocument, prototypeEvent, prunePrototypeReferences } from './prototype'
import { planNestedScrollTo, prototypeHotspotStyle } from './prototype-player-helpers'
import { nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { overlayMotionFrames } from './prototype-overlay-motion'
import { resolveDragScrubAxis } from './prototype-triggers'
import { assembleFigPrototype } from './fig-prototype'
import { evaluate, expressionType } from './prototype-logic'
import { emptySystem } from './design-system'
import { renameVariableMode } from './variable-editing'
import { copyProperties, pasteProperties, readProperties } from './property-clipboard'
import { resizedNode } from './selection-properties'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { insertInstance, remapInstance, resetInstance, stampKeys } from './components'
import { editableNetwork } from './editable-network'
import { beginArcDrag, dragEllipseArc } from './shape-control-handles'
import { cornerRadiiAfterDrag } from './canvas-material-handles'
import { penHandleMove, type PenDraft } from './pen-geometry'
import { orderedLayerRootsForTarget } from './layer-drop'
import { duplicatePagesAtomic, removePagesAtomic } from './page-batch-commands'
import { edgeAutoScrollDelta } from './canvas-edge-autoscroll'
import { applyOpacityDigit } from './editor-shortcuts'
import { shortcutBindings } from './shortcut-profiles'
import { shortcutConflictCommand, applyShortcutOverride, resetAllShortcutOverrides } from './shortcut-customization'
import { modalOwnsKeyboard } from './modal-keyboard'
import { replaceLayerFindTextDetailed } from './layer-find'
import { colorPlan } from './sketch-find-color'
import { pinyinSearchVariants } from './pinyin-search'
import { changeBlurStopRadius, setSketchBlurMode } from './blur-settings'
import { importSvg } from './import-svg-core'
import { rotatedFrameViewport, selectionViewport, setSketchExportTrim, sliceRegionTarget } from './export-metadata'
import { exportBounds } from './export'
import { setSketchNodeBinding, sketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { kernelLayout, kernelTextLayout } from './kernel/picking'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import {
  animation_plan_sample_json,
  export_sketch_json,
  vector_fill_region_json,
  vector_tool_json,
  VectorEngine,
} from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
let activeDom: ReturnType<typeof installDom> | null = null

afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  resetAllShortcutOverrides()
  interfacePreference.set({ uiMode: 'figma' })
  if (activeDom) {
    activeDom.window.close()
    activeDom = null
    vi.unstubAllGlobals()
  }
})

describe('#4962 Sketch Fitter fail-closed CocoaScript rejection & restricted JS adaptation', () => {
  test('rejects legacy CocoaScript Fitter fail-closed without mutating FD bytes', async () => {
    const doc = blank('Fitter CocoaScript')
    const r1 = node('rectangle', 10, 10, 55, 25)
    const r2 = node('rectangle', 10, 60, 78, 66)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([r1.id, r2.id])
    const beforeBytes = encodeDocumentBinary(editor.state.doc)

    const legacyBundle = buildSketchPluginBundle(
      {
        name: 'Fitter',
        identifier: 'com.abynim.sketchplugins.fitter',
        commands: [{ name: 'Fit To Widest', identifier: 'fit-widest', script: 'fitter.cocoascript', handler: 'fitToWidest' }],
      },
      new Map([['fitter.cocoascript', 'function fitToWidest(context) { var sel = [context selection]; [layer frame]; }']]),
    )

    let caught: unknown
    try {
      await openPlugin(editor, legacyBundle, { command: 'fit-widest' })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeTruthy()
    expect(String((caught as Error).message)).toMatch(/CocoaScript|Objective-C|unsupported_api/i)
    expect(editor.canUndo).toBe(false)
    expect(encodeDocumentBinary(editor.state.doc)).toEqual(beforeBytes)
  })

  test('restricted JS adaptation executes Fit To Widest / Fit To Tallest with parent adjustToFit, single undo, and FD roundtrip', async () => {
    const doc = blank('Fitter Adapted')
    const group = node('group', 20, 20, 100, 120)
    const r1 = node('rectangle', 0, 0, 55, 25)
    const r2 = node('rectangle', 0, 40, 78, 66)
    group.children = [r1.id, r2.id]
    doc.nodes = { [group.id]: group, [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [group.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([r1.id, r2.id])

    const bundle = createAdaptedSketchFitterBundle()
    const s1 = await openPlugin(editor, bundle, { command: 'fit-to-widest' })
    s1.close()
    expect(editor.state.doc.nodes[r1.id].width).toBe(78)
    expect(editor.state.doc.nodes[r2.id].width).toBe(78)
    expect(editor.state.doc.nodes[r1.id].height).toBe(25)

    // Single undo restores both layers and parent group cleanly.
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[r1.id].width).toBe(55)

    // Fit To Tallest + FD binary roundtrip.
    editor.select([r1.id, r2.id])
    const s2 = await openPlugin(editor, bundle, { command: 'fit-to-tallest' })
    s2.close()
    expect(editor.state.doc.nodes[r1.id].height).toBe(66)
    expect(editor.state.doc.nodes[r2.id].height).toBe(66)
    const decoded = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)))
    expect(decoded.nodes[r1.id].height).toBe(66)
    expect(decoded.nodes[r2.id].height).toBe(66)
  })
})

describe('#4963 #4964 #4965 #4973 #4974 Prototyping runtime, layout, directions, logic & Smart Animate', () => {
  test('#4963 sticky auto-layout freezes sibling positions, while-hovering sets figmaHold, swap-overlay inherits trigger anchor, nested scroll-to offsets outer scroll', () => {
    const doc = blank('Proto 4963')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 300, 400)
    screen.layout = { ...defaultLayout(), mode: 'vertical', gap: 10 }
    screen.prototypeOverflow = 'vertical'
    const header = node('rectangle', 0, 0, 300, 40)
    writePrototypeScrollBehavior(doc, header, 'sticky')
    const content = node('rectangle', 0, 50, 300, 600)
    const trigger = node('rectangle', 20, 20, 80, 30)
    const ov1 = node('frame', 400, 0, 120, 80)
    const ov2 = node('frame', 560, 0, 140, 90)
    const swapBtn = node('rectangle', 0, 0, 40, 20)
    ov1.children = [swapBtn.id]
    screen.children = [header.id, content.id, trigger.id]
    doc.nodes = {
      [screen.id]: screen, [header.id]: header, [content.id]: content,
      [trigger.id]: trigger, [ov1.id]: ov1, [ov2.id]: ov2, [swapBtn.id]: swapBtn,
    }
    doc.pages[0].children = [screen.id, ov1.id, ov2.id]
    doc.prototype = {
      interactions: {
        [trigger.id]: [{
          trigger: 'while-hovering',
          actions: [{ kind: 'overlay', target: ov1.id, overlayPosition: { origin: 'manual', padding: 0, background: false, x: 12, y: 8 } }],
        }],
        [swapBtn.id]: [{
          trigger: 'click',
          actions: [{ kind: 'swap-overlay', target: ov2.id }],
        }],
      },
    }

    const split = prototypeStickySplit(doc, doc, screen.id)
    expect(split).not.toBeNull()
    expect(split!.main.nodes[screen.id].layout).toBeUndefined()

    let st = initialPrototype(doc, screen.id)
    st = prototypeEvent(doc, st, trigger.id, 'while-hovering')
    expect(st.overlays).toEqual([ov1.id])
    expect(st.overlayPositions?.[0]?.figmaHold).toBe('while-hovering')
    expect(st.overlayPositions?.[0]?.triggerId).toBe(trigger.id)

    // Swapping overlay inherits triggerId / triggerAnchor from the replaced overlay.
    const swapped = prototypeEvent(doc, st, swapBtn.id, 'click')
    expect(swapped.overlays).toEqual([ov2.id])
    expect(swapped.overlayPositions?.[0]?.triggerId).toBe(trigger.id)

    // Ending hover closes the figmaHold overlay.
    const ended = endPrototypeMaintainedTrigger(doc, st, trigger.id, 'while-hovering')
    expect(ended.overlays).toEqual([])

    // Nested scroll-to accounts for inner scroll shift.
    const outer = node('frame', 0, 0, 300, 300)
    outer.prototypeOverflow = 'vertical'
    const inner = node('frame', 0, 100, 300, 150)
    inner.prototypeOverflow = 'vertical'
    const deep = node('rectangle', 0, 260, 100, 40)
    inner.children = [deep.id]
    outer.children = [inner.id]
    const ndoc = blank('Nested Scroll')
    ndoc.nodes = { [outer.id]: outer, [inner.id]: inner, [deep.id]: deep }
    ndoc.pages[0].children = [outer.id]
    const nested = nestedPrototypeView(ndoc, outer.id, {}, true)
    const plan = planNestedScrollTo(ndoc, ndoc.pages[0].id, nested.ranges, deep.id)
    expect(plan.moves.has(inner.id)).toBe(true)
    expect(plan.shiftY).toBeGreaterThan(0)
  })

  test('#4964 #4965 animation pruning on navigation, color==string comparison, and variable mode rename remap', () => {
    const doc = blank('Proto 4964 4965')
    doc.schemaVersion = 39
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.variables.vColor = { name: 'Accent', collection: 'c1', kind: 'color', values: { Light: '#ff0000', Dark: '#00ff00' } }

    const s1 = node('frame', 0, 0, 200, 200)
    const s2 = node('frame', 300, 0, 200, 200)
    const btn = node('rectangle', 10, 10, 40, 20)
    s1.children = [btn.id]
    doc.nodes = { [s1.id]: s1, [s2.id]: s2, [btn.id]: btn }
    doc.pages[0].children = [s1.id, s2.id]
    doc.animations = [{
      id: 'clip1', name: 'Slide', pageId: doc.pages[0].id, durationMs: 400, delayMs: 0, repeat: 'once',
      tracks: [{
        nodeId: btn.id,
        rotationTurns: 0,
        keyframes: [
          { timeMs: 0, easing: { kind: 'linear' }, value: { kind: btn.kind, transform: [...btn.transform], width: btn.width, height: btn.height, radii: [...btn.radii], smoothing: 0, fills: btn.fills, strokes: btn.strokes, effects: btn.effects, opacity: 0 } },
          { timeMs: 400, easing: { kind: 'linear' }, value: { kind: btn.kind, transform: [...btn.transform], width: btn.width, height: btn.height, radii: [...btn.radii], smoothing: 0, fills: btn.fills, strokes: btn.strokes, effects: btn.effects, opacity: 1 } },
        ],
      }],
    }]
    doc.prototype = {
      interactions: {
        [btn.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'set-variable', targetVariableSetId: 'c1', targetVariableModeId: 'Dark' },
            { kind: 'navigate', target: s2.id },
          ],
        }],
      },
    }

    // Color variable == string literal works in prototype logic typecheck & evaluation.
    const eqExpr = { kind: 'binary' as const, op: 'eq' as const, left: { kind: 'variable' as const, id: 'vColor' }, right: { kind: 'literal' as const, value: '#ff0000' } }
    expect(expressionType(eqExpr, doc)).toBe('boolean')
    expect(evaluate(eqExpr, id => (id === 'vColor' ? '#ff0000' : ''), { steps: 0 })).toBe(true)

    // Renaming mode 'Dark' -> 'Night' updates targetVariableModeId in prototype interactions.
    renameVariableMode(doc, 'c1', 'Dark', 'Night')
    expect(doc.prototype!.interactions[btn.id][0].actions[0].targetVariableModeId).toBe('Night')

    // Deleting an animation clip prunes referencing play-animation actions from prototype.
    doc.prototype!.interactions[btn.id][0].actions.push({ kind: 'play-animation', clipId: 'clip1' })
    const afterDoc = structuredClone(doc)
    afterDoc.animations = []
    prunePrototypeReferences(doc, afterDoc)
    expect(afterDoc.prototype?.interactions[btn.id][0].actions.some(a => a.kind === 'play-animation')).toBe(false)
  })

  test('#4973 rotated hotspot matrix, horizontal carousel passes vertical wheel through, and hover style stays transparent', () => {
    const doc = blank('Proto 4973')
    const screen = node('frame', 0, 0, 300, 400)
    screen.prototypeOverflow = 'vertical'
    const carousel = node('frame', 0, 40, 300, 120)
    carousel.prototypeOverflow = 'horizontal'
    const wide = node('rectangle', 0, 0, 700, 120)
    carousel.children = [wide.id]
    const rotated = node('rectangle', 100, 200, 80, 30)
    rotated.transform = [0, 1, -1, 0, 130, 200]
    screen.children = [carousel.id, rotated.id]
    doc.nodes = { [screen.id]: screen, [carousel.id]: carousel, [wide.id]: wide, [rotated.id]: rotated }
    doc.pages[0].children = [screen.id]

    const entries = scene(doc, doc.pages[0].id)
    const rotEntry = entries.find(e => e.id === rotated.id)!
    const style = prototypeHotspotStyle(rotated, rotEntry, { x: 0, y: 0, width: 300, height: 400 }, 1)
    expect(String(style.transform)).toContain('matrix(')

    const nested = nestedPrototypeView(doc, screen.id, {}, true)
    // Pure vertical wheel over horizontal-only carousel must pass through (undefined).
    expect(nestedPrototypeScroll(nested, entries, { x: 100, y: 80 }, { x: 0, y: 120 }, {})).toBeUndefined()
    // Horizontal delta drives the carousel.
    expect(nestedPrototypeScroll(nested, entries, { x: 100, y: 80 }, { x: 80, y: 0 }, {})).toEqual({ id: carousel.id, x: 80, y: 0 })

    const css = readFileSync(resolve(__dirname, './styles.css'), 'utf8')
    expect(css).toMatch(/\.prototype-hotspot:hover[\s\S]{0,120}background:\s*transparent/)
  })

  test('#4974 overlay/drag/fig directions align, Smart Animate interpolates root frame fills & radii, set-visibility writes instance override, Back keeps variable timing, variable width clamp avoids invalid scene node', () => {
    // 1. Overlay & drag directions match main-screen move-in-left / push-left.
    const offsets = { left: -120, right: 120, top: -80, bottom: 80 }
    const moveLeft = overlayMotionFrames({ style: 'move-in-left', offsets, samples: 2 })
    expect(moveLeft[0].transform).toBe('translate(120px, 0px)')
    const pushLeft = overlayMotionFrames({ style: 'push-left', offsets, samples: 2 })
    expect(pushLeft[0].transform).toBe('translate(120px, 0px)')
    expect(resolveDragScrubAxis('push-left')).toEqual({ axis: 'x', sign: -1 })
    expect(resolveDragScrubAxis('move-in-left')).toEqual({ axis: 'x', sign: -1 })

    // .fig import direction & media trigger mapping.
    const figDoc = blank('Fig Dir')
    const f1 = node('frame', 0, 0, 100, 100)
    const f2 = node('frame', 200, 0, 100, 100)
    figDoc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    figDoc.pages[0].children = [f1.id, f2.id]
    assembleFigPrototype(
      figDoc,
      new Map([['1:1', {
        prototypeInteractions: [{
          event: { interactionType: 'ON_MEDIA_HIT' },
          actions: [{ connectionType: 'INTERNAL_NODE', navigationType: 'NAVIGATE', transitionNodeID: { sessionID: 1, localID: 2 }, transitionType: 'PUSH_FROM_LEFT', transitionDuration: 0.3 }],
        }],
      }]]),
      new Map([['1:1', f1.id], ['1:2', f2.id]]),
    )
    expect(figDoc.prototype?.interactions[f1.id]?.[0].trigger).toBe('on-media-hit')
    expect(figDoc.prototype?.interactions[f1.id]?.[0].actions[0].transitionStyle).toBe('push-right')

    // 2. Smart Animate interpolates root frame fills & radii.
    const saDoc = blank('Root Smart Animate')
    const a = node('frame', 0, 0, 200, 200)
    a.fills = [paint('#ffffff')]
    a.radii = [0, 0, 0, 0]
    const b = node('frame', 300, 0, 200, 200)
    b.fills = [paint('#000000')]
    b.radii = [32, 32, 32, 32]
    saDoc.nodes = { [a.id]: a, [b.id]: b }
    saDoc.pages[0].children = [a.id, b.id]
    const mid = JSON.parse(animation_plan_sample_json(JSON.stringify(saDoc), a.id, b.id, 0.25)) as DesignDocument
    const rootMid = mid.nodes[b.id]
    expect(rootMid.radii[0]).toBeCloseTo(8, 1)
    expect(rootMid.fills[0].color.toLowerCase()).not.toBe('#000000')
    expect(rootMid.fills[0].color.toLowerCase()).not.toBe('#ffffff')

    // 3. Set Visibility writes instance overrides & Back preserves variable duration/easing.
    const instDoc = blank('Proto Inst + Back')
    instDoc.schemaVersion = 39
    instDoc.designSystem = emptySystem()
    instDoc.designSystem.collections.c1 = { name: 'Motion', modes: ['Default'], defaultMode: 'Default' }
    instDoc.designSystem.variables.vDur = { name: 'Dur', collection: 'c1', kind: 'timing', values: { Default: 850 } }
    instDoc.designSystem.variables.vEase = { name: 'Ease', collection: 'c1', kind: 'easing', values: { Default: 'ease-in' } }
    instDoc.designSystem.variables.vWidth = { name: 'W', collection: 'c1', kind: 'number', values: { Default: 0 } }
    const comp = node('frame', 0, 0, 100, 50)
    comp.component = { variants: {}, properties: {} }
    const badge = node('rectangle', 5, 5, 20, 20)
    badge.visible = false
    comp.children = [badge.id]
    const screen1 = node('frame', 0, 100, 200, 200)
    const screen2 = node('frame', 300, 100, 200, 200)
    const bar = node('rectangle', 10, 10, 80, 10)
    bar.bindings = { width: 'vWidth' }
    screen2.children = [bar.id]
    instDoc.nodes = { [comp.id]: comp, [badge.id]: badge, [screen1.id]: screen1, [screen2.id]: screen2, [bar.id]: bar }
    instDoc.pages[0].children = [comp.id, screen1.id, screen2.id]
    stampKeys(instDoc, comp.id)
    const instId = insertInstance(instDoc, comp.id, instDoc.pages[0].id, { x: 10, y: 110 })
    instDoc.nodes[screen1.id].children.push(instId)
    instDoc.pages[0].children = instDoc.pages[0].children.filter(id => id !== instId)
    const preResolved = kernelLayout(instDoc)
    const instBadgeId = preResolved.nodes[instId].children[0]
    expect(instBadgeId).toBeDefined()
    preResolved.prototype = {
      interactions: {
        [screen1.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'set-visibility', target: instBadgeId, value: true },
            { kind: 'navigate', target: screen2.id, durationMs: 200, easingCurve: 'linear' },
          ],
        }],
        [screen2.id]: [{
          trigger: 'click',
          actions: [{ kind: 'back', transitionDurationVar: 'vDur', transitionEasingVar: 'vEase' }],
        }],
      },
    }
    let st = initialPrototype(preResolved, screen1.id)
    st = prototypeEvent(preResolved, st, screen1.id, 'click')
    const resolvedDoc = prototypeDocument(preResolved, st)
    expect(resolvedDoc.nodes[instBadgeId].visible).toBe(true)
    const backState = prototypeEvent(preResolved, st, screen2.id, 'click')
    expect(backState.transitionMs).toBe(850)
    expect(backState.transitionEasing).toBe('ease-in')

    // 4. WASM resolve_components clamps zero width from variable writeback instead of failing validation.
    const core = new VectorEngine()
    try {
      expect(() => core.load_document(JSON.stringify(resolvedDoc))).not.toThrow()
    } finally {
      core.free()
    }
  })
})

describe('#4966 #4971 #4967 #4969 Duplication, clipboard, Paste to Replace & text auto-width resize', () => {
  test('#4966 #4971 progressive resize repeat via duplicate + Sketch offset yields to repeat', () => {
    const doc = blank('Dup Repeat')
    const r = node('rectangle', 0, 0, 60, 40)
    doc.nodes = { [r.id]: r }
    doc.pages[0].children = [r.id]
    const editor = new Editor(doc)
    editors.push(editor)
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([r.id])
    editor.duplicate()
    const copy1 = editor.state.selection[0]
    // Resize copy1 from 60 -> 90 (1.5x) and move +100 right.
    editor.update([copy1], { width: 90, transform: [1, 0, 0, 1, 100, 0] }, '缩放')
    editor.duplicate()
    const copy2 = editor.state.selection[0]
    expect(editor.state.doc.nodes[copy2].width).toBeCloseTo(135, 1)
    expect(editor.state.doc.nodes[copy2].transform[4]).toBeCloseTo(200, 1)
  })

  test('#4966 copyProperties/pasteProperties handles arc ellipses and tapered open vectors safely', () => {
    const doc = blank('Props')
    doc.schemaVersion = 39
    const arc = node('ellipse', 0, 0, 80, 80)
    arc.arc = { startAngle: 0, sweepAngle: Math.PI, innerRadius: 0.4 }
    const plain = node('ellipse', 100, 0, 80, 80)
    plain.radii = [12, 12, 12, 12]
    const openVec = node('vector', 0, 100, 100, 10)
    openVec.network = {
      vertices: [{ id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 100, y: 0 }],
      edges: [{ id: 'e1', from: 'v1', to: 'v2' }],
      fillRule: 'evenodd',
    }
    openVec.strokes = [{ ...stroke('#000000', 4), widthProfile: [{ position: 0, left: 0.5, right: 0.5 }, { position: 1, left: 3, right: 3 }] }]
    const closedRect = node('rectangle', 100, 100, 80, 80)
    const textTarget = node('text', 200, 100, 80, 24)
    textTarget.text = 'Label'
    doc.nodes = { [arc.id]: arc, [plain.id]: plain, [openVec.id]: openVec, [closedRect.id]: closedRect, [textTarget.id]: textTarget }
    doc.pages[0].children = [arc.id, plain.id, openVec.id, closedRect.id, textTarget.id]

    // Copying an arc ellipse & plain ellipse validates cleanly without cornerRadius error.
    const arcPacket = readProperties(copyProperties(doc, arc.id))
    expect(arcPacket.node.arc?.innerRadius).toBeCloseTo(0.4, 3)
    const plainPacket = readProperties(copyProperties(doc, plain.id))
    expect(plainPacket.node.cornerRadius).toBeUndefined()

    // Pasting tapered open vector syncs seam on closed rect and strips widthProfile on text.
    const taperPacket = readProperties(copyProperties(doc, openVec.id))
    pasteProperties(doc, [closedRect.id, textTarget.id], taperPacket)
    const rectProfile = doc.nodes[closedRect.id].strokes[0]?.widthProfile
    expect(rectProfile && rectProfile[0].left).toBeCloseTo(rectProfile![rectProfile!.length - 1].left, 4)
    expect(doc.nodes[textTarget.id].strokes[0]?.widthProfile).toBeUndefined()
  })

  test('#4967 #4969 vertical resize of auto-width text converts hug -> fixed with wrap=true', () => {
    const t = node('text', 0, 0, 120, 24)
    t.text = 'Hello world'
    t.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    t.textStyle = { ...defaultTextStyle(), wrap: false }
    const patch = resizedNode(t, [1, 0, 0, 2, 0, 0], ['height'])
    expect(patch.sizing).toMatchObject({ width: 'fixed', height: 'fixed' })
    expect(patch.textStyle?.wrap).toBe(true)
  })
})

describe('#4968 #4972 Masks, nested component resets, and vector tools/handles', () => {
  test('#4968 marquee ignores masked-out child region and respects maskChain break', () => {
    const doc = blank('Mask Marquee')
    const group = node('group', 0, 0, 200, 100)
    const mask = node('rectangle', 0, 0, 50, 100)
    mask.mask = true
    mask.maskType = 'outline'
    const clipped = node('rectangle', 0, 0, 200, 100)
    const unmasked = node('rectangle', 120, 0, 60, 100)
    unmasked.maskChain = 'break'
    group.children = [mask.id, clipped.id, unmasked.id]
    doc.nodes = { [group.id]: group, [mask.id]: mask, [clipped.id]: clipped, [unmasked.id]: unmasked }
    doc.pages[0].children = [group.id]
    const entries = scene(doc, doc.pages[0].id)
    // Drag only in the masked-out zone (x: 70..100) — clipped should NOT be selected.
    const hits = canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, { x: 70, y: 10, width: 30, height: 30 }, {
      deep: true, contained: false, additive: false, toggle: false, sketch: false,
    })
    expect(hits).not.toContain(clipped.id)
    // Drag in the unmasked zone (x: 130..160) — unmasked IS selected.
    const hits2 = canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, { x: 130, y: 10, width: 30, height: 30 }, {
      deep: true, contained: false, additive: false, toggle: false, sketch: false,
    })
    expect(hits2).toContain(unmasked.id)
  })

  test('#4968 resetInstance clears nested instance propertyValues targeting the reset subpath', () => {
    const doc = blank('Nested Reset')
    const innerComp = node('frame', 0, 0, 60, 30)
    const innerText = node('text', 0, 0, 60, 30)
    innerText.text = 'Default'
    innerComp.children = [innerText.id]
    doc.nodes[innerComp.id] = innerComp
    doc.nodes[innerText.id] = innerText
    doc.pages[0].children = [innerComp.id]
    stampKeys(doc, innerComp.id)
    innerComp.component = { variants: {}, properties: { label: { name: 'Label', kind: 'text', targetKey: innerText.componentKey!, defaultValue: 'Default' } } }

    const outerComp = node('frame', 200, 0, 120, 60)
    outerComp.component = { variants: {}, properties: {} }
    doc.nodes[outerComp.id] = outerComp
    doc.pages[0].children.push(outerComp.id)
    const nestedInOuter = insertInstance(doc, innerComp.id, doc.pages[0].id, { x: 10, y: 10 })
    outerComp.children = [nestedInOuter]
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== nestedInOuter)
    stampKeys(doc, outerComp.id)
    const nestedKey = doc.nodes[nestedInOuter].componentKey!

    const outerInst = insertInstance(doc, outerComp.id, doc.pages[0].id, { x: 400, y: 0 })
    doc.nodes[outerInst].instance!.overrides = { [nestedKey]: { propertyValues: { label: 'Custom' } } }
    const remapped = remapInstance(doc, doc.nodes[outerInst].instance!, outerComp.id)
    expect((remapped.overrides?.[nestedKey]?.propertyValues as Record<string, unknown> | undefined)?.label).toBe('Custom')
    const resolvedOuter = kernelLayout(doc)
    const nestedChildId = resolvedOuter.nodes[outerInst].children[0]
    resetInstance(resolvedOuter, nestedChildId)
    expect(resolvedOuter.nodes[outerInst].instance?.overrides?.[nestedKey]?.propertyValues).toBeUndefined()
  })

  test('#4972 ellipse bend smoothness, double-crossing fill, arc 15deg Shift snap, smooth corner drag, and pen Alt-close', () => {
    // 1. Ellipse editableNetwork carries curveModes='mirrored' and WASM bend keeps smooth handles.
    const ell = node('ellipse', 0, 0, 100, 100)
    const net = editableNetwork(ell)
    expect(net.curveModes?.[net.vertices[0].id]).toBe('mirrored')
    const bent = JSON.parse(vector_tool_json(JSON.stringify({
      action: 'bend',
      network: net,
      edgeId: net.edges[0].id,
      t: 0.5,
      point: { x: 110, y: 20 },
    })))
    expect((bent.network ?? bent).edges[0].c1).toBeDefined()

    // 2. Double-crossing self-intersection split & fill region.
    const crossed = {
      vertices: [
        { id: 'v0', x: 0, y: 50 },
        { id: 'v1', x: 100, y: 50 },
        { id: 'v2', x: 20, y: 0 },
        { id: 'v3', x: 80, y: 0 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v2', to: 'v3', c1: { x: 20, y: 120 }, c2: { x: 80, y: 120 } },
      ],
    }
    const filled = JSON.parse(vector_fill_region_json(JSON.stringify(crossed), 50, 65, false))
    expect(filled.filledFaces?.length ?? 0).toBe(1)

    // 3. Ellipse arc Shift snap snaps to absolute 15deg multiples.
    const arcState = beginArcDrag({ startAngle: 0.1, sweepAngle: Math.PI / 2, innerRadius: 0 }, 100, 100, { x: 100, y: 50 })
    const snapped = dragEllipseArc(arcState, 100, 100, { x: 85, y: 78 }, 'arcStart', true)
    const deg = (snapped.arc.startAngle * 180) / Math.PI
    expect(Math.abs(deg / 15 - Math.round(deg / 15))).toBeLessThan(1e-4)

    // 4. Corner drag smooth across 45deg & zero shrunk-pill deadzone.
    const rDiagA = cornerRadiiAfterDrag(100, 100, [0, 0, 0, 0], 0, { x: 20, y: 19 }, false)[0]
    const rDiagB = cornerRadiiAfterDrag(100, 100, [0, 0, 0, 0], 0, { x: 19, y: 20 }, false)[0]
    expect(Math.abs(rDiagA - rDiagB)).toBeLessThan(0.01)
    const shrunk = cornerRadiiAfterDrag(100, 40, [60, 60, 60, 60], 0, { x: -4, y: 0 }, false)[0]
    expect(shrunk).toBeLessThan(20)

    // 5. Pen closing start vertex with Alt bends only incoming c2, not outgoing c1.
    const draft: PenDraft = {
      network: {
        vertices: [
          { id: 'v0', x: 0, y: 0 },
          { id: 'v1', x: 100, y: 0 },
          { id: 'v2', x: 100, y: 100 },
        ],
        edges: [
          { id: 'e0', from: 'v0', to: 'v1', c1: { x: 30, y: -20 } },
          { id: 'e1', from: 'v1', to: 'v2' },
          { id: 'e2', from: 'v2', to: 'v0' },
        ],
        fillRule: 'evenodd',
      },
      last: 'v0',
      first: 'v0',
      closed: true,
    }
    const moved = penHandleMove(draft, 'v0', { x: 0, y: 0 }, { x: 10, y: 30 }, true, false, 2)
    expect(moved.network.edges[0].c1).toEqual({ x: 30, y: -20 })
    expect(moved.network.edges[2].c2).toBeDefined()
  })
})

describe('#4970 #4981 #4982 #4983 #4984 CSS, layers, pages, shortcuts & find/replace', () => {
  test('#4970 #4981 styles hide variable button label cleanly and prevent text selection on layer rows', () => {
    const css = readFileSync(resolve(__dirname, './styles.css'), 'utf8')
    expect(css).toMatch(/\.property-variable-field\s*>\s*button\[aria-expanded\][\s\S]{0,300}font-size:\s*0\s*!important/)
    expect(css).toMatch(/\.layer-row[\s\S]{0,200}user-select:\s*none/)
  })

  test('#4982 cross-flow layer ordering, atomic multi-page duplicate/delete, edge auto-scroll, and mask drop to page root', () => {
    const doc = blank('Layers 4982')
    const rA = node('rectangle', 0, 0, 40, 40); rA.name = 'A'
    const rB = node('rectangle', 0, 50, 40, 40); rB.name = 'B'
    const al = node('frame', 200, 0, 120, 200)
    al.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
    // On page (free container), last child is visually on top: [rB, rA] means rA is above rB.
    doc.nodes = { [rA.id]: rA, [rB.id]: rB, [al.id]: al }
    doc.pages[0].children = [rB.id, rA.id, al.id]
    const ordered = orderedLayerRootsForTarget(doc, doc.pages[0].id, [rA.id, rB.id], al.id, true)
    expect(ordered).toEqual([rA.id, rB.id])

    // Atomic multi-page duplicate & remove in a single undo step.
    const editor = new Editor(doc)
    editors.push(editor)
    editor.addPage()
    editor.addPage()
    const pIds = editor.state.doc.pages.slice(0, 2).map(p => p.id)
    expect(duplicatePagesAtomic(editor, pIds, 'figma')).toBe(true)
    expect(editor.state.doc.pages).toHaveLength(5)
    editor.undo()
    expect(editor.state.doc.pages).toHaveLength(3)

    expect(removePagesAtomic(editor, pIds)).toBe(true)
    expect(editor.state.doc.pages).toHaveLength(1)
    editor.undo()
    expect(editor.state.doc.pages).toHaveLength(3)

    // Edge auto-scroll near edges.
    expect(edgeAutoScrollDelta({ x: 5, y: 100 }, { width: 400, height: 300 })?.x).toBeGreaterThan(0)
    expect(edgeAutoScrollDelta({ x: 395, y: 100 }, { width: 400, height: 300 })?.x).toBeLessThan(0)
    expect(edgeAutoScrollDelta({ x: 200, y: 150 }, { width: 400, height: 300 })).toBeNull()

    // Dragging a mask out of a frame onto page root clears its mask flags.
    const mDoc = blank('Mask Root')
    const frm = node('frame', 0, 0, 100, 100)
    const m = node('rectangle', 0, 0, 50, 50)
    m.mask = true; m.maskType = 'alpha'; m.maskChain = 'start'
    frm.children = [m.id]
    mDoc.nodes = { [frm.id]: frm, [m.id]: m }
    mDoc.pages[0].children = [frm.id]
    const mEditor = new Editor(mDoc)
    editors.push(mEditor)
    mEditor.begin('移动')
    mEditor.previewMoveParent([m.id], { x: 250, y: 250 }, true)
    expect(mEditor.state.doc.nodes[m.id].mask).toBe(false)
    expect(mEditor.state.doc.nodes[m.id].maskType).toBeUndefined()
    expect(mEditor.state.doc.nodes[m.id].maskChain).toBeUndefined()
    mEditor.cancel()
  })

  test('#4983 opacity 00 preserves prior move undo, custom override clears stale physicalCode, native chords rejected as conflicts, filter details owns keyboard', () => {
    const doc = blank('Shortcuts 4983')
    const r = node('rectangle', 0, 0, 40, 40)
    doc.nodes = { [r.id]: r }
    doc.pages[0].children = [r.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([r.id])
    editor.update([r.id], { transform: [1, 0, 0, 1, 50, 0] }, '移动')
    // Press '0' (opacity 1 -> 1, no-op) then '0' (opacity -> 0): must NOT overwrite the move undo entry!
    applyOpacityDigit(editor, 0)
    applyOpacityDigit(editor, 0)
    expect(editor.state.doc.nodes[r.id].opacity).toBe(0)
    editor.undo()
    expect(editor.state.doc.nodes[r.id].opacity).toBe(1)
    expect(editor.state.doc.nodes[r.id].transform[4]).toBe(50)

    activeDom = installDom(['window', 'document', 'HTMLElement', 'Element', 'localStorage'], '<!doctype html><html><body><details open><div class="sketch-layer-filter-options"><input id="flt" /></div></details></body></html>')
    const ctx = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const }
    expect(shortcutConflictCommand('Mod+S', 'duplicate', ctx)).toBeDefined()
    expect(shortcutConflictCommand('Mod+W', 'duplicate', ctx)).toBeDefined()
    const applied = applyShortcutOverride('zoom-100', 'Mod+Alt+9', ctx)
    expect(applied.ok).toBe(true)
    const bound = shortcutBindings(ctx).find(b => b.command === 'zoom-100')
    expect(bound?.combo).toBe('Mod+Alt+9')
    expect(bound?.physicalCode).not.toBe('Digit0')

    const input = document.getElementById('flt')!
    expect(modalOwnsKeyboard(input)).toBe(true)
  })

  test('#4984 superstring find/replace advances offset, colorPlan checks textStyle ref, and polyphone pinyin matches both readings', () => {
    const doc = blank('Find 4984')
    const t = node('text', 0, 0, 200, 30)
    t.text = 'foo and foo'
    t.fills = [paint('#112233')]
    doc.nodes = { [t.id]: t }
    doc.pages[0].children = [t.id]
    const editor = new Editor(doc)
    editors.push(editor)

    const first = replaceLayerFindTextDetailed(editor, [{ id: t.id }], 'foo', 'foobar', false, false, 'one', 0)
    expect(first.changed).toBe(1)
    expect(editor.state.doc.nodes[t.id].text).toBe('foobar and foo')
    const second = replaceLayerFindTextDetailed(editor, [{ id: t.id }], 'foo', 'foobar', false, false, 'one', first.nextOffset)
    expect(second.changed).toBe(1)
    expect(editor.state.doc.nodes[t.id].text).toBe('foobar and foobar')

    const styledDoc = blank('Find Color Style')
    const styledText = node('text', 0, 0, 200, 30)
    styledText.text = 'Styled'
    styledText.textRuns = [{ start: 0, end: 6, color: '#112233' }]
    styledText.styleRefs = { textStyle: 'ts-1' }
    styledDoc.nodes = { [styledText.id]: styledText }
    styledDoc.pages[0].children = [styledText.id]
    const plan = colorPlan(styledDoc, {
      find: { color: '#112233', opacity: 1 },
      replace: { color: '#445566', opacity: 1 },
      allOpacities: false,
      preserveOpacity: true,
    })
    // Text run referencing shared textStyle must be skipped, not overwritten.
    expect(plan.changes.filter(c => c.path.startsWith('textRuns'))).toHaveLength(0)
    expect(plan.skipped).toBeGreaterThan(0)

    const variants = pinyinSearchVariants('重命名')
    const fulls = variants.map(v => v.full)
    expect(fulls).toContain('chongmingming')
    expect(fulls).toContain('zhongmingming')
  })
})

describe('#4985 #4986 #4987 #4988 Blur/material, SVG/text lists, export bounds & Sketch group export', () => {
  test('#4985 progressive blur stop normalization & large-sigma WASM render succeed cleanly', () => {
    const fx = effect('background-blur')
    setSketchBlurMode(fx, 'linear', 200, 200)
    changeBlurStopRadius(fx, 1, 640)
    expect(fx.radius).toBe(640)

    const doc = blank('Large Blur 4985')
    doc.schemaVersion = 39
    const bg = node('rectangle', 0, 0, 120, 120)
    bg.fills = [paint('#3366cc')]
    const glass = node('rectangle', 10, 10, 100, 100)
    glass.fills = [{ ...paint('#ffffff'), opacity: 0.25 }]
    glass.effects = [fx]
    doc.nodes = { [bg.id]: bg, [glass.id]: glass }
    doc.pages[0].children = [bg.id, glass.id]

    const core = new VectorEngine()
    try {
      core.load_document(JSON.stringify(doc))
      const rgba = core.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 120, height: 120, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
      }))
      expect(rgba.length).toBe(120 * 120 * 4)
      expect(rgba[(60 * 120 + 60) * 4 + 3]).toBeGreaterThan(0)
    } finally {
      core.free()
    }
  })

  test('#4986 WASM listMarkers exposed in TextLayout and SVG dual clip+mask, objectBoundingBox %, symbol use & elliptical rect rx/ry import', () => {
    const t = node('text', 0, 0, 200, 80)
    t.text = 'First item\nSecond item'
    t.textStyle = { ...defaultTextStyle(), list: 'ordered' }
    const layout = kernelTextLayout(t)
    expect(layout?.listMarkers?.length).toBe(2)
    expect(layout?.listMarkers?.[0].text).toContain('1')

    activeDom = installDom(['window', 'document', 'DOMParser', 'Element', 'HTMLElement'])
    const imported = importSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
      <defs>
        <clipPath id="c" clipPathUnits="objectBoundingBox"><rect x="10%" y="10%" width="80%" height="80%"/></clipPath>
        <mask id="m"><rect width="200" height="100" fill="#ffffff"/></mask>
        <symbol id="sym" viewBox="0 0 20 20"><rect width="20" height="20" fill="#00ff00"/></symbol>
      </defs>
      <rect width="100" height="60" rx="20" ry="8" fill="#ff0000" clip-path="url(#c)" mask="url(#m)"/>
      <use href="#sym"/>
    </svg>`)
    const vectors = Object.values(imported.document.nodes).filter(n => n.kind === 'vector')
    expect(vectors.length).toBeGreaterThan(0)
    const masks = Object.values(imported.document.nodes).filter(n => n.mask)
    expect(masks.length).toBeGreaterThanOrEqual(2)
  })

  test('#4987 export slice trim/background, negative flip viewport, outward stroke viewport, and non-outward effects margin', () => {
    const doc = blank('Export 4987')
    const slice = node('slice', 0, 0, 100, 100)
    doc.nodes[slice.id] = slice
    doc.pages[0].children = [slice.id]
    setSketchExportTrim(doc, slice, true)
    const target = sliceRegionTarget(doc, { x: 0, y: 0, width: 100, height: 100 }, { selectedSliceId: slice.id })
    expect(target.trimTransparentPixels).toBe(true)

    const flippedFrame = node('frame', 0, 0, 100, 80)
    expect(rotatedFrameViewport(flippedFrame, [-1, 0, 0, 1, 100, 0])).toBeDefined()

    const strokedFrame = node('frame', 0, 0, 100, 80)
    strokedFrame.clip = true
    strokedFrame.strokes = [{ ...stroke('#000000', 8), align: 'outside' }]
    doc.nodes[strokedFrame.id] = strokedFrame
    doc.pages[0].children = [strokedFrame.id]
    const entry = scene(doc, doc.pages[0].id).find(e => e.id === strokedFrame.id)!
    expect(selectionViewport(strokedFrame, entry)).toBeUndefined()

    // Background blur / inner shadow / glass / noise must not inflate exportBounds.
    const box = node('rectangle', 0, 0, 100, 100)
    box.effects = [
      { ...effect('background-blur'), radius: 40 },
      { ...effect('inner-shadow'), radius: 30, x: 10, y: 10 },
    ]
    const bDoc = blank('Margin 4987')
    bDoc.nodes[box.id] = box
    bDoc.pages[0].children = [box.id]
    const b = exportBounds(bDoc, bDoc.pages[0].id, 0)
    expect(b.width).toBeCloseTo(100, 1)
    expect(b.height).toBeCloseTo(100, 1)
  })

  test('#4988 Sketch export emits _class="group" for frames marked with sketchPluginOrdinaryGroup', () => {
    const doc = blank('Sketch Group 4988')
    const artboard = node('frame', 0, 0, 200, 200)
    const ordinaryGroup = node('frame', 10, 10, 80, 80)
    ordinaryGroup.name = 'OrdinaryGroup'
    ordinaryGroup.clip = false // Match the original Sketch ordinary-group creation path.
    setSketchNodeBinding(doc, ordinaryGroup, sketchOrdinaryGroupBinding, 'true')
    const child = node('rectangle', 0, 0, 40, 40)
    ordinaryGroup.children = [child.id]
    artboard.children = [ordinaryGroup.id]
    doc.nodes = { [artboard.id]: artboard, [ordinaryGroup.id]: ordinaryGroup, [child.id]: child }
    doc.pages[0].children = [artboard.id]

    const archive = unzipSync(export_sketch_json(JSON.stringify(doc)))
    const pageKey = Object.keys(archive).find(k => k.startsWith('pages/') && k.endsWith('.json'))!
    const pageJson = JSON.parse(new TextDecoder().decode(archive[pageKey]))
    const abLayers = pageJson.layers[0].layers as Array<{ name: string; _class: string }>
    const exportedGroup = abLayers.find(l => l.name === 'OrdinaryGroup')
    expect(exportedGroup?._class).toBe('group')

    ordinaryGroup.clip = true
    const clippedArchive = unzipSync(export_sketch_json(JSON.stringify(doc)))
    const clippedPage = JSON.parse(new TextDecoder().decode(clippedArchive[pageKey]))
    expect(clippedPage.layers[0].layers.find((layer: { name: string }) => layer.name === 'OrdinaryGroup')?._class).toBe('artboard')
  })
})
