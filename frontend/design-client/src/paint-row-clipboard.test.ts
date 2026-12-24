import { beforeEach, expect, test } from 'vitest'
import { paintRowOwnsKeyboard } from './paint-row-keyboard'
import { blank, node, paint, stroke, type DesignNode } from './model'
import {
  appendCopiedPaintRow, copyPaintRow, duplicatePaintRow, hasCopiedPaintRow, movePaintRow,
  readCopiedPaintRow, removePaintRowById, resetPaintRowClipboard,
} from './paint-row-clipboard'
import { resourceLimits } from './resource-budget'

beforeEach(() => resetPaintRowClipboard())
function layer() {
  const n = node('rectangle')
  n.fills = [paint('#123456'), paint('#abcdef')]
  n.strokes = [stroke('#111111', 1), stroke('#222222', 2)]
  return n
}

test('copied fills keep gradient/image payloads but paste with fresh identities', () => {
  const source = layer()
  const gradient = source.fills[0] = paint('#ff0000', 'linear')
  gradient.stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
  const image = source.fills[1] = paint('#ffffff', 'image')
  image.image = 'data:image/png;base64,AAAA'
  const target: DesignNode = { ...layer(), fills: [], strokes: [] }
  copyPaintRow('fills', source.fills[0])
  expect(hasCopiedPaintRow('fills')).toBe(true)
  expect(appendCopiedPaintRow(target, 'fills')).toBe(0)
  expect(target.fills[0]).toMatchObject({ kind: 'linear', stops: gradient.stops })
  expect(target.fills[0].id).not.toBe(gradient.id)
  copyPaintRow('fills', image)
  expect(appendCopiedPaintRow(target, 'fills')).toBe(1)
  expect(target.fills[1]).toMatchObject({ kind: 'image', image: 'data:image/png;base64,AAAA' })
  expect(target.fills[1].id).not.toBe(image.id)
  const received = readCopiedPaintRow('fills')!
  expect(received).toEqual(image)
  expect(received).not.toBe(image)
})

test('stroke copies clone both the stroke and its paint identity', () => {
  const source = layer(), target: DesignNode = { ...layer(), fills: [], strokes: [] }
  copyPaintRow('strokes', source.strokes[1])
  expect(appendCopiedPaintRow(target, 'strokes')).toBe(0)
  expect(target.strokes[0]).toMatchObject({ width: 2, paint: { color: '#222222' } })
  expect(target.strokes[0].id).not.toBe(source.strokes[1].id)
  expect(target.strokes[0].paint.id).not.toBe(source.strokes[1].paint.id)
})

test('duplicate inserts after the focused row and move reorders a single row', () => {
  const n = layer(), first = n.fills[0].id
  expect(duplicatePaintRow(n, 'fills', 0)).toBe(1)
  expect(n.fills).toHaveLength(3)
  expect(n.fills[1].color).toBe('#123456'); expect(n.fills[1].id).not.toBe(first)
  const duplicateId = n.fills[1].id
  expect(movePaintRow(n, 'fills', 1, 2)).toBe(true)
  expect(n.fills[2].id).toBe(duplicateId)
  expect(movePaintRow(n, 'fills', 0, 0)).toBe(false)
  expect(movePaintRow(n, 'fills', 0, 9)).toBe(false)
  expect(removePaintRowById(n, 'fills', n.fills[1].id)).toBe(true)
  expect(removePaintRowById(n, 'fills', 'missing')).toBe(false)
  expect(n.strokes).toHaveLength(2)
})

test('paste/duplicate respect the memory-derived row ceiling and the field clipboard', () => {
  const n = layer(), fillLimit = resourceLimits().maxFillsPerLayer
  n.fills = Array.from({ length: fillLimit }, (_, index) => paint(`#00000${index % 10}`))
  copyPaintRow('fills', n.fills[0])
  expect(appendCopiedPaintRow(n, 'fills')).toBeNull()
  expect(duplicatePaintRow(n, 'fills', 0)).toBeNull()
  copyPaintRow('strokes', n.strokes[0])
  expect(hasCopiedPaintRow('fills')).toBe(false)
  expect(appendCopiedPaintRow(n, 'fills')).toBeNull()
  expect(n.fills).toHaveLength(fillLimit)
})

test('clipboard is app-local and never requires a document', () => {
  expect(readCopiedPaintRow('fills')).toBeUndefined()
  copyPaintRow('fills', paint('#00ff00'))
  expect(readCopiedPaintRow('fills')).toMatchObject({ color: '#00ff00' })
  expect(readCopiedPaintRow('strokes')).toBeUndefined()
  expect(blank().nodes).toEqual({})
})
test('paint row keyboard ownership matches only row-owned shortcuts', () => {
  const row = { closest: (selector: string) => selector === '[data-paint-row]' ? row : null }
  const key = (init: Partial<KeyboardEvent>) => ({ key: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init })
  const primary = navigator.platform && /Mac|iPhone|iPad/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ ...primary, key: 'c' }))).toBe(true)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ ...primary, key: 'z' }))).toBe(true)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ ...primary, key: 'v' }))).toBe(true)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ ...primary, key: 'd' }))).toBe(true)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ key: 'Backspace' }))).toBe(true)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ key: 't' }))).toBe(false)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ key: 'ArrowUp' }))).toBe(false)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, key({ key: ' ' }))).toBe(false)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget)).toBe(false)
  expect(paintRowOwnsKeyboard({ closest: () => null } as unknown as EventTarget, key({ key: 'Backspace' }))).toBe(false)
  expect(paintRowOwnsKeyboard(null, key({ key: 'Backspace' }))).toBe(false)
})


test('#4487 copied P3 paint rows downgrade for unmanaged documents and keep P3 when managed',()=>{
 const source = layer()
 source.fills[0] = { ...paint('#ffffff'), color: 'color(display-p3 1 0 0)' }
 copyPaintRow('fills', source.fills[0])
 const unmanaged: DesignNode = { ...layer(), fills: [], strokes: [] }
 expect(appendCopiedPaintRow(unmanaged, 'fills', false)).toBe(0)
 expect(unmanaged.fills[0].color).toBe('#ff0000')
 const managed: DesignNode = { ...layer(), fills: [], strokes: [] }
 expect(appendCopiedPaintRow(managed, 'fills', true)).toBe(0)
 expect(managed.fills[0].color).toBe('color(display-p3 1 0 0)')
})
