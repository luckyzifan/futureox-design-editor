// #3588: the brush options bar is a flex row; CJK labels may break between
// glyphs, so the pressure label shrank to one character and rendered 笔 / 压.
// jsdom cannot measure real line boxes; these assertions pin the non-wrapping
// class and CSS contract plus the checkbox/label semantics.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss, { type Rule } from 'postcss'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CanvasFreehandToolbar } from './CanvasFreehandToolbar'
import { canvasText } from './canvas-interface-messages'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'

const sheet = postcss.parse(readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8'))
const declarations = (selector: string) => {
  const found: Record<string, string> = {}
  sheet.walkRules(rule => {
    if (!rule.selector.split(',').map(part => part.trim()).includes(selector)) return
    for (const node of rule.nodes) {
      if (node.type !== 'decl') continue
      const declaration = node as postcss.Declaration
      found[declaration.prop] = declaration.value
    }
  })
  return found
}

let dom: JSDOM, root: Root, editor: Editor
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  interfacePreference.reset()
  editor = new Editor(blank())
  editor.set({ tool: 'brush', view: { x: 0, y: 0, zoom: 1 } })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

test('#3588 pressure label opts out of flex shrink and line wrapping', () => {
  expect(declarations('.pencil-controls label.brush-pressure-label')).toMatchObject({
    flex: 'none',
    'white-space': 'nowrap',
  })
  expect(declarations('.pencil-controls')).toMatchObject({ display: 'flex' })
})

test('#3588 pressure checkbox and label stay one semantic label in dock and overlay variants', async () => {
  for (const variant of ['dock', 'overlay'] as const) {
    for (const locale of ['zh-CN', 'en'] as const) {
      await act(async () => {
        interfacePreference.set({ locale, uiMode: variant === 'dock' ? 'figma' : 'sketch' })
      })
      const copy = canvasText[locale]
      await act(async () => {
        root.render(<CanvasFreehandToolbar editor={editor} state={editor.state} uiMode={variant === 'dock' ? 'figma' : 'sketch'} chromeCopy={copy} variant={variant} />)
        for (let i = 0; i < 4; i++) await Promise.resolve()
      })
      const bar = document.querySelector('.pencil-controls')
      expect(bar, `${variant}/${locale}`).not.toBeNull()
      const label = bar!.querySelector<HTMLLabelElement>('label.brush-pressure-label')
      expect(label, `${variant}/${locale}`).not.toBeNull()
      const input = label!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
      expect(input, `${variant}/${locale}`).not.toBeNull()
      expect(label!.contains(input)).toBe(true)
      expect(label!.textContent).toBe(copy.brushPressure)
      expect(input.getAttribute('aria-label')).toBe(copy.brushPressure)
      expect(input.disabled).toBe(false)
      const before = editor.state.brush.pressure
      await act(async () => { input.click() })
      expect(editor.state.brush.pressure).toBe(!before)
    }
  }
})
