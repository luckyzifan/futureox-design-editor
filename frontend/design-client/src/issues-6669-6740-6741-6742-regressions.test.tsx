// Comprehensive regression tests for GitHub issues #6669, #6740, #6741, and #6742.
// Scope: Vitest + jsdom React component interactions, Editor transactions, prototype runtime,
// animation timeline lock guards, and real Rust WASM validate_document_json parity.
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { scene } from './geometry'
import { emptySystem, variableValue } from './design-system'
import { figOverlayFrameSettings } from './fig-overlay-settings'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { setSketchOverlay } from './sketch-overlay'
import {
  editablePrototypeWireInteractions,
  initialPrototype,
  prototypeDocument,
  prototypeEvent,
  removePrototypeCanvasAction,
} from './prototype'
import { evaluate, prototypeScalarsEqual } from './prototype-logic'
import { addPrototypeFlow, removePrototypeFlow, updatePrototypeFlow } from './prototype-flows'
import { readNavigationReactions, writeNavigationReactions } from './plugins/rich-host/prototype-reactions'
import {
  createClip,
  duplicateKeyframeAt,
  movePropertyKeyframeTime,
  moveTrackKeyframeTime,
  recordPropertyKeyframe,
  removePropertyKeyframeAt,
  removeTrackKeyframeAt,
  semanticTrackKeyframes,
  setKeyframeEasing,
  setTrackEasing,
} from './animation'
import { DesignTools } from './DesignTools'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { SketchScrollViewportHandles } from './SketchScrollViewportHandles'
import { PrototypeWire } from './PrototypeWire'
import { SketchScrollControls } from './SketchScrollControls'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { PrototypePlayer } from './PrototypePlayer'
import { AnimationPanel } from './AnimationPanel'
import { validate_document_json } from './generated/design-kernel/design_kernel'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: () => React.createElement('div', { 'data-testid': 'mock-transparent-overlay' }),
}))

let host: HTMLDivElement
let root: Root | undefined
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function renderEl(element: React.ReactElement) {
  await act(async () => {
    root?.render(element)
  })
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function commitInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    setInputValue(input, value)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function chooseAppSelect(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  await act(async () => { option?.click() })
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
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
  renderedDocs.length = 0
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#6669 Defect 1: Prototype Inspector, Interaction Popover, and Flows respect locked layers and locked parent sections', () => {
  test('prototype-flows rejects adding inside a locked section and rejects updating/removing locked flow starts', () => {
    const doc = blank('Locked flows'); doc.schemaVersion = 42
    const lockedSection = node('section', 0, 0, 300, 300); lockedSection.locked = true
    const secFrame = node('frame', 10, 10, 120, 120); secFrame.name = 'InsideLockedSection'
    lockedSection.children = [secFrame.id]
    const lockedStart = node('frame', 400, 0, 120, 120); lockedStart.name = 'LockedStart'
    const freeFrame = node('frame', 600, 0, 120, 120); freeFrame.name = 'FreeFrame'
    doc.nodes = {
      [lockedSection.id]: lockedSection,
      [secFrame.id]: secFrame,
      [lockedStart.id]: lockedStart,
      [freeFrame.id]: freeFrame,
    }
    doc.pages[0].children = [lockedSection.id, lockedStart.id, freeFrame.id]

    // Creating a flow on a frame inside a locked section must fail.
    expect(() => addPrototypeFlow(doc, doc.pages[0].id, secFrame.id)).toThrow()

    // Create flow while unlocked, then lock the start frame.
    addPrototypeFlow(doc, doc.pages[0].id, lockedStart.id)
    const flowId = doc.prototype!.flows![0].id
    doc.nodes[lockedStart.id].locked = true
    expect(() => updatePrototypeFlow(doc, doc.pages[0].id, flowId, { name: 'Hijacked' })).toThrow()
    expect(() => updatePrototypeFlow(doc, doc.pages[0].id, flowId, { description: 'Hijacked desc' })).toThrow()
    expect(() => updatePrototypeFlow(doc, doc.pages[0].id, flowId, { startNode: freeFrame.id })).toThrow()
    expect(() => removePrototypeFlow(doc, doc.pages[0].id, flowId)).toThrow()
    expect(doc.prototype!.flows![0].name).toBe('Flow 1')

    // PrototypeFlowsPanel disables all edit/remove controls for locked flow starts and locked section frames.
    const editor = makeEditor(doc)
    editor.select([secFrame.id])
    return renderEl(
      <PrototypeFlowsPanel editor={editor} doc={editor.state.doc} pageId={editor.state.page} selection={[secFrame.id]} onPreview={() => {}} />,
    ).then(() => {
      const addBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Add starting point'))!
      expect(addBtn.disabled).toBe(true)
      const nameInput = host.querySelector<HTMLInputElement>('input[aria-label^="Flow name"]')!
      const descInput = host.querySelector<HTMLInputElement>('input[aria-label^="Flow description"]')!
      const startSelect = host.querySelector<HTMLButtonElement>('button[aria-label^="Starting frame"]')!
      const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="Remove flow"]')!
      expect(nameInput.disabled).toBe(true)
      expect(descInput.disabled).toBe(true)
      expect(startSelect.disabled).toBe(true)
      expect(removeBtn.disabled).toBe(true)
    })
  })

  test('DesignTools, CanvasPrototypeInteractionPopover, and wire helpers block edits on locked and ancestor-locked layers', async () => {
    const doc = blank('Locked prototype controls'); doc.schemaVersion = 42
    const frameA = node('frame', 0, 0, 200, 200); frameA.name = 'A'
    const frameB = node('frame', 300, 0, 200, 200); frameB.name = 'B'
    const btn = node('rectangle', 20, 20, 80, 40); btn.name = 'Btn'; btn.locked = true
    frameA.children = [btn.id]
    doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [btn.id]: btn }
    doc.pages[0].children = [frameA.id, frameB.id]
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id, durationMs: 300, easingCurve: 'ease-out' }] }],
      },
    }

    // Core helpers reject locked layer edits.
    expect(() => editablePrototypeWireInteractions(structuredClone(doc), btn.id)).toThrow()
    expect(() => removePrototypeCanvasAction(structuredClone(doc), btn.id, 0, 0, true)).toThrow()

    // DesignTools disables Add/Remove interaction and trigger/action selects for locked layers.
    const editor = makeEditor(doc)
    editor.select([btn.id])
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
      </PendingEditContext.Provider>,
    )
    const addBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => /Add Interaction|添加交互/i.test(b.textContent ?? ''))!
    const removeBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => /Delete Interaction|删除交互/i.test(b.textContent ?? ''))!
    const triggerSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Interaction trigger"]')!
    expect(addBtn.disabled).toBe(true)
    expect(removeBtn.disabled).toBe(true)
    expect(triggerSelect.disabled).toBe(true)

    // CanvasPrototypeInteractionPopover disables controls and rejects edits on locked source.
    const interaction = editor.state.doc.prototype!.interactions[btn.id][0]
    await renderEl(
      <CanvasPrototypeInteractionPopover
        editor={editor}
        link={{
          id: `${btn.id}:0:0`,
          sourceId: btn.id,
          targetId: frameB.id,
          from: { x: 100, y: 40 },
          to: { x: 300, y: 100 },
          c1: { x: 180, y: 40 },
          c2: { x: 220, y: 100 },
          offPage: false,
        }}
        interaction={interaction}
        action={interaction.actions[0]}
        sourceId={btn.id}
        eventIdx={0}
        actionIdx={0}
        document={editor.state.doc}
        displayView={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 1000, height: 800 }}
        uiMode="figma"
        rulers={false}
        locale="en"
        onClose={() => {}}
      />,
    )
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Trigger"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="prototype-action-add"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="prototype-interaction-delete"]')!.disabled).toBe(true)
  })
})

describe('#6669 Defect 2: Singular transform (det = 0) never crashes prototype canvas overlays', () => {
  test('SketchScrollViewportHandles and PrototypeWire gracefully handle det=0 transforms', async () => {
    const doc = blank('Singular matrix'); doc.schemaVersion = 42
    const frameA = node('frame', 0, 0, 200, 200); frameA.name = 'A'; frameA.prototypeOverflow = 'vertical'; frameA.clip = true
    frameA.transform = [0, 0, 0, 1, 10, 10]
    const frameB = node('frame', 300, 0, 200, 200); frameB.name = 'B'
    frameB.transform = [0, 0, 0, 1, 300, 10]
    doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB }
    doc.pages[0].children = [frameA.id, frameB.id]
    const editor = makeEditor(doc)
    editor.select([frameA.id])

    // SketchScrollViewportHandles returns null instead of throwing Error: 不可逆变换.
    await renderEl(
      <SketchScrollViewportHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible uiMode="sketch" />,
    )
    expect(host.querySelector('[data-testid="sketch-scroll-viewport-handles"]')).toBeNull()

    // PrototypeWire match() survives a singular target matrix during drag.
    frameA.transform = [1, 0, 0, 1, 0, 0]
    const entries = [
      { id: frameA.id, node: frameA, parent: doc.pages[0].id, depth: 0, ancestors: [], matrix: frameA.transform, bounds: { x: 0, y: 0, width: 200, height: 200 }, hidden: false, locked: false },
      { id: frameB.id, node: frameB, parent: doc.pages[0].id, depth: 0, ancestors: [], matrix: [0, 0, 0, 1, 300, 10] as [number, number, number, number, number, number], bounds: { x: 300, y: 10, width: 200, height: 200 }, hidden: false, locked: false },
    ]
    await renderEl(
      <PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" sketch sketchWire />,
    )
    const targetLayer = host.querySelector<HTMLDivElement>('[data-testid="sketch-wire-target"]')!
    await act(async () => {
      expect(() => {
        targetLayer.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 350, clientY: 50 }))
      }).not.toThrow()
    })
  })
})

describe('#6669 Defect 3: Figma Prototype Inspector & Interaction Popover controls and metadata', () => {
  test('non-transition actions hide motion controls, .fig overlay metadata resolves accurately, DraftInput commits on Enter without per-keystroke undo spam, and empty variable/clip options are disabled', async () => {
    const doc = blank('Figma inspector #6669'); doc.schemaVersion = 42
    const frameA = node('frame', 0, 0, 200, 200); frameA.name = 'A'
    const ovFrame = node('frame', 300, 0, 160, 120); ovFrame.name = 'FigOverlay'
    const btn = node('rectangle', 20, 20, 80, 40); btn.name = 'TriggerBtn'
    frameA.children = [btn.id]
    doc.nodes = { [frameA.id]: frameA, [ovFrame.id]: ovFrame, [btn.id]: btn }
    doc.pages[0].children = [frameA.id, ovFrame.id]
    // Author .fig overlay frame settings on destination frame: BOTTOM_RIGHT, no background, no outside click close.
    setSketchNodeBinding(doc, ovFrame, figOverlayFrameSettings, JSON.stringify({
      overlayPositionType: 'BOTTOM_RIGHT',
      overlayBackgroundAppearance: { backgroundType: 'NONE' },
      overlayBackgroundInteraction: 'NONE',
    }))
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [btn.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'overlay', target: ovFrame.id },
            { kind: 'open-link', url: 'https://example.com', openInNewTab: true },
          ],
        }],
      },
    }
    const editor = makeEditor(doc)
    editor.select([btn.id])
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
      </PendingEditContext.Provider>,
    )

    // 1. Imported .fig overlay metadata is displayed instead of hardcoded defaults.
    const overlayPosBtn = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Overlay position"]')!
    expect(overlayPosBtn.dataset.value).toBe('bottom-right')
    const bgCheckbox = host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Background behind overlay"]')!
    expect(bgCheckbox.checked).toBe(false)
    const outsideCheckbox = host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Close when clicking outside"]')!
    expect(outsideCheckbox.checked).toBe(false)

    // 2. Non-transition action (open-link) does not render Duration / Easing controls:
    // only 1 duration input (for overlay) exists, not 2!
    const durationInputs = host.querySelectorAll('input[aria-label="Duration"]')
    expect(durationInputs).toHaveLength(1)

    // 3. No duplicate timing/easing variable selects inside <details> Advanced.
    expect(host.querySelector('button[aria-label="Transition duration variable"]')).toBeNull()

    // 4. With 0 variables / 0 collections / 0 animation clips, those action options are disabled.
    const actionSelect = host.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="Interaction action"]')[0]
    await act(async () => { actionSelect.click() })
    expect(document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="set-variable"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="set-variable-mode"]')?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="play-animation"]')?.disabled).toBe(true)
    await act(async () => { actionSelect.click() })

    // 5. Overlay padding uses DraftInput (typing does not commit until Enter/blur; 1 undo step total).
    const padInput = host.querySelector<HTMLInputElement>('[data-testid="overlay-padding-input"]')!
    expect(padInput.type).toBe('text')
    const beforeVer = editor.state.version
    await act(async () => { setInputValue(padInput, '1') })
    await act(async () => { setInputValue(padInput, '16') })
    expect(editor.state.version).toBe(beforeVer)
    await commitInput(padInput, '16')
    expect(editor.state.version).toBe(beforeVer + 1)
    expect(editor.state.doc.prototype!.interactions[btn.id][0].actions[0].overlayPosition?.padding).toBe(16)
    // Preserved .fig metadata (bottom-right, background: false, closeOnOutsideClick: false)!
    expect(editor.state.doc.prototype!.interactions[btn.id][0].actions[0].overlayPosition).toMatchObject({
      origin: 'bottom-right',
      padding: 16,
      background: false,
      closeOnOutsideClick: false,
    })
  })

  test('CanvasPrototypeInteractionPopover resolves .fig overlay metadata, does not recreate ResizeObserver on rerender, and clears out-of-frame target on navigate -> scroll-to', async () => {
    const observeSpy = vi.fn()
    const disconnectSpy = vi.fn()
    const OrigRO = window.ResizeObserver
    class CountingRO {
      observe = observeSpy
      disconnect = disconnectSpy
      unobserve = vi.fn()
    }
    window.ResizeObserver = CountingRO as unknown as typeof ResizeObserver
    try {
      const doc = blank('Popover #6669'); doc.schemaVersion = 42
      const frameA = node('frame', 0, 0, 200, 400); frameA.name = 'ScreenA'
      const childInA = node('rectangle', 20, 250, 80, 40); childInA.name = 'InFrameChild'
      const btn = node('rectangle', 20, 20, 80, 40); btn.name = 'Btn'
      frameA.children = [btn.id, childInA.id]
      const frameB = node('frame', 300, 0, 200, 400); frameB.name = 'ScreenB'
      setSketchNodeBinding(doc, frameB, figOverlayFrameSettings, JSON.stringify({
        overlayPositionType: 'TOP_RIGHT',
        overlayBackgroundAppearance: { backgroundType: 'NONE' },
        overlayBackgroundInteraction: 'NONE',
      }))
      doc.nodes = { [frameA.id]: frameA, [childInA.id]: childInA, [btn.id]: btn, [frameB.id]: frameB }
      doc.pages[0].children = [frameA.id, frameB.id]
      doc.prototype = {
        startNode: frameA.id,
        interactions: {
          [btn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: frameB.id }] }],
        },
      }
      const editor = makeEditor(doc)
      const renderPopover = (tick: number) => renderEl(
        <CanvasPrototypeInteractionPopover
          editor={editor}
          link={{
            id: `${btn.id}:0:0`, sourceId: btn.id, targetId: frameB.id,
            from: { x: 100, y: 40 }, to: { x: 300, y: 100 }, c1: { x: 180, y: 40 }, c2: { x: 220, y: 100 }, offPage: false,
          }}
          interaction={editor.state.doc.prototype!.interactions[btn.id][0]}
          action={editor.state.doc.prototype!.interactions[btn.id][0].actions[0]}
          sourceId={btn.id} eventIdx={0} actionIdx={0}
          document={editor.state.doc}
          displayView={{ x: tick, y: 0, zoom: 1 }}
          size={{ width: 1000, height: 800 }}
          uiMode="figma" rulers={false} locale="en" onClose={() => {}}
        />,
      )
      await renderPopover(0)
      expect(host.querySelector<HTMLButtonElement>('button[aria-label="Overlay position"]')!.dataset.value).toBe('top-right')
      expect(host.querySelector<HTMLInputElement>('input[aria-label="Overlay background"]')!.checked).toBe(false)
      expect(host.querySelector<HTMLInputElement>('input[aria-label="Close when clicking outside"]')!.checked).toBe(false)

      // Rerendering does not destroy/recreate ResizeObserver.
      await renderPopover(10)
      await renderPopover(20)
      expect(observeSpy).toHaveBeenCalledTimes(1)
      expect(disconnectSpy).toHaveBeenCalledTimes(0)

      // Switching navigate -> scroll-to does NOT retain out-of-frame ScreenB.
      await chooseAppSelect(host.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!, 'navigate')
      expect(editor.state.doc.prototype!.interactions[btn.id][0].actions[0].target).toBe(frameB.id)
      await chooseAppSelect(host.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!, 'scroll-to')
      expect(editor.state.doc.prototype!.interactions[btn.id][0].actions[0].target).toBe(childInA.id)
    } finally {
      window.ResizeObserver = OrigRO
    }
  })
})

describe('#6669 Defect 4: Sketch overlay custom viewport, wire targets, Open as per-trigger, and multi-select visibility', () => {
  test('SketchScrollControls allows custom viewport on Sketch overlay frames', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Sketch overlay viewport'); doc.schemaVersion = 42
    const ov = node('frame', 0, 0, 320, 600); ov.name = 'OverlaySheet'; ov.prototypeOverflow = 'vertical'; ov.clip = true
    doc.nodes = { [ov.id]: ov }
    doc.pages[0].children = [ov.id]
    setSketchOverlay(doc, ov.id, 0)
    const editor = makeEditor(doc)
    editor.select([ov.id])
    await renderEl(
      <PendingEditContext.Provider value={editor}>
        <SketchScrollControls editor={editor} layer={editor.state.doc.nodes[ov.id]} english />
      </PendingEditContext.Provider>,
    )
    const viewportSelect = host.querySelector<HTMLButtonElement>('button[aria-label="Viewport"]')
    expect(viewportSelect).not.toBeNull()
    expect(viewportSelect?.disabled).toBe(false)
  })

  test('PrototypeWire excludes sections in Sketch mode and cross-component-set variants in Figma mode', async () => {
    const doc = blank('Wire targets #6669'); doc.schemaVersion = 42
    const screen = node('frame', 0, 0, 120, 120); screen.name = 'Screen'
    const sec = node('section', 200, 0, 160, 120); sec.name = 'MySection'
    const setA = node('frame', 400, 0, 140, 140); setA.name = 'SetA'; setA.componentSet = true
    const varA1 = node('frame', 10, 10, 50, 40); varA1.name = 'A=1'; varA1.component = { variants: { A: '1' }, properties: {} }
    const varA2 = node('frame', 10, 60, 50, 40); varA2.name = 'A=2'; varA2.component = { variants: { A: '2' }, properties: {} }
    setA.children = [varA1.id, varA2.id]
    const setB = node('frame', 600, 0, 140, 140); setB.name = 'SetB'; setB.componentSet = true
    const varB1 = node('frame', 10, 10, 50, 40); varB1.name = 'B=1'; varB1.component = { variants: { B: '1' }, properties: {} }
    setB.children = [varB1.id]
    doc.nodes = { [screen.id]: screen, [sec.id]: sec, [setA.id]: setA, [varA1.id]: varA1, [varA2.id]: varA2, [setB.id]: setB, [varB1.id]: varB1 }
    doc.pages[0].children = [screen.id, sec.id, setA.id, setB.id]
    const editor = makeEditor(doc)
    const entries = scene(editor.state.doc, editor.state.page)

    // Figma mode from varA1: allows varA2 (same set), excludes varB1 (other set).
    editor.select([varA1.id])
    await renderEl(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" />)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>('.prototype-wire-choice [role="combobox"]')!.click() })
    const figmaLabels = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(o => o.textContent)
    expect(figmaLabels).toContain('A=2')
    expect(figmaLabels).not.toContain('B=1')

    // Sketch mode from screen: dropping on MySection must NOT match or throw.
    editor.select([screen.id])
    await renderEl(<PrototypeWire editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" sketch sketchWire />)
    const target = host.querySelector<HTMLDivElement>('[data-testid="sketch-wire-target"]')!
    await act(async () => { target.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 250, clientY: 50 })) })
    expect(editor.state.doc.prototype?.interactions[screen.id]).toBeUndefined()
  })

  test('SketchInteractionPanel Open as updates the selected trigger tab and multi-select visibility replaces instead of appending', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Sketch multi-trigger #6669'); doc.schemaVersion = 42
    const f1 = node('frame', 0, 0, 200, 200); f1.name = 'F1'
    const f2 = node('frame', 300, 0, 200, 200); f2.name = 'F2'
    const f3 = node('frame', 600, 0, 200, 200); f3.name = 'F3'
    const btn1 = node('rectangle', 10, 10, 50, 30); btn1.name = 'Btn1'
    const btn2 = node('rectangle', 70, 10, 50, 30); btn2.name = 'Btn2'
    const layerX = node('rectangle', 10, 60, 40, 40); layerX.name = 'LayerX'
    const layerY = node('rectangle', 60, 60, 40, 40); layerY.name = 'LayerY'
    f1.children = [btn1.id, btn2.id, layerX.id, layerY.id]
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3, [btn1.id]: btn1, [btn2.id]: btn2, [layerX.id]: layerX, [layerY.id]: layerY }
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [btn1.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'none' }] },
          { trigger: 'hover', actions: [{ kind: 'navigate', target: f3.id, transitionStyle: 'none' }] },
        ],
      },
    }
    const editor = makeEditor(doc)
    editor.select([btn1.id])
    await renderEl(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={[btn1.id]} armed={false} />)
    // Switch to trigger tab 1 (Hover) and change Open as -> Overlay.
    const tabs = host.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-interaction-events"] button')
    expect(tabs).toHaveLength(2)
    await act(async () => { tabs[1].click() })
    await chooseAppSelect(host.querySelector<HTMLButtonElement>('button[aria-label="Open as"]')!, 'overlay')
    // Event 0 (click) stays 'navigate'; Event 1 (hover) becomes 'overlay'!
    expect(editor.state.doc.prototype!.interactions[btn1.id][0].actions[0].kind).toBe('navigate')
    expect(editor.state.doc.prototype!.interactions[btn1.id][1].actions[0].kind).toBe('overlay')

    // Multi-select Toggle layer visibility replaces instead of accumulating duplicates.
    editor.select([btn1.id, btn2.id])
    await renderEl(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={[btn1.id, btn2.id]} armed={false} />)
    await chooseAppSelect(host.querySelector<HTMLButtonElement>('button[aria-label="Toggle layer visibility"]')!, layerX.id)
    await renderEl(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={[btn1.id, btn2.id]} armed={false} />)
    await chooseAppSelect(host.querySelector<HTMLButtonElement>('button[aria-label="Toggle layer visibility"]')!, layerY.id)
    const btn2Vis = editor.state.doc.prototype!.interactions[btn2.id][0].actions.filter(a => a.kind === 'set-visibility')
    expect(btn2Vis).toHaveLength(1)
    expect(btn2Vis[0].target).toBe(layerY.id)
  })
})

describe('#6669 Defect 5: Plugin API prototype-reactions and TS/Rust WASM validation parity', () => {
  test('readNavigationReactions / writeNavigationReactions handle media triggers, non-Enter keys, and Rust-matching limits', () => {
    const doc = blank('Plugin reactions #6669'); doc.schemaVersion = 42
    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 300, 0, 200, 200)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]

    // 1. Media triggers never produce { trigger: undefined }.
    const readMedia = readNavigationReactions([
      { trigger: 'on-media-hit', mediaHitTimeMs: 2500, actions: [{ kind: 'navigate', target: f2.id }] },
      { trigger: 'on-media-end', actions: [{ kind: 'navigate', target: f2.id }] },
    ])
    expect(readMedia).toHaveLength(2)
    expect(readMedia[0].trigger).toEqual({ type: 'ON_MEDIA_HIT', mediaHitTime: 2.5 })
    expect(readMedia[1].trigger).toEqual({ type: 'ON_MEDIA_END' })

    // 2. Non-Enter keys roundtrip cleanly instead of keyCodes: [] or clobbering to Enter.
    const readSpace = readNavigationReactions([
      { trigger: 'key', key: 'Space', actions: [{ kind: 'navigate', target: f2.id }] },
      { trigger: 'key', key: 'A', actions: [{ kind: 'navigate', target: f2.id }] },
    ])
    expect(readSpace[0].trigger).toEqual({ type: 'ON_KEY_DOWN', keyCodes: [32] })
    expect(readSpace[1].trigger).toEqual({ type: 'ON_KEY_DOWN', keyCodes: [65] })
    const writtenSpace = writeNavigationReactions([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [32] }, actions: [{ type: 'NODE', destinationId: f2.id, navigation: 'NAVIGATE', transition: null }] },
    ])
    expect(writtenSpace[0]).toMatchObject({ trigger: 'key', key: 'Space' })
    expect(() => writeNavigationReactions([
      { trigger: { type: 'ON_KEY_DOWN', keyCodes: [] }, actions: [{ type: 'NODE', destinationId: f2.id, navigation: 'NAVIGATE', transition: null }] },
    ])).toThrow()

    // 3. writeNavigationReactions rejects duration > 10s (15s) and > 32 reactions (40).
    expect(() => writeNavigationReactions([{
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'NODE', destinationId: f2.id, navigation: 'NAVIGATE', transition: { type: 'DISSOLVE', duration: 15, easing: { type: 'LINEAR' } } }],
    }])).toThrow()
    const forty = Array.from({ length: 40 }, () => ({
      trigger: { type: 'ON_CLICK' },
      actions: [{ type: 'NODE', destinationId: f2.id, navigation: 'NAVIGATE', transition: null }],
    }))
    expect(() => writeNavigationReactions(forty)).toThrow()

    // 4. TS validateDocument matches real Rust WASM validate_document_json on both 15000ms and 40 events!
    const badDuration = structuredClone(doc)
    badDuration.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, durationMs: 15000 }] }] } }
    expect(() => validateDocument(badDuration)).toThrow()
    expect(() => validate_document_json(JSON.stringify(badDuration))).toThrow()

    const tooManyEvents = structuredClone(doc)
    tooManyEvents.prototype = {
      interactions: {
        [f1.id]: Array.from({ length: 40 }, () => ({ trigger: 'click' as const, actions: [{ kind: 'navigate' as const, target: f2.id }] })),
      },
    }
    expect(() => validateDocument(tooManyEvents)).toThrow()
    expect(() => validate_document_json(JSON.stringify(tooManyEvents))).toThrow()
  })
})

describe('#6740: Sketch Prototype Back restores outer scroll while resetting both nested scroll areas', () => {
  test('Maintain scroll forward + Previous Frame back restores outer 66px and resets horizontal & vertical nested scroll areas in Sketch', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Sketch #6740'); doc.schemaVersion = 42
    const a = node('frame', 0, 0, 320, 360); a.name = 'ScreenA'; a.prototypeOverflow = 'vertical'; a.clip = true
    const aBody = node('rectangle', 0, 0, 320, 700); aBody.name = 'ABody'
    const horiz = node('frame', 16, 16, 288, 100); horiz.name = 'Cards'; horiz.prototypeOverflow = 'horizontal'; horiz.clip = true
    const horizContent = node('rectangle', 0, 0, 640, 100); horizContent.name = 'CardsTrack'
    horiz.children = [horizContent.id]
    const vert = node('frame', 16, 132, 288, 140); vert.name = 'List'; vert.prototypeOverflow = 'vertical'; vert.clip = true
    const vertContent = node('rectangle', 0, 0, 288, 420); vertContent.name = 'ListTrack'
    vert.children = [vertContent.id]
    const pinkA = node('rectangle', 16, 300, 120, 40); pinkA.name = 'GoB'
    a.children = [aBody.id, horiz.id, vert.id, pinkA.id]

    const b = node('frame', 400, 0, 320, 360); b.name = 'ScreenB'; b.prototypeOverflow = 'vertical'; b.clip = true
    const bBody = node('rectangle', 0, 0, 320, 700); bBody.name = 'BBody'
    const pinkB = node('rectangle', 16, 300, 120, 40); pinkB.name = 'PrevFrame'
    b.children = [bBody.id, pinkB.id]

    doc.nodes = {
      [a.id]: a, [aBody.id]: aBody, [horiz.id]: horiz, [horizContent.id]: horizContent,
      [vert.id]: vert, [vertContent.id]: vertContent, [pinkA.id]: pinkA,
      [b.id]: b, [bBody.id]: bBody, [pinkB.id]: pinkB,
    }
    doc.pages[0].children = [a.id, b.id]
    doc.prototype = {
      startNode: a.id,
      interactions: {
        [pinkA.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none', transitionPreserveScroll: true }] }],
        [pinkB.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionStyle: 'none' }] }],
      },
    }

    await renderEl(<PrototypePlayer document={doc} startNode={a.id} onClose={() => {}} sketch />)
    const scrollEl = () => host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!

    // Scroll nested horizontal area and nested vertical list.
    await act(async () => {
      scrollEl().dispatchEvent(new WheelEvent('wheel', { deltaX: 160, clientX: 40, clientY: 40, bubbles: true, cancelable: true }))
    })
    await act(async () => {
      scrollEl().dispatchEvent(new WheelEvent('wheel', { deltaY: 110, clientX: 40, clientY: 180, bubbles: true, cancelable: true }))
    })
    expect(renderedDocs.at(-1)!.nodes[horizContent.id].transform[4]).toBe(-160)
    expect(renderedDocs.at(-1)!.nodes[vertContent.id].transform[5]).toBe(-110)

    // Scroll outer frame vertically by 66.
    scrollEl().scrollTop = 66
    await act(async () => { scrollEl().dispatchEvent(new Event('scroll', { bubbles: true })) })

    // Navigate A -> B (Maintain scroll position), then Back B -> A (Previous Frame).
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="GoB"]')!.click() })
    expect(scrollEl().scrollTop).toBe(66)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="PrevFrame"]')!.click() })

    // Outer scroll stays at 66; BOTH nested scroll areas reset to 0.
    expect(scrollEl().scrollTop).toBe(66)
    expect(renderedDocs.at(-1)!.nodes[horizContent.id].transform[4]).toBe(0)
    expect(renderedDocs.at(-1)!.nodes[vertContent.id].transform[5]).toBe(0)
  })
})

describe('#6741: prototypeEvent honors frame/ancestor variableModes and normalizes color equality', () => {
  test('DarkScreen Count=Count+1 updates Dark mode without clobbering Light, and if (Surface == #111111) takes matched branch', () => {
    const doc = blank('Variable modes #6741'); doc.schemaVersion = 42
    const sys = emptySystem()
    sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.theme = 'Light'
    sys.variables.surface = { name: 'Surface', collection: 'theme', kind: 'color', values: { Light: '#ffffff', Dark: '#111111' } }
    sys.variables.count = { name: 'Count', collection: 'theme', kind: 'number', values: { Light: 10, Dark: 100 } }
    doc.designSystem = sys

    const darkScreen = node('frame', 0, 0, 300, 300); darkScreen.name = 'DarkScreen'; darkScreen.variableModes = { theme: 'Dark' }
    const incBtn = node('rectangle', 20, 20, 80, 40); incBtn.name = 'IncDarkCountBtn'
    const checkBtn = node('rectangle', 20, 80, 80, 40); checkBtn.name = 'CheckDarkSurfaceBtn'
    darkScreen.children = [incBtn.id, checkBtn.id]
    const lightScreen = node('frame', 400, 0, 300, 300); lightScreen.name = 'LightScreen'
    const incLightBtn = node('rectangle', 20, 20, 80, 40); incLightBtn.name = 'IncLightBtn'
    lightScreen.children = [incLightBtn.id]
    const matched = node('frame', 800, 0, 300, 300); matched.name = 'ScreenB_Matched'
    const wrong = node('frame', 1200, 0, 300, 300); wrong.name = 'ScreenC_WrongBranch'
    doc.nodes = {
      [darkScreen.id]: darkScreen, [incBtn.id]: incBtn, [checkBtn.id]: checkBtn,
      [lightScreen.id]: lightScreen, [incLightBtn.id]: incLightBtn,
      [matched.id]: matched, [wrong.id]: wrong,
    }
    doc.pages[0].children = [darkScreen.id, lightScreen.id, matched.id, wrong.id]
    doc.prototype = {
      startNode: darkScreen.id,
      interactions: {
        [incBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            target: 'count',
            expression: { kind: 'binary', op: 'add', left: { kind: 'variable', id: 'count' }, right: { kind: 'literal', value: 1 } },
          }],
        }],
        [incLightBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'set-variable',
            target: 'count',
            expression: { kind: 'binary', op: 'add', left: { kind: 'variable', id: 'count' }, right: { kind: 'literal', value: 1 } },
          }],
        }],
        [checkBtn.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: { kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'surface' }, right: { kind: 'literal', value: '#111111' } },
            thenActions: [{ kind: 'navigate', target: matched.id, transitionStyle: 'none' }],
            elseActions: [{ kind: 'navigate', target: wrong.id, transitionStyle: 'none' }],
          }],
        }],
      },
    }

    let state = initialPrototype(doc, darkScreen.id)
    // Click Count = Count + 1 inside DarkScreen twice: Dark becomes 102, Light stays 10.
    state = prototypeEvent(doc, state, incBtn.id, 'click')
    let live = prototypeDocument(doc, state)
    expect(variableValue(live.designSystem!, 'count', { theme: 'Dark' })).toBe(101)
    expect(variableValue(live.designSystem!, 'count', { theme: 'Light' })).toBe(10)

    state = prototypeEvent(doc, state, incBtn.id, 'click')
    live = prototypeDocument(doc, state)
    expect(variableValue(live.designSystem!, 'count', { theme: 'Dark' })).toBe(102)
    expect(variableValue(live.designSystem!, 'count', { theme: 'Light' })).toBe(10)

    // Clicking inside LightScreen updates Light to 11 while preserving Dark at 102.
    state = prototypeEvent(doc, state, incLightBtn.id, 'click')
    live = prototypeDocument(doc, state)
    expect(variableValue(live.designSystem!, 'count', { theme: 'Light' })).toBe(11)
    expect(variableValue(live.designSystem!, 'count', { theme: 'Dark' })).toBe(102)

    // Conditional check inside DarkScreen sees Surface == '#111111' and navigates to ScreenB_Matched.
    state = prototypeEvent(doc, state, checkBtn.id, 'click')
    expect(state.current).toBe(matched.id)
  })

  test('prototype color equality normalizes HEX case, RRGGBBAA, and color(srgb ...) while keeping plain strings case-sensitive', () => {
    const read = (id: string) => (id === 'brand' ? '#ff0000' : id === 'alpha' ? '#ff000080' : 'Hello')
    expect(evaluate({ kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'brand' }, right: { kind: 'literal', value: '#FF0000' } }, read, { steps: 0 })).toBe(true)
    expect(evaluate({ kind: 'binary', op: 'ne', left: { kind: 'variable', id: 'brand' }, right: { kind: 'literal', value: '#FF0000' } }, read, { steps: 0 })).toBe(false)
    expect(evaluate({ kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'brand' }, right: { kind: 'literal', value: '#FF0000FF' } }, read, { steps: 0 })).toBe(true)
    expect(evaluate({ kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'brand' }, right: { kind: 'literal', value: 'color(srgb 1 0 0)' } }, read, { steps: 0 })).toBe(true)
    expect(evaluate({ kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'alpha' }, right: { kind: 'literal', value: '#FF000080' } }, read, { steps: 0 })).toBe(true)
    expect(prototypeScalarsEqual('#ff0000', 'color(display-p3 1 0 0)')).toBe(false)
    expect(evaluate({ kind: 'binary', op: 'eq', left: { kind: 'variable', id: 'label' }, right: { kind: 'literal', value: 'hello' } }, read, { steps: 0 })).toBe(false)
  })
})

describe('#6742: Animation timeline blocks all track/keyframe/easing/motionPath mutations on locked layers and locked-ancestor descendants', () => {
  function lockedAnimationFixture() {
    const doc = blank('Locked timeline #6742'); doc.schemaVersion = 42
    const parent = node('frame', 0, 0, 200, 200); parent.name = 'LockedAnimParent'
    const child = node('rectangle', 20, 20, 60, 60); child.name = 'LockedAnimBox'
    parent.children = [child.id]
    doc.nodes = { [parent.id]: parent, [child.id]: child }
    doc.pages[0].children = [parent.id]
    const clip = createClip(doc, doc.pages[0].id, [child.id], false, 'en')
    recordPropertyKeyframe(doc, clip, [child.id], 'opacity', 500, { kind: 'linear' }, false)
    doc.animations = [clip]
    parent.locked = true
    return { doc, parent, child, clipId: clip.id }
  }

  test('animation.ts helpers and Editor transactions reject direct and ancestor-locked track mutations', () => {
    const { doc, child, clipId } = lockedAnimationFixture()
    const editor = makeEditor(doc)

    // Direct helper calls with doc throw.
    const rawClip = structuredClone(doc.animations![0])
    expect(() => moveTrackKeyframeTime(rawClip.tracks[0], 0, 200, rawClip.durationMs, doc)).toThrow(/锁/)
    expect(() => removeTrackKeyframeAt(rawClip.tracks[0], 1, rawClip.durationMs, doc)).toThrow(/锁/)
    expect(() => movePropertyKeyframeTime(rawClip.tracks[0], 'opacity', 0, 400, rawClip.durationMs, doc)).toThrow(/锁/)
    expect(() => removePropertyKeyframeAt(rawClip.tracks[0], 'opacity', 0, rawClip.durationMs, doc)).toThrow(/锁/)
    expect(() => duplicateKeyframeAt(rawClip.tracks[0], 0, rawClip.durationMs, undefined, doc)).toThrow(/锁/)
    expect(() => setKeyframeEasing(rawClip, child.id, 0, { kind: 'linear' }, undefined, doc)).toThrow(/锁/)
    expect(() => setTrackEasing(rawClip, [child.id], { kind: 'linear' }, undefined, doc)).toThrow(/锁/)

    // Editor.change transactions reject even 4-arg helper calls without explicit doc arg!
    expect(editor.change('move', d => {
      const t = d.animations!.find(c => c.id === clipId)!.tracks[0]
      moveTrackKeyframeTime(t, 0, 200, 1000)
    }).status).toBe('rejected')
    expect(editor.change('remove', d => {
      const t = d.animations!.find(c => c.id === clipId)!.tracks[0]
      removeTrackKeyframeAt(t, 1, 1000)
    }).status).toBe('rejected')
    expect(editor.change('kf easing', d => {
      setKeyframeEasing(d.animations!.find(c => c.id === clipId)!, child.id, 0, { kind: 'linear' })
    }).status).toBe('rejected')
    expect(editor.change('track easing', d => {
      setTrackEasing(d.animations!.find(c => c.id === clipId)!, [child.id], { kind: 'linear' })
    }).status).toBe('rejected')
    expect(editor.change('motionPath', d => {
      d.animations!.find(c => c.id === clipId)!.tracks[0].motionPath = {
        points: [{ x: 0, y: 0, outX: 10, outY: 0 }, { x: 50, y: 0, inX: 40, inY: 0 }],
        orientToPath: false,
      }
    }).status).toBe('rejected')

    // Original keyframes remain completely intact.
    const finalTrack = editor.state.doc.animations![0].tracks[0]
    expect(semanticTrackKeyframes(finalTrack).map(k => k.timeMs)).toEqual([0, 1000])
    expect(finalTrack.properties?.opacity?.map(k => k.timeMs)).toEqual([500])
  })

  test('AnimationPanel UI blocks Delete key, context menu writes, easing apply buttons, and motionPath switch on ancestor-locked track', async () => {
    const { doc, child } = lockedAnimationFixture()
    const editor = makeEditor(doc)
    editor.select([child.id])
    await renderEl(<AnimationPanel editor={editor} onPreviewSample={() => {}} onClose={() => {}} />)

    // Focusing keyframe button and pressing Delete does not delete the 1000ms keyframe.
    const kfBtn = host.querySelector<HTMLButtonElement>('button[aria-label="LockedAnimBox 1000ms"]')!
    expect(kfBtn).not.toBeNull()
    await act(async () => {
      kfBtn.focus()
      kfBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
    })
    expect(editor.state.doc.animations![0].tracks[0].keyframes.some(k => k.timeMs === 1000)).toBe(true)

    // Context menu disables delete, duplicate, easing, add keyframe, and delete track items.
    await act(async () => {
      kfBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 50, clientY: 50 }))
    })
    expect(host.querySelector<HTMLButtonElement>('[data-testid="kf-menu-delete"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="kf-menu-duplicate"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="kf-menu-easing-linear"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="track-menu-delete"]')!.disabled).toBe(true)

    // Track/keyframe easing buttons and motionPath checkbox are disabled.
    expect(host.querySelector<HTMLButtonElement>('[data-testid="apply-easing-selected-keyframe"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="apply-easing-all-track"]')!.disabled).toBe(true)
    const motionPathToggle = host.querySelector<HTMLInputElement>('[data-testid="motion-path-controls"] input[type="checkbox"]')!
    expect(motionPathToggle.disabled).toBe(true)
  })
})
