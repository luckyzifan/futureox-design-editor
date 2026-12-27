// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { export_fig_json, validate_document_json } from './generated/design-kernel/design_kernel'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { Editor } from './engine'
import { insertInstance, stampKeys } from './components'
import { interfacePreference } from './interface-preference'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { PrototypePlayer } from './PrototypePlayer'
import {
  effectivePrototypeInteractions,
  initialPrototype,
  prototypeDocument,
  prototypeEvent,
  prototypeInteractionsForDetach,
  removePrototypeCanvasAction,
  type Interaction,
} from './prototype'
import {
  readPrototypeExtendedKey,
  writePrototypeInteractionKey,
} from './prototype-key-bindings'
import { propagateCrossFrameInstanceStates } from './prototype-state-sync'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { ensureKernelLayoutEngine } from './kernel/picking'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

let root: Root | undefined
let host: HTMLDivElement
const editors: Editor[] = []

function frame(name: string, x: number, y: number, width: number, height: number) {
  const item = node('frame', x, y, width, height)
  item.name = name
  return item
}

function rect(name: string, x: number, y: number, width: number, height: number) {
  const item = node('rectangle', x, y, width, height)
  item.name = name
  return item
}

function assertWasmValid(doc: DesignDocument) {
  validateDocument(doc)
  validate_document_json(JSON.stringify(doc))
}

function createCheckboxSet(doc: DesignDocument) {
  const set = node('section', 0, -240, 220, 80)
  set.componentSet = true
  set.name = 'CheckboxSet'
  const varOff = frame('State=Off', 8, 8, 24, 24)
  varOff.component = { variants: { State: 'Off' }, properties: {} }
  const varOn = frame('State=On', 48, 8, 24, 24)
  varOn.component = { variants: { State: 'On' }, properties: {} }
  set.children = [varOff.id, varOn.id]
  doc.nodes[set.id] = set
  doc.nodes[varOff.id] = varOff
  doc.nodes[varOn.id] = varOn
  doc.pages[0].children.push(set.id)
  return { set, varOff, varOn }
}

function makeCheckboxInstance(name: string, variantId: string, x: number, y: number) {
  const inst = frame(name, x, y, 24, 24)
  inst.instance = { componentId: variantId, overrides: {}, propertyValues: {} }
  return inst
}

beforeEach(async () => {
  await ensureKernelLayoutEngine()
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr', reducedMotion: false })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: function (this: HTMLElement, options?: ScrollToOptions) {
      this.scrollLeft = options?.left ?? 0
      this.scrollTop = options?.top ?? 0
    },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#7344 — Cross-frame interactive component state sync preserves sibling slots without tail-clamping smear', () => {
  test('toggling only the 2nd same-name Checkbox on Screen A propagates ONLY to the 2nd Checkbox on Screen B', () => {
    const doc = blank('Checkbox Sibling Sync')
    doc.schemaVersion = 42
    const { varOff, varOn } = createCheckboxSet(doc)

    const screenA = frame('Screen A', 0, 0, 320, 320)
    const a1 = makeCheckboxInstance('Checkbox', varOff.id, 20, 20)
    const a2 = makeCheckboxInstance('Checkbox', varOff.id, 20, 60)
    const goB = rect('GoB', 20, 120, 100, 32)
    screenA.children = [a1.id, a2.id, goB.id]

    const screenB = frame('Screen B', 400, 0, 320, 320)
    const b1 = makeCheckboxInstance('Checkbox', varOff.id, 20, 20)
    const b2 = makeCheckboxInstance('Checkbox', varOff.id, 20, 60)
    const goA = rect('GoA', 20, 120, 100, 32)
    screenB.children = [b1.id, b2.id, goA.id]

    for (const n of [screenA, a1, a2, goB, screenB, b1, b2, goA]) doc.nodes[n.id] = n
    doc.pages[0].children.push(screenA.id, screenB.id)
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [varOff.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: varOn.id, transitionStyle: 'none' }] }],
        [varOn.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: varOff.id, transitionStyle: 'none' }] }],
        [goB.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'none' }] }],
        [goA.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenA.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    // Toggle ONLY the 2nd Checkbox (a2) on Screen A -> navigate to Screen B.
    let state = initialPrototype(doc, screenA.id)
    state = prototypeEvent(doc, state, a2.id, 'click')
    expect(state.instanceStates?.[a1.id]).toBeUndefined()
    expect(state.instanceStates?.[a2.id]).toBe(varOn.id)

    state = prototypeEvent(doc, state, goB.id, 'click')
    expect(state.current).toBe(screenB.id)
    expect(state.instanceStates?.[b1.id]).toBeUndefined()
    expect(state.instanceStates?.[b2.id]).toBe(varOn.id)
    const liveB = prototypeDocument(doc, state)
    expect(liveB.nodes[b1.id].instance?.componentId).toBe(varOff.id)
    expect(liveB.nodes[b2.id].instance?.componentId).toBe(varOn.id)

    // Toggle b2 back Off on Screen B -> navigate back to Screen A propagates Off only to a2.
    state = prototypeEvent(doc, state, b2.id, 'click')
    expect(state.instanceStates?.[b2.id]).toBe(varOff.id)
    state = prototypeEvent(doc, state, goA.id, 'click')
    expect(state.instanceStates?.[a1.id]).toBeUndefined()
    expect(state.instanceStates?.[a2.id]).toBe(varOff.id)
    const liveA = prototypeDocument(doc, state)
    expect(liveA.nodes[a1.id].instance?.componentId).toBe(varOff.id)
    expect(liveA.nodes[a2.id].instance?.componentId).toBe(varOff.id)
  })

  test('toggling only the 1st Checkbox or having extra destination siblings never tail-clamps onto later siblings', () => {
    const doc = blank('No Tail Clamp')
    doc.schemaVersion = 42
    const { varOff, varOn } = createCheckboxSet(doc)

    const screenA = frame('Screen A', 0, 0, 320, 320)
    const a1 = makeCheckboxInstance('Checkbox', varOff.id, 20, 20)
    const a2 = makeCheckboxInstance('Checkbox', varOff.id, 20, 60)
    screenA.children = [a1.id, a2.id]

    const screenB = frame('Screen B', 400, 0, 320, 320)
    const b1 = makeCheckboxInstance('Checkbox', varOff.id, 20, 20)
    const b2 = makeCheckboxInstance('Checkbox', varOff.id, 20, 60)
    const b3 = makeCheckboxInstance('Checkbox', varOff.id, 20, 100)
    screenB.children = [b1.id, b2.id, b3.id]

    const screenC = frame('Screen C', 800, 0, 320, 320)
    const c1 = makeCheckboxInstance('Checkbox', varOff.id, 20, 20)
    screenC.children = [c1.id]

    for (const n of [screenA, a1, a2, screenB, b1, b2, b3, screenC, c1]) doc.nodes[n.id] = n
    doc.pages[0].children.push(screenA.id, screenB.id, screenC.id)
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [varOff.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: varOn.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    // Case 1: Only a1 is On on Screen A; Screen B has 3 Checkboxes -> only b1 becomes On.
    let state1 = initialPrototype(doc, screenA.id)
    state1 = prototypeEvent(doc, state1, a1.id, 'click')
    propagateCrossFrameInstanceStates(doc, prototypeDocument(doc, state1), state1, screenA.id, screenB.id)
    expect(state1.instanceStates?.[b1.id]).toBe(varOn.id)
    expect(state1.instanceStates?.[b2.id]).toBeUndefined()
    expect(state1.instanceStates?.[b3.id]).toBeUndefined()

    // Case 2: Screen C has only 1 Checkbox (On); Screen B has 3 Checkboxes -> only b1 becomes On (no Math.min clamp onto b2/b3).
    let state2 = initialPrototype(doc, screenC.id)
    state2 = prototypeEvent(doc, state2, c1.id, 'click')
    propagateCrossFrameInstanceStates(doc, prototypeDocument(doc, state2), state2, screenC.id, screenB.id)
    expect(state2.instanceStates?.[b1.id]).toBe(varOn.id)
    expect(state2.instanceStates?.[b2.id]).toBeUndefined()
    expect(state2.instanceStates?.[b3.id]).toBeUndefined()
  })

  test('cross-container name fallback preserves sibling slot indices and never leaks an already path-matched source', () => {
    const doc = blank('Name Fallback & Consumed Guard')
    doc.schemaVersion = 42
    const { varOff, varOn } = createCheckboxSet(doc)

    // Screen A: 3 Checkboxes inside ListA, only slot 1 (middle) is On.
    const screenA = frame('Screen A', 0, 0, 320, 320)
    const listA = frame('ListA', 10, 10, 200, 200)
    const a1 = makeCheckboxInstance('Checkbox', varOff.id, 10, 10)
    const a2 = makeCheckboxInstance('Checkbox', varOff.id, 10, 50)
    const a3 = makeCheckboxInstance('Checkbox', varOff.id, 10, 90)
    listA.children = [a1.id, a2.id, a3.id]
    screenA.children = [listA.id]

    // Screen B: moved into renamed ListB with 4 Checkboxes -> only slot 1 (b2) becomes On.
    const screenB = frame('Screen B', 400, 0, 320, 320)
    const listB = frame('ListB', 10, 10, 200, 240)
    const b1 = makeCheckboxInstance('Checkbox', varOff.id, 10, 10)
    const b2 = makeCheckboxInstance('Checkbox', varOff.id, 10, 50)
    const b3 = makeCheckboxInstance('Checkbox', varOff.id, 10, 90)
    const b4 = makeCheckboxInstance('Checkbox', varOff.id, 10, 130)
    listB.children = [b1.id, b2.id, b3.id, b4.id]
    screenB.children = [listB.id]

    // Screen C: single Row1/Checkbox (On) -> Screen D has Row1/Checkbox + Row2/Checkbox.
    const screenC = frame('Screen C', 800, 0, 320, 320)
    const row1C = frame('Row1', 10, 10, 200, 50)
    const c1 = makeCheckboxInstance('Checkbox', varOff.id, 10, 10)
    row1C.children = [c1.id]
    screenC.children = [row1C.id]

    const screenD = frame('Screen D', 1200, 0, 320, 320)
    const row1D = frame('Row1', 10, 10, 200, 50)
    const d1 = makeCheckboxInstance('Checkbox', varOff.id, 10, 10)
    row1D.children = [d1.id]
    const row2D = frame('Row2', 10, 80, 200, 50)
    const d2 = makeCheckboxInstance('Checkbox', varOff.id, 10, 10)
    row2D.children = [d2.id]
    screenD.children = [row1D.id, row2D.id]

    for (const n of [screenA, listA, a1, a2, a3, screenB, listB, b1, b2, b3, b4, screenC, row1C, c1, screenD, row1D, d1, row2D, d2]) {
      doc.nodes[n.id] = n
    }
    doc.pages[0].children.push(screenA.id, screenB.id, screenC.id, screenD.id)
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [varOff.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: varOn.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    // Renamed container fallback: ListA -> ListB preserves slot 1 only.
    let stateAB = initialPrototype(doc, screenA.id)
    stateAB = prototypeEvent(doc, stateAB, a2.id, 'click')
    propagateCrossFrameInstanceStates(doc, prototypeDocument(doc, stateAB), stateAB, screenA.id, screenB.id)
    expect(stateAB.instanceStates?.[b1.id]).toBeUndefined()
    expect(stateAB.instanceStates?.[b2.id]).toBe(varOn.id)
    expect(stateAB.instanceStates?.[b3.id]).toBeUndefined()
    expect(stateAB.instanceStates?.[b4.id]).toBeUndefined()

    // Path-matched c1 (Row1/Checkbox -> d1) must not also bleed via name fallback into Row2/Checkbox (d2).
    let stateCD = initialPrototype(doc, screenC.id)
    stateCD = prototypeEvent(doc, stateCD, c1.id, 'click')
    propagateCrossFrameInstanceStates(doc, prototypeDocument(doc, stateCD), stateCD, screenC.id, screenD.id)
    expect(stateCD.instanceStates?.[d1.id]).toBe(varOn.id)
    expect(stateCD.instanceStates?.[d2.id]).toBeUndefined()
  })
})

describe('#7343 — Extended prototype keys across canvas wire deletion, instance overrides, and detach', () => {
  test('deleting wire 0 in CanvasPrototypeInteractionPopover reindexes prototypeExtendedKeys, preserves Cmd+K, and prevents hijacking subsequent plain keys', async () => {
    const doc = blank('Wire Delete Reindex')
    doc.schemaVersion = 42
    const frameA = frame('Frame A', 0, 0, 320, 480)
    const frameB = frame('Frame B', 400, 0, 320, 480)
    const frameC = frame('Frame C', 800, 0, 320, 480)
    const btn = rect('Button', 20, 20, 120, 40)
    frameA.children = [btn.id]
    for (const n of [frameA, frameB, frameC, btn]) doc.nodes[n.id] = n
    doc.pages[0].children = [frameA.id, frameB.id, frameC.id]
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [btn.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
        ],
      },
    }
    expect(writePrototypeInteractionKey(doc, btn.id, 1, 'Cmd+K')).toBe(true)
    expect(readPrototypeExtendedKey(doc, btn.id, 1)).toBe('Cmd+K')
    assertWasmValid(doc)

    const ed = new Editor(doc)
    editors.push(ed)
    const beforeDelete = encodeDocumentBinary(ed.authoredDocument)
    const wire0 = ed.state.doc.prototype?.interactions[btn.id]?.[0]
    expect(wire0).toBeDefined()

    let closed = false
    if (wire0) {
      await act(async () => {
        root?.render(
          <CanvasPrototypeInteractionPopover
            editor={ed}
            link={{
              id: `${btn.id}:0:0`,
              sourceId: btn.id,
              targetId: frameB.id,
              from: { x: 140, y: 40 },
              to: { x: 400, y: 40 },
              c1: { x: 220, y: 40 },
              c2: { x: 320, y: 40 },
              offPage: false,
            }}
            interaction={wire0}
            action={wire0.actions[0]}
            sourceId={btn.id}
            eventIdx={0}
            actionIdx={0}
            document={ed.state.doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            uiMode="figma"
            rulers={false}
            locale="en"
            onClose={() => { closed = true }}
          />,
        )
      })
    }

    const delBtn = host.querySelector<HTMLButtonElement>('[data-testid="prototype-interaction-delete"]')
    expect(delBtn).not.toBeNull()
    await act(async () => { delBtn?.click() })
    expect(closed).toBe(true)
    assertWasmValid(ed.authoredDocument)

    // Remaining index 0 MUST still be Cmd+K, and stale index 1 MUST be gone.
    expect(ed.authoredDocument.prototype?.interactions[btn.id]).toHaveLength(1)
    expect(ed.authoredDocument.prototype?.interactions[btn.id]?.[0].key).toBe('K')
    expect(readPrototypeExtendedKey(ed.authoredDocument, btn.id, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(ed.authoredDocument, btn.id, 1)).toBeUndefined()
    expect(effectivePrototypeInteractions(ed.authoredDocument, btn.id)[0].key).toBe('Cmd+K')

    // Adding a new plain key 'A' at index 1 must NOT be hijacked by stale index 1 metadata.
    const addRes = ed.change('Add plain A key', draft => {
      draft.prototype?.interactions[btn.id]?.push({
        trigger: 'key',
        key: 'A',
        actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }],
      })
    })
    expect(addRes.status).toBe('committed')
    assertWasmValid(ed.authoredDocument)
    const effective = effectivePrototypeInteractions(ed.authoredDocument, btn.id)
    expect(effective[0].key).toBe('Cmd+K')
    expect(effective[1].key).toBe('A')

    // Verify real PrototypePlayer respects Cmd+K (not bare K) and plain A.
    await act(async () => { root?.render(<PrototypePlayer document={ed.authoredDocument} startNode={frameA.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameA.id)

    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameC.id)

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameB.id)

    // Undo twice restores exact binary snapshot before wire deletion.
    ed.undo()
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeDelete)
    expect(readPrototypeExtendedKey(ed.authoredDocument, btn.id, 1)).toBe('Cmd+K')
  })

  test('removing only one action of a multi-action event does not shift prototypeExtendedKeys until the whole event is removed', () => {
    const doc = blank('Multi Action Delete')
    doc.schemaVersion = 42
    const frameA = frame('Frame A', 0, 0, 320, 480)
    const frameB = frame('Frame B', 400, 0, 320, 480)
    const frameC = frame('Frame C', 800, 0, 320, 480)
    const btn = rect('Button', 20, 20, 120, 40)
    frameA.children = [btn.id]
    for (const n of [frameA, frameB, frameC, btn]) doc.nodes[n.id] = n
    doc.pages[0].children = [frameA.id, frameB.id, frameC.id]
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [btn.id]: [
          {
            trigger: 'click',
            actions: [
              { kind: 'navigate', target: frameB.id, transitionStyle: 'none' },
              { kind: 'back' },
            ],
          },
          { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
        ],
      },
    }
    expect(writePrototypeInteractionKey(doc, btn.id, 1, 'Cmd+K')).toBe(true)
    assertWasmValid(doc)

    // Delete action 0 of event 0 -> event 0 still survives with 1 action, so index 1 stays Cmd+K.
    removePrototypeCanvasAction(doc, btn.id, 0, 0, true)
    expect(doc.prototype.interactions[btn.id]).toHaveLength(2)
    expect(readPrototypeExtendedKey(doc, btn.id, 0)).toBeUndefined()
    expect(readPrototypeExtendedKey(doc, btn.id, 1)).toBe('Cmd+K')
    expect(effectivePrototypeInteractions(doc, btn.id)[1].key).toBe('Cmd+K')

    // Delete the last remaining action of event 0 -> event 0 is removed and index 1 shifts to 0.
    removePrototypeCanvasAction(doc, btn.id, 0, 0, true)
    expect(doc.prototype.interactions[btn.id]).toHaveLength(1)
    expect(readPrototypeExtendedKey(doc, btn.id, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(doc, btn.id, 1)).toBeUndefined()
    expect(effectivePrototypeInteractions(doc, btn.id)[0].key).toBe('Cmd+K')
    assertWasmValid(doc)
  })

  test('effectivePrototypeInteractions hydrates extended keys on instance root overrides, child overrides, and empty-override direct fallback', async () => {
    const doc = blank('Instance Override Extended Keys')
    doc.schemaVersion = 42
    const master = frame('Master Btn', 0, -200, 120, 48)
    master.component = { variants: {}, properties: {} }
    const masterChild = rect('Master Child', 8, 8, 40, 24)
    master.children = [masterChild.id]

    const frameA = frame('Frame A', 0, 0, 320, 480)
    const frameB = frame('Frame B', 400, 0, 320, 480)
    const frameC = frame('Frame C', 800, 0, 320, 480)
    for (const n of [master, masterChild, frameA, frameB, frameC]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, frameA.id, frameB.id, frameC.id]
    stampKeys(doc, master.id)

    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [master.id]: [{ trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] }],
      },
    }
    expect(writePrototypeInteractionKey(doc, master.id, 0, 'F1')).toBe(true)

    const instRootOverride = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
    const rootOverrideEvents: Interaction[] = [
      { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
      { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
    ]
    const instNode = doc.nodes[instRootOverride]
    if (instNode.instance) {
      instNode.instance.overrides.$root = { prototypeInteractions: rootOverrideEvents }
    }
    // Writing extended key directly onto the instance override (even without explicitEvent) succeeds.
    expect(writePrototypeInteractionKey(doc, instRootOverride, 1, 'Cmd+K')).toBe(true)
    expect(readPrototypeExtendedKey(doc, instRootOverride, 1)).toBe('Cmd+K')
    expect(effectivePrototypeInteractions(doc, instRootOverride)[1].key).toBe('Cmd+K')

    // Materialized child override with F2 extended key.
    const instChildOverride = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 100 }, frameA.id)
    const childKey = doc.nodes[masterChild.id].componentKey || masterChild.id
    const instChildOwner = doc.nodes[instChildOverride]
    if (instChildOwner.instance) {
      instChildOwner.instance.overrides[childKey] = {
        prototypeInteractions: [{ trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] }],
      }
    }

    // Outer instance with empty override array [] respects the override and fails
    // closed instead of mutating doc.prototype.interactions (#7949); explicit
    // event writes still hydrate direct fallback reads cleanly.
    const instEmptyOverride = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 180 }, frameA.id)
    const instEmptyNode = doc.nodes[instEmptyOverride]
    if (instEmptyNode.instance) {
      instEmptyNode.instance.overrides.$root = { prototypeInteractions: [] }
    }
    doc.prototype.interactions[instEmptyOverride] = [
      { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
    ]
    expect(writePrototypeInteractionKey(doc, instEmptyOverride, 0, 'F3')).toBe(false)
    expect(doc.prototype.interactions[instEmptyOverride][0].key).toBe('Enter')
    expect(writePrototypeInteractionKey(doc, instEmptyOverride, 0, 'F3', doc.prototype.interactions[instEmptyOverride][0])).toBe(true)
    expect(effectivePrototypeInteractions(doc, instEmptyOverride)[0].key).toBe('F3')

    const ed = new Editor(doc)
    editors.push(ed)
    const generatedChild = Object.values(ed.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === instChildOverride && n.instanceOrigin.source === masterChild.id,
    )
    expect(generatedChild).toBeDefined()
    if (generatedChild) {
      const childCommit = ed.change('Write child override extended key', draft => {
        expect(writePrototypeInteractionKey(draft, generatedChild.id, 0, 'F2')).toBe(true)
      })
      expect(childCommit.status).toBe('committed')
      expect(effectivePrototypeInteractions(ed.authoredDocument, generatedChild.id)[0].key).toBe('F2')
    }
    assertWasmValid(ed.authoredDocument)

    // Deleting wire 0 of the instance override shifts index 1 Cmd+K -> index 0 Cmd+K.
    const delOverrideRes = ed.change('Remove override wire 0', draft => {
      removePrototypeCanvasAction(draft, instRootOverride, 0, 0, true)
    })
    expect(delOverrideRes.status).toBe('committed')
    expect(readPrototypeExtendedKey(ed.authoredDocument, instRootOverride, 0)).toBe('Cmd+K')
    expect(readPrototypeExtendedKey(ed.authoredDocument, instRootOverride, 1)).toBeUndefined()
    expect(effectivePrototypeInteractions(ed.authoredDocument, instRootOverride)[0].key).toBe('Cmd+K')
    assertWasmValid(ed.authoredDocument)

    // Real PrototypePlayer fires Cmd+K on the instance override, NOT bare K.
    await act(async () => { root?.render(<PrototypePlayer document={ed.authoredDocument} startNode={frameA.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameA.id)

    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameC.id)
  })

  test('detaching instances (detachInstance, detachMissing, and direct prototypeInteractionsForDetach) preserves master and child F1/Cmd+K extended keys cleanly', async () => {
    const doc = blank('Detach Extended Keys')
    doc.schemaVersion = 42
    const master = frame('Master Btn', 0, -240, 120, 48)
    master.component = { variants: {}, properties: {} }
    const masterChild = rect('Master Child', 8, 8, 40, 24)
    master.children = [masterChild.id]

    const frameA = frame('Frame A', 0, 0, 320, 480)
    const frameB = frame('Frame B', 400, 0, 320, 480)
    const frameC = frame('Frame C', 800, 0, 320, 480)
    for (const n of [master, masterChild, frameA, frameB, frameC]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, frameA.id, frameB.id, frameC.id]
    stampKeys(doc, master.id)

    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [master.id]: [
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] },
        ],
        [masterChild.id]: [
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
        ],
      },
    }
    expect(writePrototypeInteractionKey(doc, master.id, 0, 'F1')).toBe(true)
    expect(writePrototypeInteractionKey(doc, master.id, 1, 'Cmd+K')).toBe(true)
    expect(writePrototypeInteractionKey(doc, masterChild.id, 0, 'Alt+Shift+F5')).toBe(true)
    expect(effectivePrototypeInteractions(doc, master.id).map(ev => ev.key)).toEqual(['F1', 'Cmd+K'])

    // 1. Unoverridden instance in Frame A to detach via Editor.detachInstance (and verify live in PrototypePlayer).
    const instPlain = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 20 }, frameA.id)
    // 2. Instance with its own direct [0] click interaction + inherited master [0] F1, [1] Cmd+K (must shift to indices 1, 2).
    const instCombined = insertInstance(doc, master.id, doc.pages[0].id, { x: 20, y: 540 })
    doc.prototype.interactions[instCombined] = [
      { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'none' }] },
    ]
    // 3. Instance with root override Cmd+Shift+L (must keep override extended key and not leak master's F1).
    const instOverride = insertInstance(doc, master.id, doc.pages[0].id, { x: 180, y: 540 })
    const instOverrideNode = doc.nodes[instOverride]
    if (instOverrideNode.instance) {
      instOverrideNode.instance.overrides.$root = {
        prototypeInteractions: [{ trigger: 'key', key: 'L', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'none' }] }],
      }
    }
    expect(writePrototypeInteractionKey(doc, instOverride, 0, 'Cmd+Shift+L')).toBe(true)
    // 4. Instance kept live until master is deleted (detachMissing path).
    const instForDeleteMaster = insertInstance(doc, master.id, doc.pages[0].id, { x: 340, y: 540 })

    assertWasmValid(doc)
    const ed = new Editor(doc)
    editors.push(ed)

    const generatedPlainChild = Object.values(ed.authoredDocument.nodes).find(
      n => n.instanceOrigin?.owner === instPlain && n.instanceOrigin.source === masterChild.id,
    )
    expect(generatedPlainChild).toBeDefined()

    // Detach instPlain and verify root + child extended keys, WASM validity, export, binary roundtrip, runtime, and undo.
    const beforePlainDetach = encodeDocumentBinary(ed.authoredDocument)
    ed.detachInstance(instPlain)
    const afterPlain = ed.authoredDocument
    expect(afterPlain.nodes[instPlain].instance, ed.state.message).toBeUndefined()
    expect(afterPlain.prototype?.interactions[instPlain]?.map(ev => ev.key)).toEqual(['Enter', 'K'])
    expect(readPrototypeExtendedKey(afterPlain, instPlain, 0)).toBe('F1')
    expect(readPrototypeExtendedKey(afterPlain, instPlain, 1)).toBe('Cmd+K')
    expect(effectivePrototypeInteractions(afterPlain, instPlain).map(ev => ev.key)).toEqual(['F1', 'Cmd+K'])
    if (generatedPlainChild) {
      expect(afterPlain.nodes[generatedPlainChild.id].instanceOrigin).toBeUndefined()
      expect(effectivePrototypeInteractions(afterPlain, generatedPlainChild.id)[0].key).toBe('Alt+Shift+F5')
    }
    // Master stays intact.
    expect(effectivePrototypeInteractions(afterPlain, master.id).map(ev => ev.key)).toEqual(['F1', 'Cmd+K'])
    assertWasmValid(afterPlain)
    expect(() => export_fig_json(JSON.stringify(afterPlain))).not.toThrow()

    // Binary encode/decode roundtrip preserves detached extended keys.
    const cold = new Editor(decodeDocumentBinary(encodeDocumentBinary(afterPlain)) as ConstructorParameters<typeof Editor>[0])
    editors.push(cold)
    expect(effectivePrototypeInteractions(cold.authoredDocument, instPlain).map(ev => ev.key)).toEqual(['F1', 'Cmd+K'])
    if (generatedPlainChild) {
      expect(effectivePrototypeInteractions(cold.authoredDocument, generatedPlainChild.id)[0].key).toBe('Alt+Shift+F5')
    }

    // PrototypePlayer on detached plain layer triggers on F1, Cmd+K, and child Alt+Shift+F5 — NOT Enter or bare K.
    await act(async () => { root?.render(<PrototypePlayer document={afterPlain} startNode={frameA.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameA.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameA.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F1', code: 'F1', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameB.id)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameC.id)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F5', code: 'F5', altKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(frameB.id)

    // Undo restores exact pre-detach snapshot without leaking extended keys onto the linked instance.
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforePlainDetach)
    expect(readPrototypeExtendedKey(ed.authoredDocument, instPlain, 0)).toBeUndefined()

    // Detach instCombined: local [0] click stays at 0, master [0] F1 -> index 1, master [1] Cmd+K -> index 2.
    ed.detachInstance(instCombined)
    expect(ed.authoredDocument.nodes[instCombined].instance).toBeUndefined()
    expect(effectivePrototypeInteractions(ed.authoredDocument, instCombined).map(ev => ev.trigger === 'key' ? ev.key : ev.trigger))
      .toEqual(['click', 'F1', 'Cmd+K'])
    expect(readPrototypeExtendedKey(ed.authoredDocument, instCombined, 0)).toBeUndefined()
    expect(readPrototypeExtendedKey(ed.authoredDocument, instCombined, 1)).toBe('F1')
    expect(readPrototypeExtendedKey(ed.authoredDocument, instCombined, 2)).toBe('Cmd+K')
    assertWasmValid(ed.authoredDocument)

    // Detach instOverride: keeps ONLY override Cmd+Shift+L, no master F1 leak.
    ed.detachInstance(instOverride)
    expect(ed.authoredDocument.nodes[instOverride].instance).toBeUndefined()
    expect(effectivePrototypeInteractions(ed.authoredDocument, instOverride).map(ev => ev.key)).toEqual(['Cmd+Shift+L'])
    expect(readPrototypeExtendedKey(ed.authoredDocument, instOverride, 0)).toBe('Cmd+Shift+L')
    expect(readPrototypeExtendedKey(ed.authoredDocument, instOverride, 1)).toBeUndefined()
    assertWasmValid(ed.authoredDocument)

    // Delete master component (detachMissing path): auto-detaches instForDeleteMaster onto draft WITHOUT mutating pre-delete snapshot!
    const beforeDeleteMaster = encodeDocumentBinary(ed.authoredDocument)
    ed.removeNodes([master.id], 'Delete master')
    expect(ed.authoredDocument.nodes[master.id]).toBeUndefined()
    expect(ed.authoredDocument.nodes[instForDeleteMaster].instance).toBeUndefined()
    expect(effectivePrototypeInteractions(ed.authoredDocument, instForDeleteMaster).map(ev => ev.key)).toEqual(['F1', 'Cmd+K'])
    expect(readPrototypeExtendedKey(ed.authoredDocument, instForDeleteMaster, 0)).toBe('F1')
    expect(readPrototypeExtendedKey(ed.authoredDocument, instForDeleteMaster, 1)).toBe('Cmd+K')
    assertWasmValid(ed.authoredDocument)

    // Undo after deleting master cleanly restores pre-delete state (verifies before-snapshot was NOT mutated!).
    ed.undo()
    expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(beforeDeleteMaster)
    expect(ed.authoredDocument.nodes[instForDeleteMaster].instance?.componentId).toBe(master.id)
    expect(readPrototypeExtendedKey(ed.authoredDocument, instForDeleteMaster, 0)).toBeUndefined()

    // Direct 2-arg prototypeInteractionsForDetach call migrates extended keys onto doc and returns kernel-valid events.
    const directDoc = structuredClone(ed.authoredDocument)
    const detachedEvents = prototypeInteractionsForDetach(directDoc, instForDeleteMaster)
    expect(detachedEvents.map(ev => ev.key)).toEqual(['Enter', 'K'])
    expect(readPrototypeExtendedKey(directDoc, instForDeleteMaster, 0)).toBe('F1')
    expect(readPrototypeExtendedKey(directDoc, instForDeleteMaster, 1)).toBe('Cmd+K')
    delete directDoc.nodes[instForDeleteMaster].instance
    for (const candidate of Object.values(directDoc.nodes)) {
      if (candidate.instanceOrigin?.owner === instForDeleteMaster) delete candidate.instanceOrigin
    }
    if (directDoc.prototype) directDoc.prototype.interactions[instForDeleteMaster] = detachedEvents
    expect(effectivePrototypeInteractions(directDoc, instForDeleteMaster).map(ev => ev.key)).toEqual(['F1', 'Cmd+K'])
    assertWasmValid(directDoc)
  })
})
