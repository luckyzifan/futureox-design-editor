// @vitest-environment jsdom
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PaintEditor } from './PaintEditor'
import { Editor } from './engine'
import { imageFrameSize } from './image-crop'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type Matrix, type Paint } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+fX8AAAAASUVORK5CYII='

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'editor-shell'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function ImageHarness({ editor, nodeId, initial, onValue }: {
  editor: Editor; nodeId: string; initial: Paint; onValue: (value: Paint) => void
}) {
  const [value, setValue] = useState(initial)
  return <PaintEditor
    editor={editor}
    nodeId={nodeId}
    value={value}
    maxImagePixels={4_000_000}
    onChange={next => { onValue(next); setValue(next) }}
  />
}

function trigger(label: string) {
  const button = host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(button, `${label} trigger`).not.toBeNull()
  return button!
}

test('#6138 mounted Fit image rotates with contain scale and Fill/Fit switching keeps the rotation', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Mounted image rotate fit')
  doc.schemaVersion = 43
  const rect = node('rectangle', 0, 0, 200, 120)
  const initial: Paint = { ...paint('#ffffff'), kind: 'image', image: PNG_1X1, fit: 'contain' }
  rect.fills = [initial]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  let latest = initial
  const currentEditor = editor
  await act(async () => {
    root!.render(<ImageHarness editor={currentEditor} nodeId={rect.id} initial={initial} onValue={next => { latest = next }} />)
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

  const rotateRight = host!.querySelector<HTMLButtonElement>('[data-testid="image-rotate-right"]')
  expect(rotateRight).not.toBeNull()
  expect(rotateRight!.disabled).toBe(false)
  await act(async () => rotateRight!.click())
  expect(latest.fit).toBe('contain')
  const transform = latest.transform as Matrix | undefined
  expect(transform).toBeDefined()
  const rotatedSize = imageFrameSize(transform as Matrix, 200, 120)
  // 1x1 Fit image in a 200x120 frame is 120x120. Rotating it must stay
  // contained instead of the old 2x cover zoom to 200x200.
  expect(rotatedSize.width).toBeCloseTo(120, 6)
  expect(rotatedSize.height).toBeCloseTo(120, 6)

  const fitTrigger = trigger('图片适应方式')
  expect(fitTrigger.disabled).toBe(false)
  await act(async () => fitTrigger.click())
  const cover = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="图片适应方式"] [role="option"][data-value="cover"]')
  expect(cover).not.toBeNull()
  await act(async () => cover!.click())
  expect(latest.fit).toBe('cover')
  expect(latest.transform).toEqual(transform)

  const fillTrigger = trigger('图片适应方式')
  expect(fillTrigger.disabled).toBe(false)
  await act(async () => fillTrigger.click())
  const contain = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="图片适应方式"] [role="option"][data-value="contain"]')
  expect(contain).not.toBeNull()
  await act(async () => contain!.click())
  expect(latest.fit).toBe('contain')
  expect(latest.transform).toEqual(transform)
})
