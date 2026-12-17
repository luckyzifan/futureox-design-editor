// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import type { DesktopBridge } from './desktop'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./persistence', async importOriginal => ({
  ...(await importOriginal<typeof import('./persistence')>()),
  readDesignFile: vi.fn(async () => { throw new Error('FIG 处理超过 480 秒预算；请拆分文件') }),
}))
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

let dom: JSDOM
let mount: HTMLDivElement
let root: Root

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (v: string) => v })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  mount.remove()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('#3661/#3682: a failed delegated FIG import keeps Home and never adopts a blank document tab', async () => {
  const openFileDialog = vi.fn(async () => ({
    status: 'ok' as const,
    kind: 'import' as const,
    displayName: 'large.fig',
    bytes: new Uint8Array([1, 2, 3]),
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      openFileDialog,
      openDocument: async () => ({ status: 'cancelled' as const }),
      openPendingDocument: async () => ({ status: 'cancelled' as const }),
      acceptDocument: async () => ({ status: 'ok' as const }),
      onCommand: () => () => {},
      onCloseRequested: () => () => {},
      setDirty: async () => ({ status: 'ok' as const }),
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
    } as unknown as DesktopBridge,
  })

  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 50; i++) await Promise.resolve()
  })
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).toBeNull()
  const openBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('打开设计文件'))
  expect(openBtn).toBeDefined()
  await act(async () => {
    openBtn!.click()
    for (let i = 0; i < 50; i++) await Promise.resolve()
  })
  expect(openFileDialog).toHaveBeenCalledOnce()
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).toBeNull()
  const alerts = [...document.querySelectorAll('.local-home [role="alert"]')]
  expect(alerts.some(element => element.textContent?.includes('FIG 处理超过 480 秒预算'))).toBe(true)
})
