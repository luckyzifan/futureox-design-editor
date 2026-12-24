// Mounted DOM/state tests only. jsdom does not validate rendered pixel geometry.
import { installDom } from './test-dom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { InterfaceSettings, PanelResizeHandle, useAdaptivePanels } from './AdaptivePanels'
import { createInterfacePreference, DEFAULT_INTERFACE_PREFERENCES, FIGMA_INSPECTOR_WIDTH, FIGMA_LAYERS_WIDTH, interfacePreference, INTERFACE_PREFERENCE_KEY, interfaceText, LEGACY_SHARED_INSPECTOR_WIDTH, OFFICIAL_INSPECTOR_WIDTHS, panelWidth, SKETCH_INSPECTOR_WIDTH, SKETCH_LAYERS_WIDTH } from './interface-preference'
import { readFileSync } from 'node:fs'
import { hasPendingEdits, registerPendingEdit } from './pending-edits'
let dom: any, root: Root, mount: HTMLElement
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'localStorage'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset(); mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => { await act(async () => root.unmount()); interfacePreference.reset(); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const render = async (element: React.ReactNode) => { await act(async () => root.render(element)) }
const key = async (target: HTMLElement, key: string) => { await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))) }
async function pointer(target: HTMLElement, type: string, x: number) { await act(async () => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.assign(event, { pointerId: 1, clientX: x, button: 0 }); target.dispatchEvent(event) }) }
function Shell() { const panels = useAdaptivePanels(); return <div className="editor-shell" style={panels.style}><button onClick={() => panels.setLeftOpen(value => !value)} aria-expanded={panels.leftOpen}>Layers</button><PanelResizeHandle side="left" /><InterfaceSettings /></div> }
test('keyboard resize bounds, persisted reopen, layout reset and locale labels', async () => {
  await render(<Shell />); const handle = document.querySelector<HTMLElement>('[role=separator]')!
  await key(handle, 'End'); expect(handle.getAttribute('aria-valuenow')).toBe('480')
  await key(handle, 'ArrowRight'); expect(interfacePreference.getSnapshot().leftWidth).toBe(480)
  await key(handle, 'Home'); await key(handle, 'ArrowLeft'); expect(interfacePreference.getSnapshot().leftWidth).toBe(208)
  expect(createInterfacePreference(() => localStorage).getSnapshot().leftWidth).toBe(208)
  await act(async () => { document.querySelector<HTMLButtonElement>('.interface-settings [role="combobox"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="interface-language-menu"] [role="option"][data-value="en"]')!.click() })
  expect(handle.getAttribute('aria-label')).toBe('Resize panel: Layers panel')
  await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Reset panel layout')!.click())
  expect(interfacePreference.getSnapshot().leftWidth).toBe(FIGMA_LAYERS_WIDTH)
  expect(interfacePreference.getSnapshot().leftWidths).toEqual({ figma: FIGMA_LAYERS_WIDTH, sketch: SKETCH_LAYERS_WIDTH })
  expect(interfacePreference.getSnapshot().rightWidth).toBe(FIGMA_INSPECTOR_WIDTH)
  expect(interfacePreference.getSnapshot().inspectorWidths).toEqual(OFFICIAL_INSPECTOR_WIDTHS)
  expect(interfacePreference.getSnapshot().locale).toBe('en')
})
test('the mounted shell uses the independent widths of both layouts', async () => {
  await render(<Shell />)
  const shell = document.querySelector<HTMLElement>('.editor-shell')!
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toContain(`${FIGMA_LAYERS_WIDTH}px`)
  expect(shell.style.getPropertyValue('--workspace-inspector-width')).toContain(`${FIGMA_INSPECTOR_WIDTH}px`)
  await act(async () => interfacePreference.set({ uiMode: 'sketch' }))
  expect(interfacePreference.getSnapshot().leftWidth).toBe(SKETCH_LAYERS_WIDTH)
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toContain(`${SKETCH_LAYERS_WIDTH}px`)
  expect(shell.style.getPropertyValue('--workspace-inspector-width')).toContain(`${SKETCH_INSPECTOR_WIDTH}px`)
  await act(async () => interfacePreference.set({ uiMode: 'figma' }))
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toContain(`${FIGMA_LAYERS_WIDTH}px`)
})
test('drag writes once on release; cancellation restores session width', async () => {
  await render(<Shell />); const handle = document.querySelector<HTMLElement>('[role=separator]')!, shell = document.querySelector<HTMLElement>('.editor-shell')!
  const initial = localStorage.getItem(INTERFACE_PREFERENCE_KEY)
  await pointer(handle, 'pointerdown', 250); await pointer(handle, 'pointermove', 320)
  expect(handle.getAttribute('aria-valuenow')).toBe(String(FIGMA_LAYERS_WIDTH + 70)); expect(localStorage.getItem(INTERFACE_PREFERENCE_KEY)).toBe(initial)
  await pointer(handle, 'pointercancel', 320); expect(interfacePreference.getSnapshot().leftWidth).toBe(FIGMA_LAYERS_WIDTH); expect(shell.style.getPropertyValue('--workspace-layers-width')).toContain(`${FIGMA_LAYERS_WIDTH}px`)
  await pointer(handle, 'pointerdown', 250); await pointer(handle, 'pointermove', 400); await pointer(handle, 'pointerup', 400)
  expect(createInterfacePreference(() => localStorage).getSnapshot().leftWidth).toBe(FIGMA_LAYERS_WIDTH + 150)
})
test('drag keeps React-owned width custom properties and commits the clamped visual width in Figma and Sketch', async () => {
  function ResizableShell() {
    const panels = useAdaptivePanels()
    return <div className="editor-shell" data-ui-mode={panels.preferences.uiMode} style={panels.style}>
      <header className="editor-header sketch-window-toolbar">Tools</header>
      <div className="adaptive-layers-shell"><PanelResizeHandle side="left" /></div>
      <div className="properties-workspace"><PanelResizeHandle side="right" /></div>
    </div>
  }
  let cap = 480
  const trackPanelWidth = (shell: HTMLElement, panel: HTMLElement, property: string, fallback: number) => {
    vi.spyOn(panel, 'getBoundingClientRect').mockImplementation(() => {
      const match = shell.style.getPropertyValue(property).match(/min\(([\d.]+)px/)
      return { width: match ? Math.min(Number(match[1]), cap) : fallback, height: 600 } as DOMRect
    })
  }
  await render(<ResizableShell />)
  const shell = document.querySelector<HTMLElement>('.editor-shell')!
  const leftPanel = document.querySelector<HTMLElement>('.adaptive-layers-shell')!
  const rightPanel = document.querySelector<HTMLElement>('.properties-workspace')!
  const leftHandle = document.querySelector<HTMLElement>('.panel-resize-left')!
  const rightHandle = document.querySelector<HTMLElement>('.panel-resize-right')!
  const sketchHeader = document.querySelector<HTMLElement>('.sketch-window-toolbar')!
  trackPanelWidth(shell, leftPanel, '--workspace-layers-width', FIGMA_LAYERS_WIDTH)
  trackPanelWidth(shell, rightPanel, '--workspace-inspector-width', FIGMA_INSPECTOR_WIDTH)
  await pointer(leftHandle, 'pointerdown', 240); await pointer(leftHandle, 'pointermove', 340); await pointer(leftHandle, 'pointerup', 340)
  expect(interfacePreference.getSnapshot().leftWidth).toBe(340)
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toMatch(/^min\(340px, var\(--workspace-panel-cap, max\(260px, 26vw\)\)\)$/)
  await pointer(rightHandle, 'pointerdown', 500); await pointer(rightHandle, 'pointermove', 441); await pointer(rightHandle, 'pointerup', 441)
  expect(interfacePreference.getSnapshot().rightWidth).toBe(300)
  expect(shell.style.getPropertyValue('--workspace-inspector-width')).toMatch(/^min\(300px, var\(--workspace-panel-cap, max\(260px, 26vw\)\)\)$/)
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }); cap = 300 })
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toMatch(/^min\(230px, /)
  await pointer(leftHandle, 'pointerdown', 230); await pointer(leftHandle, 'pointermove', 340); await pointer(leftHandle, 'pointerup', 340)
  expect(interfacePreference.getSnapshot().leftWidth).toBe(300)
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toMatch(/^min\(300px, var\(--workspace-panel-cap, max\(260px, 26vw\)\)\)$/)
  expect(document.querySelector('.sketch-window-toolbar')).toBe(sketchHeader)
  const sketchCss = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
  expect(sketchCss).toContain('grid-template-columns: var(--workspace-layers-width) minmax(0, 1fr) auto var(--workspace-inspector-width);')
})
test('disabled separator preserves a mounted pending input and its draft', async () => {
  const owner = {}, unregister = registerPendingEdit(owner, { dirty: () => document.querySelector('input')?.value !== 'pending draft', commit: () => false })
  await render(<div><input defaultValue="pending draft" /><PanelResizeHandle side="right" canResize={() => !hasPendingEdits(owner)} /></div>)
  const field = document.querySelector('input')!, handle = document.querySelector<HTMLElement>('[role=separator]')!
  field.value = 'unfinished 12.'; field.focus(); await key(handle, 'End'); await pointer(handle, 'pointerdown', 200); await pointer(handle, 'pointermove', 10); await pointer(handle, 'pointerup', 10)
  expect(field.value).toBe('unfinished 12.'); expect(document.activeElement).toBe(field); expect(interfacePreference.getSnapshot().rightWidth).toBe(FIGMA_INSPECTOR_WIDTH)
  expect(interfacePreference.getSnapshot().inspectorWidths).toEqual(OFFICIAL_INSPECTOR_WIDTHS); expect(hasPendingEdits(owner)).toBe(true); unregister()
})
test('motion toggles apply to the root and restore on unmount; collapse persists on desktop', async () => {
  await render(<Shell />)
  await act(async () => document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  expect(document.documentElement.dataset.reducedMotion).toBe('true')
  await act(async () => document.querySelector('button')!.click())
  expect(createInterfacePreference(() => localStorage).getSnapshot().leftOpen).toBe(false)
  await render(null); expect(document.documentElement.hasAttribute('data-reduced-motion')).toBe(false)
})
test('#5359/#6134 root appearance, scale, motion, language and enhanced contrast survive one of two mounted shells unmounting', async () => {
  interfacePreference.set({ uiMode: 'sketch', sketchAppearance: 'dark', interfaceScale: 1.25, reducedMotion: true, locale: 'en', figmaEnhancedContrast: true })
  await render(<Shell />)
  const secondHost = document.createElement('div'); document.body.append(secondHost)
  const secondRoot = (await import('react-dom/client')).createRoot(secondHost)
  await act(async () => secondRoot.render(<Shell />))
  expect(document.documentElement.getAttribute('data-sketch-appearance')).toBe('dark')
  expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.25')
  expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('1.25')
  expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true')
  expect(document.documentElement.lang).toBe('en')
  expect(document.documentElement.getAttribute('data-enhanced-contrast')).toBe('true')
  await act(async () => secondRoot.unmount())
  secondHost.remove()
  expect(document.documentElement.getAttribute('data-sketch-appearance')).toBe('dark')
  expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.25')
  expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('1.25')
  expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true')
  expect(document.documentElement.lang).toBe('en')
  expect(document.documentElement.getAttribute('data-enhanced-contrast')).toBe('true')
  await render(null)
  expect(document.documentElement.hasAttribute('data-enhanced-contrast')).toBe(false)
})

test('corrupt and out-of-range storage is bounded; denied storage remains usable', () => {
  const malformed = createInterfacePreference(() => ({ getItem: () => '{', setItem() {} })); expect(malformed.getSnapshot()).toEqual(DEFAULT_INTERFACE_PREFERENCES)
  const large = createInterfacePreference(() => ({ getItem: () => JSON.stringify({ leftWidth: 1e9, rightWidth: -1, locale: 'bogus' }), setItem() {} })); expect(large.getSnapshot()).toMatchObject({ leftWidth: 480, rightWidth: 240, locale: 'zh-CN' })
  const denied = createInterfacePreference(() => { throw Error('denied') }); expect(denied.set({ reducedMotion: true })).toBe(false); expect(denied.getSnapshot().reducedMotion).toBe(true)
  expect(denied.reset()).toBe(false); expect(denied.getSnapshot()).toEqual(DEFAULT_INTERFACE_PREFERENCES)
})
test('static CSS contracts cover compact breakpoints and both motion preferences, not pixel layout', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  expect(css).toContain('@media (max-width: 900px)'); expect(css).toContain('@media (max-width: 560px)'); expect(css).toContain('@media (prefers-reduced-motion: reduce)'); expect(css).toContain('html[data-reduced-motion=true]');   expect(css).toContain('animation: panel-enter-left 140ms ease-out'); expect(css).toContain('animation: interface-enter 160ms ease-out')
  expect(css).toContain('@keyframes panel-enter-left { from { transform: translateX(-4px); } to { transform: translateX(0); } }')
  expect(css).not.toContain('panel-enter-left { from { opacity: 0')
  expect(interfaceText.en.documentName).toBe('Document name'); expect(interfaceText['zh-CN'].searchLayers).toBe('搜索图层'); expect(interfaceText.en.collapseChrome).toBe('Collapse interface')
  expect(Object.keys(interfaceText.en)).toEqual(Object.keys(interfaceText['zh-CN']))
})
test('compact resize mode preserves desktop collapse memory and live panel descendants', async () => {
  await render(<Shell />)
  expect(document.querySelector('button')!.getAttribute('aria-expanded')).toBe('true')
  await act(async () => { Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true }); window.dispatchEvent(new Event('resize')) })
  expect(document.querySelector('button')!.getAttribute('aria-expanded')).toBe('false')
  await act(async () => document.querySelector('button')!.click())
  expect(document.querySelector('button')!.getAttribute('aria-expanded')).toBe('true')
  expect(interfacePreference.getSnapshot().leftOpen).toBe(true)
  await act(async () => { Object.defineProperty(window, 'innerWidth', { value: 1500, configurable: true }); window.dispatchEvent(new Event('resize')) })
  expect(document.querySelector('button')!.getAttribute('aria-expanded')).toBe('true')
})
test('unmount during width gesture discards the uncommitted preview', async () => {
  await render(<Shell />); const handle = document.querySelector<HTMLElement>('[role=separator]')!
  await pointer(handle, 'pointerdown', 250); await pointer(handle, 'pointermove', 450)
  await render(null)
  expect(interfacePreference.getSnapshot().leftWidth).toBe(FIGMA_LAYERS_WIDTH)
  expect(createInterfacePreference(() => localStorage).getSnapshot().leftWidth).toBe(FIGMA_LAYERS_WIDTH)
})
test('remember viewport is opt-in, persists via mounted setting and resets with preferences', async () => {
  await render(<InterfaceSettings />)
  const remember = [...document.querySelectorAll('label')].find(label => label.textContent === '重新打开时恢复上次视图')!.querySelector('input')!
  expect(remember.checked).toBe(false)
  await act(async () => remember.click())
  expect(createInterfacePreference(() => localStorage).getSnapshot().rememberViewport).toBe(true)
  await act(async () => interfacePreference.reset())
  expect(remember.checked).toBe(false)
})

test.each([
  { scale: 1, start: 260, delta: -12, released: 248, live: 248, saved: 248 },
  { scale: 1.25, start: 350, delta: 50, released: 375, live: 320, saved: 300 },
])('capped panel drag at scale $scale starts from visible geometry and saves logical width', async ({ scale, start, delta, released, live, saved }) => {
  interfacePreference.set({ leftWidth: 480, interfaceScale: scale })
  await render(<div className="editor-shell"><div className="adaptive-layers-shell"><PanelResizeHandle side="left" /></div></div>)
  const handle = document.querySelector<HTMLElement>('[role=separator]')!, shell = document.querySelector<HTMLElement>('.editor-shell')!
  const measure = vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ width: start } as DOMRect)
  const before = localStorage.getItem(INTERFACE_PREFERENCE_KEY)
  await pointer(handle, 'pointerdown', start); await pointer(handle, 'pointermove', start + delta)
  expect(handle.getAttribute('aria-valuenow')).toBe(String(live))
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toContain(`min(${live}px,`)
  expect(localStorage.getItem(INTERFACE_PREFERENCE_KEY)).toBe(before)
  measure.mockReturnValue({ width: released } as DOMRect)
  await pointer(handle, 'pointerup', start + delta)
  expect(handle.getAttribute('aria-valuenow')).toBe(String(saved))
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toContain(`min(${saved}px,`)
  expect(createInterfacePreference(() => localStorage).getSnapshot().leftWidth).toBe(saved)
})
test('capped panel keyboard resize starts from visible geometry and keeps cancelled preference', async () => {
  interfacePreference.set({ leftWidth: 480 }); await render(<Shell />)
  const handle = document.querySelector<HTMLElement>('[role=separator]')!
  vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ width: 260 } as DOMRect)
  await key(handle, 'ArrowLeft'); expect(interfacePreference.getSnapshot().leftWidth).toBe(252)
  await act(async () => interfacePreference.set({ leftWidth: 480 }))
  await pointer(handle, 'pointerdown', 260); await pointer(handle, 'pointermove', 230); await pointer(handle, 'pointercancel', 230)
  expect(interfacePreference.getSnapshot().leftWidth).toBe(480)
})
test('left resize handle is outside the clipped layers content', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  const shell = css.match(/\.editor-shell \.adaptive-layers-shell \{ overflow: [^}]+\}/)?.[0]
  expect(shell).toContain('overflow: visible')
  expect(shell).toContain('min-width: 0')
  expect(css).toContain('.editor-shell .adaptive-layers-shell > :not(.panel-resize-handle) { min-width: 0; max-width: 100%; overflow: hidden; }')
  expect(css).toContain('.editor-shell .adaptive-layers-shell .layers-panel { width: 100%; height: 100%; min-width: 0; max-width: none; overflow: hidden; }')
  expect(css).toContain('.panel-resize-left { right: -4px; }')
  expect(css).toContain('.editor-shell[data-source-document="true"] .adaptive-layers-shell { flex-direction:column; overflow:visible; background:var(--workspace-panel); }')
  expect(css).toContain('width: var(--workspace-layers-width, 240px)')
  expect(css).toContain('.editor-shell[data-ui-mode="sketch"]:not([data-source-document="true"]) .adaptive-layers-shell { width: var(--workspace-layers-width, 230px); }')
  expect(css).not.toContain('248px')
  expect(css).toContain('.editor-shell:where(:not([data-docked-sketch-compact])) .panel-resize-handle { display: none; }')
  expect(css).toContain('height: calc((100% - 8px) / 2); min-height: 0; overflow: auto;')
})
test('compact simultaneous panels have separate vertical slots without hiding either descendant', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  expect(css).toContain('.editor-shell:where(:not([data-docked-sketch-compact])):not(.chrome-hide-layers):not(.chrome-hide-inspector) .adaptive-layers-shell')
  expect(css).toContain('height: calc((100% - 8px) / 2)')
  expect(css).toContain('.editor-shell:where(:not([data-docked-sketch-compact])):not(.chrome-hide-layers):not(.chrome-hide-inspector) .properties-workspace')
  expect(css).toContain('.editor-shell[data-ui-mode="figma"]:not(.chrome-hide-inspector) .canvas-workspace > .floating-toolbar.figma-workspace-tools')
  expect(css).toContain('z-index: 37;')
})

test('official inspector widths are reachable and each layout keeps its own width', async () => {
  expect(panelWidth(241, 'right')).toBe(241)
  expect(panelWidth(240, 'right')).toBe(240)
  expect(panelWidth(239, 'right')).toBe(240)
  expect(panelWidth(100, 'left')).toBe(208)
  expect(panelWidth(239, 'left')).toBe(239)
  expect(panelWidth(FIGMA_INSPECTOR_WIDTH, 'right')).toBe(FIGMA_INSPECTOR_WIDTH)
  expect(panelWidth(SKETCH_INSPECTOR_WIDTH, 'right')).toBe(SKETCH_INSPECTOR_WIDTH)
  expect(DEFAULT_INTERFACE_PREFERENCES.rightWidth).toBe(241)
  expect(DEFAULT_INTERFACE_PREFERENCES.inspectorWidths).toEqual({ figma: 241, sketch: 262 })
  expect(DEFAULT_INTERFACE_PREFERENCES.leftWidth).toBe(FIGMA_LAYERS_WIDTH)
  const freshSketch = createInterfacePreference(() => ({ getItem: () => JSON.stringify({ uiMode: 'sketch' }), setItem() {} }))
  expect(freshSketch.getSnapshot().rightWidth).toBe(262)
  expect(freshSketch.getSnapshot().inspectorWidths).toEqual(OFFICIAL_INSPECTOR_WIDTHS)
  const legacy = createInterfacePreference(() => ({ getItem: () => JSON.stringify({ uiMode: 'sketch', rightWidth: LEGACY_SHARED_INSPECTOR_WIDTH }), setItem() {} }))
  expect(legacy.getSnapshot().rightWidth).toBe(262)
  expect(legacy.getSnapshot().inspectorWidths).toEqual({ figma: 241, sketch: 262 })
  const custom = createInterfacePreference(() => ({ getItem: () => JSON.stringify({ rightWidth: 320, uiMode: 'figma' }), setItem() {} }))
  expect(custom.getSnapshot().inspectorWidths).toEqual({ figma: 320, sketch: 320 })
  const kept = createInterfacePreference(() => ({ getItem: () => JSON.stringify({ rightWidth: 260, uiMode: 'figma' }), setItem() {} }))
  expect(kept.getSnapshot().rightWidth).toBe(260)
  interfacePreference.set({ rightWidth: 300 })
  expect(interfacePreference.getSnapshot().inspectorWidths.figma).toBe(300)
  interfacePreference.set({ uiMode: 'sketch' })
  expect(interfacePreference.getSnapshot().rightWidth).toBe(262)
  expect(interfacePreference.getSnapshot().inspectorWidths.figma).toBe(300)
  interfacePreference.set({ rightWidth: 241 })
  expect(interfacePreference.getSnapshot().inspectorWidths).toEqual({ figma: 300, sketch: 262 })
  interfacePreference.set({ rightWidth: 280 })
  expect(interfacePreference.getSnapshot().inspectorWidths).toEqual({ figma: 300, sketch: 280 })
  interfacePreference.set({ uiMode: 'figma' })
  expect(interfacePreference.getSnapshot().rightWidth).toBe(300)
  expect(interfacePreference.getSnapshot().leftWidth).toBe(FIGMA_LAYERS_WIDTH)
  await render(<div className="properties-workspace"><PanelResizeHandle side="right" /></div>)
  const handle = document.querySelector<HTMLElement>('[role=separator]')!
  expect(handle.getAttribute('aria-valuemin')).toBe('240')
  await key(handle, 'Home')
  expect(interfacePreference.getSnapshot().rightWidth).toBe(240)
  expect(interfacePreference.getSnapshot().inspectorWidths.figma).toBe(240)
  expect(interfacePreference.getSnapshot().inspectorWidths.sketch).toBe(280)
})
test('right panel resize uses its capped edge in the reversed drag direction', async () => {
  interfacePreference.set({ rightWidth: 480 }); await render(<div className="properties-workspace"><PanelResizeHandle side="right" /></div>)
  const handle = document.querySelector<HTMLElement>('[role=separator]')!
  vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({ width: 312 } as DOMRect)
  await pointer(handle, 'pointerdown', 500); await pointer(handle, 'pointermove', 512); await pointer(handle, 'pointerup', 512)
  expect(interfacePreference.getSnapshot().rightWidth).toBe(300)
})
test('compact open/close/restore matrix preserves both mounted drafts and keyboard focus owners', async () => {
  function Pair() {
    const panels = useAdaptivePanels()
    return <div className={`editor-shell ${panels.leftOpen ? '' : 'chrome-hide-layers'} ${panels.rightOpen ? '' : 'chrome-hide-inspector'}`} style={panels.style}>
      <button id="toggle-left" onClick={() => panels.setLeftOpen(value => !value)}>left</button>
      <button id="toggle-right" onClick={() => panels.setRightOpen(value => !value)}>right</button>
      <div className="adaptive-layers-shell"><input id="left-draft" defaultValue="left 12." /></div>
      <div className="properties-workspace"><input id="right-draft" defaultValue="right 34." /></div>
    </div>
  }
  await render(<Pair />)
  const left = document.getElementById('left-draft') as HTMLInputElement, right = document.getElementById('right-draft') as HTMLInputElement
  const desktop = interfacePreference.getSnapshot()
  for (const viewport of [800, 560]) {
    await act(async () => { Object.defineProperty(window, 'innerWidth', { value: viewport, configurable: true }); window.dispatchEvent(new Event('resize')) })
    const shell = document.querySelector('.editor-shell')!
    if (shell.classList.contains('chrome-hide-layers')) await act(async () => document.getElementById('toggle-left')!.click())
    if (shell.classList.contains('chrome-hide-inspector')) await act(async () => document.getElementById('toggle-right')!.click())
    expect(shell.classList.contains('chrome-hide-layers')).toBe(false); expect(shell.classList.contains('chrome-hide-inspector')).toBe(false)
    left.focus(); expect(document.activeElement).toBe(left); right.focus(); expect(document.activeElement).toBe(right)
    expect(document.getElementById('left-draft')).toBe(left); expect(document.getElementById('right-draft')).toBe(right)
    expect([left.value, right.value]).toEqual(['left 12.', 'right 34.'])
    await act(async () => document.getElementById('toggle-left')!.click()); expect(document.activeElement).toBe(right)
    await act(async () => document.getElementById('toggle-left')!.click()); expect(document.activeElement).toBe(right)
  }
  await act(async () => { Object.defineProperty(window, 'innerWidth', { value: 1500, configurable: true }); window.dispatchEvent(new Event('resize')) })
  expect(interfacePreference.getSnapshot()).toEqual(desktop)
  expect(document.getElementById('left-draft')).toBe(left); expect(document.getElementById('right-draft')).toBe(right)
  // Arithmetic + CSS contract only; jsdom cannot prove visible scrolling/focus.
  for (const availableHeight of [40, 180, 400]) {
    const slot = (availableHeight - 8) / 2
    expect(slot).toBeGreaterThan(0); expect(slot * 2 + 8).toBe(availableHeight)
  }
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  expect(css).toContain('height: calc((100% - 8px) / 2); min-height: 0; overflow: auto;')
  expect(css).toContain('.adaptive-layers-shell > .layers-panel { min-height: 240px; }')
  expect(css).toContain('.properties-workspace > .properties-content { min-height: 160px; flex-shrink: 0; }')
})

test('panel visibility survives layout changes and reload, migrating only the active legacy layout', () => {
  let raw = JSON.stringify({ uiMode: 'sketch', leftOpen: false })
  const storage = () => ({ getItem: () => raw, setItem: (_key: string, value: string) => { raw = value } })
  const first = createInterfacePreference(storage)
  expect(first.getSnapshot().leftOpen).toBe(false)
  first.set({ uiMode: 'figma' })
  expect(first.getSnapshot().leftOpen).toBe(true)
  first.set({ rightOpen: false })
  const reload = createInterfacePreference(storage)
  expect(reload.getSnapshot()).toMatchObject({ leftOpen: true, rightOpen: false })
  reload.set({ uiMode: 'sketch' })
  expect(reload.getSnapshot()).toMatchObject({ leftOpen: false, rightOpen: true })
})
