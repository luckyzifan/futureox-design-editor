// @vitest-environment jsdom
// Regression contract for #3971 #3972 #3973 #3976: inherited layer mode labels
// follow the interface locale in both layouts, and page variable-mode rows give
// the select the full row width instead of letting a long collection name
// squeeze the localized value. CSS/DOM contracts only; jsdom has no layout
// engine and no Linux Electron window was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference, type InterfaceLocale, type UiMode } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const css = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (rule.selectors?.some(item => normalize(item) === selector)) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function docWithCollections(selected = false) {
  const doc = blank('3971-3976 variables')
  doc.schemaVersion = 4
  const system = doc.designSystem = emptySystem()
  system.collections.colors = { name: 'Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.collections.migrated = { name: 'Migrated Global Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  if (selected) {
    const shape = node('rectangle', 0, 0, 40, 40)
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor = new Editor(doc)
    editor.select([shape.id])
  } else {
    editor = new Editor(doc)
  }
}

async function renderInspector(uiMode: UiMode, locale: InterfaceLocale, pageVariables = false) {
  interfacePreference.set({ uiMode, locale })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} onOpenPageVariables={pageVariables ? () => {} : undefined} />
      </PendingEditContext.Provider>,
    )
  })
  return host
}

test('#3971/#3973 inherited layer variable mode label follows zh-CN and en in Figma; Sketch hides Figma-only layer modes', async () => {
  for (const locale of ['zh-CN', 'en'] as const) {
    docWithCollections(true)
    const host = await renderInspector('figma', locale)
    const group = host.querySelector<HTMLElement>('.layer-variable-modes')!
    expect(group, `figma/${locale}`).not.toBeNull()
    expect(group.getAttribute('aria-label')).toBe(locale === 'en' ? 'Apply variable mode' : '应用变量模式')
    expect(group.querySelector('select')).toBeNull()
    const selects = [...group.querySelectorAll<HTMLButtonElement>('button[role="combobox"]')]
    expect(selects, `figma/${locale}`).toHaveLength(2)
    for (const select of selects) {
      const inherited = select.querySelector<HTMLElement>('.app-select-label span')!
      await act(async () => { select.click() })
      const list = document.getElementById(select.getAttribute('aria-controls')!)!
      expect(list.querySelector('[aria-selected="true"]')?.getAttribute('data-value')).toBe('inherit')
      await act(async () => { select.click() })
      expect(inherited.textContent).toBe(locale === 'en' ? 'Auto' : '自动（跟随文档）')
      expect(inherited.title).toBe(locale === 'en' ? 'Inherit the parent or component default mode' : '继承上级或组件默认模式')
    }
    await act(async () => root!.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
    host.remove()
    interfacePreference.reset()
  }
  docWithCollections(true)
  const sketchHost = await renderInspector('sketch', 'en')
  expect(sketchHost.querySelector('.layer-variable-modes')).toBeNull()
  await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  sketchHost.remove()
  interfacePreference.reset()
})

test('#3972/#3976 page variable mode rows stack long collection labels above a full-width select', async () => {
  const styles = css('./styles.css')
  expect(declarations(styles, '.page-variable-fields > .labeled-select')).toMatchObject({
    display: 'grid',
    'grid-template-columns': 'minmax(0, 1fr)',
    'min-width': '0',
    'white-space': 'normal',
  })
  expect(declarations(styles, '.page-variable-modes > .labeled-select')).toMatchObject({
    display: 'grid',
    'grid-template-columns': 'minmax(0, 1fr)',
    'white-space': 'normal',
  })
  for (const selector of [
    '.page-variable-fields > .labeled-select > span',
    '.page-variable-modes > .labeled-select > span',
  ]) {
    expect(declarations(styles, selector)).toMatchObject({
      'min-width': '0',
      overflow: 'hidden',
      'text-overflow': 'ellipsis',
      'white-space': 'nowrap',
    })
  }
  for (const selector of [
    '.page-variable-fields > .labeled-select > .app-select',
    '.page-variable-modes > .labeled-select > .app-select',
  ]) {
    expect(declarations(styles, selector)).toMatchObject({
      width: '100%',
      'min-width': '0',
      'max-width': '100%',
    })
  }
  for (const selector of [
    '.page-variable-fields > .labeled-select > .app-select > .app-select-trigger',
    '.page-variable-modes > .labeled-select > .app-select > .app-select-trigger',
  ]) {
    expect(declarations(styles, selector)).toMatchObject({
      width: '100%',
      'min-width': '0',
      'max-width': '100%',
    })
  }

  for (const uiMode of ['figma', 'sketch'] as const) {
    docWithCollections(false)
    const host = await renderInspector(uiMode, 'zh-CN', uiMode === 'figma')
    const container = host.querySelector<HTMLElement>(
      uiMode === 'figma' ? '[data-property-section="variables"] .page-variable-fields' : '[data-property-section="page-variable-modes"]',
    )!
    expect(container, uiMode).not.toBeNull()
    const rows = [...container.querySelectorAll<HTMLLabelElement>(':scope > label.labeled-select')]
    expect(rows).toHaveLength(2)
    const migrated = rows.find(row => row.querySelector('span')?.textContent === 'Migrated Global Colors')!
    expect(migrated, uiMode).toBeDefined()
    const label = migrated.querySelector<HTMLSpanElement>(':scope > span')!
    expect(label.getAttribute('title')).toBe('Migrated Global Colors')
    const select = migrated.querySelector<HTMLButtonElement>('button[aria-label^="页面变量模式"]')!
    expect(select).not.toBeNull()
    expect(select.textContent).toContain('自动（跟随文档）')
    await act(async () => root!.unmount())
    root = undefined
    editor?.dispose()
    editor = undefined
    host.remove()
    interfacePreference.reset()
  }
})
