import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, validateDocument } from './model'
import { Editor } from './engine'
import { createClip } from './animation'
import { initialPrototype, prototypeEvent, type PrototypeTransitionStyle } from './prototype'
import { overlayMotionFrames } from './prototype-overlay-motion'
import {
  computeDragScrubProgress,
  isPrototypeTrigger,
  resolveDragScrubAxis,
  shouldCommitDragScrub,
} from './prototype-triggers'
import {
  DEVICE_FRAME_PRESETS,
  DEVICE_SHELL_COLORS,
  isDeviceFramePresetId,
  orientDeviceFrame,
  resolveDeviceFrame,
} from './prototype-device'
import { PrototypePlayer } from './PrototypePlayer'
import { DesignTools } from './DesignTools'

const bootstrapDom = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

function mountDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 900 })
  const globals = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLVideoElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'localStorage',
    'sessionStorage',
  ] as const
  for (const key of globals) {
    const value = key === 'window' ? dom.window : dom.window[key] ?? dom.window.MouseEvent
    vi.stubGlobal(key, value)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  dom.window.matchMedia = () =>
    ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLMediaElement.prototype.play = function () {
    return Promise.resolve()
  }
  dom.window.HTMLMediaElement.prototype.pause = function () {}
  dom.window.HTMLMediaElement.prototype.load = function () {}
  if (typeof URL.createObjectURL !== 'function') {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:mock-video', revokeObjectURL: () => {} }))
  }
  const host = dom.window.document.getElementById('root')!
  const root = createRoot(host)
  return { dom, host, root }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function chooseOption(trigger: HTMLButtonElement, value: string) {
  await act(async () => { trigger.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  if (!option) throw new Error(`Missing option ${value}`)
  await act(async () => { option.click() })
}

async function readOptions(trigger: HTMLButtonElement) {
  await act(async () => { trigger.click() })
  const values = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .map(item => item.dataset.value!)
  await act(async () => { trigger.click() })
  return values
}

describe('Deliverable 4: Figma Prototyping Parity', () => {
  test('drag scrubbing math resolves axis, clamps progress [0,1], and commits on progress > 0.35 or velocity', () => {
    expect(resolveDragScrubAxis('slide-left')).toEqual({ axis: 'x', sign: 1 })
    expect(resolveDragScrubAxis('push-right')).toEqual({ axis: 'x', sign: 1 })
    expect(resolveDragScrubAxis('move-in-top')).toEqual({ axis: 'y', sign: -1 })
    expect(resolveDragScrubAxis('slide-bottom')).toEqual({ axis: 'y', sign: -1 })

    expect(computeDragScrubProgress(50, 0, 200, 'x', 1)).toBeCloseTo(0.25, 5)
    expect(computeDragScrubProgress(-50, 0, 200, 'x', 1)).toBe(0)
    expect(computeDragScrubProgress(400, 0, 200, 'x', 1)).toBe(1)

    expect(shouldCommitDragScrub(0.4, 0)).toBe(true)
    expect(shouldCommitDragScrub(0.35, 0)).toBe(false)
    expect(shouldCommitDragScrub(0.2, 0.6)).toBe(true) // Fast flick commits
    expect(shouldCommitDragScrub(0.02, 1.0)).toBe(false) // Negligible movement doesn't misfire
  })

  test.each(['slide', 'slide-out', 'move-in', 'move-out', 'push'])('directional drag is consistent with overlay motion (%s)', (prefix) => {
    for (const direction of ['left', 'right', 'top', 'bottom']) {
      const style = (prefix + '-' + direction) as PrototypeTransitionStyle
      const first = overlayMotionFrames({ style, offsets: { left: -120, right: 120, top: -80, bottom: 80 }, samples: 2 })[0]
      const [, x, y] = first.transform!.match(/translate\((-?\d+)px, (-?\d+)px\)/)!
      const dx = -Number(x), dy = -Number(y)
      const { axis, sign } = resolveDragScrubAxis(style)
      const distance = Math.abs(axis === 'x' ? dx : dy)
      expect(computeDragScrubProgress(dx / 2, dy / 2, distance, axis, sign)).toBe(0.5)
      expect(computeDragScrubProgress(-dx / 2, -dy / 2, distance, axis, sign)).toBe(0)
    }
  })

  test.each([
    ['slide-left', 1, 0],
    ['push-right', 1, 0],
    ['move-in-top', 0, -1],
  ] as const)('PrototypePlayer scrubs %s and commits (>0.35) or reverts (<=0.35)', async (style, sx, sy) => {
    const { dom, host, root } = mountDom()
    const doc = blank('Drag Scrub')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 400, 600)
    f1.name = 'Screen A'
    const f2 = node('frame', 500, 0, 400, 600)
    f2.name = 'Screen B'
    const card = node('rectangle', 20, 20, 360, 200)
    card.name = 'Drag Card'
    f1.children = [card.id]
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.nodes[card.id] = card
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = {
      interactions: {
        [card.id]: [
          {
            trigger: 'drag',
            actions: [{ kind: 'navigate', target: f2.id, transitionStyle: style, durationMs: 300 }],
          },
        ],
      },
    }

    let fakeNow = 1000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow)
    try {
      await act(async () => {
        root.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={f1.id} onClose={() => {}} />)
      })
      const player = () => host.querySelector<HTMLElement>('.prototype-player')!
      const hotspot = () => host.querySelector<HTMLButtonElement>(`[data-prototype-owner="${card.id}"]`)!

      // Slow small drag (< 35%, low velocity) enters live scrub and reverts on window pointerup
      await act(async () => {
        hotspot().dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200 + sx * 0, clientY: 300 + sy * 0 }))
      })
      fakeNow += 300
      await act(async () => {
        hotspot().dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 200 + sx * 50, clientY: 300 + sy * 50 }))
      })
      expect(player().getAttribute('data-drag-scrubbing')).toBe('true')
      const midProgress = Number(player().getAttribute('data-drag-scrub-progress'))
      expect(midProgress).toBeGreaterThan(0)
      expect(midProgress).toBeLessThan(0.35)

      // Continuous pointermove on window updates scrub progress even after source hotspot unmounts
      fakeNow += 300
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 200 + sx * 58, clientY: 300 + sy * 58 }))
      })
      const secondProgress = Number(player().getAttribute('data-drag-scrub-progress'))
      expect(secondProgress).toBeGreaterThan(midProgress)
      expect(secondProgress).toBeLessThan(0.35)

      fakeNow += 120
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, clientX: 200 + sx * 58, clientY: 300 + sy * 58 }))
      })
      // Still on Screen A after low-progress release
      expect(host.textContent).toContain('Screen A')

      // Drag past 35% threshold commits to Screen B
      fakeNow += 100
      await act(async () => {
        hotspot().dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200 + sx * 0, clientY: 300 + sy * 0 }))
      })
      fakeNow += 200
      await act(async () => {
        hotspot().dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 200 + sx * 40, clientY: 300 + sy * 40 }))
      })
      fakeNow += 400
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 200 + sx * 230, clientY: 300 + sy * 230 }))
      })
      expect(Number(player().getAttribute('data-drag-scrub-progress'))).toBeGreaterThan(0.35)
      fakeNow += 20
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, clientX: 200 + sx * 230, clientY: 300 + sy * 230 }))
      })
      expect(host.textContent).toContain('Screen B')
    } finally {
      nowSpy.mockRestore()
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('swap-with replaces current screen without pushing onto back history stack', () => {
    const doc = blank('Swap With')
    const f1 = node('frame', 0, 0, 390, 844)
    f1.name = 'Home'
    const f2 = node('frame', 450, 0, 390, 844)
    f2.name = 'Tab A'
    const f3 = node('frame', 900, 0, 390, 844)
    f3.name = 'Tab B'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.nodes[f3.id] = f3
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.prototype = {
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }],
        [f2.id]: [{ trigger: 'click', actions: [{ kind: 'swap-with', target: f3.id, transitionStyle: 'dissolve', durationMs: 250 }] }],
      },
    }

    const s0 = initialPrototype(doc, f1.id, doc.pages[0].id)
    const s1 = prototypeEvent(doc, s0, f1.id, 'click')
    expect(s1.current).toBe(f2.id)
    expect(s1.history).toEqual([f1.id])

    const s2 = prototypeEvent(doc, s1, f2.id, 'click')
    expect(s2.current).toBe(f3.id)
    // Back stack must still ONLY contain f1 (f2 was swapped in-place, not pushed!)
    expect(s2.history).toEqual([f1.id])
    expect(s2.transitionFrom).toBe(f2.id)
    expect(s2.transitionStyle).toBe('dissolve')

    const sBack = prototypeEvent(doc, s2, f3.id, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })
    expect(sBack.current).toBe(f1.id)
    expect(sBack.history).toEqual([])
  })

  test('on-media-hit and on-media-end triggers fire from video timeupdate and ended events', async () => {
    expect(isPrototypeTrigger('on-media-hit')).toBe(true)
    expect(isPrototypeTrigger('on-media-end')).toBe(true)

    const { dom, host, root } = mountDom()
    const doc = blank('Media Triggers')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 400, 400)
    f1.name = 'Player Frame'
    const f2 = node('frame', 500, 0, 400, 400)
    f2.name = 'Hit Frame'
    const f3 = node('frame', 1000, 0, 400, 400)
    f3.name = 'End Frame'
    const vid = node('rectangle', 20, 20, 320, 180)
    vid.name = 'Intro Video'
    const ftypMp4 = Buffer.from([
      0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
    ]).toString('base64')
    vid.fills = [
      {
        ...paint('#000000'),
        kind: 'image',
        image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        video: `data:video/mp4;base64,${ftypMp4}`,
        videoSettings: { autoplay: true, loop: false, muted: true },
      },
    ]
    f1.children = [vid.id]
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.nodes[f3.id] = f3
    doc.nodes[vid.id] = vid
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.prototype = {
      interactions: {
        [vid.id]: [
          { trigger: 'on-media-hit', mediaHitTimeMs: 2500, actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'none' }] },
          { trigger: 'on-media-end', actions: [{ kind: 'navigate', target: f3.id, transitionStyle: 'none' }] },
        ],
      },
    }

    expect(() => validateDocument(doc)).not.toThrow()

    try {
      await act(async () => {
        root.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={f1.id} onClose={() => {}} />)
      })
      const videoEl = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${vid.id}"]`)!
      expect(videoEl).not.toBeNull()

      // Before hit time (1.0s < 2.5s): remains on Player Frame
      Object.defineProperty(videoEl, 'currentTime', { configurable: true, writable: true, value: 1.0 })
      await act(async () => {
        videoEl.dispatchEvent(new dom.window.Event('timeupdate'))
      })
      expect(host.textContent).toContain('Player Frame')

      // Crossing hit time (2.6s >= 2.5s): triggers on-media-hit -> Hit Frame
      videoEl.currentTime = 2.6
      await act(async () => {
        videoEl.dispatchEvent(new dom.window.Event('timeupdate'))
      })
      expect(host.textContent).toContain('Hit Frame')

      // Also verify on-media-end via fresh mount on Player Frame
      await act(async () => {
        root.unmount()
      })
      const root2 = createRoot(host)
      try {
        await act(async () => {
          root2.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={f1.id} onClose={() => {}} />)
        })
        const videoEl2 = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${vid.id}"]`)!
        await act(async () => {
          videoEl2.dispatchEvent(new dom.window.Event('ended'))
        })
        expect(host.textContent).toContain('End Frame')
      } finally {
        await act(async () => root2.unmount())
      }
    } finally {
      dom.window.close()
    }
  })

  test('Prototype -> Timeline Animation Bridge controls clip playback state and fails closed on unknown clipId', async () => {
    const doc = blank('Proto Anim Bridge')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id
    const f1 = node('frame', 0, 0, 400, 400)
    f1.name = 'Hero'
    const btnPlay = node('rectangle', 20, 20, 100, 40)
    btnPlay.name = 'Play Btn'
    const btnPause = node('rectangle', 140, 20, 100, 40)
    btnPause.name = 'Pause Btn'
    const btnStop = node('rectangle', 260, 20, 100, 40)
    btnStop.name = 'Stop Btn'
    f1.children = [btnPlay.id, btnPause.id, btnStop.id]
    doc.nodes[f1.id] = f1
    doc.nodes[btnPlay.id] = btnPlay
    doc.nodes[btnPause.id] = btnPause
    doc.nodes[btnStop.id] = btnStop
    doc.pages[0].children = [f1.id]

    const clip = createClip(doc, pageId, [btnPlay.id], false)
    clip.name = 'Bounce'
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [btnPlay.id]: [{ trigger: 'click', actions: [{ kind: 'play-animation', clipId: clip.id }] }],
        [btnPause.id]: [{ trigger: 'click', actions: [{ kind: 'pause-animation', clipId: clip.id }] }],
        [btnStop.id]: [{ trigger: 'click', actions: [{ kind: 'stop-animation', clipId: clip.id }] }],
      },
    }

    const s0 = initialPrototype(doc, f1.id, pageId)
    const sPlay = prototypeEvent(doc, s0, btnPlay.id, 'click')
    expect(sPlay.animationRuntime?.[clip.id]?.status).toBe('playing')
    const sPause = prototypeEvent(doc, sPlay, btnPause.id, 'click')
    expect(sPause.animationRuntime?.[clip.id]?.status).toBe('paused')
    const sStop = prototypeEvent(doc, sPause, btnStop.id, 'click')
    expect(sStop.animationRuntime?.[clip.id]?.status).toBe('stopped')
    expect(sStop.animationRuntime?.[clip.id]?.timeMs).toBe(0)

    // Fail-closed execution when clipId does not exist
    const badDoc = structuredClone(doc)
    badDoc.prototype!.interactions[btnPlay.id] = [
      { trigger: 'click', actions: [{ kind: 'play-animation', clipId: 'nonexistent-clip' }] },
    ]
    expect(() => prototypeEvent(badDoc, s0, btnPlay.id, 'click')).toThrow()

    // Render in PrototypePlayer and click Play/Pause hotspots
    const { dom, host, root } = mountDom()
    try {
      await act(async () => {
        root.render(<PrototypePlayer document={doc} pageId={pageId} startNode={f1.id} onClose={() => {}} />)
      })
      const player = () => host.querySelector<HTMLElement>('.prototype-player')!
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`[data-prototype-owner="${btnPlay.id}"]`)!.click()
      })
      expect(player().getAttribute('data-active-animation-clip')).toBe(clip.id)
      expect(player().getAttribute('data-active-animation-status')).toBe('playing')

      await act(async () => {
        host.querySelector<HTMLButtonElement>(`[data-prototype-owner="${btnPause.id}"]`)!.click()
      })
      expect(player().getAttribute('data-active-animation-status')).toBe('paused')
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('DesignTools authors on-media-hit, on-media-end, swap-with, and play-animation actions', async () => {
    const { dom, host, root } = mountDom()
    const doc = blank('Authoring UI')
    doc.schemaVersion = 38
    const pageId = doc.pages[0].id
    const f1 = node('frame', 0, 0, 390, 844)
    f1.name = 'Screen 1'
    const f2 = node('frame', 450, 0, 390, 844)
    f2.name = 'Screen 2'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]
    const clip = createClip(doc, pageId, [f1.id], false)
    clip.name = 'Hero Timeline'
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }],
      },
    }

    const editor = new Editor(doc)
    editor.select([f1.id])

    try {
      await act(async () => {
        root.render(<DesignTools editor={editor} initialTab="prototype" onClose={() => {}} />)
      })

      expect(host.querySelectorAll('select')).toHaveLength(0)
      const triggerSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互触发"]')!
      expect(await readOptions(triggerSelect)).toEqual(
        expect.arrayContaining(['on-media-hit', 'on-media-end']),
      )

      const actionSelect = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互动作"]')!
      expect(await readOptions(actionSelect)).toEqual(
        expect.arrayContaining(['swap-with', 'play-animation', 'pause-animation', 'stop-animation']),
      )

      // Verify media-hit-time input and animation clip selector render cleanly
      await act(async () => {
        editor.change('切换媒体触发', (d) => {
          d.prototype = {
            interactions: {
              [f1.id]: [{ trigger: 'on-media-hit', mediaHitTimeMs: 1200, actions: [{ kind: 'play-animation', clipId: clip.id }] }],
            },
          }
        })
      })
      expect(host.querySelector<HTMLInputElement>('[data-testid="prototype-media-hit-time"]')?.value).toBe('1200')
      expect(host.querySelector<HTMLButtonElement>('[data-testid="prototype-animation-clip-select"]')?.dataset.value).toBe(clip.id)
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })

  test('DesignTools keeps swap-with/animation/media actions and triggers, promotes schema 38, and reports rejected mutations', async () => {
    const { dom, host, root } = mountDom()
    const doc = blank('Schema 38 panel')
    doc.schemaVersion = 4
    const pageId = doc.pages[0].id
    const f1 = node('frame', 0, 0, 390, 844)
    f1.name = 'Screen 1'
    const f2 = node('frame', 450, 0, 390, 844)
    f2.name = 'Screen 2'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]
    const clip = createClip(doc, pageId, [f1.id], false)
    clip.name = 'Hero Timeline'
    doc.animations = [clip]
    doc.prototype = {
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id }] }],
      },
    }
    const editor = new Editor(doc)
    editor.select([f1.id])
    const changeSelect = async (label: string, value: string) => {
      const select = host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
      if (!select) throw new Error(`Missing select ${label}`)
      await chooseOption(select, value)
    }
    try {
      await act(async () => {
        root.render(<DesignTools editor={editor} initialTab="prototype" onClose={() => {}} />)
      })
      const actions = () => editor.state.doc.prototype?.interactions[f1.id][0].actions ?? []
      const event = () => editor.state.doc.prototype?.interactions[f1.id][0]
      await changeSelect('交互动作', 'swap-with')
      expect(actions()[0]?.kind).toBe('swap-with')
      expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)
      await changeSelect('交互动作', 'play-animation')
      expect(actions()[0]).toMatchObject({ kind: 'play-animation', clipId: clip.id })
      await changeSelect('交互触发', 'on-media-hit')
      expect(event()).toMatchObject({ trigger: 'on-media-hit', mediaHitTimeMs: 0 })
      expect(host.querySelector('[data-testid="prototype-media-hit-time"]')).not.toBeNull()
      await changeSelect('交互动作', 'pause-animation')
      expect(actions()[0]).toMatchObject({ kind: 'pause-animation', clipId: clip.id })
      await changeSelect('交互触发', 'on-media-end')
      expect(event()?.trigger).toBe('on-media-end')
      expect(event()?.mediaHitTimeMs).toBeUndefined()
      expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)
      // A genuinely impossible change-to (no component) fails visibly and atomically.
      await changeSelect('交互动作', 'change-to')
      expect(actions()[0]?.kind).toBe('pause-animation')
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Action target not found')
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('DesignTools open-link URL field keeps a draft and commits safe URLs on Enter/blur', async () => {
    const { dom, host, root } = mountDom()
    const doc = blank('Open link draft')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 390, 844)
    const f2 = node('frame', 450, 0, 390, 844)
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = {
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'open-link', url: 'https://example.com', openInNewTab: true }] }],
      },
    }
    const editor = new Editor(doc)
    editor.select([f1.id])
    const input = () => host.querySelector<HTMLInputElement>('[data-testid="prototype-open-link-url"]')
    const setUrl = async (value: string) => {
      const field = input()
      if (!field) throw new Error('Missing URL field')
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
      await act(async () => {
        setter?.call(field, value)
        field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    }
    const url = () => editor.state.doc.prototype?.interactions[f1.id][0].actions[0].url
    try {
      await act(async () => {
        root.render(<DesignTools editor={editor} initialTab="prototype" onClose={() => {}} />)
      })
      await setUrl('')
      expect(input()?.value).toBe('')
      expect(url()).toBe('https://example.com')
      const empty = input()
      if (!empty) throw new Error('Missing URL field')
      await act(async () => {
        empty.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(url()).toBe('https://example.com')
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('无效的外部原型链接或目标')
      await setUrl('https://example.org/path')
      const committed = input()
      if (!committed) throw new Error('Missing URL field')
      await act(async () => {
        committed.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      expect(url()).toBe('https://example.org/path')
      expect(host.querySelector('[role="alert"]')).toBeNull()
      await setUrl('javascript:alert(1)')
      const invalid = input()
      if (!invalid) throw new Error('Missing URL field')
      await act(async () => {
        invalid.focus()
        invalid.blur()
      })
      expect(url()).toBe('https://example.org/path')
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('无效的外部原型链接或目标')
      await setUrl('mailto:team@example.org')
      const mail = input()
      if (!mail) throw new Error('Missing URL field')
      await act(async () => {
        mail.focus()
        mail.blur()
      })
      expect(url()).toBe('mailto:team@example.org')
      expect(host.querySelector('[role="alert"]')).toBeNull()
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('DesignTools shows overlay/change-to transitions, preserves imported directions, deletes one action, and scopes page targets', async () => {
    const { dom, host, root } = mountDom()
    const doc = blank('Panel actions')
    doc.schemaVersion = 39
    const f1 = node('frame', 0, 0, 200, 200)
    f1.name = 'Page 1 Frame'
    const f2 = node('frame', 0, 0, 200, 200)
    f2.name = 'Page 2 Frame A'
    const f3 = node('frame', 260, 0, 200, 200)
    f3.name = 'Page 2 Frame B'
    const comp = node('frame', 520, 0, 100, 100)
    comp.name = 'Page 2 Variant'
    comp.component = { variants: { State: 'On' }, properties: {} }
    for (const item of [f1, f2, f3, comp]) doc.nodes[item.id] = item
    doc.pages[0].children = [f1.id]
    const page2 = { id: '22222222-2222-4222-8222-222222222222', name: 'Page 2', background: '#ffffff', children: [f2.id, f3.id, comp.id] }
    doc.pages.push(page2)
    doc.prototype = {
      interactions: {
        [f2.id]: [{
          trigger: 'click',
          actions: [
            { kind: 'overlay', target: f3.id, transitionStyle: 'slide-left', durationMs: 200 },
            { kind: 'change-to', target: comp.id, transitionStyle: 'dissolve', durationMs: 150 },
          ],
        }],
      },
    }
    const editor = new Editor(doc)
    editor.switchPage(page2.id)
    editor.select([f2.id])
    const transitions = () => [...host.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="过渡方式"]')]
    const cards = () => [...host.querySelectorAll<HTMLElement>('.interaction-card')]
    const deletes = () => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="删除动作"]')]
    try {
      await act(async () => {
        root.render(<DesignTools editor={editor} initialTab="prototype" onClose={() => {}} />)
      })
      expect(transitions()).toHaveLength(2)
      expect(transitions().map(select => select.dataset.value)).toEqual(['slide-left', 'dissolve'])
      expect(await readOptions(transitions()[0])).toEqual(expect.arrayContaining(['slide-left', 'push-right']))
      expect(await readOptions(transitions()[1])).toEqual(['', 'dissolve', 'none'])
      await chooseOption(transitions()[0], 'push-right')
      expect(editor.state.doc.prototype?.interactions[f2.id][0].actions.map(action => action.transitionStyle)).toEqual(['push-right', 'dissolve'])
      expect(deletes()).toHaveLength(2)
      await act(async () => deletes()[0].click())
      expect(editor.state.doc.prototype?.interactions[f2.id][0].actions).toEqual([
        { kind: 'change-to', target: comp.id, transitionStyle: 'dissolve', durationMs: 150 },
      ])
      const addButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('添加交互'))
      if (!addButton) throw new Error('Missing add interaction button')
      await act(async () => addButton.click())
      const created = editor.state.doc.prototype?.interactions[f2.id][1]
      expect(created?.actions[0]?.target).toBe(f3.id)
      const secondCard = cards()[1]
      const targetSelect = secondCard.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="动作目标"]')
      if (!targetSelect) throw new Error('Missing target select')
      expect(targetSelect.dataset.value).toBe(f3.id)
      const targetValues = await readOptions(targetSelect)
      expect(targetValues).toContain(f2.id)
      expect(targetValues).not.toContain(f1.id)
      const actionSelect = secondCard.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互动作"]')
      if (!actionSelect) throw new Error('Missing action select')
      await chooseOption(actionSelect, 'overlay')
      expect(editor.state.doc.prototype?.interactions[f2.id][1].actions[0]?.kind).toBe('overlay')
      expect(cards()[1].querySelector('button[role="combobox"][aria-label="过渡方式"]')).not.toBeNull()
      const overlayActionSelect = cards()[1].querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="交互动作"]')
      if (!overlayActionSelect) throw new Error('Missing action select')
      await chooseOption(overlayActionSelect, 'change-to')
      const changed = editor.state.doc.prototype?.interactions[f2.id][1].actions[0]
      expect(changed).toMatchObject({ kind: 'change-to', target: comp.id })
      const changeToTransition = cards()[1].querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="过渡方式"]')
      expect(changeToTransition).not.toBeNull()
      expect(await readOptions(changeToTransition!)).toEqual(['', 'dissolve', 'none'])
    } finally {
      await act(async () => root.unmount())
      editor.dispose()
      dom.window.close()
    }
  })

  test('expanded 13-device hardware frame catalog supports portrait/landscape orientation and shell colors', async () => {
    const hardwareIds = DEVICE_FRAME_PRESETS.filter((d) => d.id !== 'none').map((d) => d.id)
    expect(hardwareIds).toEqual([
      'iphone-16',
      'iphone-16-pro',
      'iphone-16-pro-max',
      'iphone-17',
      'iphone-17-air',
      'iphone-17-pro',
      'iphone-17-pro-max',
      'iphone-18-pro',
      'iphone-18-pro-max',
      'iphone-se',
      'pixel-9',
      'galaxy-s25',
      'ipad-pro-11',
      'ipad-pro-13',
      'apple-watch-38mm',
      'apple-watch-40mm',
      'apple-watch-41mm',
      'apple-watch-42mm',
      'apple-watch-44mm',
      'apple-watch-45mm',
      'apple-watch-46mm',
      'apple-watch-ultra',
      'macbook-pro-14',
      'macbook-pro-16',
      'desktop-1440',
      'desktop-1920',
    ])
    expect(hardwareIds.every((id) => isDeviceFramePresetId(id))).toBe(true)
    expect(DEVICE_SHELL_COLORS.length).toBeGreaterThanOrEqual(4)

    // Orientation swaps portrait/landscape dimensions for mobile/tablet devices
    const portrait = resolveDeviceFrame('iphone-16-pro', 402, 874)
    const landscape = orientDeviceFrame(portrait, 'landscape')
    expect(landscape.width).toBe(portrait.height)
    expect(landscape.height).toBe(portrait.width)

    // Auto-resolution matches hardware classes cleanly
    expect(resolveDeviceFrame('auto', 410, 502).id).toBe('apple-watch-ultra')
    expect(resolveDeviceFrame('auto', 402, 874).id).toBe('iphone-16-pro')
    expect(resolveDeviceFrame('auto', 1032, 1376).id).toBe('ipad-pro-13')
    expect(resolveDeviceFrame('auto', 1920, 1080).id).toBe('desktop-1920')

    // PrototypePlayer UI switches orientation and shell color
    const { dom, host, root } = mountDom()
    const doc = blank('Device Controls')
    const f1 = node('frame', 0, 0, 402, 874)
    f1.name = 'Mobile Screen'
    doc.nodes[f1.id] = f1
    doc.pages[0].children = [f1.id]
    try {
      await act(async () => {
        root.render(<PrototypePlayer document={doc} pageId={doc.pages[0].id} startNode={f1.id} onClose={() => {}} />)
      })
      host.querySelector<HTMLDetailsElement>('[data-testid="prototype-options"]')!.open = true
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select"]')!.click()
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-select-menu"] [data-value="iphone-16-pro"]')!.click()
      })

      const shell = () => host.querySelector<HTMLElement>('[data-testid="prototype-device-shell"]')!
      expect(shell().getAttribute('data-device-frame')).toBe('iphone-16-pro')
      expect(shell().getAttribute('data-device-orientation')).toBe('portrait')

      // Toggle orientation to landscape
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-orientation"]')!.click()
      })
      expect(shell().getAttribute('data-device-orientation')).toBe('landscape')

      // Switch shell color to silver
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-color"]')!.click()
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="prototype-device-color-menu"] [data-value="silver"]')!.click()
      })
      expect(shell().getAttribute('data-device-color')).toBe('silver')
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
    }
  })
})
