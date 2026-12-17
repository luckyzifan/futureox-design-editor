// @vitest-environment jsdom
// #3636 (Figma) and #3637 (Sketch): AppMenuBar no longer right-aligns the last
// two top menus. Every dropdown opens from its trigger's left edge and only
// gains `app-menu-dropdown--end` when a left-aligned dropdown would run past
// the viewport's right edge.
// jsdom has no layout engine, so the measured rect is stubbed here: this pins
// the placement decision, not pixels. Real Blink layout lives in
// app-menu-offset-3636-3637.test.mjs.
import { afterEach, expect, test } from 'vitest'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppMenuBar } from './AppMenuBar'
import type { UiMode } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VIEWPORT_MARGIN = 8

let root: Root | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.replaceChildren()
})

async function openHelp(uiMode: UiMode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<AppMenuBar uiMode={uiMode} locale="zh-CN" onCommand={() => {}} />) })
  const trigger = [...document.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
    .find(button => button.textContent === '帮助')!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  return dropdown
}

/** Re-run the placement effect with a measured rect the stub controls. */
async function place(dropdown: HTMLElement, rect: { width: number; right: number }) {
  dropdown.getBoundingClientRect = () => ({
    x: rect.right - rect.width, y: 0, left: rect.right - rect.width, top: 0,
    width: rect.width, height: 100, right: rect.right, bottom: 100, toJSON() { return {} },
  }) as DOMRect
  await act(async () => { window.dispatchEvent(new Event('resize')) })
}

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3636/#3637 ${uiMode} 帮助 opens left-aligned while the dropdown fits the window`, async () => {
    const dropdown = await openHelp(uiMode)
    await place(dropdown, { width: 232, right: 500 })
    expect(dropdown.classList.contains('app-menu-dropdown--end')).toBe(false)
    // The whole box still has to fit; a dropdown ending inside the margin is
    // the only case that pulls back.
    await place(dropdown, { width: 232, right: window.innerWidth - VIEWPORT_MARGIN })
    expect(dropdown.classList.contains('app-menu-dropdown--end')).toBe(false)
  })

  test(`#3636/#3637 ${uiMode} 帮助 pulls back inside the window when left alignment would overflow`, async () => {
    const dropdown = await openHelp(uiMode)
    await place(dropdown, { width: 232, right: window.innerWidth - VIEWPORT_MARGIN + 1 })
    expect(dropdown.classList.contains('app-menu-dropdown--end')).toBe(true)
    // Widening the window again restores the left-aligned dropdown.
    await place(dropdown, { width: 232, right: 500 })
    expect(dropdown.classList.contains('app-menu-dropdown--end')).toBe(false)
  })
}

test('#3636/#3637 an unmeasured dropdown (zero width) keeps the left-aligned default', async () => {
  const dropdown = await openHelp('figma')
  await place(dropdown, { width: 0, right: 0 })
  expect(dropdown.classList.contains('app-menu-dropdown--end')).toBe(false)
})
