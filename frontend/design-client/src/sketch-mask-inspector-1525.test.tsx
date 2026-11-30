// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { compositorModes } from './kernel/gpu/compositor-modes'
import type { GpuScene } from './kernel/gpu/types'

let dom: JSDOM
let root: Root
let editor: Editor | undefined

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLSelectElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  const mount = document.createElement('div')
  document.body.append(mount)
  const { createRoot } = await import('react-dom/client')
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('Sketch UI mode selects shape outline mask and alpha chain start cleanly', async () => {
  const doc = blank('Sketch Mask')
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.maskType = 'shape'
  doc.nodes[mask.id] = mask
  doc.pages[0].children = [mask.id]
  editor = new Editor(doc)
  editor.select([mask.id])

  await act(async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    root.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })

  const select = document.querySelector<HTMLSelectElement>('select[aria-label="蒙版类型"]')
  expect(select).not.toBeNull()
  expect(select!.value).toBe('shape')
  expect([...select!.options].map((o) => o.value)).toEqual(['alpha', 'shape'])

  await act(async () => {
    select!.value = 'alpha'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(editor.state.doc.nodes[mask.id].maskType).toBe('alpha')
  expect(editor.state.doc.nodes[mask.id].maskChain).toBe('start')

  await act(async () => {
    select!.value = 'shape'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(editor.state.doc.nodes[mask.id].maskType).toBe('shape')
})

test('GPU compositorModes enables mode 67 when a group or instance tint is present', () => {
  const group = {
    blend: 'normal',
    fills: [],
    strokes: [],
    effects: [],
  } as Record<string, unknown>
  const scene = { floatCompositing: true, nodes: { group } } as unknown as GpuScene
  expect(compositorModes(scene).has(67)).toBe(false)
  group.tint = paint('#ff0000')
  expect(compositorModes(scene).has(67)).toBe(true)
})
