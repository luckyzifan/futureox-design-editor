import React, { Children, isValidElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { screenToWorld, zoomStep } from './canvas-camera'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { interfaceText } from './interface-messages'
import { blank, node } from './model'
import { ViewControls } from './ViewControls'

const editors: Editor[] = []
beforeEach(() => {
  // editor-commands guards with `typeof document` before the zoom block. A
  // command-level regression test only needs the query hook to report no
  // mounted canvas; rendering and real Electron acceptance stay separate.
  vi.stubGlobal('document', { activeElement: null, querySelector: () => null })
})
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset(); vi.unstubAllGlobals() })

test('Sketch keyboard zoom steps follow Sketch 2026.4.2 doubling/halving through 100% (#2451)', () => {
  expect(zoomStep(1, 1, 'sketch')).toBe(2)
  expect(zoomStep(2, 1, 'sketch')).toBe(4)
  expect(zoomStep(3, 1, 'sketch')).toBe(6)
  expect(zoomStep(2, -1, 'sketch')).toBe(1)
  expect(zoomStep(3, -1, 'sketch')).toBe(2)
  // A fit-generated 148% rounds doubled scale to 300% and halves back to 200%, then 100%.
  expect(zoomStep(1.48, 1, 'sketch')).toBe(3)
  expect(zoomStep(3, -1, 'sketch')).toBe(2)
  expect(zoomStep(1.48, -1, 'sketch')).toBe(1)
  expect(zoomStep(0.6, 1, 'sketch')).toBe(1)
  expect(zoomStep(0.6, -1, 'sketch')).toBe(0.3)
  expect(zoomStep(1, 1, 'sketch')).toBe(2)
  // Figma keeps its denser ladder.
  expect(zoomStep(1, 1)).toBe(1.25)
  expect(zoomStep(1.25, 1)).toBe(1.5)
})

test('actual-size zoom in/out follows 100% → 200% → 100% and keeps the viewport center anchor', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const layer = node('rectangle', 100, 100, 50, 50)
  const doc = blank('Zoom steps')
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  editor.select([layer.id])
  const anchor = { x: 400, y: 300 }
  const world = screenToWorld(editor.state.view, anchor)

  await dispatchEditorCommand(editor, 'zoom-in')
  expect(editor.state.view.zoom).toBe(2)
  const afterIn = screenToWorld(editor.state.view, anchor)
  expect(afterIn.x).toBeCloseTo(world.x, 8)
  expect(afterIn.y).toBeCloseTo(world.y, 8)

  await dispatchEditorCommand(editor, 'zoom-out')
  expect(editor.state.view.zoom).toBe(1)
  const afterOut = screenToWorld(editor.state.view, anchor)
  expect(afterOut.x).toBeCloseTo(world.x, 8)
  expect(afterOut.y).toBeCloseTo(world.y, 8)
})

test('fit-generated non-integer zoom maps to 300% then back to 200%', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const layer = node('rectangle', 100, 100, 50, 50)
  const doc = blank('Fit zoom steps')
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.set({ view: { x: 0, y: 0, zoom: 1.48 } })
  editor.select([layer.id])
  await dispatchEditorCommand(editor, 'zoom-in')
  expect(editor.state.view.zoom).toBe(3)
  await dispatchEditorCommand(editor, 'zoom-out')
  expect(editor.state.view.zoom).toBe(2)
})

test('the Sketch zoom popover plus/minus controls use the same integer steps', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const editor = new Editor(blank())
  editors.push(editor)
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  const size = { width: 1280, height: 960 }
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  const old = internals.H
  let controls: ReturnType<typeof ViewControls>
  internals.H = {
    useRef: (current: unknown) => ({ current }),
    useId: () => 'zoom-step-test-popover',
    useState: (initial: unknown) => [initial, () => {}],
    useEffect() {}, useLayoutEffect() {},
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  }
  try { controls = ViewControls({ editor, size, fit: () => {}, compact: true }) } finally { internals.H = old }
  const button = (title: string) => {
    const find = (children: ReactNode): (() => void) | undefined => {
      for (const child of Children.toArray(children)) {
        if (!isValidElement<{ title?: string; onClick?: () => void; children?: ReactNode }>(child)) continue
        if (child.type === 'button' && child.props.title === title && child.props.onClick)
          return child.props.onClick
        const nested = find(child.props.children)
        if (nested) return nested
      }
    }
    const handler = find(controls.props.children)
    if (handler) return handler
    throw new Error(`Missing zoom button: ${title}`)
  }
  const text = interfaceText['zh-CN']
  button(text.zoomIn)()
  expect(editor.state.view.zoom).toBe(2)
  button(text.zoomIn)()
  expect(editor.state.view.zoom).toBe(4)
  button(text.zoomOut)()
  expect(editor.state.view.zoom).toBe(2)
  button(text.zoomOut)()
  expect(editor.state.view.zoom).toBe(1)
})