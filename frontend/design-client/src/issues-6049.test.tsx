// @vitest-environment jsdom
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { validatePrototype } from './automation/interactions'
import { hasSchemaExtras, initialPrototype, prototypeEvent } from './prototype'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { DesignTools } from './DesignTools'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { export_fig_json } from './generated/design-kernel/design_kernel'
import { decodeFig, importFig } from './import-fig'

let dom: ReturnType<typeof installDom>
let root: Root | undefined
const editors: Editor[] = []

function mount(render: () => React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const cycle = () => act(async () => { root!.render(render()) })
  return { host, cycle }
}

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function inputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

async function commitNumber(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    inputValue(input, value)
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

async function chooseAppSelect(label: string, value: string, scope: ParentNode = document) {
  const trigger = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  expect(trigger, `trigger ${label}`).not.toBeNull()
  await act(async () => { trigger.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!
  expect(option, `option ${label}=${value}`).not.toBeNull()
  await act(async () => { option.click() })
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'FocusEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  document.body.innerHTML = ''
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function prototypeDoc() {
  const doc = blank('Prototype 6049')
  doc.schemaVersion = 38
  const a = node('frame', 0, 0, 200, 200); a.name = 'Screen A'
  const b = node('frame', 240, 0, 200, 200); b.name = 'Screen B'
  const button = node('rectangle', 20, 20, 80, 40); button.name = 'Go'
  const video = node('rectangle', 10, 10, 60, 40); video.name = 'Clip'
  video.fills = [{ id: 'video-fill', kind: 'image', color: '#000000', opacity: 1, visible: true, angle: 0, stops: [], fit: 'cover', blend: 'normal', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', video: 'data:video/webm;base64,GkXfo59Cggh3ZWJt', videoSettings: { autoplay: true, loop: true, muted: true } }]
  a.children = [button.id]
  b.children = [video.id]
  doc.nodes = { [a.id]: a, [b.id]: b, [button.id]: button, [video.id]: video }
  doc.pages[0].children = [a.id, b.id]
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  doc.designSystem.activeModes.theme = 'Light'
  doc.designSystem.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#000000', Dark: '#ffffff' } }
  doc.prototype = { interactions: { [button.id]: [{ trigger: 'click', actions: [
    { kind: 'navigate', target: b.id, transitionStyle: 'dissolve', durationMs: 300, easingCurve: 'ease-out', transitionResetVideoPosition: true },
    { kind: 'scroll-to', target: b.id, scrollOffset: { x: 12, y: -8 } },
  ] }] } }
  return { doc, a, b, button, video }
}

function mountPopover(doc: DesignDocument, editor: Editor, sourceId: string, targetId: string, actionIdx = 0) {
  const link = {
    id: `${sourceId}:0:${actionIdx}`, sourceId, targetId,
    from: { x: 20, y: 20 }, to: { x: 120, y: 20 }, c1: { x: 40, y: 20 }, c2: { x: 100, y: 20 }, offPage: false,
  }
  const { host, cycle } = mount(() => {
    const interaction = editor.state.doc.prototype!.interactions[sourceId][0]
    const action = interaction.actions[actionIdx]
    return <CanvasPrototypeInteractionPopover editor={editor} link={link}
    interaction={interaction} action={action} sourceId={sourceId} eventIdx={0} actionIdx={actionIdx}
    document={editor.state.doc} displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 900, height: 700 }}
    uiMode="figma" rulers={false} locale="en" onClose={() => {}} />
  })
  return { host, cycle }
}

test('scroll offset, reset video and navigate None are model-valid and execute in the prototype state', () => {
  const { doc, b, button, video } = prototypeDoc()
  validatePrototype(doc, doc.prototype)
  expect(hasSchemaExtras(doc.prototype!.interactions[button.id][0].actions[0])).toBe(true)
  expect(hasSchemaExtras(doc.prototype!.interactions[button.id][0].actions[1])).toBe(true)

  const clicked = prototypeEvent(doc, initialPrototype(doc), button.id, 'click', {
    trigger: 'click',
    actions: [{
      kind: 'navigate', target: b.id, transitionStyle: 'none', transitionResetVideoPosition: true,
    }],
  })
  const reset = clicked.mediaRuntime?.[video.id]
  expect(reset).toMatchObject({ currentTime: 0, seekSerial: 1 })
  expect(reset?.playing).toBe(true)

  const scrolled = prototypeEvent(doc, initialPrototype(doc), button.id, 'click', {
    trigger: 'click', actions: [{ kind: 'scroll-to', target: b.id, scrollOffset: { x: 12, y: -8 } }],
  })
  expect(scrolled.scrollTarget).toBe(b.id)
  expect(scrolled.scrollOffset).toEqual({ x: 12, y: -8 })
  const navigated = prototypeEvent(doc, scrolled, button.id, 'click', {
    trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'none' }],
  })
  expect(navigated.scrollOffset).toBeUndefined()

  // Figma's "None" destination: navigate with no target is valid and a no-op at runtime.
  const noneDoc = blank('None destination')
  noneDoc.schemaVersion = 38
  const screen = node('frame', 0, 0, 100, 100)
  noneDoc.nodes[screen.id] = screen
  noneDoc.pages[0].children = [screen.id]
  noneDoc.prototype = { interactions: { [screen.id]: [{ trigger: 'click', actions: [{ kind: 'navigate' }] }] } }
  validatePrototype(noneDoc, noneDoc.prototype)
  expect(prototypeEvent(noneDoc, initialPrototype(noneDoc), screen.id, 'click').current).toBe(screen.id)
  expect(() => validatePrototype(noneDoc, { interactions: { [screen.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: 'missing' }] }] } })).toThrow('Action target not found')

  const bad = prototypeDoc()
  bad.doc.prototype!.interactions[bad.button.id][0].actions[1].scrollOffset = { x: Number.NaN, y: 0 }
  expect(() => validatePrototype(bad.doc, bad.doc.prototype)).toThrow('Invalid scrollOffset.x')
})

test('DesignTools initializes a default action on Add interaction and edits scroll offset and reset video state', async () => {
  const { doc, button, b } = prototypeDoc()
  doc.prototype!.interactions[button.id][0].actions = [{ kind: 'scroll-to', target: b.id }]
  const editor = editorFor(doc)
  editor.select([button.id])
  const { cycle } = mount(() => <PendingEditContext.Provider value={editor}>
    <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
  </PendingEditContext.Provider>)
  await cycle()
  const offsetX = document.querySelector<HTMLInputElement>('[data-testid="prototype-scroll-offset-x"]')!
  const offsetY = document.querySelector<HTMLInputElement>('[data-testid="prototype-scroll-offset-y"]')!
  await commitNumber(offsetX, '14')
  await commitNumber(offsetY, '-6')
  expect(editor.state.doc.prototype!.interactions[button.id][0].actions[0].scrollOffset).toEqual({ x: 14, y: -6 })
  const controls = document.querySelector('[data-testid="prototype-scroll-offset-editor"]')
  if (!controls) throw new Error('missing scroll controls')
  const scrollAction = () => editor.state.doc.prototype?.interactions[button.id][0].actions[0]
  await chooseAppSelect('Scroll alignment X', 'center', controls)
  await cycle()
  await chooseAppSelect('Scroll alignment Y', 'end', controls)
  expect(scrollAction()).toMatchObject({ alignX: 'center', alignY: 'end', scrollOffset: { x: 14, y: -6 } })
  await cycle()
  await chooseAppSelect('Scroll alignment X', 'start', controls)
  expect(scrollAction()?.alignX).toBeUndefined()
  expect(scrollAction()?.alignY).toBe('end')
  await act(async () => { editor.undo() })
  expect(scrollAction()?.alignX).toBe('center')
  await cycle()
  const resetVideo = document.querySelector<HTMLInputElement>('input[aria-label="重置视频状态"]')!
  await act(async () => { resetVideo.click() })
  expect(editor.state.doc.prototype!.interactions[button.id][0].actions[0].transitionResetVideoPosition).toBe(true)
  await act(async () => { resetVideo.click() })
  expect(editor.state.doc.prototype!.interactions[button.id][0].actions[0].transitionResetVideoPosition).toBeUndefined()

  await act(async () => root?.unmount())
  const single = blank('Single frame')
  single.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 200)
  single.nodes[frame.id] = frame
  single.pages[0].children = [frame.id]
  const singleEditor = editorFor(single)
  singleEditor.select([frame.id])
  const { host, cycle: cycleSingle } = mount(() => <PendingEditContext.Provider value={singleEditor}>
    <DesignTools editor={singleEditor} initialTab="prototype" embedded onClose={() => {}} />
  </PendingEditContext.Provider>)
  await cycleSingle()
  const addButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => /添加交互|Add Interaction/i.test(button.textContent ?? ''))!
  await act(async () => addButton.click())
  expect(singleEditor.state.doc.prototype!.interactions[frame.id][0]).toEqual({
    trigger: 'click',
    actions: [{ kind: 'navigate', durationMs: 300, easingCurve: 'ease-out' }],
  })
})

test('canvas interaction popover supports set-variable-mode, custom easing, behavior switches and scroll offset', async () => {
  const { doc, button, b } = prototypeDoc()
  const editor = editorFor(doc)
  const { host, cycle } = mountPopover(doc, editor, button.id, b.id)
  await cycle()
  const action0 = () => editor.state.doc.prototype!.interactions[button.id][0].actions[0]

  for (const label of ['Smart Animate matching layers', 'Preserve scroll position', 'Reset scroll position', 'Reset component state', 'Reset video state']) {
    expect(host.querySelector(`input[aria-label="${label}"]`), label).not.toBeNull()
  }
  const preserve = host.querySelector<HTMLInputElement>('input[aria-label="Preserve scroll position"]')!
  await act(async () => { preserve.click() })
  expect(action0().transitionPreserveScroll).toBe(true)
  const resetScroll = host.querySelector<HTMLInputElement>('input[aria-label="Reset scroll position"]')!
  await act(async () => { resetScroll.click() })
  expect(action0().transitionResetScrollPosition).toBe(true)
  const resetComponent = host.querySelector<HTMLInputElement>('input[aria-label="Reset component state"]')!
  await act(async () => { resetComponent.click() })
  expect(action0().transitionResetInteractiveComponents).toBe(true)
  const resetVideo = host.querySelector<HTMLInputElement>('input[aria-label="Reset video state"]')!
  await act(async () => { resetVideo.click() })
  expect(action0().transitionResetVideoPosition).toBeUndefined()
  const smart = host.querySelector<HTMLInputElement>('input[aria-label="Smart Animate matching layers"]')!
  await act(async () => { smart.click() })
  expect(action0().transitionShouldSmartAnimate).toBe(false)

  await chooseAppSelect('Easing', 'custom-bezier')
  expect(action0().easingCurve).toBe('cubic-bezier(0.25, 0.1, 0.25, 1)')
  expect(host.querySelector('[data-testid="prototype-bezier-editor"]')).not.toBeNull()
  await commitNumber(host.querySelector<HTMLInputElement>('input[aria-label="x1"]')!, '0.6')
  expect(action0().easingCurve).toBe('cubic-bezier(0.6, 0.1, 0.25, 1)')

  await chooseAppSelect('Easing', 'custom-spring')
  expect(action0().easingCurve).toBe('custom-spring')
  expect(action0().springPreset).toBe('custom')
  expect(action0().springParams).toEqual({ mass: 1, stiffness: 170, damping: 18 })
  expect(host.querySelector('[data-testid="prototype-spring-editor"]')).not.toBeNull()
  await commitNumber(host.querySelector<HTMLInputElement>('input[aria-label="mass"]')!, '2')
  expect(action0().springParams?.mass).toBe(2)

  await chooseAppSelect('Action', 'set-variable-mode')
  await cycle()
  expect(action0().kind).toBe('set-variable')
  expect(action0().springParams).toBeUndefined()
  expect(action0().transitionStyle).toBeUndefined()
  expect(action0().targetVariableSetId).toBe('theme')
  expect(action0().targetVariableModeId).toBe('Light')
  expect(host.querySelector('button[aria-label="Variable mode"]')).not.toBeNull()
  await chooseAppSelect('Variable mode', 'Dark')
  expect(action0().targetVariableModeId).toBe('Dark')

  await act(async () => root?.unmount())
  const scrollCase = prototypeDoc()
  scrollCase.doc.prototype!.interactions[scrollCase.button.id][0].actions = [{ kind: 'scroll-to', target: scrollCase.b.id }]
  const scrollEditor = editorFor(scrollCase.doc)
  const scroll = mountPopover(scrollCase.doc, scrollEditor, scrollCase.button.id, scrollCase.b.id)
  await scroll.cycle()
  const inputX = scroll.host.querySelector<HTMLInputElement>('input[aria-label="Scroll offset X"]')!
  const inputY = scroll.host.querySelector<HTMLInputElement>('input[aria-label="Scroll offset Y"]')!
  await commitNumber(inputX, '12')
  await commitNumber(inputY, '-3')
  expect(scrollEditor.state.doc.prototype!.interactions[scrollCase.button.id][0].actions[0].scrollOffset).toEqual({ x: 12, y: -3 })
  const selectedAction = () => scrollEditor.state.doc.prototype?.interactions[scrollCase.button.id][0].actions[0]
  await chooseAppSelect('Scroll alignment Y', 'center')
  await scroll.cycle()
  expect(selectedAction()).toMatchObject({ alignY: 'center', scrollOffset: { x: 12, y: -3 } })
  await chooseAppSelect('Action', 'navigate')
  expect(selectedAction()?.kind).toBe('navigate')
  expect(selectedAction()?.alignY).toBeUndefined()
  expect(selectedAction()?.scrollOffset).toBeUndefined()
})

test('#6049 prototype scroll offset and reset video round-trip through .fig export and import', () => {
  const { doc, video } = prototypeDoc()
  // FIG refuses embedded video. Exercise the navigation fields independently
  // using the same clip's static poster as the portable image.
  expect(() => export_fig_json(JSON.stringify(doc))).toThrow(/video paint/)
  delete video.fills[0].video
  delete video.fills[0].videoSettings
  const bytes = export_fig_json(JSON.stringify(doc))
  const raw = decodeFig(bytes).data.nodeChanges as Array<Record<string, any>>
  const rawActions = raw
    .filter(change => Array.isArray(change.prototypeInteractions))
    .flatMap(change => change.prototypeInteractions)
    .flatMap((interaction: Record<string, any>) => interaction.actions ?? [])
  const rawNavigate = rawActions.find((action: Record<string, any>) => action.navigationType === 'NAVIGATE')!
  expect(rawNavigate.transitionResetVideoPosition).toBe(true)
  const rawScroll = rawActions.find((action: Record<string, any>) => action.navigationType === 'SCROLL_TO')!
  expect(rawScroll.extraScrollOffset).toEqual({ x: 12, y: -8 })

  const reopened = importFig(bytes).document
  const source = Object.values(reopened.nodes).find(node => node.name === 'Go')!
  const actions = reopened.prototype!.interactions[source.id][0].actions
  expect(actions[0]).toMatchObject({ kind: 'navigate', transitionResetVideoPosition: true })
  expect(actions[1]).toMatchObject({ kind: 'scroll-to', scrollOffset: { x: 12, y: -8 } })
})

function branchingPopover() {
  const fixture = prototypeDoc()
  const { doc, button } = fixture
  doc.prototype!.interactions[button.id][0].actions = [{
    kind: 'if', expression: { kind: 'literal', value: true }, thenActions: [{ kind: 'back' }],
    elseIf: [{ condition: { kind: 'literal', value: false }, actions: [{ kind: 'back' }] }],
    elseActions: [],
  }]
  return fixture
}

test('#7626 changing a conditional action discards every branch', async () => {
  const { doc, button, b } = branchingPopover()
  const editor = editorFor(doc)
  await mountPopover(doc, editor, button.id, b.id).cycle()
  await chooseAppSelect('Action', 'back')
  expect(editor.state.doc.prototype!.interactions[button.id][0].actions).toEqual([{ kind: 'back' }])
})

test.each(['viewer', 'library'])('#7626 protects prototype controls and logic for %s', async mode => {
  const { doc, button, b } = branchingPopover()
  if (mode === 'library') {
    doc.designSystem!.sketchContainers = { figDocument: { source: 'figma', internalPages: [doc.pages[0].id] } }
    doc.pages.unshift({ ...doc.pages[0], id: 'editable', children: [] })
  }
  const editor = editorFor(doc)
  if (mode === 'viewer') editor.setMutationRestriction('Viewer')
  const { cycle, host } = mountPopover(doc, editor, button.id, b.id)
  await cycle()
  for (const selector of ['button[aria-label="Action"]', 'details fieldset', '[data-testid="prototype-action-add"]', '[data-testid="prototype-interaction-delete"]']) {
    expect(host.querySelector(selector)?.matches(':disabled'), selector).toBe(true)
  }
})

test('#7626 hidden variables cannot become automatic targets in either picker', async () => {
  const { doc, button, b } = branchingPopover()
  doc.designSystem!.variables.brand.scopes = []
  const editor = editorFor(doc)
  const { cycle, host } = mountPopover(doc, editor, button.id, b.id)
  await cycle()
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!.click() })
  expect(document.querySelector<HTMLButtonElement>('[role="option"][data-value="set-variable"]')?.disabled).toBe(true)
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Action"]')!.click() })
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  await act(async () => { host.querySelector<HTMLButtonElement>('details button[role="combobox"][data-value="if"]')!.click() })
  expect(document.querySelector<HTMLButtonElement>('[role="option"][data-value="set-variable"]')?.disabled).toBe(true)
})

test.each(['popover', 'inspector'])('#6673 %s edits the pointer delay and clears it on unrelated triggers', async surface => {
  const { doc, b, button } = prototypeDoc()
  const editor = editorFor(doc)
  editor.select([button.id])
  const { host, cycle } = surface === 'popover'
    ? mountPopover(doc, editor, button.id, b.id)
    : mount(() => <PendingEditContext.Provider value={editor}>
      <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
    </PendingEditContext.Provider>)
  const interaction = () => editor.state.doc.prototype?.interactions[button.id][0]
  const delay = () => host.querySelector<HTMLInputElement>('input[aria-label^="Delay"]')
  await cycle()
  expect(delay()).toBeNull()
  const switchTrigger = async (trigger: string) => {
    const label = host.querySelector('.interaction-card button[aria-label]')?.getAttribute('aria-label') ?? 'Trigger'
    await chooseAppSelect(label, trigger, host)
    await cycle()
  }
  await switchTrigger('hover')
  expect(delay()?.value).toBe('0')
  const field = delay()
  if (!field) throw new Error('Missing delay')
  await commitNumber(field, '245')
  expect(interaction()).toMatchObject({ trigger: 'hover', delayMs: 245 })
  await switchTrigger('leave')
  expect(delay()?.value).toBe('245')
  expect(interaction()).toMatchObject({ trigger: 'leave', delayMs: 245 })
  await switchTrigger('click')
  expect(delay()).toBeNull()
  expect(interaction()?.delayMs).toBeUndefined()
  await switchTrigger('after-delay')
  expect(delay()?.value).toBe(surface === 'popover' ? '300' : '0')
  await switchTrigger('hover')
  expect(delay()?.value).toBe('0')
  expect(interaction()?.delayMs).toBeUndefined()
})

test('#6673 inspector can author distinct touch down and up events', async () => {
  const { doc, button } = prototypeDoc()
  const editor = editorFor(doc)
  editor.select([button.id])
  const { host, cycle } = mount(() => <PendingEditContext.Provider value={editor}>
    <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
  </PendingEditContext.Provider>)
  await cycle()
  for (const trigger of ['touch-down', 'touch-up']) {
    const control = host.querySelector('.interaction-card button[aria-label]')
    await chooseAppSelect(control?.getAttribute('aria-label') ?? 'Trigger', trigger, host)
    await cycle()
    expect(editor.state.doc.prototype?.interactions[button.id][0].trigger).toBe(trigger)
    expect(host.querySelector('input[aria-label^="Delay"]')).toBeNull()
  }
})

test('canvas spring fields preserve manual timing and can resume physical timing (#6673)', async () => {
  const { doc, button, b } = prototypeDoc()
  const editor = editorFor(doc)
  const { host, cycle } = mountPopover(doc, editor, button.id, b.id)
  const action = () => editor.state.doc.prototype!.interactions[button.id][0].actions[0]
  const input = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  await cycle()
  await chooseAppSelect('Easing', 'custom-spring')
  expect(input('Initial velocity')?.value).toBe('0')
  await commitNumber(input('Initial velocity'), '-3.5')
  expect(action()).toMatchObject({ durationMs: 300, springParams: { mass: 1, stiffness: 170, damping: 18, initialVelocity: -3.5 } })
  const auto = host.querySelector<HTMLButtonElement>('[data-testid="prototype-spring-auto"]')!
  expect(auto.textContent).toContain('931')
  await act(async () => auto.click())
  expect(action().durationMs).toBeUndefined()
  expect(input('Duration (ms)').value).toBe('931')
  await commitNumber(input('mass'), '2')
  expect(action().springParams?.initialVelocity).toBe(-3.5)
  expect(input('Duration (ms)').value).not.toBe('931')
  await commitNumber(input('Duration (ms)'), '500')
  expect(action().durationMs).toBe(500)
})

test('inspector edits an implicit spring preset without losing its tuning or replacing a bound duration (#6673)', async () => {
  const { doc, button, b } = prototypeDoc()
  doc.designSystem!.variables.time = { name: 'Time', kind: 'timing', collection: 'theme', values: { Light: 240, Dark: 340 } }
  doc.prototype!.interactions[button.id][0].actions = [{
    kind: 'navigate', target: b.id, transitionStyle: 'dissolve', easingCurve: 'bouncy-spring', transitionDurationVar: 'time',
  }]
  const editor = editorFor(doc)
  editor.select([button.id])
  const { host, cycle } = mount(() => <PendingEditContext.Provider value={editor}>
    <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />
  </PendingEditContext.Provider>)
  const action = () => editor.state.doc.prototype!.interactions[button.id][0].actions[0]
  await cycle()
  expect(host.querySelector('[data-testid="prototype-spring-auto"]')).toBeNull()
  const velocity = host.querySelector<HTMLInputElement>('[data-testid="prototype-spring-initialVelocity"]')!
  expect(velocity?.value).toBe('0')
  await commitNumber(velocity, '3.25')
  expect(action()).toMatchObject({
    transitionDurationVar: 'time', springPreset: 'custom', springParams: { mass: 1, stiffness: 600, damping: 15, initialVelocity: 3.25 },
  })
  await act(async () => { editor.undo() })
  expect(action().springParams).toBeUndefined()
  expect(action().transitionDurationVar).toBe('time')
})
