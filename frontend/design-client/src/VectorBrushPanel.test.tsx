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
import { defaultVectorBrush } from './vector-brush'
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
