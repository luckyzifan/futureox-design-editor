// Issue #5841: two defects in the component master "Allow Overrides" list
// (`sketchOverrideProperties` inventory):
// 1. A freshly created Symbol Master only produced stringValue/symbolID/image
//    entries — textStyle, layerStyle, fillColor/tintColor and isVisible were
//    missing even though the settings panel and ComponentPanel already model
//    them.
// 2. The first checkbox toggle archived a static list; afterwards the
//    inventory never reconciled with the master's current children, so layers
//    added later never appeared (while user unchecked choices must be kept).
// Pure document-level paths plus the real SketchSourceOverrideSettings panel;
// no real Electron window is involved.
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint } from './model'
import { SketchSourceOverrideSettings } from './SketchSourceOverrideSettings'
import { readSketchNodeBinding, } from './sketch-node-bindings'
import { sketchSourceOverrideInventory } from './sketch-source-overrides'
import { installTestGlobals } from './test-dom'

const roots: Root[] = []
const editors: Editor[] = []

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
  interfacePreference.reset()
})

/** A freshly created symbol master with a `Bg` rectangle and a `Title` text,
 * exactly the Wave 23C repro shape. */
function masterFixture() {
  const doc = blank('Allow overrides')
  const master = node('frame', 0, 0, 120, 80)
  master.name = 'Symbol'
  master.component = { variants: {}, properties: {} }
  const bg = node('rectangle', 0, 0, 120, 40)
  bg.name = 'Bg'
  bg.fills = [paint('#3672a5')]
  const title = node('text', 0, 40, 120, 40)
  title.name = 'Title'
  title.text = 'Title'
  title.textStyle = { ...defaultTextStyle(), wrap: false }
  master.children = [bg.id, title.id]
  doc.nodes[master.id] = master
  doc.nodes[bg.id] = bg
  doc.nodes[title.id] = title
  doc.pages[0].children = [master.id]
  return { doc, master, bg, title, editor: new Editor(doc) }
}

test('#5841 a fresh symbol master exposes style/color/visibility override switches', () => {
  const { doc, master, bg, title } = masterFixture()
  const inventory = sketchSourceOverrideInventory(doc, master)!
  const rowsFor = (name: string) => inventory.rows.filter(row => row.name === name).map(row => row.field)
  // The text child keeps its content row first and gains its text style.
  expect(rowsFor('Title')[0]).toBe('stringValue')
  expect(rowsFor('Title')).toContain('textStyle')
  // The rectangle child gains a layer style switch.
  expect(rowsFor('Bg')).toContain('layerStyle')
  // Color-variable switches exist for layers that own fills.
  expect(rowsFor('Bg')).toEqual(expect.arrayContaining(['fillColor', 'tintColor']))
  expect(rowsFor('Title')).toEqual(expect.arrayContaining(['fillColor', 'tintColor']))
  // Every child gains a visibility switch, all enabled by default.
  expect(rowsFor('Bg')).toContain('isVisible')
  expect(rowsFor('Title')).toContain('isVisible')
  expect(inventory.rows.every(row => row.enabled)).toBe(true)
})

test('#5841 the settings panel renders the fresh style/color/visibility switches', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { editor, master } = masterFixture()
  editors.push(editor)
  editor.select([master.id])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(<SketchSourceOverrideSettings editor={editor} sources={[master]} />))
  const labels = [...document.querySelectorAll('.check-row')].map(row => row.textContent)
  expect(labels).toContain('Title · 文字内容')
  expect(labels).toContain('Title · 文字样式')
  expect(labels).toContain('Bg · 图层样式')
  expect(labels).toContain('Bg · 可见性')
})

test('#5841 children added after the first toggle appear while unchecked choices stay sticky', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { editor, master, title } = masterFixture()
  editors.push(editor)
  editor.select([master.id])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(<SketchSourceOverrideSettings editor={editor} sources={[master]} />))

  // Uncheck the Title content switch through the real panel (writes the
  // archived `sketchOverrideProperties` binding like a first user toggle).
  const titleRow = [...document.querySelectorAll('.check-row')]
    .find(row => row.textContent === 'Title · 文字内容')
  expect(titleRow).toBeDefined()
  const checkbox = titleRow!.querySelector('input[type="checkbox"]') as HTMLInputElement
  expect(checkbox.checked).toBe(true)
  act(() => checkbox.click())
  expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[master.id], 'sketchOverrideProperties'))
    .toBeDefined()

  // The panel renders from the document snapshot, so re-selecting the master
  // re-renders it: the unchecked Title choice must be reflected.
  act(() => root.render(<SketchSourceOverrideSettings editor={editor} sources={[editor.state.doc.nodes[master.id]]} />))
  const stickyRow = [...document.querySelectorAll('.check-row')]
    .find(row => row.textContent === 'Title · 文字内容')!
  expect((stickyRow.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(false)

  // Add a `Subtitle` text child inside the master after the first toggle.
  act(() => {
    editor.change('新增子层', draft => {
      const subtitle = node('text', 0, 20, 120, 20)
      subtitle.name = 'Subtitle'
      subtitle.text = 'Subtitle'
      subtitle.textStyle = { ...defaultTextStyle(), wrap: false }
      draft.nodes[subtitle.id] = subtitle
      draft.nodes[master.id].children = [...draft.nodes[master.id].children, subtitle.id]
    })
  })
  expect(editor.state.doc.nodes[master.id].children).toHaveLength(3)

  // Re-selecting the master re-renders the panel from a live inventory.
  act(() => root.render(<SketchSourceOverrideSettings editor={editor} sources={[editor.state.doc.nodes[master.id]]} />))
  const labels = [...document.querySelectorAll('.check-row')].map(row => row.textContent)
  expect(labels.some(label => label?.startsWith('Subtitle'))).toBe(true)
  // The archived unchecked choice survives the reconciliation.
  expect(labels).toContain('Title · 文字内容')
  const stickyRowAfter = [...document.querySelectorAll('.check-row')]
    .find(row => row.textContent === 'Title · 文字内容')!
  expect((stickyRowAfter.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(false)
  // The Subtitle rows are enabled and cover its content and text style.
  const inventory = sketchSourceOverrideInventory(editor.state.doc, editor.state.doc.nodes[master.id])!
  const subtitleRows = inventory.rows.filter(row => row.name === 'Subtitle').map(row => row.field)
  expect(subtitleRows).toEqual(expect.arrayContaining(['stringValue', 'textStyle', 'isVisible']))
  expect(subtitleRows.every(field => inventory.rows.find(row => row.name === 'Subtitle' && row.field === field)?.enabled)).toBe(true)
  // The Title child is untouched by the new child's reconciliation.
  expect(inventory.rows.find(row => row.name === 'Title' && row.field === 'stringValue')?.enabled).toBe(false)
})
