// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'

vi.mock('./kernel/client', async original => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu',
    renderExecutionPolicy: {
      ...actual.renderExecutionPolicy,
      desktopDisplay: false,
      desktopFullMath: true,
      cpuOnly: true,
      hdrCompositing: false,
    },
  }
})

const surfaceState = vi.hoisted(() => ({ presented: false }))
vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        if (surfaceState.presented) return
        surfaceState.presented = true
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          preview: false,
          computeBackend: 'cpu',
        })
      }, [props])
      return <div className="kernel-presentation" data-presentation-ready="true" />
    },
  }
})

import { Canvas } from './Canvas'
import { Editor } from './engine'
import { setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'

let root: Root
let mount: HTMLDivElement
let editor: Editor
let domHandle: ReturnType<typeof installCanvasGestureDom>['dom']
let flushFrames: () => void

function pointerEvent(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: true })
  return event
}

beforeEach(() => {
  surfaceState.presented = false
  const installed = installCanvasGestureDom()
  domHandle = installed.dom
  flushFrames = () => {
    const pending = [...installed.frames.entries()]
    installed.frames.clear()
    for (const [, cb] of pending) cb(performance.now())
  }
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  shortcutPreference.reset()
  setFigmaDevMode(false)

  const doc = blank('Space pan regression')
  const a = node('rectangle', 40, 40, 50, 40)
  const b = node('rectangle', 140, 40, 40, 40)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)

  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  setFigmaDevMode(false)
  editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  domHandle.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Issue #6751 (Defect 4): Space hand mode cleanup on focusin/visibilitychange and Dev Mode measurement line passthrough', () => {
  test('focusin into an input and document visibilitychange both release sticky Space hand mode', async () => {
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={null}>
          <Canvas editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const canvasEl = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    const input = document.createElement('input')
    document.body.append(input)

    try {
      // Press Space on canvas -> enters Space hand mode
      await act(async () => {
        canvasEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
      })
      expect(canvasEl.classList.contains('canvas-space-held')).toBe(true)

      // Focus moves into an input -> must clear Space hand mode immediately
      await act(async () => {
        input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      })
      expect(canvasEl.classList.contains('canvas-space-held')).toBe(false)

      // Press Space again, then hide the document (switch space / minimize window)
      await act(async () => {
        canvasEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
      })
      expect(canvasEl.classList.contains('canvas-space-held')).toBe(true)

      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(canvasEl.classList.contains('canvas-space-held')).toBe(false)
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      input.remove()
    }
  })

  test('Figma Dev Mode Space pan is not intercepted by always-on hover measurement redlines within 8px', async () => {
    setFigmaDevMode(true)
    const [aId] = editor.state.doc.pages[0].children
    editor.select([aId])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={null}>
          <Canvas editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const canvasEl = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

    // Hover sibling b so Dev Mode shows the 50px gap measurement redline between x=90 and x=140 at y=60
    await act(async () => {
      canvasEl.dispatchEvent(pointerEvent('pointermove', { clientX: 160, clientY: 55 }))
      flushFrames()
      await Promise.resolve()
    })
    // Move pointer 2px away from the 50px measurement redline (y=62, x=115)
    await act(async () => {
      canvasEl.dispatchEvent(pointerEvent('pointermove', { clientX: 115, clientY: 62 }))
      flushFrames()
      await Promise.resolve()
    })

    // Press plain Space in Dev Mode -> must enter hand-pan mode instead of being swallowed by measurement readout
    await act(async () => {
      canvasEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
      flushFrames()
      await Promise.resolve()
    })
    expect(canvasEl.classList.contains('canvas-space-held')).toBe(true)
    expect(mount.querySelector('[data-testid="measurement-announcement"]')?.textContent ?? '').toBe('')
  })
})
