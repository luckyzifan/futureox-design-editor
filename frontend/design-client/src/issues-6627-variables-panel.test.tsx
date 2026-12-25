// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import {
  clearCollectionOverride,
  createExtendedCollection,
  emptySystem,
  setCollectionOverride,
  validateCollectionInheritance,
} from './design-system'
import {
  forceDeleteVariableCollection,
  setVariableCollectionHiddenFromPublishing,
} from './variable-editing'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { VariablesPanel } from './VariablesPanel'
import { VariablesWorkspace } from './VariablesWorkspace'
import { installTestGlobals } from './test-dom'

let root: Root | undefined
let host: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(doc = blank('Variables #6627')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(element)
    await Promise.resolve()
  })
  return host
}

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  resetFigmaDevMode()
  Element.prototype.scrollIntoView = vi.fn()
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  resetFigmaDevMode()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#6627 defect 1: hiddenFromPublishing on any collection does not break extended collections or overrides', () => {
  const doc = blank('HiddenFromPublishing Extended #6627')
  doc.schemaVersion = 42
  const sys = (doc.designSystem = emptySystem())
  sys.collections.privateCol = { name: 'Private Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  sys.activeModes = { privateCol: 'Default', base: 'Light' }
  sys.variables.brand = {
    name: 'Brand/Primary',
    collection: 'base',
    kind: 'color',
    values: { Light: '#112233', Dark: '#aabbcc' },
  }
  const editor = makeEditor(doc)

  // Mark an unrelated collection hiddenFromPublishing: true
  const hideOutcome = editor.change('Hide private collection', draft => {
    setVariableCollectionHiddenFromPublishing(draft, 'privateCol', true)
  })
  expect(hideOutcome.status).toBe('committed')
  expect(editor.state.doc.designSystem?.collections.privateCol.hiddenFromPublishing).toBe(true)

  // Creating an extended collection on another collection must succeed
  let childId = ''
  const extendOutcome = editor.change('Extend Base', draft => {
    childId = createExtendedCollection(draft, 'base', 'Base Extended')
  })
  expect(extendOutcome.status).toBe('committed')
  expect(childId).toBeTruthy()
  expect(editor.state.doc.designSystem?.collections[childId].extendsCollectionId).toBe('base')

  // Setting and clearing overrides on the extended collection must succeed
  const overrideOutcome = editor.change('Set override', draft => {
    setCollectionOverride(draft, childId, 'brand', 'Dark', '#ff0055')
  })
  expect(overrideOutcome.status).toBe('committed')
  expect(editor.state.doc.designSystem?.collections[childId].overrides?.brand?.Dark).toBe('#ff0055')

  // Extending the hidden collection itself must also succeed
  let hiddenChildId = ''
  const extendHiddenOutcome = editor.change('Extend Private', draft => {
    hiddenChildId = createExtendedCollection(draft, 'privateCol', 'Private Extended')
  })
  expect(extendHiddenOutcome.status).toBe('committed')
  expect(editor.state.doc.designSystem?.collections[hiddenChildId].extendsCollectionId).toBe('privateCol')

  // Binary round-trip and validation succeed
  const reopened = decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)) as DesignDocument
  expect(() => validateDocument(reopened)).not.toThrow()
  expect(reopened.designSystem?.collections.privateCol.hiddenFromPublishing).toBe(true)
  expect(reopened.designSystem?.collections[childId].overrides?.brand?.Dark).toBe('#ff0055')

  // Clear override also succeeds
  const clearOutcome = editor.change('Clear override', draft => {
    clearCollectionOverride(draft, childId, 'brand', 'Dark')
  })
  expect(clearOutcome.status).toBe('committed')
  expect(editor.state.doc.designSystem?.collections[childId].overrides).toBeUndefined()

  // Fail closed on non-boolean hiddenFromPublishing
  const malformed = structuredClone(editor.state.doc.designSystem!)
  ;(malformed.collections.privateCol as { hiddenFromPublishing?: unknown }).hiddenFromPublishing = 'yes'
  expect(() => validateCollectionInheritance(malformed)).toThrow(/hiddenFromPublishing/)
})

test('#6627 defect 2: VariablesPanel enforces Figma Dev Mode read-only lock across UI controls and shortcuts', async () => {
  const doc = blank('Variables DevMode #6627')
  doc.schemaVersion = 6
  const sys = (doc.designSystem = emptySystem())
  sys.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  sys.activeModes.theme = 'Light'
  sys.variables.v0 = {
    name: 'Brand',
    collection: 'theme',
    kind: 'color',
    values: { Light: '#112233', Dark: '#ffffff' },
  }
  const rect = node('rectangle', 0, 0, 100, 100)
  rect.fills = [paint('#112233')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])

  setFigmaDevMode(true)
  const view = await mount(<VariablesPanel editor={editor} onReturnToCanvas={() => {}} />)

  // All mutating controls must be disabled in Dev Mode
  const newCollectionBtn = [...view.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '新建集合')!
  const deleteCollectionBtn = [...view.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '删除集合')!
  const deleteVarBtn = view.querySelector<HTMLButtonElement>('button[aria-label="删除变量 Brand"]')!
  const deleteModeBtn = view.querySelector<HTMLButtonElement>('button[aria-label="删除模式 Light"]')!
  const colorInput = view.querySelector<HTMLInputElement>('input[aria-label="Brand Light"]')!
  const collectionNameInput = view.querySelector<HTMLInputElement>('input[aria-label="集合名称"]')!
  const hideColCheckbox = view.querySelector<HTMLInputElement>('input[aria-label="隐藏集合 Theme 的发布"]')!
  const createVarBtn = view.querySelector<HTMLButtonElement>('button[aria-label="创建变量"]')!

  expect(newCollectionBtn.disabled).toBe(true)
  expect(deleteCollectionBtn.disabled).toBe(true)
  expect(deleteVarBtn.disabled).toBe(true)
  expect(deleteModeBtn.disabled).toBe(true)
  expect(colorInput.disabled).toBe(true)
  expect(collectionNameInput.disabled).toBe(true)
  expect(hideColCheckbox.disabled).toBe(true)
  expect(createVarBtn.disabled).toBe(true)

  // Selecting row and pressing Delete, Backspace, or Shift+Enter must not mutate document
  const row = view.querySelector<HTMLTableRowElement>('tr[data-variable-id="v0"]')!
  await act(async () => { row.click() })
  expect(row.getAttribute('data-selected')).toBe('true')

  const panel = view.querySelector<HTMLElement>('.variables-panel')!
  for (const init of [
    { key: 'Delete' },
    { key: 'Backspace' },
    { key: 'Enter', shiftKey: true },
  ]) {
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }))
    })
  }
  expect(view.querySelector('[role="alertdialog"]')).toBeNull()
  expect(Object.keys(editor.state.doc.designSystem!.collections)).toHaveLength(1)
  expect(Object.keys(editor.state.doc.designSystem!.variables)).toEqual(['v0'])
  expect(editor.state.doc.designSystem!.variables.v0.values.Light).toBe('#112233')
  expect(editor.canUndo).toBe(false)

  // Exiting Dev Mode unlocks editing controls
  await act(async () => { setFigmaDevMode(false) })
  expect(newCollectionBtn.disabled).toBe(false)
  expect(deleteVarBtn.disabled).toBe(false)
  expect(colorInput.disabled).toBe(false)
})

test('#6627 defect 3a: Delete/Backspace and multi-row context delete route through reference confirmation dialog', async () => {
  const doc = blank('Variables Delete Guard #6627')
  doc.schemaVersion = 42
  const sys = (doc.designSystem = emptySystem())
  sys.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  sys.activeModes.theme = 'Light'
  sys.variables.vBound = { name: 'Hero/Bg', collection: 'theme', kind: 'color', values: { Light: '#224466' } }
  sys.variables.vAlias = { name: 'Hero/Alias', collection: 'theme', kind: 'color', values: { Light: { alias: 'vBound' } } }
  sys.variables.vFree = { name: 'Unused', collection: 'theme', kind: 'color', values: { Light: '#8899aa' } }

  const hero = node('rectangle', 0, 0, 120, 80)
  hero.name = 'HeroCard'
  hero.fills = [paint('#224466')]
  hero.bindings = { 'fills.0.color': 'vBound' }
  doc.nodes[hero.id] = hero
  doc.pages[0].children = [hero.id]
  doc.prototype = {
    interactions: {
      [hero.id]: [{
        trigger: 'click',
        actions: [{ kind: 'set-variable', targetVariable: 'vBound', value: '#000000' }],
      }],
    },
  }

  const editor = makeEditor(doc)
  const view = await mount(<VariablesPanel editor={editor} onReturnToCanvas={() => {}} />)
  const panel = view.querySelector<HTMLElement>('.variables-panel')!
  const boundRow = view.querySelector<HTMLTableRowElement>('tr[data-variable-id="vBound"]')!
  const freeRow = view.querySelector<HTMLTableRowElement>('tr[data-variable-id="vFree"]')!

  // Single selected bound row + Delete opens confirmation dialog and does NOT delete
  await act(async () => { boundRow.click() })
  await act(async () => {
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
  })
  let dialog = view.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.textContent).toContain('HeroCard')
  expect(dialog.textContent).toContain('别名')
  expect(dialog.textContent).toContain('原型')
  const confirmBtn = () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '确认删除')!
  expect(confirmBtn().disabled).toBe(true)
  expect(editor.state.doc.designSystem!.variables.vBound).toBeTruthy()
  expect(editor.state.doc.nodes[hero.id].bindings?.['fills.0.color']).toBe('vBound')
  expect(editor.state.doc.prototype?.interactions[hero.id]).toHaveLength(1)

  // Cancel and try Backspace on the same row — must also show confirmation dialog
  await act(async () => {
    ;[...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '取消删除')!.click()
  })
  expect(view.querySelector('[role="alertdialog"]')).toBeNull()
  await act(async () => {
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
  })
  dialog = view.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog).not.toBeNull()
  expect(confirmBtn().disabled).toBe(true)
  expect(editor.state.doc.designSystem!.variables.vBound).toBeTruthy()

  // Cancel, select BOTH vBound and vFree, and press Delete — multi-select must also confirm
  await act(async () => {
    ;[...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '取消删除')!.click()
  })
  await act(async () => {
    freeRow.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
  })
  expect(boundRow.getAttribute('data-selected')).toBe('true')
  expect(freeRow.getAttribute('data-selected')).toBe('true')
  await act(async () => {
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
  })
  dialog = view.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.textContent).toContain('Hero/Bg')
  expect(confirmBtn().disabled).toBe(true)
  expect(editor.state.doc.designSystem!.variables.vBound).toBeTruthy()
  expect(editor.state.doc.designSystem!.variables.vFree).toBeTruthy()

  // Explicit "Unbind & delete" succeeds atomically and Undo restores both variables + bindings + prototype
  const beforeForce = editor.state.doc
  await act(async () => {
    dialog.querySelector<HTMLButtonElement>('[data-testid="variables-force-delete"]')!.click()
  })
  expect(view.querySelector('[role="alertdialog"]')).toBeNull()
  expect(editor.state.doc.designSystem!.variables.vBound).toBeUndefined()
  expect(editor.state.doc.designSystem!.variables.vFree).toBeUndefined()
  expect(editor.state.doc.nodes[hero.id].bindings).toBeUndefined()
  expect(editor.state.doc.designSystem!.variables.vAlias.values.Light).toBe('#224466')

  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(beforeForce)
})

test('#6627 defect 3b: force-deleting a middle collection in a >=4-level inheritance chain prunes orphaned ancestor overrides cleanly', () => {
  const doc = blank('4-Level Chain #6627')
  doc.schemaVersion = 42
  const sys = (doc.designSystem = emptySystem())
  sys.collections.gp = { name: 'GP', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  sys.collections.p = {
    name: 'P', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'gp',
    overrides: { vGP: { Dark: '#111111' } },
  }
  sys.collections.c = {
    name: 'C', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'p',
    overrides: { vGP: { Light: '#222222' }, vP: { Light: '#333333' } },
  }
  sys.collections.gc = {
    name: 'GC', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'c',
    overrides: {
      vGP: { Dark: '#444444' },
      vC: { Dark: '#555555' },
    },
  }
  sys.collections.ggc = {
    name: 'GGC', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'gc',
    overrides: {
      vGP: { Light: '#666666' },
      vC: { Light: '#777777' },
      vGC: { Light: '#888888' },
    },
  }
  sys.activeModes = { gp: 'Light', p: 'Light', c: 'Light', gc: 'Light', ggc: 'Light' }
  sys.variables.vGP = { name: 'GP Color', collection: 'gp', kind: 'color', values: { Light: '#000000', Dark: '#010101' } }
  sys.variables.vP = { name: 'P Color', collection: 'p', kind: 'color', values: { Light: '#020202', Dark: '#030303' } }
  sys.variables.vC = { name: 'C Color', collection: 'c', kind: 'color', values: { Light: '#040404', Dark: '#050505' } }
  sys.variables.vGC = { name: 'GC Color', collection: 'gc', kind: 'color', values: { Light: '#060606', Dark: '#070707' } }

  const editor = makeEditor(doc)
  const before = editor.state.doc

  const outcome = editor.change('Force delete P', draft => {
    forceDeleteVariableCollection(draft, 'p')
  })
  expect(outcome.status).toBe('committed')

  const after = editor.state.doc.designSystem!
  expect(after.collections.p).toBeUndefined()
  expect(after.variables.vP).toBeUndefined()
  // Direct child C becomes root and drops its overrides
  expect(after.collections.c.extendsCollectionId).toBeUndefined()
  expect(after.collections.c.overrides).toBeUndefined()
  // GC still extends C: orphaned vGP override pruned, valid vC override preserved
  expect(after.collections.gc.extendsCollectionId).toBe('c')
  expect(after.collections.gc.overrides).toEqual({ vC: { Dark: '#555555' } })
  // GGC still extends GC -> C: orphaned vGP override pruned, valid vC & vGC overrides preserved
  expect(after.collections.ggc.extendsCollectionId).toBe('gc')
  expect(after.collections.ggc.overrides).toEqual({ vC: { Light: '#777777' }, vGC: { Light: '#888888' } })

  expect(() => validateDocument(editor.state.doc)).not.toThrow()
  expect(() => validateCollectionInheritance(after)).not.toThrow()

  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('#6627 defect 4: floating VariablesWorkspace at 1024x700 stays clear of the right inspector', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })

  const header = document.createElement('header')
  header.className = 'editor-header'
  const workspace = document.createElement('main')
  workspace.className = 'editor-workspace'
  const canvas = document.createElement('div')
  canvas.className = 'canvas-workspace'
  const inspector = document.createElement('aside')
  inspector.className = 'properties-workspace'
  workspace.append(canvas, inspector)
  document.body.append(header, workspace)

  const rectOf = (left: number, top: number, width: number, height: number): DOMRect => ({
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,
    toJSON() { return {} },
  })
  vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(rectOf(0, 0, 1024, 40))
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(rectOf(240, 40, 543, 660))
  vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue(rectOf(783, 40, 241, 660))

  const doc = blank('Floating 1024 #6627')
  doc.schemaVersion = 6
  const sys = (doc.designSystem = emptySystem())
  sys.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  sys.activeModes.theme = 'Light'
  const editor = makeEditor(doc)

  await mount(<VariablesWorkspace editor={editor} floating onToggleFloating={() => {}} onClose={() => {}} />)
  const dialog = document.querySelector<HTMLElement>('#variables-workspace')!
  const left = Number.parseFloat(dialog.style.left)
  const top = Number.parseFloat(dialog.style.top)
  const width = Number.parseFloat(dialog.style.width)
  const height = Number.parseFloat(dialog.style.height)

  expect(left).toBeGreaterThanOrEqual(240)
  expect(width).toBeGreaterThanOrEqual(320)
  expect(left + width).toBeLessThanOrEqual(783 - 8)
  expect(top).toBeGreaterThanOrEqual(40)
  expect(top + height).toBeLessThanOrEqual(700 - 8)

  // Resizing wider and then back down to 1024 keeps inspector uncovered
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(rectOf(0, 0, 1440, 40))
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(rectOf(240, 40, 959, 660))
  vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue(rectOf(1199, 40, 241, 660))
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(Number.parseFloat(dialog.style.left) + Number.parseFloat(dialog.style.width)).toBeLessThanOrEqual(1199 - 8)

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
  vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(rectOf(0, 0, 1024, 40))
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(rectOf(240, 40, 543, 660))
  vi.spyOn(inspector, 'getBoundingClientRect').mockReturnValue(rectOf(783, 40, 241, 660))
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  expect(Number.parseFloat(dialog.style.left) + Number.parseFloat(dialog.style.width)).toBeLessThanOrEqual(783 - 8)
})
