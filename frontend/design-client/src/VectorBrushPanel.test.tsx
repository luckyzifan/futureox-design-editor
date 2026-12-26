// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { Editor } from './engine'
import { defaultBrush, freehandNode } from './freehand'
import { kernelSvgPaths } from './kernel/picking'
import { blank, node, paint, uid } from './model'
import { pathNetwork } from './path-network'
import { defaultVectorBrush, extractBrushSourcePayload, isCompoundBrushCandidate } from './vector-brush'
import { interfacePreference } from './interface-preference'
import { VectorBrushPanel } from './VectorBrushPanel'
test('shared brush inspector exposes actual source, deterministic parameters and reversible bake', () => {
  const d=blank(), target=node('vector',0,0,40,20), source=node('vector',0,0,4,2)
  target.network=pathNetwork('M0 0L40 0');target.fills=[paint()]
  source.network=pathNetwork('M0 0L4 0L4 2L0 2Z');source.fills=[paint()];source.name='Brush source'
  target.vectorBrush=defaultVectorBrush(source.network)
  d.nodes[target.id]=target;d.nodes[source.id]=source;d.pages[0].children=[target.id,source.id]
  const editor=new Editor(d)
  try {
    const html=renderToStaticMarkup(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[target.id]}/>)
    for(const label of ['笔刷源图形','选择闭合矢量或多色编组源','随机种子','散布间距','跟随路径方向','笔刷源网络 JSON','展开为可编辑轮廓','有界弧长与法线映射']) expect(html).toContain(label)
  } finally { editor.dispose() }
})
test('#4491 expanding a pressure brush clears the open-guide width profile and commits an editable outline', async () => {
  const doc = blank('Expand pressure brush')
  const brush = freehandNode(uid(), [
    { x: 20, y: 30, pressure: 0.2 }, { x: 60, y: 50, pressure: 0.4 },
    { x: 100, y: 35, pressure: 0.7 }, { x: 140, y: 70, pressure: 0.9 },
  ], { ...defaultBrush(), width: 12, style: 'heist' }, 1, 'brush', 'figma')
  expect(brush.vectorBrush).toBeDefined()
  expect(brush.strokes[0].widthProfile?.length).toBeGreaterThan(1)
  doc.nodes[brush.id] = brush
  doc.pages[0].children = [brush.id]
  const editor = new Editor(doc), container = document.createElement('div'), root = createRoot(container)
  try {
    await act(async () => root.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[brush.id]} />))
    const expand = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('展开为可编辑轮廓'))
    expect(expand).toBeDefined()
    await act(async () => { expand?.click() })
    const expanded = editor.state.doc.nodes[brush.id]
    expect(expanded.vectorBrush).toBeUndefined()
    expect(expanded.strokes.every(stroke => !stroke.widthProfile?.length)).toBe(true)
    expect(kernelSvgPaths(expanded)?.fill.length).toBeGreaterThan(0)
    expect(editor.canUndo).toBe(true)
  } finally { await act(async () => root.unmount()); editor.dispose() }
})

test('an unbrushed selection builds the vector source list when its disclosure opens', async () => {
  const doc = blank(), target = node('vector'), source = node('vector')
  for (const n of [target, source]) {
    n.network = pathNetwork('M0 0L4 0L4 4Z'); n.fills = [paint()]
    doc.nodes[n.id] = n; doc.pages[0].children.push(n.id)
  }
  const editor = new Editor(doc), container = document.createElement('div'), root = createRoot(container)
  try {
    await act(async () => root.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[target.id]}/>))
    const details = container.querySelector('details')!
    expect(container.querySelector('select')).toBeNull()
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="笔刷源图形"]')!
    expect(trigger.getAttribute('role')).toBe('combobox')
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="笔刷源图形"]')!
    expect(menu.className).toContain('app-select-menu')
    expect(menu.querySelector(`[role="option"][data-value="${source.id}"]`)).not.toBeNull()
  } finally { await act(async () => root.unmount()); editor.dispose() }
})

test('#6571 expanding a long screamo brush exceeding editable vertex limits surfaces an explicit alert and preserves the brush', async () => {
  const doc = blank('Screamo expand limit')
  const brush = freehandNode(
    uid(),
    [{ x: 0, y: 0, pressure: 0.5 }, { x: 1170, y: 0, pressure: 0.5 }],
    { ...defaultBrush(), width: 12, style: 'screamo' },
    1,
    'brush',
    'figma',
  )
  doc.nodes[brush.id] = brush
  doc.pages[0].children = [brush.id]
  const editor = new Editor(doc), container = document.createElement('div'), root = createRoot(container)
  const notices: string[] = []
  const originalNotify = editor.notify.bind(editor)
  editor.notify = (message, status) => {
    notices.push(message)
    originalNotify(message, status)
  }
  try {
    interfacePreference.set({ locale: 'zh-CN' })
    await act(async () => root.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[brush.id]} />))
    const expand = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('展开为可编辑轮廓'))
    expect(expand).toBeDefined()
    await act(async () => { expand?.click() })
    expect(editor.state.doc.nodes[brush.id].vectorBrush).toBeDefined()
    expect(editor.canUndo).toBe(false)
    const alert = container.querySelector<HTMLElement>('[data-testid="vector-brush-error"][role="alert"]')
    expect(alert?.textContent).toContain('无法展开矢量笔刷')
    expect(alert?.textContent).toContain('10000')
    expect(notices.length).toBeGreaterThan(0)
    expect(notices.at(-1)).toContain('无法展开矢量笔刷')

    // English locale surfaces pure English alert with no Han characters.
    notices.length = 0
    await act(async () => {
      interfacePreference.set({ locale: 'en' })
      root.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[brush.id]} />)
    })
    const enExpand = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Expand'))
    await act(async () => { enExpand?.click() })
    const enAlert = container.querySelector<HTMLElement>('[data-testid="vector-brush-error"][role="alert"]')
    expect(enAlert?.textContent).toContain('Cannot expand vector brush')
    expect(enAlert?.textContent).not.toMatch(/\p{Script=Han}/u)
    expect(notices.at(-1)).toContain('Cannot expand vector brush')
  } finally {
    interfacePreference.reset()
    await act(async () => root.unmount())
    editor.dispose()
  }
})

test('#6571 open vector paths are excluded from candidates and invalid JSON / open source edits surface explicit alerts', async () => {
  const doc = blank('Brush candidate & JSON validation')
  const target = node('vector', 0, 0, 40, 20)
  target.network = pathNetwork('M0 0L40 0')
  target.fills = [paint()]
  const closedSource = node('vector', 0, 0, 10, 10)
  closedSource.name = 'ClosedSource'
  closedSource.network = pathNetwork('M0 0L10 0L10 10L0 10Z')
  closedSource.fills = [paint('#3b82f6')]
  const openSource = node('vector', 0, 0, 10, 10)
  openSource.name = 'OpenSource'
  openSource.network = pathNetwork('M0 0L10 0L10 10')
  openSource.fills = [paint('#ef4444')]
  const openGroupChild = node('vector', 0, 0, 10, 10)
  openGroupChild.network = pathNetwork('M0 0L10 5')
  openGroupChild.fills = [paint('#10b981')]
  const openOnlyGroup = node('group', 0, 0, 10, 10)
  openOnlyGroup.name = 'OpenOnlyGroup'
  openOnlyGroup.children = [openGroupChild.id]
  for (const item of [target, closedSource, openSource, openGroupChild, openOnlyGroup]) doc.nodes[item.id] = item
  doc.pages[0].children = [target.id, closedSource.id, openSource.id, openOnlyGroup.id]

  expect(isCompoundBrushCandidate(doc, closedSource, target.id)).toBe(true)
  expect(isCompoundBrushCandidate(doc, openSource, target.id)).toBe(false)
  expect(isCompoundBrushCandidate(doc, openOnlyGroup, target.id)).toBe(false)
  expect(() => extractBrushSourcePayload(doc, openSource.id)).toThrow('矢量笔刷源图形必须为闭合轮廓')

  target.vectorBrush = defaultVectorBrush(closedSource.network)
  const editor = new Editor(doc), container = document.createElement('div'), root = createRoot(container)
  const notices: string[] = []
  const originalNotify = editor.notify.bind(editor)
  editor.notify = (message, status) => {
    notices.push(message)
    originalNotify(message, status)
  }
  const setTextarea = (textarea: HTMLTextAreaElement, value: string) => {
    const proto = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')
    proto?.set?.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new Event('change', { bubbles: true }))
  }
  try {
    interfacePreference.set({ locale: 'zh-CN' })
    await act(async () => root.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[target.id]} />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="笔刷源图形"]')!
    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="笔刷源图形"]')!
    expect(menu.querySelector(`[role="option"][data-value="${closedSource.id}"]`)).not.toBeNull()
    expect(menu.querySelector(`[role="option"][data-value="${openSource.id}"]`)).toBeNull()
    expect(menu.querySelector(`[role="option"][data-value="${openOnlyGroup.id}"]`)).toBeNull()

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="笔刷源网络 JSON"]')!
    const saveBtn = [...container.querySelectorAll('button')].find(button => button.textContent === '保存源编辑')!

    // Valid JSON representing an open path is rejected and surfaced explicitly (previously swallowed silently).
    await act(async () => {
      setTextarea(textarea, JSON.stringify(openSource.network))
    })
    await act(async () => { saveBtn.click() })
    expect(editor.lastChangeOutcome).toBe('rejected')
    expect(editor.state.doc.nodes[target.id].vectorBrush?.source).toEqual(closedSource.network)
    expect(container.querySelector('[data-testid="vector-brush-error"][role="alert"]')?.textContent).toBe('矢量笔刷源图形必须为闭合轮廓')
    expect(notices.at(-1)).toBe('矢量笔刷源图形必须为闭合轮廓')

    // Malformed JSON syntax also surfaces an explicit alert.
    await act(async () => { setTextarea(textarea, '{not-valid-json') })
    await act(async () => { saveBtn.click() })
    expect(container.querySelector('[data-testid="vector-brush-error"][role="alert"]')?.textContent?.length).toBeGreaterThan(0)

    // A subsequent valid edit clears the error alert.
    await act(async () => { setTextarea(textarea, JSON.stringify(closedSource.network)) })
    await act(async () => { saveBtn.click() })
    expect(container.querySelector('[data-testid="vector-brush-error"]')).toBeNull()
  } finally {
    interfacePreference.reset()
    await act(async () => root.unmount())
    editor.dispose()
  }
})

test.each(['read-only','locked','protected'])('#7666 vector brush blocks a %s target including synthetic clicks', async kind => {
  const doc=blank(), target=node('vector',0,0,40,20)
  doc.schemaVersion=38
  target.network=pathNetwork('M0 0L40 0')
  target.vectorBrush=defaultVectorBrush(pathNetwork('M0 0L4 0L4 2L0 2Z'))
  doc.pages[0].children=[target.id]
  doc.nodes[target.id]=target
  if (kind==='locked') target.locked=true
  if (kind==='protected') {
    const {emptySystem}=await import('./design-system')
    doc.designSystem=emptySystem()
    doc.designSystem.sketchContainers={figDocument:{source:'figma',internalPages:[doc.pages[0].id]}}
  }
  const editor=new Editor(doc), box=document.createElement('div'), root=createRoot(box)
  if (kind==='read-only') editor.setMutationRestriction('Read only')
  try {
    const before=editor.authoredDocument
    await act(async()=>root.render(<VectorBrushPanel editor={editor} node={editor.state.doc.nodes[target.id]}/>))
    const remove=[...box.querySelectorAll('button')].find(b=>/移除笔刷|Remove.*[Bb]rush/.test(b.textContent ?? ''))
    expect(remove?.matches(':disabled')).toBe(true)
    await act(async()=>{remove?.dispatchEvent(new MouseEvent('click',{bubbles:true}))})
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { await act(async()=>root.unmount());editor.dispose() }
})
