import { describe, expect, test } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { formatListMarker, formatOrderedListMarker } from './list-options'
import { blank, node, paint } from './model'
import { applySketchListOptions } from './sketch-list-options'

describe('Issue #7297: list marker punctuation, level 3-4 bullets, and atomic locked rejection', () => {
  test('ordered list custom suffix replaces default period instead of generating double punctuation', () => {
    expect(formatOrderedListMarker(0, 1, 'decimal')).toBe('1.')
    expect(formatOrderedListMarker(0, 1, 'decimal', ')')).toBe('1)')
    expect(formatListMarker('ordered', 0, 1, { numberStyle: 'decimal', suffix: ')' })).toBe('1)')
    expect(formatListMarker('ordered', 0, 1, { numberStyle: 'decimal', prefix: '(', suffix: ')' })).toBe('(1)')
    expect(formatListMarker('ordered', 0, 2, { numberStyle: 'decimal', prefix: '(', suffix: ')' })).toBe('(2)')
    expect(formatListMarker('ordered', 0, 3, { numberStyle: 'alpha-upper', prefix: '[', suffix: ']' })).toBe('[C]')
    expect(formatListMarker('ordered', 0, 1, { numberStyle: 'decimal', suffix: '.' })).toBe('1.')
    expect(formatListMarker('ordered', 0, 1, { numberStyle: 'decimal' })).toBe('1.')
    expect(formatListMarker('ordered', 1, 2)).toBe('b.')
    expect(formatListMarker('ordered', 2, 3)).toBe('iii.')
  })

  test('bullet list levels 0-4 match 5-level marker table without premature wrap', () => {
    const bullets = [0, 1, 2, 3, 4].map(level => formatListMarker('bullet', level, 1))
    expect(bullets).toEqual(['\u2022', '\u25e6', '\u25aa', '\u25b8', '\u2013'])
  })

  test('applySketchListOptions atomically rejects mixed locked+unlocked and ancestor-locked text selections', () => {
    const doc = blank('Locked list test')
    doc.schemaVersion = 38
    const lockedText = node('text', 0, 0, 200, 40)
    lockedText.text = 'Locked'
    lockedText.locked = true
    const unlockedText = node('text', 0, 60, 200, 40)
    unlockedText.text = 'Unlocked'
    const lockedGroup = node('group', 0, 120, 200, 40)
    lockedGroup.locked = true
    const childText = node('text', 0, 0, 200, 40)
    childText.text = 'Child in locked group'
    lockedGroup.children = [childText.id]
    doc.nodes[lockedText.id] = lockedText
    doc.nodes[unlockedText.id] = unlockedText
    doc.nodes[lockedGroup.id] = lockedGroup
    doc.nodes[childText.id] = childText
    doc.pages[0].children = [lockedText.id, unlockedText.id, lockedGroup.id]

    const editor = new Editor(doc)
    try {
      const versionBefore = editor.state.version
      expect(() => applySketchListOptions(editor, [lockedText.id, unlockedText.id], {
        kind: 'bullet',
        level: 0,
        start: 1,
        prefix: '',
        suffix: '',
        bullet: '',
        numberStyle: '',
      })).toThrow(/锁定/)
      expect(editor.state.version).toBe(versionBefore)
      expect(editor.state.doc.nodes[unlockedText.id].textStyle?.list).toBeUndefined()
      expect(editor.state.doc.nodes[lockedText.id].textStyle?.list).toBeUndefined()

      expect(() => applySketchListOptions(editor, [childText.id, unlockedText.id], {
        kind: 'ordered',
        level: 0,
        start: 1,
        prefix: '(',
        suffix: ')',
        bullet: '',
        numberStyle: 'decimal',
      })).toThrow(/锁定/)
      expect(editor.state.version).toBe(versionBefore)
      expect(editor.state.doc.nodes[childText.id].textStyle?.list).toBeUndefined()
      expect(editor.state.doc.nodes[unlockedText.id].textStyle?.list).toBeUndefined()

      // Pure unlocked selection succeeds cleanly.
      const applied = applySketchListOptions(editor, [unlockedText.id], {
        kind: 'ordered',
        level: 0,
        start: 1,
        prefix: '(',
        suffix: ')',
        bullet: '',
        numberStyle: 'decimal',
      })
      expect(applied).toBe(true)
      expect(editor.state.doc.nodes[unlockedText.id].textStyle).toMatchObject({
        list: 'ordered',
        listPrefix: '(',
        listSuffix: ')',
        listNumberStyle: 'decimal',
      })
    } finally {
      editor.dispose()
    }
  })
})

describe('Issue #7187: multi-selecting Group 49, Group 48, Group 47 and running Use as Mask', () => {
  test('marks bottom rotated Group 47 as mask at index 0 of Mask group in both Figma and Sketch modes', async () => {
    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'zh-CN' })
      const doc = blank('Mask group 7187')
      doc.schemaVersion = 4
      const board = node('frame', 0, 0, 1922, 1080)
      board.clip = true
      const g47 = node('group', 757.5, 546.5, 86, 91)
      g47.name = '组合 47'
      g47.transform = [0, 1, 1, 0, 757.5, 546.5]
      const dot = node('ellipse', 0, 0, 8, 8)
      dot.fills = [paint('#ffffff')]
      g47.children = [dot.id]

      const g48 = node('group', 1549, 19, 353, 44)
      g48.name = '组合 48'
      const r48 = node('rectangle', 0, 0, 353, 44)
      r48.fills = [paint('#ff0000')]
      g48.children = [r48.id]

      const g49 = node('group', 562, 152, 238, 118)
      g49.name = '组合 49'
      const r49 = node('rectangle', 0, 0, 238, 118)
      r49.fills = [paint('#00ff00')]
      g49.children = [r49.id]

      board.children = [g47.id, g48.id, g49.id]
      for (const item of [board, g47, dot, g48, r48, g49, r49]) doc.nodes[item.id] = item
      doc.pages[0].children = [board.id]

      const editor = new Editor(doc)
      try {
        editor.select([g49.id, g48.id, g47.id])
        await dispatchEditorCommand(editor, 'mask-selection')
        const after = editor.state.doc
        const maskGroupId = after.nodes[board.id].children[0]
        const maskGroup = after.nodes[maskGroupId]
        expect(maskGroup.kind).toBe('group')
        expect(maskGroup.name).toBe('蒙版组')
        expect(maskGroup.children).toEqual([g47.id, g48.id, g49.id])
        expect(after.nodes[g47.id].mask).toBe(true)
        expect(after.nodes[g47.id].maskType).toBe(uiMode === 'sketch' ? 'shape' : 'alpha')
        expect(after.nodes[g48.id].mask).toBe(false)
        expect(after.nodes[g49.id].mask).toBe(false)
      } finally {
        editor.dispose()
        interfacePreference.reset()
      }
    }
  })
})
