import { removeSwatches } from './SketchSwatchActions'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { createSketchSwatch } from './sketch-swatch'
import {
  assetDescription,
  changedColor,
  collator,
  colorFields,
  describeAssets,
  directories,
  editableAsset,
  editSwatches,
  groupPath,
  renameAssets,
  swatchMode,
  within,
} from './sketch-assets'

test('matching is segment-aware and keeps numeric asset order inside a common ancestor', () => {
  const items = ['Core/Blue/10', 'Core/Blue/2', 'Core/Green/5'].map((name, i) => ({ name, id: String(i) }))
  expect(directories(items)).toEqual(['Core', 'Core/Blue', 'Core/Green'])
  expect(groupPath(items, ['Core/Group'], 'Group')).toBe('Core/Group 2')
  expect(within('CoreBlue/1', 'Core')).toBe(false)
  expect(items.map(a => a.name).sort(collator.compare)[0]).toBe('Core/Blue/2')
})

test('opacity and single channel edits preserve the other P3 coordinates', () => {
  const value = 'color(display-p3 1 0.0123456789 0.5 / 0.33333)'
  expect(changedColor(value, 'srgb', 4, '70%')).toBe('color(display-p3 1 0.0123456789 0.5 / 0.7)')
  expect(changedColor(value, 'srgb', 0, '0')).toBe('color(display-p3 0 0.0123456789 0.5 / 0.33333)')
  expect(changedColor(value, 'srgb', 3, 'FFFFFFFF')).toBeUndefined()
  expect(changedColor(value, 'srgb', 1, '256')).toBeUndefined()
  expect(changedColor(value, 'srgb', 4, '-1')).toBeUndefined()
  expect(changedColor(value, 'srgb', 2, '101', 'HSL')).toBeUndefined()
  expect(colorFields('color(srgb 1.4 0 0)')).toBeUndefined()
})

test('batch edits are atomic across aliases, locked ancestors, external assets and stale snapshots', () => {
  const doc = blank()
  const a = createSketchSwatch(doc, 'Red', '#ee0000')
  const b = createSketchSwatch(doc, 'Alias', '#ee0000')
  doc.designSystem!.variables[b].values.Default = { alias: a }
  const items = [a, b].map(id => ({ id, name: doc.designSystem!.variables[id].name, color: '#ee0000' }))
  const editor = new Editor(doc)
  try {
    const base = editor.authoredDocument
    expect(swatchMode(base, b)).toBeUndefined()
    expect(editSwatches(editor, base, items, 3, '00ee00')).toBe(false)
    expect(renameAssets(editor, base, 'color', items, x => (x.id === a ? 'Set/Red' : 'Set//Alias'))).toBe(false)
    expect(editor.authoredDocument).toBe(base)
    expect(describeAssets(editor, base, 'color', items, '墨 red')).toBe(true)
    expect(assetDescription(editor.authoredDocument, 'color', a)).toBe('墨 red')
    expect(describeAssets(editor, base, 'color', items, 'stale')).toBe(false)
    editor.undo()
    expect(editor.authoredDocument).toEqual(base)
  } finally {
    editor.dispose()
  }
  const locked = node('frame'),
    child = node('frame')
  locked.locked = true
  locked.children = [child.id]
  doc.nodes[locked.id] = locked
  doc.nodes[child.id] = child
  expect(editableAsset(doc, 'frames', child.id)).toBeUndefined()
  doc.designSystem!.variables['library/id'] = doc.designSystem!.variables[a]
  expect(editableAsset(doc, 'color', 'library/id')).toBeUndefined()
})

test('deletion rejects still-referenced swatches without committing partial detachments', () => {
  const doc = blank()
  const a = createSketchSwatch(doc, 'Warm', '#ee0000')
  const b = createSketchSwatch(doc, 'Alias', '#ee0000')
  doc.designSystem!.variables[b].values.Default = { alias: a }
  const ed = new Editor(doc)
  try {
    const before = ed.authoredDocument
    expect(removeSwatches(ed, before, [{ id: a, name: 'Warm', color: '#ee0000' }])).toBe(false)
    expect(ed.authoredDocument).toBe(before)
  } finally {
    ed.dispose()
  }
})
