// Mounted inputs + real Editor/WASM authored-state tests; not GPU/pixel evidence.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NumberField } from './fields'
import { DraftInput } from './DraftInput'
import { MixedNumberField } from './MixedNumberField'
import { ColorInput } from './ColorInput'
import { addSpatialEffect, SpatialEffectRow } from './SpatialEffectsPanel'
import { Editor } from './engine'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { selectionMetric, resizeNodeDimension } from './selection-properties'
import { parentBounds } from './canvas-view'
import { canvasActions, ActionOutcome, closeCanvasActions } from './canvas-action-diagnostics'
import { InputFamily, InputPhase } from './input-diagnostics'
import { hasPendingEdits } from './pending-edits'
import { nudgePreference } from './nudge-preference'
import { forma_decode_json, forma_encode_json } from './generated/design-kernel/design_kernel'
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? d.window : d.window[name])
  return d
})
bootstrap.window.close()
let dom: any, mount: HTMLDivElement, root: Root, editor: Editor, id: string
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  const doc = blank(), rect = node('rectangle', 0, 0, 100, 50); id = rect.id; doc.nodes[id] = rect; doc.pages[0].children.push(id)
  editor = new Editor(doc); editor.select([id])
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
})
afterEach(async () => { await act(async () => root.unmount()); closeCanvasActions(editor); editor.dispose(); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function Dimensions() {
  const s = useSyncExternalStore(editor.subscribe, editor.snapshot), n = s.doc.nodes[id]
  return <PendingEditContext.Provider value={editor}>{(['width', 'height'] as const).map((axis, i) => <NumberField key={axis} label={i ? 'H' : 'W'} value={selectionMetric(n, axis, s.doc)} min={.01} max={500} onChange={v => editor.updateProperties([id], n => resizeNodeDimension(n, axis, v, s.doc))} />)}</PendingEditContext.Provider>
}
const input = (label: string) => mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
async function type(field: HTMLInputElement, value: string) {
  await act(async () => { field.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function key(field: HTMLInputElement, key: string, options: KeyboardEventInit = {}) { await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))) }
const completed = () => canvasActions(editor).snapshot().rows.filter(r => r.actionPhase === 2)
test('the 3D pivot accepts independent percentages and retains its value through FD and undo', async () => {
  expect(addSpatialEffect(editor, id, 'pose')).toBe(true)
  function Settings() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <PendingEditContext.Provider value={editor}>
      <SpatialEffectRow editor={editor} layer={state.doc.nodes[id]} kind="pose" open onOpen={() => {}} />
    </PendingEditContext.Provider>
  }
  await act(async () => root.render(<Settings />))
  const x = input('原点 X'), y = input('原点 Y')
  expect(x.value).toBe('50')
  expect(y.value).toBe('50')
  await type(x, '20%'); await key(x, 'Enter')
  await type(y, '30%'); await key(y, 'Enter')
  const origin = () => editor.authoredDocument.nodes[id].spatial?.pose?.origin
  expect(origin()).toEqual([.2, .3])
  expect(mount.querySelector('button[aria-label="原点"] .app-select-label')?.textContent).toBe('自定义')
  const roundTrip = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor.authoredDocument))))
  expect(roundTrip.nodes[id].spatial.pose.origin).toEqual([.2, .3])

  await type(y, '101%'); await key(y, 'Enter')
  expect(origin()).toEqual([.2, .3])
  await key(y, 'Escape')
  await act(async () => editor.undo())
  expect(origin()).toEqual([.2, .5])
  await act(async () => editor.undo())
  expect(origin()).toEqual([.5, .5])
})
test('blank-document width and height author geometry agrees with selection bounds, with undo', async () => {
  await act(async () => root.render(<Dimensions />))
  for (const [label, axis, value] of [['W', 'width', 160], ['H', 'height', 90]] as const) {
    const before = editor.state.doc.nodes[id][axis]
    await type(input(label), String(value)); expect(editor.state.doc.nodes[id][axis]).toBe(before)
    await key(input(label), 'Enter')
    expect(editor.state.doc.nodes[id][axis]).toBe(value)
    expect(parentBounds(editor.state.doc.nodes[id])[axis]).toBe(value)
    expect(completed().some(r => r.actionOutcome === ActionOutcome.committed && r[axis === 'width' ? 'expectedWidthComparison' : 'expectedHeightComparison'] === 1)).toBe(true)
    await act(async () => editor.undo()); expect(editor.state.doc.nodes[id][axis]).toBe(before)
  }
})
test('arrow steps commit immediately, Escape releases focus, and hand-written drafts still cancel', async () => {
  await act(async () => root.render(<Dimensions />))
  const width = input('W'), before = editor.state.doc
  await act(async () => width.focus())
  await key(width, 'ArrowUp')
  expect(editor.state.doc.nodes[id].width).toBe(101)
  expect(width.value).toBe('101')
  expect(hasPendingEdits(editor)).toBe(false)
  await key(width, 'Escape')
  expect(width.value).toBe('101')
  expect(document.activeElement).not.toBe(width)
  expect(editor.state.doc.nodes[id].width).toBe(101)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await act(async () => width.focus())
  await key(width, 'ArrowUp', { shiftKey: true })
  expect(editor.state.doc.nodes[id].width).toBe(110)
  await act(async () => input('H').focus())
  expect(width.value).toBe('110')
  expect(editor.state.doc.nodes[id].width).toBe(110)
  await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(before)
  await type(width, '208')
  await key(width, 'Enter')
  const continuousBefore = editor.state.doc
  await act(async () => width.focus())
  for (let index = 0; index < 3; index++) await key(width, 'ArrowUp')
  expect(editor.state.doc.nodes[id].width).toBe(211)
  await key(width, 'Escape')
  expect(document.activeElement).not.toBe(width)
  expect(editor.state.doc.nodes[id].width).toBe(211)
  for (let index = 0; index < 3; index++) await act(async () => editor.undo())
  expect(editor.state.doc).toEqual(continuousBefore)
  const beforeCancel = editor.state.doc
  await type(width, '208+16')
  await key(width, 'Escape')
  expect(editor.state.doc).toBe(beforeCancel)
  expect(width.value).toBe('208')
  expect(document.activeElement).not.toBe(width)
  expect(hasPendingEdits(editor)).toBe(false)
  await type(width, 'invalid')
  await key(width, 'Enter')
  expect(editor.state.doc).toBe(beforeCancel)
  expect(width.value).toBe('208')
  expect(width.validity.customError).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  await key(width, 'Escape')
  expect(width.validity.customError).toBe(false)
  expect(editor.state.doc).toBe(beforeCancel)
  expect(hasPendingEdits(editor)).toBe(false)
})

test('#4490.1 non-spatial fields keep their own steps and blank mixed fields never step from 0', async () => {
  nudgePreference.set({ small: 0.25, big: 8 })
  try {
    const percent = vi.fn(), count = vi.fn(), relative = vi.fn(), blankChange = vi.fn()
    await act(async () => root.render(<>
      <NumberField label="不透明度 %" unit="percent" value={50} min={0} max={100} onChange={percent} />
      <NumberField label="顶点数量" unit="number" value={5} min={1} max={64} onChange={count} />
      <MixedNumberField label="透明度 %" unit="percent" value={undefined} min={0} max={100} onExpression={relative} onChange={() => {}} />
      <MixedNumberField label="字号" unit="length" value={undefined} min={1} max={4096} onChange={blankChange} />
    </>))
    const opacity = input('不透明度 %'), vertices = input('顶点数量'), relativeInput = input('透明度 %'), blank = input('字号')
    await act(async () => opacity.focus())
    await key(opacity, 'ArrowUp'); expect(percent).toHaveBeenLastCalledWith(51)
    await key(opacity, 'ArrowUp', { shiftKey: true }); expect(percent).toHaveBeenLastCalledWith(60)
    await act(async () => vertices.focus())
    await key(vertices, 'ArrowUp'); expect(count).toHaveBeenLastCalledWith(6)
    await key(vertices, 'ArrowUp', { shiftKey: true }); expect(count).toHaveBeenLastCalledWith(15)
    await act(async () => relativeInput.focus())
    await key(relativeInput, 'ArrowUp'); expect(relative).toHaveBeenLastCalledWith('+=1')
    await key(relativeInput, 'ArrowUp', { shiftKey: true }); expect(relative).toHaveBeenLastCalledWith('+=10')
    await act(async () => blank.focus())
    await key(blank, 'ArrowUp')
    expect(blankChange).not.toHaveBeenCalled()
    expect(blank.value).toBe('')
  } finally {
    nudgePreference.reset()
  }
})

test('width lower-bound clamps, over-max and invalid drafts roll back without authoring; ratio lock preserves ratio', async () => {
  editor.updateProperties([id], n => { n.constrainProportions = true })
  await act(async () => root.render(<Dimensions />)); const before = editor.state.doc
  await type(input('W'), '0'); await key(input('W'), 'Enter')
  expect(editor.state.doc.nodes[id].width).toBe(.01)
  expect(editor.state.doc.nodes[id].height).toBeCloseTo(.005, 8)
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async () => editor.undo()); expect(editor.state.doc).toBe(before)
  for (const invalid of ['501', 'not-a-number']) { await type(input('W'), invalid); await key(input('W'), 'Enter'); expect(editor.state.doc).toBe(before); await key(input('W'), 'Escape') }
  await type(input('W'), '140'); await key(input('W'), 'Escape'); expect(editor.state.doc).toBe(before)
  await type(input('W'), '200'); await key(input('W'), 'Enter')
  expect(editor.state.doc.nodes[id].height).toBe(100)
  expect(completed().some(r => r.aspectRatioComparison === 1)).toBe(true)
  expect(completed().some(r => r.inputValid === 0)).toBe(true)
  expect(completed().some(r => r.actionOutcome === ActionOutcome.cancelled)).toBe(true)
})
test('callback return without authored change is blocked, never committed', async () => {
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><NumberField label="W" value={100} onChange={() => {}} /></PendingEditContext.Provider>))
  await type(input('W'), '120'); await key(input('W'), 'Enter')
  expect(completed().some(r => r.actionOutcome === ActionOutcome.blocked)).toBe(true)
  expect(completed().some(r => r.actionOutcome === ActionOutcome.committed)).toBe(false)
})
test('generic draft composition waits; cancellation and sensitive contents never enter diagnostics', async () => {
  const secret = 'private-name-path-clipboard-value'
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><DraftInput aria-label="Draft" value="" onCommit={text => editor.updateProperties([id], n => { n.name = text })} /></PendingEditContext.Provider>))
  const f = input('Draft'), before = editor.state.doc
  await act(async () => { f.focus(); f.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  await type(f, secret); await key(f, 'Enter'); expect(editor.state.doc).toBe(before)
  await act(async () => f.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
  await key(f, 'Escape'); expect(editor.state.doc).toBe(before)
  const rows = completed(); expect(rows.some(r => r.inputPhase === InputPhase.compositionStart)).toBe(true)
  expect(JSON.stringify(rows)).not.toContain(secret)
  expect(rows.every(r => Object.values(r).every(v => v === undefined || typeof v === 'number'))).toBe(true)
})
test('mixed input commits all selected targets atomically, invalid draft stays uncommitted', async () => {
  const second = node('rectangle', 200, 0, 50, 50); editor.change('fixture', d => { d.nodes[second.id] = second; d.pages[0].children.push(second.id) }); editor.select([id, second.id])
  const ids = [...editor.state.selection]
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><MixedNumberField label="W" value={undefined} bases={[100, 50]} min={.01} max={500} onChange={value => editor.updateProperties(ids, n => resizeNodeDimension(n, 'width', value, editor.state.doc))} /></PendingEditContext.Provider>))
  await type(input('W'), '170'); await key(input('W'), 'Enter')
  expect(ids.map(id => editor.state.doc.nodes[id].width)).toEqual([170, 170])
  expect(completed().some(r => r.fieldFamily === InputFamily.mixed && r.targetCount === 2 && r.actionOutcome === ActionOutcome.committed)).toBe(true)
  await act(async () => editor.undo()); expect(ids.map(id => editor.state.doc.nodes[id].width)).toEqual([100, 50])
})
test('native color authors separately from paint alpha and layer opacity; undo restores', async () => {
  function Paint() { const s = useSyncExternalStore(editor.subscribe, editor.snapshot), n = s.doc.nodes[id]; return <PendingEditContext.Provider value={editor}><ColorInput editableHex label="Fill" value={n.fills[0].color!} onChange={color => editor.updateProperties([id], n => { n.fills[0].color = color })} /><NumberField label="不透明度 %" value={n.fills[0].opacity * 100} min={0} max={100} onChange={v => editor.updateProperties([id], n => { n.fills[0].opacity = v / 100 })} /><NumberField label="透明度 %" value={n.opacity * 100} min={0} max={100} onChange={v => editor.updateProperties([id], n => { n.opacity = v / 100 })} /></PendingEditContext.Provider> }
  await act(async () => root.render(<Paint />))
  await type(input('不透明度 %'), '25'); await key(input('不透明度 %'), 'Enter')
  expect(editor.state.doc.nodes[id].fills[0].opacity).toBe(.25); expect(editor.state.doc.nodes[id].opacity).toBe(1)
  await type(input('透明度 %'), '50'); await key(input('透明度 %'), 'Enter')
  expect(editor.state.doc.nodes[id].opacity).toBe(.5); expect(editor.state.doc.nodes[id].fills[0].opacity).toBe(.25)
  const original = editor.state.doc.nodes[id].fills[0].color
  await type(input('Fill'), '#123456'); await key(input('Fill'), 'Enter'); expect(editor.state.doc.nodes[id].fills[0].color).toBe('#123456')
  expect(JSON.stringify(completed())).not.toContain('#123456')
  await act(async () => editor.undo()); expect(editor.state.doc.nodes[id].fills[0].color).toBe(original)
})
test('retained DraftInput stays committable after document switches increment sessionGeneration', async () => {
  function DocTitle() {
    const s = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <DraftInput aria-label="文档名称" editor={editor} value={s.doc.name} onCommit={name => editor.change('重命名文档', d => { d.name = name })} />
  }
  await act(async () => root.render(<DocTitle />))
  const startGen = editor.sessionGeneration
  await act(async () => { editor.load(blank('切后新文档')) })
  expect(editor.sessionGeneration).toBeGreaterThan(startGen)
  await type(input('文档名称'), '重命名后的文档')
  await key(input('文档名称'), 'Enter')
  expect(editor.state.doc.name).toBe('重命名后的文档')
})
