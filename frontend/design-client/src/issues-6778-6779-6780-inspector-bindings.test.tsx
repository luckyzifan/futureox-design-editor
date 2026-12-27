// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayoutGrid, defaultTextStyle, effect, node, paint, stroke, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { applySharedStyleInDraft } from './shared-style-apply'
import { insertInstance, stampKeys } from './components'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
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

async function commitInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flush()
  })
}

async function mountMulti(doc: DesignDocument, ids: string[]) {
  editor = new Editor(doc)
  editor.select(ids)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  function Host() {
    const state = useSyncExternalStore(editor!.subscribe, editor!.snapshot)
    const nodes = state.selection.map(id => state.doc.nodes[id]).filter(Boolean)
    return (
      <PendingEditContext.Provider value={editor!}>
        <MultiSelectionInspector editor={editor!} nodes={nodes} />
      </PendingEditContext.Provider>
    )
  }
  await act(async () => {
    root?.render(<Host />)
    await flush()
  })
  return { editor, host }
}

function makeBoundMultiDoc() {
  const doc = blank('Issue 6780 MultiSelection')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())
  sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.tokens = 'Default'
  sys.variables.boxW = { name: 'BoxW', kind: 'number', collection: 'tokens', values: { Default: 120 } }
  sys.variables.boxH = { name: 'BoxH', kind: 'number', collection: 'tokens', values: { Default: 160 } }
  sys.variables.boxOp = { name: 'BoxOp', kind: 'number', collection: 'tokens', values: { Default: 0.5 } }
  sys.variables.boxRad = { name: 'BoxRad', kind: 'number', collection: 'tokens', values: { Default: 8 } }
  sys.variables.brandFill = { name: 'BrandFill', kind: 'color', collection: 'tokens', values: { Default: '#ff0000' } }
  sys.variables.strokeW = { name: 'StrokeW', kind: 'number', collection: 'tokens', values: { Default: 4 } }
  sys.variables.topStroke = { name: 'TopStroke', kind: 'number', collection: 'tokens', values: { Default: 6 } }
  sys.variables.shadowBlur = { name: 'ShadowBlur', kind: 'number', collection: 'tokens', values: { Default: 12 } }
  sys.variables.shadowColor = { name: 'ShadowColor', kind: 'color', collection: 'tokens', values: { Default: '#222222' } }
  sys.variables.gapVar = { name: 'GapVar', kind: 'number', collection: 'tokens', values: { Default: 32 } }
  sys.variables.padVar = { name: 'PadVar', kind: 'number', collection: 'tokens', values: { Default: 40 } }

  const makeBox = (name: string, x: number) => {
    const r = node('rectangle', x, 0, 120, 160)
    r.name = name
    r.opacity = 0.5
    r.radii = [8, 8, 8, 8]
    r.fills = [paint('#ff0000')]
    r.strokes = [stroke('#000000', 4)]
    r.strokeWeights = [6, 4, 4, 4]
    r.effects = [{ ...effect('shadow'), radius: 12, color: '#222222' }]
    r.bindings = {
      width: 'boxW',
      height: 'boxH',
      opacity: 'boxOp',
      'radii.0': 'boxRad',
      'fills.0.color': 'brandFill',
      'strokes.0.width': 'strokeW',
      'strokeWeights.0': 'topStroke',
      'effects.0.radius': 'shadowBlur',
      'effects.0.color': 'shadowColor',
    }
    return r
  }

  const b1 = makeBox('MultiBox1', 0)
  const b2 = makeBox('MultiBox2', 200)
  doc.nodes[b1.id] = b1
  doc.nodes[b2.id] = b2
  doc.pages[0].children = [b1.id, b2.id]
  return { doc, b1, b2 }
}

test('#6780 MultiSelectionInspector and MultiStylePanel batch edits unbind conflicting variables cleanly', async () => {
  const { doc, b1, b2 } = makeBoundMultiDoc()
  const { editor: ed, host: view } = await mountMulti(doc, [b1.id, b2.id])

  // 1. Width (120 -> 260)
  const wInput = view.querySelector<HTMLInputElement>('input[aria-label="W"]')
  expect(wInput).not.toBeNull()
  await commitInput(wInput!, '260')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].width).toBe(260)
    expect(ed.authoredDocument.nodes[id].bindings?.width).toBeUndefined()
  }

  // 2. Height (160 -> 80)
  const hInput = view.querySelector<HTMLInputElement>('input[aria-label="H"]')
  expect(hInput).not.toBeNull()
  await commitInput(hInput!, '80')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].height).toBe(80)
    expect(ed.authoredDocument.nodes[id].bindings?.height).toBeUndefined()
  }

  // 3. Opacity (50% -> 90%)
  const opInput = view.querySelector<HTMLInputElement>('input[aria-label="透明度 %"]')
  expect(opInput).not.toBeNull()
  await commitInput(opInput!, '90')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].opacity).toBeCloseTo(0.9, 5)
    expect(ed.authoredDocument.nodes[id].bindings?.opacity).toBeUndefined()
  }

  // 4. Uniform corner radius (8 -> 24): must NOT tear into [8, 24, 24, 24]
  const radInput = view.querySelector<HTMLInputElement>('input[aria-label="圆角"]')
  expect(radInput).not.toBeNull()
  await commitInput(radInput!, '24')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].radii).toEqual([24, 24, 24, 24])
    expect(ed.authoredDocument.nodes[id].bindings?.['radii.0']).toBeUndefined()
  }

  // 5. Fill color (#ff0000 -> #00ff00)
  const fillHex = view.querySelector<HTMLInputElement>('input[aria-label="填充 1 颜色"]')
  expect(fillHex).not.toBeNull()
  await commitInput(fillHex!, '00FF00')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].fills[0].color).toBe('#00ff00')
    expect(ed.authoredDocument.nodes[id].bindings?.['fills.0.color']).toBeUndefined()
  }

  // 6. Stroke width (4 -> 12)
  const strokeWInput = view.querySelector<HTMLInputElement>('input[aria-label="描边 1 粗细"]')
  expect(strokeWInput).not.toBeNull()
  await commitInput(strokeWInput!, '12')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].strokes[0].width).toBe(12)
    expect(ed.authoredDocument.nodes[id].bindings?.['strokes.0.width']).toBeUndefined()
  }

  // 7. Individual top stroke weight (6 -> 14)
  const topStrokeInput = view.querySelector<HTMLInputElement>('input[aria-label="描边 1 上边粗细"]')
  expect(topStrokeInput).not.toBeNull()
  await commitInput(topStrokeInput!, '14')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].strokeWeights?.[0]).toBe(14)
    expect(ed.authoredDocument.nodes[id].bindings?.['strokeWeights.0']).toBeUndefined()
  }

  // 8. Shadow blur (12 -> 28) and shadow color (#222222 -> #00aa55)
  const blurInput = view.querySelector<HTMLInputElement>('input[aria-label="效果 1 模糊"]')
  expect(blurInput).not.toBeNull()
  await commitInput(blurInput!, '28')
  const shadowColorInput = view.querySelector<HTMLInputElement>('input[aria-label="效果 1 阴影颜色"]')
  expect(shadowColorInput).not.toBeNull()
  await commitInput(shadowColorInput!, '#00aa55')
  for (const id of [b1.id, b2.id]) {
    expect(ed.state.doc.nodes[id].effects[0].radius).toBe(28)
    expect(ed.state.doc.nodes[id].effects[0].color).toBe('#00aa55')
    expect(ed.authoredDocument.nodes[id].bindings?.['effects.0.radius']).toBeUndefined()
    expect(ed.authoredDocument.nodes[id].bindings?.['effects.0.color']).toBeUndefined()
  }
})

test('#6780 MultiStylePanel gradient stop and MultiSelectionInspector typography/independent corners unbind cleanly', async () => {
  const doc = blank('Issue 6780 Gradient + Text + Independent Corners')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())
  sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.tokens = 'Default'
  sys.variables.stopColor = { name: 'StopColor', kind: 'color', collection: 'tokens', values: { Default: '#ff0000' } }
  sys.variables.rad0 = { name: 'Rad0', kind: 'number', collection: 'tokens', values: { Default: 8 } }
  sys.variables.rad1 = { name: 'Rad1', kind: 'number', collection: 'tokens', values: { Default: 12 } }
  sys.variables.fontSz = { name: 'FontSz', kind: 'number', collection: 'tokens', values: { Default: 20 } }
  sys.variables.fontW = { name: 'FontW', kind: 'number', collection: 'tokens', values: { Default: 700 } }

  const mkGradBox = (x: number) => {
    const r = node('rectangle', x, 0, 100, 80)
    r.radii = [8, 12, 4, 4]
    r.fills = [{ ...paint('#ff0000', 'linear'), angle: 90, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
    r.bindings = { 'fills.0.stops.0.color': 'stopColor', 'radii.0': 'rad0', 'radii.1': 'rad1' }
    return r
  }
  const g1 = mkGradBox(0)
  const g2 = mkGradBox(140)
  const mkText = (x: number) => {
    const t = node('text', x, 120, 120, 30)
    t.text = 'Hi'
    t.fontSize = 20
    t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 700, lineHeight: 1.35, letterSpacing: 0, align: 'start' }
    t.bindings = { fontSize: 'fontSz', 'textStyle.weight': 'fontW' }
    return t
  }
  const t1 = mkText(0)
  const t2 = mkText(140)
  for (const n of [g1, g2, t1, t2]) {
    doc.nodes[n.id] = n
    doc.pages[0].children.push(n.id)
  }

  const { editor: ed, host: view } = await mountMulti(doc, [g1.id, g2.id])
  const stopInput = view.querySelector<HTMLInputElement>('input[aria-label="填充 1 色标 1"]')!
  expect(stopInput).not.toBeNull()
  await commitInput(stopInput, '#00ff00')
  const topRightInput = view.querySelector<HTMLInputElement>('input[aria-label="右上"]')!
  expect(topRightInput).not.toBeNull()
  await commitInput(topRightInput, '22')
  for (const id of [g1.id, g2.id]) {
    expect(ed.state.doc.nodes[id].fills[0].stops[0].color).toBe('#00ff00')
    expect(ed.authoredDocument.nodes[id].bindings?.['fills.0.stops.0.color']).toBeUndefined()
    expect(ed.state.doc.nodes[id].radii[1]).toBe(22)
    expect(ed.authoredDocument.nodes[id].bindings?.['radii.1']).toBeUndefined()
    // Editing independent top-right keeps unrelated top-left binding intact.
    expect(ed.authoredDocument.nodes[id].bindings?.['radii.0']).toBe('rad0')
  }

  await act(async () => { ed.select([t1.id, t2.id]); await flush() })
  await commitInput(view.querySelector<HTMLInputElement>('input[aria-label="字号"]')!, '28')
  await commitInput(view.querySelector<HTMLInputElement>('input[aria-label="字重"]')!, '500')
  for (const id of [t1.id, t2.id]) {
    expect(ed.state.doc.nodes[id].fontSize).toBe(28)
    expect(ed.state.doc.nodes[id].textStyle?.weight).toBe(500)
    expect(ed.authoredDocument.nodes[id].bindings).toBeUndefined()
  }
})

test('#6780 MultiSelectionLayoutControls batch gap and padding edits unbind layout variables', async () => {
  const doc = blank('Issue 6780 AutoLayout')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())
  sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.tokens = 'Default'
  sys.variables.gapVar = { name: 'GapVar', kind: 'number', collection: 'tokens', values: { Default: 32 } }
  sys.variables.padTop = { name: 'PadTop', kind: 'number', collection: 'tokens', values: { Default: 40 } }
  sys.variables.padRight = { name: 'PadRight', kind: 'number', collection: 'tokens', values: { Default: 24 } }

  const makeFrame = (x: number) => {
    const f = node('frame', x, 0, 200, 120)
    f.layout = { mode: 'horizontal', gap: 32, lineGap: 0, padding: [40, 24, 40, 24], align: 'start', justify: 'start', wrap: false, columns: 1, fillRows: false }
    f.bindings = {
      'layout.gap': 'gapVar',
      'layout.padding.0': 'padTop',
      'layout.padding.1': 'padRight',
    }
    return f
  }
  const f1 = makeFrame(0)
  const f2 = makeFrame(240)
  doc.nodes[f1.id] = f1
  doc.nodes[f2.id] = f2
  doc.pages[0].children = [f1.id, f2.id]

  const { editor: ed, host: view } = await mountMulti(doc, [f1.id, f2.id])
  await commitInput(view.querySelector<HTMLInputElement>('input[aria-label="项目间距"]')!, '12')
  await commitInput(view.querySelector<HTMLInputElement>('input[aria-label="垂直内边距"]')!, '16')
  await commitInput(view.querySelector<HTMLInputElement>('input[aria-label="水平内边距"]')!, '10')

  for (const id of [f1.id, f2.id]) {
    expect(ed.state.doc.nodes[id].layout?.gap).toBe(12)
    expect(ed.state.doc.nodes[id].layout?.padding).toEqual([16, 10, 16, 10])
    expect(ed.authoredDocument.nodes[id].bindings).toBeUndefined()
  }
})

test('#6779 LayoutGuidePanel removes bound grids cleanly, avoids hijacking next grid, and clears sectionSize on stretch', async () => {
  const doc = blank('Issue 6779 LayoutGuide')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())
  sys.collections.tokens = { name: 'Tokens', modes: ['Default'], defaultMode: 'Default' }
  sys.activeModes.tokens = 'Default'
  sys.variables.gridRed = { name: 'GridRed', kind: 'color', collection: 'tokens', values: { Default: '#ff0000' } }
  sys.variables.gridGutter = { name: 'GridGutter', kind: 'number', collection: 'tokens', values: { Default: 40 } }
  sys.variables.gridSec = { name: 'GridSec', kind: 'number', collection: 'tokens', values: { Default: 40 } }
  sys.variables.gridCount = { name: 'GridCount', kind: 'number', collection: 'tokens', values: { Default: 6 } }
  sys.styles.clean12 = {
    name: 'Clean 12-Col',
    kind: 'grid',
    value: [{ ...defaultLayoutGrid(), axis: 'column', alignment: 'stretch', count: 12, gutter: 16, margin: 0, color: '#00aa55', opacity: 0.15 }],
  }

  // Case 1: Deleting bound grid 0 with unbound green grid 1 must NOT reject or hijack grid 1's color.
  const frame = node('frame', 0, 0, 300, 200)
  frame.layoutGrids = [
    { ...defaultLayoutGrid(), axis: 'column', alignment: 'start', count: 6, sectionSize: 40, gutter: 40, margin: 0, color: '#ff0000', opacity: 0.15 },
    { ...defaultLayoutGrid(), axis: 'row', alignment: 'stretch', count: 4, gutter: 12, margin: 0, color: '#00ff00', opacity: 0.15 },
  ]
  frame.bindings = {
    'layoutGrids.0.color': 'gridRed',
    'layoutGrids.0.gutterSize': 'gridGutter',
    'layoutGrids.0.sectionSize': 'gridSec',
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]

  editor = new Editor(doc)
  editor.select([frame.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  function Host() {
    const state = useSyncExternalStore(editor!.subscribe, editor!.snapshot)
    const current = state.doc.nodes[frame.id]
    return (
      <PendingEditContext.Provider value={editor!}>
        {current && <LayoutGuidePanel editor={editor!} frame={current} ids={[frame.id]} compact />}
      </PendingEditContext.Provider>
    )
  }
  await act(async () => { root?.render(<Host />); await flush() })

  const removeButtons = [...host.querySelectorAll<HTMLButtonElement>('button[title="移除网格"]')]
  expect(removeButtons).toHaveLength(2)
  await act(async () => { removeButtons[0].click(); await flush() })

  const afterRemove = editor.state.doc.nodes[frame.id]
  expect(afterRemove.layoutGrids).toHaveLength(1)
  expect(afterRemove.layoutGrids?.[0].axis).toBe('row')
  expect(afterRemove.layoutGrids?.[0].color).toBe('#00ff00')
  expect(editor.authoredDocument.nodes[frame.id].bindings).toBeUndefined()

  // Case 2: Deleting grid 0 shifts surviving grid 1 bindings down to index 0, and switching Start -> Stretch clears sectionSize binding while keeping count binding.
  await act(async () => {
    editor?.change('seed two bound grids', draft => {
      const target = draft.nodes[frame.id]
      target.layoutGrids = [
        { ...defaultLayoutGrid(), axis: 'column', alignment: 'start', count: 6, sectionSize: 40, gutter: 20, margin: 0, color: '#ff0000', opacity: 0.15 },
        { ...defaultLayoutGrid(), axis: 'column', alignment: 'start', count: 6, sectionSize: 40, gutter: 20, margin: 0, color: '#ff0000', opacity: 0.15 },
      ]
      target.bindings = {
        'layoutGrids.0.color': 'gridRed',
        'layoutGrids.1.sectionSize': 'gridSec',
        'layoutGrids.1.count': 'gridCount',
      }
    })
    await flush()
  })
  const removeTwo = [...host.querySelectorAll<HTMLButtonElement>('button[title="移除网格"]')]
  expect(removeTwo).toHaveLength(2)
  await act(async () => { removeTwo[0].click(); await flush() })
  expect(editor.state.doc.nodes[frame.id].layoutGrids).toHaveLength(1)
  expect(editor.authoredDocument.nodes[frame.id].bindings).toEqual({
    'layoutGrids.0.sectionSize': 'gridSec',
    'layoutGrids.0.count': 'gridCount',
  })

  // Open grid settings popover and switch alignment Start -> Stretch.
  const trigger = host.querySelector<HTMLButtonElement>('.layout-guide-trigger')!
  await act(async () => { trigger.click(); await flush() })
  const alignTrigger = document.body.querySelector<HTMLButtonElement>('button[aria-label="网格对齐"]')!
  await act(async () => { alignTrigger.click(); await flush() })
  const stretchOpt = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(el => el.textContent?.trim() === '拉伸')!
  await act(async () => { stretchOpt.click(); await flush() })

  const afterStretch = editor.state.doc.nodes[frame.id]
  expect(afterStretch.layoutGrids?.[0].alignment).toBe('stretch')
  expect(afterStretch.layoutGrids?.[0].sectionSize).toBeUndefined()
  expect(editor.authoredDocument.nodes[frame.id].bindings?.['layoutGrids.0.sectionSize']).toBeUndefined()
  expect(editor.authoredDocument.nodes[frame.id].bindings?.['layoutGrids.0.count']).toBe('gridCount')

  // Switching axis Column -> Uniform clears count/gutterSize/offset bindings cleanly.
  const axisTrigger = document.body.querySelector<HTMLButtonElement>('button[aria-label="网格方向"]')!
  await act(async () => { axisTrigger.click(); await flush() })
  const uniformOpt = document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="网格方向"] [role="option"][data-value="uniform"]')!
  await act(async () => { uniformOpt.click(); await flush() })
  expect(editor.state.doc.nodes[frame.id].layoutGrids?.[0].axis).toBe('uniform')
  expect(editor.state.doc.nodes[frame.id].layoutGrids?.[0].count).toBe(0)
  expect(editor.authoredDocument.nodes[frame.id].bindings?.['layoutGrids.0.count']).toBeUndefined()

  // Deleting the sole bound layout grid succeeds (0 grids remaining, no kernel rejection).
  await act(async () => {
    editor?.change('bind sole grid', draft => {
      draft.nodes[frame.id].bindings = { 'layoutGrids.0.color': 'gridRed' }
    })
    await flush()
  })
  await act(async () => { host!.querySelector<HTMLButtonElement>('button[title="移除网格"]')!.click(); await flush() })
  expect(editor.state.doc.nodes[frame.id].layoutGrids).toBeUndefined()
  expect(editor.state.doc.nodes[frame.id].layoutGrid).toBeUndefined()
  expect(editor.authoredDocument.nodes[frame.id].bindings).toBeUndefined()

  // Case 3: sharedStyleTargetsField clears conflicting layoutGrids.* bindings (both 2-grid and 1-grid cases).
  let applyRes: ReturnType<Editor['change']> | undefined
  await act(async () => {
    applyRes = editor?.change('apply clean grid style', draft => {
      const target = draft.nodes[frame.id]
      target.layoutGrids = [
        { ...defaultLayoutGrid(), axis: 'column', count: 6, gutter: 40, color: '#ff0000', opacity: 0.15 },
        { ...defaultLayoutGrid(), axis: 'row', count: 4, gutter: 20, color: '#ff0000', opacity: 0.15 },
      ]
      target.bindings = {
        'layoutGrids.0.color': 'gridRed',
        'layoutGrids.0.gutterSize': 'gridGutter',
        'layoutGrids.1.color': 'gridRed',
      }
      expect(applySharedStyleInDraft(draft, frame.id, 'layoutGrids', 'clean12')).toBe(true)
    })
    await flush()
  })
  expect(applyRes?.status).toBe('committed')
  const styled = editor.state.doc.nodes[frame.id]
  expect(styled.styleRefs?.layoutGrids).toBe('clean12')
  expect(editor.authoredDocument.nodes[frame.id].bindings).toBeUndefined()
  expect(styled.layoutGrids).toHaveLength(1)
  expect(styled.layoutGrids?.[0].color).toBe('#00aa55')
  expect(styled.layoutGrids?.[0].gutter).toBe(16)
  expect(styled.layoutGrids?.[0].count).toBe(12)
})

test('#6778 SelectionColorsPanel fixes gradient instance selection, textRuns detach preserving textStyle, instance fill-style detach, and EN localization', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Issue 6778 SelectionColors')
  doc.schemaVersion = 43
  const sys = (doc.designSystem = emptySystem())
  sys.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  sys.activeModes.theme = 'Light'
  sys.variables.accent = { name: 'AccentColor', kind: 'color', collection: 'theme', values: { Light: '#2563eb' } }
  sys.styles.tsBody = { name: 'Body', kind: 'text', value: { fontId: 'default', fontSize: 16, weight: 600, lineHeight: 1.4, letterSpacing: 0, align: 'start' } }
  sys.styles.brandGreen = { name: 'Brand/Green', kind: 'paint', value: [paint('#16a34a')] }

  // 1. Gradient component + instance inside HostGrad
  const gradRect = node('rectangle', 0, 0, 80, 40)
  gradRect.name = 'GradFill'
  gradRect.fills = [{ ...paint('#ff0000', 'linear'), angle: 90, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
  const gradMaster = node('frame', 0, 0, 100, 60)
  gradMaster.name = 'GradMaster'
  gradMaster.component = { variants: {}, properties: {} }
  gradMaster.children = [gradRect.id]
  doc.nodes[gradRect.id] = gradRect
  doc.nodes[gradMaster.id] = gradMaster
  doc.pages[0].children.push(gradMaster.id)
  stampKeys(doc, gradMaster.id)

  const hostGrad = node('frame', 200, 0, 140, 100)
  hostGrad.name = 'HostGrad'
  hostGrad.fills = []
  doc.nodes[hostGrad.id] = hostGrad
  doc.pages[0].children.push(hostGrad.id)
  const gradInstId = insertInstance(doc, gradMaster.id, doc.pages[0].id, { x: 10, y: 10 }, hostGrad.id)

  // 2. Rich text layer with shared textStyle + textRuns.0.color variable
  const styledText = node('text', 0, 200, 120, 30)
  styledText.name = 'StyledRunText'
  styledText.text = 'Hello World'
  styledText.fills = [paint('#111111')]
  styledText.styleRefs = { textStyle: 'tsBody' }
  styledText.textRuns = [{ start: 0, end: 5, color: '#2563eb' }]
  styledText.bindings = { 'textRuns.0.color': 'accent' }
  const hostRun = node('frame', 0, 200, 160, 60)
  hostRun.fills = []
  hostRun.children = [styledText.id]
  doc.nodes[styledText.id] = styledText
  doc.nodes[hostRun.id] = hostRun
  doc.pages[0].children.push(hostRun.id)

  // 3. Red master + GreenInst overriding styleRefs.fills to Brand/Green (#16a34a)
  const redMaster = node('frame', 400, 0, 100, 60)
  redMaster.name = 'RedMaster'
  redMaster.fills = [paint('#e11d48')]
  redMaster.component = { variants: {}, properties: {} }
  doc.nodes[redMaster.id] = redMaster
  doc.pages[0].children.push(redMaster.id)
  stampKeys(doc, redMaster.id)

  const greenInstId = insertInstance(doc, redMaster.id, doc.pages[0].id, { x: 400, y: 100 })
  const peer = node('rectangle', 540, 100, 40, 40)
  peer.fills = [paint('#111111')]
  doc.nodes[peer.id] = peer
  doc.pages[0].children.push(peer.id)

  editor = new Editor(doc)
  editor.change('override instance with green fill style', draft => {
    expect(applySharedStyleInDraft(draft, greenInstId, 'fills', 'brandGreen')).toBe(true)
  })
  expect(editor.state.doc.nodes[greenInstId].fills[0].color).toBe('#16a34a')

  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    editor?.select([hostGrad.id])
    root?.render(
      <PendingEditContext.Provider value={editor!}>
        <SelectionColorsPanel editor={editor!} />
      </PendingEditContext.Provider>,
    )
    await flush()
  })

  // (a) Clicking `>` on gradient row selects the owning instance, NOT its generated child.
  const gradRow = host.querySelector<HTMLElement>('.selection-gradient-row')!
  expect(gradRow).not.toBeNull()
  const gradSelect = gradRow.querySelector<HTMLButtonElement>('.selection-color-select')!
  await act(async () => { gradSelect.click(); await flush() })
  expect(editor.state.selection).toEqual([gradInstId])
  expect(editor.state.doc.nodes[editor.state.selection[0]].instanceOrigin).toBeUndefined()

  // (b) Clicking Link2Off on textRuns.0.color variable keeps styleRefs.textStyle intact.
  await act(async () => { editor?.select([hostRun.id]); await flush() })
  const runRow = [...host.querySelectorAll<HTMLElement>('.selection-color-row')].find(el => el.dataset.selectionColor === '#2563eb')!
  expect(runRow).not.toBeNull()
  const runDetach = runRow.querySelector<HTMLButtonElement>('.selection-color-convert')!
  await act(async () => { runDetach.click(); await flush() })
  expect(editor.authoredDocument.nodes[styledText.id].bindings?.['textRuns.0.color']).toBeUndefined()
  expect(editor.authoredDocument.nodes[styledText.id].styleRefs?.textStyle).toBe('tsBody')
  expect(editor.state.doc.nodes[styledText.id].styleRefs?.textStyle).toBe('tsBody')

  // (c) Clicking Link2Off on GreenInst materializes #16a34a locally instead of snapping back to RedMaster #e11d48,
  // and emits an English status message instead of hardcoded Chinese.
  await act(async () => { editor?.select([greenInstId, peer.id]); await flush() })
  const greenRow = [...host.querySelectorAll<HTMLElement>('.selection-color-row')].find(el => el.dataset.selectionColor === '#16a34a')!
  expect(greenRow).not.toBeNull()
  const greenDetach = greenRow.querySelector<HTMLButtonElement>('.selection-color-convert')!
  await act(async () => { greenDetach.click(); await flush() })

  const detachedInst = editor.state.doc.nodes[greenInstId]
  expect(detachedInst.styleRefs?.fills).toBeUndefined()
  expect(detachedInst.fills[0].color).toBe('#16a34a')
  expect(editor.authoredDocument.nodes[greenInstId].instance?.overrides.$root?.fills).toBeTruthy()
  expect(editor.state.message).toBe('Convert selection color to local')

  // (d) Detaching an instance's inherited color variable preserves the resolved color locally instead of snapping back to master fallback.
  await act(async () => {
    editor?.change('bind master fill variable', draft => {
      draft.nodes[redMaster.id].bindings = { 'fills.0.color': 'accent' }
    })
    await flush()
  })
  let varInstId = ''
  await act(async () => {
    editor?.change('add var instance', draft => {
      varInstId = insertInstance(draft, redMaster.id, doc.pages[0].id, { x: 400, y: 200 })
    })
    await flush()
  })
  const actualVarInst = editor.state.doc.nodes[varInstId]!
  expect(actualVarInst.fills[0].color).toBe('#2563eb')
  await act(async () => { editor?.select([actualVarInst.id, peer.id]); await flush() })
  const varRow = [...host.querySelectorAll<HTMLElement>('.selection-color-row')].find(el => el.dataset.selectionColor === '#2563eb')!
  expect(varRow).not.toBeNull()
  await act(async () => { varRow.querySelector<HTMLButtonElement>('.selection-color-convert')!.click(); await flush() })
  expect(editor.state.doc.nodes[actualVarInst.id].bindings?.['fills.0.color']).toBeUndefined()
  expect(editor.state.doc.nodes[actualVarInst.id].fills[0].color).toBe('#2563eb')
})
