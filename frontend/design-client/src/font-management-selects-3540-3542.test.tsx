// @vitest-environment jsdom
// Regression contracts for #3540 #3541 #3542: Font Management's target font, the
// batch-replace scope and the source font are in-app AppSelect listboxes in
// both Figma and Sketch layouts, never OS-drawn native <select> popups.
// jsdom DOM contracts only: no real Linux Electron window or visual
// acceptance was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { FontManagementPanel } from './FontManagementPanel'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
const fontData = readFileSync(new FileURL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)).toString('base64')

beforeEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function fontFixture() {
  const doc = blank('Font selects 3540-3542')
  doc.schemaVersion = 4
  const selectedText = node('text', 0, 0, 200, 32)
  selectedText.name = 'Founder'
  selectedText.text = 'Founder & CEO'
  selectedText.textStyle = { ...defaultTextStyle(), fontId: 'heading' }
  selectedText.textRuns = [{ start: 0, end: 7, fontId: 'heading', weight: 500 }]
  const otherText = node('text', 0, 50, 200, 32)
  otherText.name = 'Subtitle'
  otherText.text = 'Subtitle'
  otherText.textStyle = { ...defaultTextStyle(), fontId: 'heading' }
  doc.nodes[selectedText.id] = selectedText
  doc.nodes[otherText.id] = otherText
  doc.pages[0].children = [selectedText.id, otherText.id]
  doc.fonts = {
    heading: { family: 'Poppins', postscript: 'Poppins-SemiBold', data: fontData, index: 0 },
    body: { family: 'Inter', data: fontData, index: 0 },
  }
  return { doc, selectedText, otherText }
}

async function mountPanel(uiMode: 'figma' | 'sketch', locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ locale, uiMode })
  const { doc, selectedText, otherText } = fontFixture()
  editor = new Editor(doc)
  const activeEditor = editor
  activeEditor.select([selectedText.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <div className="app-shell">
        <div className="editor-shell" data-ui-mode={uiMode}>
          <div className="properties-content">
            <aside className="inspector">
              <div className="inspector-scroll">
                <div className="text-style-panel">
                  <FontManagementPanel editor={activeEditor} ids={[selectedText.id]} includeNative={false} />
                </div>
              </div>
            </aside>
          </div>
        </div>
      </div>,
    )
  })
  return { editor: activeEditor, selectedText, otherText }
}

function panel() {
  return host!.querySelector<HTMLElement>('.font-management-panel')!
}

function trigger(label: string) {
  return panel().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function triggerLabel(control: HTMLButtonElement) {
  return control.querySelector('.app-select-label')!.textContent
}

function menu(label: string) {
  return document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

function optionRows(menuElement: HTMLElement) {
  return [...menuElement.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map(option => [option.dataset.value, option.textContent, option.getAttribute('aria-selected')])
}

test('#3540 #3541 #3542 FontManagementPanel defines the three font controls with AppSelect, not native selects', () => {
  const source = readFileSync(new FileURL('./FontManagementPanel.tsx', import.meta.url), 'utf8')
  for (const label of ['目标字体', '字体替换范围', '原字体']) {
    expect(source).not.toContain(`aria-label={tr("${label}")}`)
    expect(source).not.toContain(`aria-label={tr('${label}')}`)
    expect(source).toContain(`ariaLabel={tr("${label}")}`)
  }
})

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3540 #3541 #3542 ${uiMode} target/scope/source listboxes update state and keep font replacement behavior`, async () => {
    const { editor: activeEditor, selectedText, otherText } = await mountPanel(uiMode)
    expect(panel().querySelectorAll('select')).toHaveLength(0)

    const target = trigger('目标字体')!, scope = trigger('字体替换范围')!, source = trigger('原字体')!
    for (const control of [target, scope, source]) {
      expect(control).not.toBeNull()
      expect(control.tagName).toBe('BUTTON')
      expect(control.getAttribute('role')).toBe('combobox')
      expect(control.getAttribute('aria-haspopup')).toBe('listbox')
      expect(control.getAttribute('aria-expanded')).toBe('false')
    }
    expect(triggerLabel(target)).toBe('Noto Sans SC · 内置')
    expect(triggerLabel(scope)).toBe('所选文字')
    expect(triggerLabel(source)).toBe('Noto Sans SC · 内置')

    await act(async () => target.click())
    expect(target.getAttribute('aria-expanded')).toBe('true')
    const targetMenu = menu('目标字体')!
    expect(targetMenu).not.toBeNull()
    expect(targetMenu.className).toContain('app-select-menu')
    expect(optionRows(targetMenu)).toEqual([
      ['default', 'Noto Sans SC · 内置', 'true'],
      ['heading', 'Poppins · SemiBold', 'false'],
      ['body', 'Inter', 'false'],
    ])
    await act(async () => targetMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="body"]')!.click())
    expect(menu('目标字体')).toBeNull()
    expect(triggerLabel(target)).toBe('Inter')
    expect(target.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(target)

    const applyButton = [...panel().querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '应用所选文字（1）')!
    await act(async () => applyButton.click())
    expect(activeEditor.state.doc.nodes[selectedText.id].textStyle?.fontId).toBe('body')
    await act(async () => { activeEditor.undo() })
    expect(activeEditor.state.doc.nodes[selectedText.id].textStyle?.fontId).toBe('heading')

    await act(async () => source.click())
    const sourceMenu = menu('原字体')!
    expect(sourceMenu).not.toBeNull()
    expect(optionRows(sourceMenu)).toEqual([
      ['default', 'Noto Sans SC · 内置', 'true'],
      ['heading', 'Poppins · SemiBold', 'false'],
      ['body', 'Inter', 'false'],
    ])
    await act(async () => sourceMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="heading"]')!.click())
    expect(menu('原字体')).toBeNull()
    expect(triggerLabel(source)).toBe('Poppins · SemiBold')

    await act(async () => scope.click())
    const scopeMenu = menu('字体替换范围')!
    expect(scopeMenu).not.toBeNull()
    expect(optionRows(scopeMenu)).toEqual([
      ['selection', '所选文字', 'true'],
      ['document', '整个文档', 'false'],
    ])
    await act(async () => scopeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="document"]')!.click())
    expect(triggerLabel(scope)).toBe('整个文档')

    await act(async () => scope.click())
    await act(async () => menu('字体替换范围')!.querySelector<HTMLButtonElement>('[role="option"][data-value="selection"]')!.click())
    expect(triggerLabel(scope)).toBe('所选文字')
    const replaceButton = () => [...panel().querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '替换匹配的字体')!
    expect(replaceButton().disabled).toBe(false)
    await act(async () => replaceButton().click())
    expect(activeEditor.state.doc.nodes[selectedText.id].textStyle?.fontId).toBe('body')
    expect(activeEditor.state.doc.nodes[selectedText.id].textRuns?.[0].fontId).toBe('body')
    expect(activeEditor.state.doc.nodes[otherText.id].textStyle?.fontId).toBe('heading')

    await act(async () => scope.click())
    await act(async () => menu('字体替换范围')!.querySelector<HTMLButtonElement>('[role="option"][data-value="document"]')!.click())
    expect(triggerLabel(scope)).toBe('整个文档')
    await act(async () => replaceButton().click())
    expect(activeEditor.state.doc.nodes[otherText.id].textStyle?.fontId).toBe('body')
  })

  test(`#3540 #3541 #3542 ${uiMode} Escape and repeated trigger click dismiss without changing values`, async () => {
    const { editor: activeEditor } = await mountPanel(uiMode)
    const before = activeEditor.state.doc
    const version = activeEditor.state.version
    const controls: [string, string][] = [
      ['目标字体', 'Noto Sans SC · 内置'],
      ['字体替换范围', '所选文字'],
      ['原字体', 'Noto Sans SC · 内置'],
    ]
    for (const [label, initial] of controls) {
      const control = trigger(label)!
      expect(triggerLabel(control)).toBe(initial)

      await act(async () => control.click())
      expect(menu(label)).not.toBeNull()
      expect(control.getAttribute('aria-expanded')).toBe('true')
      await act(async () => control.click())
      expect(menu(label)).toBeNull()
      expect(triggerLabel(control)).toBe(initial)
      expect(control.getAttribute('aria-expanded')).toBe('false')

      await act(async () => control.click())
      expect(menu(label)).not.toBeNull()
      await act(async () => {
        control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(menu(label)).toBeNull()
      expect(triggerLabel(control)).toBe(initial)
      expect(control.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(control)
    }
    expect(activeEditor.state.doc).toBe(before)
    expect(activeEditor.state.version).toBe(version)
  })
}

test('#3540 #3541 #3542 English copy keeps app listbox labels and option order', async () => {
  await mountPanel('figma', 'en')
  expect(panel().querySelectorAll('select')).toHaveLength(0)
  const target = trigger('Target font')!, scope = trigger('Font replacement scope')!, source = trigger('Source font')!
  expect(target).not.toBeNull()
  expect(scope).not.toBeNull()
  expect(source).not.toBeNull()
  expect(triggerLabel(target)).toBe('Noto Sans SC · Built-in')
  expect(triggerLabel(scope)).toBe('Selected text')
  expect(triggerLabel(source)).toBe('Noto Sans SC · Built-in')

  await act(async () => target.click())
  expect(optionRows(menu('Target font')!)).toEqual([
    ['default', 'Noto Sans SC · Built-in', 'true'],
    ['heading', 'Poppins · SemiBold', 'false'],
    ['body', 'Inter', 'false'],
  ])
  await act(async () => target.click())
  await act(async () => scope.click())
  expect(optionRows(menu('Font replacement scope')!)).toEqual([
    ['selection', 'Selected text', 'true'],
    ['document', 'Entire document', 'false'],
  ])
})
