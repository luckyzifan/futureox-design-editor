import { canvasActions, CanvasAction, ActionOutcome } from './canvas-action-diagnostics'
import { nudgePreference } from './nudge-preference'
import { interfacePreference } from './interface-preference'
import { desktopPet } from './desktop-pet'
import { pageMemoryPreference, PAGE_MEMORY_PREFERENCE_KEY } from './page-memory-preference'
// Real React/DOM events and Editor/WASM. jsdom does not claim browser layout/GPU validation.
import { installDom } from './test-dom'
import { act, StrictMode, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { SettingsDialog } from './SettingsDialog'
import { ViewControls } from './ViewControls'
import { bindEditorSettings, DEFAULT_CANVAS_SETTINGS, SETTINGS_PREFERENCE_KEY, settingsPreference } from './settings-preference'
import { shortcutPreference, SHORTCUT_PROFILE_KEY } from './shortcut-preference'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { wheelCamera } from './canvas-camera'
import { savingPreference, SAVING_PREFERENCES_KEY } from './saving-preferences'
import { devUnitPreference, rulerUnitPreference, useDevUnit, useRulerUnit } from './ruler-units'

let root: Root, mount: HTMLDivElement, canvas: HTMLDivElement, trigger: HTMLButtonElement, dom: any, editor: Editor
const cleanups: (() => void)[] = []
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'Element', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'StorageEvent', 'localStorage'])
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  localStorage.clear(); interfacePreference.reset(); pageMemoryPreference.reset(); settingsPreference.reset(); shortcutPreference.set('figma-like')
  savingPreference.reset(); rulerUnitPreference.reset(); devUnitPreference.reset()
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
  canvas = document.createElement('div'); canvas.tabIndex = 0; canvas.dataset.testid = 'canvas'; document.body.append(canvas)
  trigger = document.createElement('button'); trigger.textContent = 'Settings trigger'; document.body.append(trigger); trigger.focus()
  const doc = blank('Settings DOM'), shape = node('rectangle', 10, 20, 40, 50)
  doc.nodes[shape.id] = shape; doc.pages[0].children.push(shape.id)
  editor = new Editor(doc); editor.select([shape.id])
  cleanups.push(bindEditorSettings(editor))
})
afterEach(async () => {
  await act(async () => root.unmount())
  cleanups.splice(0).forEach(stop => stop()); editor.dispose(); vi.restoreAllMocks(); dom.window.close(); vi.unstubAllGlobals()
})
function key(target: EventTarget, value: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event); return event
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog button')].find(item => item.textContent === text)!
const checkbox = (label: string) => [...dialog().querySelectorAll<HTMLLabelElement>('label')].find(item => item.textContent === label)!.querySelector<HTMLInputElement>('input')!
async function tab(label: string) { await act(async () => button(label).click()) }
function Harness({ desktop = false, busy = false }: { desktop?: boolean; busy?: boolean }) {
  const [open, setOpen] = useState(true)
  useSyncExternalStore(editor.subscribe, editor.snapshot)
  return <><button onClick={() => setOpen(true)}>Reopen</button><ViewControls editor={editor} size={{ width: 1000, height: 700 }} fit={() => {}} />
    {open && <SettingsDialog editor={editor} onClose={() => setOpen(false)} desktop={desktop} returnFocus={trigger} busy={busy}
      workspaceControls={<div data-workspace-control>本机工作区位置<button type="button">选择目录</button></div>} />}</>
}

test('real checkboxes update Editor, persist through close/reopen and preserve document, precision and history', async () => {
  editor.update(editor.state.selection, { opacity: 0.42 })
  const original = editor.state.doc, version = editor.state.version
  editor.set({ view: { x: 0.123456789, y: -543.987654321, zoom: 4.000000123 } })
  const view = editor.state.view
  await act(async () => root.render(<Harness />)); await tab('画布辅助')
  for (const label of ['智能吸附', '吸附到像素网格', '像素网格', '标尺与参考线', '棋盘格背景', '画布网格']) {
    await act(async () => checkbox(label).click())
  }
  expect(editor.state).toMatchObject({ snap: false, snapPixels: false, pixelGrid: false, rulers: true, checkerboard: true, grid: true })
  expect(JSON.parse(localStorage.getItem(SETTINGS_PREFERENCE_KEY)!)).toEqual({ snap: false, snapPixels: false, pixelGrid: false, rulers: true, checkerboard: true, grid: true })
  expect(editor.state.doc).toBe(original); expect(editor.state.view).toBe(view); expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(true); expect(editor.canRedo).toBe(false)
  await act(async () => button('完成').click()); expect(dialog()).toBeNull(); expect(document.activeElement).toBe(trigger)
  await act(async () => mount.querySelector('button')!.click()); await tab('画布辅助')
  expect(checkbox('棋盘格背景').checked).toBe(true); expect(checkbox('智能吸附').checked).toBe(false)
})

test('existing ViewControls and unified dialog share values bidirectionally and reuse legacy wheel key', async () => {
  await act(async () => root.render(<Harness />))
  await act(async () => checkbox('滚轮围绕鼠标缩放').click())
  expect(editor.state.scrollWheelZoom).toBe(true)
  expect(localStorage.getItem('forma-scroll-wheel-zoom')).toBe('true')
  const wheel = { deltaX: 0, deltaY: 100, deltaMode: 0 }, viewport = { width: 1000, height: 700 }, anchor = { x: 100, y: 100 }
  const zoomed = wheelCamera(editor.state.view, wheel, viewport, anchor, editor.state.scrollWheelZoom)
  expect(zoomed.zoom).toBeLessThan(editor.state.view.zoom)
  expect(JSON.parse(localStorage.getItem(SETTINGS_PREFERENCE_KEY)!)).not.toHaveProperty('scrollWheelZoom')
  await act(async () => button('完成').click())
  const smartSnap = [...mount.querySelectorAll('label')].find(item => ['智能吸附', '吸附几何图形'].includes(item.textContent?.trim() ?? ''))!.querySelector<HTMLInputElement>('input')!
  await act(async () => smartSnap.click())
  await act(async () => mount.querySelector<HTMLInputElement>('input[aria-label="滚轮围绕鼠标缩放"]')!.click())
  expect(editor.state.snap).toBe(false); expect(editor.state.scrollWheelZoom).toBe(false)
  const panned = wheelCamera(editor.state.view, wheel, viewport, anchor, editor.state.scrollWheelZoom)
  expect(panned.zoom).toBe(editor.state.view.zoom); expect(panned.y).toBe(editor.state.view.y - 100)
  await act(async () => mount.querySelector('button')!.click())
  expect(checkbox('滚轮围绕鼠标缩放').checked).toBe(false)
  await tab('画布辅助'); expect(checkbox('智能吸附').checked).toBe(false)
})

test('existing keyboard component changes real shortcut dispatch after close; restore resets all preference owners', async () => {
  await act(async () => root.render(<Harness />))
  const select = dialog().querySelector<HTMLButtonElement>('.keyboard-profile-settings [role="combobox"]')!
  await act(async () => { select.click() })
  await act(async () => { dialog().querySelector<HTMLButtonElement>('[data-testid="shortcut-profile-menu"] [role="option"][data-value="sketch-like"]')!.click() })
  expect(localStorage.getItem(SHORTCUT_PROFILE_KEY)).toBe('sketch-like')
  await act(async () => checkbox('滚轮围绕鼠标缩放').click()); await tab('画布辅助')
  await act(async () => checkbox('像素网格').click())
  await act(async () => button('完成').click())
  await act(async () => { dispatchEditorShortcut(editor, new KeyboardEvent('keydown', { key: 'p', code: 'KeyP' }), { profile: shortcutPreference.getSnapshot(), platform: 'windows' }) })
  expect(editor.state.tool).toBe('pencil')
  await act(async () => mount.querySelector('button')!.click())
  await act(async () => button('恢复偏好默认值').click())
  expect(settingsPreference.getSnapshot()).toEqual(DEFAULT_CANVAS_SETTINGS)
  expect(editor.state).toMatchObject(DEFAULT_CANVAS_SETTINGS)
  expect(editor.state.scrollWheelZoom).toBe(false); expect(shortcutPreference.getSnapshot()).toBe('figma-like')
  expect(shortcutPreference.getMode()).toBe('follow-layout')
  expect(dialog().querySelector<HTMLButtonElement>('.keyboard-profile-settings [role="combobox"]')!.textContent).toContain('跟随界面布局')
  expect(dialog().textContent).toContain('已恢复当前配置的偏好默认值')
})

test('Tab trapping, roving tabs, background isolation and Escape restore exact focus and modal cleanup', async () => {
  document.body.style.overflow = 'clip'; canvas.setAttribute('inert', 'prior')
  await act(async () => root.render(<StrictMode><Harness /></StrictMode>))
  const close = document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!
  expect(document.activeElement).toBe(close); expect(document.body.style.overflow).toBe('hidden')
  expect(mount.hasAttribute('inert')).toBe(true)
  await act(async () => { key(close, 'Tab', { shiftKey: true }) }); expect(document.activeElement).toBe(button('完成'))
  await act(async () => { key(button('完成'), 'Tab') }); expect(document.activeElement).toBe(close)
  trigger.focus(); expect(document.activeElement).toBe(close)
  button('操作习惯').focus()
  await act(async () => { key(button('操作习惯'), 'ArrowRight') })
  expect(document.activeElement).toBe(button('画布辅助')); expect(button('画布辅助').getAttribute('aria-selected')).toBe('true')
  await act(async () => { key(button('画布辅助'), 'End') })
  expect(document.activeElement).toBe(button('错误日志'))
  expect(button('错误日志').getAttribute('aria-selected')).toBe('true')
  await act(async () => { key(button('错误日志'), 'Escape') })
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(trigger)
  expect(document.body.style.overflow).toBe('clip'); expect(mount.hasAttribute('inert')).toBe(false)
  expect(canvas.getAttribute('inert')).toBe('prior')
  mount.querySelector<HTMLButtonElement>('button')!.focus()
  expect(document.activeElement).toBe(mount.querySelector('button'))
})

test('composing/repeated Escape and document shortcuts do not close or edit through settings', async () => {
  const original = editor.state.doc, handler = vi.fn((event: KeyboardEvent) => dispatchEditorShortcut(editor, event, { profile: 'figma-like', platform: 'windows' }))
  window.addEventListener('keydown', handler); cleanups.push(() => window.removeEventListener('keydown', handler))
  await act(async () => root.render(<Harness />))
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) await act(async () => { key(dialog(), 'Escape', options) })
  expect(dialog()).not.toBeNull()
  await act(async () => { key(dialog(), 'Delete'); key(dialog(), 'd', { ctrlKey: true }) })
  expect(editor.state.doc).toBe(original); expect(handler).not.toHaveBeenCalled()
  await act(async () => { key(dialog(), 'Escape') }); expect(dialog()).toBeNull()
})

test('failed preference writes keep real controls usable and show honest session-only status', async () => {
  vi.spyOn(dom.window.Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded') })
  await act(async () => root.render(<Harness />))
  await act(async () => checkbox('滚轮围绕鼠标缩放').click())
  expect(editor.state.scrollWheelZoom).toBe(true)
  await tab('画布辅助'); await act(async () => checkbox('标尺与参考线').click())
  expect(editor.state.rulers).toBe(true); expect(settingsPreference.getSnapshot().rulers).toBe(true)
  expect(dialog().querySelector('.settings-status')?.textContent).toContain('本次会话')
  await act(async () => button('恢复偏好默认值').click())
  expect(editor.state).toMatchObject(DEFAULT_CANVAS_SETTINGS)
  expect(dialog().querySelector('.settings-status')?.textContent).toContain('部分偏好仅在本次会话')
})

test('cross-window storage updates real Editor/checkboxes without echo writes and clear restores defaults', async () => {
  await act(async () => root.render(<Harness />)); await tab('画布辅助')
  const write = vi.spyOn(dom.window.Storage.prototype, 'setItem')
  await act(async () => {
    localStorage.setItem(SETTINGS_PREFERENCE_KEY, JSON.stringify({ snap: false, rulers: true }))
    window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_PREFERENCE_KEY }))
  })
  expect(checkbox('智能吸附').checked).toBe(false); expect(editor.state.rulers).toBe(true)
  expect(write).toHaveBeenCalledTimes(1)
  await act(async () => { localStorage.removeItem(SETTINGS_PREFERENCE_KEY); window.dispatchEvent(new StorageEvent('storage', { key: null })) })
  expect(checkbox('智能吸附').checked).toBe(true); expect(editor.state).toMatchObject(DEFAULT_CANVAS_SETTINGS)
  expect(write).toHaveBeenCalledTimes(1)
})

test.each([false, true])('saving explanation, autosave interval and recovery retention controls match desktop=%s', async desktop => {
  await act(async () => root.render(<Harness desktop={desktop} />)); await tab('保存与范围')
  const panel = dialog().querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  expect(panel.textContent).toContain('3000 毫秒')
  expect(panel.textContent).not.toContain('600 毫秒')
  expect(panel.textContent).not.toContain('350 毫秒')
  expect(panel.textContent).toContain('可在上方调整自动保存间隔与恢复版本保留数量')
  expect(panel.textContent).toContain(desktop ? '独立打开的本地窗口使用各自配置' : '使用其他浏览器或清除网站数据后，需要重新设置')
  expect(panel.querySelector('[data-workspace-control]')).not.toBeNull()
  const autosave = panel.querySelector<HTMLInputElement>('[data-testid="autosave-interval-seconds"]')!
  const retention = panel.querySelector<HTMLInputElement>('[data-testid="recovery-retention-limit"]')!
  expect(autosave.value).toBe('3'); expect(autosave.min).toBe('1'); expect(autosave.max).toBe('60')
  expect(retention.value).toBe('16'); expect(retention.min).toBe('1'); expect(retention.max).toBe('64')
})

test('saving interval and recovery retention draft edits commit on blur/Enter without per-keystroke clamping', async () => {
  await act(async () => root.render(<Harness desktop />)); await tab('保存与范围')
  const panel = dialog().querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  const autosave = panel.querySelector<HTMLInputElement>('[data-testid="autosave-interval-seconds"]')!
  const retention = panel.querySelector<HTMLInputElement>('[data-testid="recovery-retention-limit"]')!
  const setInput = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const keyOn = async (input: HTMLInputElement, key: string) => {
    await act(async () => {
      input.focus()
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
  }
  await setInput(autosave, '')
  expect(autosave.value).toBe(''); expect(savingPreference.getSnapshot().autosaveIdleMs).toBe(3000)
  expect(panel.textContent).toContain('3000 毫秒')
  await setInput(autosave, '15')
  expect(autosave.value).toBe('15'); expect(savingPreference.getSnapshot().autosaveIdleMs).toBe(3000)
  for (const key of ['Enter','Escape']) {
    await act(async () => { autosave.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey:true, bubbles:true, cancelable:true })) })
    expect(autosave.value).toBe('15')
    expect(savingPreference.getSnapshot().autosaveIdleMs).toBe(3000)
  }
  await keyOn(autosave, 'Enter')
  expect(savingPreference.getSnapshot().autosaveIdleMs).toBe(15000)
  expect(panel.textContent).toContain('15000 毫秒')
  expect(JSON.parse(localStorage.getItem(SAVING_PREFERENCES_KEY)!).autosaveIdleMs).toBe(15000)

  await setInput(retention, '')
  expect(retention.value).toBe(''); expect(savingPreference.getSnapshot().recoveryLimit).toBe(16)
  await setInput(retention, '32')
  expect(retention.value).toBe('32'); expect(savingPreference.getSnapshot().recoveryLimit).toBe(16)
  await act(async () => retention.blur())
  expect(savingPreference.getSnapshot().recoveryLimit).toBe(32)
  expect(JSON.parse(localStorage.getItem(SAVING_PREFERENCES_KEY)!).recoveryLimit).toBe(32)

  await setInput(autosave, '0')
  await act(async () => autosave.blur())
  expect(autosave.value).toBe('0'); expect(autosave.getAttribute('aria-invalid')).toBe('true')
  await setInput(retention, '8')
  await keyOn(retention, 'Escape')
  expect(retention.value).toBe('32')
  expect(autosave.getAttribute('aria-invalid')).toBe('true')
  expect(panel.querySelector('[id$="-autosave-error"]')).not.toBeNull()
  expect(savingPreference.getSnapshot().autosaveIdleMs).toBe(15000)
  expect(panel.querySelector('[role="alert"]')?.textContent).toContain('1 至 60')
  await keyOn(autosave, 'Escape')
  expect(autosave.value).toBe('15'); expect(autosave.getAttribute('aria-invalid')).not.toBe('true')
})

test('cross-window storage sync updates saving preferences and unit prefs without echo writes', async () => {
  function UnitProbe() {
    const ruler = useRulerUnit(), dev = useDevUnit()
    return <div data-testid="unit-probe" data-ruler={ruler} data-dev={dev} />
  }
  await act(async () => root.render(<><Harness /><UnitProbe /></>)); await tab('保存与范围')
  const panel = dialog().querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  const autosave = panel.querySelector<HTMLInputElement>('[data-testid="autosave-interval-seconds"]')!
  const retention = panel.querySelector<HTMLInputElement>('[data-testid="recovery-retention-limit"]')!
  const write = vi.spyOn(dom.window.Storage.prototype, 'setItem')
  await act(async () => {
    localStorage.setItem(SAVING_PREFERENCES_KEY, JSON.stringify({ autosaveIdleMs: 12000, recoveryLimit: 32 }))
    window.dispatchEvent(new StorageEvent('storage', { key: SAVING_PREFERENCES_KEY }))
  })
  expect(autosave.value).toBe('12'); expect(retention.value).toBe('32')
  expect(panel.textContent).toContain('12000 毫秒')
  expect(write).toHaveBeenCalledTimes(1)
  await act(async () => {
    localStorage.setItem('futureox.design.ruler-unit', 'mm')
    localStorage.setItem('futureox.design.dev-unit', 'rem')
    window.dispatchEvent(new StorageEvent('storage', { key: 'futureox.design.ruler-unit' }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'futureox.design.dev-unit' }))
  })
  const probe = document.querySelector<HTMLElement>('[data-testid="unit-probe"]')!
  expect(probe.dataset.ruler).toBe('mm'); expect(probe.dataset.dev).toBe('rem')
  expect(write).toHaveBeenCalledTimes(3)
  await act(async () => {
    localStorage.removeItem(SAVING_PREFERENCES_KEY)
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
  })
  expect(autosave.value).toBe('3'); expect(retention.value).toBe('16')
  expect(panel.textContent).toContain('3000 毫秒')
  expect(write).toHaveBeenCalledTimes(3)
})

test('saving preference persistence failure is reported as session-only', async () => {
  await act(async () => root.render(<Harness />)); await tab('保存与范围')
  const panel = dialog().querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  const autosave = panel.querySelector<HTMLInputElement>('[data-testid="autosave-interval-seconds"]')!
  vi.spyOn(dom.window.Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded') })
  await act(async () => {
    autosave.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(autosave, '12')
    autosave.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => autosave.blur())
  expect(savingPreference.getSnapshot().autosaveIdleMs).toBe(12000)
  expect(panel.textContent).toContain('12000 毫秒')
  expect(dialog().querySelector('.settings-status')?.textContent).toContain('本次会话')
})

test('busy guard blocks every dismiss path and outside backdrop dismissal is clean after action finishes', async () => {
  await act(async () => root.render(<Harness busy />))
  expect(document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.disabled).toBe(true)
  await act(async () => { key(dialog(), 'Escape'); document.querySelector('.settings-backdrop')!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true })) })
  expect(dialog()).not.toBeNull()
  await act(async () => root.render(<Harness />))
  await act(async () => dialog().dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true })))
  expect(dialog()).not.toBeNull()
  await act(async () => document.querySelector('.settings-backdrop')!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true })))
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(trigger)
})

test('unmount with disconnected trigger restores canvas and releases every background attribute', async () => {
  await act(async () => root.render(<Harness />)); trigger.remove()
  await act(async () => root.render(null))
  expect(document.activeElement).toBe(canvas); expect(document.body.style.overflow).toBe('')
  expect(mount.hasAttribute('inert')).toBe(false); expect(canvas.hasAttribute('inert')).toBe(false)
})


test('retired companion placeholder tab is no longer shown in settings while restore defaults clears legacy pet preference', async () => {
  const configure = vi.fn().mockResolvedValue({ mode: 'off', phase: 'off', revision: 1000 })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, petConfigure: configure } })
  desktopPet.configure('active')
  await act(async () => root.render(<Harness desktop />))
  expect([...dialog().querySelectorAll('[role="tab"]')].some(el => el.textContent?.includes('Nomi'))).toBe(false)
  await act(async () => button('恢复偏好默认值').click())
  expect(desktopPet.snapshot()).toBe('off')
  expect(localStorage.getItem('core-desktop-pet-mode')).toBe('off')
  expect(configure.mock.calls).toEqual([['active'], ['off']])
})


test('non-canvas preference families emit only bounded family identifiers after actual application', async () => {
  await act(async () => root.render(<Harness />))
  await act(async () => checkbox('滚轮围绕鼠标缩放').click())
  await act(async () => {
    const profile = document.querySelector<HTMLButtonElement>('.keyboard-profile-settings [role="combobox"]')!
    profile.click()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="shortcut-profile-menu"] [role="option"][data-value="sketch-like"]')!.click()
  })
  await act(async () => { nudgePreference.set({ small: 2, big: 20 }); interfacePreference.set({ reducedMotion: true }) })
  const rows = canvasActions(editor).snapshot().rows.filter(row => row.actionCode === CanvasAction.settings && row.actionPhase === 2)
  for (const commandCode of [340, 341, 342, 344]) expect(rows.some(row => row.commandCode === commandCode && row.actionOutcome === ActionOutcome.observed)).toBe(true)
  expect(JSON.stringify(rows)).not.toContain('sketch-like')
  expect(JSON.stringify(rows)).not.toContain('Settings DOM')
})

test('#4388 Sketch guide color top-layer picker keeps focus and restores the dialog trap when closed', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await act(async () => root.render(<Harness />))
  await tab('画布')
  const swatch = document.querySelector<HTMLButtonElement>('[data-testid="sketch-guide-color"] button[aria-haspopup="dialog"]')!
  await act(async () => { swatch.click() })
  const popover = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(popover).not.toBeNull()
  const colorInput = popover.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"], .property-color-hex input')!
  expect(colorInput).not.toBeNull()
  await act(async () => { colorInput.focus() })
  expect(document.activeElement).toBe(colorInput)
  expect(popover.contains(document.activeElement)).toBe(true)
  // Genuine focus escape still gets trapped while the popover is open.
  await act(async () => { trigger.focus() })
  expect(document.activeElement).toBe(document.querySelector('[aria-label="关闭设置"]'))
  await act(async () => { colorInput.focus() })
  expect(document.activeElement).toBe(colorInput)
  // Closing the picker restores strict dialog-only trapping.
  await act(async () => { swatch.click() })
  expect(document.querySelector('.property-color-popover')).toBeNull()
  await act(async () => { trigger.focus() })
  expect(document.activeElement).toBe(document.querySelector('[aria-label="关闭设置"]'))
})

test('#4860 nudge Escape, invalid-field focus after tab switch, and AgentSettings search Escape', async () => {
  nudgePreference.reset()
  await act(async () => root.render(<Harness />))
  const small = dialog().querySelector<HTMLInputElement>('.nudge-settings input')!
  await act(async () => { small.focus(); key(small, 'Escape') })
  expect(dialog()).toBeNull()
  await act(async () => mount.querySelector('button')!.click())
  const field = dialog().querySelector<HTMLInputElement>('.nudge-settings input')!
  await act(async () => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '0')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await tab('画布辅助')
  await act(async () => button('完成').click())
  expect(dialog()).not.toBeNull()
  expect(button('操作习惯').getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(field)
  await act(async () => { key(field, 'Escape') })
  expect(dialog()).not.toBeNull(); expect(field.value).toBe('1')
  await act(async () => { key(field, 'Escape') })
  expect(dialog()).toBeNull()

  await act(async () => mount.querySelector('button')!.click())
  await tab('设计助手')
  const search = dialog().querySelector<HTMLInputElement>('.nomi-preset-search')!
  await act(async () => {
    search.focus()
    const tracker = (search as HTMLInputElement & { _valueTracker?: { setValue(value: string): void } })._valueTracker
    tracker?.setValue('')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'glm')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    search.dispatchEvent(new KeyboardEvent('keyup', { key: 'm', bubbles: true }))
  })
  expect(search.value).toBe('glm')
  await act(async () => { key(search, 'Escape') })
  expect(dialog()).not.toBeNull(); expect(search.value).toBe('')
  await act(async () => { key(search, 'Escape') })
  expect(dialog()).toBeNull()
})

test('page memory tier menu persists, resets and never edits the document or undo history', async () => {
  const original = editor.snapshot().doc, version = editor.state.version
  await act(async () => root.render(<Harness />)); await tab('画布辅助')
  const trigger = () => dialog().querySelector<HTMLButtonElement>('[data-testid="settings-memory-tier"]')!
  const chooseMemory = async (value: string) => {
    await act(async () => { trigger().click() })
    const option = dialog().querySelector<HTMLButtonElement>(`[data-testid="settings-memory-tier-menu"] [role="option"][data-value="${value}"]`)!
    await act(async () => { option.click() })
  }
  expect(dialog().querySelector('select[id$="-memory-tier"]')).toBeNull()
  expect(trigger().textContent).toContain('均衡：96 MiB，最多 8 个非活动页面')
  await chooseMemory('expanded')
  expect(pageMemoryPreference.getSnapshot()).toBe('expanded')
  expect(localStorage.getItem(PAGE_MEMORY_PREFERENCE_KEY)).toBe('expanded')
  expect(editor.snapshot().doc).toBe(original); expect(editor.state.version).toBe(version); expect(editor.canUndo).toBe(false)
  await act(async () => button('完成').click()); await act(async () => mount.querySelector('button')!.click())
  await tab('画布辅助')
  expect(trigger().textContent).toContain('更多：192 MiB，最多 16 个非活动页面')
  await act(async () => pageMemoryPreference.reset())
  expect(trigger().textContent).toContain('均衡：96 MiB，最多 8 个非活动页面')
})

test('#7722 fractional seconds and retention values do not overwrite persisted integers',async()=>{
  await act(async()=>root.render(<Harness desktop />))
  await tab('保存与范围')
  const before=savingPreference.getSnapshot()
  for(const [id,raw] of [['autosave-interval-seconds','1.4'],['recovery-retention-limit','3.7']]){
    const el=dialog().querySelector<HTMLInputElement>('[data-testid="'+id+'"]')!
    expect(el.type).toBe('text')
    await act(async()=>{
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,raw)
      el.dispatchEvent(new Event('input',{bubbles:true}))
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
    })
    expect(el.getAttribute('aria-invalid')).toBe('true')
    expect(savingPreference.getSnapshot()).toEqual(before)
    await act(async()=>{el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))})
  }
})
