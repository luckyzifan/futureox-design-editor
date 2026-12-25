import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { NumberField } from './fields'
import { interfacePreference } from './interface-preference'
import { MixedNumberField } from './MixedNumberField'
import { blank, node, paint, type DesignDocument } from './model'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { MultiStylePanel } from './MultiStylePanel'
import { numericExpression, propertyExpression } from './numeric-expression'
import { PendingEditContext } from './pending-edit-context'
import { installDom, installTestGlobals } from './test-dom'
import { CanvasTextEditor } from './TextEditor'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
  'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement', 'DOMRect',
] as const

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement', 'DOMRect',
  ])
})
bootstrap.window.close()

let dom: ReturnType<typeof installDom>
let mount: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const ed of editors.splice(0)) ed.dispose()
  mount.remove()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function scrubPointer(type: string, x: number, pointerId = 1) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x })
  Object.assign(event, { pointerId, isPrimary: true })
  return event
}

test('#6672-1: Esc in rich-text letter-spacing and baseline-offset reverts live preview without committing or closing TextEditor', async () => {
  const doc = blank('RichTextEsc')
  const text = node('text', 20, 20, 200, 60)
  text.text = 'Hello World'
  text.fontSize = 18
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const closed = vi.fn()
  const preview = vi.fn()

  await act(async () => {
    root.render(
      <CanvasTextEditor
        editor={editor}
        document={editor.state.doc}
        node={editor.state.doc.nodes[text.id]}
        matrix={[1, 0, 0, 1, 0, 0]}
        viewport={{ width: 800, height: 600 }}
        onPreview={preview}
        onClose={closed}
      />,
    )
  })

  const area = mount.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => {
    area.focus()
    area.setSelectionRange(0, 5)
    document.dispatchEvent(new dom.window.Event('selectionchange', { bubbles: true }))
  })

  const spacing = mount.querySelector<HTMLInputElement>('[data-testid="rich-text-letter-spacing"]')!
  const baseline = mount.querySelector<HTMLInputElement>('[data-testid="rich-text-baseline-offset"]')!
  expect(spacing).not.toBeNull()
  expect(baseline).not.toBeNull()

  const initialVersion = editor.state.version
  await act(async () => {
    spacing.focus()
    setInputValue(spacing, '12')
  })
  await act(async () => {
    spacing.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closed).toHaveBeenCalledTimes(0)
  expect(editor.state.version).toBe(initialVersion)
  expect(editor.state.doc.nodes[text.id].textStyle?.letterSpacing ?? 0).toBe(0)
  expect(editor.state.doc.nodes[text.id].textRuns ?? []).toEqual([])
  expect(spacing.value).toBe('0')

  await act(async () => {
    baseline.focus()
    setInputValue(baseline, '8')
  })
  await act(async () => {
    baseline.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closed).toHaveBeenCalledTimes(0)
  expect(editor.state.version).toBe(initialVersion)
  expect(editor.state.doc.nodes[text.id].textRuns ?? []).toEqual([])
  expect(baseline.value).toBe('0')
})

test('#6672-2a: MixedNumberField scrub lower-clamp pullback preserves net displacement and relative offset instead of jumping 10x', async () => {
  const doc: DesignDocument = blank('ClampPullback')
  const a = node('rectangle', 0, 0, 80, 40)
  const b = node('rectangle', 100, 0, 80, 40)
  a.opacity = 0.05
  b.opacity = 0.1
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id, b.id])

  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const nodes = state.selection.map(id => state.doc.nodes[id]).filter(Boolean)
    return (
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={nodes} />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => root.render(<Harness />))
  const opacityInput = mount.querySelector<HTMLInputElement>('input[aria-label="透明度 %"]')!
  const handle = opacityInput.closest('label')!.querySelector<HTMLElement>('.number-scrub')!

  await act(async () => { handle.dispatchEvent(scrubPointer('pointerdown', 200)) })
  // Scrub left -100px: both hit 0%.
  await act(async () => { handle.dispatchEvent(scrubPointer('pointermove', 100)) })
  expect([editor.state.doc.nodes[a.id].opacity, editor.state.doc.nodes[b.id].opacity]).toEqual([0, 0])
  // Pull back +50px (net -50px from start): must remain [0, 0], never jump to [0.5, 0.5]!
  await act(async () => { handle.dispatchEvent(scrubPointer('pointermove', 150)) })
  expect([editor.state.doc.nodes[a.id].opacity, editor.state.doc.nodes[b.id].opacity]).toEqual([0, 0])
  // Pull back +43px more (net -7px from start): a stays 0%, b recovers to 3% (preserving 5% offset).
  await act(async () => { handle.dispatchEvent(scrubPointer('pointermove', 193)) })
  expect(editor.state.doc.nodes[a.id].opacity).toBeCloseTo(0, 6)
  expect(editor.state.doc.nodes[b.id].opacity).toBeCloseTo(0.03, 6)
  // Pull back to origin (net 0px) and release: exact original values, no undo created.
  await act(async () => { handle.dispatchEvent(scrubPointer('pointermove', 200)) })
  await act(async () => { handle.dispatchEvent(scrubPointer('pointerup', 200)) })
  expect(editor.state.doc.nodes[a.id].opacity).toBeCloseTo(0.05, 6)
  expect(editor.state.doc.nodes[b.id].opacity).toBeCloseTo(0.1, 6)
  expect(editor.canUndo).toBe(false)
})

test('#6672-2b: MixedNumberField refuses to invent 0 without bases/onExpression; MultiFillRow and smart spacing preserve bases on scrub', async () => {
  // 1. Bare MixedNumberField without bases or onExpression refuses scrub collapse.
  const onChange = vi.fn()
  await act(async () => {
    root.render(<MixedNumberField label="混合字段" value={undefined} min={0} max={100} onChange={onChange} />)
  })
  const bareHandle = mount.querySelector<HTMLElement>('.mixed-field > .number-scrub')!
  await act(async () => {
    bareHandle.dispatchEvent(scrubPointer('pointerdown', 100))
    bareHandle.dispatchEvent(scrubPointer('pointermove', 101))
    bareHandle.dispatchEvent(scrubPointer('pointerup', 101))
  })
  expect(onChange).not.toHaveBeenCalled()

  // 2. MultiFillRow scrub preserves relative fill opacities (50% / 80% + 5% -> 55% / 85%).
  const doc = blank('MultiFillScrub')
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  const c = node('rectangle', 140, 0, 40, 40)
  a.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
  b.fills = [{ ...paint('#ff0000'), opacity: 0.8 }]
  c.fills = [{ ...paint('#ff0000'), opacity: 0.8 }]
  doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
  doc.pages[0].children = [a.id, b.id, c.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id, b.id])

  function FillHarness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return (
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[state.doc.nodes[a.id], state.doc.nodes[b.id]]} field="fills" />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => root.render(<FillHarness />))
  const fillHandle = mount.querySelector<HTMLElement>('.multi-fill-row label.mixed-field > .number-scrub')!
  await act(async () => {
    fillHandle.dispatchEvent(scrubPointer('pointerdown', 100))
    fillHandle.dispatchEvent(scrubPointer('pointermove', 105))
    fillHandle.dispatchEvent(scrubPointer('pointerup', 105))
  })
  expect(editor.state.doc.nodes[a.id].fills[0].opacity).toBeCloseTo(0.55, 6)
  expect(editor.state.doc.nodes[b.id].fills[0].opacity).toBeCloseTo(0.85, 6)

  // 3. Smart selection spacing scrub on uneven row (gaps 20 & 40, mean 30) moves from 30 -> 35, not 5.
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor.select([a.id, b.id, c.id])
  function InspectorHarness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const nodes = state.selection.map(id => state.doc.nodes[id]).filter(Boolean)
    return (
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={nodes} />
      </PendingEditContext.Provider>
    )
  }
  await act(async () => root.render(<InspectorHarness />))
  const spacingInput = mount.querySelector<HTMLInputElement>('input[aria-label="水平间距"]')!
  const spacingHandle = spacingInput.closest('label')!.querySelector<HTMLElement>('.number-scrub')!
  await act(async () => {
    spacingHandle.dispatchEvent(scrubPointer('pointerdown', 100))
    spacingHandle.dispatchEvent(scrubPointer('pointermove', 105))
    spacingHandle.dispatchEvent(scrubPointer('pointerup', 105))
  })
  const gap1 = editor.state.doc.nodes[b.id].transform[4] - (editor.state.doc.nodes[a.id].transform[4] + 40)
  const gap2 = editor.state.doc.nodes[c.id].transform[4] - (editor.state.doc.nodes[b.id].transform[4] + 40)
  expect(gap1).toBeCloseTo(35, 4)
  expect(gap2).toBeCloseTo(35, 4)
})

test('#6672-2c: MultiSelectionInspector accepts per-layer variable expressions like h*2 and w/2 for both mixed and shared dimensions', async () => {
  const doc = blank('MultiVars')
  const a = node('rectangle', 0, 0, 100, 50)
  const b = node('rectangle', 0, 200, 200, 100)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id, b.id])

  function Harness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const nodes = state.selection.map(id => state.doc.nodes[id]).filter(Boolean)
    return (
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={nodes} />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => root.render(<Harness />))
  const widthInput = mount.querySelector<HTMLInputElement>('input[aria-label="W"]')!
  await act(async () => {
    widthInput.focus()
    setInputValue(widthInput, 'h*3')
    widthInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect([editor.state.doc.nodes[a.id].width, editor.state.doc.nodes[b.id].width]).toEqual([150, 300])

  const heightInput = mount.querySelector<HTMLInputElement>('input[aria-label="H"]')!
  await act(async () => {
    heightInput.focus()
    setInputValue(heightInput, 'w/2')
    heightInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect([editor.state.doc.nodes[a.id].height, editor.state.doc.nodes[b.id].height]).toEqual([75, 150])

  // Also test shared width (both 100) with distinct heights (50 vs 100): h*2 evaluates per layer.
  await act(async () => {
    editor.updateProperties([a.id, b.id], n => { n.width = 100 }, 'same width')
    editor.updateProperties([a.id], n => { n.height = 50 }, 'h1')
    editor.updateProperties([b.id], n => { n.height = 100 }, 'h2')
  })
  const sharedW = mount.querySelector<HTMLInputElement>('input[aria-label="W"]')!
  await act(async () => {
    sharedW.focus()
    setInputValue(sharedW, 'h*2')
    sharedW.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect([editor.state.doc.nodes[a.id].width, editor.state.doc.nodes[b.id].width]).toEqual([100, 200])
})

test('#6672-3: NumberField respects clampMinimum=false and rejectInvalidOnSubmit=true symmetrically for below-min and above-max values', async () => {
  const commits: number[] = []
  await act(async () => {
    root.render(
      <NumberField
        label="字号"
        value={24}
        min={1}
        max={4096}
        clampMinimum={false}
        rejectInvalidOnSubmit
        onChange={value => commits.push(value)}
      />,
    )
  })
  const input = mount.querySelector<HTMLInputElement>('input[aria-label="字号"]')!
  await act(async () => {
    input.focus()
    setInputValue(input, '-50')
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(commits).toEqual([])
  expect(input.value).toBe('-50')
  expect(input.validationMessage).not.toBe('')

  await act(async () => {
    setInputValue(input, '5000')
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(commits).toEqual([])
  expect(input.value).toBe('5000')
  expect(input.validationMessage).not.toBe('')

  // With clampMinimum=true, below-min still clamps cleanly to min.
  const clampedCommits: number[] = []
  await act(async () => {
    root.render(
      <NumberField
        label="内边距"
        value={24}
        min={0}
        max={4096}
        clampMinimum
        onChange={value => clampedCommits.push(value)}
      />,
    )
  })
  const clampedInput = mount.querySelector<HTMLInputElement>('input[aria-label="内边距"]')!
  await act(async () => {
    clampedInput.focus()
    setInputValue(clampedInput, '-50')
    clampedInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(clampedCommits).toEqual([0])
  expect(clampedInput.value).toBe('0')
})

test('#6672-4: numericExpression multiplies percent literals accurately in percent fields without breaking ratio shorthands or length fields', () => {
  expect(propertyExpression('50% * 2', 80, 'percent')).toBe(100)
  expect(propertyExpression('2 * 50%', 80, 'percent')).toBe(100)
  expect(propertyExpression('50% + 50%', 80, 'percent')).toBe(100)
  expect(propertyExpression('50% / 2', 80, 'percent')).toBe(25)
  expect(propertyExpression('*50%', 20, 'percent')).toBe(10)
  expect(propertyExpression('/50%', 20, 'percent')).toBe(40)
  expect(numericExpression('*=50%', 20, 'percent')).toBe(10)
  expect(propertyExpression('50% * 200', 100, 'length')).toBe(100)
  expect(propertyExpression('200 * 50%', 100, 'length')).toBe(100)
})
