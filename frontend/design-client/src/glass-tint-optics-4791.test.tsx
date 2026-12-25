// @vitest-environment jsdom
// Regression contracts for #4791:
// - Sketch Tinted glass defaults to a translucent authored tint, exposes an
//   explicit opacity field, and keeps alpha in the shared color string used by
//   CPU, native GPU and WebGPU glass tinting.
// - Figma/Sketch glass depth reads and writes stay clamped to the active
//   panel's range instead of overflowing Sketch's 0..100% slider.
// DOM/helper contracts only; exact pixel parity is covered by the Rust glass
// suite and real Electron GPU acceptance is not claimed here.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ColorInput } from './ColorInput'
import {
  createGlassEffect,
  glassDepthForDisplay,
  glassDepthForModel,
  GlassEffectPanel,
  glassTintColor,
} from './GlassEffectPanel'
import { validColor } from './color'
import { splitColorAlpha } from './ColorPickerPopover'
import { interfacePreference } from './interface-preference'
import { effect, GLASS_DEFAULT_TINT_OPACITY } from './model'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mounts: { host: HTMLElement; root: Root }[] = []

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  mounts.push({ host, root })
  return host
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLInputElement) el.dispatchEvent(new Event('change', { bubbles: true }))
}

function commitNumber(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    setInputValue(input, value)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
})

afterEach(() => {
  while (mounts.length) {
    const { host, root } = mounts.pop()!
    act(() => { root.unmount() })
    host.remove()
  }
  interfacePreference.reset()
})

describe('#4791 glass tint transparency and depth normalization', () => {
  it('creates glass effects with a translucent default tint color accepted by the model', () => {
    const fx = effect('glass')
    expect(validColor(fx.color, false)).toBe(true)
    const parts = splitColorAlpha(fx.color)
    expect(Number(parts.opacity)).toBeGreaterThan(0)
    expect(Number(parts.opacity)).toBeLessThan(100)
    expect(Number(parts.opacity)).toBeCloseTo(GLASS_DEFAULT_TINT_OPACITY * 100, 5)
    expect(glassTintColor('#172033')).toContain('/ 0.35)')
    expect(validColor(glassTintColor('#172033'), false)).toBe(true)
  })

function openGlassPopover(host: HTMLElement) {
  const trigger = host.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
  const popover = host.querySelector<HTMLElement>('.glass-settings-popover')!
  let open = false
  const matches = popover.matches.bind(popover)
  Object.defineProperty(popover, 'matches', { configurable: true, value: (selector: string) => selector === ':popover-open' ? open : matches(selector) })
  Object.defineProperties(popover, {
    showPopover: { configurable: true, value: () => { open = true; popover.dispatchEvent(new Event('toggle')) } },
    hidePopover: { configurable: true, value: () => { open = false; popover.dispatchEvent(new Event('toggle')) } },
  })
  trigger.getBoundingClientRect = () => ({ left: 100, top: 100, right: 124, bottom: 124, width: 24, height: 24, x: 100, y: 100, toJSON() {} } as DOMRect)
  act(() => { trigger.click() })
}

  it('switches Sketch glass to Tinted with translucent alpha and exposes opacity editing', () => {
    const initial = { ...effect('glass'), glass: { ...effect('glass').glass! } }
    let fx = initial
    function Harness() {
      const [current, setCurrent] = useState(initial)
      return <GlassEffectPanel
        effect={current}
        mode="sketch"
        styleScale={1}
        openOnCreate={false}
        onOpened={() => {}}
        onChange={apply => {
          const next = structuredClone(current)
          apply(next)
          fx = next
          setCurrent(next)
        }}
      />
    }
    const host = mount(<Harness />)
    openGlassPopover(host)
    const chooseMaterial = (value: string) => {
      const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Glass material"]')
      expect(trigger).not.toBeNull()
      act(() => { trigger!.click() })
      const popupId = trigger!.getAttribute('aria-controls')
      expect(popupId).toBeTruthy()
      const listbox = trigger!.ownerDocument.getElementById(popupId!)
      expect(listbox?.getAttribute('role')).toBe('listbox')
      const option = listbox!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]:not([aria-disabled="true"])`)
      expect(option).not.toBeNull()
      expect(option!.disabled).toBe(false)
      act(() => { option!.click() })
      expect(host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Glass material"]')?.dataset.value).toBe(value)
    }
    chooseMaterial('tinted')
    expect(fx.glass.material).toBe('tinted')
    expect(fx.glass.tintColor).toBeTruthy()
    const tintedParts = splitColorAlpha(fx.glass.tintColor!)
    expect(Number(tintedParts.opacity)).toBeGreaterThan(0)
    expect(Number(tintedParts.opacity)).toBeLessThan(100)
    expect(fx.glass.tintColor).not.toBe('#172033')

    const opacity = host.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]')!
    expect(opacity).toBeTruthy()
    expect(opacity.getAttribute('aria-label')).toContain('opacity')
    commitNumber(opacity, '20')
    expect(Number(splitColorAlpha(fx.glass.tintColor!).opacity)).toBeCloseTo(20, 5)
    expect(validColor(fx.glass.tintColor!, false)).toBe(true)

    // Clearing removes the stored tint; selecting Tinted again restores the
    // translucent default instead of an opaque block.
    chooseMaterial('clear')
    expect(fx.glass.tintColor).toBeUndefined()
    chooseMaterial('tinted')
    expect(Number(splitColorAlpha(fx.glass.tintColor!).opacity)).toBeCloseTo(GLASS_DEFAULT_TINT_OPACITY * 100, 5)
  })

  it('keeps tint alpha editable through the shared ColorInput picker contract', () => {
    const fx = { ...effect('glass'), glass: { ...effect('glass').glass!, tintColor: glassTintColor('#3366ff', 0.4) } }
    const host = mount(
      <ColorInput
        label="Glass tint"
        value={splitColorAlpha(fx.glass.tintColor!).color}
        opacity={0.4}
        onChange={(color, opacity) => {
          fx.glass.tintColor = glassTintColor(color, opacity ?? 0.4)
        }}
      />,
    )
    expect(host.querySelector('.color-input')).toBeTruthy()
    expect(Number(splitColorAlpha(fx.glass.tintColor!).opacity)).toBeCloseTo(40, 5)
  })

  it('clamps Figma glass depth into Sketch 0..100% and writes back normalized depth', () => {
    const figma = createGlassEffect('figma')
    expect(figma.glass?.depth).toBe(20)
    expect(glassDepthForDisplay('sketch', figma.glass!.depth)).toBe(100)
    expect(glassDepthForDisplay('sketch', 65)).toBe(100)
    expect(glassDepthForDisplay('figma', 65)).toBe(65)
    expect(glassDepthForModel('sketch', 50)).toBeCloseTo(8, 5)
    expect(glassDepthForModel('sketch', 406.25)).toBe(16)
    expect(glassDepthForModel('figma', 65)).toBe(65)

    const host = mount(
      <GlassEffectPanel
        effect={figma}
        mode="sketch"
        styleScale={1}
        openOnCreate={false}
        onOpened={() => {}}
        onChange={apply => apply(figma)}
      />,
    )
    openGlassPopover(host)
    const depth = host.querySelector<HTMLInputElement>('input[aria-label="Depth"]')!
    const slider = host.querySelector<HTMLInputElement>('input[aria-label="Depth slider"]')!
    expect(Number(depth.value)).toBe(100)
    expect(depth.getAttribute('aria-valuemax')).toBe('100')
    expect(slider.max).toBe('100')
    expect(Number(slider.value)).toBe(100)
    commitNumber(depth, '50')
    expect(figma.glass?.depth).toBeCloseTo(8, 5)
  })
})
