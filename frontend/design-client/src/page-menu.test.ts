import { expect, test } from 'vitest'
import { pageMenuActions } from './page-menu'

test('Figma orders the page menu by position and only offers a host page link', () => {
  expect(pageMenuActions('figma', 1, 3, true)).toEqual([
    'copy-link', 'rename', 'duplicate', 'add-divider', 'export-page', 'move-up', 'move-down', 'delete',
  ])
  expect(pageMenuActions('figma', 2, 3, true)).toEqual([
    'copy-link', 'rename', 'duplicate', 'add-divider', 'export-page', 'move-up', 'move-to-top', 'delete',
  ])
  expect(pageMenuActions('figma', 0, 3, false)).toEqual([
    'rename', 'duplicate', 'add-divider', 'export-page', 'move-down', 'delete',
  ])
  expect(pageMenuActions('figma', 0, 1, false)).toEqual(['rename', 'duplicate', 'add-divider', 'export-page', 'delete'])
})

test('Sketch keeps Duplicate then Rename and omits ineffective single-page rows', () => {
  expect(pageMenuActions('sketch', 0, 1)).toEqual(['duplicate', 'rename', 'add-divider', 'export-page'])
  expect(pageMenuActions('sketch', 0, 2)).toEqual([
    'duplicate', 'rename', 'add-divider', 'export-page', 'move-up', 'move-down', 'delete',
  ])
})

test('invalid page positions fail closed', () => {
  for (const [index, count] of [[-1, 2], [2, 2], [0, 0], [0.5, 2], [0, 2.5]]) {
    expect(() => pageMenuActions('figma', index, count)).toThrow(/page menu position/)
  }
})