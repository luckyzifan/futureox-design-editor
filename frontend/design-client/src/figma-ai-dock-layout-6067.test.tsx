// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import { nudgePreference } from './nudge-preference'
import { shortcutPreference } from './shortcut-preference'
import * as startupPreview from './startup-preview'
import { openAgentDock, resetAgentDockForTests } from './design-ai/design-agent-dock'
import { closeCommandSearch } from './command-search-session'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined
let errors: unknown[][]

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  }
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (() => 1) as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = () => {}
  }
  Element.prototype.scrollTo = () => {}
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1440 },
    clientHeight: { configurable: true, get: () => 900 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON() {} } as DOMRect,
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return set.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    if (!String(args[0]).includes('not wrapped in act')) errors.push(args)
  })
  window.localStorage.clear()
  nudgePreference.reset()
  interfacePreference.reset()
  applyInterfaceLayout('figma')
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
  closeCommandSearch()
  resetAgentDockForTests()
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  closeCommandSearch()
  resetAgentDockForTests()
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  editor?.dispose()
  editor = undefined
  nudgePreference.reset()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  document.body.innerHTML = ''
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(text))

async function renderEditor() {
  await act(async () => {
    root!.render(<App />)
    for (let i = 0; i < 60; i += 1) await Promise.resolve()
  })
  const continueButton = button('继续编辑')
  if (continueButton) await act(async () => { continueButton.click() })
  await act(async () => {
    for (let i = 0; i < 60; i += 1) await Promise.resolve()
  })
  expect(editor).toBeDefined()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}

test('1440x900 docked AI assistant gets a >=320px column, stays in the inspector slot and keeps Figma top actions in place', async () => {
  await renderEditor()
  const activeEditor = editor!
  const doc = activeEditor.state.doc
  await act(async () => {
    openAgentDock({ pageId: activeEditor.state.page })
    for (let i = 0; i < 40; i += 1) await Promise.resolve()
  })
  for (let attempt = 0; attempt < 1000 && !document.querySelector('.design-agent-panel'); attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  }
  expect(document.querySelector('.design-agent-panel')).not.toBeNull()
  const shell = document.querySelector<HTMLElement>('.editor-shell')
  expect(shell).not.toBeNull()
  expect(shell?.classList.contains('design-agent-open')).toBe(true)
  const widthValue = shell?.style.getPropertyValue('--workspace-inspector-width') ?? ''
  expect(widthValue).toContain('clamp(320px, 28vw, 400px)')
  expect(Number.parseFloat(/320px/.exec(widthValue)?.[0] ?? '0')).toBeGreaterThanOrEqual(320)

  const inspector = document.querySelector<HTMLElement>('.properties-workspace')
  expect(inspector).not.toBeNull()
  const actions = inspector?.querySelector<HTMLElement>('.figma-properties-actions')
  expect(actions).not.toBeNull()
  expect(actions?.querySelector('.workspace-export')).not.toBeNull()
  expect(actions?.querySelector('.prototype-preview-button')).not.toBeNull()
  expect(document.querySelector('.editor-header .workspace-export')).toBeNull()
  const zoom = document.querySelector<HTMLElement>('[data-testid="figma-docked-zoom"]')
  expect(zoom).not.toBeNull()
  expect(zoom?.closest('.properties-workspace')).toBe(inspector)
  expect(zoom?.closest('.properties-tabs')).not.toBeNull()
  expect(document.querySelector('.editor-header [data-testid="figma-docked-zoom"]')).toBeNull()

  const dock = document.querySelector<HTMLElement>('#design-agent-dock')
  expect(dock?.hidden).toBe(false)
  expect(dock?.classList.contains('design-agent-dock')).toBe(true)
  const composerLeft = dock?.querySelector<HTMLElement>('.nomi-composer-left')
  const composerRight = dock?.querySelector<HTMLElement>('.nomi-composer-right')
  expect(composerLeft).not.toBeNull()
  expect(composerRight).not.toBeNull()
  expect([...composerLeft!.querySelectorAll('button')].some(item => item.textContent?.includes('图像生成'))).toBe(true)
  expect(composerRight?.querySelector('.nomi-send-btn')).not.toBeNull()
  expect(doc.pages.length).toBeGreaterThan(0)

  const styles = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
  expect(styles).toMatch(/\.editor-shell\.design-agent-open\s*\{[^}]*--workspace-inspector-width:\s*clamp\(320px, 28vw, 400px\)/)
  expect(styles).toMatch(/\.editor-shell\.design-agent-open\s+\.properties-workspace\s*\{[^}]*min-width:\s*320px/)
  expect(styles).toMatch(/\.editor-shell\.design-agent-open\s+\.properties-tab-buttons\s*\{\s*display:\s*none;/)
  expect(styles).toMatch(/\.editor-shell\.design-agent-open\s+\.properties-tabs\s*\{\s*display:\s*flex;/)
  const agentCss = readFileSync(new FileURL('./design-ai/design-agent.css', import.meta.url), 'utf8')
  expect(agentCss).toContain('@container design-agent (max-width: 420px)')
  expect(agentCss).toContain('.nomi-composer-right {')
})
