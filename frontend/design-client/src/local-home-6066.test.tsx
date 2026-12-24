// @vitest-environment jsdom
// Issue #6066: pure-local LocalHome project browser alignment.
// Mounted jsdom DOM/CSS/UI contracts at 1440x900 and 900x700. No Electron,
// GPU, cloud, collaboration or physical pixel claim is made here.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LocalHome, HOME_ENTRY_DRAG_TYPE, requestHomeRename } from './LocalHome'
import type { HomeEntry, HomeSource } from './local-home-source'
import { interfacePreference } from './interface-preference'
import { localHomeMetaStore } from './local-home-meta'
import { deleteHomeFolder, parseHomeOrganization, toggleHomePin } from './home-organization'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const stylesheet = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8')
const localHomeStylesheet = readFileSync(resolve(process.cwd(), 'src/local-home.css'), 'utf8')
const globalButtonBlock = stylesheet.match(/(?:^|\n)button\s*\{[^}]*justify-content:\s*center[^}]*\}/)
const THUMB = 'data:image/png;base64,iVBORw0KGgo='

let root: Root | undefined
let host: HTMLDivElement | undefined
let injectedStyle: HTMLStyleElement | undefined
const originalWidth = window.innerWidth
const originalHeight = window.innerHeight

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`)
  return value
}

function installStyles() {
  expect(globalButtonBlock?.[0]).toContain('justify-content: center')
  injectedStyle = document.createElement('style')
  injectedStyle.textContent = `${globalButtonBlock?.[0] ?? ''}\n${localHomeStylesheet}`
  document.head.append(injectedStyle)
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

const entries: HomeEntry[] = [
  { id: 'a', name: 'Alpha', revision: 1, updatedAt: 3000, deleted: false, thumbnail: THUMB },
  { id: 'b', name: 'Beta', revision: 3, updatedAt: 2000, deleted: false },
  { id: 'c', name: 'Trashed', revision: 2, updatedAt: 1000, deleted: true },
]

function makeSource(overrides: Partial<HomeSource> = {}): HomeSource {
  return {
    kind: 'web-local',
    list: vi.fn(async () => entries),
    open: vi.fn(async () => true),
    ops: { trash: vi.fn(async () => true), restore: vi.fn(async () => true) },
    ...overrides,
  }
}

function storeOrganization(value: unknown) {
  localStorage.setItem('futureox.home.organization.v1', JSON.stringify(value))
}

function readOrganization() {
  return parseHomeOrganization(JSON.parse(localStorage.getItem('futureox.home.organization.v1') ?? 'null'))
}

async function renderHome(options: {
  source?: HomeSource
  onNew?: (folderId?: string | null) => Promise<boolean | string>
  onCreateTemplate?: (id: string) => Promise<boolean>
} = {}) {
  const source = options.source ?? makeSource()
  const onNew = options.onNew ?? vi.fn(async () => true)
  const onCreateTemplate = options.onCreateTemplate
  const onResume = vi.fn()
  await act(async () => {
    root?.render(<LocalHome
      source={source}
      ready
      currentName="Current"
      onResume={onResume}
      onNew={onNew}
      onCreateTemplate={onCreateTemplate}
      onOpenFile={async () => 'pending'}
      onSettings={() => {}}
    />)
    await Promise.resolve()
  })
  await flush()
  return { source, onNew, onResume }
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function dragData() {
  const data = new Map<string, string>()
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    types: [] as string[],
    files: [] as File[],
    setData(type: string, value: string) {
      data.set(type, value)
      if (!this.types.includes(type)) this.types.push(type)
    },
    getData(type: string) {
      return data.get(type) ?? ''
    },
  }
}

function fireDrag(target: Element, type: string, data: ReturnType<typeof dragData>) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: data })
  target.dispatchEvent(event)
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  localHomeMetaStore.reset()
  setViewport(1440, 900)
  installStyles()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  const currentRoot = root
  root = undefined
  if (currentRoot) await act(async () => { await currentRoot.unmount() })
  host?.remove()
  host = undefined
  injectedStyle?.remove()
  injectedStyle = undefined
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  localHomeMetaStore.reset()
  setViewport(originalWidth, originalHeight)
  vi.restoreAllMocks()
})

test.each([['1440x900', 1440, 900], ['900x700', 900, 700]])('#6066.%s mounted sidebar and folder rows are left-aligned with computed styles', async (_label, width, height) => {
  setViewport(width, height)
  storeOrganization({
    folders: [{ id: 'f1', name: 'Design System Q4' }],
    membership: { a: 'f1', b: 'f1' },
    starred: [],
  })
  await renderHome()
  const home = must(document.querySelector<HTMLElement>('.local-home'), 'local-home')
  expect(getComputedStyle(home).display).toBe('grid')
  expect(getComputedStyle(home).gridTemplateColumns).toContain('220px')

  const sidebarButtons = [...document.querySelectorAll<HTMLButtonElement>('.local-home-sidebar button')]
  expect(sidebarButtons.length).toBeGreaterThanOrEqual(8)
  for (const button of sidebarButtons) {
    const style = getComputedStyle(button)
    expect(style.justifyContent).toBe('flex-start')
    expect(style.alignItems).toBe('center')
    expect(style.textAlign).toBe('left')
  }

  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-section="projects"]'), 'projects nav').click() })
  await flush()
  const row = must(document.querySelector<HTMLElement>('.local-home-folder[data-folder-id="f1"]'), 'folder row')
  const folderButton = must(row.querySelector<HTMLButtonElement>(':scope > button:first-child'), 'folder open button')
  const style = getComputedStyle(folderButton)
  expect(style.justifyContent).toBe('flex-start')
  expect(style.alignItems).toBe('center')
  expect(parseFloat(style.minWidth)).toBe(0)
  expect(style.textAlign).toBe('left')
  expect(getComputedStyle(must(document.querySelector<HTMLElement>('.local-home-content'), 'local-home content')).padding).toBe('32px')
  expect(row.querySelector('.local-home-folder-meta strong')?.textContent).toBe('Design System Q4')
  expect(row.querySelector('.local-home-folder-meta small')?.textContent).toBe('2 个设计')
  const preview = must(row.querySelector<HTMLElement>('[data-testid="home-folder-preview"]'), 'folder preview')
  expect(preview.querySelectorAll('.local-home-folder-thumb')).toHaveLength(2)
  expect(preview.querySelector('img')?.getAttribute('src')).toBe(THUMB)
  expect(preview.querySelector('svg')).not.toBeNull()
})

test('#6066 recent uses Clock, drafts uses a distinct icon, and identity shows the local user without admin', async () => {
  await renderHome()
  const recent = must(document.querySelector<HTMLButtonElement>('[data-home-section="recent"]'), 'recent nav')
  const drafts = must(document.querySelector<HTMLButtonElement>('[data-home-section="drafts"]'), 'drafts nav')
  const recentIcon = must(recent.querySelector('svg'), 'recent icon')
  const draftsIcon = must(drafts.querySelector('svg'), 'drafts icon')
  expect(recentIcon.getAttribute('class')).toContain('lucide-clock')
  expect(draftsIcon.getAttribute('class')).not.toContain('lucide-clock')
  expect(recentIcon.outerHTML).not.toBe(draftsIcon.outerHTML)

  const identity = must(document.querySelector<HTMLElement>('.local-home-identity'), 'identity')
  expect(identity.textContent).toContain('本机用户')
  expect(identity.textContent).toContain('本机工作空间')
  expect(identity.querySelector('span')?.textContent).toBe('本')
  expect(document.querySelector('.local-home-sidebar')?.textContent).not.toContain('admin')

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  const englishIdentity = must(document.querySelector<HTMLElement>('.local-home-identity'), 'english identity')
  expect(englishIdentity.textContent).toContain('Local user')
  expect(englishIdentity.textContent).toContain('Local workspace')
  expect(englishIdentity.querySelector('span')?.textContent).toBe('L')
  expect(document.querySelector('.local-home-sidebar')?.textContent).not.toContain('admin')
})

test('#6066 project root restores search, folder counts and thumbnail previews', async () => {
  storeOrganization({
    folders: [{ id: 'f1', name: 'Design System Q4' }, { id: 'f2', name: 'Marketing' }],
    membership: { a: 'f1', b: 'f2' },
    starred: [],
  })
  await renderHome()
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-section="projects"]'), 'projects nav').click() })
  await flush()
  const search = must(document.querySelector<HTMLInputElement>('[aria-label="搜索最近设计"]'), 'project search')
  expect(search).not.toBeNull()
  expect(document.querySelectorAll('.local-home-folders .local-home-folder')).toHaveLength(2)

  await act(async () => { setInputValue(search, 'Design') })
  expect([...document.querySelectorAll('.local-home-folder-meta strong')].map(node => node.textContent)).toEqual(['Design System Q4'])
  await act(async () => { setInputValue(search, 'Beta') })
  expect([...document.querySelectorAll('.local-home-folder-meta strong')].map(node => node.textContent)).toEqual(['Marketing'])
  await act(async () => { setInputValue(search, 'No such project') })
  expect(document.querySelectorAll('.local-home-folders .local-home-folder')).toHaveLength(0)
  expect(document.querySelector('.local-home-folders .local-home-empty')?.textContent).toBe('没有匹配的设计。')
  await act(async () => { setInputValue(search, '') })
  expect(document.querySelectorAll('.local-home-folders .local-home-folder')).toHaveLength(2)
  const counts = [...document.querySelectorAll('.local-home-folder-meta small')].map(node => node.textContent)
  expect(counts).toEqual(['1 个设计', '1 个设计'])
})

test('#6066 single click selects a card, double click opens it, and dragging archives to a folder and trash', async () => {
  storeOrganization({
    folders: [{ id: 'f1', name: 'Client' }],
    membership: {},
    starred: [],
  })
  const source = makeSource()
  const { onResume } = await renderHome({ source })
  const card = must(document.querySelector<HTMLButtonElement>('.local-home-file'), 'Alpha card')
  expect(card.textContent).toContain('Alpha')
  expect(card.getAttribute('draggable')).toBe('true')

  await act(async () => { card.click() })
  expect(source.open).not.toHaveBeenCalled()
  expect(document.querySelector<HTMLElement>('.local-home-batch')?.textContent).toContain('已选 1')
  expect(must(document.querySelector<HTMLInputElement>('[aria-label="选择 Alpha"]'), 'Alpha checkbox').checked).toBe(true)

  await act(async () => { card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
  await flush()
  expect(source.open).toHaveBeenCalledExactlyOnceWith('a')
  expect(onResume).toHaveBeenCalledOnce()

  const data = dragData()
  await act(async () => { fireDrag(card, 'dragstart', data); await Promise.resolve() })
  expect(data.getData(HOME_ENTRY_DRAG_TYPE)).toBe('a')
  const dropTarget = must(document.querySelector<HTMLButtonElement>('[data-home-drop-folder="f1"]'), 'folder drop target')
  await act(async () => { fireDrag(dropTarget, 'dragover', data); await Promise.resolve() })
  expect(must(document.querySelector<HTMLButtonElement>('[data-home-drop-folder="f1"]'), 'folder drop target after dragover').getAttribute('data-drop-active')).toBe('true')
  await act(async () => { fireDrag(must(document.querySelector<HTMLButtonElement>('[data-home-drop-folder="f1"]'), 'folder drop target after dragover'), 'drop', data); await Promise.resolve() })
  expect(readOrganization().membership.a).toBe('f1')
  expect(document.querySelector('[role="status"]')?.textContent).toContain('已移入文件夹 · Client')

  const betaCard = must([...document.querySelectorAll<HTMLButtonElement>('.local-home-file')].find(item => item.textContent?.includes('Beta')), 'Beta card')
  const trashData = dragData()
  await act(async () => { fireDrag(betaCard, 'dragstart', trashData); await Promise.resolve() })
  const trashTarget = must(document.querySelector<HTMLButtonElement>('[data-home-drop-target="trash"]'), 'trash drop target')
  await act(async () => { fireDrag(trashTarget, 'drop', trashData); await Promise.resolve() })
  await flush()
  expect(source.ops?.trash).toHaveBeenCalledExactlyOnceWith('b', 3)
})

test('#6066 creating a design inside a project folder assigns the current folderId and pins quick access in the sidebar', async () => {
  storeOrganization({
    folders: [{ id: 'f1', name: 'Client' }],
    membership: {},
    starred: [],
  })
  const onNew = vi.fn(async (_folderId?: string | null) => 'new-doc-id')
  await renderHome({ onNew })
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-section="projects"]'), 'projects nav').click() })
  await flush()
  expect(must(document.querySelector<HTMLButtonElement>('[aria-label="固定项目 · Client"]'), 'pin button').getAttribute('aria-pressed')).toBe('false')
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[aria-label="固定项目 · Client"]'), 'pin button').click() })
  expect(readOrganization().pinnedFolders).toEqual(['f1'])
  const pinned = must(document.querySelector<HTMLButtonElement>('[data-home-pinned-folder="f1"]'), 'pinned sidebar button')
  expect(pinned.textContent).toContain('Client')

  await act(async () => { must(document.querySelector<HTMLButtonElement>('.local-home-folder[data-folder-id="f1"] > button:first-child'), 'folder open button').click() })
  expect(document.querySelector('.local-home-folder-path')?.textContent).toContain('Client')
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-testid="home-new-design"]'), 'new design').click() })
  await flush()
  expect(onNew).toHaveBeenCalledExactlyOnceWith('f1')
  expect(readOrganization().membership['new-doc-id']).toBe('f1')

  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-section="recent"]'), 'recent nav').click() })
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-pinned-folder="f1"]'), 'pinned sidebar button').click() })
  expect(document.querySelector('.local-home-folder-path')?.textContent).toContain('Client')
})

test('#6066 template cards render distinct document-derived previews instead of one placeholder icon', async () => {
  await renderHome({ onCreateTemplate: vi.fn(async () => true) })
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-section="templates"]'), 'templates nav').click() })
  await flush()
  const cards = [...document.querySelectorAll<HTMLButtonElement>('[data-home-template]')]
  expect(cards.length).toBeGreaterThanOrEqual(9)
  const previews = cards.map(card => must(card.querySelector<SVGSVGElement>('.local-home-template-preview'), `preview for ${card.dataset.homeTemplate}`))
  for (const preview of previews) {
    expect(preview.getAttribute('viewBox')).toBeTruthy()
    expect(Number(preview.getAttribute('data-preview-shapes'))).toBeGreaterThan(0)
    expect(preview.querySelectorAll('rect, text').length).toBeGreaterThan(0)
  }
  expect(new Set(previews.map(preview => preview.getAttribute('data-template-preview'))).size).toBe(previews.length)
  expect(new Set(previews.map(preview => preview.getAttribute('viewBox'))).size).toBeGreaterThan(3)
  const ios = must(document.querySelector<SVGSVGElement>('.local-home-template-preview[data-template-preview="ios"]'), 'ios preview')
  const macos = must(document.querySelector<SVGSVGElement>('.local-home-template-preview[data-template-preview="macos"]'), 'macos preview')
  const icons = must(document.querySelector<SVGSVGElement>('.local-home-template-preview[data-template-preview="icon-grid"]'), 'icon grid preview')
  const components = must(document.querySelector<SVGSVGElement>('.local-home-template-preview[data-template-preview="figma-ui-kit-components"]'), 'components preview')
  expect(Number(ios.getAttribute('data-preview-aspect'))).toBeLessThan(1)
  expect(Number(macos.getAttribute('data-preview-aspect'))).toBeGreaterThan(1)
  expect(Number(icons.getAttribute('data-preview-shapes'))).toBeGreaterThanOrEqual(7)
  expect(Number(components.getAttribute('data-preview-shapes'))).toBeGreaterThan(5)
  expect(components.querySelector('text')?.textContent).toContain('UI')
  expect(document.querySelector('.local-home-templates .lucide-layout-template')).toBeNull()
})

test('#6066 pinned folder organization metadata validates corrupted pins and removes them with the folder', () => {
  const parsed = parseHomeOrganization({
    folders: [{ id: 'f1', name: 'Client' }],
    membership: {},
    starred: [],
    pinnedFolders: ['f1', 'missing', 'f1', '../bad'],
  })
  expect(parsed.pinnedFolders).toEqual(['f1'])
  const pinned = toggleHomePin(parsed, 'f1')
  expect(pinned.pinnedFolders).toBeUndefined()
  const again = toggleHomePin(pinned, 'f1')
  expect(again.pinnedFolders).toEqual(['f1'])
  expect(deleteHomeFolder(again, 'f1').pinnedFolders).toBeUndefined()
  expect(toggleHomePin(parsed, 'missing')).toBe(parsed)
})


test('#6042 nested subfolders create under the active folder, persist parentId, and restore breadcrumb traversal', async () => {
  storeOrganization({
    folders: [{ id: 'f1', name: 'Client' }, { id: 'f2', name: 'Website', parentId: 'f1' }, { id: 'bad', name: 'Ignored', parentId: 'missing' }],
    membership: {},
    starred: [],
  })
  const parsed = readOrganization()
  expect(parsed.folders.find(folder => folder.id === 'f2')).toMatchObject({ name: 'Website', parentId: 'f1' })
  expect(parsed.folders.find(folder => folder.id === 'bad')?.parentId).toBeUndefined()
  await renderHome()
  await act(async () => { must(document.querySelector<HTMLButtonElement>('[data-home-section="projects"]'), 'projects nav').click() })
  await flush()
  const nestedRow = must(document.querySelector<HTMLElement>('.local-home-folder[data-folder-id="f2"]'), 'nested row')
  expect(nestedRow.dataset.parentFolderId).toBe('f1')
  await act(async () => { must(document.querySelector<HTMLButtonElement>('.local-home-folder[data-folder-id="f1"] > button:first-child'), 'folder open').click() })
  expect(must(document.querySelector<HTMLElement>('.local-home-folder-path'), 'breadcrumb').textContent).toContain('Client')
  expect(document.querySelector<HTMLElement>('.local-home-folder[data-folder-id="f2"]')).not.toBeNull()
  await act(async () => { must([...document.querySelectorAll<HTMLButtonElement>('.local-home-folder-create button')].find(button => button.textContent === '新建文件夹'), 'new subfolder').click() })
  const input = must(document.querySelector<HTMLInputElement>('.local-home-folder-create input'), 'folder input')
  expect(input.getAttribute('aria-label')).toBe('文件夹名称')
  await act(async () => {
    setInputValue(input, 'Nested')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  const created = readOrganization().folders.find(folder => folder.name === 'Nested')
  expect(created?.parentId).toBe('f1')
  await act(async () => { must(document.querySelector<HTMLButtonElement>('.local-home-folder[data-folder-id="f2"] > button:first-child'), 'child open').click() })
  expect(must(document.querySelector<HTMLElement>('.local-home-folder-path'), 'nested breadcrumb').textContent).toContain('Client / Website')
})

test('#6042 pinning a document persists and keeps it ahead of newer documents', async () => {
  const source = makeSource({
    list: vi.fn(async () => [
      { id: 'a', name: 'Alpha', revision: 1, updatedAt: 1000, createdAt: 1000, deleted: false },
      { id: 'b', name: 'Beta', revision: 2, updatedAt: 5000, createdAt: 5000, deleted: false },
    ]),
    ops: { rename: vi.fn(async () => true), trash: vi.fn(async () => true) },
  })
  await renderHome({ source })
  expect([...document.querySelectorAll('.local-home-file strong')].map(node => node.textContent)).toEqual(['Beta', 'Alpha'])
  const alpha = must([...document.querySelectorAll<HTMLButtonElement>('.local-home-file')].find(card => card.textContent?.includes('Alpha')), 'Alpha card')
  await act(async () => alpha.click())
  await act(async () => { must(document.querySelector<HTMLButtonElement>('.local-home-entry-menu[aria-label="文档操作 · Alpha"]'), 'menu button').click() })
  const pin = must([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '置顶文档'), 'pin menu')
  await act(async () => pin.click())
  expect(readOrganization().pinnedDocuments).toEqual(['a'])
  expect(localHomeMetaStore.getSnapshot().pinned).toEqual(['a'])
  expect([...document.querySelectorAll('.local-home-file strong')].map(node => node.textContent)).toEqual(['Alpha', 'Beta'])
  expect(document.querySelector('[data-testid="home-entry-pinned"]')).not.toBeNull()
})

test('#6042 sorts by creation date separately from last-modified date', async () => {
  const source = makeSource({
    list: vi.fn(async () => [
      { id: 'a', name: 'Alpha', revision: 1, updatedAt: 3000, createdAt: 1000, deleted: false },
      { id: 'b', name: 'Beta', revision: 1, updatedAt: 1000, createdAt: 4000, deleted: false },
    ]),
  })
  await renderHome({ source })
  expect([...document.querySelectorAll('.local-home-file strong')].map(node => node.textContent)).toEqual(['Alpha', 'Beta'])
  await act(async () => { must([...document.querySelectorAll<HTMLButtonElement>('.local-home-sort button')].find(button => button.textContent === '创建日期'), 'created sort').click() })
  expect([...document.querySelectorAll('.local-home-file strong')].map(node => node.textContent)).toEqual(['Beta', 'Alpha'])
  expect(must(document.querySelector<HTMLButtonElement>('[data-home-sort="created"]'), 'created sort button').getAttribute('aria-pressed')).toBe('true')
})

test('#6042 Backspace moves the selected Home document to trash and respects open-document protection', async () => {
  const trash = vi.fn(async () => true)
  const source = makeSource({
    list: vi.fn(async () => [
      { id: 'a', name: 'Alpha', revision: 1, updatedAt: 3000, deleted: false },
      { id: 'b', name: 'Beta', revision: 2, updatedAt: 2000, deleted: false },
    ]),
    openIds: ['b'],
    ops: { trash, rename: vi.fn(async () => true) },
  })
  await renderHome({ source })
  const alpha = must([...document.querySelectorAll<HTMLButtonElement>('.local-home-file')].find(card => card.textContent?.includes('Alpha')), 'Alpha card')
  await act(async () => alpha.click())
  await act(async () => { must(document.querySelector<HTMLElement>('.local-home'), 'home').dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })) })
  await flush()
  expect(trash).toHaveBeenCalledExactlyOnceWith('a', 1)
  const beta = must([...document.querySelectorAll<HTMLButtonElement>('.local-home-file')].find(card => card.textContent?.includes('Beta')), 'Beta card')
  await act(async () => beta.click())
  await act(async () => { must(document.querySelector<HTMLElement>('.local-home'), 'home').dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })) })
  expect(trash).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="status"]')?.textContent).toContain('当前打开的设计不能移入回收站')
})

test('#6042 File > Rename invokes inline rename for the selected Home document', async () => {
  const rename = vi.fn(async () => true)
  const source = makeSource({
    list: vi.fn(async () => [{ id: 'a', name: 'Alpha', revision: 1, updatedAt: 3000, deleted: false }]),
    ops: { rename },
  })
  await renderHome({ source })
  const alpha = must(document.querySelector<HTMLButtonElement>('.local-home-file'), 'Alpha card')
  await act(async () => alpha.click())
  await act(async () => { requestHomeRename() })
  const input = must(document.querySelector<HTMLInputElement>('input[aria-label="设计名称"]'), 'rename input')
  await act(async () => {
    setInputValue(input, 'Renamed')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await flush()
  expect(rename).toHaveBeenCalledExactlyOnceWith('a', 'Renamed')
})
