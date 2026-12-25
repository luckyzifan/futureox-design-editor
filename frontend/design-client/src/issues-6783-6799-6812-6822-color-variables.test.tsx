// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayoutGrid, effect, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {}
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
})

async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

function makeDoc117StyleFixture() {
  const doc = blank('Doc 117 Shared Styles + Color Variable')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())
  sys.collections.col1 = { name: 'Collection', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  sys.activeModes.col1 = 'Light'
  sys.variables.testColorVar = {
    name: '试颜量',
    kind: 'color',
    collection: 'col1',
    values: { Light: '#ffffff', Dark: '#00ccff' },
  }
  sys.variables.altColorVar = {
    name: '辅色',
    kind: 'color',
    collection: 'col1',
    values: { Light: '#22aa66', Dark: '#118844' },
  }
  // Include all shared style kinds to exercise Immer draft validation (repro for #6822).
  sys.styles.paintStyle = { name: '灰色样式', kind: 'paint', value: [paint('#d9d9d9')], strokes: [], effects: [] }
  sys.styles.textStyle = { name: '正文', kind: 'text', value: { fontId: 'default', fontSize: 14, weight: 400, lineHeight: 1.4, letterSpacing: 0, align: 'start' } }
  sys.styles.effectStyle = { name: '阴影样式', kind: 'effect', value: [effect('shadow')] }
  sys.styles.gridStyle = { name: '网格样式', kind: 'grid', value: [defaultLayoutGrid()] }

  const gradRect = node('rectangle', 487.5, 271.93, 25, 328.07)
  gradRect.name = '渐变矩形'
  gradRect.fills = [{
    ...paint('#ff0000', 'linear'),
    angle: 90,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ],
  }]
  gradRect.strokes = [{
    ...stroke('#111111', 2),
    paint: {
      ...paint('#111111', 'linear'),
      angle: 0,
      stops: [
        { offset: 0, color: '#111111' },
        { offset: 1, color: '#999999' },
      ],
    },
  }]
  gradRect.effects = [{ ...effect('shadow'), color: '#172033', opacity: 0.4 }]

  const solidRect = node('rectangle', 633, 0, 654, 90)
  solidRect.name = '矩形 5'
  solidRect.fills = [paint('#ffffff')]
  solidRect.bindings = { 'fills.0.color': 'testColorVar' }

  doc.nodes[gradRect.id] = gradRect
  doc.nodes[solidRect.id] = solidRect
  doc.pages[0].children = [gradRect.id, solidRect.id]
  return { doc, gradRect, solidRect }
}

async function mountInspector(doc: DesignDocument, nodeId: string, uiMode: 'sketch' | 'figma') {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  editor = new Editor(doc)
  editor.select([nodeId])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  function Host() {
    useSyncExternalStore(editor!.subscribe, editor!.snapshot)
    return (
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>
    )
  }
  await act(async () => { root?.render(<Host />); await flush() })
  return { editor, host }
}

function findButton(label: string, container: ParentNode = document) {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    el => el.textContent?.trim() === label || el.getAttribute('aria-label') === label,
  )
}

test('#6783 Sketch gradient 0% stop binds color variable persistently and shows variable name on the stop row', async () => {
  const { doc, gradRect } = makeDoc117StyleFixture()
  const { editor: ed, host: view } = await mountInspector(doc, gradRect.id, 'sketch')

  const fillSection = view.querySelector<HTMLElement>('[data-property-section="fill"]')!
  const stopRow0 = fillSection.querySelectorAll<HTMLElement>('.stop-row')[0]
  expect(stopRow0).toBeTruthy()
  const stopSwatch = stopRow0.querySelector<HTMLButtonElement>('button[aria-label="色标 1"]')!
  await act(async () => { stopSwatch.click(); await flush() })

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  await act(async () => { findButton('颜色变量', dialog)!.click(); await flush() })

  const option = dialog.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="testColorVar"]')!
  expect(option).not.toBeNull()
  await act(async () => { option.click(); await flush() })

  // Binding is saved in authored document AND resolved color is #ffffff.
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['fills.0.stops.0.color']).toBe('testColorVar')
  expect(ed.state.doc.nodes[gradRect.id].fills[0].stops[0].color).toBe('#ffffff')
  expect(ed.state.message).not.toContain('structuredClone')

  // Stop row displays bound variable name instead of bare hex.
  const updatedStopRow0 = view.querySelector<HTMLElement>('[data-property-section="fill"] .stop-row')!
  expect(updatedStopRow0.textContent).toContain('试颜量')
  expect(updatedStopRow0.querySelector('[data-bound-variable="testColorVar"]')).not.toBeNull()

  // Switching collection mode updates the bound stop color live.
  await act(async () => {
    ed.change('switch dark mode', draft => { draft.designSystem!.activeModes.col1 = 'Dark' })
    await flush()
  })
  expect(ed.state.doc.nodes[gradRect.id].fills[0].stops[0].color).toBe('#00ccff')

  // Re-opening stop 0 shows the bound variable quick bar with 解绑, and clicking 解绑 unbinds cleanly.
  const boundSwatch = view.querySelector<HTMLButtonElement>('[data-property-section="fill"] .stop-row button[aria-label="色标 1"]')!
  await act(async () => { boundSwatch.click(); await flush() })
  const reopened = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(reopened.querySelector('[data-testid="color-variable-quick-bar"]')?.textContent).toContain('试颜量')
  await act(async () => { findButton('解绑', reopened)!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['fills.0.stops.0.color']).toBeUndefined()

  // Binding via Sketch footer 应用 button on 颜色变量 tab also binds the stop cleanly.
  await act(async () => { boundSwatch.click(); await flush() })
  const dialog2 = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('颜色变量', dialog2)!.click(); await flush() })
  await act(async () => { findButton('应用', dialog2)!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['fills.0.stops.0.color']).toBe('testColorVar')

  // Manually editing a bound gradient stop color unbinds fills.0.stops.0.color and persists the new color.
  await act(async () => { boundSwatch.click(); await flush() })
  const dialog3 = document.querySelector<HTMLElement>('[role="dialog"]')!
  const hexInput = dialog3.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(hexInput, '#112233')
    hexInput.dispatchEvent(new Event('input', { bubbles: true }))
    hexInput.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
  })
  await act(async () => { findButton('应用', dialog3)!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['fills.0.stops.0.color']).toBeUndefined()
  expect(ed.state.doc.nodes[gradRect.id].fills[0].stops[0].color).toBe('#112233')

  // Stroke gradient 0% stop binds strokes.0.paint.stops.0.color too.
  const strokeSection = view.querySelector<HTMLElement>('[data-property-section="stroke"]')!
  const strokeStopSwatch = strokeSection.querySelector<HTMLButtonElement>('.stop-row button[aria-label="色标 1"]')!
  await act(async () => { strokeStopSwatch.click(); await flush() })
  const strokeDialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('颜色变量', strokeDialog)!.click(); await flush() })
  await act(async () => { strokeDialog.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="testColorVar"]')!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['strokes.0.paint.stops.0.color']).toBe('testColorVar')
  expect(strokeSection.querySelector('.stop-row [data-bound-variable="testColorVar"]')?.textContent).toContain('试颜量')
})

test('#6812 Figma gradient 0% stop binds color variable from Libraries in both inline stop row and GradientPaintDialog', async () => {
  const { doc, gradRect } = makeDoc117StyleFixture()
  const { editor: ed, host: view } = await mountInspector(doc, gradRect.id, 'figma')

  const fillSection = view.querySelector<HTMLElement>('[data-property-section="fill"]')!
  const stopSwatch = fillSection.querySelector<HTMLButtonElement>('.stop-row button[aria-label="色标 1"]')!
  await act(async () => { stopSwatch.click(); await flush() })

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('资料库', dialog)!.click(); await flush() })
  const varSwatch = dialog.querySelector<HTMLButtonElement>('[data-testid="color-library-variables"] button[data-variable-id="testColorVar"]')!
  expect(varSwatch).not.toBeNull()
  await act(async () => { varSwatch.click(); await flush() })

  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['fills.0.stops.0.color']).toBe('testColorVar')
  expect(ed.state.doc.nodes[gradRect.id].fills[0].stops[0].color).toBe('#ffffff')
  const stopRow0 = fillSection.querySelector<HTMLElement>('.stop-row')!
  expect(stopRow0.textContent).toContain('试颜量')
  expect(stopRow0.querySelector('[data-bound-variable="testColorVar"]')).not.toBeNull()

  // Open GradientPaintDialog from the main gradient swatch: stop 0 displays bound variable and exposes 解绑.
  const mainSwatch = fillSection.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
  await act(async () => { mainSwatch.click(); await flush() })
  const gradDialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const gradStopRow0 = gradDialog.querySelector<HTMLElement>('[data-testid="gradient-stop-row"]')!
  expect(gradStopRow0.dataset.boundVariable).toBe('testColorVar')
  expect(gradStopRow0.textContent).toContain('试颜量')
  expect(gradDialog.querySelector('[data-testid="color-variable-quick-bar"]')?.textContent).toContain('试颜量')

  // Switch stop 0 to altColorVar via Libraries inside GradientPaintDialog.
  await act(async () => { findButton('资料库', gradDialog)!.click(); await flush() })
  const altSwatch = gradDialog.querySelector<HTMLButtonElement>('[data-testid="color-library-variables"] button[data-variable-id="altColorVar"]')!
  await act(async () => { altSwatch.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['fills.0.stops.0.color']).toBe('altColorVar')
  expect(ed.state.doc.nodes[gradRect.id].fills[0].stops[0].color).toBe('#22aa66')
})

test('#6799 Figma drop shadow binds color variable from Libraries, shows variable name, preserves binding on outside-click/opacity edit, and unbinds cleanly', async () => {
  const { doc, gradRect } = makeDoc117StyleFixture()
  const { editor: ed, host: view } = await mountInspector(doc, gradRect.id, 'figma')

  const effectsSection = view.querySelector<HTMLElement>('[data-property-section="effects"]')!
  const shadowSwatch = effectsSection.querySelector<HTMLButtonElement>('button[aria-label="阴影颜色"]')!
  expect(shadowSwatch).not.toBeNull()
  await act(async () => { shadowSwatch.click(); await flush() })

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('资料库', dialog)!.click(); await flush() })
  const varSwatch = dialog.querySelector<HTMLButtonElement>('[data-testid="color-library-variables"] button[data-variable-id="testColorVar"]')!
  expect(varSwatch).not.toBeNull()
  await act(async () => { varSwatch.click(); await flush() })

  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['effects.0.color']).toBe('testColorVar')
  expect(ed.state.doc.nodes[gradRect.id].effects[0].color).toBe('#ffffff')
  expect(effectsSection.querySelector('[data-bound-variable="testColorVar"]')?.textContent).toContain('试颜量')

  // Opening and clicking outside without changing color must keep effects.0.color bound.
  await act(async () => { shadowSwatch.click(); await flush() })
  expect(document.querySelector('[data-testid="color-variable-quick-bar"]')?.textContent).toContain('试颜量')
  await act(async () => {
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    await flush()
  })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['effects.0.color']).toBe('testColorVar')

  // Changing ONLY opacity keeps effects.0.color bound.
  await act(async () => { shadowSwatch.click(); await flush() })
  const reopened = document.querySelector<HTMLElement>('[role="dialog"]')!
  const alphaInput = reopened.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(alphaInput, '75')
    alphaInput.dispatchEvent(new Event('input', { bubbles: true }))
    alphaInput.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
  })
  await act(async () => { findButton('应用', reopened)!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['effects.0.color']).toBe('testColorVar')
  expect(ed.state.doc.nodes[gradRect.id].effects[0].opacity).toBeCloseTo(0.75, 5)

  // Detaching removes effects.0.color while retaining #ffffff.
  await act(async () => { shadowSwatch.click(); await flush() })
  const reopened2 = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('解绑', reopened2)!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['effects.0.color']).toBeUndefined()
  expect(ed.state.doc.nodes[gradRect.id].effects[0].color).toBe('#ffffff')

  // Re-bind and manually edit shadow color: unbinds effects.0.color and commits new color.
  await act(async () => { shadowSwatch.click(); await flush() })
  const dialogRebind = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('资料库', dialogRebind)!.click(); await flush() })
  await act(async () => { dialogRebind.querySelector<HTMLButtonElement>('[data-testid="color-library-variables"] button[data-variable-id="testColorVar"]')!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['effects.0.color']).toBe('testColorVar')
  await act(async () => { shadowSwatch.click(); await flush() })
  const dialogManual = document.querySelector<HTMLElement>('[role="dialog"]')!
  const hexField = dialogManual.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(hexField, '#334455')
    hexField.dispatchEvent(new Event('input', { bubbles: true }))
    hexField.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
  })
  await act(async () => { findButton('应用', dialogManual)!.click(); await flush() })
  expect(ed.authoredDocument.nodes[gradRect.id].bindings?.['effects.0.color']).toBeUndefined()
  expect(ed.state.doc.nodes[gradRect.id].effects[0].color).toBe('#334455')
})

test('#6822 Sketch re-clicking color variable on already-bound solid fill with shared styles does not throw structuredClone', async () => {
  const { doc, solidRect } = makeDoc117StyleFixture()
  const { editor: ed, host: view } = await mountInspector(doc, solidRect.id, 'sketch')

  const fillSection = view.querySelector<HTMLElement>('[data-property-section="fill"]')!
  const swatch = fillSection.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!
  await act(async () => { swatch.click(); await flush() })

  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog).not.toBeNull()
  // Confirm Custom tab displays 解绑 for the already-bound solid fill.
  expect(findButton('解绑', dialog)).toBeTruthy()

  // Switch to 颜色变量 tab and re-click 试颜量.
  await act(async () => { findButton('颜色变量', dialog)!.click(); await flush() })
  const option = dialog.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="testColorVar"]')!
  expect(option).not.toBeNull()
  await act(async () => { option.click(); await flush() })

  expect(ed.state.message).not.toContain('structuredClone')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(ed.authoredDocument.nodes[solidRect.id].bindings?.['fills.0.color']).toBe('testColorVar')
  expect(ed.state.doc.nodes[solidRect.id].fills[0].color).toBe('#ffffff')

  // Re-open and switch to altColorVar on the same shared-style document: also succeeds cleanly.
  await act(async () => { swatch.click(); await flush() })
  const dialog2 = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('颜色变量', dialog2)!.click(); await flush() })
  const altOption = dialog2.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="altColorVar"]')!
  await act(async () => { altOption.click(); await flush() })
  expect(ed.state.message).not.toContain('structuredClone')
  expect(ed.authoredDocument.nodes[solidRect.id].bindings?.['fills.0.color']).toBe('altColorVar')
  expect(ed.state.doc.nodes[solidRect.id].fills[0].color).toBe('#22aa66')

  // Sketch shadow on the same shared-style document also binds, shows variable name, and re-clicks without structuredClone error.
  await act(async () => { ed.select([doc.pages[0].children[0]]); await flush() })
  const shadowSwatch = view.querySelector<HTMLButtonElement>('[data-property-section="shadows"] button[aria-label="阴影颜色"]')!
  expect(shadowSwatch).not.toBeNull()
  await act(async () => { shadowSwatch.click(); await flush() })
  const shadowDlg = document.querySelector<HTMLElement>('[role="dialog"]')!
  await act(async () => { findButton('颜色变量', shadowDlg)!.click(); await flush() })
  await act(async () => { shadowDlg.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="testColorVar"]')!.click(); await flush() })
  expect(ed.state.message).not.toContain('structuredClone')
  expect(ed.authoredDocument.nodes[doc.pages[0].children[0]].bindings?.['effects.0.color']).toBe('testColorVar')
  expect(view.querySelector('[data-property-section="shadows"] [data-bound-variable="testColorVar"]')?.textContent).toContain('试颜量')
})
