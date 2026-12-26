// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  BOOLEAN_OPERAND_OPERATIONS,
  booleanOperandParentInfo,
  canEditBooleanOperandOperation,
  effectiveBooleanOperandOperation,
  setBooleanOperandOperation,
} from './boolean-subpath-ops'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { Layers } from './Layers'
import { blank, node, validateDocument, type BooleanOperandOperation, type DesignDocument } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    const activeRoot = root
    await act(async () => activeRoot.unmount())
  }
  root = undefined
  host?.remove()
  host = undefined
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function combinedShapeFixture() {
  const doc = blank('Combined Shape Per-Subpath Boolean')
  doc.schemaVersion = 4
  const baseRect = node('rectangle', 0, 0, 120, 120)
  baseRect.name = 'Base Rect'
  const unionCircle = node('ellipse', 60, 0, 120, 120)
  unionCircle.name = 'Union Circle'
  const holeRect = node('rectangle', 36, 36, 48, 48)
  holeRect.name = 'Hole Rect'
  const chamferRect = node('rectangle', 0, 0, 150, 96)
  chamferRect.name = 'Chamfer Rect'

  const combined = node('vector', 0, 0, 180, 120)
  combined.name = 'Combined Shape'
  combined.booleanOperation = 'union'
  combined.children = [baseRect.id, unionCircle.id, holeRect.id, chamferRect.id]

  doc.nodes[baseRect.id] = baseRect
  doc.nodes[unionCircle.id] = unionCircle
  doc.nodes[holeRect.id] = holeRect
  doc.nodes[chamferRect.id] = chamferRect
  doc.nodes[combined.id] = combined
  doc.pages[0].children = [combined.id]

  return { doc, combined, baseRect, unionCircle, holeRect, chamferRect }
}

describe('Issue #5836: Combined Shape per-subpath boolean operations', () => {
  test('model validation accepts valid booleanOperandOperation values and rejects invalid/low-schema inputs fail-closed', () => {
    const { doc, holeRect } = combinedShapeFixture()
    for (const op of BOOLEAN_OPERAND_OPERATIONS) {
      holeRect.booleanOperandOperation = op
      expect(() => validateDocument(doc)).not.toThrow()
    }

    const lowSchema = structuredClone(doc)
    lowSchema.schemaVersion = 3 as DesignDocument['schemaVersion']
    expect(() => validateDocument(lowSchema)).toThrow()

    const invalidOp = structuredClone(doc)
    ;(invalidOp.nodes[holeRect.id] as { booleanOperandOperation?: unknown }).booleanOperandOperation = 'invalid'
    expect(() => validateDocument(invalidOp)).toThrow()
  })

  test('pure helper enforces index >= 1, lock, and instance guards and updates only the target child atomically', () => {
    const { doc, combined, baseRect, unionCircle, holeRect, chamferRect } = combinedShapeFixture()
    const editor = makeEditor(doc)

    // Base subpath (index 0) is never editable; children index >= 1 inherit parent op.
    expect(canEditBooleanOperandOperation(editor.state.doc, baseRect.id)).toBe(false)
    expect(booleanOperandParentInfo(editor.state.doc, baseRect.id)?.isBase).toBe(true)
    expect(canEditBooleanOperandOperation(editor.state.doc, unionCircle.id)).toBe(true)
    expect(canEditBooleanOperandOperation(editor.state.doc, holeRect.id)).toBe(true)
    expect(effectiveBooleanOperandOperation(editor.state.doc, holeRect.id)).toBe('union')

    // Base child mutation fails closed.
    expect(setBooleanOperandOperation(editor, baseRect.id, 'subtract')).toBe(false)
    expect(editor.state.doc.nodes[baseRect.id].booleanOperandOperation).toBeUndefined()

    // Mutating child 2 to subtract and child 3 to intersect leaves siblings and parent untouched.
    expect(setBooleanOperandOperation(editor, holeRect.id, 'subtract')).toBe(true)
    expect(setBooleanOperandOperation(editor, chamferRect.id, 'intersect')).toBe(true)
    expect(editor.state.doc.nodes[combined.id].booleanOperation).toBe('union')
    expect(editor.state.doc.nodes[baseRect.id].booleanOperandOperation).toBeUndefined()
    expect(editor.state.doc.nodes[unionCircle.id].booleanOperandOperation).toBeUndefined()
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('subtract')
    expect(editor.state.doc.nodes[chamferRect.id].booleanOperandOperation).toBe('intersect')

    // Cleanly undoable and redoable.
    editor.undo()
    expect(editor.state.doc.nodes[chamferRect.id].booleanOperandOperation).toBeUndefined()
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('subtract')
    editor.redo()
    expect(editor.state.doc.nodes[chamferRect.id].booleanOperandOperation).toBe('intersect')

    // Locking the child blocks edits.
    editor.update([holeRect.id], { locked: true }, '切换锁定')
    expect(canEditBooleanOperandOperation(editor.state.doc, holeRect.id)).toBe(false)
    expect(setBooleanOperandOperation(editor, holeRect.id, 'exclude')).toBe(false)
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('subtract')
    editor.update([holeRect.id], { locked: false }, '切换锁定')

    // Locking the parent Combined Shape also blocks edits on all descendants.
    editor.update([combined.id], { locked: true }, '切换锁定')
    expect(canEditBooleanOperandOperation(editor.state.doc, holeRect.id)).toBe(false)
    expect(setBooleanOperandOperation(editor, holeRect.id, 'none')).toBe(false)
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('subtract')
    editor.update([combined.id], { locked: false }, '切换锁定')

    // Instance-origin children are rejected fail-closed.
    const instanceDoc = structuredClone(editor.state.doc)
    instanceDoc.nodes[holeRect.id].instanceOrigin = { owner: combined.id, key: holeRect.id, source: holeRect.id }
    expect(canEditBooleanOperandOperation(instanceDoc, holeRect.id)).toBe(false)
  })

  test('Inspector shows interactive 5-way per-subpath selector for index >= 1 and base indicator for index 0', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const { doc, combined, baseRect, unionCircle, holeRect } = combinedShapeFixture()
    const editor = makeEditor(doc)
    const activeRoot = root
    const activeHost = host
    if (!activeRoot || !activeHost) throw new Error('Test mount not initialized')

    // Selecting base subpath (index 0) shows base note without editable operand strip.
    editor.select([baseRect.id])
    await act(async () => { activeRoot.render(<Inspector editor={editor} />) })
    const baseBanner = activeHost.querySelector<HTMLElement>('[data-testid="boolean-parent-banner"]')
    expect(baseBanner?.getAttribute('data-parent-id')).toBe(combined.id)
    expect(activeHost.querySelector('[data-testid="boolean-operand-controls"]')).toBeNull()
    expect(activeHost.querySelector('[data-testid="boolean-operand-base-note"]')?.textContent).toBe('基础子路径')

    // Selecting 3rd child (index 2) renders interactive 5-way selector in Sketch ZH.
    await act(async () => { editor.select([holeRect.id]) })
    const controls = activeHost.querySelector<HTMLElement>('[data-testid="boolean-operand-controls"]')
    expect(controls).not.toBeNull()
    const buttons = [...(controls?.querySelectorAll<HTMLButtonElement>('button[data-boolean-operand-op]') ?? [])]
    expect(buttons.map(btn => [btn.dataset.booleanOperandOp, btn.textContent])).toEqual([
      ['none', '无'],
      ['union', '合并'],
      ['subtract', '减去'],
      ['intersect', '交集'],
      ['exclude', '差集'],
    ])
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')

    // Click Subtract -> only holeRect changes; sibling unionCircle and parent stay unchanged.
    await act(async () => { buttons[2]?.click() })
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('subtract')
    expect(editor.state.doc.nodes[unionCircle.id].booleanOperandOperation).toBeUndefined()
    expect(editor.state.doc.nodes[combined.id].booleanOperation).toBe('union')

    // Switch to Sketch EN and verify localized Sketch 2026.4.2 labels including None and Difference.
    await act(async () => interfacePreference.set({ locale: 'en', uiMode: 'sketch' }))
    const enButtons = [...(activeHost.querySelectorAll<HTMLButtonElement>('[data-testid="boolean-operand-controls"] button[data-boolean-operand-op]'))]
    expect(enButtons.map(btn => [btn.dataset.booleanOperandOp, btn.textContent])).toEqual([
      ['none', 'None'],
      ['union', 'Union'],
      ['subtract', 'Subtract'],
      ['intersect', 'Intersect'],
      ['exclude', 'Difference'],
    ])
    expect(enButtons[2]?.getAttribute('aria-pressed')).toBe('true')

    // Click None -> sets booleanOperandOperation to 'none'.
    await act(async () => { enButtons[0]?.click() })
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('none')

    // Locking the child disables all 5 operand buttons.
    await act(async () => { editor.update([holeRect.id], { locked: true }, '切换锁定') })
    const lockedButtons = [...activeHost.querySelectorAll<HTMLButtonElement>('[data-testid="boolean-operand-controls"] button[data-boolean-operand-op]')]
    expect(lockedButtons.every(btn => btn.disabled)).toBe(true)

    // Unlock and click "Select Boolean" -> selects parent Combined Shape.
    await act(async () => { editor.update([holeRect.id], { locked: false }, '切换锁定') })
    const selectParentBtn = activeHost.querySelector<HTMLButtonElement>('.boolean-parent-banner-head button')
    expect(selectParentBtn?.textContent).toBe('Select Boolean')
    await act(async () => { selectParentBtn?.click() })
    expect(editor.state.selection).toEqual([combined.id])
  })

  test('Layers tree displays interactive per-subpath boolean picker on index >= 1 rows and switches only that child', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const { doc, combined, baseRect, unionCircle, holeRect } = combinedShapeFixture()
    const editor = makeEditor(doc)
    // Select holeRect so the Combined Shape expands automatically in the Layers tree.
    editor.select([holeRect.id])
    const activeRoot = root
    const activeHost = host
    if (!activeRoot || !activeHost) throw new Error('Test mount not initialized')

    await act(async () => { activeRoot.render(<Layers editor={editor} showPages={false} />) })

    // Base subpath (index 0) must NOT render a boolean operand badge.
    expect(activeHost.querySelector(`[data-testid="layer-boolean-operand-${baseRect.id}"]`)).toBeNull()

    // Non-base children (index >= 1) render interactive AppSelect triggers (no native <select>).
    const circleBadge = activeHost.querySelector<HTMLButtonElement>(`[data-testid="layer-boolean-operand-${unionCircle.id}"]`)
    const holeBadge = activeHost.querySelector<HTMLButtonElement>(`[data-testid="layer-boolean-operand-${holeRect.id}"]`)
    expect(circleBadge).not.toBeNull()
    expect(holeBadge).not.toBeNull()
    expect(activeHost.querySelectorAll('select')).toHaveLength(0)
    expect(holeBadge?.dataset.booleanOperandOp).toBe('union')

    // Open holeRect's picker and switch to Subtract -> only holeRect mutates.
    await act(async () => { holeBadge?.click() })
    const menu = document.body.querySelector<HTMLElement>(`[data-testid="layer-boolean-operand-menu-${holeRect.id}"]`)
    expect(menu).not.toBeNull()
    const options = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
    expect(options.map(opt => [opt.dataset.value as BooleanOperandOperation, opt.textContent])).toEqual([
      ['none', 'None'],
      ['union', 'Union'],
      ['subtract', 'Subtract'],
      ['intersect', 'Intersect'],
      ['exclude', 'Difference'],
    ])

    await act(async () => {
      menu?.querySelector<HTMLButtonElement>('[role="option"][data-value="subtract"]')?.click()
    })
    expect(editor.state.doc.nodes[holeRect.id].booleanOperandOperation).toBe('subtract')
    expect(editor.state.doc.nodes[unionCircle.id].booleanOperandOperation).toBeUndefined()
    expect(editor.state.doc.nodes[combined.id].booleanOperation).toBe('union')
    expect(activeHost.querySelector<HTMLButtonElement>(`[data-testid="layer-boolean-operand-${holeRect.id}"]`)?.dataset.booleanOperandOp).toBe('subtract')

    // Locking holeRect disables its Layers tree operand picker.
    await act(async () => { editor.update([holeRect.id], { locked: true }, '切换锁定') })
    expect(activeHost.querySelector<HTMLButtonElement>(`[data-testid="layer-boolean-operand-${holeRect.id}"]`)?.disabled).toBe(true)
  })
})
