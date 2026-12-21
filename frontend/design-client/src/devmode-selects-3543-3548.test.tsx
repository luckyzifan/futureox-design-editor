// @vitest-environment jsdom
// Regression coverage for Linux Figma Dev Mode issues #3543-#3548:
// - #3543/#3544/#3545/#3546: unit, code language, code unit and code scale
//   selects open as in-app AppSelect listboxes, not OS-drawn native <select>s.
// - #3547: annotation category is an in-app listbox instead of a native select.
// - #3548: annotation category and pinned-property labels are Chinese in zh-CN
//   and stay English in the en locale.
// DOM-only contract: jsdom has no native popup or layout engine, and no real
// Linux Electron window or pixel acceptance was run.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import {
  DEFAULT_ANNOTATION_CATEGORIES,
  PINNABLE_ANNOTATION_PROPERTIES,
  annotationCategoryLabel,
  annotationPropertyLabel,
} from './annotation-constants'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, type DesignDocument, type DesignNode } from './model'
import { devUnitPreference } from './ruler-units'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  devUnitPreference.reset()
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  devUnitPreference.reset()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function devFixture(): { doc: DesignDocument; text: DesignNode } {
  const doc = blank('Dev Selects')
  doc.schemaVersion = 10
  const text = node('text', 0, 0, 120, 32)
  text.name = 'Founder'
  text.text = 'Founder & CEO'
  text.fills = [paint('#111111')]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  doc.reviews = [{
    id: uid(),
    pageId: doc.pages[0].id,
    nodeId: text.id,
    position: { x: 0, y: 0 },
    kind: 'annotation',
    resolved: false,
    category: { id: 'development', label: 'Development', color: '#0d99ff' },
    messages: [{ id: uid(), author: 'Designer', text: 'Hero heading', createdAt: 1 }],
  }]
  return { doc, text }
}

async function mountInspector(locale: 'zh-CN' | 'en') {
  const { doc, text } = devFixture()
  editor = new Editor(doc)
  editor.select([text.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <DevInspector
        editor={editor!}
        document={editor!.state.doc}
        page={editor!.state.page}
        selection={[text.id]}
        locale={locale}
        syntax="css"
        onSyntaxChange={() => {}}
      />,
    )
  })
  return { editor, text }
}

function combobox(selector: string): HTMLButtonElement {
  const trigger = document.querySelector<HTMLButtonElement>(selector)
  expect(trigger, selector).not.toBeNull()
  expect(trigger!.tagName).toBe('BUTTON')
  expect(trigger!.classList.contains('app-select-trigger')).toBe(true)
  expect(trigger!.getAttribute('role')).toBe('combobox')
  expect(trigger!.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger!.getAttribute('aria-expanded')).toBe('false')
  return trigger!
}

async function openMenu(trigger: HTMLButtonElement): Promise<HTMLElement> {
  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  const label = trigger.getAttribute('aria-label')!
  const menu = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
  expect(menu, label).not.toBeNull()
  expect(menu!.classList.contains('app-select-menu')).toBe(true)
  return menu!
}

function optionPairs(menu: HTMLElement): [string | undefined, string | null][] {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map(option => [option.dataset.value, option.textContent])
}

function option(menu: HTMLElement, value: string): HTMLButtonElement {
  const found = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(found, value).not.toBeNull()
  return found!
}

async function choose(trigger: HTMLButtonElement, value: string) {
  const menu = await openMenu(trigger)
  const target = option(menu, value)
  await act(async () => target.click())
  expect(document.querySelector(`[role="listbox"][aria-label="${trigger.getAttribute('aria-label')}"]`)).toBeNull()
}

test('#3543 Dev Mode unit dropdown is an app listbox with preserved values and selection', async () => {
  await mountInspector('zh-CN')
  expect(document.querySelectorAll('select')).toHaveLength(0)

  const trigger = combobox('[data-testid="dev-unit-select"]')
  expect(trigger.getAttribute('aria-label')).toBe('Dev Mode 单位')
  expect(trigger.textContent).toContain('px')
  const menu = await openMenu(trigger)
  expect(menu.getAttribute('role')).toBe('listbox')
  expect(optionPairs(menu)).toEqual([['px', 'px'], ['rem', 'rem'], ['pt', 'pt'], ['dp', 'dp']])
  expect(option(menu, 'px').getAttribute('aria-selected')).toBe('true')

  await act(async () => option(menu, 'rem').click())
  expect(document.querySelector('[role="listbox"][aria-label="Dev Mode 单位"]')).toBeNull()
  expect(trigger.textContent).toContain('rem')
  expect(devUnitPreference.getSnapshot()).toBe('rem')
  expect(host!.textContent).toContain('7.5rem')
})

test('#3544 #3545 #3546 code language, code unit and scale dropdowns are app listboxes', async () => {
  await mountInspector('zh-CN')
  expect(document.querySelectorAll('select')).toHaveLength(0)

  const lang = combobox('[data-testid="dev-code-lang"]')
  expect(lang.getAttribute('aria-label')).toBe('代码语言')
  expect(lang.textContent).toContain('CSS')
  const langMenu = await openMenu(lang)
  expect(optionPairs(langMenu)).toEqual([
    ['css', 'CSS'],
    ['scss', 'SCSS'],
    ['tailwind', 'Tailwind CSS'],
    ['react-tailwind', 'React JSX + Tailwind'],
    ['html', 'HTML'],
    ['swiftui', 'iOS (SwiftUI)'],
    ['compose', 'Android (Compose)'],
  ])
  expect(option(langMenu, 'css').getAttribute('aria-selected')).toBe('true')
  await act(async () => option(langMenu, 'swiftui').click())
  expect(lang.textContent).toContain('iOS (SwiftUI)')

  // SwiftUI keeps its existing automatic code-unit switch to pt.
  const unit = combobox('[data-testid="dev-code-unit"]')
  expect(unit.getAttribute('aria-label')).toBe('代码单位')
  expect(unit.textContent).toContain('pt')

  // Returning to CSS resets the auto-switched pt unit back to px.
  await choose(lang, 'css')
  expect(unit.textContent).toContain('px')

  const unitMenu = await openMenu(unit)
  expect(optionPairs(unitMenu)).toEqual([['px', 'px'], ['rem', 'rem'], ['pt', 'pt'], ['dp', 'dp']])
  expect(option(unitMenu, 'px').getAttribute('aria-selected')).toBe('true')
  await act(async () => option(unitMenu, 'rem').click())
  expect(unit.textContent).toContain('rem')

  const scale = combobox('[data-testid="dev-code-scale"]')
  expect(scale.getAttribute('aria-label')).toBe('缩放倍率')
  expect(scale.textContent).toContain('1x')
  const scaleMenu = await openMenu(scale)
  expect(optionPairs(scaleMenu)).toEqual([['1', '1x'], ['2', '2x'], ['3', '3x']])
  expect(option(scaleMenu, '1').getAttribute('aria-selected')).toBe('true')
  await act(async () => option(scaleMenu, '2').click())
  expect(scale.textContent).toContain('2x')

  // rem + 2x flow through the existing generate action (120x32px => 15rem x 4rem).
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!.click())
  const generated = document.querySelector<HTMLElement>('[data-testid="dev-generated-code"]')!.textContent ?? ''
  expect(generated).toContain('15rem')
  expect(generated).toContain('4rem')
})

test('#3547 annotation category dropdown is an app listbox with preserved options', async () => {
  await mountInspector('zh-CN')
  expect(document.querySelectorAll('select')).toHaveLength(0)

  const category = combobox('button[aria-label="标注分类"]')
  expect(category.textContent).toContain('无分类')
  const menu = await openMenu(category)
  expect(optionPairs(menu)).toEqual([
    ['', '无分类'],
    ['development', '开发'],
    ['interaction', '交互'],
    ['accessibility', '无障碍'],
    ['content', '文案'],
  ])
  expect(option(menu, '').getAttribute('aria-selected')).toBe('true')
  await act(async () => option(menu, 'development').click())
  expect(document.querySelector('[role="listbox"][aria-label="标注分类"]')).toBeNull()
  expect(category.textContent).toContain('开发')
})

test('#3548 zh-CN shows Chinese annotation category and pinned-property labels', async () => {
  await mountInspector('zh-CN')
  expect(host!.querySelector('[data-testid="annotation-category-badge"]')?.textContent).toContain('开发')
  const labels = [...host!.querySelectorAll<HTMLElement>('.annotation-pin-selector label')]
    .map(label => label.textContent?.trim())
  expect(labels).toEqual(['宽度', '高度', '字号', '填充', '描边', '圆角', '不透明度', '间距'])
  expect(host!.querySelectorAll('.annotation-pin-selector input[type="checkbox"]')).toHaveLength(PINNABLE_ANNOTATION_PROPERTIES.length)

  // Custom category labels remain user-authored while defaults translate.
  expect(annotationCategoryLabel({ id: 'development', label: 'Brand Dev', color: '#0d99ff' }, false)).toBe('Brand Dev')
  expect(annotationCategoryLabel(DEFAULT_ANNOTATION_CATEGORIES[0], false)).toBe('开发')
  expect(annotationPropertyLabel('corners', false)).toBe('corners')
  expect(annotationPropertyLabel('width', true)).toBe('width')
})

test('#3547 #3548 en locale keeps English annotation categories and pinned-property labels', async () => {
  await mountInspector('en')
  expect(document.querySelectorAll('select')).toHaveLength(0)

  expect(host!.querySelector('[data-testid="annotation-category-badge"]')?.textContent).toContain('Development')
  const labels = [...host!.querySelectorAll<HTMLElement>('.annotation-pin-selector label')]
    .map(label => label.textContent?.trim())
  expect(labels).toEqual(['width', 'height', 'fontSize', 'fills', 'strokes', 'cornerRadius', 'opacity', 'gap'])

  const category = combobox('button[aria-label="Annotation category"]')
  expect(category.textContent).toContain('No category')
  const menu = await openMenu(category)
  expect(optionPairs(menu)).toEqual([
    ['', 'No category'],
    ['development', 'Development'],
    ['interaction', 'Interaction'],
    ['accessibility', 'Accessibility'],
    ['content', 'Content'],
  ])
  await act(async () => option(menu, 'content').click())
  expect(category.textContent).toContain('Content')

  expect(combobox('[data-testid="dev-unit-select"]').getAttribute('aria-label')).toBe('Dev Mode unit')
  expect(combobox('[data-testid="dev-code-lang"]').getAttribute('aria-label')).toBe('Code language')
  expect(combobox('[data-testid="dev-code-unit"]').getAttribute('aria-label')).toBe('Unit')
  expect(combobox('[data-testid="dev-code-scale"]').getAttribute('aria-label')).toBe('Unit scale')
})
