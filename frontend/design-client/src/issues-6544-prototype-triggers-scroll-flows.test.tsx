// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { insertInstance } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { PrototypeFlowsPanel } from './PrototypeFlowsPanel'
import { PrototypePlayer } from './PrototypePlayer'
import { addPrototypeFlow, prototypeFlowsOnPage, updatePrototypeFlow } from './prototype-flows'
import { nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { orderedSteppablePreviewFrames } from './prototype-preview-layout'
import { canRemovePrototypeLinks, linkedSelection, removePrototypeLinks } from './sketch-prototype-actions'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) =>
    React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

let host: HTMLDivElement
let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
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
  editor?.dispose()
  editor = undefined
  host.remove()
  document.body.replaceChildren()
  renderedDocs.length = 0
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function loopingVariantFixture() {
  const doc = blank('Looping after-delay #6544')
  doc.schemaVersion = 39
  const set = node('section', 0, 0, 260, 120)
  set.name = 'PulseSet'
  set.componentSet = true
  const varA = node('frame', 10, 10, 80, 40)
  varA.name = 'State=A'
  varA.component = { variants: { State: 'A' }, properties: {} }
  const varB = node('frame', 110, 10, 80, 40)
  varB.name = 'State=B'
  varB.component = { variants: { State: 'B' }, properties: {} }
  set.children = [varA.id, varB.id]

  const screen = node('frame', 400, 0, 320, 320)
  screen.name = 'Screen1'
  const overlay = node('frame', 800, 0, 240, 200)
  overlay.name = 'OverlaySheet'
  const openBtn = node('rectangle', 10, 160, 100, 32)
  openBtn.name = 'OpenOverlay'
  screen.children = [openBtn.id]

  for (const item of [set, varA, varB, screen, overlay, openBtn]) doc.nodes[item.id] = item
  doc.pages[0].children = [set.id, screen.id, overlay.id]

  const screenInst = insertInstance(doc, varA.id, doc.pages[0].id, { x: 420, y: 20 }, screen.id)
  const overlayInst = insertInstance(doc, varA.id, doc.pages[0].id, { x: 820, y: 20 }, overlay.id)

  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'C', modes: ['m'], defaultMode: 'm' }
  doc.designSystem.activeModes.c = 'm'
  doc.designSystem.variables.tick = { name: 'tick', collection: 'c', kind: 'number', values: { m: 0 } }

  doc.prototype = {
    startNode: screen.id,
    interactions: {
      [varA.id]: [{ trigger: 'after-delay', delayMs: 20, actions: [{ kind: 'change-to', target: varB.id, transitionStyle: 'none' }] }],
      [varB.id]: [{ trigger: 'after-delay', delayMs: 20, actions: [{ kind: 'change-to', target: varA.id, transitionStyle: 'none' }] }],
      [screen.id]: [{ trigger: 'after-delay', delayMs: 20, actions: [{ kind: 'set-variable', target: 'tick', expression: { kind: 'binary', op: 'add', left: { kind: 'variable', id: 'tick' }, right: { kind: 'literal', value: 1 } } }] }],
      [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id, transitionStyle: 'none' }] }],
    },
  }
  return { doc, varA, varB, screen, overlay, openBtn, screenInst, overlayInst }
}

describe('#6544 prototype triggers, scroll, fixed/sticky links, flows, and Sketch lock protection', () => {
  test('looping after-delay interactive components keep cycling past cycle 1 in both main screen and overlay while one-shot screen delays fire once', async () => {
    vi.useFakeTimers()
    const { doc, varA, varB, screen, screenInst, overlayInst } = loopingVariantFixture()
    await act(async () => {
      root?.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />)
    })

    const currentVariant = (instId: string) => renderedDocs.at(-1)?.nodes[instId]?.instance?.componentId
    expect(currentVariant(screenInst)).toBe(varA.id)

    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(screenInst)).toBe(varB.id)
    expect(renderedDocs.at(-1)?.designSystem?.variables.tick.values.m).toBe(1)

    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(screenInst)).toBe(varA.id)
    // Non-looping screen after-delay must NOT re-fire on subsequent variant changes.
    expect(renderedDocs.at(-1)?.designSystem?.variables.tick.values.m).toBe(1)

    // Cycle 2 and 3 must keep toggling (previously froze permanently at varA).
    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(screenInst)).toBe(varB.id)
    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(screenInst)).toBe(varA.id)
    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(screenInst)).toBe(varB.id)
    expect(renderedDocs.at(-1)?.designSystem?.variables.tick.values.m).toBe(1)

    // Open overlay and verify looping after-delay inside PrototypeOverlay also continues past cycle 1.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="OpenOverlay"]')?.click()
    })
    expect(currentVariant(overlayInst)).toBe(varA.id)
    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(overlayInst)).toBe(varB.id)
    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(overlayInst)).toBe(varA.id)
    await act(async () => { vi.advanceTimersByTime(25) })
    expect(currentVariant(overlayInst)).toBe(varB.id)
  })

  test('Escape dispatched on document.body fires authored Escape key triggers before closing the player', async () => {
    const doc = blank('Escape trigger precedence #6544')
    doc.schemaVersion = 39
    const screen1 = node('frame', 0, 0, 400, 300)
    screen1.name = 'Screen1'
    const screen2 = node('frame', 500, 0, 400, 300)
    screen2.name = 'Screen2'
    doc.nodes = { [screen1.id]: screen1, [screen2.id]: screen2 }
    doc.pages[0].children = [screen1.id, screen2.id]
    doc.prototype = {
      startNode: screen1.id,
      interactions: {
        [screen1.id]: [{ trigger: 'key', key: 'Escape', actions: [{ kind: 'navigate', target: screen2.id, transitionStyle: 'none' }] }],
      },
    }
    const onClose = vi.fn()
    await act(async () => {
      root?.render(<PrototypePlayer document={doc} presentation startNode={screen1.id} onClose={onClose} />)
    })

    const presentedFrame = () => host.querySelector<HTMLElement>('[data-presented-frame]')?.dataset.presentedFrame
    expect(presentedFrame()).toBe(screen1.id)

    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(presentedFrame()).toBe(screen2.id)

    // Once on Screen2 (no authored Escape trigger), Escape on document.body closes the player.
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('non-overflow scroll containers pass wheel events to parent scroll containers instead of eating them', () => {
    const doc = blank('Non-overflow scroll #6544')
    const rootFrame = node('frame', 0, 0, 400, 500)
    const outer = node('frame', 20, 20, 300, 200)
    outer.prototypeOverflow = 'vertical'
    const nonOverflowCard = node('frame', 10, 10, 260, 120)
    nonOverflowCard.prototypeOverflow = 'vertical'
    const smallChild = node('rectangle', 10, 10, 100, 60)
    nonOverflowCard.children = [smallChild.id]
    const tallSibling = node('rectangle', 10, 140, 260, 300)
    outer.children = [nonOverflowCard.id, tallSibling.id]

    const standaloneCard = node('frame', 20, 260, 260, 120)
    standaloneCard.prototypeOverflow = 'vertical'
    const standaloneChild = node('rectangle', 10, 10, 100, 50)
    standaloneCard.children = [standaloneChild.id]

    rootFrame.children = [outer.id, standaloneCard.id]
    for (const item of [rootFrame, outer, nonOverflowCard, smallChild, tallSibling, standaloneCard, standaloneChild]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [rootFrame.id]

    const view = nestedPrototypeView(doc, rootFrame.id, {}, true)
    const entries = scene(view.doc, doc.pages[0].id)

    // Hovering over nonOverflowCard (max.y === 0) inside overflowing outer scrolls outer instead of stalling at { nonOverflowCard, 0, 0 }.
    expect(nestedPrototypeScroll(view, entries, { x: 80, y: 80 }, { x: 0, y: 80 }, {})).toEqual({
      id: outer.id,
      x: 0,
      y: 80,
    })

    // Hovering over standalone non-overflowing card with no scrollable nested ancestor returns undefined so root screen scrolls natively.
    expect(nestedPrototypeScroll(view, entries, { x: 80, y: 310 }, { x: 0, y: 80 }, {})).toBeUndefined()
  })

  test('text links inside fixed and sticky layers remain clickable and open external link confirmation', async () => {
    const doc = blank('Fixed and sticky text links #6544')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 400, 400)
    screen.prototypeOverflow = 'vertical'
    const fixedBar = node('frame', 0, 0, 400, 48)
    fixedBar.fixedToViewport = true
    const fixedLink = node('text', 12, 10, 120, 24)
    fixedLink.name = 'FixedLink'
    fixedLink.text = 'Fixed Docs'
    fixedLink.textRuns = [{ start: 0, end: 10, link: 'https://fixed.example.com/' }]
    fixedBar.children = [fixedLink.id]

    const stickyHeader = node('frame', 0, 120, 400, 40)
    stickyHeader.stickyScroll = true
    const stickyLink = node('text', 12, 8, 120, 24)
    stickyLink.name = 'StickyLink'
    stickyLink.text = 'Sticky Docs'
    stickyLink.textRuns = [{ start: 0, end: 11, link: 'https://sticky.example.com/' }]
    stickyHeader.children = [stickyLink.id]

    const tallBody = node('rectangle', 0, 200, 400, 1000)
    screen.children = [fixedBar.id, stickyHeader.id, tallBody.id]
    for (const item of [screen, fixedBar, fixedLink, stickyHeader, stickyLink, tallBody]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [screen.id]

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />)
    })

    const fixedHotspot = host.querySelector<HTMLButtonElement>('[data-testid="prototype-fixed-layer"] [data-testid="prototype-text-link-hotspot"]')
    expect(fixedHotspot).not.toBeNull()
    expect(fixedHotspot?.dataset.linkUrl).toBe('https://fixed.example.com/')
    expect(fixedHotspot?.style.pointerEvents).toBe('auto')
    await act(async () => { fixedHotspot?.click() })
    expect(host.textContent).toContain('https://fixed.example.com/')

    // Dismiss the first confirmation banner and click the sticky text link.
    await act(async () => {
      const cancel = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Cancel'))
      cancel?.click()
    })

    const stickyHotspot = host.querySelector<HTMLButtonElement>('[data-testid="prototype-sticky-layer"] [data-testid="prototype-text-link-hotspot"]')
    expect(stickyHotspot).not.toBeNull()
    expect(stickyHotspot?.dataset.linkUrl).toBe('https://sticky.example.com/')
    expect(stickyHotspot?.style.pointerEvents).toBe('auto')
    await act(async () => { stickyHotspot?.click() })
    expect(host.textContent).toContain('https://sticky.example.com/')
  })

  test('prototype flow panel and flow mutators reject component-set variants as flow starting points', async () => {
    const doc = blank('Variant flow rejection #6544')
    doc.schemaVersion = 39
    const set = node('section', 0, 0, 260, 140)
    set.name = 'ButtonSet'
    set.componentSet = true
    const variant = node('frame', 20, 20, 100, 40)
    variant.name = 'State=Default'
    variant.component = { variants: { State: 'Default' }, properties: {} }
    set.children = [variant.id]

    const screen1 = node('frame', 340, 0, 320, 640)
    screen1.name = 'Screen1'
    const screen2 = node('frame', 700, 0, 320, 640)
    screen2.name = 'Screen2'
    for (const item of [set, variant, screen1, screen2]) doc.nodes[item.id] = item
    doc.pages[0].children = [set.id, screen1.id, screen2.id]
    const pageId = doc.pages[0].id

    expect(() => addPrototypeFlow(doc, pageId, variant.id)).toThrow('请选择可编辑的顶层画框')

    // Legacy startNode pointing to a component-set variant is ignored.
    const legacyDoc = structuredClone(doc)
    legacyDoc.prototype = { startNode: variant.id, interactions: {} }
    expect(prototypeFlowsOnPage(legacyDoc, pageId)).toEqual([])

    addPrototypeFlow(doc, pageId, screen1.id)
    const flowId = prototypeFlowsOnPage(doc, pageId)[0].id
    expect(() => updatePrototypeFlow(doc, pageId, flowId, { startNode: variant.id })).toThrow('无效或重复的原型起点')

    // PrototypeFlowsPanel disables Add starting point when a variant is selected.
    editor = new Editor(doc)
    editor.select([variant.id])
    await act(async () => {
      root?.render(
        <PrototypeFlowsPanel editor={editor!} doc={editor!.state.doc} pageId={pageId} selection={[variant.id]} onPreview={() => {}} />,
      )
    })
    const addButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Add starting point'))
    expect(addButton?.disabled).toBe(true)

    // The existing flow's Start selector must list Screen2 but not the component-set variant.
    const startTrigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label^="Starting frame"]')
    expect(startTrigger).not.toBeNull()
    await act(async () => { startTrigger?.click() })
    const optionValues = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map(opt => opt.dataset.value)
    expect(optionValues).toContain(screen2.id)
    expect(optionValues).not.toContain(variant.id)
  })

  test('orderedSteppablePreviewFrames includes frames reachable via swap-with edges', () => {
    const doc = blank('Swap-with steppable #6544')
    doc.schemaVersion = 39
    const a = node('frame', 0, 0, 320, 640); a.name = 'A'
    const b = node('frame', 400, 0, 320, 640); b.name = 'B'
    const c = node('frame', 800, 0, 320, 640); c.name = 'C'
    const overlay = node('frame', 1200, 0, 200, 200); overlay.name = 'Overlay'
    const isolated = node('frame', 1500, 0, 320, 640); isolated.name = 'Isolated'
    for (const item of [a, b, c, overlay, isolated]) doc.nodes[item.id] = item
    doc.pages[0].children = [a.id, b.id, c.id, overlay.id, isolated.id]
    doc.prototype = {
      flows: [{ id: 'flow-a', name: 'Flow 1', startNode: a.id }],
      interactions: {
        [a.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: b.id }] },
          { trigger: 'hover', actions: [{ kind: 'overlay', target: overlay.id }] },
        ],
        [b.id]: [{ trigger: 'click', actions: [{ kind: 'swap-with', target: c.id }] }],
      },
    }

    const steppable = orderedSteppablePreviewFrames(doc, doc.pages[0].id, a.id)
    expect(steppable.map(item => item.id)).toEqual([a.id, b.id, c.id])
  })

  test('Sketch Remove All Interactions rejects locked subtrees and clears individually selected editable siblings', () => {
    const doc = blank('Sketch locked clear #6544')
    doc.schemaVersion = 39
    const frame = node('frame', 0, 0, 320, 640)
    const target = node('frame', 400, 0, 320, 640)
    const lockedLeaf = node('rectangle', 10, 10, 80, 30)
    lockedLeaf.locked = true
    const lockedGroup = node('group', 10, 60, 100, 40)
    lockedGroup.locked = true
    const childInLockedGroup = node('rectangle', 0, 0, 80, 30)
    lockedGroup.children = [childInLockedGroup.id]
    const unlockedLeaf = node('rectangle', 10, 120, 80, 30)
    frame.children = [lockedLeaf.id, lockedGroup.id, unlockedLeaf.id]

    const lockedOnlyFrame = node('frame', 800, 0, 320, 640)
    const lockedOnlyChild = node('rectangle', 10, 10, 80, 30)
    lockedOnlyChild.locked = true
    lockedOnlyFrame.children = [lockedOnlyChild.id]

    for (const item of [frame, target, lockedLeaf, lockedGroup, childInLockedGroup, unlockedLeaf, lockedOnlyFrame, lockedOnlyChild]) {
      doc.nodes[item.id] = item
    }
    doc.pages[0].children = [frame.id, target.id, lockedOnlyFrame.id]
    const nav = [{ trigger: 'click' as const, actions: [{ kind: 'navigate' as const, target: target.id }] }]
    doc.prototype = {
      interactions: {
        [lockedLeaf.id]: structuredClone(nav),
        [childInLockedGroup.id]: structuredClone(nav),
        [unlockedLeaf.id]: structuredClone(nav),
        [lockedOnlyChild.id]: structuredClone(nav),
      },
    }

    editor = new Editor(doc)

    // 1. Directly selecting a locked layer refuses removal.
    editor.select([lockedLeaf.id])
    expect(linkedSelection(editor)).toEqual([])
    expect(canRemovePrototypeLinks(editor)).toBe(false)
    expect(removePrototypeLinks(editor)).toBe(false)
    expect(editor.state.doc.prototype?.interactions[lockedLeaf.id]).toHaveLength(1)

    // 2. Directly selecting an unlocked child under a locked ancestor refuses removal.
    editor.select([childInLockedGroup.id])
    expect(canRemovePrototypeLinks(editor)).toBe(false)
    expect(removePrototypeLinks(editor)).toBe(false)
    expect(editor.state.doc.prototype?.interactions[childInLockedGroup.id]).toHaveLength(1)

    // 3. Selecting an unlocked frame whose only linked child is locked refuses removal.
    editor.select([lockedOnlyFrame.id])
    expect(canRemovePrototypeLinks(editor)).toBe(false)
    expect(removePrototypeLinks(editor)).toBe(false)
    expect(editor.state.doc.prototype?.interactions[lockedOnlyChild.id]).toHaveLength(1)

    // #7455 makes removal atomic for any mixed locked subtree.
    editor.select([frame.id])
    const before = editor.authoredDocument
    expect(linkedSelection(editor)).toEqual([])
    expect(canRemovePrototypeLinks(editor)).toBe(false)
    expect(removePrototypeLinks(editor)).toBe(false)
    expect(editor.authoredDocument).toBe(before)
    editor.select([unlockedLeaf.id])
    expect(linkedSelection(editor)).toEqual([unlockedLeaf.id])
    expect(canRemovePrototypeLinks(editor)).toBe(true)
    expect(removePrototypeLinks(editor)).toBe(true)
    expect(editor.state.doc.prototype?.interactions[unlockedLeaf.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions[lockedLeaf.id]).toHaveLength(1)
    expect(editor.state.doc.prototype?.interactions[childInLockedGroup.id]).toHaveLength(1)
  })
})
