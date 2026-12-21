// Regression contracts for PR #2118-#2121: floating popover geometry, portal clipping,
// responsive clamping, scoped header CSS, and Sketch dark-mode contrast rules.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { placeColorPopover } from './ColorPickerPopover'
import { figmaViewCapsuleOffset, type LayoutBox } from './figma-toolbar-layout'
import { ModelPickerPopover, placeFixedPopoverAboveAnchor } from './design-ai/ModelPickerPopover'
import { WorkspaceTabs } from './WorkspaceTabs'
import { VariablesWorkspace } from './VariablesWorkspace'
import type { DesktopSession } from './desktop-session'
import { Editor } from './engine'
import { blank, defaultColorControls } from './model'
import { createGlassEffect, GlassEffectPanel } from './GlassEffectPanel'

let dom: JSDOM
let root: Root

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, writable: true, value: 960 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, writable: true, value: 720 })
  for (const name of ['attachEvent', 'detachEvent'] as const) {
    Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, value: () => {} })
  }
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('figmaViewCapsuleOffset reserves space for the right-corner help button when stacked', () => {
  const canvas: LayoutBox = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }
  const toolbar: LayoutBox = { left: 200, top: 536, right: 600, bottom: 580, width: 400, height: 44 }
  const capsule = { width: 112, height: 32 }

  // Without reserve: capsule parks at right = 800 - 16 = 784 => toolRight - capsuleRight = 600 - 784 = -184.
  const withoutReserve = figmaViewCapsuleOffset(canvas, toolbar, capsule, 16, 16, 0)
  expect(withoutReserve).toEqual({ right: -184, bottom: -4 })

  // With 56px help-button reserve on the right, capsule parks left of the help button (rightEdge = 744).
  const withReserve = figmaViewCapsuleOffset(canvas, toolbar, capsule, 16, 16, 56)
  expect(withReserve).toEqual({ right: -144, bottom: -4 })
  expect(withReserve!.right).toBeGreaterThan(withoutReserve!.right)

  // On a narrow canvas where toolbar + capsule + help reserve cannot fit side by side, it lifts above the toolbar.
  const narrowCanvas: LayoutBox = { left: 0, top: 0, right: 560, bottom: 600, width: 560, height: 600 }
  const narrowToolbar: LayoutBox = { left: 80, top: 536, right: 480, bottom: 580, width: 400, height: 44 }
  const lifted = figmaViewCapsuleOffset(narrowCanvas, narrowToolbar, capsule, 16, 16, 56)
  expect(lifted).not.toBeNull()
  expect(lifted!.bottom).toBeGreaterThan(0)
})

test('placeColorPopover honors optional bottomClearance above the floating toolbar', () => {
  const defaultPlace = placeColorPopover({
    triggerLeft: 1050,
    triggerTop: 680,
    panelHeight: 340,
    viewportWidth: 1280,
    viewportHeight: 800,
    inspectorLeft: 1020,
  })
  const clearedPlace = placeColorPopover({
    triggerLeft: 1050,
    triggerTop: 680,
    panelHeight: 340,
    viewportWidth: 1280,
    viewportHeight: 800,
    inspectorLeft: 1020,
    bottomClearance: 84,
  })
  expect(defaultPlace.top + 340).toBeLessThanOrEqual(800 - 8)
  expect(clearedPlace.top + 340).toBeLessThanOrEqual(800 - 84)
  expect(clearedPlace.top).toBeLessThan(defaultPlace.top)
})

test('Sketch glass sliders preserve decimals, reset color adjustments and remain reachable after resize', async () => {
  const effect = createGlassEffect('sketch')
  effect.colorControls = { ...defaultColorControls(), brightness: .3725, saturation: 1.125 }
  const change = vi.fn((apply: (draft: typeof effect) => void) => apply(effect))
  await act(async () => root.render(<GlassEffectPanel effect={effect} mode="sketch" styleScale={1}
    openOnCreate={false} onOpened={() => {}} onChange={change} />))

  const trigger = document.querySelector<HTMLButtonElement>('.glass-settings-trigger')!
  const popover = document.querySelector<HTMLElement>('.glass-settings-popover')!
  let open = false
  const matches = popover.matches.bind(popover)
  vi.spyOn(popover, 'matches').mockImplementation(selector => selector === ':popover-open' ? open : matches(selector))
  Object.defineProperties(popover, {
    offsetWidth: { value: 254 },
    offsetHeight: { value: 300 },
    showPopover: { value: () => {
      open = true
      popover.dispatchEvent(new Event('toggle'))
    } },
  })
  vi.spyOn(trigger, 'getBoundingClientRect').mockImplementation(() => {
    return new dom.window.DOMRect(window.innerWidth - 36, window.innerHeight - 50, 24, 24)
  })
  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(popover.style.left).toBe('662px')

  Object.defineProperty(window, 'innerWidth', { value: 620, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true })
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(popover.style.left).toBe('322px')
  expect(popover.style.top).toBe('192px')

  const sliders = popover.querySelectorAll<HTMLInputElement>('input[type="range"]')
  expect(sliders).toHaveLength(6)
  const brightness = [...sliders].find(slider => slider.getAttribute('aria-label') === '亮度滑块')!
  const saturation = [...sliders].find(slider => slider.getAttribute('aria-label') === '饱和度滑块')!
  expect(brightness.step).toBe('any')
  expect(brightness.valueAsNumber).toBeCloseTo(37.25)
  expect(saturation.valueAsNumber).toBeCloseTo(12.5)
  for (const slider of [brightness, saturation])
    await act(async () => { slider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(change).toHaveBeenCalledTimes(2)
  expect(effect.colorControls.brightness).toBe(0)
  expect(effect.colorControls.saturation).toBe(1)
})

test('ModelPickerPopover portals into document.body with viewport-clamped fixed coordinates', async () => {
  const host = document.createElement('div')
  host.style.overflow = 'hidden'
  document.body.append(host)
  const localRoot = createRoot(host)
  const onSelect = vi.fn()
  const onOpenSettings = vi.fn()

  await act(async () => {
    localRoot.render(
      <ModelPickerPopover
        providers={[{ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5', active: true, models: ['gpt-5'] }]}
        activeProvider={{ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5', active: true }}
        selectedModel="gpt-5"
        onSelect={onSelect}
        onOpenSettings={onOpenSettings}
      />,
    )
  })

  const trigger = host.querySelector<HTMLButtonElement>('.nomi-model-trigger')!
  expect(trigger).not.toBeNull()
  vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
    left: 880, right: 950, top: 680, bottom: 704, width: 70, height: 24, x: 880, y: 680, toJSON() {},
  })

  await act(async () => { trigger.click() })
  expect(host.querySelector('.nomi-model-popover')).toBeNull()
  const popover = document.body.querySelector<HTMLElement>('.nomi-model-popover')!
  expect(popover).not.toBeNull()
  const left = Number.parseFloat(popover.style.left)
  expect(left).toBeLessThanOrEqual(960 - 280 - 8)
  expect(left).toBeGreaterThanOrEqual(8)

  const search = popover.querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => {
    search.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  expect(document.body.querySelector('.nomi-model-popover')).not.toBeNull()

  await act(async () => {
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  expect(document.body.querySelector('.nomi-model-popover')).toBeNull()
  await act(async () => localRoot.unmount())
  host.remove()
})

test('placeFixedPopoverAboveAnchor clamps horizontal and vertical bounds cleanly', () => {
  expect(placeFixedPopoverAboveAnchor(
    { left: 900, right: 950, top: 680, bottom: 704 },
    { width: 280, height: 260 },
    { width: 960, height: 720 },
    'left',
  )).toEqual({ left: 672, top: 414 })

  expect(placeFixedPopoverAboveAnchor(
    { left: 40, right: 120, top: 20, bottom: 44 },
    { width: 248, height: 196 },
    { width: 960, height: 720 },
    'right',
    8,
  )).toEqual({ left: 8, top: 52 })
})

test('VariablesWorkspace clamps its initial floating placement and re-clamps on viewport resize', async () => {
  const editor = new Editor(blank())
  await act(async () => {
    root.render(<VariablesWorkspace editor={editor} floating onToggleFloating={() => {}} onClose={() => {}} />)
  })
  const dialog = document.querySelector<HTMLElement>('.variables-workspace[data-floating="true"]')!
  expect(dialog).not.toBeNull()
  const initialLeft = Number.parseFloat(dialog.style.left)
  const initialWidth = Number.parseFloat(dialog.style.width)
  expect(initialLeft + initialWidth).toBeLessThanOrEqual(960 - 8)

  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 780 })
  await act(async () => {
    window.dispatchEvent(new Event('resize'))
  })
  const narrowLeft = Number.parseFloat(dialog.style.left)
  const narrowWidth = Number.parseFloat(dialog.style.width)
  expect(narrowLeft + narrowWidth).toBeLessThanOrEqual(780 - 8)
  editor.dispose()
})

test('WorkspaceTabs exposes full document name tooltips in both tab strip and sidebar modes', async () => {
  const tabs = [
    { id: 't1', name: 'A Very Long Design Specification Name 2026', persisted: true, dirty: false, active: true },
    { id: 't2', name: 'Secondary Prototype', persisted: true, dirty: true, active: false },
  ]
  const fakeSession = {
    subscribeTabs: () => () => {},
    tabsSnapshot: () => tabs,
    requestWorkspaceTab: async () => true,
    replace: async () => true,
    closeWorkspaceTab: async () => true,
    renameWorkspaceTab: async () => true,
    duplicateWorkspaceTab: async () => true,
    revealWorkspaceTab: async () => true,
  } as unknown as DesktopSession

  for (const sidebar of [false, true]) {
    await act(async () => {
      root.render(<WorkspaceTabs session={fakeSession} activeId="t1" sidebar={sidebar} />)
    })
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')]
    expect(buttons.map(b => b.getAttribute('title'))).toEqual([
      'A Very Long Design Specification Name 2026',
      'Secondary Prototype (有未保存更改)',
    ])
  }
})

test('CSS layout and z-index contracts stay intact across stylesheets', () => {
  const srcDir = path.resolve(import.meta.dirname)
  const styles = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8')
  const modalSystem = fs.readFileSync(path.join(srcDir, 'modal-system.css'), 'utf8')
  const sketchCss = fs.readFileSync(path.join(srcDir, 'sketch-workspace.css'), 'utf8')
  const localHomeCss = fs.readFileSync(path.join(srcDir, 'local-home.css'), 'utf8')

  expect(styles).not.toMatch(/^\s*header\s*\{/m)
  expect(styles).toMatch(/\.app-shell\s*>\s*header,\s*header\.editor-header/)

  const fontZ = modalSystem.match(/\.figma-font-popover\s*\{[^}]*z-index:\s*(\d+)/)
  expect(fontZ).not.toBeNull()
  expect(Number(fontZ![1])).toBeLessThan(1200)

  expect(sketchCss).toContain('.figma-font-popover')
  expect(sketchCss).toContain('.property-color-popover')

  expect(localHomeCss).toMatch(/^\.local-home-sort\s+button\s*\{/m)

  // #4819: component variant card metadata spans the card and clips only at
  // its own right edge; the default 720px variables window fits two mode
  // columns plus the manage column; the command palette reserves bottom room.
  const figmaCss = fs.readFileSync(path.join(srcDir, 'figma-editor-workspace.css'), 'utf8')
  const variablesCss = fs.readFileSync(path.join(srcDir, 'VariablesPanel.css'), 'utf8')
  const commandCss = fs.readFileSync(path.join(srcDir, 'command-search.css'), 'utf8')
  expect(figmaCss).toMatch(/\.component-asset-meta\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0[^}]*text-align:\s*left/s)
  expect(styles).toMatch(/\.component-asset-meta\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0[^}]*text-align:\s*left/s)
  const workspaceAside = Number(/\.variables-workspace \.variables-layout\s*\{[^}]*grid-template-columns:\s*(\d+)px/.exec(variablesCss)?.[1])
  expect(workspaceAside).toBeLessThanOrEqual(168)
  expect(variablesCss).toMatch(/\.variables-panel \.variables-table th, \.variables-panel \.variables-table td\s*\{[^}]*min-width:\s*104px/)
  expect(variablesCss).toMatch(/\.variables-panel \.variables-table td:first-child\s*\{[^}]*min-width:\s*136px/)
  expect(variablesCss).toMatch(/\.variables-panel \.variables-table th:last-child, \.variables-panel \.variables-table td:last-child\s*\{[^}]*min-width:\s*64px/)
  expect(commandCss).toMatch(/\.command-search-dialog\s*\{[^}]*max-height:\s*min\(480px,\s*calc\(100dvh - 12vh - 48px\)\)/)
  expect(commandCss).toMatch(/\.command-search-list\s*\{[^}]*min-height:\s*0[^}]*padding:\s*4px 4px 12px/s)
})
