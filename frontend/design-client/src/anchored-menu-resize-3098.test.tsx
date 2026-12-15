// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AnchoredMenu } from './anchored-menu'

let dom: JSDOM, root: Root, mount: HTMLElement

function setViewport(width: number, height: number) {
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: height })
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'MutationObserver'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setViewport(1280, 940)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  vi.unstubAllGlobals()
})

test('AnchoredMenu updates maxHeight across sequential viewport shrinks even when left/top stay unchanged (#3098)', async () => {
  const anchor = document.createElement('button')
  document.body.append(anchor)
  anchor.getBoundingClientRect = () => ({
    left: 12, top: 8, right: 44, bottom: 36, width: 32, height: 28, x: 12, y: 8, toJSON: () => ({}),
  }) as DOMRect

  const naturalHeight = 760
  const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('file-menu')) {
      const cap = parseFloat(this.style.maxHeight)
      const height = Number.isFinite(cap) && cap > 0 ? Math.min(naturalHeight, cap) : naturalHeight
      const top = parseFloat(this.style.top) || 44
      const left = parseFloat(this.style.left) || 12
      return {
        left, top, right: left + 220, bottom: top + height, width: 220, height, x: left, y: top, toJSON: () => ({}),
      } as DOMRect
    }
    return originalRect.call(this)
  })

  await act(async () => {
    root.render(
      <AnchoredMenu anchor={anchor} className="file-menu" prefer="below" role="menu" label="File">
        <button type="button">New</button>
        <button type="button">Export</button>
      </AnchoredMenu>,
    )
  })

  const menu = document.querySelector<HTMLElement>('.file-menu')!
  Object.defineProperty(menu, 'clientHeight', {
    configurable: true,
    get() {
      const cap = parseFloat(menu.style.maxHeight)
      const outer = Number.isFinite(cap) && cap > 0 ? Math.min(naturalHeight, cap) : naturalHeight
      return Math.max(0, outer - 2)
    },
  })
  Object.defineProperty(menu, 'scrollHeight', { configurable: true, get: () => naturalHeight - 2 })

  // Initial open at 940px: sits below the trigger (top 44) with room to 932px.
  expect(menu.style.top).toBe('44px')
  expect(menu.style.maxHeight).toBe('888px')
  expect(parseFloat(menu.style.top) + parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(932)

  // Shrink 940 -> 760px: slides up to top 8 and caps bottom at 752px (760 - 8).
  setViewport(1280, 760)
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(menu.style.left).toBe('12px')
  expect(menu.style.top).toBe('8px')
  expect(menu.style.maxHeight).toBe('744px')
  expect(parseFloat(menu.style.top) + parseFloat(menu.style.maxHeight)).toBe(752)

  // Shrink 760 -> 640px: left (12) and top (8) are unchanged, yet maxHeight must
  // still shrink so the bottom stays at 632px instead of sticking at 752px.
  setViewport(1280, 640)
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(menu.style.left).toBe('12px')
  expect(menu.style.top).toBe('8px')
  expect(menu.style.maxHeight).toBe('624px')
  expect(parseFloat(menu.style.top) + parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(632)

  // Growing back 640 -> 940px restores the trigger-anchored position and expanded maxHeight.
  setViewport(1280, 940)
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(menu.style.top).toBe('44px')
  expect(menu.style.maxHeight).toBe('888px')
})
