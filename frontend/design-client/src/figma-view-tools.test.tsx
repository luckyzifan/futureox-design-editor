// The mounted workspace uses the native layouts' view and insert entry points.
import { installDom } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { node } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set; editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []; vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset(); shortcutPreference.set('figma-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  const mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor?.dispose()
  interfacePreference.reset(); shortcutPreference.set('figma-like')
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(text))!
const group = () => document.querySelector<HTMLElement>('[data-testid="figma-view-tools"]')
const readout = () => document.querySelector<HTMLElement>('[data-testid="zoom-readout"]')

async function openEditor() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = button('继续编辑')
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

test('the comment tool keeps a single pressed toolbar icon', async () => {
  await openEditor()
  const comments = document.querySelector<HTMLButtonElement>('.floating-toolbar button[aria-label="评论"]')!
  expect(comments).not.toBeNull()
  await act(async () => comments.click())
  const pressed = [...document.querySelectorAll<HTMLButtonElement>('.floating-toolbar button[aria-pressed="true"]')]
    .filter(button => button.getAttribute('aria-label') === '评论')
  expect(pressed).toHaveLength(1)
  expect(editor?.state.tool).toBe('comments')
})

test('Figma zoom accepts absolute percentages and keeps decimal percentages', async () => {
  await openEditor()
  const summary = readout()!
  const menu = summary.closest('details')!
  const field = menu.querySelector<HTMLInputElement>('input[aria-label="缩放比例"]')!
  const original = editor!.authoredDocument
  const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!

  for (const [start, input, percent] of [
    [200, '125%', 125],
    [50, '125%', 125],
    [200, '125.5%', 125.5],
    [50, '125', 125],
  ] as const) {
    if (!menu.open) await act(async () => summary.click())
    await act(async () => button(`缩放至 ${start}%`).click())
    expect(summary.textContent).toBe(`${start}%`)
    await act(async () => summary.click())
    await act(async () => {
      setInput.call(field, input)
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor!.effectiveView().zoom).toBeCloseTo(percent / 100, 10)
    expect(summary.textContent).toBe(`${percent}%`)
    expect(field.value).toBe(String(percent))
  }
  expect(editor!.authoredDocument).toBe(original)
  expect(editor!.canUndo).toBe(false)
})

test('#4853 Figma zoom percentage sits at the right end of the inspector tabs and keeps its view popover usable', async () => {
  await openEditor()
  const docked = () => document.querySelector<HTMLElement>('[data-testid="figma-docked-zoom"]')
  const tabs = document.querySelector<HTMLElement>('.properties-tabs')!
  expect(docked()).not.toBeNull()
  expect(tabs.lastElementChild).toBe(docked())
  expect(tabs.querySelector('.properties-tab-buttons')).not.toBeNull()
  expect(readout()?.closest('.properties-zoom')?.parentElement).toBe(tabs)
  expect(readout()?.closest('.floating-toolbar')).toBeNull()

  await act(async () => readout()!.click())
  const details = readout()!.closest('details')!
  expect(details.open).toBe(true)
  expect(details.querySelector('input[role="spinbutton"]')).not.toBeNull()
  const preset = (percent: number) => [...details.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes(`${percent}%`))!
  await act(async () => preset(200).click())
  expect(readout()?.textContent).toBe('200%')
  expect(details.open).toBe(false)

  const toggle = document.querySelector<HTMLButtonElement>('.canvas-panel-toggle.right')!
  await act(async () => toggle.click())
  expect(readout()?.closest('.editor-header')).not.toBeNull()
  expect(readout()?.closest('.floating-toolbar')).toBeNull()
  expect(docked()).toBeNull()
  await act(async () => readout()!.click())
  const headerDetails = readout()!.closest('details')!
  expect(headerDetails.querySelector('input[role="spinbutton"]')).not.toBeNull()
  await act(async () => [...headerDetails.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('100%'))!.click())
  expect(readout()?.textContent).toBe('100%')

  await act(async () => toggle.click())
  expect(readout()?.closest('.properties-tabs')).not.toBeNull()
  expect(docked()).not.toBeNull()
})

test('Figma keeps zoom in the inspector tabs and the hand tool in Move tools, while Sketch uses the header', async () => {
  await openEditor()
  expect(document.querySelector('.editor-shell')?.getAttribute('data-ui-mode')).toBe('figma')
  expect(readout()?.textContent).toMatch(/%$/)
  expect(group()).toBeNull()
  const move = document.querySelector<HTMLButtonElement>('.canvas-workspace .floating-toolbar button[aria-label="移动工具"]')!
  expect(move).not.toBeNull()
  expect(document.querySelector('[data-testid="figma-docked-zoom"]')).not.toBeNull()
  expect(readout()?.closest('.properties-tabs')).not.toBeNull()
  expect(readout()?.closest('[data-testid="figma-view-tools"]')).toBeNull()
  await act(async () => move.click())
  const moveMenu = document.querySelector('[role="menu"][aria-label="移动工具"]')!
  const hand = [...moveMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(b=>b.getAttribute('aria-label')==='抓手'||b.getAttribute('aria-label')==='平移')!
  expect(hand).not.toBeNull()
  const label=hand.getAttribute('aria-label')
  await act(async () => hand.click())
  expect(editor?.state.tool).toBe('hand')
  expect(document.querySelector(`.floating-toolbar button[aria-label="${label}"]`)?.getAttribute('aria-pressed')).toBe('true')

  const toggle = document.querySelector<HTMLButtonElement>('.canvas-panel-toggle.right')!
  await act(async () => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(readout()?.closest('.editor-header')).not.toBeNull()
  expect(readout()?.closest('.floating-toolbar')).toBeNull()
  expect(document.querySelector('[data-testid="figma-docked-zoom"]')).toBeNull()

  await act(async () => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(readout()?.closest('.properties-tabs')).not.toBeNull()
  expect(document.querySelector('[data-testid="figma-docked-zoom"]')).not.toBeNull()

  await act(async () => button('Sketch').click())
  expect(document.querySelector('.editor-shell')?.getAttribute('data-ui-mode')).toBe('sketch')
  expect(group()).toBeNull()
  expect(readout()?.closest('.sketch-window-zoom')).not.toBeNull()
  const title = document.querySelector('.sketch-workspace-switch')!, tools = document.querySelector('.sketch-window-tools')!
  expect(title.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const insert = tools.querySelector<HTMLButtonElement>('button[aria-label="置入"]')!
  const preview = document.querySelector<HTMLButtonElement>('.sketch-prototype-actions button[aria-label="预览"]')
  expect(preview).not.toBeNull()
  expect(preview?.classList.contains('prototype-preview-button')).toBe(false)
  expect(preview?.classList.contains('sketch-preview-tool')).toBe(true)
  expect(document.querySelector('.prototype-preview-button')).toBeNull()
  expect(document.querySelector('[data-workspace-host="figma-inspector"]')).toBeNull()
  expect(document.querySelector('[data-workspace-host="sketch-inspector"]')).not.toBeNull()
  expect(tools.querySelector<HTMLButtonElement>('button[aria-label="编辑"]')?.disabled).toBe(true)
  expect(insert.classList.contains('sketch-insert-tool')).toBe(true)
  expect(tools.querySelector('button[aria-label="画框"]')?.classList.contains('sketch-main-tool')).toBe(true)
  await act(async () => insert.click())
  const menu = document.querySelector('[role="menu"][aria-label="置入"]')!
  await act(async () => menu.querySelector<HTMLButtonElement>('[data-insert-submenu="shapes"]')!.click())
  const shapesSubmenu = document.querySelector('[data-insert-submenu-panel="shapes"]')!
  const rect = [...shapesSubmenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(item => item.querySelector('span')?.textContent === '矩形')!
  await act(async () => rect.click())
  expect(editor?.state.tool).toBe('rectangle')

  await act(async () => button('Figma').click())
  expect(readout()?.closest('.properties-tabs')).not.toBeNull()
  expect(document.querySelector('.sketch-window-tools')).toBeNull()
  expect(document.querySelector('button[aria-label="预览"]')).toBeNull()
  expect(document.querySelector('.prototype-preview-button')).not.toBeNull()
  expect(document.querySelector('#design-properties-tab, .properties-tabs button')).not.toBeNull()
})

test('Figma toolbelt has four keyboard modes and keeps the selection through Dev Mode', async () => {
  await openEditor()
  const radios = () => [...document.querySelectorAll<HTMLButtonElement>('.figma-toolbelt-mode [role="radio"]')]
  expect(radios().map(r => r.getAttribute('aria-label'))).toEqual(['设计', '绘制', '动效', '开发模式'])
  const frame = node('frame', 30, 40, 100, 90)
  await act(async () => {
    editor!.change('frame', doc => { doc.nodes[frame.id] = frame; doc.pages[0].children.push(frame.id) })
    editor!.select([frame.id])
  })
  expect(editor!.state.selection).toEqual([frame.id])
  const before = editor!.state.selection
  const move = async (key: string, index: number) => {
    const active = radios().find(r => r.getAttribute('aria-checked') === 'true')!
    await act(async () => { active.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    expect(document.activeElement).toBe(radios()[index])
    expect(radios()[index].getAttribute('aria-checked')).toBe('true')
    expect(radios().filter(r => r.tabIndex === 0)).toHaveLength(1)
  }
  await move('Home', 0)
  await move('ArrowRight', 1)
  await move('ArrowRight', 2)
  await move('End', 3)
  await move('ArrowRight', 0)
  await act(async () => radios()[0].click())
  expect(editor!.state.selection).toEqual(before)
})

test('review pin visibility is independent, keeps numbering and creates no history', async () => {
  await openEditor()
  const current = editor!
  await act(async () => {
    current.change('reviews', doc => {
      doc.reviews = (['comment', 'annotation'] as const).map((kind, i) => ({
        id: kind, kind, position: { x: 60 * i, y: 40 }, pageId: current.state.page, resolved: false,
        messages: [{ id: 'message-' + i, author: 'A', text: 'Review', createdAt: 1 }],
      }))
    })
  })
  const before = current.state.doc, version = current.state.version, selection = current.state.selection
  const pins = () => [...document.querySelectorAll('[data-testid="review-pins"] [role="button"]')].map(p => p.getAttribute('aria-label'))
  expect(pins()).toEqual(['评论 1', '标注 2'])
  for (const [comments, annotations, visible] of [
    [false, true, ['标注 2']], [false, false, []], [true, false, ['评论 1']], [true, true, ['评论 1', '标注 2']],
  ] as const) {
    await act(async () => { interfacePreference.set({ figmaComments: comments, figmaAnnotations: annotations }) })
    expect(pins()).toEqual(visible)
    expect(current.state.doc).toBe(before)
    expect(current.state.version).toBe(version)
    expect(current.state.selection).toEqual(selection)
  }
})

test('review pin numbering remains page-local across resolved and layout visibility filters', async () => {
  await openEditor()
  const current=editor!, otherPage=crypto.randomUUID()
  await act(async()=>current.change('Local review fixture',doc=>{
    doc.pages.push({id:otherPage,name:'Other page',children:[],background:'#f5f5f5'})
    doc.reviews=[
      {id:'other',kind:'annotation',position:{x:5,y:5},pageId:otherPage,resolved:false,messages:[{id:'other-message',author:'A',text:'Other page',createdAt:1}]},
      {id:'resolved',kind:'comment',position:{x:10,y:40},pageId:current.state.page,resolved:true,messages:[{id:'resolved-message',author:'A',text:'Resolved',createdAt:1}]},
      {id:'note',kind:'annotation',position:{x:60,y:40},pageId:current.state.page,resolved:false,messages:[{id:'note-message',author:'A',text:'Annotation',createdAt:1}]},
      {id:'comment',kind:'comment',position:{x:120,y:40},pageId:current.state.page,resolved:false,messages:[{id:'comment-message',author:'A',text:'Comment',createdAt:1}]},
    ]
  }))
  const before=current.state.doc,version=current.state.version
  const pins=()=>[...document.querySelectorAll('[data-testid="review-pins"] [role="button"]')].map(p=>p.getAttribute('aria-label'))
  expect(pins()).toEqual(['标注 2','评论 3'])
  await act(async()=>interfacePreference.set({figmaResolved:true}))
  expect(pins()).toEqual(['评论 1','标注 2','评论 3'])
  await act(async()=>interfacePreference.set({figmaComments:false}))
  expect(pins()).toEqual(['标注 2'])
  await act(async()=>interfacePreference.set({uiMode:'sketch',sketchComments:true,sketchResolved:false}))
  expect(pins()).toEqual(['评论 2'])
  await act(async()=>interfacePreference.set({sketchResolved:true}))
  expect(pins()).toEqual(['评论 1','评论 2'])
  expect(current.state.doc).toBe(before);expect(current.state.version).toBe(version)
})

test.each(['figma', 'sketch'] as const)('%s file menu owns keyboard navigation and protects the canvas', async uiMode => {
  await openEditor()
  const current = editor!
  await act(async () => { interfacePreference.set({ uiMode }) })
  const frame = node('frame', 0, 0, 200, 200), a = node('rectangle', 16, 22), b = node('rectangle', 68, 80)
  frame.children = [a.id, b.id]
  await act(async () => {
    current.change('Menu fixture', doc => {
      for (const n of [frame, a, b]) doc.nodes[n.id] = n
      doc.pages[0].children.push(frame.id)
    })
  })
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')!
  for (const selection of [[], [frame.id], [a.id], [a.id, b.id]]) {
    await act(async () => { current.select(selection); trigger.focus(); trigger.click() })
    const menu = document.querySelector('.file-menu')!
    const first = document.activeElement
    expect(menu.contains(first)).toBe(true)
    const { doc, tool, version } = current.state
    const key = async (key: string) => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, cancelable: true, bubbles: true }))
    })
    await key('ArrowDown')
    expect(document.activeElement).not.toBe(first)
    await key('Tab')
    expect(menu.contains(document.activeElement)).toBe(true)
    await key('Backspace')
    await key('r')
    await key('Escape')
    expect(document.querySelector('.file-menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(current.state.selection).toEqual(selection)
    expect(current.state.doc).toBe(doc)
    expect(current.state.tool).toBe(tool)
    expect(current.state.version).toBe(version)
  }
})
