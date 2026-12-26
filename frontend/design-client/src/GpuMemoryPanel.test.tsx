// @vitest-environment jsdom
// jsdom component test with a mocked kernel client; not an Electron/GPU acceptance run.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ snapshot: vi.fn() }))
const display = { gpuMemorySnapshot: mocks.snapshot, displaysActiveCanvas: true }
const background = { gpuMemorySnapshot: vi.fn(), displaysActiveCanvas: false }
vi.mock('./kernel/client', () => ({
  activeKernelClients: () => [background, display],
  latestRendererMemory: () => undefined,
  subscribeRendererMemory: () => () => {},
}))

import { classifyGpuMemoryQueryError, GpuMemoryPanel } from './GpuMemoryPanel'

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  mocks.snapshot.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function openPanel() {
  await act(async () => { root.render(<GpuMemoryPanel />) })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'G', code: 'KeyG', ctrlKey: true, shiftKey: true, altKey: true, bubbles: true, cancelable: true }))
  })
  expect(document.body.querySelector('.gpu-memory-panel')).not.toBeNull()
}

test('renderer query failures render only bounded enum text, never raw error strings (#5984)', async () => {
  mocks.snapshot.mockRejectedValue(Object.assign(new Error('private /Users/alice/secret.fd token=abc'), { code: 'TIMEOUT' }))
  await openPanel()
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  const text = document.querySelector('.gpu-memory-panel')?.textContent ?? ''
  expect(text).toContain('渲染线程查询失败：')
  expect(text).toContain('查询超时')
  expect(text).not.toContain('/Users')
  expect(text).not.toContain('secret')
  expect(text).not.toContain('token')
  expect(classifyGpuMemoryQueryError(Object.assign(new Error('x'), { code: 'BACKEND_UNAVAILABLE' }))).toBe('unavailable')
  expect(classifyGpuMemoryQueryError(new Proxy({}, { get() { throw new Error('hostile') } }))).toBe('failed')
})

test('one-second polling does not overlap an in-flight renderer query (#5984)', async () => {
  let resolveFirst: (value: null) => void = () => {}
  mocks.snapshot.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
  mocks.snapshot.mockResolvedValue({ kernelBreakdown: null })
  await openPanel()
  expect(mocks.snapshot).toHaveBeenCalledTimes(1)
  await act(async () => { vi.advanceTimersByTime(3500) })
  expect(mocks.snapshot).toHaveBeenCalledTimes(1)
  await act(async () => { resolveFirst(null); await Promise.resolve(); await Promise.resolve() })
  await act(async () => { vi.advanceTimersByTime(1000) })
  expect(mocks.snapshot).toHaveBeenCalledTimes(2)
})

test('#7741 GPU debug panel follows the displayed client and drops a prior error on reopen',async()=>{
  mocks.snapshot.mockRejectedValueOnce(Object.assign(Error(),{code:'TIMEOUT'}))
  await openPanel()
  expect(background.gpuMemorySnapshot).not.toHaveBeenCalled()
  const panel=document.querySelector('.gpu-memory-panel')!
  expect(panel.parentElement).toBe(document.body)
  expect(panel.textContent).toContain('查询超时')
  const ime=new KeyboardEvent('keydown',{key:'Escape',bubbles:true})
  Object.defineProperty(ime,'keyCode',{value:229})
  await act(async()=>{window.dispatchEvent(ime)})
  expect(panel.isConnected).toBe(true)
  await act(async()=>{window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))})
  expect(panel.isConnected).toBe(false)
  mocks.snapshot.mockImplementationOnce(()=>new Promise(()=>{}))
  await openPanel()
  expect(document.querySelector('.gpu-memory-panel')!.textContent).not.toContain('查询超时')
})
