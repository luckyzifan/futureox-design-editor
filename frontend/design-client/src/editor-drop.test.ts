import { expect, test } from 'vitest'
import { classifyEditorDrop } from './editor-drop'

const names = (...files: string[]) => files.map(name => ({ name }))

test('home drop of several design files is rejected instead of opening one silently', () => {
  expect(classifyEditorDrop(names('a.fd', 'b.sketch'), true)).toEqual({ kind: 'reject', reason: 'multiple-design' })
  expect(classifyEditorDrop(names('a.fig', 'b.pdf'), true)).toEqual({ kind: 'reject', reason: 'multiple-design' })
  expect(classifyEditorDrop(names('a.fig', 'photo.png'), true)).toEqual({ kind: 'open-design', index: 0 })
})

test('home drop of images asks for a canvas and a single design still opens', () => {
  expect(classifyEditorDrop(names('photo.png', 'scan.tiff'), true)).toEqual({ kind: 'reject', reason: 'images-need-canvas' })
  expect(classifyEditorDrop(names('board.fd'), true)).toEqual({ kind: 'open-design', index: 0 })
  expect(classifyEditorDrop(names('notes.txt', 'board.fig'), true)).toEqual({ kind: 'open-design', index: 1 })
})

test('an open canvas imports images and still rejects several design files', () => {
  expect(classifyEditorDrop(names('a.png', 'b.gif'), false)).toEqual({ kind: 'import-images', indexes: [0, 1] })
  expect(classifyEditorDrop(names('a.fd', 'b.pdf'), false)).toEqual({ kind: 'reject', reason: 'multiple-design' })
  expect(classifyEditorDrop(names('one.sketch'), false)).toEqual({ kind: 'open-design', index: 0 })
  expect(classifyEditorDrop(names('notes.txt'), false)).toEqual({ kind: 'ignore' })
})
