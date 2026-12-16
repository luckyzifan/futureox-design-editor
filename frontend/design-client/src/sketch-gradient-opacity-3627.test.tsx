// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

function declarations(file: string, selector: string) {
  const sheet = postcss.parse(readFileSync(new FileURL(file, import.meta.url), 'utf8'))
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim()
  const matches: postcss.Rule[] = []
  sheet.walkRules(rule => {
    if (rule.selector.split(',').some(item => normalize(item) === normalize(selector))) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(rule => rule.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

test('#3627 Sketch gradient options own the single-column paint layout and inset endpoint stops', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3627 gradient options')
  const rect = node('rectangle', 20, 30, 228, 201)
  rect.fills = [{ ...paint('#ff0000'), kind: 'linear', angle: 90, opacity: 0.8,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])

  const shell = document.createElement('div')
  shell.className = 'editor-shell'
  shell.dataset.uiMode = 'sketch'
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  workspace.append(content)
  shell.append(workspace)
  document.body.append(shell)
  root = createRoot(content)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })

  const paintEditor = content.querySelector('[data-property-section="fill"] .paint-editor')!
  const options = paintEditor.querySelector(':scope > .paint-options')!
  expect(options).not.toBeNull()
  expect(options.querySelector(':scope > .field-grid')).not.toBeNull()
  expect([...paintEditor.querySelectorAll('.number-scrub')].map(item => item.textContent))
    .toEqual(expect.arrayContaining(['不透明度', '渐变角度']))
  const labels = [...paintEditor.querySelectorAll('label.labeled-select')]
    .map(label => [...label.childNodes].find(node => node.nodeType === Node.TEXT_NODE)?.textContent?.trim())
  expect(labels).toEqual(expect.arrayContaining(['填充类型', '混合模式', '插值方法']))
  expect(paintEditor.querySelector(':scope > .gradient-preview.gradient-stop-bar')).not.toBeNull()

  expect(declarations('./sketch-workspace.css', '.inspector .paint-options .field-grid'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
  expect(declarations('./sketch-workspace.css', '.editor-shell[data-ui-mode="sketch"] .inspector .paint-editor > .gradient-stop-bar'))
    .toMatchObject({ 'margin-inline': '6px' })
})
