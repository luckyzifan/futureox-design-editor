// @vitest-environment jsdom
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import React, { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { validate_document_json } from './generated/design-kernel/design_kernel'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { DesignTools } from './DesignTools'
import { PrototypePlayer } from './PrototypePlayer'
import { PrototypeVideoLayer } from './PrototypeVideoLayer'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchScrollControls } from './SketchScrollControls'
import { SketchScrollViewportHandles } from './SketchScrollViewportHandles'
import { pruneDeletedPrototypeVariables } from './prototype-player-runtime'
import { initialPrototype, prototypeDocument, prototypeEvent, stepPrototypeFrameState } from './prototype'
import {
  formatPrototypeKeyDisplay,
  normalizePrototypeKey,
  prototypeKeyFromKeyboardEvent,
  prototypeRecordedKey,
} from './prototype-triggers'
import {
  readPrototypeExtendedKey,
  resolvePrototypeInteractionKey,
  writePrototypeInteractionKey,
} from './prototype-key-bindings'
import { useExitingOverlays, type ActiveOverlayRenderSnapshot } from './prototype-overlay-transitions'
import { overlayExitMotionFrames } from './prototype-overlay-motion'
import { sketchViewport, writeSketchViewport } from './sketch-prototype-viewport'
import { bindVariantAxisVariable } from './variant-bindings'
import { readNavigationReactions, writeNavigationReactions } from './plugins/rich-host/prototype-reactions'
import { clearPrototypeModeHandoff } from './prototype-state-sync'
import { ensureKernelLayoutEngine } from './kernel/picking'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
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

function pointerEvent(target: EventTarget, type: string, x: number, y: number, pointerId = 7) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: x,
    clientY: y,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(async () => {
  await ensureKernelLayoutEngine()
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  clearPrototypeModeHandoff()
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
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value() {} })
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value() {} })
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: () => Promise.resolve() })
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: () => {} })
  Object.defineProperty(HTMLMediaElement.prototype, 'load', { configurable: true, value: () => {} })
  if (typeof URL.createObjectURL !== 'function') {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:issue-6673' })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  for (const ed of editors.splice(0)) ed.dispose()
  renderedDocs.length = 0
  clearPrototypeModeHandoff()
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('#6673 Section I.1 & II.2 — Triggers, modifier combos, multi-direction drag, and Sketch gamepad', () => {
  test('keyboard modifier combos & F1-F12/punctuation/navigation keys normalize, pass Rust WASM validation, and match strictly in PrototypePlayer', async () => {
    expect(normalizePrototypeKey('⌘+k')).toBe('Cmd+K')
    expect(normalizePrototypeKey('Shift+Ctrl+f12')).toBe('Ctrl+Shift+F12')
    expect(normalizePrototypeKey('Alt+-')).toBe('Alt+-')
    expect(normalizePrototypeKey('=')).toBe('=')
    expect(normalizePrototypeKey('/')).toBe('/')
    expect(normalizePrototypeKey('Delete')).toBe('Delete')
    expect(normalizePrototypeKey('Home')).toBe('Home')
    expect(normalizePrototypeKey('End')).toBe('End')
    expect(normalizePrototypeKey('PageUp')).toBe('PageUp')
    expect(normalizePrototypeKey('PageDown')).toBe('PageDown')
    expect(formatPrototypeKeyDisplay('Cmd+Shift+K')).toBe('⌘+Shift+K')
    expect(prototypeKeyFromKeyboardEvent({ key: 'å', code: 'KeyA', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, isComposing: false })).toBe('Alt+A')
    expect(prototypeRecordedKey({ key: 'F5', code: 'F5', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false })).toBe('F5')
    expect(prototypeRecordedKey({ key: '-', code: 'Minus', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false })).toBe('-')
    expect(prototypeRecordedKey({ key: 's', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false })).toBeUndefined()

    const doc = blank('Extended Keys')
    doc.schemaVersion = 42
    const home = frame('Home', 0, 0, 320, 480)
    const cmdTarget = frame('CmdTarget', 360, 0, 320, 480)
    const f5Target = frame('F5Target', 720, 0, 320, 480)
    const dashTarget = frame('DashTarget', 1080, 0, 320, 480)
    const trigger = rect('Trigger', 20, 20, 100, 40)
    home.children = [trigger.id]
    doc.nodes = { [home.id]: home, [cmdTarget.id]: cmdTarget, [f5Target.id]: f5Target, [dashTarget.id]: dashTarget, [trigger.id]: trigger }
    doc.pages[0].children = [home.id, cmdTarget.id, f5Target.id, dashTarget.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [trigger.id]: [
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: cmdTarget.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: f5Target.id, transitionStyle: 'none' }] },
          { trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: dashTarget.id, transitionStyle: 'none' }] },
        ],
      },
    }
    expect(writePrototypeInteractionKey(doc, trigger.id, 0, '⌘+K')).toBe(true)
    expect(writePrototypeInteractionKey(doc, trigger.id, 1, 'F5')).toBe(true)
    expect(writePrototypeInteractionKey(doc, trigger.id, 2, '-')).toBe(true)
    expect(readPrototypeExtendedKey(doc, trigger.id, 0)).toBe('Cmd+K')
    expect(resolvePrototypeInteractionKey(doc, trigger.id, doc.prototype.interactions[trigger.id][0], 0)).toBe('Cmd+K')
    assertWasmValid(doc)

    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={home.id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')

    // Plain 'K' must NOT fire 'Cmd+K'.
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(home.id)

    // Cmd+K navigates to CmdTarget.
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(cmdTarget.id)

    // Restart and trigger F5.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    expect(player()?.getAttribute('data-presented-frame')).toBe(home.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F5', code: 'F5', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(f5Target.id)

    // Restart and trigger '-'.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: '-', code: 'Minus', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(dashTarget.id)
  })

  test('DesignTools, CanvasPrototypeInteractionPopover, and SketchInteractionPanel author modifier combos & Sketch Gamepad:0..16 validly', async () => {
    const doc = blank('Key UI Editors')
    doc.schemaVersion = 42
    const home = frame('Home', 0, 0, 320, 480)
    const dest = frame('Dest', 360, 0, 320, 480)
    const btn = rect('Button', 20, 20, 80, 40)
    home.children = [btn.id]
    doc.nodes = { [home.id]: home, [dest.id]: dest, [btn.id]: btn }
    doc.pages[0].children = [home.id, dest.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [btn.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: dest.id, transitionStyle: 'none' }] }],
      },
    }
    const ed = new Editor(doc)
    editors.push(ed)
    ed.select([btn.id])

    function FigmaPanel() {
      useSyncExternalStore(ed.subscribe, ed.snapshot)
      return <DesignTools editor={ed} embedded initialTab="prototype" onClose={() => {}} />
    }
    await act(async () => { root?.render(<FigmaPanel />) })
    const cmdBtn = host.querySelector<HTMLButtonElement>('[data-testid="prototype-key-mod-cmd"]')
    expect(cmdBtn).not.toBeNull()
    await act(async () => { cmdBtn?.click() })
    expect(readPrototypeExtendedKey(ed.state.doc, btn.id, 0)).toBe('Cmd+K')
    assertWasmValid(ed.state.doc)

    // CanvasPrototypeInteractionPopover accepts toggling Alt and writing extended keys.
    const liveInteraction = ed.state.doc.prototype?.interactions[btn.id][0]
    expect(liveInteraction).toBeDefined()
    if (liveInteraction) {
      await act(async () => {
        root?.render(
          <CanvasPrototypeInteractionPopover
            editor={ed}
            link={{
              id: `${btn.id}:0:0`,
              sourceId: btn.id,
              targetId: dest.id,
              from: { x: 100, y: 40 },
              to: { x: 360, y: 40 },
              c1: { x: 180, y: 40 },
              c2: { x: 280, y: 40 },
              offPage: false,
            }}
            interaction={liveInteraction}
            action={liveInteraction.actions[0]}
            sourceId={btn.id}
            eventIdx={0}
            actionIdx={0}
            document={ed.state.doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            uiMode="figma"
            rulers={false}
            locale="en"
            onClose={() => {}}
          />,
        )
      })
    }
    const popoverAlt = host.querySelector<HTMLButtonElement>('[data-testid="prototype-key-mod-alt"]')
    expect(popoverAlt).not.toBeNull()
    await act(async () => { popoverAlt?.click() })
    expect(readPrototypeExtendedKey(ed.state.doc, btn.id, 0)).toBe('Cmd+Alt+K')
    assertWasmValid(ed.state.doc)

    // SketchInteractionPanel exposes Gamepad:0..16 input and commits valid Gamepad:5.
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    function SketchPanel() {
      const s = useSyncExternalStore(ed.subscribe, ed.snapshot)
      return (
        <PendingEditContext.Provider value={ed}>
          <SketchInteractionPanel editor={ed} doc={s.doc} selection={s.selection} armed={false} floating />
        </PendingEditContext.Provider>
      )
    }
    await act(async () => { root?.render(<SketchPanel />) })
    const padInput = host.querySelector<HTMLInputElement>('[data-testid="sketch-gamepad-button"]')
    expect(padInput).not.toBeNull()
    await act(async () => {
      if (padInput) {
        setInputValue(padInput, '5')
        padInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
      }
    })
    expect(ed.state.doc.prototype?.interactions[btn.id][0].key).toBe('Gamepad:5')
    expect(readPrototypeExtendedKey(ed.state.doc, btn.id, 0)).toBeUndefined()
    assertWasmValid(ed.state.doc)
  })

  test('multi-direction On drag branching on the same layer dispatches left -> B, right -> C, up -> D', async () => {
    const doc = blank('Multi Drag Branch')
    doc.schemaVersion = 42
    const frameA = frame('FrameA', 0, 0, 320, 480)
    const frameB = frame('FrameB', 400, 0, 320, 480)
    const frameC = frame('FrameC', 800, 0, 320, 480)
    const frameD = frame('FrameD', 1200, 0, 320, 480)
    const card = rect('SwipeCard', 40, 120, 240, 240)
    frameA.children = [card.id]
    doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [frameC.id]: frameC, [frameD.id]: frameD, [card.id]: card }
    doc.pages[0].children = [frameA.id, frameB.id, frameC.id, frameD.id]
    doc.prototype = {
      startNode: frameA.id,
      interactions: {
        [card.id]: [
          { trigger: 'drag', actions: [{ kind: 'navigate', target: frameB.id, transitionStyle: 'push-left', durationMs: 250 }] },
          { trigger: 'drag', actions: [{ kind: 'navigate', target: frameC.id, transitionStyle: 'push-right', durationMs: 250 }] },
          { trigger: 'drag', actions: [{ kind: 'navigate', target: frameD.id, transitionStyle: 'push-top', durationMs: 250 }] },
        ],
      },
    }
    assertWasmValid(doc)

    const dragCard = async (dx: number, dy: number) => {
      const btn = host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${card.id}"]`)
      expect(btn).not.toBeNull()
      if (!btn) return
      await act(async () => { pointerEvent(btn, 'pointerdown', 200, 200) })
      await act(async () => { pointerEvent(btn, 'pointermove', 200 + dx, 200 + dy) })
      await act(async () => { pointerEvent(btn, 'pointerup', 200 + dx, 200 + dy) })
    }

    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={frameA.id} onClose={() => {}} />) })
    const currentFrame = () => host.querySelector<HTMLElement>('.prototype-player')?.getAttribute('data-presented-frame')

    // Drag left -> Frame B
    await dragCard(-160, 0)
    expect(currentFrame()).toBe(frameB.id)

    // Restart and drag right -> Frame C
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    expect(currentFrame()).toBe(frameA.id)
    await dragCard(160, 0)
    expect(currentFrame()).toBe(frameC.id)

    // Restart and drag up -> Frame D
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    expect(currentFrame()).toBe(frameA.id)
    await dragCard(0, -200)
    expect(currentFrame()).toBe(frameD.id)
  })
})

describe('#6673 scoped mode switches', () => {
  function fixture() {
    const doc = blank('Scoped modes')
    doc.schemaVersion = 44
    const system = doc.designSystem = emptySystem()
    system.collections.size = { name: 'Size', modes: ['Small', 'Large'], defaultMode: 'Small' }
    system.activeModes.size = 'Small'
    system.variables.w = { name: 'Width', kind: 'number', collection: 'size', values: { Small: 60, Large: 120 } }
    const home = frame('Home', 0, 0, 420, 300)
    const next = frame('Next', 500, 0, 420, 300)
    const card = frame('Card', 10, 10, 180, 120)
    const meter = rect('Meter', 0, 0, 60, 30)
    const peer = rect('Peer', 220, 10, 60, 30)
    const button = rect('Large', 20, 180, 80, 30)
    const reset = rect('Small', 120, 180, 80, 30)
    meter.bindings = { width: 'w' }
    peer.bindings = { width: 'w' }
    card.children = [meter.id]
    home.children = [card.id, peer.id, button.id, reset.id]
    doc.nodes = Object.fromEntries([home, next, card, meter, peer, button, reset].map(n => [n.id, n]))
    doc.pages[0].children = [home.id, next.id]
    const mode = (targetVariableModeId: string) => ({
      kind: 'set-variable' as const, targetVariableSetId: 'size', targetVariableModeId, targetNodeId: card.id,
    })
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [button.id]: [{ trigger: 'click', actions: [mode('Large')] }],
        [reset.id]: [{ trigger: 'click', actions: [mode('Small')] }],
        [peer.id]: [{ trigger: 'while-hovering', actions: [mode('Large')], endActions: [mode('Small')] }],
      },
    }
    assertWasmValid(doc)
    return { doc, home, next, card, meter, peer, button, reset, system }
  }

  test('refreshes the layout immediately without changing a sibling or the authored frame', async () => {
    const { doc, home, meter, peer, button, reset, card } = fixture()
    const widths = () => [meter, peer].map(n => renderedDocs.at(-1)?.nodes[n.id]?.width)
    const click = async (id: string) => {
      await act(async () => { host.querySelector<HTMLButtonElement>(`[data-prototype-owner="${id}"]`)!.click() })
    }
    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={home.id} onClose={() => {}} />) })
    expect(widths()).toEqual([60, 60])
    await click(button.id)
    expect(widths()).toEqual([120, 60])
    await click(reset.id)
    expect(widths()).toEqual([60, 60])
    expect(card.variableModes).toBeUndefined()
  })

  test('keeps independent mode maps on frame steps and resets them on restart', () => {
    const { doc, home, next, card, button } = fixture()
    const changed = prototypeEvent(doc, initialPrototype(doc), button.id, 'click')
    const away = stepPrototypeFrameState(doc, changed, initialPrototype(doc, next.id))
    const back = stepPrototypeFrameState(doc, away, initialPrototype(doc, home.id))
    expect(back.nodeVariableModes?.[card.id]?.size).toBe('Large')
    expect(back.nodeVariableModes?.[card.id]).not.toBe(changed.nodeVariableModes?.[card.id])
    expect(initialPrototype(doc).nodeVariableModes).toBeUndefined()
  })

  test('runs scoped end actions when frame steps interrupt a hover', () => {
    const { doc, next, card, peer } = fixture()
    const hover = prototypeEvent(doc, initialPrototype(doc), peer.id, 'while-hovering')
    const away = stepPrototypeFrameState(doc, hover, initialPrototype(doc, next.id))
    expect(hover.nodeVariableModes?.[card.id]?.size).toBe('Large')
    expect(away.nodeVariableModes?.[card.id]?.size).toBe('Small')
  })

  test('prunes only stale scoped overrides on live edits without mutating the session', () => {
    const { doc, home, card, button, system } = fixture()
    const state = prototypeEvent(doc, initialPrototype(doc), button.id, 'click')
    expect(pruneDeletedPrototypeVariables(state, doc)).toBe(state)
    const stale: typeof state = { ...state, nodeVariableModes: {
      [home.id]: { size: 'Small', deleted: 'Small' }, [card.id]: { size: 'Large' }, removed: { size: 'Small' },
    } }
    system.collections.size.modes = ['Small']
    const cleaned = pruneDeletedPrototypeVariables(stale, doc)
    expect(cleaned.nodeVariableModes).toEqual({ [home.id]: { size: 'Small' } })
    expect(pruneDeletedPrototypeVariables(cleaned, doc)).toBe(cleaned)
    expect(stale.nodeVariableModes?.[card.id]?.size).toBe('Large')
  })

  test('updates replacing instance root modes without mutating the stored override', () => {
    const { doc, home, card, button, system } = fixture()
    system.collections.lang = { name: 'Language', modes: ['EN'], defaultMode: 'EN' }
    const template = frame('Control', 0, -200, 80, 30)
    template.component = { variants: {}, properties: {} }
    doc.nodes[template.id] = template
    doc.pages[0].children.push(template.id)
    const control = frame('Control', 0, 240, 80, 30)
    const variableModes = { size: 'Small', lang: 'EN' }
    control.instance = { componentId: template.id, overrides: { $root: { variableModes } }, propertyValues: {} }
    doc.nodes[control.id] = control
    home.children.push(control.id)
    doc.prototype!.interactions[button.id][0].actions[0].targetNodeId = control.id
    assertWasmValid(doc)
    const state = prototypeEvent(doc, initialPrototype(doc), button.id, 'click')
    const live = prototypeDocument(doc, state)
    expect(live.nodes[control.id].instance?.overrides.$root.variableModes).toEqual({ size: 'Large', lang: 'EN' })
    expect(doc.nodes[control.id].instance?.overrides.$root.variableModes).toEqual({ size: 'Small', lang: 'EN' })
    expect(live.nodes[card.id].variableModes).toBeUndefined()
  })

  test('resolves bound variants in the new scope and preserves explicit states outside it', () => {
    const { doc, home, card, button, reset, system } = fixture()
    system.variables.tone = { name: 'Tone', kind: 'string', collection: 'size', values: { Small: 'Primary', Large: 'Danger' } }
    const set = node('section', 0, -200, 240, 100)
    set.componentSet = true
    const primary = frame('Tone=Primary', 0, 0, 80, 30)
    const danger = frame('Tone=Danger', 100, 0, 80, 30)
    primary.component = { variants: { Tone: 'Primary' }, properties: {} }
    danger.component = { variants: { Tone: 'Danger' }, properties: {} }
    set.children = [primary.id, danger.id]
    doc.pages[0].children.push(set.id)
    for (const n of [set, primary, danger]) doc.nodes[n.id] = n
    const addButton = (parent: typeof home, y: number) => {
      const item = frame('Button', 0, y, 80, 30)
      item.instance = { componentId: primary.id, overrides: {}, propertyValues: {} }
      doc.nodes[item.id] = item
      parent.children.push(item.id)
      bindVariantAxisVariable(doc, item.id, 'Tone', 'tone')
      return item.id
    }
    const local = addButton(card, 40)
    const sibling = addButton(home, 230)
    const pinned = addButton(card, 80)
    doc.nodes[pinned].variableModes = { size: 'Small' }
    assertWasmValid(doc)
    const instanceStates = { [local]: primary.id, [sibling]: danger.id, [pinned]: danger.id }
    const changed = prototypeEvent(doc, { ...initialPrototype(doc), instanceStates }, button.id, 'click')
    const rendered = prototypeDocument(doc, changed)
    expect(rendered.nodes[local].instance?.componentId).toBe(danger.id)
    expect(changed.instanceStates).toEqual({ [sibling]: danger.id, [pinned]: danger.id })
    expect(rendered.nodes[sibling].instance?.componentId).toBe(danger.id)
    const back = prototypeEvent(doc, changed, reset.id, 'click')
    expect(prototypeDocument(doc, back).nodes[local].instance?.componentId).toBe(primary.id)
    expect(instanceStates[local]).toBe(primary.id)
  })
})

describe('#6673 Section I.2, I.3 & II.3 — Overlay exit/swap animations, cross-frame component state, variant bindings, Sketch visibility fade', () => {
  test('overlay close and swap-overlay animate exiting overlays without breaking #6188 active overlay semantics', async () => {
    vi.useFakeTimers()
    const exitCloseFrames = overlayExitMotionFrames({
      style: 'move-in-top',
      easing: 'linear',
      offsets: { left: -200, right: 200, top: -150, bottom: 150 },
      mode: 'close',
      samples: 2,
    })
    expect(exitCloseFrames[0]).toEqual({ transform: 'translate(0px, 0px)' })
    expect(exitCloseFrames[2]).toEqual({ transform: 'translate(0px, 150px)' })

    const exitSwapPush = overlayExitMotionFrames({
      style: 'push-left',
      easing: 'linear',
      offsets: { left: -200, right: 200, top: -150, bottom: 150 },
      mode: 'swap',
      samples: 2,
    })
    expect(exitSwapPush[0]).toEqual({ transform: 'translate(0px, 0px)' })
    expect(exitSwapPush[2]).toEqual({ transform: 'translate(-200px, 0px)' })

    const doc = blank('Overlay Exit & Swap')
    doc.schemaVersion = 42
    const home = frame('Home', 0, 0, 400, 300)
    const openA = rect('Open A', 20, 20, 100, 30)
    const openInstant = rect('Open Instant', 140, 20, 100, 30)
    home.children = [openA.id, openInstant.id]
    const ovA = frame('OverlayA', 460, 0, 220, 160)
    const swapBtn = rect('Swap To B', 10, 10, 80, 30)
    const closeBtn = rect('Close A', 10, 50, 80, 30)
    ovA.children = [swapBtn.id, closeBtn.id]
    const ovB = frame('OverlayB', 720, 0, 220, 160)
    const closeB = rect('Close B', 10, 10, 80, 30)
    ovB.children = [closeB.id]
    doc.nodes = {
      [home.id]: home, [openA.id]: openA, [openInstant.id]: openInstant,
      [ovA.id]: ovA, [swapBtn.id]: swapBtn, [closeBtn.id]: closeBtn,
      [ovB.id]: ovB, [closeB.id]: closeB,
    }
    doc.pages[0].children = [home.id, ovA.id, ovB.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [openA.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: ovA.id, transitionStyle: 'move-in-top', durationMs: 250 }] }],
        [openInstant.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: ovA.id, transitionStyle: 'none', durationMs: 0 }] }],
        [swapBtn.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: ovB.id, transitionStyle: 'push-left', durationMs: 240 }] }],
        [closeBtn.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
        [closeB.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
      },
    }
    assertWasmValid(doc)

    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={home.id} onClose={() => {}} />) })

    // Open Overlay A -> Swap to Overlay B -> exiting Overlay A mounts simultaneously with active Overlay B.
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open A"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Swap To B"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)
    expect(host.querySelector(`[data-prototype-overlay="${ovB.id}"]`)).not.toBeNull()
    const swapExit = host.querySelector<HTMLElement>('[data-testid="prototype-exiting-overlay"]')
    expect(swapExit?.getAttribute('data-exiting-overlay')).toBe(ovA.id)
    expect(swapExit?.getAttribute('data-exit-mode')).toBe('swap')
    expect(swapExit?.getAttribute('data-exit-motion-style')).toBe('push-left')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(host.querySelector('[data-testid="prototype-exiting-overlay"]')).toBeNull()

    // #6188: unbound Escape in Present mode still preserves Overlay B.
    await act(async () => {
      host.querySelector<HTMLElement>('.prototype-player')?.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(1)

    // Close Overlay B -> active overlay unmounts immediately while non-interactive close exit layer animates out.
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Close B"]')?.click() })
    expect(host.querySelectorAll('.prototype-overlay')).toHaveLength(0)
    const closeExit = host.querySelector<HTMLElement>('[data-testid="prototype-exiting-overlay"]')
    expect(closeExit?.getAttribute('data-exiting-overlay')).toBe(ovB.id)
    expect(closeExit?.getAttribute('data-exit-mode')).toBe('close')
    expect(closeExit?.style.pointerEvents).toBe('none')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(host.querySelector('[data-testid="prototype-exiting-overlay"]')).toBeNull()

    // Instant overlay closes with 0ms (no exiting layer).
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open Instant"]')?.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Close A"]')?.click() })
    expect(host.querySelector('[data-testid="prototype-exiting-overlay"]')).toBeNull()
  })

  test.each(['swap', 'reopen', 'restart'])('interrupted overlay exits retire on %s in the same frame', async scenario => {
    vi.useFakeTimers()
    const doc = blank('Interrupted overlays')
    doc.schemaVersion = 44
    const home = frame('Home', 0, 0, 400, 340)
    const open = rect('Open', 20, 20, 80, 40)
    const instant = rect('Instant', 20, 80, 80, 40)
    const a = frame('A', 420, 0, 220, 160)
    const b = frame('B', 660, 0, 220, 160)
    const swap = rect('Swap', 20, 20, 80, 40)
    const back = rect('Return', 20, 20, 80, 40)
    home.children = [open.id, instant.id]
    a.children = [swap.id]
    b.children = [back.id]
    for (const n of [home, open, instant, a, b, swap, back]) doc.nodes[n.id] = n
    doc.pages[0].children = [home.id, a.id, b.id]
    doc.prototype = { startNode: home.id, interactions: {
      [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: a.id, transitionStyle: 'dissolve', durationMs: 500 }] }],
      [instant.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: a.id, transitionStyle: 'none', durationMs: 0 }] }],
      [swap.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: b.id, transitionStyle: 'move-out-left', durationMs: 300 }] }],
      [back.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: a.id, transitionStyle: 'push-right', durationMs: 700 }] }],
    } }
    assertWasmValid(doc)
    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={home.id} onClose={() => {}} />) })
    const click = async (id: string) => {
      await act(async () => { host.querySelector<HTMLButtonElement>(`[data-prototype-owner="${id}"]`)!.click() })
    }
    const exiting = () => [...host.querySelectorAll<HTMLElement>('[data-exiting-overlay]')].map(el => el.dataset.exitingOverlay)
    await click(open.id)
    if (scenario === 'swap') {
      await click(swap.id)
      expect(exiting()).toEqual([a.id])
      await click(back.id)
      expect(exiting()).toEqual([b.id])
      await act(async () => { await vi.advanceTimersByTimeAsync(350) })
      expect(exiting()).toEqual([b.id])
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    } else if (scenario === 'restart') {
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')!.click() })
      expect(host.querySelector('[data-prototype-overlay]')).toBeNull()
    } else {
      await act(async () => { host.querySelector<HTMLElement>('[data-prototype-overlay]')!.click() })
      expect(exiting()).toEqual([a.id])
      await click(instant.id)
      expect(host.querySelector('[data-prototype-overlay]')?.getAttribute('data-prototype-overlay')).toBe(a.id)
    }
    expect(exiting()).toEqual([])
  })

  test('exit timers are bounded by stack depth and independent across levels', async () => {
    vi.useFakeTimers()
    const doc = blank('Stacked panels')
    const entry = (id: string, index: number, serial: number): ActiveOverlayRenderSnapshot => ({
      id, index, pageId: doc.pages[0].id, document: doc, box: { x: 0, y: 0, width: 100, height: 100 },
      left: 0, top: 0, zIndex: index + 4, transparent: false, sketch: false, backdrop: 'transparent',
      motion: { style: 'dissolve', duration: 1000, serial },
    })
    function Harness({ layers }: { layers: ActiveOverlayRenderSnapshot[] }) {
      const { exitingOverlays } = useExitingOverlays({ currentFrame: 'home', activeOverlays: layers })
      return <>{exitingOverlays.map(item => <span key={item.key}>{item.mode}-{item.id}</span>)}</>
    }
    const render = async (...layers: ActiveOverlayRenderSnapshot[]) => {
      await act(async () => { root?.render(<Harness layers={layers} />) })
      return [...host.querySelectorAll('span')].map(el => el.textContent).sort()
    }
    let base = entry('first', 0, 1)
    const top = entry('second', 1, 2)
    await render(base, top)
    const idle = vi.getTimerCount()
    expect(await render(base)).toEqual(['close-second'])
    for (let i = 0; i < 20; i++) {
      const next = entry('replacement' + i, 0, i + 3)
      expect(await render(next)).toEqual(['close-second', 'swap-' + base.id])
      expect(vi.getTimerCount()).toBe(idle + 2)
      base = next
    }
    expect(await render(base, entry('third', 1, 23))).toEqual(['swap-replacement18'])
    expect(vi.getTimerCount()).toBe(idle + 1)
    vi.spyOn(window, 'matchMedia').mockReturnValue({ ...window.matchMedia(''), matches: true })
    expect(await render(base)).toEqual([])
    expect(vi.getTimerCount()).toBe(idle)
  })

  test('ending a lower hold closes only its overlay when the next one moves down the stack', async () => {
    vi.useFakeTimers()
    const doc = blank('Stack')
    const panel: ActiveOverlayRenderSnapshot = {
      id: 'held', index: 0, pageId: doc.pages[0].id, document: doc, box: { x: 0, y: 0, width: 100, height: 100 },
      left: 0, top: 0, zIndex: 4, transparent: false, sketch: false, backdrop: 'transparent',
      motion: { style: 'dissolve', duration: 500, serial: 1 },
    }
    const top = { ...panel, id: 'pinned', motion: { ...panel.motion!, serial: 2 } }
    function Harness({ hold }: { hold: boolean }) {
      const { exitingOverlays } = useExitingOverlays({
        currentFrame: 'home', activeOverlays: hold ? [panel, { ...top, index: 1, zIndex: 5 }] : [top],
      })
      return <>{exitingOverlays.map(item => <span key={item.key}>{item.mode}-{item.id}</span>)}</>
    }
    await act(async () => { root?.render(<Harness hold />) })
    await act(async () => { root?.render(<Harness hold={false} />) })
    expect(host.textContent).toBe('close-held')
  })

  test('cross-frame interactive component state preserves variant across matching frames unless reset is requested', () => {
    const doc = blank('Cross Frame State')
    doc.schemaVersion = 42
    const set = node('section', 0, -200, 220, 80)
    set.componentSet = true
    set.name = 'ToggleSet'
    const off = frame('State=Off', 8, 8, 60, 32)
    off.component = { variants: { State: 'Off' }, properties: {} }
    const on = frame('State=On', 80, 8, 60, 32)
    on.component = { variants: { State: 'On' }, properties: {} }
    set.children = [off.id, on.id]

    const screenA = frame('ScreenA', 0, 0, 320, 300)
    const toggleA = frame('ThemeSwitch', 20, 20, 60, 32)
    toggleA.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
    const goB = rect('GoB', 20, 80, 100, 30)
    const goBReset = rect('GoBReset', 140, 80, 100, 30)
    screenA.children = [toggleA.id, goB.id, goBReset.id]

    const screenB = frame('ScreenB', 380, 0, 320, 300)
    const toggleB = frame('ThemeSwitch', 20, 20, 60, 32)
    toggleB.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
    const goA = rect('GoA', 20, 80, 100, 30)
    screenB.children = [toggleB.id, goA.id]

    doc.nodes = Object.fromEntries([set, off, on, screenA, toggleA, goB, goBReset, screenB, toggleB, goA].map(n => [n.id, n]))
    doc.pages[0].children = [set.id, screenA.id, screenB.id]
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [off.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: on.id, transitionStyle: 'none' }] }],
        [on.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: off.id, transitionStyle: 'none' }] }],
        [goB.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'none' }] }],
        [goBReset.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'none', transitionResetInteractiveComponents: true }] }],
        [goA.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenA.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    let state = initialPrototype(doc, screenA.id)
    state = prototypeEvent(doc, state, toggleA.id, 'click')
    expect(state.instanceStates?.[toggleA.id]).toBe(on.id)

    // Navigate A -> B preserves ThemeSwitch = On on Screen B.
    state = prototypeEvent(doc, state, goB.id, 'click')
    expect(state.current).toBe(screenB.id)
    expect(state.instanceStates?.[toggleB.id]).toBe(on.id)
    expect(prototypeDocument(doc, state).nodes[toggleB.id].instance?.componentId).toBe(on.id)

    // Toggle Off on Screen B -> Navigate B -> A propagates Off back to Screen A.
    state = prototypeEvent(doc, state, toggleB.id, 'click')
    expect(state.instanceStates?.[toggleB.id]).toBe(off.id)
    state = prototypeEvent(doc, state, goA.id, 'click')
    expect(state.instanceStates?.[toggleA.id]).toBe(off.id)

    // Toggle On again, then navigate with transitionResetInteractiveComponents: true -> Screen B resets to Off.
    state = prototypeEvent(doc, state, toggleA.id, 'click')
    state = prototypeEvent(doc, state, goBReset.id, 'click')
    expect(state.instanceStates?.[toggleB.id]).toBeUndefined()
    expect(prototypeDocument(doc, state).nodes[toggleB.id].instance?.componentId).toBe(off.id)
  })

  test('component variant property variable binding (string & boolean) swaps rendered variant at runtime', () => {
    const doc = blank('Variant Variable Binding')
    doc.schemaVersion = 42
    doc.designSystem = emptySystem()
    doc.designSystem.collections.ui = { name: 'UI', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.ui = 'Default'
    doc.designSystem.variables.vTone = { name: 'Tone', kind: 'string', collection: 'ui', values: { Default: 'Primary' } }
    doc.designSystem.variables.vActive = { name: 'Active', kind: 'boolean', collection: 'ui', values: { Default: false } }

    const set = node('section', 0, -240, 300, 120)
    set.componentSet = true
    set.name = 'ButtonSet'
    const vPrimOff = frame('Tone=Primary, Active=False', 8, 8, 80, 32)
    vPrimOff.component = { variants: { Tone: 'Primary', Active: 'False' }, properties: {} }
    const vDangerOff = frame('Tone=Danger, Active=False', 96, 8, 80, 32)
    vDangerOff.component = { variants: { Tone: 'Danger', Active: 'False' }, properties: {} }
    const vDangerOn = frame('Tone=Danger, Active=True', 184, 8, 80, 32)
    vDangerOn.component = { variants: { Tone: 'Danger', Active: 'True' }, properties: {} }
    set.children = [vPrimOff.id, vDangerOff.id, vDangerOn.id]

    const screen = frame('Screen', 0, 0, 360, 300)
    const inst = frame('ActionButton', 20, 20, 80, 32)
    inst.instance = { componentId: vPrimOff.id, overrides: {}, propertyValues: {} }
    const setDanger = rect('SetDanger', 20, 80, 100, 30)
    const setActive = rect('SetActive', 140, 80, 100, 30)
    screen.children = [inst.id, setDanger.id, setActive.id]
    doc.nodes = Object.fromEntries([set, vPrimOff, vDangerOff, vDangerOn, screen, inst, setDanger, setActive].map(n => [n.id, n]))
    doc.pages[0].children = [set.id, screen.id]
    bindVariantAxisVariable(doc, inst.id, 'Tone', 'vTone')
    bindVariantAxisVariable(doc, inst.id, 'Active', 'vActive')
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [setDanger.id]: [{ trigger: 'click', actions: [{ kind: 'set-variable', target: 'vTone', value: 'Danger' }] }],
        [setActive.id]: [{ trigger: 'click', actions: [{ kind: 'set-variable', target: 'vActive', value: true }] }],
      },
    }
    assertWasmValid(doc)

    let state = initialPrototype(doc, screen.id)
    expect(prototypeDocument(doc, state).nodes[inst.id].instance?.componentId).toBe(vPrimOff.id)

    state = prototypeEvent(doc, state, setDanger.id, 'click')
    expect(prototypeDocument(doc, state).nodes[inst.id].instance?.componentId).toBe(vDangerOff.id)

    state = prototypeEvent(doc, state, setActive.id, 'click')
    expect(prototypeDocument(doc, state).nodes[inst.id].instance?.componentId).toBe(vDangerOn.id)
  })

  test('Sketch layer visibility toggle animates smoothly with dissolve transition', () => {
    const doc = blank('Sketch Visibility Fade')
    doc.schemaVersion = 42
    const screen = frame('Screen', 0, 0, 320, 480)
    const toggle = rect('ToggleBtn', 20, 20, 100, 40)
    const badge = rect('Badge', 20, 100, 80, 40)
    screen.children = [toggle.id, badge.id]
    doc.nodes = { [screen.id]: screen, [toggle.id]: toggle, [badge.id]: badge }
    doc.pages[0].children = [screen.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [toggle.id]: [{ trigger: 'click', actions: [{ kind: 'set-visibility', target: badge.id, value: 'toggle' }] }],
      },
    }
    assertWasmValid(doc)

    let state = initialPrototype(doc, screen.id, undefined, true)
    state = prototypeEvent(doc, state, toggle.id, 'click')
    expect(state.layerVisibility?.[badge.id]).toBe(false)
    expect(state.visibilityTransition?.root).toBe(screen.id)
    expect(state.transitionStyle).toBe('dissolve')
    expect(state.transitionMs).toBe(200)
  })
})

describe('#6673 Section I.4, II.1, II.3 & #7271 — Presentation UX, Shortcuts Toggle, Mode Handoff, Video/Audio & Sketch Preview', () => {
  test('sidebar renders flow.description, custom background picker updates stage & tone, and Space/N/P navigate without clobbering bound keys', async () => {
    const doc = blank('Presentation UX')
    doc.schemaVersion = 42
    const f1 = frame('Step 1', 0, 0, 400, 300)
    const f2 = frame('Step 2', 440, 0, 400, 300)
    const f3 = frame('Step 3', 880, 0, 400, 300)
    const toF2 = rect('ToStep2', 10, 10, 40, 40)
    const toF3 = rect('ToStep3', 10, 10, 40, 40)
    const keyBound = rect('BoundN', 10, 10, 40, 40)
    f1.children = [toF2.id]
    f2.children = [toF3.id]
    f3.children = [keyBound.id]
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3, [toF2.id]: toF2, [toF3.id]: toF3, [keyBound.id]: keyBound }
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.prototype = {
      flows: [{ id: 'flow-main', name: 'Checkout', startNode: f1.id, description: 'End-to-end checkout walkthrough' }],
      interactions: {
        [toF2.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'none' }] }],
        [toF3.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f3.id, transitionStyle: 'none' }] }],
        [keyBound.id]: [{ trigger: 'key', key: 'N', actions: [{ kind: 'navigate', target: f1.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={f1.id} pageId={doc.pages[0].id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')

    // Sidebar displays flow.description.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-sidebar-toggle"]')?.click() })
    const desc = host.querySelector<HTMLElement>('[data-testid="prototype-flow-description"]')
    expect(desc?.textContent).toBe('End-to-end checkout walkthrough')

    // Custom background color picker alongside the 5 presets.
    const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')
    if (options) options.open = true
    const colorButton = host.querySelector<HTMLButtonElement>('[data-testid="prototype-stage-custom-color"]')
    expect(colorButton?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(host.querySelector('input[type="color"]')).toBeNull()
    const colorInput = host.querySelector<HTMLInputElement>('[data-testid="prototype-stage-custom-color-hex"]')
    expect(colorInput).not.toBeNull()
    await act(async () => { if (colorInput) setInputValue(colorInput, '#f0f4ff') })
    expect(player()?.dataset.stageTone).toBe('light')
    expect(host.querySelector<HTMLElement>('.prototype-present-stage')?.style.background).toBe('rgb(240, 244, 255)')
    await act(async () => { if (colorInput) setInputValue(colorInput, '#101828') })
    expect(player()?.dataset.stageTone).toBe('dark')
    if (options) options.open = false

    // Space -> Step 2, N -> Step 3, P -> Step 2, N -> Step 3, then bound 'N' on Step 3 jumps back to Step 1!
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(f2.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(f3.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(f2.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(f3.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(f1.id)
  })

  test('#7271 Enable Figma shortcuts toggle disables built-in navigation shortcuts while preserving controls, hotspots, and authored key triggers', async () => {
    const doc = blank('Checkout #7271')
    doc.schemaVersion = 42
    const cart = frame('Cart', 0, 0, 400, 300)
    const middle = frame('Shipping', 440, 0, 400, 300)
    const success = frame('Success', 880, 0, 400, 300)
    const expressPay = rect('Express Pay', 20, 20, 120, 40)
    cart.children = [expressPay.id]
    const authoredKey = rect('SecretHome', 20, 20, 80, 40)
    success.children = [authoredKey.id]
    doc.nodes = {
      [cart.id]: cart, [middle.id]: middle, [success.id]: success,
      [expressPay.id]: expressPay, [authoredKey.id]: authoredKey,
    }
    doc.pages[0].children = [cart.id, middle.id, success.id]
    doc.prototype = {
      startNode: cart.id,
      interactions: {
        [expressPay.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: success.id, transitionStyle: 'none' }] }],
        [authoredKey.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: middle.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={cart.id} pageId={doc.pages[0].id} onClose={() => {}} />) })
    const player = () => host.querySelector<HTMLElement>('.prototype-player')

    // 1. Click hotspot on Cart -> jump directly to Success (skipping Middle).
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Express Pay"]')?.click() })
    expect(player()?.getAttribute('data-presented-frame')).toBe(success.id)

    // 2. Open Options -> Advanced settings -> disable Enable Figma shortcuts.
    const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')
    if (options) options.open = true
    const toggle = host.querySelector<HTMLInputElement>('[data-testid="prototype-enable-shortcuts"]')
    expect(toggle?.checked).toBe(true)
    await act(async () => { toggle?.click() })
    expect(toggle?.checked).toBe(false)
    expect(player()?.getAttribute('data-figma-shortcuts')).toBe('false')
    if (options) options.open = false

    // 3. Pressing ArrowLeft / P / R stays on Success!
    for (const ev of [
      { key: 'ArrowLeft', code: 'ArrowLeft' },
      { key: 'p', code: 'KeyP' },
      { key: 'r', code: 'KeyR' },
    ]) {
      await act(async () => {
        player()?.dispatchEvent(new window.KeyboardEvent('keydown', { ...ev, bubbles: true, cancelable: true }))
      })
      expect(player()?.getAttribute('data-presented-frame')).toBe(success.id)
    }

    // 4. On-screen Previous frame button still returns to Cart!
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-prev-frame"]')?.click() })
    expect(player()?.getAttribute('data-presented-frame')).toBe(cart.id)

    // 5. Click hotspot again -> authored prototype key trigger 'K' STILL works when Figma shortcuts are disabled.
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Express Pay"]')?.click() })
    expect(player()?.getAttribute('data-presented-frame')).toBe(success.id)
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(middle.id)

    // 6. Re-enable Enable Figma shortcuts -> ArrowLeft returns to previous visited screen!
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Express Pay"]')?.click() })
    expect(player()?.getAttribute('data-presented-frame')).toBe(success.id)
    if (options) options.open = true
    await act(async () => { host.querySelector<HTMLInputElement>('[data-testid="prototype-enable-shortcuts"]')?.click() })
    expect(host.querySelector<HTMLInputElement>('[data-testid="prototype-enable-shortcuts"]')?.checked).toBe(true)
    if (options) options.open = false
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-presented-frame')).toBe(cart.id)
  })

  test('toggling between inline mini preview and fullscreen presentation preserves variables, scroll offset, and interactive component states across remount', async () => {
    const doc = blank('Mode Handoff')
    doc.schemaVersion = 42
    doc.designSystem = emptySystem()
    doc.designSystem.collections.c1 = { name: 'State', modes: ['Default'], defaultMode: 'Default' }
    doc.designSystem.activeModes.c1 = 'Default'
    doc.designSystem.variables.vCount = { name: 'Count', kind: 'number', collection: 'c1', values: { Default: 0 } }

    const set = node('section', 0, -200, 200, 80)
    set.componentSet = true
    const off = frame('State=Off', 8, 8, 60, 32)
    off.component = { variants: { State: 'Off' }, properties: {} }
    const on = frame('State=On', 80, 8, 60, 32)
    on.component = { variants: { State: 'On' }, properties: {} }
    set.children = [off.id, on.id]

    const home = frame('Home', 0, 0, 320, 300)
    home.prototypeOverflow = 'vertical'
    const tallBody = rect('Body', 0, 0, 320, 900)
    const incBtn = rect('Increment', 20, 20, 80, 30)
    const toggle = frame('Switch', 120, 20, 60, 32)
    toggle.instance = { componentId: off.id, overrides: {}, propertyValues: {} }
    home.children = [tallBody.id, incBtn.id, toggle.id]
    doc.nodes = Object.fromEntries([set, off, on, home, tallBody, incBtn, toggle].map(n => [n.id, n]))
    doc.pages[0].children = [set.id, home.id]
    doc.prototype = {
      startNode: home.id,
      interactions: {
        [incBtn.id]: [{
          trigger: 'click',
          actions: [{ kind: 'set-variable', target: 'vCount', value: 42 }],
        }],
        [off.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: on.id, transitionStyle: 'none' }] }],
      },
    }
    assertWasmValid(doc)

    // Deliberately use `key={mode}` to verify full remount handoff preserves all runtime state.
    function HostHarness() {
      const [mode, setMode] = useState<'inline' | 'present'>('inline')
      return (
        <PrototypePlayer
          key={mode}
          document={doc}
          inline={mode === 'inline'}
          presentation={mode === 'present'}
          startNode={home.id}
          pageId={doc.pages[0].id}
          onTogglePresent={() => setMode(prev => (prev === 'inline' ? 'present' : 'inline'))}
          onClose={() => {}}
        />
      )
    }

    await act(async () => { root?.render(<HostHarness />) })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Increment"]')?.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${toggle.id}"]`)?.click() })
    const scrollBefore = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    if (scrollBefore) {
      scrollBefore.scrollTop = 120
      await act(async () => { scrollBefore.dispatchEvent(new window.Event('scroll', { bubbles: true })) })
    }

    renderedDocs.length = 0
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-toggle-present"]')?.click() })
    expect(host.querySelector<HTMLElement>('.prototype-player')?.dataset.presentMode).toBe('true')
    const latestDoc = renderedDocs.at(-1)
    expect(latestDoc?.designSystem?.variables.vCount.values.Default).toBe(42)
    expect(latestDoc?.nodes[toggle.id]?.instance?.componentId).toBe(on.id)
    const scrollAfter = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    expect(scrollAfter?.scrollTop ?? 0).toBeGreaterThan(0)
  })

  test('PrototypeVideoLayer supports hover play, interactive play/pause, mute, and scrub controls', async () => {
    const syncs: Array<{ currentTime: number; playing?: boolean; muted?: boolean }> = []
    await act(async () => {
      root?.render(
        <PrototypeVideoLayer
          nodeId="vid-ctrl"
          src="blob:demo-video"
          width={320}
          height={180}
          transform="matrix(1,0,0,1,0,0)"
          radii={[0, 0, 0, 0]}
          settings={{ autoplay: false, muted: true }}
          onRuntimeSync={(_id, update) => syncs.push(update)}
        />,
      )
    })
    const video = host.querySelector<HTMLVideoElement>('[data-testid="prototype-video-vid-ctrl"]')
    expect(video).not.toBeNull()
    expect(video?.style.pointerEvents).toBe('auto')
    expect(video?.getAttribute('data-playing')).toBe('false')
    const controls = () => host.querySelector<HTMLElement>('[data-testid="prototype-video-controls-vid-ctrl"]')
    expect(controls()).not.toBeNull()
    expect(controls()?.getAttribute('data-controls-visible')).toBe('false')

    // Hover starts playback and shows controls (React maps pointerover/mouseover -> onPointerEnter).
    await act(async () => { if (video) pointerEvent(video, 'pointerover', 20, 20) })
    expect(video?.getAttribute('data-playing')).toBe('true')
    expect(controls()?.getAttribute('data-controls-visible')).toBe('true')

    // Scrub slider seeks time and syncs runtime (custom DesktopSlider, no native <input type="range">).
    const scrub = host.querySelector<HTMLElement>('[data-testid="prototype-video-scrub-vid-ctrl"]')
    expect(scrub).not.toBeNull()
    expect(scrub?.getAttribute('role')).toBe('slider')
    expect(host.querySelector('input[type="range"]')).toBeNull()
    if (scrub) {
      vi.spyOn(scrub, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {},
      })
    }
    await act(async () => {
      if (!scrub) return
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 45, clientY: 10, button: 0 })
      Object.defineProperty(down, 'pointerId', { value: 3 })
      scrub.dispatchEvent(down)
      const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 45, clientY: 10, button: 0 })
      Object.defineProperty(up, 'pointerId', { value: 3 })
      window.dispatchEvent(up)
    })
    expect(video?.getAttribute('data-current-time')).toBe('4.5')

    // Mute button toggles data-muted.
    const muteBtn = host.querySelector<HTMLButtonElement>('[data-testid="prototype-video-mute-vid-ctrl"]')
    await act(async () => { muteBtn?.click() })
    expect(video?.getAttribute('data-muted')).toBe('false')

    // Pointer leave pauses hover-started playback and hides controls while keeping DOM mounted for keyboard access.
    await act(async () => { if (video) pointerEvent(video, 'pointerout', -10, -10) })
    expect(video?.getAttribute('data-playing')).toBe('false')
    expect(controls()?.getAttribute('data-controls-visible')).toBe('false')
    expect(syncs.some(item => item.currentTime === 4.5)).toBe(true)
  })

  test('timeline audio tracks wire into prototype playback and safely no-op when WebAudio is unavailable', async () => {
    const wavBytes = new Uint8Array(44)
    wavBytes.set([0x52, 0x49, 0x46, 0x46], 0) // RIFF
    wavBytes.set([0x57, 0x41, 0x56, 0x45], 8) // WAVE
    const wavBase64 = btoa(String.fromCharCode(...wavBytes))

    const doc = blank('Timeline Audio')
    doc.schemaVersion = 42
    const screen = frame('Screen', 0, 0, 320, 240)
    const playBtn = rect('PlayClip', 20, 20, 100, 36)
    const stopBtn = rect('StopClip', 140, 20, 100, 36)
    screen.children = [playBtn.id, stopBtn.id]
    doc.nodes = { [screen.id]: screen, [playBtn.id]: playBtn, [stopBtn.id]: stopBtn }
    doc.pages[0].children = [screen.id]
    doc.animations = [{
      id: 'clip-audio',
      name: 'Intro Audio',
      pageId: doc.pages[0].id,
      delayMs: 0,
      durationMs: 1000,
      repeat: 'once',
      tracks: [],
      motion: {
        audio: [{ id: 't1', assetId: 'a1', name: 'Chime', startMs: 0, offsetMs: 0, durationMs: 500, volume: 0.8, muted: false }],
        audioAssets: { a1: { format: 'wav', data: wavBase64, durationMs: 500 } },
      },
    }]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [playBtn.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: 'clip-audio' }] }],
        [stopBtn.id]: [{ trigger: 'click', actions: [{ kind: 'stop-animation', clipId: 'clip-audio' }] }],
      },
    }
    assertWasmValid(doc)

    // Headless jsdom (no AudioContext) must not throw and still reports active audio clip.
    await act(async () => { root?.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />) })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="PlayClip"]')?.click() })
    expect(host.querySelector<HTMLElement>('.prototype-player')?.getAttribute('data-active-audio-clips')).toBe('clip-audio')
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="StopClip"]')?.click() })
    expect(host.querySelector<HTMLElement>('.prototype-player')?.getAttribute('data-active-audio-clips')).toBeNull()

    // When WebAudio is available, playing the clip schedules and later stops AudioBufferSourceNode cleanly.
    const started: Array<[number, number, number]> = []
    let stoppedCount = 0
    let closedCount = 0
    const fakeBuffer = { duration: 0.5, length: 24000, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => new Float32Array(24000) }
    const origAudio = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
    const origOffline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
    try {
      Object.defineProperty(globalThis, 'OfflineAudioContext', {
        configurable: true,
        value: class {
          async decodeAudioData() { return fakeBuffer }
        },
      })
      Object.defineProperty(globalThis, 'AudioContext', {
        configurable: true,
        value: class {
          currentTime = 0
          destination = {}
          async resume() {}
          async close() { closedCount += 1 }
          createGain() { return { gain: { value: 1 }, connect: () => ({}) } }
          createBufferSource() {
            return {
              buffer: null as unknown,
              connect: (dest: unknown) => dest,
              start: (when: number, offset: number, duration: number) => { started.push([when, offset, duration]) },
              stop: () => { stoppedCount += 1 },
            }
          }
        },
      })
      await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="PlayClip"]')?.click() })
      await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
      expect(started.length).toBeGreaterThanOrEqual(1)
      await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="StopClip"]')?.click() })
      expect(stoppedCount).toBeGreaterThanOrEqual(1)
      expect(closedCount).toBeGreaterThanOrEqual(1)
    } finally {
      if (origAudio) Object.defineProperty(globalThis, 'AudioContext', origAudio)
      else delete (globalThis as Record<string, unknown>).AudioContext
      if (origOffline) Object.defineProperty(globalThis, 'OfflineAudioContext', origOffline)
      else delete (globalThis as Record<string, unknown>).OfflineAudioContext
    }
  })

  test.each([true, false])('an overlay applies nested Sketch viewport bindings only in Sketch mode (%s)', async sketch => {
    interfacePreference.set({ locale: 'en', uiMode: sketch ? 'sketch' : 'figma' })
    const doc = blank('Overlay list')
    doc.schemaVersion = 44
    const home = frame('Home', 0, 0, 320, 400)
    const open = rect('Open list', 10, 10, 80, 30)
    const sheet = frame('Sheet', 400, 0, 280, 360)
    const list = frame('Rows', 10, 10, 240, 300)
    const last = rect('Last row', 10, 250, 80, 40)
    home.children = [open.id]
    sheet.children = [list.id]
    list.prototypeOverflow = 'vertical'
    list.clip = true
    list.children = [last.id]
    for (const layer of [home, open, sheet, list, last]) doc.nodes[layer.id] = layer
    doc.pages[0].children = [home.id, sheet.id]
    doc.prototype = { startNode: home.id, interactions: {
      [open.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: sheet.id }] }],
      [last.id]: [{ trigger: 'click', actions: [{ kind: 'close-overlay' }] }],
    } }
    writeSketchViewport(doc, list.id, { name: 'Custom', width: 180, height: 100 })
    assertWasmValid(doc)
    await act(async () => {
      root?.render(<PrototypePlayer sketch={sketch} document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open list"]')?.click() })
    const overlay = host.querySelector<HTMLElement>('.prototype-overlay')!
    const clip = () => overlay.querySelector<HTMLElement>(`[data-prototype-owner="${last.id}"]`)!.style.clipPath
    expect(clip() === 'inset(100%)').toBe(sketch)
    const wheel = new window.WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: 50, clientY: 40, deltaY: 500,
    })
    await act(async () => { overlay.dispatchEvent(wheel) })
    expect(wheel.defaultPrevented).toBe(sketch)
    expect(clip()).toContain('polygon(')
    expect(doc.nodes[last.id].transform[5]).toBe(250)
  })

  test('Sketch nested scroll area supports custom viewport sizing, viewport clipping, numeric drag HUD, Forward history, and H hotspots shortcut', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Sketch Nested Scroll & Preview')
    doc.schemaVersion = 42
    const screenA = frame('ScreenA', 0, 0, 320, 480)
    const nestedFrame = frame('NestedFeed', 16, 40, 280, 400)
    nestedFrame.prototypeOverflow = 'vertical'
    nestedFrame.clip = true
    const item = rect('FeedItem', 0, 0, 280, 400)
    const tail = rect('FeedTail', 20, 350, 50, 40)
    nestedFrame.children = [item.id, tail.id]
    const goB = rect('GoB', 16, 8, 80, 24)
    screenA.children = [goB.id, nestedFrame.id]
    const screenB = frame('ScreenB', 380, 0, 320, 480)
    const goBack = rect('BackToA', 16, 8, 80, 24)
    screenB.children = [goBack.id]
    doc.nodes = {
      [screenA.id]: screenA, [nestedFrame.id]: nestedFrame, [item.id]: item, [tail.id]: tail, [goB.id]: goB,
      [screenB.id]: screenB, [goBack.id]: goBack,
    }
    doc.pages[0].children = [screenA.id, screenB.id]
    doc.prototype = {
      startNode: screenA.id,
      interactions: {
        [tail.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'none' }] }],
        [goB.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: screenB.id, transitionStyle: 'none' }] }],
        [goBack.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionStyle: 'none' }] }],
      },
    }
    const ed = new Editor(doc)
    editors.push(ed)
    ed.select([nestedFrame.id])

    // 1. SketchScrollControls allows custom viewport on nested scroll frames.
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={ed}>
          <SketchScrollControls editor={ed} layer={ed.state.doc.nodes[nestedFrame.id]} english />
        </PendingEditContext.Provider>,
      )
    })
    expect(host.querySelector('[aria-label="Viewport"]')).not.toBeNull()
    ed.change('Set nested viewport', draft => {
      writeSketchViewport(draft, nestedFrame.id, { name: 'Custom', width: 240, height: 180 })
    })
    expect(sketchViewport(ed.state.doc, ed.state.doc.nodes[nestedFrame.id])).toEqual({ name: 'Custom', width: 240, height: 180 })
    assertWasmValid(ed.state.doc)

    // 2. SketchScrollViewportHandles shows live numeric W × H HUD during drag.
    await act(async () => {
      root?.render(
        <SketchScrollViewportHandles
          editor={ed}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          visible
          uiMode="sketch"
        />,
      )
    })
    const heightHandle = host.querySelector<HTMLButtonElement>('[data-testid="sketch-scroll-viewport-handle-height"]')
    expect(heightHandle).not.toBeNull()
    await act(async () => { if (heightHandle) pointerEvent(heightHandle, 'pointerdown', 100, 100) })
    await act(async () => { if (heightHandle) pointerEvent(heightHandle, 'pointermove', 100, 145) })
    const hud = host.querySelector<HTMLElement>('[data-testid="sketch-scroll-viewport-hud"]')
    expect(hud?.textContent).toBe('240 × 225')
    await act(async () => { if (heightHandle) pointerEvent(heightHandle, 'pointerup', 100, 145) })
    expect(host.querySelector('[data-testid="sketch-scroll-viewport-hud"]')).toBeNull()

    // 3. Sketch / Standalone preview Forward history + H show/hide hotspots shortcut.
    await act(async () => {
      root?.render(<PrototypePlayer sketch document={ed.state.doc} pageId={ed.state.page} startNode={screenA.id} onClose={() => {}} />)
    })
    const feed = () => renderedDocs.at(-1)!.nodes
    const tailButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="FeedTail"]')!
    expect(feed()[nestedFrame.id]).toMatchObject({ width: 240, height: 225, clip: true })
    expect(tailButton().style.clipPath).toBe('inset(100%)')
    const wheel = new window.WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: 60, clientY: 90, deltaY: 500,
    })
    await act(async () => { host.querySelector('[data-testid="prototype-scroll"]')!.dispatchEvent(wheel) })
    expect(wheel.defaultPrevented).toBe(true)
    expect(feed()[tail.id].transform[5]).toBe(175)
    expect(tailButton().style.clipPath).toContain('polygon(')
    expect(ed.state.doc.nodes[nestedFrame.id]).toMatchObject({ width: 280, height: 400 })
    expect(ed.state.doc.nodes[tail.id].transform[5]).toBe(350)
    const forwardBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-forward"]')
    const player = () => host.querySelector<HTMLElement>('.prototype-player')
    expect(forwardBtn()?.disabled).toBe(true)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="GoB"]')?.click() })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="BackToA"]')).not.toBeNull()
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="BackToA"]')?.click() })
    expect(forwardBtn()?.disabled).toBe(false)
    await act(async () => { forwardBtn()?.click() })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="BackToA"]')).not.toBeNull()

    expect(player()?.getAttribute('data-sketch-hints-enabled')).toBe('true')
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-sketch-hints-enabled')).toBe('false')
    await act(async () => {
      player()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, cancelable: true }))
    })
    expect(player()?.getAttribute('data-sketch-hints-enabled')).toBe('true')
  })
})

describe('#6673 Section I.4 — Figma Plugin API prototype-reactions full action & transition parity', () => {
  test('roundtrips BACK, CLOSE, URL, OVERLAY, SWAP, SWAP_STATE, SCROLL_TO, SET_VARIABLE, SET_VARIABLE_MODE, CONDITIONAL, UPDATE_MEDIA_RUNTIME and directional/spring/cubic-bezier transitions and passes Rust WASM validation', () => {
    const doc = blank('Plugin Reactions Parity')
    doc.schemaVersion = 42
    doc.designSystem = emptySystem()
    doc.designSystem.collections.col1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    doc.designSystem.activeModes.col1 = 'Light'
    doc.designSystem.variables.vCount = { name: 'Count', kind: 'number', collection: 'col1', values: { Light: 1, Dark: 2 } }
    doc.designSystem.variables.vFlag = { name: 'Flag', kind: 'boolean', collection: 'col1', values: { Light: true, Dark: false } }

    const compSet = node('section', 0, -240, 200, 80)
    compSet.componentSet = true
    const v1 = frame('State=A', 8, 8, 60, 32)
    v1.component = { variants: { State: 'A' }, properties: {} }
    const v2 = frame('State=B', 80, 8, 60, 32)
    v2.component = { variants: { State: 'B' }, properties: {} }
    compSet.children = [v1.id, v2.id]

    const f1 = frame('Screen1', 0, 0, 320, 480)
    const f2 = frame('Screen2', 360, 0, 320, 480)
    const ov = frame('Modal', 720, 0, 240, 180)
    const anchor = rect('Anchor', 20, 360, 100, 30)
    const video = rect('HeroVideo', 20, 20, 200, 120)
    f1.children = [anchor.id, video.id]
    doc.nodes = Object.fromEntries([compSet, v1, v2, f1, f2, ov, anchor, video].map(n => [n.id, n]))
    doc.pages[0].children = [compSet.id, f1.id, f2.id, ov.id]

    const inputReactions = [
      {
        trigger: { type: 'ON_CLICK' },
        actions: [
          {
            type: 'NODE',
            destinationId: f2.id,
            navigation: 'NAVIGATE',
            transition: {
              type: 'PUSH',
              direction: 'LEFT',
              matchLayers: true,
              duration: 0.35,
              easing: { type: 'CUSTOM_SPRING', easingFunctionSpring: { mass: 1.2, stiffness: 260, damping: 22 } },
            },
            preserveScrollPosition: true,
          },
          { type: 'BACK' },
          { type: 'CLOSE' },
          { type: 'URL', url: 'https://example.com/docs', openInNewTab: true },
        ],
      },
      {
        trigger: { type: 'ON_CLICK' },
        actions: [
          {
            type: 'NODE',
            destinationId: ov.id,
            navigation: 'OVERLAY',
            overlayRelativePosition: { x: 24, y: 48 },
            transition: {
              type: 'MOVE_IN',
              direction: 'BOTTOM',
              matchLayers: false,
              duration: 0.25,
              easing: { type: 'CUSTOM_CUBIC_BEZIER', easingFunctionCubicBezier: { x1: 0.2, y1: 0, x2: 0.4, y2: 1 } },
            },
          },
          {
            type: 'NODE',
            destinationId: ov.id,
            navigation: 'SWAP',
            transition: { type: 'SLIDE_OUT', direction: 'RIGHT', matchLayers: false, duration: 0.2, easing: { type: 'BOUNCY' } },
          },
          {
            type: 'NODE',
            destinationId: v2.id,
            navigation: 'SWAP_STATE',
            transition: { type: 'DISSOLVE', duration: 0.15, easing: { type: 'GENTLE' } },
          },
          {
            type: 'NODE',
            destinationId: anchor.id,
            navigation: 'SCROLL_TO',
            overlayRelativePosition: { x: 0, y: -16 },
            transition: { type: 'SMART_ANIMATE', duration: 0.3, easing: { type: 'EASE_OUT' } },
          },
        ],
      },
      {
        trigger: { type: 'ON_CLICK' },
        actions: [
          {
            type: 'SET_VARIABLE',
            variableId: 'vCount',
            variableValue: {
              type: 'EXPRESSION',
              value: {
                expressionFunction: 'ADDITION',
                expressionArguments: [
                  { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vCount' } },
                  { type: 'FLOAT', value: 1 },
                ],
              },
            },
          },
          { type: 'SET_VARIABLE_MODE', variableCollectionId: 'col1', variableModeId: 'Dark' },
          {
            type: 'CONDITIONAL',
            conditionalBlocks: [
              {
                condition: { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: 'vFlag' } },
                actions: [{ type: 'CLOSE' }],
              },
              {
                actions: [{ type: 'BACK' }],
              },
            ],
          },
          {
            type: 'UPDATE_MEDIA_RUNTIME',
            destinationId: video.id,
            mediaAction: 'SKIP_FORWARD',
            amountToSkip: 5,
          },
        ],
      },
    ]

    const written = writeNavigationReactions(inputReactions)
    expect(written).toHaveLength(3)
    doc.prototype = { startNode: f1.id, interactions: { [f1.id]: written } }
    assertWasmValid(doc)

    const roundtripped = readNavigationReactions(written)
    expect(roundtripped).toHaveLength(3)
    expect(roundtripped[0].actions[0]).toMatchObject({
      type: 'NODE',
      navigation: 'NAVIGATE',
      transition: {
        type: 'PUSH',
        direction: 'LEFT',
        matchLayers: true,
        duration: 0.35,
        easing: { type: 'CUSTOM_SPRING', easingFunctionSpring: { mass: 1.2, stiffness: 260, damping: 22 } },
      },
    })
    expect(roundtripped[0].actions[1]).toEqual({ type: 'BACK' })
    expect(roundtripped[0].actions[2]).toEqual({ type: 'CLOSE' })
    expect(roundtripped[0].actions[3]).toEqual({ type: 'URL', url: 'https://example.com/docs', openInNewTab: true })
    expect(roundtripped[1].actions[0]).toMatchObject({
      navigation: 'OVERLAY',
      overlayRelativePosition: { x: 24, y: 48 },
      transition: {
        type: 'MOVE_IN',
        direction: 'BOTTOM',
        easing: { type: 'CUSTOM_CUBIC_BEZIER', easingFunctionCubicBezier: { x1: 0.2, y1: 0, x2: 0.4, y2: 1 } },
      },
    })
    expect(roundtripped[1].actions[1]).toMatchObject({ navigation: 'SWAP', transition: { type: 'SLIDE_OUT', direction: 'RIGHT', easing: { type: 'BOUNCY' } } })
    expect(roundtripped[1].actions[2]).toMatchObject({ navigation: 'SWAP_STATE', transition: { type: 'DISSOLVE', easing: { type: 'GENTLE' } } })
    expect(roundtripped[1].actions[3]).toMatchObject({ navigation: 'SCROLL_TO', overlayRelativePosition: { x: 0, y: -16 } })
    expect(roundtripped[2].actions[0]).toMatchObject({ type: 'SET_VARIABLE', variableId: 'vCount' })
    expect(roundtripped[2].actions[1]).toEqual({ type: 'SET_VARIABLE_MODE', variableCollectionId: 'col1', variableModeId: 'Dark' })
    expect(roundtripped[2].actions[2]).toMatchObject({ type: 'CONDITIONAL', conditionalBlocks: [{ actions: [{ type: 'CLOSE' }] }, { actions: [{ type: 'BACK' }] }] })
    expect(roundtripped[2].actions[3]).toEqual({
      type: 'UPDATE_MEDIA_RUNTIME',
      destinationId: video.id,
      mediaAction: 'SKIP_FORWARD',
      amountToSkip: 5,
    })
  })

  test('fails closed on invalid URLs, directional SWAP_STATE transitions, out-of-range spring/bezier params, elseIf chains, and invalid media actions', () => {
    const click = { type: 'ON_CLICK' }
    // Unsafe URL
    expect(() => writeNavigationReactions([{ trigger: click, actions: [{ type: 'URL', url: 'javascript:alert(1)' }] }])).toThrow()
    // Directional transition on SWAP_STATE rejected
    expect(() => writeNavigationReactions([{
      trigger: click,
      actions: [{
        type: 'NODE', destinationId: 'v2', navigation: 'SWAP_STATE',
        transition: { type: 'PUSH', direction: 'LEFT', duration: 0.3, easing: { type: 'LINEAR' } },
      }],
    }])).toThrow()
    // Out-of-range cubic bezier x1 > 1
    expect(() => writeNavigationReactions([{
      trigger: click,
      actions: [{
        type: 'NODE', destinationId: 'f2', navigation: 'NAVIGATE',
        transition: { type: 'DISSOLVE', duration: 0.3, easing: { type: 'CUSTOM_CUBIC_BEZIER', easingFunctionCubicBezier: { x1: 1.5, y1: 0, x2: 0.5, y2: 1 } } },
      }],
    }])).toThrow()
    // Out-of-range spring stiffness
    expect(() => writeNavigationReactions([{
      trigger: click,
      actions: [{
        type: 'NODE', destinationId: 'f2', navigation: 'NAVIGATE',
        transition: { type: 'DISSOLVE', duration: 0.3, easing: { type: 'CUSTOM_SPRING', easingFunctionSpring: { mass: 1, stiffness: 0, damping: 10 } } },
      }],
    }])).toThrow()
    // 3-block else-if chain round-trips cleanly; misplaced unconditional else block fails closed
    const elseIfWritten = writeNavigationReactions([{
      trigger: click,
      actions: [{
        type: 'CONDITIONAL',
        conditionalBlocks: [
          { condition: { type: 'BOOLEAN', value: true }, actions: [{ type: 'BACK' }] },
          { condition: { type: 'BOOLEAN', value: false }, actions: [{ type: 'CLOSE' }] },
          { actions: [{ type: 'BACK' }] },
        ],
      }],
    }])
    expect(elseIfWritten[0].actions[0].elseIf).toHaveLength(1)
    expect(readNavigationReactions(elseIfWritten)[0].actions[0]).toMatchObject({
      type: 'CONDITIONAL',
      conditionalBlocks: [
        { condition: { type: 'BOOLEAN', value: true }, actions: [{ type: 'BACK' }] },
        { condition: { type: 'BOOLEAN', value: false }, actions: [{ type: 'CLOSE' }] },
        { actions: [{ type: 'BACK' }] },
      ],
    })
    expect(() => writeNavigationReactions([{
      trigger: click,
      actions: [{
        type: 'CONDITIONAL',
        conditionalBlocks: [
          { condition: { type: 'BOOLEAN', value: true }, actions: [{ type: 'BACK' }] },
          { actions: [{ type: 'CLOSE' }] },
          { condition: { type: 'BOOLEAN', value: false }, actions: [{ type: 'BACK' }] },
        ],
      }],
    }])).toThrow()
    // Negative media timestamp fails closed
    expect(() => writeNavigationReactions([{
      trigger: click,
      actions: [{ type: 'UPDATE_MEDIA_RUNTIME', mediaAction: 'SKIP_TO', newTimestamp: -1 }],
    }])).toThrow()
    // Unknown media action fails closed
    expect(() => writeNavigationReactions([{
      trigger: click,
      actions: [{ type: 'UPDATE_MEDIA_RUNTIME', mediaAction: 'TELEPORT' }],
    }])).toThrow()
  })
})

describe('#6673 Sketch prototype page snapping', () => {
  const binding = 'sketchPrototypePaging'
  function example(paging: boolean, inOverlay = false) {
    const doc = blank('Paging')
    doc.schemaVersion = 44
    const home = frame('Home', 0, 0, 400, 480)
    const open = rect('Open sheet', 0, 0, 100, 40)
    const sheet = frame('Sheet', 450, 0, 300, 400)
    const feed = frame('Pages', 10, 10, 200, 340)
    feed.clip = true
    feed.prototypeOverflow = 'vertical'
    const item = rect('Last card', 0, 300, 100, 40)
    feed.children = [item.id]
    home.children = inOverlay ? [open.id] : [feed.id]
    sheet.children = inOverlay ? [feed.id] : []
    doc.pages[0].children = [home.id, sheet.id]
    for (const layer of [home, sheet, feed, item, ...(inOverlay ? [open] : [])]) doc.nodes[layer.id] = layer
    doc.prototype = { startNode: home.id, interactions: {} }
    if (inOverlay) doc.prototype.interactions[open.id] = [{ trigger: 'click', actions: [{ kind: 'overlay', target: sheet.id }] }]
    writeSketchViewport(doc, feed.id, { name: 'Custom', width: 180, height: 100 })
    if (paging) setSketchNodeBinding(doc, feed, binding, 'true')
    return { doc, home, feed, item }
  }

  test('the local page switch is opt-in, undoable and survives an FD round trip', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const { doc, feed } = example(false)
    const ed = new Editor(doc)
    editors.push(ed)
    ed.select([feed.id])
    const show = async (english = true) => {
      await act(async () => {
        root?.render(<PendingEditContext.Provider value={ed}>
          <SketchScrollControls editor={ed} layer={ed.state.doc.nodes[feed.id]} english={english} />
        </PendingEditContext.Provider>)
      })
      return host.querySelector<HTMLInputElement>(english ? '[aria-label="Snap to pages"]' : '[aria-label="分页吸附"]')!
    }
    const control = await show()
    expect(control).not.toBeNull()
    expect(control.checked).toBe(false)
    await act(async () => { control.click() })
    expect((await show(false)).checked).toBe(true)
    assertWasmValid(ed.state.doc)
    const reopened = decodeDocumentBinary(encodeDocumentBinary(ed.state.doc)) as DesignDocument
    expect(readSketchNodeBinding(reopened, reopened.nodes[feed.id], binding)).toBe('true')
    expect(sketchViewport(reopened, reopened.nodes[feed.id])?.height).toBe(100)
    ed.undo()
    expect((await show()).checked).toBe(false)
    ed.redo()
    const enabled = await show()
    expect(enabled.checked).toBe(true)
    await act(async () => { enabled.click() })
    expect(readSketchNodeBinding(ed.state.doc, ed.state.doc.nodes[feed.id], binding)).toBeUndefined()
    ed.change('Lock', draft => { draft.nodes[feed.id].locked = true })
    expect((await show()).disabled).toBe(true)
  })

  async function player(paging: boolean, inOverlay: boolean, sketch = true) {
    const { doc, home, item } = example(paging, inOverlay)
    interfacePreference.set({ uiMode: sketch ? 'sketch' : 'figma', reducedMotion: true })
    await act(async () => {
      root?.render(<PrototypePlayer sketch={sketch} document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })
    if (inOverlay) await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Open sheet"]')!.click() })
    const area = host.querySelector<HTMLElement>(inOverlay ? '.prototype-overlay' : '[data-testid="prototype-scroll"]')!
    const offset = () => 300 - renderedDocs.at(-1)!.nodes[item.id].transform[5]
    const wheel = async (deltaY: number) => {
      const ev = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 50, clientY: 50, deltaY })
      await act(async () => { area.dispatchEvent(ev) })
      return ev.defaultPrevented
    }
    const drag = async (type: string, y: number) => {
      await act(async () => { pointerEvent(area, type, 120, y) })
    }
    vi.useFakeTimers()
    const wait = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(420) }) }
    return { area, wheel, wait, offset, drag }
  }

  test.each([false, true])('wheel bursts settle on whole and short final pages, overlay=%s', async overlay => {
    const { wheel, wait, offset } = await player(true, overlay)
    expect(await wheel(33)).toBe(true)
    expect(await wheel(32)).toBe(true)
    expect(offset()).toBe(65)
    await wait()
    expect(offset()).toBe(100)
    await wheel(35)
    await wait()
    expect(offset()).toBe(100)
    await wheel(108)
    await wait()
    expect(offset()).toBe(200)
    await wheel(24)
    await wait()
    expect(offset()).toBe(240)
  })

  test.each([false, true])('a held drag survives re-renders and snaps only on release, overlay=%s', async overlay => {
    const { drag, wait, offset } = await player(true, overlay)
    await drag('pointerdown', 100)
    await drag('pointermove', 70)
    expect(offset()).toBe(30)
    await wait()
    expect(offset()).toBe(30)
    await drag('pointermove', 35)
    expect(offset()).toBe(65)
    await drag('pointerup', 35)
    await wait()
    expect(offset()).toBe(100)
  })

  test('the overlay content owns drag capture and the following click keeps the sheet open', async () => {
    const { area, drag } = await player(true, true)
    const backdrop = area.closest<HTMLElement>('[data-prototype-overlay]')!
    expect(backdrop.dataset.overlayCloseOutside).toBe('true')
    const captured = vi.spyOn(HTMLElement.prototype, 'setPointerCapture')
    await drag('pointerdown', 100)
    await drag('pointermove', 60)
    await drag('pointerup', 60)
    const owner = captured.mock.contexts.at(-1)
    expect(owner === area).toBe(true)
    // Chromium delivers the synthesized click to the capture owner.
    await act(async () => { area.click() })
    expect(host.contains(area)).toBe(true)
    await act(async () => { backdrop.click() })
    expect(host.contains(area)).toBe(false)
  })

  test.each([false, true])('touch waits for release across multiple projected views, overlay=%s', async overlay => {
    const { area, wait, offset } = await player(true, overlay)
    const touch = async (type: string, y?: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', {
        value: y === undefined ? [] : [{ identifier: 1, clientX: 80, clientY: y }],
      })
      await act(async () => { area.dispatchEvent(event) })
    }
    await touch('touchstart', 95)
    await touch('touchmove', 70)
    await wait()
    expect(offset()).toBe(25)
    await touch('touchmove', 35)
    await touch('touchend')
    await wait()
    expect(offset()).toBe(100)
  })

  test('screen paging follows user input on the enabled axis and leaves programmatic positions alone', async () => {
    const { doc, home } = example(false)
    interfacePreference.set({ uiMode: 'sketch', reducedMotion: true })
    home.prototypeOverflow = 'horizontal'
    setSketchNodeBinding(doc, home, binding, 'true')
    await act(async () => {
      root?.render(<PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={home.id} onClose={() => {}} />)
    })
    const area = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    Object.defineProperties(area, {
      clientWidth: { value: 120 }, scrollWidth: { value: 397 },
      clientHeight: { value: 210 }, scrollHeight: { value: 660 },
    })
    vi.useFakeTimers()
    const move = async (x: number, wheel: boolean) => {
      await act(async () => {
        if (wheel) area.dispatchEvent(new WheelEvent('wheel', { deltaX: 70, clientX: 330, bubbles: true }))
        area.scrollLeft = x
        area.scrollTop = 19
        area.dispatchEvent(new Event('scroll'))
        await vi.advanceTimersByTimeAsync(420)
      })
    }
    await move(68, false)
    expect(area.scrollLeft).toBe(68)
    await move(157, true)
    expect(area.scrollLeft).toBe(120)
    expect(area.scrollTop).toBe(19)
    await move(269, true)
    expect(area.scrollLeft).toBe(277)
    await move(63, false)
    expect(area.scrollLeft).toBe(63)
  })

  test('unmount cancels a pending snap without publishing a late projection', async () => {
    const { wheel, wait } = await player(true, false)
    await wheel(66)
    await act(async () => { root?.render(null) })
    const count = renderedDocs.length
    await wait()
    expect(renderedDocs).toHaveLength(count)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('free scroll retains the user offset and Figma ignores Sketch bindings', async () => {
    const free = await player(false, false)
    await free.wheel(68)
    await free.wait()
    expect(free.offset()).toBe(68)
    vi.useRealTimers()
    const figma = await player(true, false, false)
    expect(await figma.wheel(68)).toBe(false)
    await figma.wait()
    expect(figma.offset()).toBe(0)
  })
})
