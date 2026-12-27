// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { translateProfessional } from './professional-dialog-messages'
import { layerFindTextExcerpt } from './layer-find'
import { VariablesWorkspace } from './VariablesWorkspace'
import { LayerFindPanel } from './LayerFindPanel'
import { ReviewsPanel } from './ReviewsPanel'
import { DevInspector } from './DevInspector'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { PendingEditContext } from './pending-edit-context'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
  document.body.innerHTML = ''
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  interfacePreference.reset()
})

async function mount(element: ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(element); await Promise.resolve() })
  return host
}

const groupButtons = (group: Element) => [...group.querySelectorAll<HTMLButtonElement>('button')]

test('#4721 the floating variables window defaults to 640px with collections and stays compact when empty', async () => {
  const owned = new Editor(blank('Variables'))
  editor = owned
  const host = await mount(<VariablesWorkspace editor={owned} floating onToggleFloating={() => {}} onClose={() => {}} />)
  const workspace = host.querySelector<HTMLElement>('#variables-workspace')!
  expect(workspace.getAttribute('data-floating')).toBe('true')
  expect(workspace.style.height).toBe('340px')
  expect(workspace.style.width).toBe('720px')
  await act(async () => root?.unmount())
  root = undefined
  const withCollection = new Editor(blank('Variables with collection'))
  withCollection.change('collection', draft => {
    draft.designSystem = { collections: { theme: { name: 'Theme', modes: ['Light'], defaultMode: 'Light' } }, variables: {}, activeModes: {}, styles: {}, libraries: {} }
  })
  editor = withCollection
  const withData = await mount(<VariablesWorkspace editor={withCollection} floating onToggleFloating={() => {}} onClose={() => {}} />)
  const sized = withData.querySelector<HTMLElement>('#variables-workspace')!
  expect(sized.style.height).toBe('640px')
  expect(sized.style.width).toBe('720px')
  await act(async () => root?.unmount())
  root = undefined
  const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
  try {
    const small = await mount(<VariablesWorkspace editor={withCollection} floating onToggleFloating={() => {}} onClose={() => {}} />)
    const clamped = small.querySelector<HTMLElement>('#variables-workspace')!
    expect(Number.parseFloat(clamped.style.height)).toBeLessThanOrEqual(600 - 16)
    expect(Number.parseFloat(clamped.style.height)).toBeGreaterThan(480)
  } finally {
    if (originalHeight) Object.defineProperty(window, 'innerHeight', originalHeight)
  }
})

test('#4720 find results for same-named text layers show a highlighted copy excerpt', async () => {
  interfacePreference.set({ locale: 'en' })
  const doc = blank('Buy Now variants')
  const first = node('text', 0, 0, 220, 40)
  first.name = 'Text'
  first.text = 'Buy Now Primary CTA'
  const second = node('text', 0, 60, 220, 40)
  second.name = 'Text'
  second.text = 'Buy Now Secondary Link'
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const owned = new Editor(doc)
  editor = owned
  const host = await mount(<LayerFindPanel editor={owned} generation={1} refocus={0} />)
  const input = host.querySelector<HTMLInputElement>('.layer-find input')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Buy Now')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-find-type="text"]')]
  expect(rows).toHaveLength(2)
  const excerpts = rows.map(row => row.querySelector('.layer-find-excerpt'))
  expect(excerpts.every(Boolean)).toBe(true)
  expect(rows.map(row => row.querySelector('mark')!.textContent)).toEqual(['Buy Now', 'Buy Now'])
  const excerptText = rows.map(row => row.querySelector('.layer-find-excerpt')!.textContent)
  expect(excerptText.some(text => text.includes('Primary CTA'))).toBe(true)
  expect(excerptText.some(text => text.includes('Secondary Link'))).toBe(true)
  expect(rows.every(row => row.querySelector('.layer-name')!.textContent === 'Text')).toBe(true)
  // English UI keeps every row free of Chinese chrome.
  expect(rows.map(row => /[\u4e00-\u9fff]/.test(row.textContent))).toEqual([false, false])
})

test('#4720 find toolbar separates mode, scope and filter groups from replace actions and navigation', async () => {
  interfacePreference.set({ locale: 'en' })
  const owned = new Editor(blank('Find layout'))
  editor = owned
  const host = await mount(<LayerFindPanel editor={owned} generation={1} refocus={0} />)
  expect(host.querySelector('.windows-find-bar')).not.toBeNull()
  expect(host.querySelector('.layer-find-toolbar')).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  const groups = [...host.querySelectorAll<HTMLElement>('.layer-find-toolbar [role="group"]')]
  expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['Find mode', 'Search scope', 'Filters and settings'])
  const [modeGroup, scopeGroup, filterGroup] = groups
  expect(groupButtons(modeGroup).map(button => button.textContent)).toEqual(['Find', 'Find & replace'])
  expect(groupButtons(scopeGroup).map(button => button.textContent)).toEqual(['This page', 'All pages'])
  expect(groupButtons(filterGroup).map(button => button.textContent)).toEqual(['Type', 'Settings'])
  expect(groupButtons(scopeGroup).map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
  expect(groupButtons(modeGroup).map(button => button.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
  await act(async () => groupButtons(modeGroup)[1].click())
  const actions = host.querySelector<HTMLElement>('.layer-find-nav[data-find-actions]')!
  expect([...actions.querySelectorAll('button')].map(button => button.getAttribute('data-find-action'))).toEqual(['replace', 'replace-all'])
  expect([...actions.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Replace', 'Replace all'])
  const navigation = host.querySelector<HTMLElement>('.layer-find-nav:not([data-find-actions])')!
  expect([...navigation.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Previous result', 'Next result'])
  expect(navigation.querySelector('[role="status"]')!.textContent).toBe('Type a layer name or text')
  // Replacing stays disabled with no hits; the mode toggle keeps its state.
  expect((actions.querySelector('[data-find-action="replace-all"]') as HTMLButtonElement).disabled).toBe(true)
  expect(groupButtons(modeGroup)[1].getAttribute('aria-pressed')).toBe('true')
  await act(async () => root?.unmount())
  interfacePreference.reset()
  const zh = await mount(<LayerFindPanel editor={owned} generation={1} refocus={0} />)
  await act(async () => zh.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click())
  const zhGroups = [...zh.querySelectorAll<HTMLElement>('.layer-find-toolbar [role="group"]')]
  expect(zhGroups.map(group => group.getAttribute('aria-label'))).toEqual(['查找模式', '查找范围', '筛选与设置'])
  expect(groupButtons(zhGroups[0]).map(button => button.textContent)).toEqual(['查找', '查找替换'])
  expect(groupButtons(zhGroups[1]).map(button => button.textContent)).toEqual(['此页面', '全部页面'])
})

test('#4720 review filters render as three labeled segmented rows with an active pill', async () => {
  interfacePreference.set({ locale: 'en' })
  const doc = blank('Review filters')
  doc.schemaVersion = 10
  const page2 = { id: 'page-2', name: 'Other page', children: [], background: '#ffffff' }
  doc.pages.push(page2)
  doc.reviews = [
    {
      id: 'r-1', pageId: doc.pages[0].id, position: { x: 0, y: 0 }, kind: 'comment', resolved: false,
      messages: [{ id: 'm-1', author: 'Designer A', text: 'Current page note', createdAt: 1 }],
    },
    {
      id: 'r-2', pageId: page2.id, position: { x: 0, y: 0 }, kind: 'annotation', resolved: false,
      messages: [{ id: 'm-2', author: 'PM', text: 'Other page note', createdAt: 2 }],
    },
  ]
  const owned = new Editor(doc)
  editor = owned
  owned.set({ commentSelection: 'r-1' })
  const host = await mount(<ReviewsPanel editor={owned} />)
  const groups = [...host.querySelectorAll<HTMLElement>('[role="group"].review-filter-row')]
  expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['Status filter', 'Kind filter', 'Page scope'])
  const pressed = (group: Element) => groupButtons(group).filter(button => button.getAttribute('aria-pressed') === 'true').map(button => button.textContent)
  expect(groupButtons(groups[0]).map(button => button.textContent)).toEqual(['All', 'Open', 'Resolved'])
  expect(groupButtons(groups[1]).map(button => button.textContent)).toEqual(['All types', 'Comments', 'Annotations'])
  expect(groupButtons(groups[2]).map(button => button.textContent)).toEqual(['Current page', 'All pages'])
  expect(pressed(groups[0])).toEqual(['Open'])
  expect(pressed(groups[1])).toEqual(['All types'])
  expect(pressed(groups[2])).toEqual(['Current page'])
  const checkboxLabel = host.querySelector<HTMLElement>('.review-show-resolved')!
  expect(checkboxLabel.textContent).toBe('Show resolved')
  expect(checkboxLabel.querySelector('input[type="checkbox"]')).not.toBeNull()
  await act(async () => groupButtons(groups[2])[1].click())
  expect(pressed(groups[2])).toEqual(['All pages'])
  expect(host.textContent).toContain('Other page note')
  // The stored author is displayed as saved in the selected thread.
  expect(host.textContent).toContain('Designer A')
  await act(async () => root?.unmount())
  interfacePreference.reset()
  const zh = await mount(<ReviewsPanel editor={owned} />)
  const zhGroups = [...zh.querySelectorAll<HTMLElement>('[role="group"].review-filter-row')]
  expect(zhGroups.map(group => group.getAttribute('aria-label'))).toEqual(['状态筛选', '类型筛选', '页面范围'])
  expect(groupButtons(zhGroups[1]).map(button => button.textContent)).toEqual(['全部类型', '评论', '标注'])
})

test('#4720 the default comment author follows the interface language; saved authors stay as stored', async () => {
  interfacePreference.set({ locale: 'en' })
  const doc = blank('Author locale')
  doc.schemaVersion = 10
  doc.reviews = [
    {
      id: 'r-1', pageId: doc.pages[0].id, position: { x: 0, y: 0 }, kind: 'comment', resolved: false,
      messages: [{ id: 'm-1', author: '本机用户', text: 'Saved earlier', createdAt: 1 }],
    },
  ]
  const owned = new Editor(doc)
  editor = owned
  owned.set({ commentSelection: 'r-1' })
  const host = await mount(<ReviewsPanel editor={owned} />)
  const authorInput = host.querySelector<HTMLInputElement>('input[type="text"][maxlength="200"]')!
  expect(authorInput.value).toBe('Local user')
  expect(/[\u4e00-\u9fff]/.test(authorInput.value)).toBe(false)
  // A previously stored author keeps its stored name in the thread list.
  expect(host.textContent).toContain('本机用户')
  await act(async () => {
    authorInput.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(authorInput, '  ')
    authorInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => authorInput.blur())
  // Clearing the field falls back to the localized default, not a hardcoded one.
  expect(authorInput.value).toBe('Local user')
  await act(async () => root?.unmount())
  // A default persisted by an earlier locale (the field used to save its own
  // default on blur) follows the language; a typed name is kept everywhere.
  localStorage.setItem('futureox-review-author-name', '本机用户')
  const persistedDefault = await mount(<ReviewsPanel editor={owned} />)
  expect(persistedDefault.querySelector<HTMLInputElement>('input[type="text"][maxlength="200"]')!.value).toBe('Local user')
  await act(async () => root?.unmount())
  localStorage.setItem('futureox-review-author-name', 'Ada Lovelace')
  const typed = await mount(<ReviewsPanel editor={owned} />)
  expect(typed.querySelector<HTMLInputElement>('input[type="text"][maxlength="200"]')!.value).toBe('Ada Lovelace')
  await act(async () => root?.unmount())
  interfacePreference.reset()
  const typedZh = await mount(<ReviewsPanel editor={owned} />)
  expect(typedZh.querySelector<HTMLInputElement>('input[type="text"][maxlength="200"]')!.value).toBe('Ada Lovelace')
  await act(async () => root?.unmount())
  interfacePreference.set({ locale: 'en' })
  // A fresh zh-CN profile (no saved author name) seeds the Chinese default.
  localStorage.clear()
  interfacePreference.reset()
  const zh = await mount(<ReviewsPanel editor={owned} />)
  const zhAuthor = zh.querySelector<HTMLInputElement>('input[type="text"][maxlength="200"]')!
  expect(zhAuthor.value).toBe('本机用户')
})

test('#4720 dev-mode annotations created in English are authored as Local user', async () => {
  const doc = blank('Dev annotations')
  const rect = node('rectangle', 0, 0, 80, 60)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const owned = new Editor(doc)
  editor = owned
  const host = await mount(<DevInspector editor={owned} document={owned.state.doc} page={owned.state.page}
    selection={[rect.id]} locale="en" syntax="css" onSyntaxChange={() => {}} />)
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="dev-add-annotation"]')!.click())
  const composer = host.querySelector<HTMLTextAreaElement>('[aria-label="Annotation text"]')!
  await act(async () => {
    composer.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'Check spacing')
    composer.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    composer.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  const stored = owned.state.doc.reviews![0].messages[0]
  expect(stored.author).toBe('Local user')
  expect(/[\u4e00-\u9fff]/.test(stored.author)).toBe(false)
  await act(async () => root?.unmount())
  const zh = await mount(<DevInspector editor={owned} document={owned.state.doc} page={owned.state.page}
    selection={[rect.id]} locale="zh-CN" syntax="css" onSyntaxChange={() => {}} />)
  const zhComposer = zh.querySelector<HTMLTextAreaElement>('[aria-label="标注正文"]')!
  await act(async () => {
    zhComposer.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(zhComposer, '间距核对')
    zhComposer.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    zhComposer.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(owned.state.doc.reviews![1].messages[0].author).toBe('本机用户')
})

test('#4721 a linked selection color keeps its swatch and value, with a compact icon convert action', async () => {
  interfacePreference.set({ locale: 'en' })
  const doc = blank('Linked selection color')
  // One plain leaf layer edits its own colors in Fill/Stroke (#4649); the shared
  // row is shown once several layers share one fill style.
  const first = node('rectangle', 0, 0, 80, 60)
  const second = node('rectangle', 100, 0, 80, 60)
  for (const rect of [first, second]) {
    rect.fills = [paint('#d9d8b8')]
    rect.styleRefs = { fills: 'style-1' }
  }
  const ids = [first.id, second.id]
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = ids
  const owned = new Editor(doc)
  editor = owned
  owned.select(ids)
  const host = await mount(<PendingEditContext.Provider value={owned}><SelectionColorsPanel editor={owned} /></PendingEditContext.Provider>)
  const row = host.querySelector<HTMLElement>('.selection-color-row')
  expect(row).not.toBeNull()
  const swatch = row!.querySelector<HTMLElement>('.linked-color-swatch')
  expect(swatch).not.toBeNull()
  expect(swatch!.style.background).toBeTruthy()
  expect(row!.querySelector('.linked-color')!.textContent).toBe('D9D8B8')
  const convert = row!.querySelector<HTMLButtonElement>('.selection-color-convert')
  expect(convert).not.toBeNull()
  expect(convert!.getAttribute('aria-label')).toBe('Convert to local color')
  expect(convert!.getAttribute('title')).toContain('Convert to local color')
  // Icon-only: the long text button that squeezed the value is gone.
  expect(convert!.textContent!.trim()).toBe('')
  await act(async () => convert!.click())
  for (const id of ids) {
    expect(owned.state.doc.nodes[id].styleRefs).toBeUndefined()
    expect(owned.state.doc.nodes[id].fills[0].color).toBe('#d9d8b8')
  }
  expect(owned.canUndo).toBe(true)
  await act(async () => root?.unmount())
  interfacePreference.reset()
  owned.undo()
  const zh = await mount(<PendingEditContext.Provider value={owned}><SelectionColorsPanel editor={owned} /></PendingEditContext.Provider>)
  const zhConvert = zh.querySelector<HTMLButtonElement>('.selection-color-convert')
  expect(zhConvert).not.toBeNull()
  expect(zhConvert!.getAttribute('aria-label')).toBe('转为本地颜色')
  expect(zhConvert!.textContent!.trim()).toBe('')
  expect(zh.querySelector<HTMLElement>('.linked-color-swatch')).not.toBeNull()
})

test('#4722 the add-variable-mode operation toast is localized through the message table', () => {
  expect(translateProfessional('新增变量模式', 'en')).toBe('Add variable mode')
  expect(/[\u4e00-\u9fff]/.test(translateProfessional('新增变量模式', 'en'))).toBe(false)
  expect(translateProfessional('新增变量模式', 'zh-CN')).toBe('新增变量模式')
})

test('#4720 the excerpt helper windows long copy around the first match', () => {
  expect(layerFindTextExcerpt('Buy Now', 'buy now', false, false)).toEqual([
    { text: 'Buy Now', hit: true },
  ])
  expect(layerFindTextExcerpt('No keyword here', 'missing', false, false)).toBeUndefined()
  const long = `intro padding and then the sentence says ${'filler '.repeat(30)}Buy Now Primary CTA and more filler text after the match ends here`
  const segments = layerFindTextExcerpt(long, 'Buy Now', false, false, 120)!
  const flat = segments.map(segment => segment.text).join('')
  expect(flat.length).toBeLessThanOrEqual(122)
  expect(flat.startsWith('…')).toBe(true)
  expect(flat.endsWith('…')).toBe(true)
  expect(segments.some(segment => segment.hit && segment.text === 'Buy Now')).toBe(true)
})
