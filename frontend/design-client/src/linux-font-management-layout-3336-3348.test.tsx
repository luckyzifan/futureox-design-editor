// @vitest-environment jsdom
// Regression contract for the Linux font-management wrapping/layout batch
// (#3336-#3348). These assertions pin the DOM structure and CSS cascade only;
// they do not measure pixels or replace a Linux Electron GUI run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { FontManagementPanel } from './FontManagementPanel'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node } from './model'
import { translateProperty } from './property-interface-messages'
import { TextStylePanel } from './TextStylePanel'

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

function nestedDeclarations(root: postcss.Root, parent: string, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector && rule.parent?.type === 'rule' && normalize((rule.parent as postcss.Rule).selector) === parent) {
      matches.push(rule)
    }
  })
  expect(matches.length, `${parent} ${selector}`).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined
let style: HTMLStyleElement | undefined

function mount() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return host
}

function mountCss(files: string[]) {
  style = document.createElement('style')
  style.textContent = files.map(source).join('\n')
  document.head.append(style)
}

function textDoc(name: string, withEmbeddedFont = false) {
  const doc = blank(name)
  const text = node('text', 20, 20, 200, 40)
  text.text = 'Welcome'
  text.textStyle = { ...defaultTextStyle(), fontId: withEmbeddedFont ? 'used' : 'default' }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  if (withEmbeddedFont) {
    const bytes = new Uint8Array(readFileSync(new FileURL('../public/fonts/abeezee/ABeeZee-Regular.ttf', import.meta.url)))
    doc.fonts = {
      used: { family: 'Poppins', postscript: 'Poppins-SemiBold', data: Buffer.from(bytes).toString('base64'), index: 0 },
    }
  }
  return { doc, text }
}

function fontPanel(editor: Editor, mode: 'sketch' | 'figma') {
  return <div className="app-shell">
    <div className="editor-shell" data-ui-mode={mode}>
      <div className="properties-content">
        <aside className="inspector">
          <div className="inspector-scroll">
            <div className="text-style-panel">
              <FontManagementPanel editor={editor} ids={[]} includeNative={false} />
            </div>
          </div>
        </aside>
      </div>
    </div>
  </div>
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  style?.remove()
  style = undefined
  document.documentElement.removeAttribute('lang')
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

test('#3336 the zh-CN fallback placeholder is fully Chinese and keeps its English catalog entry', async () => {
  expect(source('./TextStylePanel.tsx')).toContain('placeholder={tr("逗号分隔字体资源编号")}')
  expect(source('./TextStylePanel.tsx')).not.toContain('逗号分隔字体资源 id')
  expect(translateProperty('逗号分隔字体资源编号', 'zh-CN')).toBe('逗号分隔字体资源编号')
  expect(translateProperty('逗号分隔字体资源编号', 'en')).toBe('Comma-separated font resource IDs')

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc, text } = textDoc('3336 fonts')
  editor = new Editor(doc)
  editor.select([text.id])
  const element = mount()
  await act(async () => {
    root!.render(<TextStylePanel editor={editor!} ids={[text.id]} node={editor!.state.doc.nodes[text.id]} />)
  })
  const zhInput = element.querySelector<HTMLInputElement>('input[aria-label="后备字体"]')!
  expect(zhInput).not.toBeNull()
  expect(zhInput.placeholder).toBe('逗号分隔字体资源编号')
  expect(zhInput.placeholder).not.toMatch(/[A-Za-z]/)

  await act(async () => root!.unmount())
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  root = createRoot(element)
  await act(async () => {
    root!.render(<TextStylePanel editor={editor!} ids={[text.id]} node={editor!.state.doc.nodes[text.id]} />)
  })
  const enInput = element.querySelector<HTMLInputElement>('input[aria-label="Fallback fonts"]')!
  expect(enInput).not.toBeNull()
  expect(enInput.placeholder).toBe('Comma-separated font resource IDs')
})

test('#3337/#3348 both checkbox rows pin their caption beside the box inside the inspector', async () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.font-management-panel > label:has(> input[type="checkbox"])'))
    .toMatchObject({ display: 'flex', 'align-items': 'center', 'justify-content': 'flex-start', gap: '6px' })
  expect(declarations(rootCss, '.font-management-panel label:has(> input[type="checkbox"])'))
    .toMatchObject({ display: 'flex', 'align-items': 'center', 'justify-content': 'flex-start', gap: '6px' })
  expect(declarations(rootCss, '.font-management-panel label > input[type="checkbox"]'))
    .toMatchObject({ width: 'auto', margin: '0', flex: 'none' })
  // The inspector panel spaces ordinary labels to opposite edges; the checkbox
  // rows above must keep overriding that.
  expect(declarations(rootCss, '.text-style-panel label')).toMatchObject({ 'justify-content': 'space-between' })

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc } = textDoc('3337 fonts')
  editor = new Editor(doc)
  const element = mount()
  await act(async () => { root!.render(fontPanel(editor!, 'figma')) })
  const panel = element.querySelector('.font-management-panel')!
  const detach = [...panel.querySelectorAll('label')].find(item => item.textContent?.includes('转为本地文字样式'))!
  const fallback = [...panel.querySelectorAll('label')].find(item => item.textContent?.includes('同时替换后备字体'))!
  expect(detach).toBeDefined()
  expect(fallback).toBeDefined()
  expect(detach.parentElement).toBe(panel)
  expect(fallback.parentElement).not.toBe(panel)
  expect(fallback.closest('details')).not.toBeNull()
  for (const label of [detach, fallback]) {
    const box = label.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(box).not.toBeNull()
    expect(box.parentElement).toBe(label)
  }
})

test('#3338/#3339 the zh-CN audit summary stays on one line at the inspector width', () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, ':root:lang(zh-CN) .editor-shell .properties-content .inspector .font-management-panel .embedded-fonts-audit-summary'))
    .toMatchObject({ 'white-space': 'nowrap', 'font-size': '9.5px' })
  expect(declarations(rootCss, '.properties-content .inspector .font-management-panel'))
    .toMatchObject({ 'padding-inline': '0' })
  const sketchCss = css('./sketch-workspace.css')
  expect(declarations(sketchCss, '.font-management-panel'))
    .toMatchObject({ display: 'grid', 'grid-template-columns': 'minmax(0, 1fr)' })
  expect(nestedDeclarations(sketchCss, '.font-management-panel', '> *')).toMatchObject({ 'min-width': '0' })
  expect(source('./FontManagementPanel.tsx')).toContain('className="embedded-fonts-audit-summary"')
})

test('#3338/#3339 rendered zh-CN audit summary keeps its single-line style in both layouts', async () => {
  // sketch-workspace.css uses native CSS nesting that jsdom cannot parse; the
  // summary rule lives in styles.css and applies to both layouts.
  mountCss(['./styles.css', './figma-editor-workspace.css'])
  document.documentElement.lang = 'zh-CN'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const { doc } = textDoc('3339 fonts', true)
  editor = new Editor(doc)
  const element = mount()
  await act(async () => { root!.render(fontPanel(editor!, 'sketch')) })
  const summary = element.querySelector<HTMLElement>('[data-testid="embedded-fonts-audit"] summary')!
  expect(summary.classList.contains('embedded-fonts-audit-summary')).toBe(true)
  expect(summary.textContent).toMatch(/^文档与嵌入字体审计（\d+ 已嵌入 · .+）$/)
  const computed = window.getComputedStyle(summary)
  expect(computed.whiteSpace).toBe('nowrap')
  expect(computed.fontSize).toBe('9.5px')
})

test('#3340/#3341/#3344/#3346/#3347 font hints wrap at word boundaries instead of splitting CJK words', async () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.font-management-panel small'))
    .toMatchObject({ 'word-break': 'keep-all', 'overflow-wrap': 'anywhere' })

  mountCss(['./styles.css'])
  document.documentElement.lang = 'zh-CN'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc } = textDoc('3340 fonts')
  editor = new Editor(doc)
  const element = mount()
  await act(async () => { root!.render(fontPanel(editor!, 'figma')) })
  const panel = element.querySelector('.font-management-panel')!
  const audit = panel.querySelector<HTMLDetailsElement>('[data-testid="embedded-fonts-audit"]')!
  await act(async () => { audit.querySelector('summary')!.click() })
  const hints = [...panel.querySelectorAll('small')]
  const license = hints.find(item => item.textContent?.includes('请确认您拥有对应字体的嵌入与再分发授权'))
  const replace = hints.find(item => item.textContent?.includes('仅替换匹配引用，保留混排'))
  const glyphs = hints.find(item => item.textContent?.includes('未覆盖的字形由已有后备字体和内置字体处理'))
  for (const hint of [license, replace, glyphs]) {
    expect(hint).toBeDefined()
    const computed = window.getComputedStyle(hint!)
    expect(computed.wordBreak).toBe('keep-all')
    expect(computed.overflowWrap).toBe('anywhere')
  }
})

test('#3342/#3343 the embedded status badge stays on one line beside the family name', async () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.font-management-panel .font-audit-status'))
    .toMatchObject({ flex: 'none', 'white-space': 'nowrap' })
  expect(declarations(rootCss, '.font-management-panel .font-audit-family'))
    .toMatchObject({ 'min-width': '0', 'word-break': 'keep-all', 'overflow-wrap': 'anywhere' })
  expect(source('./FontManagementPanel.tsx')).toContain('className="font-audit-status"')
  expect(source('./FontManagementPanel.tsx')).toContain('className="font-audit-family"')

  mountCss(['./styles.css'])
  document.documentElement.lang = 'zh-CN'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const { doc } = textDoc('3342 fonts', true)
  editor = new Editor(doc)
  const element = mount()
  await act(async () => { root!.render(fontPanel(editor!, 'sketch')) })
  const audit = element.querySelector<HTMLDetailsElement>('[data-testid="embedded-fonts-audit"]')!
  await act(async () => { audit.querySelector('summary')!.click() })
  const row = [...element.querySelectorAll<HTMLElement>('[data-testid="font-audit-row"]')]
    .find(item => item.textContent?.includes('Poppins'))!
  expect(row).toBeDefined()
  const status = row.querySelector<HTMLElement>('.font-audit-status')!
  expect(status).not.toBeNull()
  expect(status.textContent).toBe('已嵌入')
  expect(row.querySelector('.font-audit-family')).not.toBeNull()
  expect(window.getComputedStyle(status).whiteSpace).toBe('nowrap')
})

test('#3345 the source-font select gets the full panel row in both layouts', async () => {
  const rootCss = css('./styles.css')
  expect(declarations(rootCss, '.properties-content .inspector .font-management-panel'))
    .toMatchObject({ 'padding-inline': '0' })
  const figmaCss = css('./figma-editor-workspace.css')
  expect(declarations(figmaCss, '.editor-shell[data-ui-mode="figma"] .inspector .labeled-select .app-select'))
    .toMatchObject({ 'min-width': '0', 'max-width': '100%' })

  mountCss(['./styles.css', './figma-editor-workspace.css'])
  document.documentElement.lang = 'zh-CN'
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const { doc } = textDoc('3345 fonts')
  editor = new Editor(doc)
  const element = mount()
  await act(async () => { root!.render(fontPanel(editor!, 'figma')) })
  const trigger = [...element.querySelectorAll('label.labeled-select')]
    .find(label => label.textContent?.includes('原字体'))!
    .querySelector<HTMLButtonElement>('.app-select-trigger')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.closest('.font-management-panel')).not.toBeNull()
  expect(window.getComputedStyle(trigger.closest('.app-select')!).maxWidth).toBe('100%')
  expect(window.getComputedStyle(element.querySelector('.font-management-panel')!).paddingInline).toBe('0')
})
