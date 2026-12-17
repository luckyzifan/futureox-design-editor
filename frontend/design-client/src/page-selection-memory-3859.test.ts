import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

function fixture() {
  const doc = blank('Page selection memory')
  const first = node('rectangle', 0, 0, 40, 40)
  first.name = 'First page layer'
  const secondLayer = node('text', 10, 10, 120, 30)
  secondLayer.name = 'Second page layer'
  const secondPage = { ...blank().pages[0], name: 'Second page', children: [secondLayer.id] }
  doc.nodes[first.id] = first
  doc.nodes[secondLayer.id] = secondLayer
  doc.pages[0].children = [first.id]
  doc.pages.push(secondPage)
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, first, secondLayer, firstPage: doc.pages[0].id, secondPage: secondPage.id }
}

test('#3859 switching pages preserves each page layer selection when returning', () => {
  const { editor, first, secondLayer, firstPage, secondPage } = fixture()
  editor.select([first.id])

  expect(editor.switchPage(secondPage)).toBe(true)
  expect(editor.state.page).toBe(secondPage)
  expect(editor.state.selection).toEqual([])

  editor.select([secondLayer.id])
  expect(editor.switchPage(firstPage)).toBe(true)
  expect(editor.state.page).toBe(firstPage)
  expect(editor.state.selection).toEqual([first.id])

  expect(editor.switchPage(secondPage)).toBe(true)
  expect(editor.state.selection).toEqual([secondLayer.id])
})

test('#3859 switching to the current page keeps its selection', () => {
  const { editor, first, firstPage } = fixture()
  editor.select([first.id])
  expect(editor.switchPage(firstPage)).toBe(true)
  expect(editor.state.selection).toEqual([first.id])
})

test('#3859 restores only selection ids that still belong to the target page', () => {
  const { editor, first, secondPage, firstPage } = fixture()
  editor.select([first.id])
  editor.switchPage(secondPage)
  const outcome = editor.change('remove remembered layer', doc => {
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== first.id)
    delete doc.nodes[first.id]
  })
  expect(outcome.status).toBe('committed')
  expect(editor.state.doc.nodes[first.id]).toBeUndefined()
  expect(editor.switchPage(firstPage)).toBe(true)
  expect(editor.state.selection).toEqual([])
})
