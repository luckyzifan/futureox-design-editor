// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

const historyMock = vi.hoisted(() => ({ api: null as any }))
const pixelMock = vi.hoisted(() => ({ render: vi.fn() }))
const geometryMock = vi.hoisted(() => ({ calls: 0 }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument; pageId: string }) =>
    <div data-testid="kernel-surface" data-page-id={props.pageId} data-document={props.document.name} />,
}))
vi.mock('./history-pixel-diff', () => ({
  renderHistoryPixelDiff: (...args: unknown[]) => pixelMock.render(...args),
}))
vi.mock('./geometry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./geometry')>()
  return {
    ...actual,
    scene: (...args: Parameters<typeof actual.scene>) => {
      geometryMock.calls += 1
      return actual.scene(...args)
    },
  }
})

import { DocumentHistoryDialog } from './DocumentHistoryDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  geometryMock.calls = 0
  pixelMock.render.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

type EntryFixture = { revision: number; createdAt: number; milestoneTitle?: string }

function pairDocuments() {
  const before = blank('设计')
  before.pages = [
    { id: 'page-one', name: '第一页', background: '#ffffff', children: [] },
    { id: 'page-two', name: '第二页', background: '#ffffff', children: [] },
  ]
  const rect = node('rectangle', 10, 20, 80, 60)
  before.nodes[rect.id] = rect
  before.pages[1].children = [rect.id]
  const after = structuredClone(before)
  after.nodes[rect.id].name = '移动后的矩形'
  return { before, after }
}

function historyFixture(entries: EntryFixture[], documents: { before: DesignDocument; after: DesignDocument }) {
  const api = {
    route: 'local',
    list: vi.fn(async (_id: string, _before?: number, milestonesOnly?: boolean) => ({
      entries: (milestonesOnly ? entries.filter(entry => entry.milestoneTitle) : entries).map(entry => ({ ...entry })),
      hasMore: false,
    })),
    load: vi.fn(async (_id: string, revision: number) => ({
      document: revisedDocument(revision, documents), revision,
    })),
    restore: vi.fn(async () => null),
  }
  historyMock.api = api
  return api
}
function revisedDocument(revision: number, documents: { before: DesignDocument; after: DesignDocument }) {
  return revision >= 2 ? { ...documents.after, name: `设计 r${revision}` } : { ...documents.before, name: `设计 r${revision}` }
}

async function renderDialog() {
  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        documentId="doc-history"
        documentName="设计"
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={() => {}}
      />,
    )
  })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}
function buttonByText(label: string) {
  return [...host!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
}
async function openCompare() {
  await vi.waitFor(() => expect(host!.querySelector('button[aria-label="比较版本 2"]')).not.toBeNull())
  await act(async () => { host!.querySelector<HTMLButtonElement>('button[aria-label="比较版本 2"]')!.click(); await Promise.resolve(); await Promise.resolve() })
  await vi.waitFor(() => expect(host!.textContent).toContain('版本 1 → 2'))
}

test('#4815 side-by-side and overlay preview frames stay relative to the dialog and never force white', async () => {
  const documents = pairDocuments()
  historyFixture([{ revision: 2, createdAt: 2000 }, { revision: 1, createdAt: 1000 }], documents)
  await renderDialog()
  await openCompare()
  await act(async () => { buttonByText('并排对比')!.click() })
  const side = host!.querySelector<HTMLElement>('[data-testid="history-visual-side-by-side"]')!
  expect(side).not.toBeNull()
  expect(side.style.position).toBe('relative')
  const frames = [...side.querySelectorAll<HTMLElement>('div')].filter(element =>
    element.style.borderColor !== '' || element.getAttribute('style')?.includes('--workspace-border'))
  expect(frames.length).toBeGreaterThanOrEqual(2)
  for (const frame of frames) expect(frame.style.position).toBe('relative')
  const dialog = host!.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.innerHTML).not.toContain('#fff')
  expect(dialog.innerHTML).not.toContain('rgb(255, 255, 255)')
  expect(dialog.innerHTML).toContain('var(--workspace-canvas)')

  await act(async () => { buttonByText('叠层对比')!.click() })
  const overlay = host!.querySelector<HTMLElement>('[data-testid="history-visual-overlay"] > div[style*="position"]') as HTMLElement
  expect(overlay.style.position).toBe('relative')
})

test('#4827 visual compare switches across all user pages and caches scene geometry across slider movement', async () => {
  const documents = pairDocuments()
  historyFixture([{ revision: 2, createdAt: 2000 }, { revision: 1, createdAt: 1000 }], documents)
  await renderDialog()
  await openCompare()
  await act(async () => { buttonByText('并排对比')!.click() })
  const surfaces = () => [...host!.querySelectorAll<HTMLElement>('[data-testid="kernel-surface"]')]
  expect(surfaces().map(surface => surface.dataset.pageId)).toEqual(['page-one', 'page-one'])
  const secondPage = buttonByText('第二页')!
  expect(secondPage).toBeDefined()
  await act(async () => { secondPage.click() })
  expect(surfaces().map(surface => surface.dataset.pageId)).toEqual(['page-two', 'page-two'])
  expect(secondPage.getAttribute('aria-pressed')).toBe('true')

  await act(async () => { buttonByText('叠层对比')!.click() })
  const callsBeforeSlider = geometryMock.calls
  const slider = host!.querySelector<HTMLInputElement>('input[type="range"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(slider, '70')
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    slider.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(slider.value).toBe('70')
  expect(geometryMock.calls).toBe(callsBeforeSlider)
})

test('#4827 pixel diff mode renders a bounded heatmap result and reports changed pixels', async () => {
  const documents = pairDocuments()
  historyFixture([{ revision: 2, createdAt: 2000 }, { revision: 1, createdAt: 1000 }], documents)
  pixelMock.render.mockResolvedValue({
    dataUrl: 'data:image/png;base64,AA==', width: 320, height: 180,
    changedPixels: 10, totalPixels: 100, maxDelta: 200,
  })
  await renderDialog()
  await openCompare()
  await act(async () => { buttonByText('像素差异')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('[data-testid="history-pixel-diff-image"]')).not.toBeNull())
  expect(pixelMock.render).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'page-one' }))
  expect(host!.textContent).toContain('共有 10 / 100 个像素不同')
})

test('#4827 milestonesOnly reloads the filtered revision cursor, dropdown and previous-version comparison', async () => {
  const documents = pairDocuments()
  const entries: EntryFixture[] = [
    { revision: 5, createdAt: 5000, milestoneTitle: '发布' },
    { revision: 4, createdAt: 4000 },
    { revision: 3, createdAt: 3000, milestoneTitle: '评审' },
    { revision: 2, createdAt: 2000 },
    { revision: 1, createdAt: 1000, milestoneTitle: '初稿' },
  ]
  const api = historyFixture(entries, documents)
  await renderDialog()
  const checkbox = host!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  await act(async () => { checkbox.click() })
  await vi.waitFor(() => expect(api.list).toHaveBeenCalledWith('doc-history', undefined, true))
  const base = host!.querySelector<HTMLButtonElement>('button[aria-label="比较基线版本 A"]')!
  await act(async () => { base.click() })
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
  expect(options.map(option => option.dataset.value)).toEqual(['5', '3', '1'])
  await act(async () => { base.click() })
  const previous = host!.querySelector<HTMLButtonElement>('button[aria-label="比较版本 5"]')!
  await act(async () => { previous.click(); await Promise.resolve(); await Promise.resolve() })
  await vi.waitFor(() => expect(api.load).toHaveBeenCalledWith('doc-history', 3))
  await vi.waitFor(() => expect(api.load).toHaveBeenCalledWith('doc-history', 5))
})

test('#4815 long diff lists paginate instead of hard-truncating at 500 changes', async () => {
  const before = blank('大量变更')
  const after = structuredClone(before)
  for (let index = 0; index < 450; index++) {
    const layer = node('rectangle', index, 0, 10, 10)
    layer.name = `Layer ${index}`
    before.nodes[layer.id] = layer
    after.nodes[layer.id] = { ...structuredClone(layer), name: `Changed ${index}` }
    before.pages[0].children.push(layer.id)
    after.pages[0].children.push(layer.id)
  }
  const api = {
    route: 'local',
    list: vi.fn(async () => ({ entries: [{ revision: 2, createdAt: 2 }, { revision: 1, createdAt: 1 }], hasMore: false })),
    load: vi.fn(async (_id: string, revision: number) => ({ document: revision === 2 ? after : before, revision })),
    restore: vi.fn(async () => null),
  }
  historyMock.api = api
  await renderDialog()
  await openCompare()
  await vi.waitFor(() => expect(host!.textContent).toContain('450 项变化'))
  expect(host!.querySelectorAll('section[aria-label="版本差异"] li')).toHaveLength(200)
  expect(host!.textContent).toContain('第 1 / 3 页')
  expect(host!.textContent).not.toContain('仅显示前 500')
  await act(async () => { buttonByText('下一页')!.click() })
  expect(host!.querySelectorAll('section[aria-label="版本差异"] li')).toHaveLength(200)
  await act(async () => { buttonByText('下一页')!.click() })
  expect(host!.querySelectorAll('section[aria-label="版本差异"] li')).toHaveLength(50)
  expect(host!.textContent).toContain('第 3 / 3 页')
})
