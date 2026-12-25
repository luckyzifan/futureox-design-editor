// @vitest-environment jsdom
// Regression contracts for issue #5838 (Sketch 2026.4.2 inspector alignment):
// - Frame/Symbol container tints (`sketch-instance-tint` paints) stay out of
//   the editable Fills list; the Tints section keeps owning them.
// - Plain Sketch groups expose no Fills section (their solid fills are Tints).
// - The Sketch multi-select inspector drops the Figma multi shared style
//   picker and offers a Sketch shared layer style menu instead.
// - The Sketch multi-select color-adjust effect card renders its four sliders
//   instead of an empty card.
// - The Sketch multi-select glass card uses Sketch material/tint/0..100
//   optical depth instead of the Figma bevel/splay/raw-depth fields.
// jsdom DOM contracts only: no real Electron window and no native Sketch diff
// (Sketch.app is not installed on this machine).
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { MultiStylePanel } from './MultiStylePanel'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { splitColorAlpha } from './ColorPickerPopover'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  if (!('ResizeObserver' in globalThis)) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class { observe() {} unobserve() {} disconnect() {} },
    })
  }
  host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = 'sketch'
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  workspace.append(content)
  host.append(workspace)
  document.body.append(host)
  root = createRoot(content)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function makeEditor(doc = blank('5838')) {
  editor?.dispose()
  editor = new Editor(doc)
  return editor
}

async function renderInspector(ed: Editor, id: string) {
  ed.select([id])
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <Inspector editor={ed} />
      </PendingEditContext.Provider>,
    )
  })
}

/** The Inspector re-renders from the editor snapshot and passes fresh node
 * snapshots to MultiSelectionInspector; mirror that so labels follow edits. */
function MultiInspectorHarness({ editor, ids }: { editor: Editor; ids: string[] }) {
  const { doc } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return <MultiSelectionInspector editor={editor} nodes={nodes} />
}

async function renderMultiInspector(ed: Editor, ids: string[]) {
  ed.select(ids)
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <MultiInspectorHarness editor={ed} ids={ids} />
      </PendingEditContext.Provider>,
    )
  })
}

async function renderMultiPanel(ed: Editor, field: 'fills' | 'strokes' | 'effects', ids: string[]) {
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <MultiStylePanel editor={ed} nodes={ids.map(id => ed.state.doc.nodes[id]).filter(Boolean)} field={field} />
      </PendingEditContext.Provider>,
    )
  })
}

function click(element: Element | null) {
  expect(element).toBeTruthy()
  act(() => { (element as HTMLElement).click() })
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  if (el instanceof HTMLInputElement) el.dispatchEvent(new Event('change', { bubbles: true }))
}

function commitNumber(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    setInputValue(input, value)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

function pickMultiEffect(editor: Editor, label: string) {
  click(host!.querySelector<HTMLButtonElement>('[data-testid="multi-effect-add"]'))
  const option = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="multi-effect-add-menu"] [role="option"]')]
    .find(element => element.textContent?.includes(label))
  click(option ?? null)
}

test('#5838 frame tint stays out of the editable fills list', async () => {
  const doc = blank('Frame tint fill leak')
  const frame = node('frame', 0, 0, 200, 120)
  frame.fills = [
    { ...paint('#F97316', 'linear'), angle: 0, stops: [
      { offset: 0, color: '#F97316' },
      { offset: 1, color: '#EC4899' },
    ] },
    { ...paint('#007AFF'), id: 'sketch-instance-tint' },
  ]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, frame.id)

  const fills = host!.querySelector<HTMLElement>('[data-property-section="fill"]')
  expect(fills).toBeTruthy()
  // The tint placeholder must not surface a second editable fill row...
  expect(fills!.textContent).not.toContain('填充2')
  // ...and its color must not appear in the fills editor.
  expect(fills!.querySelector('[data-color="#007aff"]')).toBeNull()
  expect(fills!.textContent!.toLowerCase()).not.toContain('#007aff')
  // The gradient background remains the single editable fill row.
  expect(fills!.textContent).toContain('填充1')
  expect(fills!.textContent).toContain('#F97316')
  expect(fills!.querySelectorAll('.paint-color-row')).toHaveLength(1)

  // The Tints section still owns the tint placeholder with its color control.
  const tints = host!.querySelector<HTMLElement>('[data-property-section="tints"]')
  expect(tints).toBeTruthy()
  expect(tints!.querySelector('button[aria-label="色调颜色"]')?.getAttribute('data-color')).toBe('#007aff')
})

test('#5838 frame tint edits keep working when the fill list is edited', async () => {
  const doc = blank('Frame tint fill edit isolation')
  const frame = node('frame', 0, 0, 200, 120)
  frame.fills = [
    { ...paint('#F97316'), id: 'bg-fill' },
    { ...paint('#007AFF'), id: 'sketch-instance-tint' },
  ]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, frame.id)
  const fills = host!.querySelector<HTMLElement>('[data-property-section="fill"]')!
  expect(fills).toBeTruthy()
  // Only the background fill row offers the delete action in the fills list;
  // removing it must leave the tint untouched in the model and the Tints UI.
  const removeButtons = [...fills.querySelectorAll<HTMLButtonElement>('.mini-actions button[title="删除"]')]
  expect(removeButtons).toHaveLength(1)
  click(removeButtons[0])
  const stored = ed.state.doc.nodes[frame.id].fills
  expect(stored).toHaveLength(1)
  expect(stored[0].id).toBe('sketch-instance-tint')
  expect(stored[0].color.toLowerCase()).toBe('#007aff')
  const tints = host!.querySelector<HTMLElement>('[data-property-section="tints"]')
  expect(tints!.querySelector('button[aria-label="色调颜色"]')?.getAttribute('data-color')).toBe('#007aff')
})

test('#5838 plain Sketch group has no fills section (tints own its solid fills)', async () => {
  const doc = blank('Plain group fills')
  const group = node('group', 0, 0, 100, 100)
  group.fills = [{ ...paint('#007AFF'), id: 'group-tint' }]
  const child = node('rectangle', 0, 0, 40, 40)
  doc.nodes[group.id] = group
  doc.nodes[child.id] = child
  group.children = [child.id]
  doc.pages[0].children = [group.id]
  const ed = makeEditor(doc)
  await renderInspector(ed, group.id)
  // Sketch groups have no Fills of their own; the Tints section covers them.
  expect(host!.querySelector('[data-property-section="fill"]')).toBeNull()
  expect(host!.querySelector('[data-property-section="tints"]')).toBeTruthy()

  // The Figma layout keeps its existing fills section for groups.
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={ed}>
        <Inspector editor={ed} />
      </PendingEditContext.Provider>,
    )
  })
  expect(host!.querySelector('[data-property-section="fill"]')).toBeTruthy()
})

test('#5838 sketch multi-select drops the Figma style picker and offers a layer style menu', async () => {
  const doc = blank('Sketch multi style picker')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const ed = makeEditor(doc)
  await renderMultiInspector(ed, [a.id, b.id])
  // No Figma four-dot shared style triggers may leak into the Sketch layout.
  for (const field of ['fills', 'strokes', 'effects'] as const) {
    expect(host!.querySelector(`[data-testid="shared-style-trigger-${field}"]`)).toBeNull()
  }
  expect(host!.querySelector('[data-testid="linked-style-fills"]')).toBeNull()
  // The Sketch shared layer style menu is present exactly once.
  const trigger = host!.querySelector<HTMLButtonElement>('button[data-testid="multi-sketch-layer-style-select"]')
  expect(trigger).toBeTruthy()
  expect(host!.querySelectorAll('[data-testid="multi-sketch-layer-style-select"]')).toHaveLength(1)
  expect(trigger!.getAttribute('aria-label')).toBe('图层样式')
})

test('#5838 sketch multi layer style menu applies and detaches a shared style', async () => {
  const doc = blank('Sketch multi layer style apply')
  doc.schemaVersion = 12
  const { emptySystem } = await import('./design-system')
  const system = doc.designSystem = emptySystem()
  system.styles['style-1'] = {
    kind: 'paint',
    name: 'Brand Card',
    value: [{ ...paint('#1122ff'), id: 'style-fill' }],
    strokes: [],
    effects: [],
  }
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const ed = makeEditor(doc)
  await renderMultiInspector(ed, [a.id, b.id])
  const trigger = host!.querySelector<HTMLButtonElement>('button[data-testid="multi-sketch-layer-style-select"]')
  expect(trigger).toBeTruthy()
  const pickOption = (label: string) => {
    click(trigger!)
    const option = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="multi-sketch-layer-style-menu"] [role="option"]')]
      .find(element => element.textContent?.includes(label))
    expect(option, `${label} option`).toBeTruthy()
    click(option!)
  }
  pickOption('Brand Card')
  for (const id of [a.id, b.id]) {
    const target = ed.state.doc.nodes[id]
    expect(target.styleRefs?.fills).toBe('style-1')
    expect(target.fills[0].color.toLowerCase()).toBe('#1122ff')
  }
  pickOption('无图层样式')
  for (const id of [a.id, b.id]) {
    expect(ed.state.doc.nodes[id].styleRefs?.fills).toBeUndefined()
  }
})

test('#5838 sketch multi color adjust card renders the four sliders', async () => {
  const doc = blank('Sketch multi color adjust')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const ed = makeEditor(doc)
  await renderMultiPanel(ed, 'effects', [a.id, b.id])
  pickMultiEffect(ed, '颜色调整')
  for (const id of [a.id, b.id]) {
    const effects = ed.state.doc.nodes[id].effects
    expect(effects[0].kind).toBe('color-controls')
    expect(effects[0].colorControls).toBeTruthy()
  }
  await renderMultiPanel(ed, 'effects', [a.id, b.id])
  const card = [...host!.querySelectorAll<HTMLElement>('.property-card')]
    .find(element => element.textContent?.includes('颜色调整'))
  expect(card).toBeTruthy()
  // The card is not blank: hue/saturation/brightness/contrast controls exist.
  const inputs = [...card!.querySelectorAll<HTMLInputElement>('input')]
    .filter(input => input.type !== 'checkbox')
  expect(inputs.length).toBeGreaterThanOrEqual(4)
  for (const label of ['色相', '饱和度', '亮度', '对比度']) {
    expect(card!.textContent).toContain(label)
  }
  // Editing a slider writes the shared colorControls value.
  const saturation = card!.querySelector<HTMLInputElement>('input[aria-label*="饱和度"]')!
  expect(saturation).toBeTruthy()
  commitNumber(saturation, '2')
  for (const id of [a.id, b.id]) {
    expect(ed.state.doc.nodes[id].effects[0].colorControls?.saturation).toBe(2)
  }
})

test('#5838 sketch multi glass card uses Sketch material, tint and 0..100 depth', async () => {
  const doc = blank('Sketch multi glass')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const ed = makeEditor(doc)
  await renderMultiPanel(ed, 'effects', [a.id, b.id])
  pickMultiEffect(ed, '玻璃')
  for (const id of [a.id, b.id]) {
    expect(ed.state.doc.nodes[id].effects[0].kind).toBe('glass')
    expect(ed.state.doc.nodes[id].effects[0].glass?.material).toBe('clear')
  }
  await renderMultiPanel(ed, 'effects', [a.id, b.id])
  const card = [...host!.querySelectorAll<HTMLElement>('.property-card')]
    .find(element => element.textContent?.includes('玻璃'))
  expect(card).toBeTruthy()
  // No Figma-only glass parameters in the Sketch layout.
  expect(card!.textContent).not.toContain('倒角宽度')
  expect(card!.textContent).not.toContain('光线扩散')
  // Sketch material menu with Clear/Tinted/Custom.
  const material = card!.querySelector<HTMLButtonElement>('button[data-testid="multi-sketch-glass-material"]')
  expect(material).toBeTruthy()
  click(material)
  const optionValues = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="玻璃材质"] [role="option"]')].map(option => option.dataset.value)
  click(material)
  expect(optionValues).toEqual(['clear', 'tinted', 'custom'])
  // Depth uses the Sketch 0..100 optical scale, not the raw 1..1000 unit.
  const depth = card!.querySelector<HTMLInputElement>('input[aria-label="效果 1 深度"]')
  expect(depth).toBeTruthy()
  commitNumber(depth!, '50')
  for (const id of [a.id, b.id]) {
    // 50 on the 0..100 optical scale maps to the 16px document unit (0.5 * 16 = 8).
    expect(ed.state.doc.nodes[id].effects[0].glass?.depth).toBeCloseTo(8, 5)
  }
  // Tinted material authors a translucent tint, not a Figma parameter set.
  click(material)
  click(document.querySelector('[role="listbox"][aria-label="玻璃材质"] [role="option"][data-value="tinted"]'))
  for (const id of [a.id, b.id]) {
    const glass = ed.state.doc.nodes[id].effects[0].glass
    expect(glass?.material).toBe('tinted')
    expect(glass?.tintColor).toBeTruthy()
    expect(Number(splitColorAlpha(glass!.tintColor!).opacity)).toBeGreaterThan(0)
    expect(glass?.bevelSize).toBeUndefined()
  }
})
