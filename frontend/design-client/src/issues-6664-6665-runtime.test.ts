import { describe, expect, test } from 'vitest'
import { emptySystem, variableValue } from './design-system'
import { animation_plan_sample_json } from './generated/design-kernel/design_kernel'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { blank, node, paint, type DesignDocument } from './model'
import {
  effectivePrototypeInteractions,
  endPrototypeMaintainedTrigger,
  initialPrototype,
  prototypeDocument,
  prototypeEase,
  prototypeEvent,
} from './prototype'
import { buildChangeToBakeDocument, restoreChangeToBakeSyntheticNames } from './prototype-bake-document'
import { resolveSmartAnimateDragDelta } from './prototype-drag-scrub'
import { validateLogicActions } from './prototype-logic'
import { pruneDeletedPrototypeVariables } from './prototype-player-runtime'
import { computeDragScrubProgress, resolveDragScrubAxis } from './prototype-triggers'
import { setSketchNodeBinding } from './sketch-node-bindings'

describe('#6664 defect 1: On drag + Smart Animate resolves dragged layer displacement instead of frameDelta', () => {
  test('upward bottom drawer and leftward carousel drag naturally despite horizontal Frame1 -> Frame2 layout', () => {
    const doc = blank('Drag smart animate')
    doc.schemaVersion = 39
    const f1 = node('frame', 0, 0, 360, 640)
    f1.name = 'Frame1'
    const drawer1 = node('frame', 0, 400, 360, 240)
    drawer1.name = 'BottomDrawer'
    const card1 = node('rectangle', 40, 100, 260, 160)
    card1.name = 'CarouselCard'
    f1.children = [drawer1.id, card1.id]

    const f2 = node('frame', 500, 0, 360, 640)
    f2.name = 'Frame2'
    const drawer2 = node('frame', 0, 150, 360, 240)
    drawer2.name = 'BottomDrawer'
    const card2 = node('rectangle', -260, 100, 260, 160)
    card2.name = 'CarouselCard'
    f2.children = [drawer2.id, card2.id]

    for (const item of [f1, drawer1, card1, f2, drawer2, card2]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [drawer1.id]: [{ trigger: 'drag', actions: [{ kind: 'navigate', target: f2.id, durationMs: 300, transitionShouldSmartAnimate: true }] }],
        [card1.id]: [{ trigger: 'drag', actions: [{ kind: 'navigate', target: f2.id, durationMs: 300, transitionShouldSmartAnimate: true }] }],
      },
    }

    const start = initialPrototype(doc, f1.id)
    // Bottom drawer moves up (0, -250) even though frameDelta is [+500, 0].
    const drawerTarget = prototypeEvent(doc, start, drawer1.id, 'drag')
    expect(drawerTarget.transition?.frameDelta).toEqual([500, 0])
    const drawerDelta = resolveSmartAnimateDragDelta(doc, drawerTarget, drawer1.id)
    expect(drawerDelta).toEqual([0, -250])
    const drawerAxis = resolveDragScrubAxis(undefined, drawerDelta)
    expect(drawerAxis).toEqual({ axis: 'y', sign: -1 })
    expect(computeDragScrubProgress(0, -250, 250, drawerAxis.axis, drawerAxis.sign)).toBe(1)
    expect(computeDragScrubProgress(250, 0, 250, drawerAxis.axis, drawerAxis.sign)).toBe(0)

    // Carousel card moves left (-300, 0) even though frameDelta is [+500, 0].
    const cardTarget = prototypeEvent(doc, start, card1.id, 'drag')
    const cardDelta = resolveSmartAnimateDragDelta(doc, cardTarget, card1.id)
    expect(cardDelta).toEqual([-300, 0])
    const cardAxis = resolveDragScrubAxis(undefined, cardDelta)
    expect(cardAxis).toEqual({ axis: 'x', sign: -1 })
    expect(computeDragScrubProgress(-250, 0, 300, cardAxis.axis, cardAxis.sign)).toBeCloseTo(250 / 300, 5)
    expect(computeDragScrubProgress(250, 0, 300, cardAxis.axis, cardAxis.sign)).toBe(0)
  })

  test('interactive component change-to resolves horizontal thumb displacement even when variants are stacked vertically', () => {
    const doc = blank('Toggle switch drag')
    doc.schemaVersion = 39
    const set = node('section', 0, 400, 200, 240)
    set.name = 'SwitchSet'
    set.componentSet = true
    const off = node('frame', 20, 20, 140, 40)
    off.name = 'State=Off'
    off.component = { variants: { State: 'Off' }, properties: {} }
    const offThumb = node('ellipse', 4, 4, 32, 32)
    offThumb.name = 'Thumb'
    off.children = [offThumb.id]

    const on = node('frame', 20, 120, 140, 40)
    on.name = 'State=On'
    on.component = { variants: { State: 'On' }, properties: {} }
    const onThumb = node('ellipse', 104, 4, 32, 32)
    onThumb.name = 'Thumb'
    on.children = [onThumb.id]
    set.children = [off.id, on.id]

    const screen = node('frame', 0, 0, 360, 320)
    const toggle = node('frame', 40, 40, 140, 40)
    toggle.name = 'Toggle'
    toggle.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
    screen.children = [toggle.id]

    for (const item of [set, off, offThumb, on, onThumb, screen, toggle]) doc.nodes[item.id] = item
    doc.pages[0].children = [screen.id, set.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [off.id]: [{ trigger: 'drag', actions: [{ kind: 'change-to', target: on.id, durationMs: 250, transitionShouldSmartAnimate: true }] }],
      },
    }

    const start = initialPrototype(doc, screen.id)
    const targetState = prototypeEvent(doc, start, toggle.id, 'drag')
    expect(targetState.transition?.frameDelta).toEqual([0, 100])
    const delta = resolveSmartAnimateDragDelta(doc, targetState, toggle.id)
    expect(delta).toEqual([100, 0])
    const rotated = structuredClone(doc)
    rotated.nodes[toggle.id].transform = [0, 1.5, -1.5, 0, 180, 40]
    expect(resolveSmartAnimateDragDelta(rotated, targetState, toggle.id)).toEqual([0, 150])
    const axis = resolveDragScrubAxis(undefined, delta)
    expect(axis).toEqual({ axis: 'x', sign: 1 })
    expect(computeDragScrubProgress(100, 0, 100, axis.axis, axis.sign)).toBe(1)
    expect(computeDragScrubProgress(0, 100, 100, axis.axis, axis.sign)).toBe(0)
  })
})

describe('#6664 defect 2: change-to bake preserves unnamed static layers without flicker or retired duplicates', () => {
  test('unnamed static sibling stays matched at opacity 1 with no retired duplicate clone at t=0.5', () => {
    const makeDoc = (toggleX: number): DesignDocument => {
      const doc = blank('Bake unnamed static')
      const screen = node('frame', 0, 0, 360, 320)
      screen.id = 'screen'
      screen.name = 'Screen'
      const staticUnnamed = node('rectangle', 10, 10, 100, 40)
      staticUnnamed.id = 'static_unnamed'
      staticUnnamed.name = ''
      const toggle = node('rectangle', toggleX, 80, 40, 24)
      toggle.id = 'toggle_knob'
      toggle.name = 'Toggle'
      screen.children = [staticUnnamed.id, toggle.id]
      doc.nodes = { [screen.id]: screen, [staticUnnamed.id]: staticUnnamed, [toggle.id]: toggle }
      doc.pages[0].children = [screen.id]
      return doc
    }

    const beforeDoc = makeDoc(20)
    const settled = makeDoc(120)
    const built = buildChangeToBakeDocument(settled, beforeDoc, 'screen')
    expect(built).toBeDefined()
    expect(built?.syntheticNameIds).toContain('static_unnamed')

    const sampledRaw = parseDocumentJson(
      animation_plan_sample_json(serializeDocumentJson(built!.document), built!.fromRootId, 'screen', 0.5),
    ) as DesignDocument
    const sampled = restoreChangeToBakeSyntheticNames(sampledRaw, built?.syntheticNameIds)

    expect(sampled.nodes.screen.children).toEqual(['static_unnamed', 'toggle_knob'])
    expect(sampled.nodes.static_unnamed.opacity).toBe(1)
    expect(sampled.nodes.static_unnamed.name).toBe('')
    expect(sampled.nodes.toggle_knob.transform[4]).toBeCloseTo(70, 6)
  })
})

describe('#6664 defect 3: prototypeEase spring duration normalization and endpoint convergence', () => {
  test('slow and heavy custom springs converge smoothly to 1 without last-frame teleport', () => {
    const cases: Array<[string, 'slow-spring' | 'custom-spring', { mass: number; stiffness: number; damping: number } | undefined]> = [
      ['slow-spring', 'slow-spring', undefined],
      ['heavy-custom', 'custom-spring', { mass: 5, stiffness: 20, damping: 15 }],
      ['very-slow-custom', 'custom-spring', { mass: 10, stiffness: 10, damping: 20 }],
      ['overdamped-custom', 'custom-spring', { mass: 1, stiffness: 1, damping: 100 }],
    ]
    for (const [label, kind, params] of cases) {
      expect(prototypeEase(kind, 0, params), label).toBe(0)
      expect(prototypeEase(kind, 1, params), label).toBe(1)
      const nearEnd = prototypeEase(kind, 0.999, params)
      expect(Math.abs(1 - nearEnd), `${label} jump at t=0.999`).toBeLessThan(0.01)
    }

    // Duration parameter changes mid-curve sampling rather than being ignored.
    const shortMid = prototypeEase('custom-spring', 0.5, { mass: 1, stiffness: 100, damping: 15 }, 300)
    const longMid = prototypeEase('custom-spring', 0.5, { mass: 1, stiffness: 100, damping: 15 }, 1500)
    expect(shortMid).not.toBeCloseTo(longMid, 2)
  })
})

describe('#6665 defect 1: extended variable collections stay consistent across set-variable, expressions, conditions, and prototypeDocument', () => {
  test('set-variable updates active extended collection override and invalidates cleanly on mode switch', () => {
    const doc = blank('Extended collection runtime')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 320, 240)
    const triggerBtn = node('rectangle', 10, 10, 80, 32)
    const checkBtn = node('rectangle', 100, 10, 80, 32)
    const switchDefaultBtn = node('rectangle', 190, 10, 80, 32)
    const switchSaleBtn = node('rectangle', 190, 60, 80, 32)
    const readExprBtn = node('rectangle', 10, 60, 80, 32)
    screen.children = [triggerBtn.id, checkBtn.id, switchDefaultBtn.id, switchSaleBtn.id, readExprBtn.id]
    for (const item of [screen, triggerBtn, checkBtn, switchDefaultBtn, switchSaleBtn, readExprBtn]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screen.id]

    const sys = emptySystem()
    sys.collections.baseCol = { name: 'Base', modes: ['Default'], defaultMode: 'Default' }
    sys.collections.extCol = {
      name: 'Extended',
      modes: ['Default', 'Sale'],
      defaultMode: 'Default',
      extendsCollectionId: 'baseCol',
      overrides: { price: { Sale: 50 } },
    }
    sys.activeModes = { baseCol: 'Default', extCol: 'Sale' }
    sys.variables.price = { name: 'price', collection: 'baseCol', kind: 'number', values: { Default: 100 } }
    sys.variables.doubled = { name: 'doubled', collection: 'baseCol', kind: 'number', values: { Default: 0 } }
    sys.variables.matched = { name: 'matched', collection: 'baseCol', kind: 'boolean', values: { Default: false } }
    doc.designSystem = sys
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [triggerBtn.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'set-variable', target: 'price', value: 25 },
            {
              kind: 'set-variable',
              target: 'doubled',
              expression: { kind: 'binary', op: 'multiply', left: { kind: 'variable', id: 'price' }, right: { kind: 'literal', value: 2 } },
            },
          ],
        }],
        [checkBtn.id]: [{
          trigger: 'click',
          condition: { variable: 'price', equals: 25 },
          actions: [{ kind: 'set-variable', target: 'matched', value: true }],
        }],
        [switchDefaultBtn.id]: [{
          trigger: 'click',
          actions: [{ kind: 'set-variable', targetVariableSetId: 'extCol', targetVariableModeId: 'Default' }],
        }],
        [switchSaleBtn.id]: [{
          trigger: 'click',
          actions: [{ kind: 'set-variable', targetVariableSetId: 'extCol', targetVariableModeId: 'Sale' }],
        }],
        [readExprBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            target: 'doubled',
            expression: { kind: 'binary', op: 'multiply', left: { kind: 'variable', id: 'price' }, right: { kind: 'literal', value: 2 } },
          }],
        }],
      },
    }

    let state = initialPrototype(doc, screen.id)
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'price')).toBe(50)

    state = prototypeEvent(doc, state, triggerBtn.id, 'click')
    expect(state.values.price).toBe(25)
    expect(state.values.doubled).toBe(50)
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'price')).toBe(25)
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'doubled')).toBe(50)

    // Pruning against the live document must preserve extended-collection mode values.
    expect(pruneDeletedPrototypeVariables(state, doc).values.price).toBe(25)

    // Condition sees updated price = 25.
    state = prototypeEvent(doc, state, checkBtn.id, 'click')
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'matched')).toBe(true)

    // Switching extCol to Default invalidates Sale override for BOTH rendered doc and expressions.
    state = prototypeEvent(doc, state, switchDefaultBtn.id, 'click')
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'price')).toBe(100)
    state = prototypeEvent(doc, state, readExprBtn.id, 'click')
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'doubled')).toBe(200)

    // Switching extCol back to Sale restores the runtime Sale write (25).
    state = prototypeEvent(doc, state, switchSaleBtn.id, 'click')
    expect(variableValue(prototypeDocument(doc, state).designSystem!, 'price')).toBe(25)
  })
})

describe('#6665 defect 2: instance same-trigger interaction overrides master instead of double-firing', () => {
  test('instance click overrides master click while inheriting distinct master triggers', () => {
    const doc = blank('Instance override trigger')
    doc.schemaVersion = 39
    const set = node('section', 0, 500, 200, 100)
    set.componentSet = true
    const comp = node('frame', 0, 0, 80, 40)
    comp.component = { variants: { State: 'Default' }, properties: {} }
    const compHover = node('frame', 100, 0, 80, 40)
    compHover.component = { variants: { State: 'Hover' }, properties: {} }
    set.children = [comp.id, compHover.id]

    const f1 = node('frame', 0, 0, 300, 200)
    const fA = node('frame', 400, 0, 300, 200)
    const fB = node('frame', 800, 0, 300, 200)
    const inst = node('frame', 20, 20, 80, 40)
    inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
    f1.children = [inst.id]

    for (const item of [set, comp, compHover, f1, fA, fB, inst]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id, fA.id, fB.id, set.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [comp.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: fA.id }] },
          { trigger: 'while-hovering', actions: [{ kind: 'change-to', target: compHover.id }] },
        ],
        [inst.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: fB.id }] },
        ],
      },
    }

    const effective = effectivePrototypeInteractions(doc, inst.id)
    expect(effective.filter(item => item.trigger === 'click')).toHaveLength(1)
    expect(effective.find(item => item.trigger === 'click')?.actions[0]?.target).toBe(fB.id)
    expect(effective.some(item => item.trigger === 'while-hovering')).toBe(true)

    const clicked = prototypeEvent(doc, initialPrototype(doc, f1.id), inst.id, 'click')
    expect(clicked.current).toBe(fB.id)
    expect(clicked.history).toEqual([f1.id])

    const hovered = prototypeEvent(doc, initialPrototype(doc, f1.id), inst.id, 'while-hovering')
    expect(hovered.instanceStates?.[inst.id]).toBe(compHover.id)
  })
})

describe('#6665 defect 3: Reset video state and Reset component state semantics', () => {
  test('Reset video state restores authored autoplay, muted, and trimStart rather than stale runtime flags', () => {
    const doc = blank('Reset video state')
    doc.schemaVersion = 39
    const f1 = node('frame', 0, 0, 300, 200)
    const f2 = node('frame', 400, 0, 300, 200)
    const video = node('rectangle', 10, 10, 120, 80)
    video.fills = [{
      ...paint('#000000'),
      kind: 'image',
      video: 'data:video/mp4;base64,AAAA',
      videoSettings: { autoplay: true, muted: true, trimStart: 5 },
    }]
    const pauseUnmuteBtn = node('rectangle', 10, 100, 80, 30)
    const toF2Btn = node('rectangle', 100, 100, 80, 30)
    const resetBackBtn = node('rectangle', 10, 10, 80, 30)
    f1.children = [video.id, pauseUnmuteBtn.id, toF2Btn.id]
    f2.children = [resetBackBtn.id]
    for (const item of [f1, f2, video, pauseUnmuteBtn, toF2Btn, resetBackBtn]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [pauseUnmuteBtn.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'media', target: video.id, mediaAction: 'seek', mediaSkipToTime: 12 },
            { kind: 'media', target: video.id, mediaAction: 'pause' },
            { kind: 'media', target: video.id, mediaAction: 'unmute' },
          ],
        }],
        [toF2Btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }],
        [resetBackBtn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f1.id, transitionResetVideoPosition: true }] }],
      },
    }

    let state = initialPrototype(doc, f1.id)
    state = prototypeEvent(doc, state, pauseUnmuteBtn.id, 'click')
    expect(state.mediaRuntime?.[video.id]).toMatchObject({ playing: false, currentTime: 12, muted: false })
    state = prototypeEvent(doc, state, toF2Btn.id, 'click')
    state = prototypeEvent(doc, state, resetBackBtn.id, 'click')
    expect(state.mediaRuntime?.[video.id]).toMatchObject({ playing: true, currentTime: 5, muted: true })
  })

  test('Reset component state preserves video runtime, keeps Sketch Show-on-hover hidden, and works on change-to', () => {
    const doc = blank('Reset component state')
    doc.schemaVersion = 39

    const innerSet = node('section', 0, 600, 160, 80)
    innerSet.componentSet = true
    const innerOff = node('frame', 0, 0, 40, 20)
    innerOff.component = { variants: { State: 'Off' }, properties: {} }
    const innerOn = node('frame', 60, 0, 40, 20)
    innerOn.component = { variants: { State: 'On' }, properties: {} }
    innerSet.children = [innerOff.id, innerOn.id]

    const outerSet = node('section', 0, 720, 260, 100)
    outerSet.componentSet = true
    const outerA = node('frame', 0, 0, 100, 60)
    outerA.component = { variants: { Tab: 'A' }, properties: {} }
    const nestedInA = node('frame', 10, 10, 40, 20)
    nestedInA.name = 'InnerCheck'
    nestedInA.componentKey = 'inner_slot'
    nestedInA.instance = { componentId: innerOff.id, overrides: {}, propertyValues: {} }
    outerA.children = [nestedInA.id]

    const outerB = node('frame', 120, 0, 100, 60)
    outerB.component = { variants: { Tab: 'B' }, properties: {} }
    const nestedInB = node('frame', 10, 10, 40, 20)
    nestedInB.name = 'InnerCheck'
    nestedInB.componentKey = 'inner_slot'
    nestedInB.instance = { componentId: innerOff.id, overrides: {}, propertyValues: {} }
    outerB.children = [nestedInB.id]
    outerSet.children = [outerA.id, outerB.id]

    const f1 = node('frame', 0, 0, 320, 240)
    const f2 = node('frame', 400, 0, 320, 240)
    const video = node('rectangle', 10, 10, 100, 60)
    video.fills = [{ ...paint('#000000'), kind: 'image', video: 'data:video/mp4;base64,AAAA' }]
    const hoverTip = node('rectangle', 10, 80, 100, 30)
    setSketchNodeBinding(doc, hoverTip, 'sketchVisibility', JSON.stringify({ mode: 'show', trigger: 'hover' }))
    const outerInst = node('frame', 140, 10, 100, 60)
    outerInst.instance = { componentId: outerA.id, overrides: {}, propertyValues: {} }
    const nestedMat = node('frame', 10, 10, 40, 20)
    nestedMat.instance = { componentId: innerOff.id, overrides: {}, propertyValues: {} }
    nestedMat.instanceOrigin = { owner: outerInst.id, source: nestedInA.id, key: 'inner_slot' }
    outerInst.children = [nestedMat.id]
    f1.children = [video.id, hoverTip.id, outerInst.id]

    const navResetToF1 = node('rectangle', 10, 10, 80, 30)
    f2.children = [navResetToF1.id]

    for (const item of [innerSet, innerOff, innerOn, outerSet, outerA, nestedInA, outerB, nestedInB, f1, f2, video, hoverTip, outerInst, nestedMat, navResetToF1]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [f1.id, f2.id, innerSet.id, outerSet.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [hoverTip.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'set-visibility', target: hoverTip.id, value: 'show' }] }],
        [nestedMat.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: innerOn.id }] }],
        [outerInst.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: outerB.id, transitionResetInteractiveComponents: true }] }],
        [navResetToF1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f1.id, transitionResetInteractiveComponents: true }] }],
      },
    }

    // 1. Sketch mode: Show-on-hover starts hidden (false), remains hidden after Reset component state, and video 42s progress survives.
    let state = initialPrototype(doc, f2.id, undefined, true)
    expect(state.layerVisibility?.[hoverTip.id]).toBe(false)
    state.mediaRuntime = { [video.id]: { playing: true, currentTime: 42, muted: false, serial: 1, seekSerial: 1 } }
    state = prototypeEvent(doc, state, navResetToF1.id, 'click')
    expect(state.current).toBe(f1.id)
    expect(state.mediaRuntime?.[video.id]?.currentTime).toBe(42)
    expect(state.layerVisibility?.[hoverTip.id]).toBe(false)
    expect(prototypeDocument(doc, state).nodes[hoverTip.id].visible).toBe(false)

    // 2. change-to with transitionResetInteractiveComponents: true resets nested child instance state.
    state = prototypeEvent(doc, state, nestedMat.id, 'click')
    expect(state.instanceStates?.[`${outerInst.id}::inner_slot`]).toBe(innerOn.id)
    state = prototypeEvent(doc, state, outerInst.id, 'click')
    expect(state.instanceStates?.[outerInst.id]).toBe(outerB.id)
    expect(state.instanceStates?.[`${outerInst.id}::inner_slot`]).toBeUndefined()
  })
})

describe('#6665 defect 4: while-hovering / while-pressing reverses directional transitions and reverts swap-with', () => {
  test('while-hovering navigate(push-left) reverses to push-right and while-hovering swap-with reverts to origin frame', () => {
    const doc = blank('Maintained directional & swap-with')
    doc.schemaVersion = 39
    const f1 = node('frame', 0, 0, 320, 240)
    const f2 = node('frame', 400, 0, 320, 240)
    const navHotspot = node('rectangle', 10, 10, 80, 32)
    const swapHotspot = node('rectangle', 110, 10, 80, 32)
    f1.children = [navHotspot.id, swapHotspot.id]
    for (const item of [f1, f2, navHotspot, swapHotspot]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [navHotspot.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'push-left', durationMs: 250 }] }],
        [swapHotspot.id]: [{ trigger: 'while-hovering', actions: [{ kind: 'swap-with', target: f2.id, transitionStyle: 'slide-top', durationMs: 200 }] }],
      },
    }

    let state = initialPrototype(doc, f1.id)
    state = prototypeEvent(doc, state, navHotspot.id, 'while-hovering')
    expect(state.current).toBe(f2.id)
    expect(state.transitionStyle).toBe('push-left')
    state = endPrototypeMaintainedTrigger(doc, state, navHotspot.id, 'while-hovering')
    expect(state.current).toBe(f1.id)
    expect(state.transitionStyle).toBe('push-right')

    let swapState = initialPrototype(doc, f1.id)
    swapState = prototypeEvent(doc, swapState, swapHotspot.id, 'while-hovering')
    expect(swapState.current).toBe(f2.id)
    expect(swapState.history).toEqual([])
    swapState = endPrototypeMaintainedTrigger(doc, swapState, swapHotspot.id, 'while-hovering')
    expect(swapState.current).toBe(f1.id)
    expect(swapState.transitionStyle).toBe('slide-bottom')
    expect(swapState.history).toEqual([])
  })
})

describe('#6665 defect 5: 3-level nested interactive components and easing variable validation', () => {
  test('3-level nested interactive component preserves inner variant override after middle-layer swap regardless of key order', () => {
    const doc = blank('3-level nested interactive')
    doc.schemaVersion = 39
    const iSet = node('section', 0, 500, 120, 60)
    iSet.componentSet = true
    const iOff = node('frame', 0, 0, 24, 24)
    iOff.component = { variants: { Checked: 'False' }, properties: {} }
    const iOn = node('frame', 40, 0, 24, 24)
    iOn.component = { variants: { Checked: 'True' }, properties: {} }
    iSet.children = [iOff.id, iOn.id]

    const mSet = node('section', 0, 600, 220, 80)
    mSet.componentSet = true
    const m1 = node('frame', 0, 0, 80, 60)
    m1.component = { variants: { Kind: 'M1' }, properties: {} }
    const m2 = node('frame', 100, 0, 80, 60)
    m2.component = { variants: { Kind: 'M2' }, properties: {} }
    const cbInM2 = node('frame', 8, 8, 24, 24)
    cbInM2.componentKey = 'cbInM2'
    cbInM2.instance = { componentId: iOff.id, overrides: {}, propertyValues: {} }
    m2.children = [cbInM2.id]
    mSet.children = [m1.id, m2.id]

    const dialogComp = node('frame', 0, 720, 200, 160)
    dialogComp.component = { variants: {}, properties: {} }
    const cardSlot = node('frame', 10, 10, 80, 60)
    cardSlot.componentKey = 'cardSlot'
    cardSlot.instance = { componentId: m1.id, overrides: {}, propertyValues: {} }
    dialogComp.children = [cardSlot.id]

    const screen = node('frame', 0, 0, 320, 240)
    const dialogInst = node('frame', 20, 20, 200, 160)
    dialogInst.instance = { componentId: dialogComp.id, overrides: {}, propertyValues: {} }
    screen.children = [dialogInst.id]

    for (const item of [iSet, iOff, iOn, mSet, m1, m2, cbInM2, dialogComp, cardSlot, screen, dialogInst]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screen.id, dialogComp.id, mSet.id, iSet.id]

    // Even when deeper key appears before shallower key in instanceStates, both overrides materialize.
    const state = initialPrototype(doc, screen.id)
    state.instanceStates = {
      [`${dialogInst.id}::cardSlot/cbInM2`]: iOn.id,
      [`${dialogInst.id}::cardSlot`]: m2.id,
    }
    const materialized = prototypeDocument(doc, state)
    expect(materialized.nodes[dialogInst.id].instance?.overrides.cardSlot?.swapComponent).toBe(m2.id)
    expect(materialized.nodes[dialogInst.id].instance?.overrides['cardSlot/cbInM2']?.swapComponent).toBe(iOn.id)
  })

  test('set-variable accepts gentle-spring and custom-spring for easing variables', () => {
    const doc = blank('Easing variable')
    doc.schemaVersion = 39
    const f = node('frame', 0, 0, 200, 200)
    doc.nodes[f.id] = f
    doc.pages[0].children = [f.id]
    const sys = emptySystem()
    sys.collections.motion = { name: 'Motion', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.motion = 'Default'
    sys.variables.curve = { name: 'curve', collection: 'motion', kind: 'easing', values: { Default: 'linear' } }
    doc.designSystem = sys
    doc.prototype = {
      startNode: f.id,
      interactions: {
        [f.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'set-variable', target: 'curve', value: 'gentle-spring' },
            { kind: 'set-variable', target: 'curve', value: 'custom-spring' },
          ],
        }],
      },
    }

    expect(() => validateLogicActions(doc, doc.prototype!.interactions[f.id][0].actions)).not.toThrow()
    const next = prototypeEvent(doc, initialPrototype(doc, f.id), f.id, 'click')
    expect(next.values.curve).toBe('custom-spring')
    expect(variableValue(prototypeDocument(doc, next).designSystem!, 'curve')).toBe('custom-spring')
  })
})
