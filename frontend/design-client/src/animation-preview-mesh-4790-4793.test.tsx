// @vitest-environment jsdom
import React, { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = vi.fn(async () => ({
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      width: 640,
      height: 360,
    }))
    dispose = vi.fn()
  },
}))

import { AnimationPanel, AnimationPreview } from './AnimationPanel'
import { ErrorBoundary } from './ErrorBoundary'
import { Editor } from './engine'
import { MeshGradientEditor } from './MeshGradientEditor'
import { createClip, type AnimationSample } from './animation'
import { blank, node, paint } from './model'
import { createMeshPreset, defaultMeshGradient } from './mesh-gradient'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'

const roots: Root[] = []
const editors: Editor[] = []

function makeAnchor() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, root }
}

function pointerEvent(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
  const { pointerId = 1, ...mouseInit } = init
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...mouseInit })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  return event
}

function makeDocWithRect(name: string) {
  const doc = blank(name)
  const rect = node('rectangle', 20, 40, 120, 80)
  rect.name = 'Card'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id])
  clip.name = 'Panel Clip'
  doc.animations = [clip]
  return { doc, rect, clip }
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class TestResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    ;(globalThis as unknown as { ResizeObserver: typeof TestResizeObserver }).ResizeObserver = TestResizeObserver
  }
  interfacePreference.set({ locale: 'en' })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#4790 animation preview crash', () => {
  test('AnimationPreview ignores new inline onTime references and reports only actual display changes', async () => {
    const { doc, clip } = makeDocWithRect('preview-loop')
    const times: number[] = []
    const { host, root } = makeAnchor()

    function Harness() {
      const [renders, setRenders] = useState(0)
      return (
        <div data-testid="render-count" data-count={renders}>
          <AnimationPreview
            document={doc}
            clip={clip}
            onClose={() => {}}
            onTime={(ms) => {
              times.push(ms)
              setRenders(value => value + 1)
            }}
          />
        </div>
      )
    }

    await act(async () => root.render(<Harness />))
    expect(host.querySelector('.animation-modal')).not.toBeNull()
    expect(times).toEqual([0])
    expect(Number(host.querySelector('[data-testid="render-count"]')?.getAttribute('data-count'))).toBeLessThanOrEqual(2)

    const range = host.querySelector<HTMLInputElement>('.animation-modal input[type="range"]')
    expect(range).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setValue?.call(range, '400')
      range?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(times[times.length - 1]).toBe(400)
    expect(times).toHaveLength(2)
  })

  test('AnimationPanel Preview animation opens the dialog without collapsing into the error boundary', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { doc, rect } = makeDocWithRect('preview-panel')
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])
    const samples: Array<AnimationSample | null> = []
    const { host, root } = makeAnchor()

    function Harness() {
      const [, setSample] = useState<AnimationSample | null>(null)
      return (
        <ErrorBoundary variant="panel" label="动画面板">
          <AnimationPanel
            editor={editor}
            onClose={() => {}}
            onPreviewSample={(sample) => {
              samples.push(sample)
              setSample(sample)
            }}
          />
        </ErrorBoundary>
      )
    }

    await act(async () => root.render(<Harness />))
    const previewButton = [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.trim() === 'Preview animation')
    expect(previewButton).toBeTruthy()
    await act(async () => previewButton?.click())

    expect(host.querySelector('[data-testid="panel-error-boundary"]')).toBeNull()
    expect(host.querySelector('[data-testid="animation-dock"]')).not.toBeNull()
    expect(host.querySelector('.animation-modal')).not.toBeNull()
    expect(samples.filter(Boolean).length).toBeGreaterThan(0)
  })
})

describe('#4790 ErrorBoundary localization and panel fallback layout', () => {
  test('panel fallback localizes label and controls and keeps a visible laid-out container', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Broken(): never {
      throw new Error('panel boom')
    }
    const { host, root } = makeAnchor()
    await act(async () => {
      root.render(
        <ErrorBoundary variant="panel" label="动画面板" onClose={() => {}}>
          <Broken />
        </ErrorBoundary>,
      )
    })
    const alert = host.querySelector<HTMLElement>('[data-testid="panel-error-boundary"]')
    expect(alert).not.toBeNull()
    expect(alert?.className).toContain('panel-error-boundary')
    expect(alert?.textContent).toContain('Animation panel failed to load')
    expect(alert?.textContent).not.toMatch(/[\u3400-\u9fff]/)
    expect(alert?.style.gridColumn).toBe('1 / -1')
    expect(alert?.style.minHeight).toBe('72px')
    expect([...alert!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Retry', 'Close'])

    await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })
    expect(host.querySelector('[data-testid="panel-error-boundary"]')?.textContent).toContain('动画面板加载失败')

    interfacePreference.set({ locale: 'en' })
    function BrokenRoot(): never {
      throw new Error('root boom')
    }
    const second = makeAnchor()
    await act(async () => {
      second.root.render(
        <ErrorBoundary variant="root">
          <BrokenRoot />
        </ErrorBoundary>,
      )
    })
    const rootAlert = second.host.querySelector('[data-testid="root-error-boundary"]')
    expect(rootAlert?.textContent).toContain('Interface rendering error')
    expect(rootAlert?.textContent).not.toMatch(/[\u3400-\u9fff]/)
  })
})

describe('#4793 mesh gradient live drag preview and preset controls', () => {
  function makeMeshDoc(name: string) {
    const doc = blank(name)
    doc.schemaVersion = 38
    const card = node('rectangle', 0, 0, 100, 100)
    card.fills = [{ ...paint('#4f46e5', 'mesh'), mesh: defaultMeshGradient() }]
    doc.nodes[card.id] = card
    doc.pages[0].children = [card.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([card.id])
    return { editor, cardId: card.id }
  }

  function MeshHarness({ editor, cardId, onChangeSpy }: {
    editor: Editor
    cardId: string
    onChangeSpy: (next: ReturnType<typeof defaultMeshGradient>) => void
  }) {
    const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const mesh = snap.doc.nodes[cardId].fills[0].mesh ?? defaultMeshGradient()
    return (
      <PendingEditContext.Provider value={editor}>
        <div style={{ width: 240 }}>
          <MeshGradientEditor
            mesh={mesh}
            onChange={(next) => {
              onChangeSpy(next)
              editor.updateProperties([cardId], (target) => {
                target.fills[0] = { ...target.fills[0], kind: 'mesh', mesh: next }
              }, '编辑网格渐变')
            }}
          />
        </div>
      </PendingEditContext.Provider>
    )
  }

  test('dragging a vertex updates the canvas through transient preview and commits one atomic undo step on release', async () => {
    const { editor, cardId } = makeMeshDoc('mesh-live-drag')
    const changes: number[] = []
    const { host, root } = makeAnchor()
    await act(async () => {
      root.render(<MeshHarness editor={editor} cardId={cardId} onChangeSpy={next => changes.push(next.points[0].x)} />)
    })

    const pad = host.querySelector<HTMLDivElement>('[data-testid="mesh-gradient-pad"]')
    expect(pad).not.toBeNull()
    vi.spyOn(pad!, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      toJSON: () => ({}),
    } as DOMRect)
    const handle = host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')
    expect(handle).not.toBeNull()

    const baseMesh = editor.state.doc.nodes[cardId].fills[0].mesh
    const baseDoc = editor.authoredDocument
    const baseVersion = editor.state.version

    await act(async () => {
      handle?.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientX: 0, clientY: 0 }))
    })
    await act(async () => {
      pad?.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientX: 70, clientY: 15 }))
      pad?.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientX: 140, clientY: 30 }))
    })

    expect(changes).toHaveLength(0)
    expect(editor.transientPreviewActive).toBe(true)
    expect(editor.state.version).toBe(baseVersion)
    expect(editor.authoredDocument).toBe(baseDoc)
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].x).toBeCloseTo(0.7, 3)
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].y).toBeCloseTo(0.3, 3)
    expect(editor.authoredDocument.nodes[cardId].fills[0].mesh).toEqual(baseMesh)
    expect(editor.canUndo).toBe(false)

    await act(async () => {
      pad?.dispatchEvent(pointerEvent('pointerup', { pointerId: 1, clientX: 140, clientY: 30 }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(changes).toHaveLength(1)
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].x).toBeCloseTo(0.7, 3)
    expect(editor.canUndo).toBe(true)

    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].x).toBeCloseTo(0, 3)
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].y).toBeCloseTo(0, 3)
  })

  test('cancelling a drag clears the transient preview without committing', async () => {
    const { editor, cardId } = makeMeshDoc('mesh-cancel-drag')
    const changes: number[] = []
    const { host, root } = makeAnchor()
    await act(async () => {
      root.render(<MeshHarness editor={editor} cardId={cardId} onChangeSpy={next => changes.push(next.points[0].x)} />)
    })
    const pad = host.querySelector<HTMLDivElement>('[data-testid="mesh-gradient-pad"]')
    vi.spyOn(pad!, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}),
    } as DOMRect)
    const handle = host.querySelector<HTMLButtonElement>('[data-mesh-point="0"]')
    await act(async () => {
      handle?.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, clientX: 0, clientY: 0 }))
      pad?.dispatchEvent(pointerEvent('pointermove', { pointerId: 2, clientX: 100, clientY: 50 }))
    })
    expect(editor.transientPreviewActive).toBe(true)
    await act(async () => {
      pad?.dispatchEvent(pointerEvent('pointercancel', { pointerId: 2, clientX: 100, clientY: 50 }))
    })
    expect(editor.transientPreviewActive).toBe(false)
    expect(changes).toHaveLength(0)
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].x).toBeCloseTo(0, 3)
    expect(editor.canUndo).toBe(false)
  })

  test('preset row uses a compact four-button grid with button affordances and pressed state', async () => {
    const { editor, cardId } = makeMeshDoc('mesh-presets')
    const { host, root } = makeAnchor()
    await act(async () => {
      root.render(<MeshHarness editor={editor} cardId={cardId} onChangeSpy={() => {}} />)
    })
    const row = host.querySelector<HTMLElement>('[data-testid="mesh-preset-row"]')
    expect(row).not.toBeNull()
    expect(row?.getAttribute('aria-label')).toBe('Mesh gradient presets')
    expect(row?.style.display).toBe('grid')
    expect(row?.style.gridTemplateColumns).toContain('repeat(2')
    const buttons = [...(row?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Aurora', 'Sunset', 'Ocean', 'Peach'])
    for (const button of buttons) {
      expect(button.className).toContain('mesh-preset-button')
      expect(button.style.border).not.toBe('')
      expect(button.style.background).not.toBe('')
      expect(button.style.borderRadius).toBe('999px')
    }
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('false')

    await act(async () => buttons[1]?.click())
    expect(editor.state.doc.nodes[cardId].fills[0].mesh?.points[0].color).toBe(createMeshPreset('sunset').points[0].color)
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false')
  })
})
