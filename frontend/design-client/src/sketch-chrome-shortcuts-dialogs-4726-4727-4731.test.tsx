// @vitest-environment jsdom
// Sketch-mode chrome, shortcut and dialog regressions (#4726 #4727 #4731):
// More-Actions menu labels and the local-window icon, Find & Replace Color
// opacity validation, the Document Settings fonts tab, and the official
// Sketch/Figma chords for Convert to Outlines. jsdom DOM/CSS contracts only:
// no Electron window, native menu bar or GPU run is exercised here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ColorPanel } from './ColorPanel'
import { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { FontManagementPanel } from './FontManagementPanel'
import { interfacePreference } from './interface-preference'
import { LocalWindowControl, useLocalWindows } from './LocalWindows'
import { blank, node, paint } from './model'
import { SketchFindColor } from './SketchFindColor'
import { shortcutBindings, shortcutLabel, type ShortcutContext } from './shortcut-profiles'
import { localizedToolCommands, localizedToolLabel } from './tool-registry'
import type { DesktopSession } from './desktop-session'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const css = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

function mount() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return host
}

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  delete (window as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test('#4726a Sketch binds Convert to Outlines to Alt+Cmd+O and leaves Close Path unbound', () => {
  const bindings = shortcutBindings(sketchMac)
  expect(bindings.filter(binding => binding.combo === 'Mod+Alt+O').map(binding => binding.command))
    .toEqual(['outline-stroke'])
  // The old Alt+Cmd+O Close Path chord and the Figma ⇧⌘O outline chord are gone.
  expect(bindings.some(binding => binding.command === 'close-path' && binding.combo)).toBe(false)
  expect(bindings.some(binding => binding.combo === 'Mod+Shift+O')).toBe(false)
  expect(shortcutLabel('outline-stroke', sketchMac)).toBe('⌥⌘O')
  expect(shortcutLabel('close-path', sketchMac)).toBeUndefined()
})

test('#4726a Figma keeps the official split: ⇧⌘O outlines strokes, ⌘Y / ⇧O show outlines', () => {
  const figmaMac = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' } as const satisfies ShortcutContext
  const bindings = shortcutBindings(figmaMac)
  expect(bindings.filter(binding => binding.combo === 'Mod+Shift+O').map(binding => binding.command))
    .toEqual(['outline-stroke'])
  expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command))
    .toEqual(['toggle-outlines'])
  expect(bindings.filter(binding => binding.combo === 'Shift+O').map(binding => binding.command))
    .toEqual(['toggle-outlines'])
  expect(bindings.filter(binding => binding.combo === 'Mod+Alt+O')).toEqual([])
  expect(shortcutLabel('outline-stroke', figmaMac)).toBe('⇧⌘O')
  expect(shortcutLabel('toggle-outlines', figmaMac)).toBe('⌘Y')
})

test('#4726b the hotspot tool reads Hotspot/热点 in both locales while W stays on the tool and I on the interaction', () => {
  expect(localizedToolCommands('en').find(tool => tool.id === 'set-tool-hotspot')?.label).toBe('Hotspot')
  expect(localizedToolCommands('zh-CN').find(tool => tool.id === 'set-tool-hotspot')?.label).toBe('热点')
  expect(localizedToolLabel('hotspot', 'en')).toBe('Hotspot')
  expect(localizedToolLabel('hotspot', 'zh-CN')).toBe('热点')
  const bindings = shortcutBindings(sketchMac)
  expect(bindings.filter(binding => binding.command === 'set-tool-hotspot').map(binding => binding.combo)).toEqual(['W'])
  expect(bindings.filter(binding => binding.command === 'sketch-create-interaction').map(binding => binding.combo)).toEqual(['I'])
})

test('#4731a the sketch More-Actions menu reveals text labels for collapse and local windows', () => {
  const appSource = source('./App.tsx')
  expect(appSource).toContain('className="ui-collapse-toggle-label"')
  const localWindows = source('./LocalWindows.tsx')
  expect(localWindows).toContain('AppWindow')
  expect(localWindows).not.toContain('<Users')
  expect(localWindows).toContain('local-window-control-label')
  expect(localWindows).toContain('localWindowTitle(live.windowCount, locale)')
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.ui-collapse-toggle-label')).toMatchObject({ display: 'none' })
  expect(declarations(rootCss, '.local-window-control-label')).toMatchObject({ display: 'none' })
  expect(declarations(rootCss, '.workspace-actions-menu .ui-collapse-toggle-label')).toMatchObject({ display: 'inline' })
  expect(declarations(rootCss, '.workspace-actions-menu .local-window-control-label')).toMatchObject({ display: 'inline' })
  expect(declarations(rootCss, '.workspace-actions-menu .local-window-control .local-window-count')).toMatchObject({ display: 'none' })
})

test('#4731a the local-window control renders a window icon with the full 本机窗口 label', async () => {
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, live: { observe: async () => ({ status: 'error' as const, message: 'unused' }) } },
  })
  const element = mount()
  const session = {} as unknown as DesktopSession
  function Harness({ editorInstance }: { editorInstance: Editor }) {
    // ready=false keeps the polling effect off; the control renders its idle state.
    const live = useLocalWindows(editorInstance, session, false)
    return <LocalWindowControl editor={editorInstance} session={session} live={live} />
  }
  editor = new Editor(blank('Window control'))
  await render(<Harness editorInstance={editor} />)
  const control = element.querySelector('.local-window-control')!
  expect(control).not.toBeNull()
  // The icon must not suggest multi-user presence any more.
  expect(control.querySelector('svg[class*="users"]')).toBeNull()
  expect(control.querySelector('svg[class*="app-window"]')).not.toBeNull()
  expect(control.querySelector('.local-window-count')?.textContent).toBe('1')
  expect(control.querySelector('.local-window-control-label')?.textContent).toBe('本机窗口：1')
})

test('#4731b the find/replace opacity input explains non-numeric and out-of-range values', async () => {
  const doc = blank('Find color')
  doc.schemaVersion = 38
  const layer = node('rectangle', 0, 0, 20, 20)
  layer.name = 'Swatch'
  layer.fills = [paint('#00aa88')]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  editor = new Editor(doc)
  mount()
  await render(<SketchFindColor editor={editor} doc={editor.state.doc} close={() => {}} />)
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"].sketch-find-color')!
  expect(dialog).not.toBeNull()
  const replace = [...dialog.querySelectorAll('button')].find(button => button.textContent === '替换')!
  const alerts = () => [...dialog.querySelectorAll('[role="alert"]')].map(item => item.textContent ?? '')

  // Negative path: a pasted hex in the percent field stays visible but gains a
  // visible inline reason, aria-invalid and a still-disabled Replace.
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-find-color-trigger"]')!.click())
  const findOpacity = () => dialog.querySelector<HTMLInputElement>('input[aria-label="查找不透明度"], input[aria-label="Find opacity"]')!
  await type(findOpacity(), 'ff3366')
  expect(findOpacity().getAttribute('aria-invalid')).toBe('true')
  expect(alerts().some(text => text.includes('不透明度需为 0 到 100 的数字。'))).toBe(true)
  expect(replace.disabled).toBe(true)

  // Out-of-range values are rejected with the same reason.
  await type(findOpacity(), '50')
  expect(findOpacity().getAttribute('aria-invalid')).toBeNull()
  expect(alerts().some(text => text.includes('不透明度'))).toBe(false)
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!.click())
  const replaceOpacity = () => dialog.querySelector<HTMLInputElement>('input[aria-label="替换为不透明度"]')!
  await type(replaceOpacity(), '200')
  expect(replaceOpacity().getAttribute('aria-invalid')).toBe('true')
  expect(alerts().some(text => text.includes('不透明度需为 0 到 100 的数字。'))).toBe(true)
  expect(replace.disabled).toBe(true)
  await type(replaceOpacity(), '100')
  expect(alerts().some(text => text.includes('不透明度'))).toBe(false)

  // English locale gets the same explicit reason.
  await act(async () => interfacePreference.set({ locale: 'en' }))
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-find-color-trigger"]')!.click())
  await type(findOpacity(), 'ff3366')
  expect(alerts().some(text => text.includes('Opacity must be a number from 0 to 100.'))).toBe(true)
})

test('#4860 Enter applies Sketch find and replace color', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('Find color enter')
  doc.schemaVersion = 38
  const layer = node('rectangle', 0, 0, 20, 20)
  layer.fills = [paint('#00aa88')]
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  editor = new Editor(doc)
  editor.select([layer.id])
  mount()
  const close = vi.fn()
  await render(<SketchFindColor editor={editor} doc={editor.state.doc} close={close} />)
  await act(async () => document.body.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!.click())
  const replaceColor = document.body.querySelector<HTMLInputElement>('input[aria-label="替换为颜色"]')!
  await type(replaceColor, '#0000ff')
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"].sketch-find-color')!
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain('将更改 1 处')
  await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(close).toHaveBeenCalledTimes(1)
  expect(editor.state.doc.nodes[layer.id].fills[0].color).toBe('#0000ff')
})

test('#4727a the Document Settings fonts tab follows the live selection', async () => {
  const doc = blank('Doc settings')
  const text = node('text', 0, 0, 120, 24)
  text.text = 'BoldSyncTest'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  editor.select([text.id])
  mount()
  await render(<ColorPanel editor={editor} onClose={() => {}} exports={new ExportOwner()} initialTab="fonts" />)
  const apply = [...document.querySelectorAll('button')].find(button => button.textContent?.includes('应用所选文字'))!
  expect(apply).not.toBeNull()
  expect(apply.textContent).toContain('应用所选文字（1）')
  expect(apply.disabled).toBe(false)
  await act(async () => interfacePreference.set({ locale: 'en' }))
  expect(apply.textContent).toContain('Apply to selected text (1)')
  expect(apply.disabled).toBe(false)
})

test('#4727b the font management panel stacks vertically and groups the picker buttons', async () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.font-management-panel')).toMatchObject({
    display: 'flex', 'flex-direction': 'column', gap: '8px',
  })
  expect(declarations(rootCss, '.font-management-panel .font-management-picker-row')).toMatchObject({
    display: 'flex', 'flex-wrap': 'wrap', gap: '8px',
  })
  expect(declarations(rootCss, '.font-management-panel .font-management-picker-row > p')).toMatchObject({ 'flex-basis': '100%' })
  expect(source('./FontManagementPanel.tsx')).toContain('font-management-picker-row')

  const doc = blank('Panel layout')
  const text = node('text', 0, 0, 120, 24)
  text.text = 'Layout'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  editor.select([text.id])
  const element = mount()
  await render(<div className="remote-modal color-modal"><FontManagementPanel editor={editor} /></div>)
  // The panel is a direct child of the modal and the local-font picker renders
  // inside one grouped row instead of running into the apply button hint.
  const panel = element.querySelector('.font-management-panel')!
  expect(panel).not.toBeNull()
  expect(panel.querySelector('.font-management-picker-row')).not.toBeNull()
  // jsdom does not apply the stylesheet cascade here, so the column layout
  // itself is pinned by the declarations() contracts above, not computed style.
})

test('#4727c the focused dialog shell paints no default focus outline', () => {
  const modalCss = css('./modal-system.css')
  expect(declarations(modalCss, ".remote-modal[tabindex='-1']:focus")).toMatchObject({ outline: 'none' })
})
