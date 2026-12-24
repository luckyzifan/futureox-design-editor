import { expect, test } from 'vitest'
import { classifyEditorDrop } from './editor-drop'

const names = (...files: string[]) => files.map(name => ({ name }))

test('home drop opens every design/vector file as its own tab and reports mixed non-openable files', () => {
  expect(classifyEditorDrop(names('a.fd', 'b.sketch'), true)).toEqual({ kind: 'open-designs', indexes: [0, 1] })
  expect(classifyEditorDrop(names('a.fig', 'b.pdf'), true)).toEqual({ kind: 'open-designs', indexes: [0, 1] })
  expect(classifyEditorDrop(names('a.fig', 'photo.png'), true)).toEqual({ kind: 'open-designs', indexes: [0], skippedIndexes: [1] })
  expect(classifyEditorDrop(names('notes.txt', 'board.fig'), true)).toEqual({ kind: 'open-designs', indexes: [1], skippedIndexes: [0] })
  expect(classifyEditorDrop(names('icon-a.svg', 'icon-b.svgz'), true)).toEqual({ kind: 'open-designs', indexes: [0, 1] })
})

test('home drop of images asks for a canvas and single design still opens', () => {
  expect(classifyEditorDrop(names('photo.png', 'scan.tiff'), true)).toEqual({ kind: 'reject', reason: 'images-need-canvas' })
  expect(classifyEditorDrop(names('board.fd'), true)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop(names('deck.deck'), true)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop(names('icon-a.svg'), true)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop(names('icon.svg', 'photo.png'), true)).toEqual({ kind: 'open-designs', indexes: [0], skippedIndexes: [1] })
})

test('an open canvas imports layers, opens every design file in its own tab, and preserves mixed files', () => {
  expect(classifyEditorDrop(names('a.png', 'b.gif'), false)).toEqual({ kind: 'import-layers', indexes: [0, 1] })
  expect(classifyEditorDrop(names('a.png', 'b.heic'), false)).toEqual({ kind: 'import-layers', indexes: [0, 1] })
  expect(classifyEditorDrop(names('a.fd', 'b.pdf'), false)).toEqual({ kind: 'open-designs', indexes: [0, 1] })
  expect(classifyEditorDrop(names('one.sketch'), false)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop(names('a.fig', 'b.png'), false)).toEqual({ kind: 'open-designs', indexes: [0], layerIndexes: [1] })
  expect(classifyEditorDrop(names('a.fig', 'photo.png', 'notes.txt'), false)).toEqual({ kind: 'open-designs', indexes: [0], layerIndexes: [1], skippedIndexes: [2] })
  expect(classifyEditorDrop(names('notes.txt'), false)).toEqual({ kind: 'reject', reason: 'unsupported-format' })
  expect(classifyEditorDrop(names('board.jam'), false)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop(names('deck.deck'), true)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop(names('art.psd', 'vec.ai', 'ui.xd', 'pic.avif', 'README'), false)).toEqual({
    kind: 'import-layers', indexes: [0, 1, 3], skippedIndexes: [2, 4],
  })
  expect(classifyEditorDrop(names('ui.xd', 'README'), false)).toEqual({ kind: 'reject', reason: 'unsupported-format' })
  expect(classifyEditorDrop(names('vec.ai'), true)).toEqual({ kind: 'open-designs', indexes: [0] })
  expect(classifyEditorDrop([], false)).toEqual({ kind: 'ignore' })
})

test('an open canvas turns every dropped SVG into layers of the current document', () => {
  expect(classifyEditorDrop(names('icon-a.svg'), false)).toEqual({ kind: 'import-layers', indexes: [0] })
  expect(classifyEditorDrop(names('icon-a.svg', 'icon-b.svgz'), false)).toEqual({ kind: 'import-layers', indexes: [0, 1] })
  expect(classifyEditorDrop(names('hero.png', 'icon.svg'), false)).toEqual({ kind: 'import-layers', indexes: [0, 1] })
  expect(classifyEditorDrop(names('design.fig', 'icon.svg', 'photo.png'), false)).toEqual({ kind: 'open-designs', indexes: [0], layerIndexes: [1, 2] })
})
