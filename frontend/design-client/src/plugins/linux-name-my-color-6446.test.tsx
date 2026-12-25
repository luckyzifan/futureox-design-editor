// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import * as localStore from '../local-store'
import * as startupPreview from '../startup-preview'
import { shortcutPreference } from '../shortcut-preference'
// @ts-expect-error desktop host module has no TypeScript declarations
import { linuxCommandMenu } from '../../../design-desktop/src/app-menu-template.mjs'

vi.mock('../kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('../kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

const fixtureRoot = resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/sketch/name-my-color/NameMyColor.sketchplugin')
const sketchRoot = join(fixtureRoot, 'Contents', 'Sketch')
const manifestText = readFileSync(join(sketchRoot, 'manifest.json'), 'utf8')
const pluginFiles: Record<string, string> = Object.fromEntries(['manifest.json', 'script.js', 'script-2.js'].map(name => [name, readFileSync(join(sketchRoot, name), 'utf8')]))
const sketchPrototypeMenu = JSON.parse(readFileSync(resolve(process.cwd(), '../design-desktop/src/sketch-prototype-menu.json'), 'utf8'))

let root: Root, mount: HTMLDivElement, errors: unknown[][]
beforeEach(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  Object.assign(globalThis, {
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  window.HTMLElement.prototype.scrollTo = function () {}
  Object.assign(window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} })
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  document.body.replaceChildren()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function buttonsIn(element: ParentNode) {
  return [...element.querySelectorAll<HTMLButtonElement>('button')]
}
async function flush() {
  await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
}
async function settle(check: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  expect(check()).toBe(true)
}

test('#6446 Linux Plugins menu routes Name My Color Name your border! to the original package command', async () => {
  const grant = '22222222-2222-4222-8222-222222222644'
  const plugin = {
    grant,
    id: 'com.example.sketch.088ca5e8-c3ac-4e86-92d1-7be3a479df5e',
    name: 'Name My Color 🎨',
    manifestText,
    manifestPath: 'NameMyColor.sketchplugin/Contents/Sketch/manifest.json',
    sketchFiles: ['script.js', 'script-2.js'],
  }
  const groups = linuxCommandMenu({
    interfaceMode: 'sketch', interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty', shortcutProfile: 'sketch-like',
    sketchView: {
      prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
      grid: false, layout: false, minimap: false, comments: false, resolved: false,
      commandBar: 'Mod+K', renameFormat: false, pixelFitting: false,
    },
    figmaView: { pixelGrid: false, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false },
    figmaPropertyLabels: false, figmaReview: { comments: true, annotations: true }, guidesLocked: false,
    editHistory: { canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' },
    sketchLibrarySwap: 'none', sketchPrototypeMenu, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: false, sketchPathAction: 'close',
    sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    enabled: undefined, appearance: 'system', localPlugins: [plugin],
  }) as Array<Array<{ command: string; group: string; label: string; shortcut: string; disabled: boolean }>>
  const pluginRows = groups.flat().filter(row => row.command.startsWith(`plugin-launch:${grant}|`))
  expect(pluginRows.map(row => [row.label, row.command])).toEqual([
    ['Name your fill!', `plugin-launch:${grant}|name-fill`],
    ['Name your border!', `plugin-launch:${grant}|name-border`],
  ])

  const host = {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    linuxMenuModel: async () => ({ status: 'ok', mode: 'sketch', locale: 'zh-CN', groups }),
    plugins: {
      list: async () => ({ status: 'ok', plugins: [plugin] }),
      read: async ({ paths }: { paths: string[] }) => ({
        status: 'ok', files: Object.fromEntries(paths.map(path => [path, pluginFiles[path] ?? ''])),
      }),
      storage: {
        begin: async () => ({ status: 'ok', token: 'lease' }),
        call: async (request: { operation?: { kind?: string } }) => ({ status: 'ok', value: request.operation?.kind === 'keys' ? [] : null }),
        end: async () => ({ status: 'ok' }),
      },
      openUi: async () => ({ status: 'ok' }),
      closeUi: async () => ({ status: 'ok' }),
      postUi: async () => ({ status: 'ok' }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onChanged: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  const { default: App } = await import('../App')
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  await flush()
  expect(document.querySelector('[data-testid="app-menu-bar"]')).not.toBeNull()

  const trigger = buttonsIn(document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!)
    .find(button => button.textContent === '插件')!
  expect(trigger).toBeTruthy()
  await act(async () => { trigger.click(); await flush() })
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  const borderItem = buttonsIn(dropdown).find(button => button.textContent?.includes('Name your border!'))!
  expect(borderItem).toBeTruthy()
  await act(async () => { borderItem.click(); await flush() })

  await settle(() => document.querySelector('.plugin-panel [role="status"]')?.textContent === 'No layers are selected.')
  // Border's original script ends its empty-selection branch here; fill would
  // also emit "Color Named 🎨", so the menu routed the border identifier.
  expect(document.querySelector('.plugin-panel')?.textContent).not.toContain('Color Named')
  expect(document.querySelector('.plugin-panel [role="alert"]')?.textContent ?? '').toBe('')
}, 15000)
