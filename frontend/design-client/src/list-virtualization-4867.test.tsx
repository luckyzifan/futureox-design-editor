// @vitest-environment jsdom
// Issue #4867 focused regressions: LocalHome, SketchAssetBrowser, and
// AllAssetsExport virtualized windows plus computed-column keyboard navigation.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { Editor } from './engine'
import { LocalHome } from './LocalHome'
import { blank, node } from './model'
import { SketchAssetBrowser } from './SketchAssetBrowser'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mount: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  vi.restoreAllMocks()
})

test('LocalHome virtualizes a large recent list and scrolls to a different bounded window', async () => {
  const entries = Array.from({ length: 400 }, (_, index) => ({
    id: `entry-${index}`,
    name: `Design ${String(index).padStart(3, '0')}`,
    revision: 1,
    updatedAt: 10_000 - index,
    deleted: false,
  }))
  const source = {
    kind: 'web-local' as const,
    list: vi.fn(async () => entries),
    open: vi.fn(async () => true),
  }
  await act(async () => {
    root.render(
      <LocalHome
        source={source}
        ready
        currentName="Design 000"
        onResume={() => {}}
        onNew={async () => true}
        onOpenFile={async () => 'pending'}
        onSettings={() => {}}
      />,
    )
    await Promise.resolve()
  })
  const names = () => [...document.querySelectorAll('.local-home-entry strong')].map(item => item.textContent)
  expect(names().length).toBeGreaterThan(0)
  expect(names().length).toBeLessThanOrEqual(60)
  const firstWindow = names()
  const files = document.querySelector<HTMLElement>('.local-home-files')!
  await act(async () => {
    files.scrollTop = 9000
    files.dispatchEvent(new Event('scroll', { bubbles: true }))
    await Promise.resolve()
  })
  const secondWindow = names()
  expect(secondWindow.length).toBeGreaterThan(0)
  expect(secondWindow.length).toBeLessThanOrEqual(60)
  expect(secondWindow).not.toEqual(firstWindow)
  expect(secondWindow.some(name => !firstWindow.includes(name))).toBe(true)
})

test('SketchAssetBrowser virtualizes large lists and moves keyboard selection by computed columns without card getBoundingClientRect scans', async () => {
  const items = Array.from({ length: 200 }, (_, index) => ({
    id: `asset-${index}`,
    name: `Asset ${String(index).padStart(3, '0')}`,
  }))
  const doc = blank('Asset list')
  await act(async () => {
    root.render(
      <SketchAssetBrowser
        doc={doc}
        items={items}
        category="symbols"
        id="asset-browser-4867"
        title="Symbols"
        icon={<span />}
        needle=""
        empty="Empty"
        en
        actions={() => null}
        insert={() => {}}
        returnToCanvas={() => {}}
      />,
    )
  })
  const cards = () => [...document.querySelectorAll<HTMLButtonElement>('.asset-select')]
  expect(cards().length).toBeGreaterThan(0)
  expect(cards().length).toBeLessThanOrEqual(80)
  const first = cards()[0]
  first.focus()
  expect(document.activeElement).toBe(first)
  const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  const rectCalls = rectSpy.mock.calls as unknown as Array<[HTMLElement]>
  expect(rectCalls.some(([target]) => target.classList?.contains('asset-select'))).toBe(false)
  expect(document.activeElement).toBe(cards().find(card => card.textContent?.includes('Asset 003')))
  const list = document.querySelector<HTMLElement>('.sketch-asset-list')!
  await act(async () => {
    list.scrollTop = 9000
    list.dispatchEvent(new Event('scroll', { bubbles: true }))
    await Promise.resolve()
  })
  expect(cards().length).toBeGreaterThan(0)
  expect(cards().length).toBeLessThanOrEqual(80)
})

test('AllAssetsExport virtualizes a large preset list and scrolls within the list viewport', async () => {
  const doc = blank('Asset export list')
  doc.schemaVersion = 10
  const children: string[] = []
  for (let index = 0; index < 120; index++) {
    const layer = node('rectangle', 0, index * 10, 20, 20)
    layer.name = `Layer ${String(index).padStart(3, '0')}`
    layer.exportSettings = [{ id: `export-${index}`, format: 'eps' as never, scale: 1, suffix: '' }]
    doc.nodes[layer.id] = layer
    children.push(layer.id)
  }
  doc.pages[0].children = children
  const editor = new Editor(doc)
  editors.push(editor)
  await act(async () => {
    root.render(<AllAssetsExport editor={editor} encode={async () => ({ bytes: new Uint8Array(), width: 1, height: 1 })} />)
  })
  const tasks = () => [...document.querySelectorAll<HTMLElement>('.all-assets-task')]
  expect(tasks().length).toBeGreaterThan(0)
  expect(tasks().length).toBeLessThanOrEqual(60)
  const firstWindow = tasks().map(task => task.textContent)
  const list = document.querySelector<HTMLElement>('.all-assets-list')!
  await act(async () => {
    list.scrollTop = 3000
    list.dispatchEvent(new Event('scroll', { bubbles: true }))
    await Promise.resolve()
  })
  const secondWindow = tasks().map(task => task.textContent)
  expect(secondWindow.length).toBeGreaterThan(0)
  expect(secondWindow.length).toBeLessThanOrEqual(60)
  expect(secondWindow).not.toEqual(firstWindow)
})
