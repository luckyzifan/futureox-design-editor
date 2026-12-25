import { canvasActions, closeCanvasActions, ActionOutcome } from './canvas-action-diagnostics'
import { InputPhase } from './input-diagnostics'
import { interfacePreference } from './interface-preference'
// Mounted React/real Editor/WASM; jsdom CSS contracts, not GUI/GPU layout evidence.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { CanvasTextEditor } from './TextEditor'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, type Matrix } from './model'
import { kernelTextLayout } from './kernel/picking'
import { bundledTypefaceOptions } from './bundled-import-fonts'
const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()
let dom: any, mount: HTMLDivElement, root: Root, editor: Editor, text: ReturnType<typeof node>
const close = vi.fn(), preview = vi.fn()
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  const css = document.createElement('style'); css.textContent = readFileSync(new URL('./styles.css', import.meta.url), 'utf8'); document.head.append(css)
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
  const doc = blank(); text = node('text', 0, 0, 200, 50); text.text = 'Hello text'; doc.nodes[text.id] = text; doc.pages[0].children.push(text.id)
  editor = new Editor(doc); close.mockClear(); preview.mockClear()
})
afterEach(async () => { await act(async () => root.unmount()); closeCanvasActions(editor); editor.dispose(); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function render(matrix: Matrix, width = 1000, height = 700) {
  await act(async () => root.render(<CanvasTextEditor node={editor.state.doc.nodes[text.id]} document={editor.state.doc} editor={editor} matrix={matrix} viewport={{ width, height }} onClose={close} onPreview={preview} />))
}
const toolbar = () => mount.querySelector<HTMLDivElement>('[role="toolbar"]')!
const input = () => mount.querySelector<HTMLTextAreaElement>('textarea')!

test('a newly chosen bundled face is rendered in the text draft and committed with its resource', async () => {
  const face = bundledTypefaceOptions.find(option => option.label === 'Poppins Medium (v2.000)')!
  const bytes = new Uint8Array(readFileSync(new URL('../public/fonts/poppins/v2.000/Poppins-Medium.ttf', import.meta.url)))
  const fetchFace = vi.fn(async () => new Response(bytes))
  vi.stubGlobal('fetch', fetchFace)
  await render([1, 0, 0, 1, 0, 0])
  const glyphAdvances = () => Array.from(mount.querySelectorAll('svg rect'), rect => rect.getAttribute('width'))
  const before = glyphAdvances()
  expect(before.length).toBeGreaterThan(1)
  expect(mount.querySelector('select[aria-label="选中文字字体"]')).toBeNull()
  const select = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="选中文字字体"]')!
  expect(select.dataset.value).toBe('')
  await act(async () => { select.click() })
  await act(async () => {
    const option = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${face.id}"]`)!
    expect(option).not.toBeNull()
    option.click()
    await vi.waitFor(() => expect(document.activeElement).toBe(input()))
  })
  expect(fetchFace.mock.calls).toHaveLength(1)
  expect(glyphAdvances()).toHaveLength(before.length)
  expect(glyphAdvances()).not.toEqual(before)
  expect(preview.mock.calls.at(-1)![1][face.id].postscript).toBe('Poppins-Medium')
  expect(editor.state.doc.fonts?.[face.id]).toBeUndefined()
  const complete = Array.from(toolbar().querySelectorAll('button')).find(button => button.textContent === '完成')!
  await act(async () => complete.click())
  expect(editor.state.doc.nodes[text.id].textRuns?.[0].fontId).toBe(face.id)
  expect(editor.state.doc.fonts?.[face.id].postscript).toBe('Poppins-Medium')
  editor.undo()
  expect(editor.state.doc.nodes[text.id].textRuns?.some(run => run.fontId === face.id)).toBeFalsy()
  expect(editor.state.doc.fonts?.[face.id]).toBeUndefined()
})
test('a wrapped first glyph reports its own line for the caret and selection rectangle', async () => {
  editor.update([text.id], n => {
    n.text = 'Hello World'
    n.width = 55
    n.height = 120
    n.fontSize = 16
    n.textStyle = { ...defaultTextStyle(), wrap: true, lineHeight: 1.2 }
  }, 'wrap fixture')
  const wrapped = editor.state.doc.nodes[text.id]
  const layout = kernelTextLayout(wrapped)
  expect(layout.lines.length).toBeGreaterThan(1)
  const boundary = layout.lines[1].start
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(boundary, boundary + 1)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const selectionRect = mount.querySelector('svg rect[fill="#0d99ff"]')!
  expect(Number(selectionRect.getAttribute('y'))).toBeCloseTo(layout.lines[1].y, 3)
  await act(async () => {
    area.setSelectionRange(boundary, boundary)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const caretRect = mount.querySelector('svg rect[fill="#7755dd"]')!
  expect(Number(caretRect.getAttribute('y'))).toBeCloseTo(layout.lines[1].y, 3)
})

test('text-on-path caret and selection overlays align to glyph top above the path baseline (#4453)', async () => {
  editor.update([text.id], n => {
    n.text = 'Hello path'
    n.width = 240
    n.height = 80
    n.fontSize = 20
    n.textStyle = { ...defaultTextStyle(), lineHeight: 1.3 }
    n.textPath = {
      network: {
        fillRule: 'nonzero',
        vertices: [{ id: 'a', x: 0, y: 50 }, { id: 'b', x: 220, y: 50 }],
        edges: [{ id: 'e', from: 'a', to: 'b' }],
      },
      offset: 0, normal: 0, reverse: false,
    }
  }, 'path fixture')
  const pathNode = editor.state.doc.nodes[text.id]
  const layout = kernelTextLayout(pathNode)
  expect(layout.glyphs.every(glyph => glyph.pathTransform)).toBe(true)
  const line = layout.lines[0], baseline = layout.glyphs[0].y
  const expectedTop = line.baselineOffset !== undefined ? line.baselineOffset - line.height : line.y - baseline
  expect(expectedTop).toBeLessThan(-8)
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(1, 4)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const selectionRect = mount.querySelector('svg rect[fill="#0d99ff"]')!
  expect(selectionRect.getAttribute('transform')).toBeTruthy()
  expect(Number(selectionRect.getAttribute('y'))).toBeCloseTo(expectedTop, 5)
  expect(Number(selectionRect.getAttribute('y')) + Number(selectionRect.getAttribute('height'))).toBeCloseTo(expectedTop + line.height, 5)
  await act(async () => {
    area.setSelectionRange(2, 2)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const caretRect = mount.querySelector('svg rect[fill="#7755dd"]')!
  expect(caretRect.getAttribute('transform')).toBeTruthy()
  expect(Number(caretRect.getAttribute('y'))).toBeCloseTo(expectedTop, 5)
  expect(Number(caretRect.getAttribute('y'))).toBeLessThan(0)
  expect(Number(caretRect.getAttribute('height'))).toBeCloseTo(line.height, 5)
})

test('Cmd+I and Cmd+U cancel inherited whole-layer styles on a substring with explicit false (#4453)', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  editor.update([text.id], n => {
    n.text = 'Hello'
    n.textStyle = { ...defaultTextStyle(), italic: true }
    n.textRuns = [{ start: 0, end: 5, underline: true }]
  }, 'whole layer styles')
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(1, 3)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  type DraftRun = { start: number; end: number; underline?: boolean; italic?: boolean }
  await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', code: 'KeyU', metaKey: true, bubbles: true, cancelable: true })))
  let runs = preview.mock.calls.at(-1)![0].textRuns as DraftRun[] | undefined
  expect(runs).toEqual(expect.arrayContaining([expect.objectContaining({ start: 1, end: 3, underline: false })]))
  expect(runs?.filter(run => run.start < 1 || run.end > 3).every(run => run.underline === true)).toBe(true)
  await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', metaKey: true, bubbles: true, cancelable: true })))
  runs = preview.mock.calls.at(-1)![0].textRuns as DraftRun[] | undefined
  expect(runs).toEqual(expect.arrayContaining([expect.objectContaining({ start: 1, end: 3, italic: false })]))
  expect(runs?.find(run => run.start <= 1 && run.end >= 3)?.italic).toBe(false)
})

test('Tab indents the edited list instead of moving focus out and closing the editor', async () => {
  editor.update([text.id], n => {
    n.text = 'One\nTwo'
    n.textStyle = { ...defaultTextStyle(), list: 'bullet' }
  }, 'list fixture')
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  area.setSelectionRange(0, 7)
  const tab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })
  await act(async () => area.dispatchEvent(tab))
  expect(tab.defaultPrevented).toBe(true)
  expect(close).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(area)
  expect(editor.state.doc.nodes[text.id].textRuns?.every(run => run.paragraph?.listLevel === 1)).toBe(true)
  const back = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
  await act(async () => area.dispatchEvent(back))
  expect(back.defaultPrevented).toBe(true)
  expect(editor.state.doc.nodes[text.id].textRuns?.every(run => run.paragraph?.listLevel === 0)).toBe(true)
  expect(close).not.toHaveBeenCalled()
})

test('Tab in plain text is prevented instead of blurring and closing the edit session', async () => {
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => area.focus())
  const tab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })
  await act(async () => area.dispatchEvent(tab))
  expect(tab.defaultPrevented).toBe(true)
  expect(close).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(area)
})

test('caret and edit border stay one CSS pixel wide at high zoom', async () => {
  await render([16, 0, 0, 16, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(0, 0)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const caret = mount.querySelector('svg rect[fill="#7755dd"]')!
  expect(Number(caret.getAttribute('width'))).toBeCloseTo(1 / 16, 6)
  const border = mount.querySelector('[data-testid="canvas-text-edit-border"]')!
  expect(Number(border.getAttribute('stroke-width'))).toBeCloseTo(1 / 16, 6)
  await render([2, 0, 0, 2, 0, 0])
  expect(Number(mount.querySelector('svg rect[fill="#7755dd"]')!.getAttribute('width'))).toBeCloseTo(0.5, 6)
  expect(Number(mount.querySelector('[data-testid="canvas-text-edit-border"]')!.getAttribute('stroke-width'))).toBeCloseTo(0.5, 6)
})

test('floating underline toggles off and a collapsed caret formats without throwing', async () => {
  const previousMode = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  try {
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  const underline = toolbar().querySelector<HTMLButtonElement>('button[title="下划线"]')!
  await act(async () => {
    area.focus()
    area.setSelectionRange(1, 5)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  await act(async () => underline.click())
  expect(preview.mock.calls.at(-1)![0].textRuns).toEqual(expect.arrayContaining([expect.objectContaining({ start: 1, end: 5, underline: true })]))
  await act(async () => underline.click())
  expect(preview.mock.calls.at(-1)![0].textRuns).toEqual(expect.arrayContaining([expect.objectContaining({ start: 1, end: 5, underline: undefined })]))
  await act(async () => {
    area.setSelectionRange(2, 2)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const clear = Array.from(toolbar().querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '清除装饰')!
  await act(async () => clear.click())
  expect(mount.querySelector('[role="alert"]')).toBeNull()
  } finally {
    interfacePreference.set({ uiMode: previousMode })
  }
})

test('a range bold shortcut previews partial weight before the edit is committed', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  await render([1, 0, 0, 1, 40, 40])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(6, 10)
  })
  const event = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true, cancelable: true })
  await act(async () => area.dispatchEvent(event))
  expect(event.defaultPrevented).toBe(true)
  const draft = preview.mock.calls.at(-1)![0]
  expect(draft.textRuns).toEqual(expect.arrayContaining([expect.objectContaining({ start: 6, end: 10, weight: 700 })]))
})

test('screen-space toolbar has constant CSS width at 32x and 0.025x and clamps on pan/resize', async () => {
  for (const zoom of [32, 0.025]) {
    await render([zoom, 0, 0, zoom, 100, 200])
    const bar = toolbar()
    expect(dom.window.getComputedStyle(bar).width).toBe('420px')
    expect(bar.parentElement!.style.transform).toBe(''); expect(bar.style.transform).toBe('')
    expect(mount.querySelector('svg')!.parentElement!.style.transform).toBe(`matrix(${zoom},0,0,${zoom},100,200)`)
    expect(bar.style.left).toBe('100px'); expect(bar.style.top).toBe('148px')
    await render([zoom, 0, 0, zoom, 300, 250]); expect(bar.style.left).toBe('300px'); expect(bar.style.top).toBe('198px')
    await render([zoom, 0, 0, zoom, -100000, -100000]); expect(bar.style.left).toBe('8px'); expect(bar.style.top).toBe('8px')
    await render([zoom, 0, 0, zoom, 100000, 100000], 320, 240)
    expect(bar.style.left).toBe('8px'); expect(bar.style.top).toBe('188px'); expect(bar.style.maxWidth).toBe('304px')
  }
})
test('negative text matrices render upright without mirroring the edit surface', async () => {
  await render([-1, 0, 0, 1, 200, 40])
  expect(mount.querySelector('svg')!.parentElement!.style.transform).toBe('matrix(1,0,0,1,0,40)')
  await render([1, 0, 0, -1, 100, 90])
  expect(mount.querySelector('svg')!.parentElement!.style.transform).toBe('matrix(1,0,0,1,100,40)')
})

test('toolbar click preserves text selection and keyboard/input focus stays in edit session', async () => {
  await render([32, 0, 0, 32, 50, 50])
  const area = input(), button = toolbar().querySelector<HTMLButtonElement>('button')!
  await act(async () => { area.setSelectionRange(1, 5); document.dispatchEvent(new Event('selectionchange', { bubbles: true })) })
  for (const kind of ['pointerdown', 'mousedown']) {
    const event = new MouseEvent(kind, { bubbles: true, cancelable: true })
    await act(async () => { button.dispatchEvent(event) }); expect(event.defaultPrevented).toBe(true)
  }
  await act(async () => {
    button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    button.click()
  })
  expect(document.activeElement).toBe(area); expect([area.selectionStart, area.selectionEnd]).toEqual([1, 5]); expect(close).not.toHaveBeenCalled()
  expect(preview.mock.calls.at(-1)![0].textRuns).toEqual(expect.arrayContaining([expect.objectContaining({ start: 1, end: 5, underline: true })]))
  await act(async () => toolbar().querySelector<HTMLInputElement>('input[type=url]')!.focus()); expect(close).not.toHaveBeenCalled()
  await act(async () => area.focus()); expect(close).not.toHaveBeenCalled()
  await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(area.selectionStart).toBe(5)
})
test('zoom preserves composition and external blur waits for composition end to commit', async () => {
  await render([0.025, 0, 0, 0.025, 100, 200]); const area = input()
  await act(async () => area.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '文' })))
  await render([32, 0, 0, 32, -200, 100]); expect(input()).toBe(area); expect(document.activeElement).toBe(area)
  await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }))); expect(close).not.toHaveBeenCalled()
  const outside = document.createElement('button'); document.body.append(outside)
  await act(async () => outside.focus()); expect(close).not.toHaveBeenCalled()
  await act(async () => { area.value = 'Hello text文'; area.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '文' })) })
  expect(close).toHaveBeenCalledTimes(1); expect(editor.state.doc.nodes[text.id].text).toBe('Hello text文')
  const rows = canvasActions(editor).snapshot().rows
  expect(rows.some(r => r.actionOutcome === ActionOutcome.committed && r.inputPhase === InputPhase.commit)).toBe(true)
  expect(rows.some(r => r.inputPhase === InputPhase.compositionStart)).toBe(true)
  expect(JSON.stringify(rows)).not.toContain('Hello text')
  expect(JSON.stringify(rows)).not.toContain('文')
})

test('measured wrapped toolbar height reclamps via ResizeObserver and releases observer', async () => {
  let resize: () => void = () => {}; const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback } observe() {} disconnect = disconnect })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { x: 0, y: 0, left: 0, top: 0, right: 304, bottom: 96, width: 304, height: 96, toJSON() {} }
  })
  await render([1, 0, 0, 1, 500, 500], 320, 240)
  expect(toolbar().style.left).toBe('8px'); expect(toolbar().style.top).toBe('136px')
  await act(async () => resize())
  expect(toolbar().style.top).toBe('136px')
  await act(async () => root.render(null)); expect(disconnect).toHaveBeenCalledTimes(1)
})

test.each(['figma', 'sketch'] as const)('%s leaves Escape with the active composition and cancels the completed draft without storing its contents', async uiMode => {
  const previousMode = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode })
  try {
    await render([1, 0, 0, 1, 0, 0]); const area = input(), before = editor.state.doc
    await act(async () => area.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'private' })))
    area.value = 'secret-composition-value'
    const escape = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
    await act(async () => area.dispatchEvent(escape))
    expect(escape.defaultPrevented).toBe(false)
    expect(close).not.toHaveBeenCalled()
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    await act(async () => area.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'private' })))
    await act(async () => {
      area.setSelectionRange(0, area.value.length)
      area.dispatchEvent(new Event('select', { bubbles: true }))
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
    })
    const cancel = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')
    expect(cancel).toBeDefined()
    await act(async () => cancel!.click())
    expect(editor.state.doc).toBe(before); expect(close).toHaveBeenCalledTimes(1)
    const rows = canvasActions(editor).snapshot().rows
    expect(rows.some(r => r.actionOutcome === ActionOutcome.cancelled)).toBe(true)
    expect(rows.every(r => Object.values(r).every(v => v === undefined || typeof v === 'number'))).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('secret-composition-value')
  } finally {
    interfacePreference.set({ uiMode: previousMode })
  }
})

test('#4416 cancelling an empty new text layer rolls back creation so one undo restores the prior shape state', async () => {
  editor.load(blank('empty text creation'))
  const before = editor.state.doc
  const rect = node('rectangle', 40, 50, 60, 40)
  const createdRect = editor.change('创建矩形', draft => {
    draft.nodes[rect.id] = rect
    draft.pages[0].children.push(rect.id)
  }, [rect.id])
  expect(createdRect.status).toBe('committed')
  const empty = node('text', 120, 90, 1, 20)
  empty.text = ''
  const createdText = editor.change('创建文字', draft => {
    draft.nodes[empty.id] = empty
    draft.pages[0].children.push(empty.id)
  }, [empty.id])
  expect(createdText.status).toBe('committed')
  expect(editor.undoLabel).toBe('创建文字')
  expect(editor.state.doc.nodes[empty.id]).toBeDefined()
  await act(async () => root.render(<CanvasTextEditor
    node={editor.state.doc.nodes[empty.id]} document={editor.state.doc} editor={editor}
    matrix={[1, 0, 0, 1, 0, 0]} viewport={{ width: 1000, height: 700 }} onClose={close} onPreview={preview}
    discardIfEmpty newLayer />))
  const area = input()
  await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(close).toHaveBeenCalledTimes(1)
  expect(editor.state.doc.nodes[empty.id]).toBeUndefined()
  expect(editor.state.doc.nodes[rect.id]).toBeDefined()
  expect(editor.undoLabel).toBe('创建矩形')
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.state.doc.nodes[empty.id]).toBeUndefined()
  expect(editor.canUndo).toBe(false)
})

test('sketch CanvasTextEditor commits on Escape and syncs default text layer name', async () => {
  const previousMode = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  try {
    editor.change('reset text', doc => {
      const target = doc.nodes[text.id]
      target.name = '文字'
      target.text = '双击编辑文字'
    })
    await render([1, 0, 0, 1, 0, 0])
    const area = input()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Sketch 标题\n第二行')
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(close).toHaveBeenCalledTimes(1)
    expect(editor.state.doc.nodes[text.id].text).toBe('Sketch 标题\n第二行')
    expect(editor.state.doc.nodes[text.id].name).toBe('Sketch 标题')
  } finally {
    interfacePreference.set({ uiMode: previousMode })
  }
})

test('RTL caret positioning and pointer hit-testing follow visual right-to-left order without inversion (#2655)', async () => {
  const dejavu = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
  editor.change('RTL Hebrew fixture', doc => {
    doc.fonts = {
      dejavu: { family: 'DejaVu Sans', data: Buffer.from(dejavu).toString('base64'), index: 0 },
    }
    const target = doc.nodes[text.id]
    target.text = 'שלום'
    target.width = 200
    target.height = 40
    target.fontSize = 20
    target.textStyle = { ...defaultTextStyle(), fontId: 'dejavu', direction: 'rtl', align: 'start' }
  })
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  const caretXAt = async (offset: number) => {
    await act(async () => {
      area.focus()
      area.setSelectionRange(offset, offset)
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
      area.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    return Number(mount.querySelector('svg rect[fill="#7755dd"]')!.getAttribute('x'))
  }
  const xs = [await caretXAt(0), await caretXAt(1), await caretXAt(2), await caretXAt(3), await caretXAt(4)]
  // Logical offset 0 starts at visual right (~200) and moves monotonically leftward to offset 4.
  expect(xs[0]).toBeGreaterThan(190)
  for (let i = 0; i < xs.length - 1; i++) {
    expect(xs[i]).toBeGreaterThan(xs[i + 1])
  }
  // Clicking near the visual right resolves to logical start (0); visual left resolves to logical end (4).
  const svg = mount.querySelector('svg')!
  ;(svg as any).setPointerCapture = vi.fn()
  ;(svg as any).getScreenCTM = () => null
  vi.spyOn(mount.firstElementChild as HTMLElement, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 40, width: 200, height: 40, toJSON() {},
  })
  await act(async () => {
    svg.dispatchEvent(new MouseEvent('pointerdown', { clientX: 199, clientY: 12, bubbles: true }))
  })
  expect(area.selectionStart).toBe(0)
  await act(async () => {
    svg.dispatchEvent(new MouseEvent('pointerdown', { clientX: xs[4] - 2, clientY: 12, bubbles: true }))
  })
  expect(area.selectionStart).toBe(4)
})

test('active IME composition preserves draft text and typingStyle until compositionend commits once (#2657)', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(5, 5)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  // Enable bold typingStyle at collapsed caret before starting IME.
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true, cancelable: true }))
  })
  const previewCountBeforeIme = preview.mock.calls.length

  await act(async () => {
    area.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
  })
  // Simulate intermediate pinyin pre-edit keystrokes ('n', 'ni', 'nihao').
  for (const preedit of ['Hello n text', 'Hello ni text', 'Hello nihao text']) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, preedit)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  // Pre-edit is visible on the canvas preview without mutating the committed
  // document or consuming typingStyle.
  const previewCountBeforeCommit = preview.mock.calls.length
  expect(previewCountBeforeCommit).toBeGreaterThan(previewCountBeforeIme)
  expect(preview.mock.calls.at(-1)![0].text).toBe('Hello nihao text')
  expect(editor.state.doc.nodes[text.id].text).toBe('Hello text')

  // Now commit IME result ('你好') once on compositionend.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Hello你好 text')
    area.setSelectionRange(7, 7)
    area.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }))
    // Browser may also fire a trailing input event with the identical value right after compositionend.
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(preview.mock.calls.length).toBe(previewCountBeforeCommit + 1)
  const committedDraft = preview.mock.calls.at(-1)![0]
  expect(committedDraft.text).toBe('Hello你好 text')
  expect(committedDraft.textRuns).toEqual(
    expect.arrayContaining([expect.objectContaining({ start: 5, end: 7, weight: 700 })]),
  )
})

test('right inspector focus keeps rich text editing alive and preserves range formatting', async () => {
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(0, 5)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const bold = toolbar().querySelector<HTMLButtonElement>('button[aria-label="粗体"]')!
  await act(async () => bold.click())
  const inspector = document.createElement('div')
  inspector.className = 'properties-content'
  const inspectorInput = document.createElement('input')
  inspector.append(inspectorInput)
  document.body.append(inspector)
  try {
    await act(async () => {
      inspectorInput.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
      inspectorInput.focus()
    })
    expect(close).not.toHaveBeenCalled()
    expect(mount.querySelector('.rich-text-editor')).not.toBeNull()
    expect(editor.state.doc.nodes[text.id].textRuns).toEqual(
      expect.arrayContaining([expect.objectContaining({ start: 0, end: 5, weight: 700 })]),
    )
    // A whole-layer inspector edit lands without clearing the range run.
    await act(async () => {
      editor.updateProperties([text.id], n => { n.fontSize = 24 }, '修改文字排版')
    })
    await render([1, 0, 0, 1, 0, 0])
    expect(preview.mock.calls.at(-1)![0].fontSize).toBe(24)
    expect(preview.mock.calls.at(-1)![0].textRuns).toEqual(
      expect.arrayContaining([expect.objectContaining({ start: 0, end: 5, weight: 700 })]),
    )
    const complete = Array.from(toolbar().querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '完成')!
    await act(async () => complete.click())
    expect(editor.state.doc.nodes[text.id].fontSize).toBe(24)
    expect(editor.state.doc.nodes[text.id].textRuns).toEqual(
      expect.arrayContaining([expect.objectContaining({ start: 0, end: 5, weight: 700 })]),
    )
  } finally {
    inspector.remove()
  }
})

test('floating rich text toolbar reports Mixed states and font size commits on Enter/blur only', async () => {
  editor.update([text.id], n => {
    n.text = 'Hello text'
    n.fontSize = 12
    n.textRuns = [
      { start: 0, end: 5, weight: 700, fontSize: 20 },
      { start: 5, end: 10, weight: 400, fontSize: 12 },
    ]
  }, 'mixed fixture')
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  try {
    await render([1, 0, 0, 1, 0, 0])
    const area = input()
    await act(async () => {
      area.focus()
      area.setSelectionRange(0, 10)
      document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
    })
    expect(toolbar().querySelector('button[aria-label="粗体"]')!.getAttribute('aria-pressed')).toBe('mixed')
    const sizeInput = toolbar().querySelector<HTMLInputElement>('input[aria-label="选中文字字号"]')!
    const weightInput = toolbar().querySelector<HTMLInputElement>('input[aria-label="选中文字字重"]')!
    expect(sizeInput.value).toBe('')
    expect(sizeInput.placeholder).toBe('混合')
    expect(weightInput.value).toBe('')
    expect(weightInput.placeholder).toBe('混合')
    const styleSelect = toolbar().querySelector<HTMLElement>('[data-testid="rich-text-font-style-select"]')!
    const styleLabel = styleSelect.tagName === 'SELECT'
      ? styleSelect.querySelector('option')?.textContent
      : styleSelect.querySelector('.figma-font-style-label')?.textContent
    expect(styleLabel).toBe('混合')

    const beforeInput = preview.mock.calls.length
    const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      sizeInput.focus()
      setValue.call(sizeInput, '2')
      sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      setValue.call(sizeInput, '24')
      sizeInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(preview.mock.calls.length).toBe(beforeInput)
    await act(async () => {
      sizeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(preview.mock.calls.length).toBeGreaterThan(beforeInput)
    const sizedRuns = preview.mock.calls.at(-1)![0].textRuns
    expect(sizedRuns.length).toBe(2)
    expect(sizedRuns.every((run: any) => run.start >= 0 && run.end <= 10 && run.fontSize === 24)).toBe(true)
  } finally {
    interfacePreference.set({ locale: previous.locale, uiMode: previous.uiMode })
  }
})

test('double click selects a word and triple click selects the paragraph', async () => {
  editor.update([text.id], n => {
    n.text = 'Alpha beta\nGamma delta'
    n.width = 260
    n.height = 90
  }, 'word fixture')
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  const svg = mount.querySelector('svg')!
  ;(svg as any).setPointerCapture = vi.fn()
  ;(svg as any).getScreenCTM = () => null
  vi.spyOn(mount.firstElementChild as HTMLElement, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 260, bottom: 90, width: 260, height: 90, toJSON() {},
  })
  const layout = kernelTextLayout(editor.state.doc.nodes[text.id])
  const glyph = layout.glyphs.find(item => item.cluster >= 1 && item.cluster < 5)!
  // Chromium pointer events carry detail 0; the editor counts a short run of
  // clicks at the same grapheme instead.
  const click = async (clientX: number, clientY: number) => {
    await act(async () => {
      svg.dispatchEvent(new MouseEvent('pointerdown', { clientX, clientY, detail: 0, bubbles: true }))
    })
  }
  // The glyph geometry maps document x/y to the surface coordinates.
  await click(glyph.x + 1, layout.lines[0].y + 2)
  expect(area.selectionStart).toBe(1)
  await click(glyph.x + 1, layout.lines[0].y + 2)
  expect([area.selectionStart, area.selectionEnd]).toEqual([0, 5])
  const second = layout.glyphs.find(item => item.cluster >= 12 && item.cluster < 15)!
  await click(second.x + 1, layout.lines[1].y + 2)
  await click(second.x + 1, layout.lines[1].y + 2)
  await click(second.x + 1, layout.lines[1].y + 2)
  expect([area.selectionStart, area.selectionEnd]).toEqual([11, 22])
})

test('Enter in the text link field writes the link without replacing selected text (#4916)', async () => {
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(0, 10)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const linkInput = toolbar().querySelector<HTMLInputElement>('input[aria-label="文字链接"]')!
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    linkInput.focus()
    setValue.call(linkInput, 'https://example.com')
    linkInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  await act(async () => linkInput.dispatchEvent(enter))
  expect(enter.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(area)
  expect(preview.mock.calls.at(-1)![0].text).toBe('Hello text')
  expect(preview.mock.calls.at(-1)![0].textRuns).toEqual(
    expect.arrayContaining([expect.objectContaining({ start: 0, end: 10, link: 'https://example.com' })]),
  )
  const complete = Array.from(toolbar().querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '完成')!
  await act(async () => complete.click())
  expect(editor.state.doc.nodes[text.id].text).toBe('Hello text')
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual(
    expect.arrayContaining([expect.objectContaining({ start: 0, end: 10, link: 'https://example.com' })]),
  )
})

test('#5191 collapsed caret inside an existing link echoes and updates only that linked range, and Escape cancels link input only', async () => {
  editor.update([text.id], n => {
    n.text = 'Hello World'
    n.width = 220
    n.textRuns = [
      { start: 0, end: 5, weight: 700 },
      { start: 6, end: 11, link: 'https://old.example.com' },
    ]
  }, 'link fixture')
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(8, 8)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  let linkInput = toolbar().querySelector<HTMLInputElement>('input[aria-label="文字链接"]')!
  expect(linkInput.value).toBe('https://old.example.com')
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    linkInput.focus()
    setValue.call(linkInput, 'https://new.example.com')
    linkInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  await act(async () => linkInput.dispatchEvent(enter))
  expect(enter.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(area)
  const updatedRuns = preview.mock.calls.at(-1)![0].textRuns as { start: number; end: number; link?: string; weight?: number }[]
  expect(updatedRuns).toEqual(expect.arrayContaining([
    expect.objectContaining({ start: 6, end: 11, link: 'https://new.example.com' }),
  ]))
  expect(updatedRuns.find(run => run.start === 0 && run.end === 5)?.link).toBeUndefined()
  expect(updatedRuns.find(run => run.start === 0 && run.end === 5)?.weight).toBe(700)

  await act(async () => {
    area.focus()
    area.setSelectionRange(8, 8)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  linkInput = toolbar().querySelector<HTMLInputElement>('input[aria-label="文字链接"]')!
  expect(linkInput.value).toBe('https://new.example.com')
  await act(async () => {
    linkInput.focus()
    setValue.call(linkInput, 'bad-url')
    linkInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => linkInput.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(close).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(area)
  expect(linkInput.value).toBe('https://new.example.com')
  expect(mount.querySelector('[role="alert"]')).toBeNull()
  expect([area.selectionStart, area.selectionEnd]).toEqual([8, 8])

  const complete = Array.from(toolbar().querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '完成')!
  await act(async () => complete.click())
  expect(editor.state.doc.nodes[text.id].text).toBe('Hello World')
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual(expect.arrayContaining([
    expect.objectContaining({ start: 0, end: 5, weight: 700 }),
    expect.objectContaining({ start: 6, end: 11, link: 'https://new.example.com' }),
  ]))
  expect(editor.state.doc.nodes[text.id].textRuns?.some(run => run.start === 0 && run.link)).toBe(false)
})

test('#5191 vertical CJK click selects the row under Y and renders a horizontal caret', async () => {
  editor.update([text.id], n => {
    n.text = '你好世界测试'
    n.width = 48
    n.height = 220
    n.fontSize = 24
    n.textStyle = { ...defaultTextStyle(), writingMode: 'vertical' }
  }, 'vertical fixture')
  const layout = kernelTextLayout(editor.state.doc.nodes[text.id])
  const last = layout.glyphs.find(glyph => glyph.cluster === 5)!
  expect(last).toBeDefined()
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  const svg = mount.querySelector('svg')!
  ;(svg as any).setPointerCapture = vi.fn()
  ;(svg as any).getScreenCTM = () => null
  vi.spyOn(mount.firstElementChild as HTMLElement, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 48, bottom: 220, width: 48, height: 220, toJSON() {},
  })
  const clickY = last.y - last.size / 2
  await act(async () => {
    svg.dispatchEvent(new MouseEvent('pointerdown', {
      clientX: last.x + last.advance / 2, clientY: clickY, detail: 0, bubbles: true,
    }))
  })
  expect([area.selectionStart, area.selectionEnd]).toEqual([5, 5])
  const caretRect = mount.querySelector('svg rect[fill="#7755dd"]')!
  expect(Number(caretRect.getAttribute('width'))).toBeGreaterThan(Number(caretRect.getAttribute('height')))
  expect(Number(caretRect.getAttribute('width'))).toBeCloseTo(layout.lines[0].width, 3)
  expect(Number(caretRect.getAttribute('height'))).toBeCloseTo(1, 3)
  const caretCenterY = Number(caretRect.getAttribute('y')) + Number(caretRect.getAttribute('height')) / 2
  expect(caretCenterY).toBeCloseTo(last.y - last.size, 3)
})

test('Done commits a typed text link after the link field blurs (#4918)', async () => {
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(0, 10)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const linkInput = toolbar().querySelector<HTMLInputElement>('input[aria-label="文字链接"]')!
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    linkInput.focus()
    setValue.call(linkInput, 'https://example.com')
    linkInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => linkInput.blur())
  const complete = Array.from(toolbar().querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === '完成')!
  await act(async () => complete.click())
  expect(editor.state.doc.nodes[text.id].text).toBe('Hello text')
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual(
    expect.arrayContaining([expect.objectContaining({ start: 0, end: 10, link: 'https://example.com' })]),
  )
})

test('editing layout matches the full glyph and line geometry without SVG payloads', () => {
  for (const content of ['Hello, 世界! 😀', 'abc אבג 123', 'a\n\nb\n', 'a\u0301 fi ﬃ']) {
    const n = { ...text, text: content, width: 42, height: 150,
      textStyle: { ...defaultTextStyle(), verticalAlign: 'center' as const } }
    const full = kernelTextLayout(n), editing = kernelTextLayout(n, true)
    expect(editing.glyphs).toEqual(full.glyphs)
    expect(editing.lines).toEqual(full.lines)
    expect(editing.width).toBe(full.width)
    expect(editing.height).toBe(full.height)
    expect(editing.spans).toEqual([])
  }
})

test('#5879 toolbar supports subrange tracking, baseline offset and super/subscript', async () => {
  editor.update([text.id], n => { n.text = 'Hello text'; n.fontSize = 16 }, 'toolbar fixture')
  await render([1, 0, 0, 1, 0, 0])
  const area = input()
  await act(async () => {
    area.focus()
    area.setSelectionRange(1, 4)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  const spacing = toolbar().querySelector<HTMLInputElement>('[data-testid="rich-text-letter-spacing"]')!
  expect(spacing).toBeTruthy()
  await act(async () => {
    spacing.focus()
    setValue.call(spacing, '2.5')
    spacing.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const baseline = toolbar().querySelector<HTMLInputElement>('[data-testid="rich-text-baseline-offset"]')!
  expect(baseline).toBeTruthy()
  await act(async () => {
    baseline.focus()
    setValue.call(baseline, '3')
    baseline.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const previewRuns = preview.mock.calls.at(-1)![0].textRuns as Array<{ start: number; end: number; letterSpacing?: number; baselineOffset?: number }>
  expect(previewRuns).toEqual(expect.arrayContaining([
    expect.objectContaining({ start: 1, end: 4, letterSpacing: 2.5, baselineOffset: 3 }),
  ]))
  const sup = toolbar().querySelector<HTMLButtonElement>('[data-testid="rich-text-superscript"]')!
  expect(sup).toBeTruthy()
  await act(async () => { sup.click() })
  expect(editor.state.doc.nodes[text.id].textRuns?.some(run =>
    run.start <= 1 && run.end >= 4 && (run.baselineOffset ?? 0) > 0)).toBe(true)
  const sub = toolbar().querySelector<HTMLButtonElement>('[data-testid="rich-text-subscript"]')!
  await act(async () => { sub.click() })
  expect(editor.state.doc.nodes[text.id].textRuns?.some(run =>
    run.start <= 1 && run.end >= 4 && (run.baselineOffset ?? 0) < 0)).toBe(true)
})
