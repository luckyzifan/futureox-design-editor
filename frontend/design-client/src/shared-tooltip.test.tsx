// jsdom is a test-only runtime dependency.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NumberField, sliderDisplayValue, sliderEditedValue } from './fields'
import { SharedTooltipHost, tooltipParts } from './shared-tooltip'

let dom: any, root: Root, host: HTMLDivElement
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const settle = () => new Promise(resolve => setTimeout(resolve, 460))

test('shared tooltip upgrades native titles, restores them and renders a kbd capsule', async () => {
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <button type="button" title="Code block (B)">code</button>
  </>))
  const button = document.querySelector<HTMLButtonElement>('button')!
  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  await act(async () => { await settle() })
  const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
  expect(tip.className).toContain('toolbar-tooltip')
  expect(tip.textContent).toBe('Code blockB')
  expect(tip.querySelector('kbd')?.textContent).toBe('B')
  expect(button.hasAttribute('title')).toBe(false)
  expect(button.dataset.sharedTooltipTitle).toBe('Code block (B)')
  expect(button.getAttribute('aria-describedby')).toBe(tip.id)

  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })))
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  expect(button.getAttribute('title')).toBe('Code block (B)')
  expect(button.hasAttribute('aria-describedby')).toBe(false)
})

test('shared tooltip hands off immediately between adjacent controls', async () => {
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <button type="button" title="Undo (⌘Z)">undo</button>
    <button type="button" title="Redo (⇧⌘Z)">redo</button>
  </>))
  const [first, second] = [...document.querySelectorAll<HTMLButtonElement>('button')]
  await act(async () => first.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  await act(async () => { await settle() })
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Undo⌘Z')
  await act(async () => second.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: first })))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Redo⇧⌘Z')
  expect(first.getAttribute('title')).toBe('Undo (⌘Z)')
})

test('shared tooltip tears down when its control becomes disabled mid-hover', async () => {
  await act(async () => root.render(<>
    <SharedTooltipHost />
    <button type="button" title="Undo (⌘Z)">undo</button>
  </>))
  const button = document.querySelector<HTMLButtonElement>('button')!
  await act(async () => button.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
  await act(async () => { await settle() })
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
  await act(async () => { button.disabled = true; await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
})

test('tooltipParts only promotes shortcut-shaped suffixes', () => {
  expect(tooltipParts('Code block (B)')).toEqual({ label: 'Code block', shortcut: 'B' })
  expect(tooltipParts('撤销 (⌘Z)')).toEqual({ label: '撤销', shortcut: '⌘Z' })
  expect(tooltipParts('Hello (world)')).toEqual({ label: 'Hello (world)' })
  expect(tooltipParts('Plain')).toEqual({ label: 'Plain' })
})

function ScaledSlider() {
  const [value, setValue] = useState(250)
  return <>
    <NumberField label="Blur" value={value} onChange={setValue} min={0} max={1000} sliderLabel="Blur slider" sliderScale={0.1} />
    <output data-testid="value">{value}</output>
  </>
}

test('#2736 the Sketch blur slider displays 0–100 while the authored value keeps its scale', async () => {
  await act(async () => root.render(<ScaledSlider />))
  const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!
  expect(slider.min).toBe('0')
  expect(slider.max).toBe('100')
  expect(slider.value).toBe('25')
  // The displayed scale converts only on an actual edit, so existing authored
  // precision (including values that are not multiples of ten) is untouched.
  expect(sliderDisplayValue(250, 0.1)).toBe(25)
  expect(sliderDisplayValue(123.456, 0.1)).toBe(12.3456)
  expect(sliderEditedValue(12.3456, 0.1)).toBe(123.456)
  expect(sliderEditedValue(50, 0.1)).toBe(500)
  expect(sliderDisplayValue(250, 1)).toBe(250)
})
