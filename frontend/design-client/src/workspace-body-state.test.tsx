// Mounted DOM/state tests only. jsdom does not validate rendered pixel geometry.
// @ts-expect-error jsdom is a test runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useBodyWorkspaceState } from './workspace-body-state'

let dom: { window: { close: () => void } }, root: Root, mount: HTMLElement
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  const win = dom.window as unknown as Record<string, unknown>
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event']) vi.stubGlobal(name, name === 'window' ? dom.window : win[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const render = async (element: ReactNode) => { await act(async () => root.render(element)) }

function Shell({ uiMode, insetWindowControls, colorPicking }: { uiMode: string; insetWindowControls: boolean; colorPicking: boolean }) {
  useBodyWorkspaceState({ uiMode, insetWindowControls, colorPicking })
  return <div className="editor-shell" data-ui-mode={uiMode} data-window-controls={insetWindowControls ? 'inset' : undefined}
    data-color-picking={colorPicking} />
}

const body = () => document.body as HTMLElement

test('body mirrors the shell workspace state for the portaled-backdrop selectors', async () => {
  await render(<Shell uiMode="figma" insetWindowControls colorPicking={false} />)
  // The body:has(...) selectors replaced by body[...] read exactly these.
  expect(body().dataset.uiMode).toBe('figma')
  expect(body().dataset.windowControls).toBe('inset')
  expect(body().dataset.colorPicking).toBe('false')
  await render(<Shell uiMode="sketch" insetWindowControls colorPicking />)
  expect(body().dataset.uiMode).toBe('sketch')
  expect(body().dataset.colorPicking).toBe('true')
  await render(<Shell uiMode="sketch" insetWindowControls={false} colorPicking={false} />)
  expect(body().dataset.uiMode).toBe('sketch')
  expect(body().hasAttribute('data-window-controls')).toBe(false)
  expect(body().dataset.colorPicking).toBe('false')
})

test('unmount removes the mirrored body state', async () => {
  await render(<Shell uiMode="figma" insetWindowControls colorPicking={false} />)
  expect(body().dataset.uiMode).toBe('figma')
  await act(async () => root.unmount())
  expect(body().hasAttribute('data-ui-mode')).toBe(false)
  expect(body().hasAttribute('data-window-controls')).toBe(false)
  expect(body().hasAttribute('data-color-picking')).toBe(false)
})

test('the ordinary editor regains body state when the large-document editor exits', async () => {
  function EditorHost({ large }: { large: boolean }) {
    useBodyWorkspaceState({ uiMode: 'figma', insetWindowControls: true, colorPicking: false }, !large)
    return large ? <Shell uiMode="figma" insetWindowControls colorPicking /> : <div className="editor-shell" />
  }
  await render(<EditorHost large={false} />)
  await render(<EditorHost large />)
  expect(body().dataset.colorPicking).toBe('true')
  await render(<EditorHost large={false} />)
  expect(body().dataset.uiMode).toBe('figma')
  expect(body().dataset.windowControls).toBe('inset')
  expect(body().dataset.colorPicking).toBe('false')
})
