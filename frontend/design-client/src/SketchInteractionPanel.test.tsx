// Real React/jsdom and Editor; no Canvas, native window or GPU claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { sketchPrototypeMenuRows } from './sketch-prototype-menu'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor
let rectangle: ReturnType<typeof node>, frame: ReturnType<typeof node>
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLSelectElement', 'HTMLInputElement', 'Node', 'Event', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Interaction inspector')
  frame = node('frame', 0, 0, 320, 640); frame.name = '目标画框'
  rectangle = node('rectangle', 20, 30, 80, 40); rectangle.name = '按钮'
  doc.nodes[frame.id] = frame; doc.nodes[rectangle.id] = rectangle
  doc.pages[0].children = [frame.id, rectangle.id]
  editor = new Editor(doc)
  editor.select([rectangle.id])
  mount = document.createElement('div'); document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
})

async function render() {
  await act(async () => {
    root.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />)
  })
}
async function openOptions(label: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="${label}"]`)
  if (!trigger) throw new Error('missing control ' + label)
  await act(async () => trigger.click())
  const list = document.getElementById(trigger.getAttribute('aria-controls') ?? '')
  if (!list) throw new Error('missing choices ' + label)
  return { trigger, options: [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')] }
}
async function setSelect(label: string, value: string) {
  const { options } = await openOptions(label)
  const option = options.find(o => o.dataset.value === value)
  if (!option) throw new Error('missing option ' + label)
  await act(async () => option.click())
}
async function setNumber(label: string, value: string, commit = true) {
  const control = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(control, value)
    control.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    control.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  if (commit) await act(async () => {
    control.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

test('ordinary Sketch layers expose Target, Trigger, Animation, Duration and Easing on the existing prototype model', async () => {
  await render()
  const section = document.querySelector('.sketch-interaction-panel')!
  expect(section.textContent).toContain('交互')
  for (const label of ['链接到', '触发方式', '动画类型', '时长（毫秒）', '缓动']) expect(section.querySelector(`[aria-label="${label}"]`), label).not.toBeNull()
  const target = document.querySelector<HTMLButtonElement>('[aria-label="链接到"]')!
  expect(target.dataset.value).toBe('')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="触发方式"]')!.disabled).toBe(true)

  await setSelect('链接到', frame.id)
  expect(editor.state.doc.prototype?.interactions[rectangle.id]).toEqual([{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id, transitionStyle: 'none' }] }])

  await render()
  await setSelect('触发方式', 'hover')
  await render()
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].trigger).toBe('hover')
  await setSelect('动画类型', 'dissolve')
  await render()
  await setNumber('时长（毫秒）', '450')
  await setSelect('缓动', 'linear')
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0]).toMatchObject({
    kind: 'navigate', target: frame.id, transitionStyle: 'dissolve', durationMs: 450, easingCurve: 'linear',
  })

  await render()
  await setSelect('链接到', '')
  expect(editor.state.doc.prototype?.interactions[rectangle.id]).toBeUndefined()
})

test('hotspot Link to and the no-selection hint keep their existing behavior', async () => {
  await render()
  await setSelect('链接到', frame.id)
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: frame.id })
  const version = editor.state.version
  await act(async () => {
    editor.select([])
    root.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={true} />)
  })
  expect(document.querySelector('.sketch-interaction-panel')?.textContent).toContain('在画布上拖动以绘制热区')
  expect(editor.state.version).toBe(version)
  await act(async () => {
    root.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />)
  })
  expect(document.querySelector('.sketch-interaction-panel')).toBeNull()
})

test('Sketch frame settings and overlay links use the shared prototype and undo history', async () => {
  await act(async () => { editor.select([frame.id]) })
  await render()
  const start = document.querySelector<HTMLInputElement>('[aria-label="起点"]')!
  await act(async () => { start.click() })
  expect(editor.state.doc.prototype?.startNode).toBe(frame.id)
  await render()
  await setSelect('滚动方向', 'both')
  expect(editor.state.doc.nodes[frame.id].prototypeOverflow).toBe('both')
  await act(async () => { editor.undo(); editor.undo() })
  expect(editor.state.doc.nodes[frame.id].prototypeOverflow).toBeUndefined()
  expect(editor.state.doc.prototype?.startNode).toBeUndefined()

  await act(async () => { editor.select([rectangle.id]) })
  await render()
  expect(document.querySelector('[aria-label="滚动方向"]')).toBeNull()
  await setSelect('链接到', frame.id)
  await render()
  await setSelect('打开方式', 'overlay')
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions).toEqual([
    { kind: 'overlay', target: frame.id },
  ])
  await render()
  await setSelect('链接到', '__previous_frame__')
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions).toEqual([
    { kind: 'back' },
  ])
})

test('Fix position when scrolling pins the layer through one schema-37 undo step', async () => {
  expect(editor.state.doc.schemaVersion).toBe(2)
  await render()
  const box = () => document.querySelector<HTMLInputElement>('[aria-label="滚动时保持固定"]')!
  expect(box().checked).toBe(false)
  await act(async () => { box().click() })
  expect(editor.state.doc.nodes[rectangle.id].fixedToViewport).toBe(true)
  expect(editor.state.doc.schemaVersion).toBe(37)
  await render()
  expect(box().checked).toBe(true)
  await act(async () => { editor.undo() })
  expect(editor.state.doc.nodes[rectangle.id].fixedToViewport).toBeUndefined()
  expect(editor.state.doc.schemaVersion).toBe(2)
  expect(editor.state.doc.nodes[frame.id].fixedToViewport).toBeUndefined()
})

test('one committed duration typing sequence has one undo step and Escape cancels a later draft', async () => {
  await render()
  await setSelect('链接到', frame.id)
  await render()
  await setSelect('动画类型', 'dissolve')
  await render()
  const label = '时长（毫秒）'
  const duration = () => editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0].durationMs
  const field = () => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  const key = async (value: string) => {
    await act(async () => {
      field().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
    })
  }
  const before = editor.state.version
  await setNumber(label, '4', false)
  await setNumber(label, '45', false)
  await setNumber(label, '450', false)
  expect(editor.state.version).toBe(before)
  expect(duration()).toBeUndefined()
  await key('Enter')
  expect(duration()).toBe(450)
  await act(async () => { editor.undo() })
  expect(duration()).toBeUndefined()
  await act(async () => { editor.redo() })
  expect(duration()).toBe(450)
  await render()
  await setNumber(label, '80', false)
  await key('Escape')
  expect(duration()).toBe(450)
  expect(field().value).toBe('450')
})

test('the Interaction inspector exposes the native maintain-scroll flag on navigate actions', async () => {
  await render()
  const flag = () => document.querySelector<HTMLInputElement>('[aria-label="点击后保持滚动位置"]')!
  expect(flag()).not.toBeNull()
  expect(flag().disabled).toBe(true)
  await setSelect('链接到', frame.id)
  await act(async () => {
    editor.change('Stale reset', draft => {
      draft.prototype!.interactions![rectangle.id][0].actions[0].transitionResetScrollPosition = true
    })
  })
  await render()
  expect(flag().disabled).toBe(false)
  expect(flag().checked).toBe(false)
  await act(async () => { flag().click() })
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0]).toMatchObject({
    kind: 'navigate', target: frame.id, transitionPreserveScroll: true,
  })
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0].transitionResetScrollPosition).toBeUndefined()
  await act(async () => { editor.undo() })
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0].transitionPreserveScroll).toBeUndefined()
  expect(editor.state.doc.prototype?.interactions[rectangle.id][0].actions[0].transitionResetScrollPosition).toBe(true)
})

test('floating inspector labels reuse the native prototype menu terms', async () => {
  const rows = new Map(sketchPrototypeMenuRows.map(row => [row.command, row]))
  expect(rows.get('sketch-animation-dissolve')?.zh).toBe('叠化')
  expect(rows.get('sketch-trigger-hover')?.zh).toBe('悬停')
  expect(rows.get('sketch-trigger-press')?.zh).toBe('按下')

  await render()
  await setSelect('链接到', frame.id)
  await act(async () => {
    root.render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} floating />)
  })
  const labels = async (label: string) => {
    const { trigger, options } = await openOptions(label)
    await act(async () => trigger.click())
    return options.map(o => o.textContent)
  }
  expect(await labels('触发方式')).toContain('悬停')
  expect(await labels('触发方式')).toContain('按下')
  expect(await labels('动画类型')).toContain('叠化')
  expect(await labels('触发方式')).not.toContain('悬停时')
  expect(await labels('触发方式')).not.toContain('按下时')
})

test('#6673 pointer delays survive an enter/leave switch without leaking to other triggers', async () => {
  await render()
  await setSelect('链接到', frame.id)
  await render()
  await setSelect('触发方式', 'hover')
  await render()
  const event = () => editor.state.doc.prototype?.interactions[rectangle.id][0]
  const delay = () => document.querySelector<HTMLInputElement>('[aria-label="延迟（毫秒）"]')
  expect(delay()?.value).toBe('0')
  await setNumber('延迟（毫秒）', '250')
  expect(event()).toMatchObject({ trigger: 'hover', delayMs: 250 })
  await setSelect('触发方式', 'leave')
  await render()
  expect(delay()?.value).toBe('250')
  await setNumber('延迟（毫秒）', '120')
  expect(event()).toMatchObject({ trigger: 'leave', delayMs: 120 })
  await setSelect('触发方式', 'click')
  await render()
  expect(delay()).toBeNull()
  expect(event()?.delayMs).toBeUndefined()
  await setSelect('触发方式', 'after-delay')
  expect(event()?.delayMs).toBe(500)
})

test('#6673 Sketch inspector can author touch events without a pointer delay', async () => {
  await render()
  await setSelect('链接到', frame.id)
  for (const trigger of ['touch-down', 'touch-up']) {
    await render()
    await setSelect('触发方式', trigger)
    expect(editor.state.doc.prototype?.interactions[rectangle.id][0].trigger).toBe(trigger)
    expect(document.querySelector('[aria-label="延迟（毫秒）"]')).toBeNull()
  }
})

test('Sketch edits signed spring velocity and restores automatic duration without losing physics (#6673)', async () => {
  const action = () => editor.state.doc.prototype!.interactions[rectangle.id][0].actions[0]
  await render()
  await setSelect('链接到', frame.id)
  await render()
  await setSelect('动画类型', 'dissolve')
  await render()
  await setNumber('时长（毫秒）', '450')
  await render()
  await setSelect('缓动', 'spring')
  await render()
  expect(document.querySelector<HTMLInputElement>('[aria-label="初速度"]')?.value).toBe('0')
  await setNumber('初速度', '-3.5')
  await render()
  expect(action()).toMatchObject({ durationMs: 450, springParams: { mass: 1, stiffness: 170, damping: 18, initialVelocity: -3.5 } })
  await setNumber('初速度', '1000001')
  expect(action().springParams?.initialVelocity).toBe(-3.5)
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="prototype-spring-auto"]')!.click())
  await render()
  expect(action().durationMs).toBeUndefined()
  expect(document.querySelector<HTMLInputElement>('[aria-label="时长（毫秒）"]')?.placeholder).toBe('931')
  await setNumber('阻尼', '25')
  expect(action().springParams).toEqual({ mass: 1, stiffness: 170, damping: 25, initialVelocity: -3.5 })
})

test.each(['链接到', '图层显隐动作'])('#6673 clearing %s preserves the next chord and plain key independently', async label => {
  const { writePrototypeInteractionKey } = await import('./prototype-key-bindings')
  const { effectivePrototypeInteractions } = await import('./prototype')
  const id = rectangle.id
  editor.change('Setup', doc => {
    doc.schemaVersion = 42
    const action = label === '链接到'
      ? { kind: 'navigate' as const, target: frame.id }
      : { kind: 'set-visibility' as const, target: frame.id, value: 'toggle' as const }
    doc.prototype = { interactions: { [id]: [
      { trigger: 'click', actions: [{ ...action }] },
      { trigger: 'key', key: 'K', actions: [{ ...action }] },
      { trigger: 'key', key: 'G', actions: [{ ...action }] },
    ] } }
    writePrototypeInteractionKey(doc, id, 1, 'Cmd+K')
  })
  const before = editor.authoredDocument
  await render()
  await setSelect(label, '')
  expect(effectivePrototypeInteractions(editor.authoredDocument, id).map(event => event.key)).toEqual(['Cmd+K', 'G'])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('#6673 clearing the start action keeps a maintained trigger and its end action', async () => {
  const id = rectangle.id
  editor.change('Setup', doc => {
    doc.schemaVersion = 42
    doc.prototype = { interactions: { [id]: [{
      trigger: 'while-hovering', actions: [{ kind: 'navigate', target: frame.id }],
      endActions: [{ kind: 'set-visibility', target: frame.id, value: 'show' }],
    }] } }
  })
  await render()
  await setSelect('链接到', '')
  expect(editor.authoredDocument.prototype?.interactions[id]?.[0]).toMatchObject({
    trigger: 'while-hovering', actions: [], endActions: [{ kind: 'set-visibility', target: frame.id, value: 'show' }],
  })
})
