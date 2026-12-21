import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { kernelLayout } from './kernel/picking'
import { blank, node, type DesignDocument } from './model'
import {
  effectivePrototypeInteractions,
  endPrototypeMaintainedTrigger,
  initialPrototype,
  prototypeDocument,
  prototypeEvent,
  type SpringParams,
} from './prototype'
import type { Expr } from './prototype-logic'
import { applyScrollHistoryTransition } from './prototype-history-scroll'
import { overlayMotionFrames } from './prototype-overlay-motion'
import { PrototypePlayer } from './PrototypePlayer'
import { installDom, installTestGlobals } from './test-dom'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { pageId: string }) => React.createElement('div', {
    'data-testid': 'surface-boundary',
    'data-page-id': props.pageId,
  }),
}))

const GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLSelectElement', 'HTMLDetailsElement', 'Element', 'Node', 'Event', 'MouseEvent',
  'KeyboardEvent', 'localStorage', 'sessionStorage',
] as const

let activeRoot: Root | undefined
let activeDom: ReturnType<typeof installDom> | undefined

afterEach(() => {
  if (activeRoot) {
    act(() => { activeRoot?.unmount() })
    activeRoot = undefined
  }
  activeDom?.window.close()
  activeDom = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount() {
  const dom = installDom([...GLOBALS])
  activeDom = dom
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const host = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(host)
  const root = createRoot(host)
  activeRoot = root
  return { dom, host, root }
}

function frame(id: string, name: string, x = 0) {
  return { ...node('frame', x, 0, 320, 240), id, name }
}

function fixtureBlank() {
  const doc = blank('Issue 4498')
  doc.schemaVersion = 39
  doc.designSystem = emptySystem()
  return doc
}

function makeModeFixture() {
  const doc = fixtureBlank()
  const screen = frame('screen', 'Screen')
  doc.nodes[screen.id] = screen
  doc.pages[0].children = [screen.id]
  doc.designSystem!.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem!.activeModes.theme = 'Light'
  doc.designSystem!.variables.count = { name: 'Count', kind: 'number', collection: 'theme', values: { Light: 0, Dark: 100 } }
  doc.designSystem!.variables.result = { name: 'Result', kind: 'number', collection: 'theme', values: { Light: -1, Dark: -1 } }
  doc.designSystem!.variables.branch = { name: 'Branch', kind: 'number', collection: 'theme', values: { Light: 0, Dark: 0 } }
  doc.designSystem!.variables.conditionHit = { name: 'ConditionHit', kind: 'boolean', collection: 'theme', values: { Light: false, Dark: false } }
  const expr = (op: 'eq' | 'add', left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right })
  const variable = (id: string): Expr => ({ kind: 'variable', id })
  const literal = (value: number): Expr => ({ kind: 'literal', value })
  doc.prototype = {
    startNode: screen.id,
    interactions: {
      [screen.id]: [
        { trigger: 'click', actions: [{ kind: 'set-variable', target: 'count', value: 1 }] },
        { trigger: 'click', actions: [{ kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Dark' }] },
        { trigger: 'click', condition: { variable: 'count', equals: 100 }, actions: [{ kind: 'set-variable', target: 'conditionHit', value: true }] },
        {
          trigger: 'click',
          actions: [{
            kind: 'if',
            expression: expr('eq', variable('count'), literal(100)),
            thenActions: [
              { kind: 'set-variable', target: 'branch', value: 1 },
              { kind: 'set-variable', target: 'result', expression: expr('add', variable('count'), literal(1)) },
            ],
            elseActions: [{ kind: 'set-variable', target: 'branch', value: 2 }],
          }],
        },
        { trigger: 'click', actions: [{ kind: 'set-variable', target: 'count', expression: expr('add', variable('count'), literal(1)) }] },
      ],
    },
  }
  return { doc, screen }
}

function makeNestedFixture(trigger: 'while-pressing' | 'while-hovering', clickNavigate = false) {
  const doc = fixtureBlank()
  const btnSet = { ...node('section', 0, -200, 240, 80), componentSet: true, name: 'Btn Set' }
  const btnDefault = { ...node('frame', 8, 8, 80, 32), name: 'Btn / Default', component: { variants: { State: 'Default' }, properties: {} } }
  const defaultHit = { ...node('rectangle', 0, 0, 80, 32), name: 'Hit' }
  btnDefault.children = [defaultHit.id]
  const btnPressed = { ...node('frame', 100, 8, 80, 32), name: 'Btn / Pressed', component: { variants: { State: 'Pressed' }, properties: {} } }
  const pressedHit = { ...node('rectangle', 0, 0, 80, 32), name: 'Hit' }
  btnPressed.children = [pressedHit.id]
  btnSet.children = [btnDefault.id, btnPressed.id]
  const cardSet = { ...node('section', 300, -200, 400, 160), componentSet: true, name: 'Card Set' }
  const cardDefault = { ...node('frame', 8, 8, 180, 100), name: 'Card / Default', component: { variants: { State: 'Default' }, properties: {} } }
  const nestedBtn = node('frame', 16, 40, 80, 32)
  nestedBtn.name = 'Btn'
  nestedBtn.instance = { componentId: btnDefault.id, overrides: {}, propertyValues: {} }
  cardDefault.children = [nestedBtn.id]
  cardSet.children = [cardDefault.id]
  const screen = frame('screen', 'Screen')
  const cardInst = node('frame', 20, 20, 180, 100)
  cardInst.name = 'Card'
  cardInst.instance = { componentId: cardDefault.id, overrides: {}, propertyValues: {} }
  screen.children = [cardInst.id]
  const screenB = frame('screen-b', 'Screen B')
  for (const item of [btnSet, btnDefault, defaultHit, btnPressed, pressedHit, cardSet, cardDefault, nestedBtn, screen, cardInst, screenB]) {
    doc.nodes[item.id] = item
  }
  doc.pages[0].children = [btnSet.id, cardSet.id, screen.id, screenB.id]
  doc.prototype = {
    startNode: screen.id,
    interactions: {
      [defaultHit.id]: [
        { trigger, actions: [{ kind: 'change-to', target: btnPressed.id, transitionStyle: 'none' }] },
        ...(clickNavigate ? [{ trigger: 'click' as const, actions: [{ kind: 'navigate' as const, target: screenB.id, transitionStyle: 'none' as const }] }] : []),
      ],
    },
  }
  return { doc, btnDefault, btnPressed, defaultHit, pressedHit, screen, screenB }
}

function materializedHit(doc: DesignDocument, trigger: string) {
  const hit = Object.values(doc.nodes).find(n => !!n.instanceOrigin &&
    n.name === 'Hit' && effectivePrototypeInteractions(doc, n.id).some(interaction => interaction.trigger === trigger))
  if (!hit) throw new Error(`missing materialized ${trigger} hit`)
  return hit
}

describe('issue 4498 - variable mode reads', () => {
  test('conditions and arithmetic read the active mode after SET_VARIABLE + mode switch', () => {
    const { doc, screen } = makeModeFixture()
    let state = initialPrototype(doc, screen.id)
    const click = (index: number) => {
      const interaction = doc.prototype!.interactions[screen.id][index]
      return prototypeEvent(doc, state, screen.id, 'click', interaction)
    }
    state = click(0)
    expect(state.values.count).toBe(1)
    state = click(1)
    expect(state.activeModes?.theme).toBe('Dark')
    expect(prototypeDocument(doc, state).designSystem!.variables.count.values.Dark).toBe(100)
    state = click(2)
    expect(state.values.conditionHit).toBe(true)
    state = click(3)
    expect(state.values.branch).toBe(1)
    expect(state.values.result).toBe(101)
    expect(prototypeDocument(doc, state).designSystem!.variables.result.values.Dark).toBe(101)
    state = click(4)
    expect(prototypeDocument(doc, state).designSystem!.variables.count.values).toEqual({ Light: 1, Dark: 101 })
    // Flipping back restores the Light write without leaking the Dark result.
    state = prototypeEvent(doc, state, screen.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'set-variable', targetVariableSetId: 'theme', targetVariableModeId: 'Light' }],
    })
    expect(prototypeDocument(doc, state).designSystem!.variables.count.values.Light).toBe(1)
    expect(prototypeDocument(doc, state).designSystem!.variables.count.values.Dark).toBe(101)
    expect(prototypeDocument(doc, state).designSystem!.variables.result.values.Light).toBe(-1)
  })

  test('explicit mode writes override an unscoped write recorded for the same mode', () => {
    const { doc, screen } = makeModeFixture()
    let state = prototypeEvent(doc, initialPrototype(doc, screen.id), screen.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'set-variable', target: 'count', value: 5 }],
    })
    state = prototypeEvent(doc, state, screen.id, 'click', {
      trigger: 'click',
      actions: [{ kind: 'set-variable', target: 'count', targetVariableModeId: 'Light', value: 7 }],
    })
    expect(prototypeDocument(doc, state).designSystem!.variables.count.values.Light).toBe(7)
  })
})

describe('issue 4498 - nested maintained triggers and remounted clicks', () => {
  test.each(['while-pressing', 'while-hovering'] as const)(
    'nested %s release resolves the live nested instance after variant rematerialization',
    (trigger) => {
      const { doc, btnDefault, screen } = makeNestedFixture(trigger)
      const editor = new Editor(doc)
      try {
        const resolved = editor.state.doc
        let state = initialPrototype(resolved, screen.id)
        const settledBefore = kernelLayout(prototypeDocument(resolved, state))
        const hit = materializedHit(settledBefore, trigger)
        state = prototypeEvent(settledBefore, state, hit.id, trigger)
        expect(state.maintainedInteractions).toBeDefined()
        const settledPressed = kernelLayout(prototypeDocument(resolved, state))
        expect(settledPressed.nodes[hit.id]).toBeUndefined()
        expect(() => {
          state = endPrototypeMaintainedTrigger(settledPressed, state, hit.id, trigger)
        }).not.toThrow()
        expect(state.maintainedInteractions).toBeUndefined()
        expect(Object.values(state.instanceStates ?? {})).toEqual([btnDefault.id])
        const settledAfter = kernelLayout(prototypeDocument(resolved, state))
        expect(materializedHit(settledAfter, trigger).id).toBeTruthy()
      } finally {
        editor.dispose()
      }
    },
  )

  test('mounted nested while-pressing releases cleanly and never locks the pressed variant', async () => {
    const { doc, screen } = makeNestedFixture('while-pressing')
    const editor = new Editor(doc)
    const resolved = editor.state.doc
    const { dom, root } = mount()
    try {
      await act(async () => { root.render(<PrototypePlayer document={resolved} startNode={screen.id} onClose={() => {}} />) })
      const hit = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Hit"]')
      expect(hit()).toBeTruthy()
      await act(async () => {
        hit()!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
      })
      expect(hit()).toBeNull()
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
      })
      expect(dom.window.document.querySelector('[role="alert"]')).toBeNull()
      expect(hit()).toBeTruthy()
    } finally {
      editor.dispose()
    }
  })

  test('mounted while-pressing variant switch still delivers the same-layer click action', async () => {
    const { doc, screen, screenB } = makeNestedFixture('while-pressing', true)
    const editor = new Editor(doc)
    const resolved = editor.state.doc
    const { dom, root } = mount()
    try {
      await act(async () => { root.render(<PrototypePlayer document={resolved} startNode={screen.id} onClose={() => {}} />) })
      const hit = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Hit"]')
      expect(hit()).toBeTruthy()
      await act(async () => {
        hit()!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
      })
      expect(hit()).toBeNull()
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
      })
      expect(dom.window.document.querySelector('[role="alert"]')).toBeNull()
      expect(dom.window.document.querySelector('.prototype-player')?.getAttribute('data-presented-frame')).toBe(screenB.id)
    } finally {
      editor.dispose()
    }
  })
})

describe('issue 4498 - Back scroll history, overlays, springs and drag rebound', () => {
  test('scroll history restores the popped frame offset instead of overwriting it with current scroll', () => {
    const stateA = { current: 'A', history: [] as string[] }
    const stateB = { current: 'B', history: ['A'], navigation: { preserveScroll: false } }
    const first = applyScrollHistoryTransition([], stateA, stateB, { left: 0, top: 600 })
    expect(first.scroll).toEqual({ left: 0, top: 0 })
    expect(first.stack).toEqual([{ left: 0, top: 600 }])
    const stateC = { current: 'C', history: ['A', 'B'], navigation: { preserveScroll: false } }
    const second = applyScrollHistoryTransition(first.stack, stateB, stateC, { left: 0, top: 200 })
    expect(second.scroll).toEqual({ left: 0, top: 0 })
    expect(second.stack).toEqual([{ left: 0, top: 600 }, { left: 0, top: 200 }])
    const backToB = { current: 'B', history: ['A'], navigation: { preserveScroll: true } }
    const third = applyScrollHistoryTransition(second.stack, stateC, backToB, { left: 0, top: 0 })
    expect(third.scroll).toEqual({ left: 0, top: 200 })
    const backToA = { current: 'A', history: [], navigation: { preserveScroll: true } }
    const fourth = applyScrollHistoryTransition(third.stack, backToB, backToA, { left: 0, top: 0 })
    expect(fourth.scroll).toEqual({ left: 0, top: 600 })
    expect(fourth.stack).toEqual([])
  })

  test('mounted Back restores Frame A scroll position after Frame A -> Frame B -> Back', async () => {
    const doc = fixtureBlank()
    const a = frame('a', 'Frame A')
    a.prototypeOverflow = 'vertical'
    const b = frame('b', 'Frame B', 400)
    b.prototypeOverflow = 'vertical'
    const next = { ...node('rectangle', 20, 40, 100, 30), name: 'Next' }
    const back = { ...node('rectangle', 20, 40, 100, 30), name: 'Back' }
    a.children = [next.id]
    b.children = [back.id]
    doc.nodes = { [a.id]: a, [b.id]: b, [next.id]: next, [back.id]: back }
    doc.pages[0].children = [a.id, b.id]
    doc.prototype = {
      startNode: a.id,
      interactions: {
        [next.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }] }],
        [back.id]: [{ trigger: 'click', actions: [{ kind: 'back', transitionStyle: 'none' }] }],
      },
    }
    const { dom, root } = mount()
    dom.window.HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions) {
      this.scrollLeft = options?.left ?? 0
      this.scrollTop = options?.top ?? 0
    }
    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={a.id} onClose={() => {}} />) })
    const host = () => dom.window.document.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    host().scrollTop = 600
    await act(async () => { dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!.click() })
    expect(host().scrollTop).toBe(0)
    await act(async () => { dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click() })
    expect(host().scrollTop).toBe(600)
  })

  test('overlay and swap-overlay keep custom spring params and animate every directional style', () => {
    const doc = fixtureBlank()
    const a = frame('a', 'A')
    const overlay = frame('overlay', 'Overlay', 400)
    const overlay2 = frame('overlay2', 'Overlay2', 800)
    doc.nodes = { [a.id]: a, [overlay.id]: overlay, [overlay2.id]: overlay2 }
    doc.pages[0].children = [a.id, overlay.id, overlay2.id]
    const spring: SpringParams = { mass: 1, stiffness: 800, damping: 10 }
    const spring2: SpringParams = { mass: 2, stiffness: 400, damping: 30 }
    doc.prototype = {
      startNode: a.id,
      interactions: {
        [a.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id, transitionStyle: 'move-in-left', durationMs: 240, easingCurve: 'custom-spring', springPreset: 'custom', springParams: spring }] }],
        [overlay.id]: [{ trigger: 'click', actions: [{ kind: 'swap-overlay', target: overlay2.id, transitionStyle: 'push-top', durationMs: 200, easingCurve: 'custom-spring', springParams: spring2 }] }],
      },
    }
    let state = prototypeEvent(doc, initialPrototype(doc, a.id), a.id, 'click')
    expect(state.overlayPositions?.[0]?.motion).toMatchObject({ style: 'move-in-left', duration: 240, springParams: spring })
    expect(state.transitionSpringParams).toEqual(spring)
    state = prototypeEvent(doc, state, overlay.id, 'click')
    expect(state.overlayPositions?.[0]?.motion).toMatchObject({ style: 'push-top', duration: 200, springParams: spring2 })

    const offsets = { left: -120, right: 120, top: -80, bottom: 80 }
    for (const style of ['slide-left', 'slide-right', 'slide-top', 'slide-bottom', 'slide-out-left', 'slide-out-right', 'slide-out-top', 'slide-out-bottom', 'move-in-left', 'move-in-right', 'move-in-top', 'move-in-bottom', 'move-out-left', 'move-out-right', 'move-out-top', 'move-out-bottom', 'push-left', 'push-right', 'push-top', 'push-bottom'] as const) {
      const frames = overlayMotionFrames({ style, easing: 'linear', offsets })
      expect(frames.length, style).toBe(61)
      expect(frames[0].transform, style).not.toBe('translate(0px, 0px)')
      expect(frames.at(-1)?.transform, style).toBe('translate(0px, 0px)')
    }
    const dissolve = overlayMotionFrames({ style: 'dissolve', easing: 'linear', offsets })
    expect(dissolve[0].opacity).toBe(0)
    expect(dissolve.at(-1)?.opacity).toBe(1)
    const custom = overlayMotionFrames({ style: 'move-in-left', easing: 'custom-spring', springParams: spring, offsets })
    const fallback = overlayMotionFrames({ style: 'move-in-left', easing: 'custom-spring', offsets })
    expect(custom[15].transform).not.toBe(fallback[15].transform)
  })

  test('change-to transitions keep custom spring params', () => {
    const doc = fixtureBlank()
    const compSet = { ...node('section', 0, 0, 240, 100), componentSet: true, name: 'States' }
    const v1 = { ...node('frame', 8, 8, 80, 32), name: 'State=A', component: { variants: { State: 'A' }, properties: {} } }
    const v2 = { ...node('frame', 100, 8, 80, 32), name: 'State=B', component: { variants: { State: 'B' }, properties: {} } }
    compSet.children = [v1.id, v2.id]
    const screen = frame('screen', 'Screen')
    const inst = node('frame', 20, 20, 80, 32)
    inst.name = 'Instance'
    inst.instance = { componentId: v1.id, overrides: {}, propertyValues: {} }
    screen.children = [inst.id]
    doc.nodes = { [compSet.id]: compSet, [v1.id]: v1, [v2.id]: v2, [screen.id]: screen, [inst.id]: inst }
    doc.pages[0].children = [compSet.id, screen.id]
    const spring: SpringParams = { mass: 1, stiffness: 900, damping: 8 }
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [inst.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'change-to', target: v2.id, transitionStyle: 'dissolve', durationMs: 150,
            easingCurve: 'custom-spring', springPreset: 'custom', springParams: spring,
          }],
        }],
      },
    }
    const state = prototypeEvent(doc, initialPrototype(doc, screen.id), inst.id, 'click')
    expect(state.instanceStates?.[inst.id]).toBe(v2.id)
    expect(state.transitionSpringParams).toEqual(spring)
    expect(state.transitionMs).toBe(150)
  })

  test('drag rebound cancellation prevents a stale revert clock from pulling back a new navigation', async () => {
    const doc = fixtureBlank()
    const a = frame('a', 'Screen A')
    const b = frame('b', 'Screen B', 400)
    const c = frame('c', 'Screen C', 800)
    const dragCard = { ...node('rectangle', 20, 20, 360, 200), name: 'Drag Card' }
    const goC = { ...node('rectangle', 20, 40, 120, 32), name: 'Go C' }
    a.children = [dragCard.id]
    b.children = [goC.id]
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c, [dragCard.id]: dragCard, [goC.id]: goC }
    doc.pages[0].children = [a.id, b.id, c.id]
    doc.prototype = {
      startNode: a.id,
      interactions: {
        [dragCard.id]: [{ trigger: 'drag', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'slide-left', durationMs: 300 }] }],
        [goC.id]: [{ trigger: 'key', key: 'Enter', actions: [{ kind: 'navigate', target: c.id, transitionStyle: 'none' }] }],
      },
    }
    let fakeNow = 1000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrame = 1
    installTestGlobals({
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        const id = nextFrame++
        frames.set(id, callback)
        return id
      },
      cancelAnimationFrame: (id: number) => { frames.delete(id) },
    })
    const { dom, root } = mount()
    try {
      await act(async () => { root.render(<PrototypePlayer document={doc} startNode={a.id} onClose={() => {}} />) })
      const hotspot = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Drag Card"]')!
      await act(async () => {
        hotspot().dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 50 }))
      })
      fakeNow += 300
      await act(async () => {
        hotspot().dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 50 }))
      })
      expect(dom.window.document.querySelector('.prototype-player')?.getAttribute('data-drag-scrubbing')).toBe('true')
      fakeNow += 500
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 50 }))
      })
      expect(frames.size).toBeGreaterThan(0)
      const player = dom.window.document.querySelector<HTMLElement>('.prototype-player')!
      await act(async () => {
        player.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
      })
      for (let guard = 0; guard < 5 && frames.size > 0; guard++) {
        const pending = [...frames.entries()]
        frames.clear()
        for (const [, callback] of pending) callback(performance.now() + 5000)
      }
      expect(dom.window.document.querySelector('.prototype-player')?.getAttribute('data-presented-frame')).toBe(c.id)
    } finally {
      nowSpy.mockRestore()
    }
  })
})
