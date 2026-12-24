// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { LayoutPanel } from './LayoutPanel'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { Editor } from './engine'
import { applyNodeSizing } from './layout-sizing'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, validateDocument, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import {
  computeGridOccupancy, cycleGridTrack, formatGridTrackPill, gridChildSpanForDrag, gridLayoutOverlay,
  insertGridTrack, removeGridTrack,
} from './canvas-layout-handles'

let root: Root | undefined
let editor: Editor | undefined

function setDomEnvironment() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
}

afterEach(() => {
  if (root) act(() => root!.unmount())
  editor?.dispose()
  root = undefined
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function render(element: ReactNode) {
  setDomEnvironment()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root!.render(element) })
}

function makeEditor(doc: DesignDocument, locale: 'en' | 'zh-CN' = 'zh-CN') {
  interfacePreference.set({ uiMode: 'figma', locale })
  const instance = new Editor(doc)
  editor = instance
  return instance
}

function pointer(target: EventTarget, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
}

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Unidentified', bubbles: true }))
  })
}

async function pressEnter(input: HTMLElement) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

async function choose(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(
    `[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!
  expect(option).not.toBeNull()
  await act(async () => { option.click() })
}

function gridDocument(childrenCount = 5) {
  const doc = blank('Grid #6089')
  doc.schemaVersion = 43
  const grid = node('frame', 0, 0, 300, 200)
  grid.layout = {
    ...defaultLayout(), mode: 'grid', columns: 3, gap: 0, lineGap: 0, padding: [0, 0, 0, 0],
    gridColumns: [{ mode: 'fixed', value: 100 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
    gridRows: [{ mode: 'hug' }, { mode: 'fixed', value: 100 }],
  }
  const children = Array.from({ length: childrenCount }, (_, index) => {
    const child = node('rectangle', (index % 3) * 100, Math.floor(index / 3) * 100, 100, 100)
    child.name = `Cell ${index + 1}`
    doc.nodes[child.id] = child
    return child
  })
  grid.children = children.map(child => child.id)
  doc.nodes[grid.id] = grid
  doc.pages[0].children = [grid.id]
  return { doc, grid, children }
}

function LayoutHarness({ instance, id }: { instance: Editor; id: string }) {
  const state = useSyncExternalStore(instance.subscribe, instance.snapshot)
  return <LayoutPanel editor={instance} node={state.doc.nodes[id]} ids={[id]} />
}

function MultiHarness({ instance }: { instance: Editor }) {
  const state = useSyncExternalStore(instance.subscribe, instance.snapshot)
  const nodes = state.selection.map(id => state.doc.nodes[id]).filter(Boolean)
  return <PendingEditContext.Provider value={instance}>
    <MultiSelectionLayoutControls editor={instance} nodes={nodes} />
  </PendingEditContext.Provider>
}

describe('#6089 Figma Grid canvas interaction and inspector alignment', () => {
  test('track helpers cycle single tracks, insert/remove at an explicit index, and fail closed at limits', () => {
    expect(formatGridTrackPill({ mode: 'fixed', value: 200 })).toBe('200px')
    expect(formatGridTrackPill({ mode: 'flex', value: 1 })).toBe('1fr')
    expect(formatGridTrackPill({ mode: 'hug' })).toBe('Auto')

    const layout = {
      ...defaultLayout(), mode: 'grid' as const, columns: 3, fillRows: false,
      gridColumns: [{ mode: 'fixed' as const, value: 200 }, { mode: 'flex' as const, value: 1 }, { mode: 'hug' as const }],
      gridRows: [{ mode: 'hug' as const }, { mode: 'fixed' as const, value: 80 }],
    }
    const cycledFixed = cycleGridTrack(layout, 'col', 0, 2)
    expect(cycledFixed.gridColumns?.[0]).toMatchObject({ mode: 'flex', value: 1 })
    const cycledFlex = cycleGridTrack(cycledFixed, 'col', 0, 2)
    expect(cycledFlex.gridColumns?.[0]).toMatchObject({ mode: 'hug' })
    const cycledHug = cycleGridTrack(cycledFlex, 'col', 0, 2, [140, 80, 80])
    expect(cycledHug.gridColumns?.[0]).toMatchObject({ mode: 'fixed', value: 140 })

    const inserted = insertGridTrack(layout, 'col', 1, 2)
    expect(inserted.columns).toBe(4)
    expect(inserted.gridColumns?.map(track => formatGridTrackPill(track))).toEqual(['200px', '1fr', '1fr', 'Auto'])
    const removed = removeGridTrack(inserted, 'col', 2, 2)
    expect(removed.columns).toBe(3)
    expect(removed.gridColumns?.map(track => formatGridTrackPill(track))).toEqual(['200px', '1fr', 'Auto'])

    const insertedRow = insertGridTrack(layout, 'row', 0, 2)
    expect(insertedRow.gridRows?.map(track => formatGridTrackPill(track))).toEqual(['Auto', 'Auto', '80px'])
    const removedRow = removeGridTrack(insertedRow, 'row', 1, 2)
    expect(removedRow.gridRows?.map(track => formatGridTrackPill(track))).toEqual(['Auto', '80px'])
    expect(removeGridTrack({ ...layout, columns: 1, gridColumns: undefined }, 'col', 0, 2).columns).toBe(1)
    expect(insertGridTrack({ ...layout, columns: 64, gridColumns: undefined }, 'col', 0, 2).columns).toBe(64)
  })

  test('grid span drag math maps pointer position to the clamped spanned track count', () => {
    const { doc, grid } = gridDocument(1)
    const overlay = gridLayoutOverlay(doc, grid.id, { excludeChildId: grid.children[0] })!
    expect(gridChildSpanForDrag(overlay, 'col', 0, 250)).toBe(3)
    expect(gridChildSpanForDrag(overlay, 'col', 1, 50)).toBe(1)
    expect(gridChildSpanForDrag(overlay, 'row', 0, 100000)).toBe(overlay.rows)
  })

  test('applyNodeSizing deletes cleared alignment keys and keeps the document valid', () => {
    const { doc, children } = gridDocument(2)
    const child = children[0]
    child.sizing = { ...defaultSizing(), justifySelf: 'end', alignSelf: 'center' }
    applyNodeSizing(doc, child, { justifySelf: undefined, alignSelf: undefined })
    expect(Object.hasOwn(child.sizing!, 'justifySelf')).toBe(false)
    expect(Object.hasOwn(child.sizing!, 'alignSelf')).toBe(false)
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('child grid span handles are compact edge controls with localized aria labels and drag cross-track', async () => {
    const { doc, grid, children } = gridDocument(1)
    const child = children[0]
    const instance = makeEditor(doc, 'zh-CN')
    instance.select([child.id])
    await render(<PendingEditContext.Provider value={instance}>
      <CanvasLayoutHandles editor={instance} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
    </PendingEditContext.Provider>)

    expect(document.querySelector('[data-testid="grid-span-col-controls"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="grid-span-row-controls"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="grid-span-col-value"]')).toBeNull()
    expect(document.querySelector('[data-testid="grid-span-row-value"]')).toBeNull()
    expect(document.querySelector('[data-testid="grid-span-col-dec"]')?.getAttribute('aria-label')).toBe('减少列跨度')
    expect(document.querySelector('[data-testid="grid-span-col-inc"]')?.getAttribute('aria-label')).toBe('增加列跨度')
    expect(document.querySelector('[data-testid="grid-span-row-dec"]')?.getAttribute('aria-label')).toBe('减少行跨度')
    expect(document.querySelector('[data-testid="grid-span-row-inc"]')?.getAttribute('aria-label')).toBe('增加行跨度')
    const colInc = document.querySelector<HTMLButtonElement>('[data-testid="grid-span-col-inc"]')!
    expect(colInc.style.transform).toContain('translate3d(100px, 50px, 0)')

    const host = document.querySelector<HTMLDivElement>('.canvas-layout-handles')!
    await act(async () => {
      pointer(colInc, 'pointerdown', 100, 50)
      pointer(host, 'pointermove', 250, 50)
      pointer(host, 'pointerup', 250, 50)
    })
    expect(instance.state.doc.nodes[child.id].sizing?.columnSpan).toBe(3)

    const rowInc = document.querySelector<HTMLButtonElement>('[data-testid="grid-span-row-inc"]')!
    await act(async () => {
      pointer(rowInc, 'pointerdown', 50, 100)
      pointer(host, 'pointermove', 50, 180)
      pointer(host, 'pointerup', 50, 180)
    })
    expect(instance.state.doc.nodes[child.id].sizing?.rowSpan).toBe(2)

    const css = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8')
    expect(css).toContain('.grid-span-control .grid-span-edge-handle{position:absolute;')
    expect(css).toContain('.grid-track-header-anchor{background:transparent!important;')
  })

  test('grid container track header pills cycle track size and insert/remove at a chosen index', async () => {
    const { doc, grid } = gridDocument(2)
    const instance = makeEditor(doc, 'zh-CN')
    instance.select([grid.id])
    await render(<PendingEditContext.Provider value={instance}>
      <CanvasLayoutHandles editor={instance} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
    </PendingEditContext.Provider>)

    expect(document.querySelector('[data-testid="grid-col-track-pill-0"]')?.textContent).toBe('100px')
    expect(document.querySelector('[data-testid="grid-col-track-pill-1"]')?.textContent).toBe('1fr')
    expect(document.querySelector('[data-testid="grid-col-track-pill-2"]')?.textContent).toBe('1fr')
    expect(document.querySelector('[data-testid="grid-row-track-pill-0"]')?.textContent).toBe('Auto')
    expect(document.querySelector('[data-testid="grid-row-track-pill-1"]')?.textContent).toBe('100px')
    expect(document.querySelector('[data-testid="grid-col-track-pill-0"]')?.getAttribute('aria-label')).toContain('列轨道 1')
    expect(document.querySelector('[data-testid="grid-add-col"]')?.getAttribute('aria-label')).toBe('添加网格列')

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-col-track-pill-0"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.gridColumns?.[0]).toMatchObject({ mode: 'flex', value: 1 })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-col-track-pill-0"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.gridColumns?.[0]).toMatchObject({ mode: 'hug' })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-col-track-pill-0"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.gridColumns?.[0].mode).toBe('fixed')

    const beforeInsert = instance.state.doc.nodes[grid.id].layout!.gridColumns!
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-insert-col-1"]')!.click() })
    const afterInsert = instance.state.doc.nodes[grid.id]
    expect(afterInsert.layout?.columns).toBe(4)
    expect(afterInsert.layout?.gridColumns).toHaveLength(4)
    expect(afterInsert.layout?.gridColumns?.[0].mode).toBe(beforeInsert[0].mode)
    expect(afterInsert.layout?.gridColumns?.[1]).toMatchObject({ mode: 'flex', value: 1 })
    expect(afterInsert.layout?.gridColumns?.[2].mode).toBe(beforeInsert[1].mode)
    expect(afterInsert.layout?.gridColumns?.[3].mode).toBe(beforeInsert[2].mode)

    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-remove-col-1"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.columns).toBe(3)
    expect(instance.state.doc.nodes[grid.id].layout?.gridColumns?.[0].mode).toBe(beforeInsert[0].mode)
    expect(instance.state.doc.nodes[grid.id].layout?.gridColumns?.[1].mode).toBe(beforeInsert[1].mode)
    expect(instance.state.doc.nodes[grid.id].layout?.gridColumns?.[2].mode).toBe(beforeInsert[2].mode)

    const beforeAppend = instance.state.doc.nodes[grid.id].layout?.columns
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-add-col"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.columns).toBe((beforeAppend ?? 0) + 1)

    const rowLayout = instance.state.doc.nodes[grid.id].layout!
    const rowCountBefore = rowLayout.gridRows?.length ?? 0
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-row-track-pill-0"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.gridRows?.[0].mode).toBe('fixed')
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-insert-row-0"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.gridRows).toHaveLength(rowCountBefore + 1)
    expect(instance.state.doc.nodes[grid.id].layout?.gridRows?.[0]).toMatchObject({ mode: 'hug' })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="grid-remove-row-0"]')!.click() })
    expect(instance.state.doc.nodes[grid.id].layout?.gridRows).toHaveLength(rowCountBefore)
    expect(instance.state.doc.nodes[grid.id].layout?.gridRows?.[0].mode).toBe('fixed')
  })

  test('grid canvas controls localize to English when the interface language is English', async () => {
    const { doc, grid, children } = gridDocument(1)
    const instance = makeEditor(doc, 'en')
    instance.select([children[0].id])
    await render(<PendingEditContext.Provider value={instance}>
      <CanvasLayoutHandles editor={instance} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />
    </PendingEditContext.Provider>)
    expect(document.querySelector('[data-testid="grid-span-col-inc"]')?.getAttribute('aria-label')).toBe('Increase column span')
    expect(document.querySelector('[data-testid="grid-span-row-dec"]')?.getAttribute('aria-label')).toBe('Decrease row span')

    await act(async () => { instance.select([grid.id]) })
    expect(document.querySelector('[data-testid="grid-add-col"]')?.getAttribute('aria-label')).toBe('Add grid column')
    expect(document.querySelector('[data-testid="grid-remove-col-0"]')?.getAttribute('aria-label')).toBe('Remove this column')
    expect(document.querySelector('[data-testid="grid-col-track-pill-0"]')?.getAttribute('aria-label')).toBe('Column track 1: 100px')
  })

  test('grid container inspector reports actual rows, uses full-width track template fields, and deletes cleared alignment keys', async () => {
    const { doc, grid, children } = gridDocument(5)
    delete grid.layout!.gridRows
    expect(computeGridOccupancy(doc, grid.id).rows).toBe(2)
    const instance = makeEditor(doc, 'en')
    instance.select([grid.id])
    await render(<PendingEditContext.Provider value={instance}><LayoutHarness instance={instance} id={grid.id} /></PendingEditContext.Provider>)

    const rows = document.querySelector<HTMLInputElement>('input[aria-label="Rows"]')!
    expect(rows.value).toBe('2')
    const templateFields = document.querySelector<HTMLElement>('.grid-track-template-fields')!
    expect(templateFields).not.toBeNull()
    expect(templateFields.querySelectorAll('input').length).toBe(2)
    expect(templateFields.querySelector('input[aria-label="Column tracks"]')).not.toBeNull()
    expect(templateFields.querySelector('input[aria-label="Row tracks"]')).not.toBeNull()
    const css = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8')
    expect(css).toContain('.field-grid.grid-track-template-fields { grid-template-columns: minmax(0, 1fr); }')
    const figmaCss = readFileSync(join(process.cwd(), 'src/figma-editor-workspace.css'), 'utf8')
    expect(figmaCss).toContain('.editor-shell[data-ui-mode="figma"] .inspector .field-grid.grid-track-template-fields { grid-template-columns: minmax(0, 1fr); }')

    await setInputValue(rows, '3')
    await pressEnter(rows)
    expect(instance.state.doc.nodes[grid.id].layout?.gridRows).toHaveLength(3)

    await act(async () => { root!.unmount() })
    root = undefined
    await act(async () => { instance.select([children[0].id]) })
    await render(<PendingEditContext.Provider value={instance}><LayoutHarness instance={instance} id={children[0].id} /></PendingEditContext.Provider>)
    await choose('Horizontal cell align', 'end')
    await choose('Vertical cell align', 'center')
    expect(instance.state.doc.nodes[children[0].id].sizing).toMatchObject({ justifySelf: 'end', alignSelf: 'center' })
    await choose('Horizontal cell align', 'auto')
    await choose('Vertical cell align', 'auto')
    expect(Object.hasOwn(instance.state.doc.nodes[children[0].id].sizing!, 'justifySelf')).toBe(false)
    expect(Object.hasOwn(instance.state.doc.nodes[children[0].id].sizing!, 'alignSelf')).toBe(false)
    expect(() => validateDocument(instance.state.doc)).not.toThrow()
  })

  test('multi-selected grid children expose batch cell alignment, starts, and spans with collapsed bounds disclosure', async () => {
    const { doc, grid, children } = gridDocument(2)
    const [first, second] = children
    const instance = makeEditor(doc, 'en')
    instance.select([first.id, second.id])
    await render(<MultiHarness instance={instance} />)

    const disclosure = document.querySelector<HTMLDetailsElement>('details.figma-minmax-disclosure')!
    expect(disclosure.open).toBe(false)
    expect(disclosure.hasAttribute('open')).toBe(false)
    expect(document.querySelector('[data-testid="grid-cell-alignment"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="Horizontal cell align"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="Vertical cell align"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Column span"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Row span"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Column start"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Row start"]')).not.toBeNull()

    await choose('Horizontal cell align', 'end')
    await choose('Vertical cell align', 'center')
    for (const child of [first, second]) {
      expect(instance.state.doc.nodes[child.id].sizing).toMatchObject({ justifySelf: 'end', alignSelf: 'center' })
    }

    const columnSpan = document.querySelector<HTMLInputElement>('input[aria-label="Column span"]')!
    await setInputValue(columnSpan, '2')
    await pressEnter(columnSpan)
    const rowSpan = document.querySelector<HTMLInputElement>('input[aria-label="Row span"]')!
    await setInputValue(rowSpan, '2')
    await pressEnter(rowSpan)
    for (const child of [first, second]) {
      expect(instance.state.doc.nodes[child.id].sizing).toMatchObject({ columnSpan: 2, rowSpan: 2 })
    }

    const columnStart = document.querySelector<HTMLInputElement>('input[aria-label="Column start"]')!
    await setInputValue(columnStart, '2')
    await pressEnter(columnStart)
    for (const child of [first, second]) {
      expect(instance.state.doc.nodes[child.id].sizing?.columnStart).toBe(2)
    }
    await choose('Horizontal cell align', 'auto')
    await choose('Vertical cell align', 'auto')
    for (const child of [first, second]) {
      expect(Object.hasOwn(instance.state.doc.nodes[child.id].sizing!, 'justifySelf')).toBe(false)
      expect(Object.hasOwn(instance.state.doc.nodes[child.id].sizing!, 'alignSelf')).toBe(false)
    }
    expect(() => validateDocument(instance.state.doc)).not.toThrow()
  })

  test('multi-selection grid controls stay hidden for non-grid layers', async () => {
    const doc = blank('Free layers')
    const a = node('rectangle', 0, 0, 80, 40)
    const b = node('rectangle', 100, 0, 80, 40)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const instance = makeEditor(doc, 'en')
    instance.select([a.id, b.id])
    await render(<MultiHarness instance={instance} />)
    expect(document.querySelector('[data-testid="grid-cell-alignment"]')).toBeNull()
    expect(document.querySelector('input[aria-label="Column span"]')).toBeNull()
  })
})
