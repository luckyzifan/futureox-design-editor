// @vitest-environment jsdom
// Focused CSS/DOM contracts for the Linux Chrome followups:
// #3948/#3958/#3962/#3965/#3967/#3968/#3970 scrollbar stepper arrows,
// #3949 document-level horizontal scrollbar, #3978 narrow ImportNotice,
// and #3981 interface-scale CSS consumption/reset.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import postcss, { type Declaration, type Root as CssRoot, type Rule } from 'postcss'
import { PanelResizeHandle, useAdaptivePanels } from './AdaptivePanels'
import { ImportNotice } from './ImportNotice'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const readCss = (name: string) => postcss.parse(readFileSync(new FileURL(`./${name}`, import.meta.url), 'utf8'))
const stylesRoot = readCss('styles.css')
const polishRoot = readCss('chrome-polish.css')
const figmaRoot = readCss('figma-editor-workspace.css')

const selectorText = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declarations = (rule: Rule) => Object.fromEntries(rule.nodes
  .filter((node): node is Declaration => node.type === 'decl')
  .map(node => [node.prop, node.value]))
const mediaScope = (rule: Rule) => {
  for (let node = rule.parent; node && node.type !== 'root'; node = node.parent)
    if (node.type === 'atrule' && node.name === 'media') return node.params
  return ''
}
function matchingRules(root: CssRoot, predicate: (selector: string) => boolean, media?: string) {
  const found: Rule[] = []
  root.walkRules(rule => {
    const selector = selectorText(rule)
    if (predicate(selector) && (media === undefined || mediaScope(rule) === media)) found.push(rule)
  })
  return found
}

let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  host?.remove()
  host = null
  interfacePreference.reset()
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  vi.restoreAllMocks()
})

test('scrollbar button rules hide native steppers across app surfaces and portals without touching canvas thumbs', () => {
  const buttonRules = matchingRules(polishRoot, selector => selector.includes('::-webkit-scrollbar-button'))
  expect(buttonRules.length).toBeGreaterThan(0)
  const selector = buttonRules.map(rule => selectorText(rule)).join(', ')
  expect(selector).toContain('.app-shell::-webkit-scrollbar-button')
  expect(selector).toContain('.feature-backdrop *::-webkit-scrollbar-button')
  expect(selector).toContain('.modal-backdrop *::-webkit-scrollbar-button')
  // Body-portaled context menus, popovers and dialogs live outside the shell.
  expect(selector).toContain('body > *::-webkit-scrollbar-button')
  expect(selector).toContain('body > * *::-webkit-scrollbar-button')
  for (const rule of buttonRules) {
    expect(declarations(rule)).toMatchObject({ display: 'none', width: '0', height: '0' })
    expect(selectorText(rule)).not.toContain('.canvas-scrollbar-thumb')
  }
  // Existing thin rounded thumb/track styling and the canvas's own scrollbar
  // classes remain intact.
  const thumb = matchingRules(polishRoot, selector => selector.includes('.app-shell *::-webkit-scrollbar-thumb'))
  expect(thumb.length).toBeGreaterThan(0)
  expect(declarations(thumb[0])).toMatchObject({ 'background-clip': 'padding-box', 'border-radius': '99px' })
  const canvasThumb = matchingRules(polishRoot, selector => selector === '.canvas-scrollbar-thumb')
  expect(canvasThumb.length).toBe(1)
  expect(declarations(canvasThumb[0])).toMatchObject({ 'background-clip': 'padding-box', 'border-radius': '99px' })
  expect(declarations(canvasThumb[0])).not.toHaveProperty('display')
})

test('the document root clips stray window overflow while keeping intentional canvas scrollbars', () => {
  const rootRule = matchingRules(stylesRoot, selector => {
    const parts = selector.split(',').map(part => part.trim())
    return parts.includes('html') && parts.includes('body') && parts.includes('#root')
  })
  expect(rootRule.length).toBeGreaterThan(0)
  expect(declarations(rootRule[0])).toMatchObject({ width: '100%', height: '100%', overflow: 'hidden' })
  const shellRules = matchingRules(stylesRoot, selector => selector === '.app-shell')
  expect(shellRules.some(rule => declarations(rule).overflow === 'hidden')).toBe(true)
  // #2993 protection and real canvas scrollbars stay untouched.
  const hiddenAxis = matchingRules(stylesRoot, selector => selector === '.canvas-scrollbar[data-scrollable="false"]')
  expect(hiddenAxis.length).toBe(1)
  expect(declarations(hiddenAxis[0])).toMatchObject({ display: 'none' })
  const canvasScrollbar = matchingRules(stylesRoot, selector => selector === '.canvas-scrollbar')
  expect(canvasScrollbar.length).toBe(1)
  expect(declarations(canvasScrollbar[0])).toMatchObject({ position: 'absolute', 'pointer-events': 'auto' })
})

test('#3978 ImportNotice is constrained to the canvas, clears the Figma tool pill and narrow inspector', async () => {
  const baseRules = matchingRules(stylesRoot, selector => selector === '.import-notice')
  expect(baseRules.length).toBe(1)
  expect(declarations(baseRules[0])).toMatchObject({
    'max-width': 'calc(100% - 24px)',
    'max-height': 'calc(100% - 24px)',
    display: 'flex',
    'flex-direction': 'column',
    overflow: 'hidden',
  })
  const listRule = matchingRules(stylesRoot, selector => selector === '.import-notice ul')[0]
  expect(declarations(listRule)).toMatchObject({ 'min-height': '0', overflow: 'auto' })

  const figmaNotice = matchingRules(figmaRoot, selector => selector === '.editor-shell[data-ui-mode="figma"] .canvas-workspace > .import-notice')[0]
  expect(figmaNotice).toBeTruthy()
  expect(declarations(figmaNotice)['max-height']).toContain('var(--floating-toolbar-status-clearance, 68px)')
  const narrowNotice = matchingRules(figmaRoot,
    selector => selector.includes(':not([data-side-panels-docked])') &&
      selector.includes(':not(.chrome-hide-inspector)') &&
      selector.endsWith('.canvas-workspace > .import-notice'),
    '(max-width: 900px)')
  expect(narrowNotice.length).toBeGreaterThan(0)
  const narrowDecls = declarations(narrowNotice[0])
  expect(narrowDecls['max-width']).toContain('var(--workspace-inspector-width, 241px)')
  expect(narrowDecls.width).toContain('var(--workspace-inspector-width, 241px)')

  // Mounted notice markup stays style-free so the CSS constraints govern it.
  interfacePreference.set({ locale: 'en' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const detail = 'Sketch stale overrides: 2 additional historical override records across 1 instances did not take effect and remain preserved on their parent instances.'
  await act(async () => root!.render(<ImportNotice warnings={[detail]} onClose={() => {}} />))
  const notice = host.querySelector<HTMLElement>('.import-notice')!
  expect(notice).not.toBeNull()
  expect(notice.getAttribute('style')).toBeNull()
  expect(notice.querySelector('details')?.open).toBe(true)
  expect(notice.querySelector('ul')?.textContent).toContain('historical stale override')
})

test('interface scale CSS consumes --workspace-ui-scale, preserves canvas coordinates and resets to identity', async () => {
  const shellRules = matchingRules(stylesRoot, selector => selector === ':root[data-interface-scale] .app-shell.editor-shell')
  expect(shellRules.length).toBe(1)
  const shellDecls = declarations(shellRules[0])
  expect(shellDecls.zoom.replace(/\s+/g, ' ')).toBe('var(--workspace-ui-scale, 1)')
  expect(shellDecls.height.replace(/\s+/g, ' ')).toBe('calc(100dvh / var(--workspace-ui-scale, 1))')

  const canvasRules = matchingRules(stylesRoot, selector =>
    selector === ':root[data-interface-scale] .app-shell.editor-shell .canvas-workspace > .canvas')
  expect(canvasRules.length).toBe(1)
  expect(declarations(canvasRules[0]).zoom.replace(/\s+/g, ' ')).toBe('calc(1 / var(--workspace-ui-scale, 1))')

  const portalRules = matchingRules(stylesRoot, selector =>
    selector.startsWith(':root[data-interface-scale] body > :is(') && selector.includes('.canvas-context-menu'))
  expect(portalRules.length).toBe(1)
  expect(declarations(portalRules[0]).scale.replace(/\s+/g, ' ')).toBe('var(--workspace-ui-scale, 1)')
  expect(declarations(portalRules[0])['transform-origin']).toBe('top left')

  const toolbarRules = matchingRules(figmaRoot, selector =>
    selector.startsWith(':root[data-interface-scale]') &&
    selector.endsWith('.canvas-workspace > .floating-toolbar.figma-workspace-tools'))
  expect(toolbarRules.length).toBeGreaterThanOrEqual(1)
  expect(toolbarRules.every(rule => declarations(rule).left?.includes('%'))).toBe(true)

  function ScaleHarness() {
    useAdaptivePanels()
    return <div className="app-shell editor-shell" data-ui-mode="figma" />
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<ScaleHarness />))
  expect(document.documentElement.hasAttribute('data-interface-scale')).toBe(false)
  expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('')

  await act(async () => interfacePreference.set({ interfaceScale: 1.1 }))
  expect(document.documentElement.getAttribute('data-interface-scale')).toBe('1.1')
  expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('1.1')

  await act(async () => interfacePreference.set({ interfaceScale: 1 }))
  expect(document.documentElement.hasAttribute('data-interface-scale')).toBe(false)
  expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('')

  await act(async () => interfacePreference.set({ interfaceScale: 0.9 }))
  expect(document.documentElement.getAttribute('data-interface-scale')).toBe('0.9')
  await act(async () => { root!.unmount(); root = null })
  expect(document.documentElement.hasAttribute('data-interface-scale')).toBe(false)
  expect(document.documentElement.style.getPropertyValue('--workspace-ui-scale')).toBe('')
})

test('panel resize gestures stay in unscaled preference units while the shell is zoomed', async () => {
  interfacePreference.set({ interfaceScale: 1.1, leftWidth: 240 })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(
    <div className="app-shell editor-shell" style={{ '--workspace-layers-width': '240px' } as React.CSSProperties}>
      <div className="adaptive-layers-shell"><PanelResizeHandle side="left" /></div>
    </div>,
  ))
  const shell = host.querySelector<HTMLElement>('.editor-shell')!
  const panel = host.querySelector<HTMLElement>('.adaptive-layers-shell')!
  const handle = host.querySelector<HTMLElement>('[role="separator"]')!
  const rect = vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ width: 264 } as DOMRect)
  const pointer = async (type: string, x: number) => {
    await act(async () => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, { pointerId: 1, clientX: x, button: 0 })
      handle.dispatchEvent(event)
    })
  }
  await pointer('pointerdown', 264)
  await pointer('pointermove', 275)
  expect(handle.getAttribute('aria-valuenow')).toBe('250')
  rect.mockReturnValue({ width: 275 } as DOMRect)
  await pointer('pointerup', 275)
  expect(interfacePreference.getSnapshot().leftWidth).toBe(250)
  expect(shell.style.getPropertyValue('--workspace-layers-width')).toBe('min(250px, var(--workspace-panel-cap, max(260px, 26vw)))')
})
