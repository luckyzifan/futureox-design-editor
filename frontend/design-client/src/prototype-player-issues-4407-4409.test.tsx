// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { PrototypePlayer } from './PrototypePlayer'
import { PrototypeWire } from './PrototypeWire'
import { PrototypeFlowBadges } from './PrototypeWire'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { prototypeLinks, type PrototypeLink } from './canvas-navigation'
import { scene } from './geometry'
import { insertInstance } from './components'
import { effectivePrototypeInteractions, initialPrototype, prototypeEvent, prototypeFixedViews } from './prototype'
import { setPrototypeTab } from './prototype-chrome'
import { writePrototypeDevicePreset } from './prototype-presentation'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return null
  },
}))

let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.useRealTimers()
  renderedDocs.length = 0
})

function makeEditor(doc = blank('proto')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('#4407 fixed prototype views', () => {
  test('prototypeFixedViews includes fixed descendants in ids and relocated overlay bounds', () => {
    const doc = blank('fixed')
    doc.schemaVersion = 37
    const frame = node('frame', 0, 0, 300, 200)
    frame.prototypeOverflow = 'vertical'
    const header = node('group', 0, 0, 300, 50); header.fixedToViewport = true
    const home = node('rectangle', 10, 10, 40, 30)
    const footer = node('group', 0, 1200, 300, 40); footer.fixedToViewport = true
    const tab = node('rectangle', 20, 5, 60, 30)
    header.children = [home.id]
    footer.children = [tab.id]
    frame.children = [header.id, footer.id]
    for (const item of [frame, header, home, footer, tab]) doc.nodes[item.id] = item
    doc.pages[0].children = [frame.id]
    const views = prototypeFixedViews(doc, frame.id, true)!
    expect(views.topIds.sort()).toEqual([header.id, footer.id].sort())
    expect([...views.ids].sort()).toEqual([header.id, home.id, footer.id, tab.id].sort())
    const fixedEntries = scene(views.fixed, doc.pages[0].id)
    const locatedTab = fixedEntries.find(entry => entry.id === tab.id)!
    expect(locatedTab.bounds.y).toBeCloseTo(165, 6)
  })

  test('mounted player places fixed child hotspots in the fixed layer at relocated viewport coordinates', async () => {
    const doc = blank('fixed player')
    doc.schemaVersion = 37
    const screen = node('frame', 0, 0, 300, 200); screen.name = 'Screen'
    screen.prototypeOverflow = 'vertical'
    const header = node('group', 0, 0, 300, 50); header.name = 'Nav'; header.fixedToViewport = true
    const home = node('rectangle', 10, 10, 40, 30); home.name = 'Home'
    header.children = [home.id]
    const body = node('rectangle', 0, 60, 300, 700); body.name = 'Body'
    const footer = node('group', 0, 1200, 300, 40); footer.name = 'Footer'; footer.fixedToViewport = true
    const tab = node('rectangle', 20, 5, 60, 30); tab.name = 'Tab'
    footer.children = [tab.id]
    const target = node('frame', 400, 0, 300, 200); target.name = 'Target'
    screen.children = [header.id, body.id, footer.id]
    doc.nodes = { [screen.id]: screen, [header.id]: header, [home.id]: home, [body.id]: body, [footer.id]: footer, [tab.id]: tab, [target.id]: target }
    doc.pages[0].children = [screen.id, target.id]
    doc.prototype = {
      interactions: {
        [home.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
        [tab.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
      },
    }
    validateDocument(doc)
    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />) })
    const fixedLayer = host.querySelector<HTMLElement>('[data-testid="prototype-fixed-layer"]')!
    expect(fixedLayer).not.toBeNull()
    const fixedHome = fixedLayer.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${home.id}"]`)
    const fixedTab = fixedLayer.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${tab.id}"]`)
    expect(fixedHome).not.toBeNull()
    expect(fixedTab).not.toBeNull()
    const scroll = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    const allHotspots = host.querySelectorAll<HTMLButtonElement>('.prototype-hotspot')
    expect(allHotspots).toHaveLength(2)
    expect([...allHotspots].every(button => button.closest('[data-testid="prototype-fixed-layer"]') !== null)).toBe(true)
    const zoom = parseFloat(fixedTab!.style.height) / 30
    expect(parseFloat(fixedTab!.style.top)).toBeCloseTo(165 * zoom, 2)
    await act(async () => { fixedTab!.click() })
    expect(host.querySelector('.prototype-player')?.getAttribute('data-presented-frame')).toBe(target.id)
  })
})

describe('#4407 manual overlay anchor', () => {
  test('manual overlayRelativePosition is placed relative to the trigger top-left', async () => {
    const doc = blank('manual overlay')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 300, 400); screen.name = 'Screen'
    const open = node('rectangle', 200, 300, 40, 30); open.name = 'Open manual above'
    screen.children = [open.id]
    const overlay = node('frame', 400, 0, 100, 60); overlay.name = 'Overlay'
    doc.nodes = { [screen.id]: screen, [open.id]: open, [overlay.id]: overlay }
    doc.pages[0].children = [screen.id, overlay.id]
    doc.prototype = {
      interactions: {
        [open.id]: [{
          trigger: 'click',
          actions: [{ kind: 'overlay', target: overlay.id, overlayPosition: { origin: 'manual', x: -80, y: -100, padding: 0, background: true } }],
        }],
      },
    }
    validateDocument(doc)
    const state = prototypeEvent(doc, initialPrototype(doc, screen.id), open.id, 'click')
    expect(state.overlayPositions?.[0]).toMatchObject({
      origin: 'manual', x: -80, y: -100, triggerId: open.id,
      triggerAnchor: { x: 200, y: 300, width: 40, height: 30 },
    })
    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />) })
    const hotspot = host.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${open.id}"]`)!
    expect(hotspot).not.toBeNull()
    await act(async () => { hotspot.click() })
    const wrapper = host.querySelector<HTMLElement>(`[data-prototype-overlay="${overlay.id}"]`)!
    expect(wrapper).not.toBeNull()
    const positioned = wrapper.firstElementChild as HTMLElement
    const scroll = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    const zoom = parseFloat(hotspot.style.width) / 40
    expect(parseFloat(positioned.style.left)).toBeCloseTo((200 - 80) * zoom, 2)
    expect(parseFloat(positioned.style.top)).toBeCloseTo((300 - 100) * zoom, 2)
    expect(scroll).not.toBeNull()
  })
})

describe('#4409 canvas wires and interaction popup', () => {
  const popupLink: PrototypeLink = {
    id: 'src:0:0', sourceId: 'src', targetId: 'dst',
    from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, c1: { x: 40, y: 0 }, c2: { x: 60, y: 0 }, offPage: false,
  }

  function popupDoc(trigger: 'click' | 'after-delay' | 'while-hovering' = 'click', action: any = { kind: 'navigate', target: 'dst', durationMs: 300 }) {
    const doc = blank('popup')
    doc.schemaVersion = 38
    const src = node('frame', 0, 0, 100, 100)
    const dst = node('frame', 200, 0, 100, 100)
    src.name = 'Src'; dst.name = 'Dst'
    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]
    doc.prototype = { interactions: { [src.id]: [{ trigger, actions: [{ ...action, target: dst.id }] }] } }
    return { doc, src, dst }
  }

  test('popup shows Smart Animate and all transitions, and labels extended triggers', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc } = popupDoc()
    const editor = makeEditor(doc)
    const srcId = Object.keys(doc.prototype!.interactions)[0]
    const interaction = doc.prototype!.interactions[srcId][0]
    await act(async () => {
      root.render(<CanvasPrototypeInteractionPopover
        editor={editor} link={popupLink} interaction={interaction} action={interaction.actions[0]}
        sourceId={srcId} eventIdx={0} actionIdx={0} document={doc}
        displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }}
        uiMode="figma" rulers={false} locale="en" onClose={() => {}} />)
    })
    const transitionTrigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="Transition"]')!
    const chooseTransition = async (value: string) => {
      await act(async () => { transitionTrigger().click() })
      const optionText = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="Transition"] [role="option"]')].map(option => option.textContent)
      expect(optionText).toContain('Smart Animate')
      expect(optionText).toContain('Push left')
      expect(optionText).toContain('Move out bottom')
      expect(optionText).toContain('Slide out top')
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="Transition"] [role="option"][data-value="${value}"]`)!.click()
      })
    }
    expect(transitionTrigger().textContent).toContain('Smart Animate')
    expect(host.textContent).toContain('On click')
    await chooseTransition('move-in-left')
    expect(editor.state.doc.prototype!.interactions[srcId][0].actions[0].transitionStyle).toBe('move-in-left')
    await chooseTransition('')
    expect(editor.state.doc.prototype!.interactions[srcId][0].actions[0].transitionStyle).toBeUndefined()
  })

  test('popup labels after-delay and while-hovering and preserves overlay.transitionStyle (#4646)', async () => {
    const { doc, dst } = popupDoc('after-delay', { kind: 'overlay' })
    const editor = makeEditor(doc)
    const srcId = Object.keys(doc.prototype!.interactions)[0]
    const interaction = doc.prototype!.interactions[srcId][0]
    await act(async () => {
      root.render(<CanvasPrototypeInteractionPopover
        editor={editor} link={popupLink} interaction={interaction} action={interaction.actions[0]}
        sourceId={srcId} eventIdx={0} actionIdx={0} document={doc}
        displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }}
        uiMode="figma" rulers={false} locale="en" onClose={() => {}} />)
    })
    expect(host.textContent).toContain('After delay')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Transition"]')!.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Transition"] [role="option"][data-value="dissolve"]')!.click()
    })
    expect(editor.state.doc.prototype!.interactions[srcId][0].actions[0].transitionStyle).toBe('dissolve')
    expect(editor.state.doc.prototype!.interactions[srcId][0].actions[0].durationMs).toBeUndefined()
    await act(async () => { root.unmount() })
    root = createRoot(host)
    const hoverDoc = popupDoc('while-hovering', { kind: 'navigate', target: dst.id })
    const hoverEditor = makeEditor(hoverDoc.doc)
    const hoverSrc = Object.keys(hoverDoc.doc.prototype!.interactions)[0]
    const hoverInteraction = hoverDoc.doc.prototype!.interactions[hoverSrc][0]
    await act(async () => {
      root.render(<CanvasPrototypeInteractionPopover
        editor={hoverEditor} link={popupLink} interaction={hoverInteraction} action={hoverInteraction.actions[0]}
        sourceId={hoverSrc} eventIdx={0} actionIdx={0} document={hoverDoc.doc}
        displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }}
        uiMode="figma" rulers={false} locale="en" onClose={() => {}} />)
    })
    expect(host.textContent).toContain('While hovering')
  })

  test('prototypeLinks draws change-to, swap-overlay and swap-with wires', () => {
    const doc = blank('wires')
    const a = node('frame', 0, 0, 100, 100)
    const b = node('frame', 200, 0, 100, 100)
    const c = node('frame', 400, 0, 100, 100)
    const d = node('frame', 600, 0, 100, 100)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c, [d.id]: d }
    doc.pages[0].children = [a.id, b.id, c.id, d.id]
    doc.prototype = {
      interactions: {
        [a.id]: [{ trigger: 'click', actions: [
          { kind: 'change-to', target: b.id },
          { kind: 'swap-overlay', target: c.id },
          { kind: 'swap-with', target: d.id },
        ] }],
      },
    }
    const links = prototypeLinks(doc, doc.pages[0].id)
    expect(links.map(link => link.id)).toEqual([`${a.id}:0:0`, `${a.id}:0:1`, `${a.id}:0:2`])
    expect(links.map(link => link.targetId)).toEqual([b.id, c.id, d.id])
  })

  test('#4700 wire picker retargets the played instance override', async () => {
    const doc = blank('wire imported override')
    const master = node('frame', 0, 0, 80, 50)
    master.component = { variants: {}, properties: {} }
    const previous = node('frame', 310, 0, 100, 80)
    const destination = node('frame', 470, 0, 100, 80)
    doc.nodes = { [master.id]: master, [previous.id]: previous, [destination.id]: destination }
    doc.pages[0].children = [master.id, previous.id, destination.id]
    const id = insertInstance(doc, master.id, doc.pages[0].id, { x: 150, y: 0 })
    doc.nodes[id].instance!.overrides.$root = {
      prototypeInteractions: [{ trigger: 'click', actions: [
        { kind: 'navigate', target: previous.id, transitionStyle: 'dissolve' },
      ] }],
    }
    const editor = makeEditor(doc)
    editor.select([id])
    const entries = scene(editor.state.doc, editor.state.page)
    await act(async () => root.render(<PrototypeWire editor={editor} entries={entries}
      view={{ x: 0, y: 0, zoom: 1 }} locale="en" />))
    const handle = host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!
    expect(handle).not.toBeNull()
    await act(async () => { handle.click() })
    const choice = host.querySelector<HTMLButtonElement>('.prototype-wire-choice [role="combobox"]')!
    expect(choice).not.toBeNull()
    await act(async () => { choice.click() })
    const destinationOption = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${destination.id}"]`)!
    expect(destinationOption).not.toBeNull()
    await act(async () => { destinationOption.click() })
    const actions = effectivePrototypeInteractions(editor.authoredDocument, id).flatMap(event => event.actions)
    expect(actions).toEqual([{ kind: 'navigate', target: destination.id, transitionStyle: 'dissolve' }])
    expect(editor.authoredDocument.prototype?.interactions[id]).toBeUndefined()
    const figmaLinks = prototypeLinks(editor.state.doc, editor.state.page, undefined, true)
    expect(figmaLinks.filter(link => link.sourceId === id).map(link => link.targetId)).toEqual([destination.id])
    expect(prototypeLinks(editor.state.doc, editor.state.page).some(link => link.sourceId === id)).toBe(false)
  })

  test('PrototypeWire targets sibling variants and sections without leaking cross-set variants, and rewires a single click interaction', async () => {
    const doc = blank('wire targets')
    doc.schemaVersion = 35
    const source = node('frame', 0, 0, 100, 100); source.name = 'Source'
    const topFrame = node('frame', 200, 0, 100, 100); topFrame.name = 'Top frame'
    const section = node('section', 400, 0, 160, 100); section.name = 'Section'
    const variantParent = node('frame', 600, 0, 120, 100); variantParent.name = 'Set'; variantParent.componentSet = true
    const variantOff = node('frame', 0, 0, 80, 40); variantOff.name = 'State=Off'; variantOff.component = { variants: { State: 'Off' }, properties: {} }
    const variant = node('frame', 0, 50, 80, 40); variant.name = 'State=On'; variant.component = { variants: { State: 'On' }, properties: {} }
    variantParent.children = [variantOff.id, variant.id]
    doc.nodes = { [source.id]: source, [topFrame.id]: topFrame, [section.id]: section, [variantParent.id]: variantParent, [variantOff.id]: variantOff, [variant.id]: variant }
    doc.pages[0].children = [source.id, topFrame.id, section.id, variantParent.id]
    const editor = makeEditor(doc)
    editor.select([source.id])
    const renderWire = async () => {
      const entries = scene(editor.state.doc, editor.state.page)
      const view = { x: 0, y: 0, zoom: 1 }
      await act(async () => {
        root.render(<div>
          <PrototypeFlowBadges document={editor.state.doc} page={editor.state.page} entries={entries} view={view} size={{ width: 1000, height: 800 }} locale="en" onPreview={() => {}} />
          <PrototypeWire editor={editor} entries={entries} view={view} locale="en" />
        </div>)
      })
    }
    await renderWire()
    const handle = () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!
    const openWireOptions = async () => {
      await act(async () => { handle().click() })
      const choice = host.querySelector<HTMLButtonElement>('.prototype-wire-choice [role="combobox"]')!
      await act(async () => { choice.click() })
    }
    await openWireOptions()
    const frameOptions = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(option => option.textContent)
    expect(frameOptions).toEqual(expect.arrayContaining(['Top frame', 'Section']))
    expect(frameOptions).not.toContain('State=On')
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${topFrame.id}"]`)!.click()
    })
    expect(editor.state.doc.prototype!.interactions[source.id]).toHaveLength(1)
    await openWireOptions()
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${section.id}"]`)!.click()
    })
    expect(editor.state.doc.prototype!.interactions[source.id]).toHaveLength(1)
    expect(editor.state.doc.prototype!.interactions[source.id][0].actions[0].target).toBe(section.id)

    // Sibling variant inside the same componentSet can wire directly to State=On (change-to).
    editor.select([variantOff.id])
    await renderWire()
    await openWireOptions()
    expect([...document.querySelectorAll('[role="listbox"] [role="option"]')].map(option => option.textContent)).toContain('State=On')
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${variant.id}"]`)!.click()
    })
    expect(editor.state.doc.prototype!.interactions[variantOff.id][0].actions[0]).toMatchObject({ kind: 'change-to', target: variant.id })
  })
})

describe('#4409 transition smart animate flag and device preview viewport', () => {
  test('transitionShouldSmartAnimate is not skipped for directional transitions', () => {
    const doc = blank('directional smart')
    doc.schemaVersion = 38
    const from = node('frame', 0, 0, 200, 200)
    const to = node('frame', 300, 0, 200, 200)
    const cardA = node('rectangle', 20, 20, 80, 40); cardA.name = 'Card'
    const cardB = node('rectangle', 60, 80, 120, 80); cardB.name = 'Card'
    from.children = [cardA.id]; to.children = [cardB.id]
    doc.nodes = { [from.id]: from, [to.id]: to, [cardA.id]: cardA, [cardB.id]: cardB }
    doc.pages[0].children = [from.id, to.id]
    const state = prototypeEvent(doc, initialPrototype(doc, from.id), from.id, 'click', {
      trigger: 'click', actions: [{
        kind: 'navigate', target: to.id, transitionStyle: 'slide-left',
        transitionShouldSmartAnimate: true, durationMs: 300,
      }],
    })
    expect(state.transitionStyle).toBe('slide-left')
    expect(state.transition).toBeDefined()
    expect(state.transition?.magicMove.length).toBeGreaterThan(0)
    const off = prototypeEvent(doc, initialPrototype(doc, from.id), from.id, 'click', {
      trigger: 'click', actions: [{
        kind: 'navigate', target: to.id, transitionStyle: 'slide-left',
        transitionShouldSmartAnimate: false, durationMs: 300,
      }],
    })
    expect(off.transition).toBeUndefined()
  })

  test('device frame preset size and orientation drive the preview viewport', async () => {
    const doc = blank('device viewport')
    doc.schemaVersion = 12
    const screen = node('frame', 0, 0, 402, 874); screen.name = 'Screen'
    doc.nodes = { [screen.id]: screen }
    doc.pages[0].children = [screen.id]
    writePrototypeDevicePreset(doc, screen, 'iphone-16-pro')
    await act(async () => {
      root.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={screen.id} onClose={() => {}} />)
    })
    const scroll = () => host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    const portraitWidth = parseFloat(scroll().style.width)
    const portraitHeight = parseFloat(scroll().style.height)
    expect(portraitWidth / portraitHeight).toBeCloseTo(402 / 874, 2)
    const options = host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!
    options.open = true
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-orientation"]')!.click()
    })
    const landscapeWidth = parseFloat(scroll().style.width)
    const landscapeHeight = parseFloat(scroll().style.height)
    expect(landscapeWidth / landscapeHeight).toBeCloseTo(874 / 402, 2)
  })
})


test('#4409 after-delay triggers once per entry and does not restart on value or visibility changes', async () => {
  vi.useFakeTimers()
  const doc = blank('after delay once')
  doc.schemaVersion = 38
  const screen = node('frame', 0, 0, 200, 200); screen.name = 'Screen'
  const timer = node('rectangle', 10, 10, 30, 30); timer.name = 'Timer'
  const bar = node('rectangle', 60, 10, 50, 50); bar.name = 'Bar'
  screen.children = [timer.id, bar.id]
  doc.nodes = { [screen.id]: screen, [timer.id]: timer, [bar.id]: bar }
  doc.pages[0].children = [screen.id]
  doc.prototype = {
    interactions: {
      [timer.id]: [{ trigger: 'after-delay', delayMs: 100, actions: [{ kind: 'set-visibility', target: bar.id }] }],
    },
  }
  validateDocument(doc)
  await act(async () => {
    root.render(<PrototypePlayer document={doc} startNode={screen.id} onClose={() => {}} />)
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(350) })
  const last = renderedDocs.at(-1)!
  expect(last.nodes[bar.id].visible).toBe(false)
})


test('#4409 push-left and move-in-left travel toward the left', async () => {
  for (const style of ['push-left', 'move-in-left'] as const) {
    const doc = blank(`direction ${style}`)
    doc.schemaVersion = 38
    const a = node('frame', 0, 0, 200, 200); a.name = 'A'
    const b = node('frame', 300, 0, 200, 200); b.name = 'B'
    const go = node('rectangle', 20, 20, 80, 40); go.name = 'Go'
    a.children = [go.id]
    doc.nodes = { [a.id]: a, [b.id]: b, [go.id]: go }
    doc.pages[0].children = [a.id, b.id]
    doc.prototype = { interactions: { [go.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: style, durationMs: 300 }] }] } }
    await act(async () => { root.render(<PrototypePlayer document={doc} startNode={a.id} onClose={() => {}} />) })
    const hotspot = host.querySelector<HTMLButtonElement>(`.prototype-hotspot[data-prototype-owner="${go.id}"]`)!
    await act(async () => { hotspot.click() })
    const scroll = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    const layers = [...scroll.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.style.transform.startsWith('translate('))
    expect(layers.length).toBeGreaterThanOrEqual(2)
    const currentLayer = layers.find(layer => layer.style.transform !== layers[0].style.transform || layers.length === 2 && layer === layers[1])!
    const values = currentLayer.style.transform.match(/translate\(([-0-9.]+)%,([-0-9.]+)%\)/)
    expect(values).not.toBeNull()
    expect(Number(values![1])).toBeGreaterThan(0)
    await act(async () => { root.unmount() })
    root = createRoot(host)
  }
})
