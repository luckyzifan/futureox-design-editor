// #3097: in the Sketch inspector the horizontal-flip button showed the vertical
// icon and vice versa. lucide's `FlipHorizontal2`/`FlipVertical2` aliases name the
// dashed axis, not the direction of the mirror, so the icon geometry must be
// checked against the action, not the import name.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { FlipControls } from './AlignmentControls'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

let dom: JSDOM, root: Root, editor: Editor

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Flip icons')
  const rect = node('rectangle', 10, 10, 40, 30)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

function iconPaths(button: HTMLButtonElement) {
  return [...button.querySelectorAll('path')].map(path => path.getAttribute('d'))
}

test('#3097 horizontal and vertical flip buttons each draw their own axis', async () => {
  await act(async () => { root.render(<FlipControls editor={editor} />) })
  const horizontal = document.querySelector<HTMLButtonElement>('button[aria-label="Flip horizontal"]')!
  const vertical = document.querySelector<HTMLButtonElement>('button[aria-label="Flip vertical"]')!
  expect(horizontal).not.toBeNull()
  expect(vertical).not.toBeNull()

  // A horizontal flip mirrors across a vertical dashed axis and its carets sit
  // left/right; a vertical flip is the transpose of that.
  const horizontalIcon = iconPaths(horizontal)
  const verticalIcon = iconPaths(vertical)
  expect(horizontalIcon).toContain('M12 2v2')
  expect(horizontalIcon).not.toContain('M4 12H2')
  expect(verticalIcon).toContain('M4 12H2')
  expect(verticalIcon).not.toContain('M12 2v2')
})
