// @vitest-environment jsdom
import appSource from './App.tsx?raw'
import { expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { ReactElement } from 'react'
import { SketchLibraryLocate } from './SketchLibraryLocate'

function renderDialog(element:ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    act(()=>root.render(element))
    const panel=document.querySelector('.sketch-library-locate')
    expect(panel?.parentElement).toBe(document.body)
    return panel?.outerHTML ?? ''
  } finally {
    act(()=>root.unmount())
    host.remove()
  }
}

const missing = 'unsupported lossless conversion: Sketch instance requires an embedded symbol master: 6F0139C2-C417-4447-8E8B-5926F071C14F。这是缺失的外部库符号定义。修复：打开前定位并附上包含该 symbolID 的本地 .sketch 库。不会发明主组件。'

test('the locate card keeps the symbol diagnosis and an attach control', () => {
  const html = renderDialog(<SketchLibraryLocate block={{ kind: 'symbol', canAttach: true }} error={missing} busy={false} onClose={() => undefined} onAttach={async () => undefined} />)
  expect(html).toContain('缺少外部符号')
  expect(html).toContain('6F0139C2')
  expect(html).toContain('选择本地 Sketch 库')
  expect(html).toContain('按 ID 核对并重新打开')
  expect(html).toContain('文件保持未打开')
})

test('corrupt references and unread library members do not offer another attach', () => {
  const corrupt = renderDialog(<SketchLibraryLocate block={{ kind: 'corrupt', canAttach: false }} error="Sketch override target `DF9F8712-F384-496A-AFFD-EE3744A1A99B` could not be resolved。这是损坏的覆盖引用。" busy={false} onClose={() => undefined} onAttach={async () => undefined} />)
  expect(corrupt).toContain('损坏的覆盖引用')
  expect(corrupt).not.toContain('选择本地 Sketch 库')
  const unread = renderDialog(<SketchLibraryLocate block={{ kind: 'symbol', canAttach: false }} error={`${missing} 未展开，不能据此判定定义缺失：pages/avatars.json。`} busy={false} onClose={() => undefined} onAttach={async () => undefined} />)
  expect(unread).toContain('不会提高上限')
  expect(unread).not.toContain('选择本地 Sketch 库')
})

test('the desktop corrupt-reference dialog opens a source working copy only on request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const onOpenSource = vi.fn()
  const render = (busy: boolean) => act(async () => root.render(
    <SketchLibraryLocate block={{ kind: 'corrupt', canAttach: false }} error="could not be resolved" busy={busy}
      onClose={() => {}} onAttach={async () => {}} onOpenSource={onOpenSource} />,
  ))
  try {
    await render(true)
    const button = [...document.querySelectorAll<HTMLButtonElement>('.sketch-library-locate button')].find(item => item.textContent === '打开源文件工作副本')
    expect(button).toBeDefined()
    expect(button!.disabled).toBe(true)
    button!.click()
    expect(onOpenSource).not.toHaveBeenCalled()
    await render(false)
    button!.click()
    expect(onOpenSource).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})

test('the open callback does not read library bytes before the shared size check', () => {
  const start = appSource.indexOf('<SketchLibraryLocate')
  const slice = appSource.slice(start, start + 1800)
  expect(start).toBeGreaterThan(0)
  expect(slice).toContain('importSketchWithLibraries(libraryGap.file, libraries')
  expect(slice).not.toContain('arrayBuffer')
})
