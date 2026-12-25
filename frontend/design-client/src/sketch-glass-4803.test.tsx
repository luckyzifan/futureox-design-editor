// @vitest-environment jsdom
import { useState } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument, type Effect } from './model'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLInputElement) el.dispatchEvent(new Event('change', { bubbles: true }))
}

function GlassHarness({ initial, onLatest }: { initial: Effect; onLatest: (effect: Effect) => void }) {
  const [fx, setFx] = useState(initial)
  return <GlassEffectPanel effect={fx} mode="sketch" styleScale={1} openOnCreate={false} onOpened={() => {}}
    onChange={apply => setFx(current => {
      const next = structuredClone(current)
      apply(next)
      onLatest(next)
      return next
    })} />
}

beforeEach(() => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

test('new Sketch glass initializes the native material model while Figma defaults stay unchanged', () => {
  const sketch = createGlassEffect('sketch')
  expect(sketch.sketchBackdrop).toBe(true)
  expect(sketch.radius).toBe(0)
  expect(sketch.glass).toMatchObject({
    material: 'clear',
    dispersion: 0,
    depth: 8,
    refraction: 0.5,
    lightAngle: 45,
    lightIntensity: 0.5,
  })
  expect(sketch.glass?.tintColor).toBeUndefined()
  const doc = blank('Sketch glass')
  doc.schemaVersion = 5
  const rect = node('rectangle', 0, 0, 40, 20)
  rect.effects = [sketch]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  expect(() => validateDocument(doc)).not.toThrow()

  const figma = createGlassEffect('figma')
  expect(figma.sketchBackdrop).toBeUndefined()
  expect(figma.glass).toEqual({
    depth: 20,
    refraction: 0.8,
    dispersion: 0.5,
    lightAngle: -45,
    lightIntensity: 0.8,
  })
  expect(figma.glass?.material).toBeUndefined()
})

test('Sketch glass hides the ineffective light angle control and keeps Specular mounted at zero', async () => {
  let latest = createGlassEffect('sketch')
  await act(async () => root.render(<GlassHarness initial={latest} onLatest={fx => { latest = fx }} />))

  const trigger = document.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
  const popover = document.querySelector<HTMLElement>('.glass-settings-popover')!
  let open = false
  const matches = popover.matches.bind(popover)
  vi.spyOn(popover, 'matches').mockImplementation(selector => selector === ':popover-open' ? open : matches(selector))
  Object.defineProperties(popover, {
    showPopover: { configurable: true, value: () => { open = true; popover.dispatchEvent(new Event('toggle')) } },
    hidePopover: { configurable: true, value: () => { open = false; popover.dispatchEvent(new Event('toggle')) } },
  })
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 100, right: 124, bottom: 124, width: 24, height: 24, x: 100, y: 100, toJSON() {} } as DOMRect)
  await act(async () => { trigger.click() })

  const material = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Glass material"]')
  expect(material).not.toBeNull()
  expect(material!.dataset.value).toBe('clear')
  await act(async () => { material!.click() })
  const clear = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Glass material"] [role="option"][data-value="clear"]')
  expect(clear).not.toBeNull()
  await act(async () => { clear!.click() })
  expect(latest.glass?.material).toBe('clear')
  expect(document.querySelector('[aria-label="Light angle"]')).toBeNull()
  expect(document.querySelector('[aria-label="Light angle dial"]')).toBeNull()
  const specular = document.querySelector<HTMLInputElement>('input[aria-label="Specular %"]')!
  expect(specular).toBeTruthy()
  const toggle = document.querySelector<HTMLInputElement>('input[role="switch"]')!
  expect(toggle.checked).toBe(true)

  setControlValue(specular, '0')
  await act(async () => {
    specular.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(latest.glass?.lightIntensity).toBe(0)
  expect(document.querySelector('input[aria-label="Specular %"]')).toBe(specular)
  expect(toggle.checked).toBe(true)

  await act(async () => { toggle.click() })
  expect(latest.glass?.lightIntensity).toBe(0)
  expect(toggle.checked).toBe(false)
  expect(document.querySelector('input[aria-label="Specular %"]')).toBeNull()
  await act(async () => { toggle.click() })
  expect(latest.glass?.lightIntensity).toBe(0.5)
  expect(toggle.checked).toBe(true)
  expect(document.querySelector('input[aria-label="Specular %"]')).toBeTruthy()
})

test('glass popover docks outside the properties workspace left edge', async () => {
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
    left: 700, top: 0, right: 1024, bottom: 768, width: 324, height: 768, x: 700, y: 0, toJSON() {},
  } as DOMRect)
  document.body.append(workspace)
  workspace.append(host)
  await act(async () => root.render(<GlassHarness initial={createGlassEffect('sketch')} onLatest={() => {}} />))

  const trigger = document.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
  const popover = document.querySelector<HTMLElement>('.glass-settings-popover')!
  let open = false
  const matches = popover.matches.bind(popover)
  vi.spyOn(popover, 'matches').mockImplementation(selector => selector === ':popover-open' ? open : matches(selector))
  Object.defineProperties(popover, {
    offsetWidth: { value: 254 },
    offsetHeight: { value: 300 },
    showPopover: { value: () => { open = true; popover.dispatchEvent(new Event('toggle')) } },
    hidePopover: { value: () => { open = false } },
  })
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
    left: 988, top: 200, right: 1012, bottom: 224, width: 24, height: 24, x: 988, y: 200, toJSON() {},
  } as DOMRect)
  await act(async () => { trigger.click() })
  expect(popover.style.left).toBe('438px')
  expect(Number.parseFloat(popover.style.left) + 254).toBeLessThanOrEqual(700 - 8)
  expect(popover.style.top).toBe('200px')
})
