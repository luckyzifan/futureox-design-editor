// @vitest-environment jsdom
// Focused regressions for #6016: host-owned GPU/image launch policy,
// RenderProfilePanel shortcut/polling/translation/host save.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RenderProfilePanel, renderProfileShortcut } from './RenderProfilePanel'
import { interfacePreference } from './interface-preference'
import { renderProfile, recordRenderProfile } from './kernel/render-profile'
import { imageAtlasSetting, imageMipsSetting, hostRenderLaunchBit } from './kernel/host-display-policy'

let root: Root
let mount: HTMLDivElement
let platform: PropertyDescriptor | undefined
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
  renderProfile.pause()
  platform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  renderProfile.pause()
  delete (window as unknown as Record<string, unknown>).coreDesktop
  interfacePreference.reset()
  if (platform) Object.defineProperty(window.navigator, 'platform', platform)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const keydown = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))

describe('#6016 RenderProfilePanel', () => {
  test('Windows Design leaves pixel preview to the canvas and keeps profiling explicitly opt-in', async () => {
    Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Win32' })
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await act(async () => root.render(<RenderProfilePanel />))
    const pixel = { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }
    const profile = { ...pixel, key: 'B', code: 'KeyB', altKey: true }
    await act(async () => {
      expect(keydown(pixel)).toBe(true)
      expect(keydown({ ...profile, isComposing: true })).toBe(true)
      expect(keydown({ ...profile, repeat: true })).toBe(true)
    })
    expect(document.body.querySelector('.render-profile-panel')).toBeNull()
    await act(async () => { expect(keydown(profile)).toBe(false) })
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) {
      await act(async () => { expect(keydown({ key: 'Escape', [modifier]: true })).toBe(true) })
    }
    expect(document.body.querySelector('.render-profile-panel')?.textContent).toContain('Ctrl+Alt+Shift+B')
  })

  test('Linux Sketch uses a non-conflicting shortcut and keeps the Figma chord', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    expect(renderProfileShortcut()).toEqual({ code: 'KeyB', key: 'b', alt: true, display: 'Ctrl+Alt+Shift+B' })
    await act(async () => root.render(<RenderProfilePanel />))
    await act(async () => keydown({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))
    expect(document.body.querySelector('.render-profile-panel')).toBeNull()
    await act(async () => keydown({ key: 'B', code: 'KeyB', ctrlKey: true, altKey: true, shiftKey: true }))
    const panel = document.body.querySelector<HTMLElement>('.render-profile-panel')!
    expect(panel).not.toBeNull()
    expect(panel.textContent).toContain('Ctrl+Alt+Shift+B')

    // Close the open dialog before switching layouts.
    await act(async () => keydown({ key: 'Escape', code: 'Escape' }))
    expect(document.body.querySelector('.render-profile-panel')).toBeNull()
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await act(async () => keydown({ key: 'P', code: 'KeyP', ctrlKey: true, altKey: true, shiftKey: true }))
    expect(document.body.querySelector('.render-profile-panel')).toBeNull()
    await act(async () => keydown({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))
    expect(document.body.querySelector('.render-profile-panel')).not.toBeNull()
  })

  test('pausing stops the 500ms snapshot polling loop', async () => {
    vi.useFakeTimers()
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await act(async () => root.render(<RenderProfilePanel />))
    await act(async () => keydown({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))
    recordRenderProfile('渲染请求', { total: 12, compileMs: 4, graphMs: 6, finishMs: 2 })
    const snapshot = vi.spyOn(renderProfile, 'snapshot')
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(snapshot).toHaveBeenCalled()
    const pause = [...document.body.querySelectorAll<HTMLButtonElement>('.render-profile-panel button')].find(button => button.textContent === 'Pause')!
    await act(async () => { pause.click() })
    expect(pause.textContent).toBe('Record again')
    snapshot.mockClear()
    await act(async () => { vi.advanceTimersByTime(1500) })
    expect(snapshot).not.toHaveBeenCalled()
  })

  test('English UI translates sample kinds and flame-graph stage names', async () => {
    vi.useFakeTimers()
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await act(async () => root.render(<RenderProfilePanel />))
    await act(async () => keydown({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))
    recordRenderProfile('渲染请求', { total: 25, compileMs: 4, graphMs: 18, checkpointMs: 10, fieldMs: 3, finishMs: 3 })
    await act(async () => { vi.advanceTimersByTime(500) })
    const panel = document.body.querySelector<HTMLElement>('.render-profile-panel')!
    expect(panel.textContent).toContain('Render request')
    expect(panel.textContent).toContain('WASM compile')
    expect(panel.textContent).toContain('Graph & encode')
    expect(panel.textContent).not.toContain('渲染请求')
    expect(panel.textContent).not.toContain('WASM 编译')
  })

  test('export JSON uses the host save bridge when available', async () => {
    vi.useFakeTimers()
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const saveExportFile = vi.fn(async (_request: { defaultName: string; bytes: Uint8Array }) => ({ status: 'ok' as const, saved: true as const, displayName: 'render-profile.json', revealToken: 'tok' }))
    ;(window as unknown as { coreDesktop: unknown }).coreDesktop = { version: 1, saveExportFile }
    await act(async () => root.render(<RenderProfilePanel />))
    await act(async () => keydown({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }))
    recordRenderProfile('渲染请求', { total: 10, graphMs: 4, compileMs: 2 })
    await act(async () => { vi.advanceTimersByTime(500) })
    const exportButton = [...document.body.querySelectorAll<HTMLButtonElement>('.render-profile-panel button')].find(button => button.textContent === 'Export JSON')!
    await act(async () => { exportButton.click(); await Promise.resolve() })
    expect(saveExportFile).toHaveBeenCalledOnce()
    const request = saveExportFile.mock.calls[0]![0]
    expect(request.defaultName).toBe('render-profile.json')
    expect(ArrayBuffer.isView(request.bytes)).toBe(true)
    expect(new TextDecoder().decode(request.bytes)).toContain('"samples"')
  })
})

describe('#6016 host-owned image launch policy', () => {
  test('host launch bits override renderer storage; absence preserves the legacy fallback', () => {
    expect(hostRenderLaunchBit({ imageMips: true }, 'imageMips')).toBe(true)
    expect(hostRenderLaunchBit({ imageMips: 'true' }, 'imageMips')).toBe(false)
    expect(hostRenderLaunchBit({}, 'imageMips')).toBeUndefined()
    expect(imageMipsSetting({ hostRenderPolicy: { imageMips: false }, buildFlag: '1', storedFlag: '1' })).toBe(false)
    expect(imageMipsSetting({ hostRenderPolicy: { imageMips: true }, buildFlag: '0', storedFlag: null })).toBe(true)
    expect(imageMipsSetting({ hostRenderPolicy: {}, buildFlag: '1', storedFlag: null })).toBe(true)
    expect(imageMipsSetting({ hostRenderPolicy: {}, buildFlag: '0', storedFlag: '1' })).toBe(false)
    expect(imageMipsSetting({ hostRenderPolicy: undefined, buildFlag: undefined, storedFlag: '1' })).toBe(true)
    expect(imageAtlasSetting({ hostRenderPolicy: { imageAtlas: false }, buildFlag: '1', storedFlag: '1' })).toBe(false)
    expect(imageAtlasSetting({ hostRenderPolicy: { imageAtlas: true }, buildFlag: undefined, storedFlag: null })).toBe(true)
  })
})

test('#7741 shortcuts respect text editing, composition and repeat. Failed exports expose no raw error',async()=>{
  vi.useFakeTimers()
  interfacePreference.set({uiMode:'figma',locale:'en'})
  const click={key:'P',code:'KeyP',ctrlKey:true,shiftKey:true}
  Object.assign(window,{coreDesktop:{version:1,saveExportFile:vi.fn(async()=>{throw Error('sensitive-host-path')})}})
  await act(async()=>root.render(<><input/><RenderProfilePanel/></>))
  await act(async()=>{
    mount.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown',{...click,bubbles:true}))
    keydown({...click,repeat:true})
    keydown({...click,isComposing:true})
  })
  expect(document.querySelector('.render-profile-panel')).toBeNull()
  await act(async()=>{keydown(click)})
  const panel=document.querySelector('.render-profile-panel')!
  expect(panel.parentElement).toBe(document.body)
  const ime=new KeyboardEvent('keydown',{key:'Escape',bubbles:true})
  Object.defineProperty(ime,'keyCode',{value:229})
  await act(async()=>{window.dispatchEvent(ime)})
  expect(panel.isConnected).toBe(true)
  recordRenderProfile('渲染请求',{total:2,compileMs:1})
  await act(async()=>{vi.advanceTimersByTime(500)})
  await act(async()=>{[...panel.querySelectorAll('button')].find(b=>b.textContent==='Export JSON')!.click()})
  expect(panel.querySelector('[role=alert]')?.textContent).toContain('Could not save')
  expect(panel.textContent).not.toContain('sensitive-host-path')
})
