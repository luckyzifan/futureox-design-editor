// @vitest-environment jsdom
import React, { act, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createClip, recordKeyframe, type AnimationSample } from './animation'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { scene } from './geometry'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { blank, defaultLayout, node, paint, uid, type Bounds, type DesignDocument } from './model'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { followInlinePrototypeFrame } from './prototype-player-runtime'
import { PrototypePlayer } from './PrototypePlayer'
import { Preview } from './PrototypeWindow'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'
import { setSketchOverlay } from './sketch-overlay'
import { SketchCanvasOverlay } from './SketchCanvasOverlay'

const capturedSurfaces: Array<{ doc: DesignDocument; animation?: AnimationSample | null }> = []

vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument; animation?: AnimationSample | null; width: number; height: number }) => {
    capturedSurfaces.push({ doc: props.document, animation: props.animation })
    return React.createElement('div', {
      'data-testid': 'mock-kernel-surface',
      'data-animation-clip': props.animation?.clipId ?? '',
      'data-animation-time': props.animation ? String(props.animation.timeMs) : '',
    })
  },
}))

vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ pageId, id, box, zoom }: { pageId: string; id: string; box: Bounds; zoom: number }) =>
    React.createElement('div', {
      'data-testid': 'mock-transparent-overlay',
      'data-page-id': pageId,
      'data-node-id': id,
      'data-box': JSON.stringify(box),
      'data-zoom': String(zoom),
    }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  capturedSurfaces.length = 0
  interfacePreference.reset()
  if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.scrollTo !== 'function') {
    HTMLElement.prototype.scrollTo = function (xOrOptions?: ScrollToOptions | number, y?: number) {
      if (typeof xOrOptions === 'object' && xOrOptions !== null) {
        if (typeof xOrOptions.left === 'number') this.scrollLeft = xOrOptions.left
        if (typeof xOrOptions.top === 'number') this.scrollTop = xOrOptions.top
      } else {
        if (typeof xOrOptions === 'number') this.scrollLeft = xOrOptions
        if (typeof y === 'number') this.scrollTop = y
      }
    }
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  host.remove()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}

describe('#6666 PrototypeWindow IPC resilience & PrototypePlayer UI defects', () => {
  test('#6666.1 PrototypeWindow keeps PrototypePlayer mounted on action IPC failure and offers Retry on fatal read error', async () => {
    await initializePicking()
    const doc = blank('Window IPC')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 320, 240); f1.name = 'Start'
    const linkBtn = node('rectangle', 10, 10, 100, 40); linkBtn.name = 'Open External'
    f1.children = [linkBtn.id]
    doc.nodes = { [f1.id]: f1, [linkBtn.id]: linkBtn }
    doc.pages[0].children = [f1.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [linkBtn.id]: [{ trigger: 'click', actions: [{ kind: 'open-link', url: 'https://example.com', openInNewTab: true }] }],
      },
    }

    let failRead = true
    const hostBridge: PrototypeWindowBridge = {
      read: vi.fn(async (): Promise<PrototypeWindowState> => {
        if (failRead) throw new Error('Read failed')
        return {
          revision: 1,
          snapshot: JSON.stringify(doc),
          start: f1.id,
          page: doc.pages[0].id,
          selection: null,
          locale: 'en',
          follow: false,
          floating: false,
          playbackRequest: 1,
        }
      }),
      onChange: () => () => {},
      follow: vi.fn(async () => { throw new Error('IPC follow rejected') }),
      floating: vi.fn(async () => { throw new Error('IPC floating rejected') }),
      flag: vi.fn(async () => { throw new Error('IPC flag rejected') }),
      reveal: vi.fn(async () => { throw new Error('IPC reveal rejected') }),
      openExternalLink: vi.fn(async () => { throw new Error('IPC link rejected') }),
      close: vi.fn(async () => {}),
    }

    await act(async () => { root?.render(<Preview host={hostBridge} />) })
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="prototype-window-fatal-error"]')?.textContent).toContain('Read failed')
    })

    // Recover via Retry button
    failRead = false
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-window-retry"]')?.click() })
    await vi.waitFor(() => {
      expect(host.querySelector('.prototype-player')).not.toBeNull()
    })

    // Action IPC failure shows non-fatal dismissible alert WITHOUT unmounting PrototypePlayer
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-reveal"]')?.click() })
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="prototype-window-action-error"]')?.textContent).toContain('IPC reveal rejected')
    })
    expect(host.querySelector('.prototype-player')).not.toBeNull()

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-window-dismiss-error"]')?.click() })
    expect(host.querySelector('[data-testid="prototype-window-action-error"]')).toBeNull()
    expect(host.querySelector('.prototype-player')).not.toBeNull()
  })

  test('#6666.2A main-screen text link hotspots apply nested scroll clipPath and rotation matrix transform', async () => {
    const doc = blank('Text link hotspots')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const screen = node('frame', 0, 0, 320, 480)
    const nestedScroller = node('frame', 20, 20, 200, 120)
    nestedScroller.prototypeOverflow = 'vertical'
    nestedScroller.clip = true
    const offscreenLink = node('text', 10, 260, 120, 24)
    offscreenLink.name = 'Hidden Link'
    offscreenLink.text = 'Docs'
    offscreenLink.textRuns = [{ start: 0, end: 4, link: 'https://example.com/offscreen' }]
    nestedScroller.children = [offscreenLink.id]

    const rotatedLink = node('text', 80, 260, 120, 24)
    rotatedLink.name = 'Rotated Link'
    rotatedLink.text = 'Tilt'
    rotatedLink.transform = [0, 1, -1, 0, 120, 260]
    rotatedLink.textRuns = [{ start: 0, end: 4, link: 'https://example.com/rotated' }]

    screen.children = [nestedScroller.id, rotatedLink.id]
    doc.nodes = { [screen.id]: screen, [nestedScroller.id]: nestedScroller, [offscreenLink.id]: offscreenLink, [rotatedLink.id]: rotatedLink }
    page.children = [screen.id]

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={page.id} startNode={screen.id} onClose={() => {}} />)
    })
    const hotspots = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="prototype-text-link-hotspot"]')]
    const offscreenBtn = hotspots.find(b => b.dataset.linkUrl === 'https://example.com/offscreen')
    const rotatedBtn = hotspots.find(b => b.dataset.linkUrl === 'https://example.com/rotated')
    expect(offscreenBtn?.style.clipPath).toBe('inset(100%)')
    expect(rotatedBtn?.style.transform).toContain('matrix(')
  })

  test('#6666.4.3 Sketch Allow-All overlay (interaction=2) lets base-screen key triggers fire', async () => {
    const doc = blank('Sketch non-blocking overlay key')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const s1 = node('frame', 0, 0, 320, 480); s1.name = 'Screen1'
    const s2 = node('frame', 400, 0, 320, 480); s2.name = 'Screen2'
    const ov = node('frame', 800, 0, 160, 100); ov.name = 'Toast'
    const openBtn = node('rectangle', 10, 10, 80, 40); openBtn.name = 'Show Toast'
    const keyTarget = node('rectangle', 10, 60, 80, 40); keyTarget.name = 'Key Nav'
    s1.children = [openBtn.id, keyTarget.id]
    doc.nodes = { [s1.id]: s1, [s2.id]: s2, [ov.id]: ov, [openBtn.id]: openBtn, [keyTarget.id]: keyTarget }
    page.children = [s1.id, s2.id, ov.id]
    setSketchOverlay(doc, ov.id, 2)
    doc.prototype = {
      startNode: s1.id,
      interactions: {
        [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: ov.id }] }],
        [keyTarget.id]: [{ trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: s2.id }] }],
      },
    }

    await act(async () => {
      root?.render(<PrototypePlayer sketch document={doc} pageId={page.id} startNode={s1.id} onClose={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Show Toast"]')?.click()
    })
    expect(host.querySelector(`[data-prototype-overlay="${ov.id}"]`)).not.toBeNull()

    const player = host.querySelector<HTMLElement>('.prototype-player')!
    await act(async () => {
      player.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector<HTMLElement>('[data-testid="prototype-frame-surface"]')?.dataset.prototypeFrame).toBe(s2.id)
  })

  test('#6666.4.3 Gamepad key trigger inside instance.overrides polls navigator.getGamepads and navigates', async () => {
    const doc = blank('Gamepad instance override')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const s1 = node('frame', 0, 0, 320, 480); s1.name = 'Screen1'
    const s2 = node('frame', 400, 0, 320, 480); s2.name = 'Screen2'
    const master = node('frame', 0, 600, 80, 40); master.component = { variants: {}, properties: {} }; master.componentKey = '$root'
    const inst = node('frame', 10, 10, 80, 40)
    inst.instance = {
      componentId: master.id,
      propertyValues: {},
      overrides: {
        $root: {
          prototypeInteractions: [{ trigger: 'key', key: 'Gamepad:0', actions: [{ kind: 'navigate', target: s2.id }] }],
        },
      },
    }
    s1.children = [inst.id]
    doc.nodes = { [s1.id]: s1, [s2.id]: s2, [master.id]: master, [inst.id]: inst }
    page.children = [s1.id, s2.id, master.id]
    doc.prototype = { startNode: s1.id, interactions: {} }

    const prevGetGamepads = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
    let pressed = false
    let rafCb: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { rafCb = cb; return 1 })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [{ buttons: [{ pressed }], axes: [] }],
    })
    try {
      await act(async () => {
        root?.render(<PrototypePlayer document={doc} pageId={page.id} startNode={s1.id} onClose={() => {}} />)
      })
      expect(rafCb).toBeTypeOf('function')
      pressed = true
      await act(async () => { rafCb?.(16) })
      expect(host.querySelector<HTMLElement>('[data-testid="prototype-frame-surface"]')?.dataset.prototypeFrame).toBe(s2.id)
    } finally {
      if (prevGetGamepads) Object.defineProperty(navigator, 'getGamepads', prevGetGamepads)
      else Reflect.deleteProperty(navigator, 'getGamepads')
    }
  })

  test('#6666.4.4 top-level auto-layout scrollable frame includes bottom and right layout.padding in scroll extent', async () => {
    const doc = blank('Scroll padding')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const screen = node('frame', 0, 0, 300, 300)
    screen.prototypeOverflow = 'both'
    screen.layout = { ...defaultLayout(), mode: 'vertical', padding: [10, 30, 50, 10], gap: 0 }
    const child = node('rectangle', 10, 10, 350, 380)
    screen.children = [child.id]
    doc.nodes = { [screen.id]: screen, [child.id]: child }
    page.children = [screen.id]

    await act(async () => {
      root?.render(<PrototypePlayer sketch document={doc} pageId={page.id} startNode={screen.id} onClose={() => {}} />)
    })
    const scrollHost = host.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')!
    const contentDiv = [...scrollHost.children].find(el => el instanceof HTMLElement && el.style.position === 'relative') as HTMLElement
    // child right = 360 + padRight(30) = 390; child bottom = 390 + padBottom(50) = 440
    expect(parseFloat(contentDiv.style.width)).toBe(390)
    expect(parseFloat(contentDiv.style.height)).toBe(440)
  })

  test('#6666.4.5A overlay change-to with dissolve animates over durationMs instead of jumping to progress=1 in 0ms', async () => {
    const doc = blank('Overlay dissolve')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const screen = node('frame', 0, 0, 320, 480)
    const openBtn = node('rectangle', 10, 10, 80, 40); openBtn.name = 'Open Modal'
    screen.children = [openBtn.id]

    const set = node('section', 0, 600, 200, 100); set.componentSet = true
    const vA = node('frame', 0, 0, 80, 40); vA.name = 'Toggle Variant'; vA.component = { variants: { State: 'A' }, properties: {} }; vA.componentKey = '$root'; vA.fills = [paint('#ff0000')]
    const vB = node('frame', 100, 0, 80, 40); vB.name = 'Toggle Variant B'; vB.component = { variants: { State: 'B' }, properties: {} }; vB.componentKey = '$root'; vB.fills = [paint('#00ff00')]
    set.children = [vA.id, vB.id]

    const modal = node('frame', 400, 0, 200, 150)
    const inst = node('frame', 20, 20, 80, 40); inst.name = 'Toggle Variant'
    inst.instance = { componentId: vA.id, propertyValues: {}, overrides: {} }
    modal.children = [inst.id]

    doc.nodes = { [screen.id]: screen, [openBtn.id]: openBtn, [set.id]: set, [vA.id]: vA, [vB.id]: vB, [modal.id]: modal, [inst.id]: inst }
    page.children = [screen.id, modal.id, set.id]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [openBtn.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: modal.id }] }],
        [vA.id]: [{ trigger: 'click', actions: [{ kind: 'change-to', target: vB.id, transitionStyle: 'dissolve', durationMs: 300 }] }],
      },
    }

    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={page.id} startNode={screen.id} onClose={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Open Modal"]')?.click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Toggle Variant"]')?.click()
    })
    const player = host.querySelector<HTMLElement>('.prototype-player')!
    expect(player.dataset.transitionKind).toBe('dissolve')
    expect(Number(player.dataset.transitionProgress)).toBeLessThan(1)
    expect(host.querySelector('[data-testid="prototype-overlay-previous-layer"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="prototype-previous-layer"]')).toBeNull()
  })

  test('#6666.4.5B multiple timeline clips play concurrently without aborting earlier clips', async () => {
    const doc = blank('Concurrent clips')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const screen = node('frame', 0, 0, 320, 480)
    const boxA = node('rectangle', 0, 0, 40, 40)
    const boxB = node('rectangle', 0, 60, 40, 40)
    const playBoth = node('rectangle', 10, 140, 100, 40); playBoth.name = 'Play Both'
    screen.children = [boxA.id, boxB.id, playBoth.id]
    doc.nodes = { [screen.id]: screen, [boxA.id]: boxA, [boxB.id]: boxB, [playBoth.id]: playBoth }
    page.children = [screen.id]

    const linear = { kind: 'linear' as const }
    const clipA = createClip(doc, page.id, [boxA.id]); clipA.durationMs = 1000
    boxA.transform = [1, 0, 0, 1, 100, 0]
    recordKeyframe(doc, clipA, [boxA.id], 1000, linear)
    boxA.transform = [1, 0, 0, 1, 0, 0]

    const clipB = createClip(doc, page.id, [boxB.id]); clipB.durationMs = 1000
    boxB.transform = [1, 0, 0, 1, 200, 60]
    recordKeyframe(doc, clipB, [boxB.id], 1000, linear)
    boxB.transform = [1, 0, 0, 1, 0, 60]

    doc.animations = [clipA, clipB]
    doc.prototype = {
      startNode: screen.id,
      interactions: {
        [playBoth.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'play-animation', clipId: clipA.id },
            { kind: 'play-animation', clipId: clipB.id },
          ],
        }],
      },
    }

    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    let rafCb: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { rafCb = cb; return 1 })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={page.id} startNode={screen.id} onClose={() => {}} />)
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Play Both"]')?.click()
    })
    const player = host.querySelector<HTMLElement>('.prototype-player')!
    expect(player.dataset.activeAnimationClips).toBe(`${clipA.id}:playing,${clipB.id}:playing`)

    now = 1500
    await act(async () => { rafCb?.(1500) })
    const latest = capturedSurfaces.at(-1)!
    expect(latest.doc.nodes[boxA.id].transform[4]).toBeCloseTo(50, 2)
    expect(latest.animation?.clipId).toBe(clipB.id)
    expect(latest.animation?.timeMs).toBeCloseTo(500, 2)
  })
})

describe('#6711 cross-page Follow prototype, OpenLinkEditor, and SketchCanvasOverlay guards', () => {
  test('#6711.1 inline Follow prototype cross-page navigation keeps mini-preview open while manual page switch closes it', async () => {
    const doc = blank('Cross page follow')
    doc.schemaVersion = 40
    const p1 = doc.pages[0]
    const p2 = { id: uid(), name: 'Page 2', children: [] as string[], background: '#ffffff' }
    doc.pages.push(p2)
    const f1 = node('frame', 0, 0, 320, 480); f1.name = 'Page1Screen'
    const goP2 = node('rectangle', 10, 10, 100, 40); goP2.name = 'Go Page 2'
    f1.children = [goP2.id]
    const f2 = node('frame', 0, 0, 320, 480); f2.name = 'Page2Screen'
    doc.nodes = { [f1.id]: f1, [goP2.id]: goP2, [f2.id]: f2 }
    p1.children = [f1.id]
    p2.children = [f2.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [goP2.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }],
      },
    }
    editor = new Editor(doc)

    function Harness({ ed }: { ed: Editor }) {
      const [page, setPage] = useState(ed.state.page)
      const [show, setShow] = useState(true)
      const followPageRef = useRef<string | null>(null)
      useEffect(() => ed.subscribe(() => setPage(ed.state.page)), [ed])
      useEffect(() => {
        if (followPageRef.current === page) followPageRef.current = null
        else if (page !== p1.id) setShow(false)
      }, [page])
      return show ? (
        <PrototypePlayer
          inline
          document={ed.state.doc}
          pageId={page}
          startNode={f1.id}
          onFollowFrame={id => followInlinePrototypeFrame(ed, id, followPageRef)}
          onClose={() => setShow(false)}
        />
      ) : <div data-testid="preview-closed" />
    }

    await act(async () => { root?.render(<Harness ed={editor!} />) })
    await act(async () => {
      host.querySelector<HTMLInputElement>('[data-testid="prototype-follow-prototype"]')?.click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Go Page 2"]')?.click()
    })
    expect(editor.state.page).toBe(p2.id)
    expect(host.querySelector('.prototype-player')).not.toBeNull()
    expect(host.querySelector('[data-testid="preview-closed"]')).toBeNull()

    // Manual page switch still closes the inline preview
    const p3 = { id: uid(), name: 'Page 3', children: [] as string[], background: '#ffffff' }
    await act(async () => {
      editor!.change('Add page', draft => { draft.pages.push(p3) })
      editor!.switchPage(p3.id)
    })
    expect(host.querySelector('[data-testid="preview-closed"]')).not.toBeNull()
  })

  test('#6711.3 PrototypeOpenLinkEditor integrates pending-edits, stops Escape bubbling, and localizes errors in zh-CN', async () => {
    const doc = blank('Open link popover')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 320, 480)
    doc.nodes = { [f1.id]: f1 }
    doc.pages[0].children = [f1.id]
    doc.prototype = {
      startNode: f1.id,
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'open-link', url: 'https://example.com', openInNewTab: true }] }],
      },
    }
    editor = new Editor(doc)
    let closed = 0
    const action = editor.state.doc.prototype!.interactions[f1.id][0].actions[0]
    const interaction = editor.state.doc.prototype!.interactions[f1.id][0]
    await act(async () => {
      root?.render(
        <CanvasPrototypeInteractionPopover
          editor={editor!}
          link={{ id: 'link-1', sourceId: f1.id, targetId: '', from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, c1: { x: 30, y: 0 }, c2: { x: 70, y: 0 }, offPage: false, label: 'Open link' }}
          interaction={interaction}
          action={action}
          sourceId={f1.id}
          eventIdx={0}
          actionIdx={0}
          document={editor!.state.doc}
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          uiMode="figma"
          rulers={false}
          locale="zh-CN"
          onClose={() => { closed++ }}
        />,
      )
    })

    const urlInput = host.querySelector<HTMLInputElement>('[data-testid="prototype-open-link-url"]')!
    // Unblurred valid draft commits via commitPendingEdits (e.g. Cmd+S / Play / page switch)
    await act(async () => { setInputValue(urlInput, 'https://committed.example/path') })
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => { expect(commitPendingEdits(editor!)).toBe(true) })
    expect(editor.state.doc.prototype?.interactions[f1.id][0].actions[0].url).toBe('https://committed.example/path')
    expect(hasPendingEdits(editor)).toBe(false)

    // Invalid URL shows localized Chinese error (not raw English) and blocks pending commit
    await act(async () => { setInputValue(urlInput, 'javascript:alert(1)') })
    await act(async () => { expect(commitPendingEdits(editor!)).toBe(false) })
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('无效的外部原型链接或目标')

    // Escape inside URL input reverts draft and does NOT close parent CanvasPrototypeInteractionPopover
    await act(async () => {
      urlInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(closed).toBe(0)
    expect(urlInput.value).toBe('https://committed.example/path')
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  test('#6711.4 SketchCanvasOverlay matches PrototypePlayer on rotated host frame, blocks readOnly edits, and holds editor.interactionActive while dragging', async () => {
    const doc = blank('Rotated overlay drag')
    doc.schemaVersion = 40
    const page = doc.pages[0]
    const hostFrame = node('frame', 0, 0, 400, 100)
    hostFrame.transform = [0, 1, -1, 0, 100, 0] // 90 deg -> world AABB { x: 0, y: 0, width: 100, height: 400 }
    const trigger = node('rectangle', 10, 10, 40, 20); trigger.name = 'Open'
    hostFrame.children = [trigger.id]
    const overlay = node('frame', 500, 0, 100, 50)
    doc.nodes = { [hostFrame.id]: hostFrame, [trigger.id]: trigger, [overlay.id]: overlay }
    page.children = [hostFrame.id, overlay.id]
    setSketchOverlay(doc, overlay.id, 1)
    doc.prototype = {
      startNode: hostFrame.id,
      interactions: { [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: overlay.id }] }] },
    }

    editor = new Editor(doc)
    editor.select([trigger.id])
    const entries = scene(editor.state.doc, page.id)
    const frameEntry = entries.find(e => e.id === hostFrame.id)!
    const sourceEntry = entries.find(e => e.id === trigger.id)!

    await act(async () => {
      root?.render(
        <SketchCanvasOverlay
          editor={editor!}
          source={sourceEntry}
          frame={frameEntry}
          target={overlay.id}
          view={{ x: 0, y: 0, zoom: 1 }}
          locale="en"
        />,
      )
    })
    const ghost = host.querySelector<HTMLElement>('[data-testid="sketch-overlay-preview"]')!
    expect(ghost.style.transform).toBe('translate3d(0px, 175px, 0)')

    // Verify PrototypePlayer places the same centered overlay at the exact same (0, 175) inside the 100x400 viewport
    const playerHost = document.createElement('div')
    document.body.append(playerHost)
    const playerRoot = createRoot(playerHost)
    try {
      await act(async () => {
        playerRoot.render(<PrototypePlayer sketch document={editor!.state.doc} pageId={page.id} startNode={hostFrame.id} onClose={() => {}} />)
      })
      await act(async () => { playerHost.querySelector<HTMLButtonElement>('button[aria-label="Open"]')?.click() })
      const positioned = playerHost.querySelector<HTMLElement>(`[data-prototype-overlay="${overlay.id}"] > div`)!
      expect(positioned.style.left).toBe('0px')
      expect(positioned.style.top).toBe('175px')
    } finally {
      await act(async () => playerRoot.unmount())
      playerHost.remove()
    }

    // Dragging sets editor.interactionActive and Escape cleanly cancels & releases it
    ghost.setPointerCapture = vi.fn()
    const makePointerDown = (pointerId: number) => Object.assign(
      new window.MouseEvent('pointerdown', { button: 0, clientX: 50, clientY: 200, bubbles: true, cancelable: true }),
      { pointerId },
    )
    await act(async () => {
      ghost.dispatchEvent(makePointerDown(1))
    })
    expect(editor.interactionActive).toBe(true)
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.interactionActive).toBe(false)

    // Read-only mode blocks drag start completely
    editor.setMutationRestriction('Read-only')
    await act(async () => {
      ghost.dispatchEvent(makePointerDown(2))
    })
    expect(editor.interactionActive).toBe(false)
  })
})

describe('#6726 Figma Present ArrowLeft and bottom Previous Frame follow visited history', () => {
  function checkoutDoc() {
    const doc = blank('Checkout 6726')
    doc.schemaVersion = 38
    const page = doc.pages[0]
    const cart = node('frame', 0, 0, 320, 480); cart.name = 'Cart'
    const noGift = node('frame', 400, 0, 320, 480); noGift.name = 'Gift wrap not selected'
    const placed = node('frame', 800, 0, 320, 480); placed.name = 'Order placed'

    const defaultCheckout = node('rectangle', 20, 200, 120, 40); defaultCheckout.name = 'Default Checkout'
    const giftCheckout = node('rectangle', 20, 300, 120, 40); giftCheckout.name = 'Gift Checkout'
    const backFromNoGift = node('rectangle', 20, 20, 80, 30); backFromNoGift.name = 'Back B'
    const backFromPlaced = node('rectangle', 20, 20, 80, 30); backFromPlaced.name = 'Back C'
    cart.children = [defaultCheckout.id, giftCheckout.id]
    noGift.children = [backFromNoGift.id]
    placed.children = [backFromPlaced.id]

    doc.nodes = {
      [cart.id]: cart, [noGift.id]: noGift, [placed.id]: placed,
      [defaultCheckout.id]: defaultCheckout, [giftCheckout.id]: giftCheckout,
      [backFromNoGift.id]: backFromNoGift, [backFromPlaced.id]: backFromPlaced,
    }
    page.children = [cart.id, noGift.id, placed.id]

    const system = (doc.designSystem = emptySystem())
    system.collections = { vars: { name: 'Vars', modes: ['Default'], defaultMode: 'Default' } }
    system.activeModes = { vars: 'Default' }
    system.variables = {
      giftWrap: { name: 'giftWrap', kind: 'boolean', collection: 'vars', values: { Default: false } },
    }
    const branchAction = {
      kind: 'if' as const,
      expression: { kind: 'variable' as const, id: 'giftWrap' },
      thenActions: [{ kind: 'navigate' as const, target: placed.id, transitionStyle: 'none' as const }],
      elseActions: [{ kind: 'navigate' as const, target: noGift.id, transitionStyle: 'none' as const }],
    }
    doc.prototype = {
      startNode: cart.id,
      interactions: {
        [defaultCheckout.id]: [{ trigger: 'click', actions: [branchAction] }],
        [giftCheckout.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'set-variable', target: 'giftWrap', value: true },
            branchAction,
          ],
        }],
        [backFromNoGift.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
        [backFromPlaced.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
      },
    }
    return { doc, page, cart, noGift, placed }
  }

  test('skipping intermediate screen B (A -> C), ArrowLeft & bottom Previous Frame return to A, ArrowRight/Next retraces C, and Restart clears history', async () => {
    const { doc, page, cart, noGift, placed } = checkoutDoc()
    await act(async () => {
      root?.render(<PrototypePlayer document={doc} pageId={page.id} startNode={cart.id} onClose={() => {}} />)
    })

    const player = () => host.querySelector<HTMLElement>('.prototype-player')!
    const counter = () => host.querySelector<HTMLElement>('[data-testid="prototype-frame-counter"]')?.textContent
    const prevBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-prev-frame"]')!
    const nextBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="prototype-next-frame"]')!

    expect(player().dataset.presentedFrame).toBe(cart.id)
    expect(counter()).toContain('1 / 3')
    expect(prevBtn().disabled).toBe(true)

    // Path 1: A -> C via green hotspot, then ArrowLeft -> A (never B), then ArrowRight -> C
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Gift Checkout"]')?.click() })
    expect(player().dataset.presentedFrame).toBe(placed.id)
    expect(counter()).toContain('3 / 3')
    expect(prevBtn().disabled).toBe(false)

    await act(async () => {
      player().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(player().dataset.presentedFrame).toBe(cart.id)
    expect(counter()).toContain('1 / 3')
    expect(prevBtn().disabled).toBe(true)
    expect(nextBtn().disabled).toBe(false)

    await act(async () => {
      player().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(player().dataset.presentedFrame).toBe(placed.id)
    expect(counter()).toContain('3 / 3')

    // Path 2: Bottom Previous Frame button -> A (never B), then Bottom Next Frame -> C
    await act(async () => { prevBtn().click() })
    expect(player().dataset.presentedFrame).toBe(cart.id)
    expect(counter()).toContain('1 / 3')
    await act(async () => { nextBtn().click() })
    expect(player().dataset.presentedFrame).toBe(placed.id)
    expect(counter()).toContain('3 / 3')

    // Restart clears visited & forward history -> ArrowRight steps sequentially to B (2 / 3)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="prototype-restart"]')?.click() })
    expect(player().dataset.presentedFrame).toBe(cart.id)
    expect(prevBtn().disabled).toBe(true)
    await act(async () => {
      player().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(player().dataset.presentedFrame).toBe(noGift.id)
    expect(counter()).toContain('2 / 3')
  })
})
