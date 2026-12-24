// @vitest-environment jsdom
// Regression contracts for the Linux zh-CN Sketch data / inspector label batch
// (#3319 #3362 #3363 #3364 #3365 #3367). The layout assertions pin the DOM
// structure and CSS cascade only; they do not measure pixels or replace a
// Linux Electron GUI run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { SketchFramePicker } from './PrototypeSketchFramePicker'
import { listSketchDatasets } from './sketch-data'
import { SketchDataDialog } from './SketchDataDialog'
import { sketchPreviewFrames } from './sketch-prototype-actions'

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

/** Reads the labels of an in-app AppSelect listbox (#3434) and closes it again. */
async function comboboxOptions(dialog: HTMLElement, label: string) {
  const trigger = dialog.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  expect(trigger).not.toBeNull()
  await act(async () => { trigger!.click() })
  const listbox = dialog.querySelector<HTMLElement>('[role="listbox"]')
  expect(listbox).not.toBeNull()
  const labels = [...listbox!.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.textContent)
  await act(async () => { trigger!.click() })
  return labels
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

test('#3319 a fixed summary basis keeps every version row on one action line', () => {
  const modal = css('./modal-system.css')
  expect(declarations(modal, '.local-file-row.history-version-entry')).toMatchObject({ 'flex-wrap': 'wrap', gap: '6px' })
  expect(declarations(modal, '.history-version-entry .history-version-main'))
    .toMatchObject({ flex: '1 1 180px', 'min-width': '180px' })
  expect(source('./modal-system.css')).not.toContain('.history-version-entry .history-version-main { flex: 1 1 auto')
})

test('#3319 rendered history rows keep the restore action beside the other row buttons', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  }
  const historyApi = await import('./document-history')
  vi.spyOn(historyApi, 'createDocumentHistory').mockReturnValue({
    route: 'browser',
    list: async () => ({
      entries: [
        { revision: 3, createdAt: Date.UTC(2026, 11, 15, 7, 6, 12), summary: '编辑 Welcome 画框文字与样式并调整布局' },
        { revision: 2, createdAt: Date.UTC(2026, 11, 15, 7, 5, 12), summary: '自动保存' },
        { revision: 1, createdAt: Date.UTC(2026, 11, 15, 7, 1, 12), summary: '创建 01有料素材' },
      ],
      hasMore: false,
    }),
    load: async () => null,
    restore: async () => null,
    labelRevision: async () => undefined,
    duplicateRevision: async () => null,
  } as never)
  const element = mount()
  await act(async () => {
    root!.render(<DocumentHistoryDialog documentId="doc-3319" documentName="历史版本" unsaved={false}
      onLocalAdopt={() => true} onClose={() => {}} />)
  })
  await act(async () => { await Promise.resolve() })
  const rows = [...element.querySelectorAll('.history-version-entry')]
  expect(rows).toHaveLength(3)
  for (const row of rows) {
    expect(row.querySelector('.history-version-main')).not.toBeNull()
    expect(row.querySelector('.history-version-line')).not.toBeNull()
    const labels = [...row.querySelectorAll('button')].map(button => button.textContent)
    expect(labels).toEqual(['预览', '与上一版本比较', '命名版本', '另存为新设计', '恢复此版本'])
  }
})

test('#3362 zh-CN mask type shows 透明度 for alpha in both layouts', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3362 mask labels')
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.maskType = 'alpha'
  doc.nodes[mask.id] = mask
  doc.pages[0].children = [mask.id]
  editor = new Editor(doc)
  editor.select([mask.id])
  const element = mount()
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  for (const uiMode of ['figma', 'sketch'] as const) {
    await act(async () => { interfacePreference.set({ uiMode }) })
    expect(element.querySelector('select[aria-label="蒙版类型"]')).toBeNull()
    const trigger = element.querySelector<HTMLButtonElement>('button[aria-label="蒙版类型"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('透明度')
    expect(trigger.textContent).not.toContain('Alpha')
    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="蒙版类型"]')!
    const alphaOption = menu.querySelector<HTMLButtonElement>('[role="option"][data-value="alpha"]')!
    expect(alphaOption.getAttribute('aria-selected')).toBe('true')
    expect(alphaOption.textContent).toBe('透明度')
    expect(menu.textContent).not.toContain('Alpha')
    await act(async () => trigger.click())
  }
})

test('#3362 English mask type still reads Alpha', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('3362 mask labels en')
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.maskType = 'alpha'
  doc.nodes[mask.id] = mask
  doc.pages[0].children = [mask.id]
  editor = new Editor(doc)
  editor.select([mask.id])
  const element = mount()
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  expect(element.querySelector('select[aria-label="Mask type"]')).toBeNull()
  const trigger = element.querySelector<HTMLButtonElement>('button[aria-label="Mask type"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Alpha')
})

test('#3363/#3364/#3365 zh-CN Sketch data dialog title and dataset names stay Chinese', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  editor = new Editor(blank('3363 dataset labels'))
  const element = mount()
  await act(async () => { root!.render(<SketchDataDialog editor={editor!} onClose={() => {}} />) })
  const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-data-dialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.getAttribute('aria-label')).toBe('Sketch 本地数据填充')
  const title = dialog.querySelector(':scope > header strong')
  expect(title?.textContent).toBe('Sketch 本地数据填充')
  expect(title?.textContent).not.toContain('Sketch Data')
  const labels = await comboboxOptions(dialog, '数据集')
  expect(labels).toEqual(['姓名 (14)', '职位 (8)', '城市 (8)', '本地头像 (6)', '平铺图案 (6)', '团队成员卡片 (JSON) (6)'])
  const joined = labels.join('\n')
  for (const english of ['/ Names', '/ Roles', '/ Cities', '/ Local Avatars', '/ Tile Patterns']) {
    expect(joined).not.toContain(english)
  }
  expect(dialog.querySelector('[data-testid="sketch-data-preview"]')?.textContent).toContain('林知夏')
  expect(listSketchDatasets(editor.state.doc, 'zh-CN').map(dataset => dataset.name))
    .toEqual(['姓名', '职位', '城市', '本地头像', '平铺图案', '团队成员卡片 (JSON)'])
})

test('#3363/#3364/#3365 English Sketch data dialog keeps its English title and dataset names', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  editor = new Editor(blank('3363 dataset labels en'))
  const element = mount()
  await act(async () => { root!.render(<SketchDataDialog editor={editor!} onClose={() => {}} />) })
  const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-data-dialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.getAttribute('aria-label')).toBe('Sketch Data Population')
  expect(dialog.querySelector(':scope > header strong')?.textContent).toBe('Sketch Data Population')
  expect(await comboboxOptions(dialog, 'Dataset'))
    .toEqual(['Names (12)', 'Roles (8)', 'Cities (8)', 'Local Avatars (6)', 'Tile Patterns (6)', 'Team Member Cards (JSON) (6)'])
  expect(dialog.querySelector('[data-testid="sketch-data-preview"]')?.textContent).toContain('Alex Morgan')
  expect(listSketchDatasets(editor.state.doc, 'en').map(dataset => dataset.name))
    .toEqual(['Names', 'Roles', 'Cities', 'Local Avatars', 'Tile Patterns', 'Team Member Cards (JSON)'])
})

test('#3367 Sketch frame picker rows fill the menu and truncate names on the right', async () => {
  const prototyping = css('./sketch-prototyping.css')
  expect(declarations(prototyping, '.prototype-frame-picker-menu')).toMatchObject({
    display: 'grid',
    'grid-template-columns': 'minmax(0, 1fr)',
    'overflow-x': 'hidden',
    'overflow-y': 'auto',
  })
  expect(declarations(prototyping, '.prototype-frame-picker-group')).toMatchObject({
    'grid-template-columns': 'minmax(0, 1fr)',
    'min-width': '0',
  })
  expect(declarations(prototyping, '.prototype-frame-picker-menu button')).toMatchObject({
    display: 'flex',
    width: '100%',
    'justify-content': 'flex-start',
    'min-width': '0',
    padding: '0 8px',
  })
  // The native header's 24px icon-button rule must not shrink the picker rows.
  expect(declarations(prototyping, '.prototype-native header .prototype-frame-picker-menu button')).toMatchObject({
    display: 'flex',
    width: '100%',
    padding: '0 8px',
  })
  expect(declarations(prototyping, '.prototype-frame-picker-menu button > span')).toMatchObject({
    'min-width': '0',
    overflow: 'hidden',
    'text-overflow': 'ellipsis',
    'white-space': 'nowrap',
  })

  // The picker moved out of PrototypePlayer (#4498). Read the contract off the
  // rendered rows instead of one file's source: each row's whole accessible
  // name is the frame name (its id when unnamed) inside the single direct span
  // the ellipsis rule above targets (#5389).
  const doc = blank('3367 frame picker rows')
  const named = node('frame', 0, 0, 390, 844)
  named.name = 'Checkout — a long frame name that must stay on one truncated line'
  const unnamed = node('frame', 420, 0, 390, 844)
  unnamed.name = ''
  for (const frame of [named, unnamed]) { doc.nodes[frame.id] = frame; doc.pages[0].children.push(frame.id) }
  mount()
  await act(async () => {
    root!.render(<SketchFramePicker picker={sketchPreviewFrames(doc, doc.pages[0].id)} current={named.id} locale="zh-CN" onSelect={() => {}} />)
  })
  const rows = [...host!.querySelectorAll<HTMLButtonElement>('.prototype-frame-picker-menu button[role="menuitem"]')]
  expect(rows.map(row => row.dataset.frameId).sort()).toEqual([named.id, unnamed.id].sort())
  for (const row of rows) {
    expect(row.children).toHaveLength(1)
    expect(row.firstElementChild?.tagName).toBe('SPAN')
    expect(row.textContent).toBe(row.firstElementChild?.textContent)
  }
  const rowName = (id: string) => rows.find(row => row.dataset.frameId === id)?.textContent
  expect(rowName(named.id)).toBe(named.name)
  expect(rowName(unnamed.id)).toBe(unnamed.id)
})
