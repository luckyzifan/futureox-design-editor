// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Layers } from './Layers'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { layerDropPlan } from './layer-drop'
import { layerFindResults, locateLayerFindResult, replaceLayerFindText, type LayerFindOptions } from './layer-find'
import { blank, defaultLayout, defaultSizing, node, uid, type DesignDocument } from './model'
import { emptySystem, installLibrary, type LibraryPackage } from './design-system'
import { createMain, insertInstance } from './components'

let root: Root | undefined
let editor: Editor | undefined

function rect(top: number, height: number): DOMRect {
  return { left: 0, right: 240, top, bottom: top + height, width: 240, height, x: 0, y: top, toJSON: () => ({}) }
}

function pointerEvent(type: string, clientX: number, clientY: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  return event
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const captured = new Map<HTMLElement, Set<number>>()
  HTMLElement.prototype.setPointerCapture = function (id: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(id)
  }
  HTMLElement.prototype.hasPointerCapture = function (id: number) { return captured.get(this)?.has(id) ?? false }
  HTMLElement.prototype.releasePointerCapture = function (id: number) { captured.get(this)?.delete(id) }
  interfacePreference.reset()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

async function mountLayers(target: Editor, showPages = false) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Layers editor={target} showPages={showPages} />))
  return host
}

test('#2670: Sketch layer name single-click restores single selection and Esc during name range drag restores initial selection', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Sketch Layers')
  const wash = node('rectangle', 0, 0, 40, 40); wash.name = 'Wash'
  const stack = node('frame', 60, 0, 80, 80); stack.name = 'Stack'
  const other = node('rectangle', 160, 0, 40, 40); other.name = 'Other'
  doc.nodes = { [wash.id]: wash, [stack.id]: stack, [other.id]: other }
  // Reversed painter order displays: Wash, Stack, Other
  doc.pages[0].children = [other.id, stack.id, wash.id]
  editor = new Editor(doc)
  await mountLayers(editor)

  const list = document.querySelector<HTMLDivElement>('.layer-list')!
  const inner = list.firstElementChild as HTMLDivElement
  const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!
  const nameOf = (id: string) => rowOf(id).querySelector<HTMLElement>('.layer-name')!
  list.getBoundingClientRect = () => rect(0, 200)
  inner.getBoundingClientRect = () => rect(0, 75)
  rowOf(wash.id).getBoundingClientRect = () => rect(0, 25)
  rowOf(stack.id).getBoundingClientRect = () => rect(25, 25)
  rowOf(other.id).getBoundingClientRect = () => rect(50, 25)

  // 1. Plain click on Wash name selects Wash without setting pointer capture on list.
  await act(async () => {
    nameOf(wash.id).dispatchEvent(pointerEvent('pointerdown', 60, 12))
    nameOf(wash.id).dispatchEvent(pointerEvent('pointerup', 60, 12))
    nameOf(wash.id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
  })
  expect(list.hasPointerCapture(1)).toBe(false)
  expect(editor.state.selection).toEqual([wash.id])

  // 2. Drag from Wash name to Stack name selects both [Wash, Stack].
  document.elementFromPoint = (_x, y) => (y < 25 ? nameOf(wash.id) : nameOf(stack.id))
  await act(async () => {
    nameOf(wash.id).dispatchEvent(pointerEvent('pointerdown', 60, 12))
    nameOf(wash.id).dispatchEvent(pointerEvent('pointermove', 60, 20))
    // After capture moves to list, subsequent pointermove/pointerup fire on list.
    list.dispatchEvent(pointerEvent('pointermove', 60, 36))
    list.dispatchEvent(pointerEvent('pointerup', 60, 36))
  })
  expect(editor.state.selection).toEqual([wash.id, stack.id])

  // 3. Plain click on Wash name inside multi-selection restores single selection [Wash].
  await act(async () => {
    nameOf(wash.id).dispatchEvent(pointerEvent('pointerdown', 60, 12))
    nameOf(wash.id).dispatchEvent(pointerEvent('pointerup', 60, 12))
    nameOf(wash.id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
  })
  expect(editor.state.selection).toEqual([wash.id])

  // 4. Drag from Wash to Stack, press Escape while holding pointer, then release even back on Wash:
  // initial selection [Wash] is restored and trailing click is suppressed.
  await act(async () => {
    nameOf(wash.id).dispatchEvent(pointerEvent('pointerdown', 60, 12))
    nameOf(wash.id).dispatchEvent(pointerEvent('pointermove', 60, 20))
    list.dispatchEvent(pointerEvent('pointermove', 60, 36))
  })
  expect(editor.state.selection).toEqual([wash.id, stack.id])
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(editor.state.selection).toEqual([wash.id])
  // Simulate delayed release back on Stack (or Wash) followed by a stray click: selection stays [Wash].
  await act(async () => {
    nameOf(stack.id).dispatchEvent(pointerEvent('pointerup', 60, 36))
    nameOf(stack.id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
  })
  expect(editor.state.selection).toEqual([wash.id])
})

test('#2666-1: global Find/Replace excludes hidden internal canvas and read-only libraries, uses switchPage, and preserves instance inheritance', () => {
  const doc = blank('FindScope')
  doc.schemaVersion = 4
  const visiblePage = doc.pages[0]
  const page2 = { id: uid(), name: 'Page 2', background: '#ffffff', children: [] as string[] }
  const internalPage = { id: uid(), name: 'Internal Only Canvas', background: '#ffffff', children: [] as string[] }
  doc.pages.push(page2, internalPage)

  const userTxt = node('text', 0, 0, 120, 24); userTxt.name = 'UserLabel'; userTxt.text = 'Hello World'
  const page2Txt = node('text', 0, 0, 120, 24); page2Txt.name = 'P2Label'; page2Txt.text = 'Hello Page2'
  const internalTxt = node('text', 0, 0, 120, 24); internalTxt.name = 'InternalLabel'; internalTxt.text = 'Hello Internal'
  const compTxt = node('text', 0, 0, 120, 24); compTxt.name = 'CompText'; compTxt.text = 'Hello Master'
  doc.nodes = {
    [userTxt.id]: userTxt,
    [page2Txt.id]: page2Txt,
    [internalTxt.id]: internalTxt,
    [compTxt.id]: compTxt,
  }
  visiblePage.children = [userTxt.id, compTxt.id]
  page2.children = [page2Txt.id]
  internalPage.children = [internalTxt.id]

  const masterId = createMain(doc, [compTxt.id], visiblePage.id, true)
  const instInheritedId = insertInstance(doc, masterId, visiblePage.id, { x: 200, y: 0 })
  const instOverriddenId = insertInstance(doc, masterId, visiblePage.id, { x: 400, y: 0 })

  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = { figDocument: { source: 'figma', internalPages: [internalPage.id] } }

  // Install an external read-only library containing matching text.
  const libDoc = blank('ExternalLib')
  libDoc.schemaVersion = 4
  const libComp = node('frame', 0, 0, 100, 40); libComp.name = 'Hello LibComp'; libComp.component = { variants: {}, properties: {} }
  const libTxt = node('text', 0, 0, 80, 20); libTxt.name = 'Hello LibText'; libTxt.text = 'Hello Library'
  libComp.children = [libTxt.id]
  libDoc.nodes = { [libComp.id]: libComp, [libTxt.id]: libTxt }
  libDoc.pages[0].children = [libComp.id]
  const pkg: LibraryPackage = { format: 'forma-library', id: libDoc.id, name: 'ExternalLib', version: 1, digest: 'v1', document: libDoc }
  installLibrary(doc, pkg)

  editor = new Editor(doc)
  // Give instOverridden an explicit text override.
  const overriddenDerived = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instOverriddenId && n.kind === 'text',
  )!
  const inheritedDerived = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instInheritedId && n.kind === 'text',
  )!
  editor.update([overriddenDerived.id], { text: 'Hello Custom' })

  const libLocalTxtId = editor.state.doc.designSystem!.libraries[libDoc.id].nodeMap[libTxt.id]
  const opts: LayerFindOptions = { query: 'Hello', scope: 'file', pageId: visiblePage.id, matchCase: false, wholeWords: false, types: new Set() }
  const results = layerFindResults(editor.state.doc, opts)
  const hitIds = results.map(r => r.id)
  expect(hitIds).toContain(userTxt.id)
  expect(hitIds).toContain(page2Txt.id)
  expect(hitIds).not.toContain(internalTxt.id)
  expect(hitIds).not.toContain(libLocalTxtId)
  expect(results.some(r => r.pageId === internalPage.id)).toBe(false)

  // locateLayerFindResult refuses hidden internal page and library nodes.
  expect(locateLayerFindResult(editor, { id: internalTxt.id, pageId: internalPage.id, pageName: internalPage.name, name: internalTxt.name, type: 'text' })).toBe(false)
  expect(editor.state.page).toBe(visiblePage.id)

  // locateLayerFindResult switches user pages via switchPage and preserves outgoing page camera.
  const page1View = { x: 123, y: -45, zoom: 2 }
  editor.set({ view: page1View })
  expect(locateLayerFindResult(editor, { id: page2Txt.id, pageId: page2.id, pageName: page2.name, name: page2Txt.name, type: 'text' })).toBe(true)
  expect(editor.state.page).toBe(page2.id)
  expect(editor.state.selection).toEqual([page2Txt.id])
  editor.switchPage(visiblePage.id)
  expect(editor.state.view).toEqual(page1View)

  // Replace All skips hidden internal and library nodes even if explicitly passed,
  // and preserves inheritance on instInherited while updating instOverridden.
  const textHits = layerFindResults(editor.state.doc, { ...opts, textOnly: true })
  const changed = replaceLayerFindText(
    editor,
    [...textHits, { id: internalTxt.id }, { id: libLocalTxtId }],
    'Hello',
    'Hi',
    false,
    false,
    'all',
  )
  expect(changed).toBeGreaterThanOrEqual(4)
  expect(editor.state.doc.nodes[internalTxt.id].text).toBe('Hello Internal')
  expect(editor.state.doc.nodes[libLocalTxtId].text).toBe('Hello Library')
  expect(editor.state.doc.nodes[userTxt.id].text).toBe('Hi World')
  expect(editor.state.doc.nodes[compTxt.id].text).toBe('Hi Master')
  const inheritedAfter = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instInheritedId && n.kind === 'text',
  )!
  const overriddenAfter = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instOverriddenId && n.kind === 'text',
  )!
  expect(inheritedAfter.text).toBe('Hi Master')
  expect(overriddenAfter.text).toBe('Hi Custom')
  // Inheritance preserved: no redundant text override written onto instInherited!
  expect(editor.state.doc.nodes[instInheritedId].instance?.overrides).toEqual({})
  // Further master edits still propagate to instInherited!
  editor.update([compTxt.id], { text: 'Master Updated' })
  const inheritedFollowup = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === instInheritedId && n.kind === 'text',
  )!
  expect(inheritedFollowup.text).toBe('Master Updated')
  expect(inheritedDerived.id).toBeTruthy()
})

test('#2666-2: drag-reparent enforces section, mask, auto-layout sizing, component/instance invariants, and Figma page drag', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('ReparentRules')
  const pageId = doc.pages[0].id
  const page2 = { id: uid(), name: 'Page 2', background: '#ffffff', children: [] as string[] }
  doc.pages.push(page2)

  const freeFrame = node('frame', 0, 0, 200, 200); freeFrame.name = 'FreeFrame'
  const section = node('section', 250, 0, 200, 200); section.name = 'Sec'
  const maskGroup = node('group', 0, 250, 100, 100); maskGroup.name = 'MaskGroup'
  const maskRect = node('rectangle', 0, 0, 50, 50); maskRect.name = 'Mask'; maskRect.mask = true; maskRect.maskType = 'alpha'; maskRect.maskChain = 'start'
  maskGroup.children = [maskRect.id]

  const autoFrame = node('frame', 0, 400, 200, 100); autoFrame.name = 'Auto'
  autoFrame.layout = { ...defaultLayout(), mode: 'horizontal' }
  const fillChild = node('rectangle', 0, 0, 60, 40); fillChild.name = 'FillChild'
  fillChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', absolute: true }
  autoFrame.children = [fillChild.id]

  const compA = node('frame', 500, 0, 100, 100); compA.name = 'CompA'; compA.component = { variants: {}, properties: {} }
  const compB = node('frame', 650, 0, 100, 100); compB.name = 'CompB'; compB.component = { variants: {}, properties: {} }
  const compSet = node('frame', 800, 0, 200, 120); compSet.name = 'Set'; compSet.componentSet = true
  const variant = node('frame', 10, 10, 80, 40); variant.name = 'Var1'; variant.component = { variants: { State: 'Default' }, properties: {} }
  compSet.children = [variant.id]
  const plainShape = node('rectangle', 1050, 0, 40, 40); plainShape.name = 'Shape'

  doc.schemaVersion = 4
  doc.nodes = Object.fromEntries(
    [freeFrame, section, maskGroup, maskRect, autoFrame, fillChild, compA, compB, compSet, variant, plainShape].map(n => [n.id, n]),
  )
  doc.pages[0].children = [freeFrame.id, section.id, maskGroup.id, autoFrame.id, compA.id, compB.id, compSet.id, plainShape.id]

  const compAChild = node('rectangle', 10, 10, 20, 20); compAChild.componentKey = 'child1'
  doc.nodes[compAChild.id] = compAChild
  compA.children = [compAChild.id]
  const instId = insertInstance(doc, compA.id, pageId, { x: 500, y: 150 })

  editor = new Editor(doc)
  const instChild = Object.values(editor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId)!
  const parents = editor.parentMap()

  // 1. Figma section cannot drop inside a regular frame (both plan and reparentMany reject).
  expect(layerDropPlan(editor.state.doc, pageId, [section.id], freeFrame.id, 'inside', parents)).toBeUndefined()
  const beforeSection = editor.state.doc
  editor.reparentMany([section.id], freeFrame.id)
  expect(editor.state.doc).toBe(beforeSection)

  // 2. Illegal instance/component drop targets are rejected by layerDropPlan and reparentMany.
  expect(layerDropPlan(editor.state.doc, pageId, [plainShape.id], instId, 'inside', parents)).toBeUndefined()
  expect(layerDropPlan(editor.state.doc, pageId, [instChild.id], freeFrame.id, 'inside', parents)).toBeUndefined()
  expect(layerDropPlan(editor.state.doc, pageId, [compB.id], compA.id, 'inside', parents)).toBeUndefined()
  expect(layerDropPlan(editor.state.doc, pageId, [plainShape.id], compSet.id, 'inside', parents)).toBeUndefined()

  // 3. Moving mask:true to page root clears mask, maskType, and maskChain.
  editor.reparentMany([maskRect.id], pageId)
  expect(editor.state.doc.nodes[maskRect.id].mask).toBe(false)
  expect(editor.state.doc.nodes[maskRect.id].maskType).toBeUndefined()
  expect(editor.state.doc.nodes[maskRect.id].maskChain).toBeUndefined()

  // 4. Moving Auto Layout fill/absolute child out to freeFrame clears fill -> fixed and absolute -> false.
  editor.reparentMany([fillChild.id], freeFrame.id)
  expect(editor.state.doc.nodes[fillChild.id].sizing?.width).toBe('fixed')
  expect(editor.state.doc.nodes[fillChild.id].sizing?.height).toBe('fixed')
  expect(editor.state.doc.nodes[fillChild.id].sizing?.absolute).toBe(false)

  // 5. Figma mode allows dragging a layer to another page row.
  await mountLayers(editor, true)
  const expandPagesBtn = document.querySelector<HTMLButtonElement>('button.pages-current')!
  if (expandPagesBtn.getAttribute('aria-expanded') === 'false') {
    await act(async () => expandPagesBtn.click())
  }
  const page2Row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${page2.id}"]`)!
  const shapeRow = document.querySelector<HTMLElement>(`[data-testid="layer-${plainShape.id}"]`)!
  document.elementFromPoint = () => page2Row
  await act(async () => {
    shapeRow.dispatchEvent(pointerEvent('pointerdown', 40, 100))
    shapeRow.dispatchEvent(pointerEvent('pointermove', 40, 20))
  })
  expect(page2Row.getAttribute('data-layer-drop-target')).toBe('true')
  await act(async () => {
    document.querySelector<HTMLElement>('.layer-list')!.dispatchEvent(pointerEvent('pointerup', 40, 20))
  })
  expect(editor.state.page).toBe(page2.id)
  expect(editor.state.doc.pages.find(p => p.id === page2.id)?.children).toContain(plainShape.id)
})

test('#2666-3: duplicatePage preserves active page/selection in Figma, Alt+L collapses selected ancestors, and lock sweep does not pollute children', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('PageAndTree')
  const page1 = doc.pages[0]
  const page2 = { id: uid(), name: 'Page 2', background: '#ffffff', children: [] as string[] }
  doc.pages.push(page2)

  const frame = node('frame', 0, 0, 200, 200); frame.name = 'ParentFrame'
  const child = node('rectangle', 10, 10, 40, 40); child.name = 'ChildRect'
  const p2Rect = node('rectangle', 0, 0, 50, 50); p2Rect.name = 'P2Rect'
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child, [p2Rect.id]: p2Rect }
  page1.children = [frame.id]
  page2.children = [p2Rect.id]

  editor = new Editor(doc)
  editor.switchPage(page2.id)
  editor.select([p2Rect.id])
  expect(editor.duplicatePage(page1.id, 'figma')).toBe(true)
  expect(editor.state.page).toBe(page2.id)
  expect(editor.state.selection).toEqual([p2Rect.id])

  // Switch back to Page 1, select nested child, verify Alt+L collapses selected ancestor frame.
  editor.switchPage(page1.id)
  editor.select([child.id])
  await mountLayers(editor)
  const frameRow = () => document.querySelector<HTMLElement>(`[data-testid="layer-${frame.id}"]`)!
  expect(frameRow().getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector(`[data-testid="layer-${child.id}"]`)).not.toBeNull()

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyL', key: 'l', altKey: true, bubbles: true, cancelable: true }))
  })
  expect(frameRow().getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelector(`[data-testid="layer-${child.id}"]`)).toBeNull()

  // Expand frame again and sweep lock down from frame across child: child must NOT acquire own locked:true.
  await act(async () => { frameRow().querySelector<HTMLButtonElement>('button.disclosure')!.click() })
  const childRow = document.querySelector<HTMLElement>(`[data-testid="layer-${child.id}"]`)!
  const frameLock = frameRow().querySelector<HTMLButtonElement>('[data-layer-toggle="lock"]')!
  document.elementFromPoint = () => childRow
  await act(async () => {
    frameLock.dispatchEvent(pointerEvent('pointerdown', 10, 10))
    frameLock.dispatchEvent(pointerEvent('pointermove', 10, 40))
    frameLock.dispatchEvent(pointerEvent('pointerup', 10, 40))
  })
  expect(editor.state.doc.nodes[frame.id].locked).toBe(true)
  expect(editor.state.doc.nodes[child.id].locked).toBe(false)
  // Unlocking parent leaves child completely unlocked!
  await act(async () => { editor!.update([frame.id], { locked: false }, '切换锁定') })
  expect(editor.state.doc.nodes[frame.id].locked).toBe(false)
  expect(editor.state.doc.nodes[child.id].locked).toBe(false)
})
