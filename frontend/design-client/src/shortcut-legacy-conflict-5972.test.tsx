import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { createInterfacePreference, interfacePreference, INTERFACE_PREFERENCE_KEY } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { effectiveShortcutOverrides, resolveShortcut, shortcutBindings, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
// @ts-expect-error desktop host module has no TypeScript declarations
import { resolveNativeAccelerator } from '../../design-desktop/src/keyboard-shortcuts.mjs'

const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'linux', uiMode: 'sketch', desktop: true }
function setup() {
  const dom = installDom(['window','document','navigator','HTMLElement','HTMLButtonElement','HTMLInputElement','Node','Event','KeyboardEvent','StorageEvent','localStorage'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  localStorage.clear(); interfacePreference.reset(); shortcutPreference.reset()
  return dom
}
function close(dom: ReturnType<typeof setup>) { interfacePreference.reset(); shortcutPreference.reset(); dom.window.close(); vi.unstubAllGlobals(); vi.restoreAllMocks() }

for (const locale of ['en', 'zh-CN'] as const) test('legacy conflict is retained but inactive in editor and desktop menu ' + locale, async () => {
  const dom = setup(), mount = document.createElement('div'); document.body.append(mount); const root = createRoot(mount)
  try {
    const legacy = JSON.stringify({ uiMode: 'sketch', locale, shortcutOverrides: { duplicate: 'Mod+Shift+P', group: 'Mod+Alt+Shift+9' } })
    const store = createInterfacePreference(() => ({ getItem: key => key === INTERFACE_PREFERENCE_KEY ? legacy : null, setItem() {} }))
    interfacePreference.set(store.getSnapshot())
    const raw = interfacePreference.getSnapshot().shortcutOverrides.sketch
    expect(raw).toEqual({ duplicate: 'Mod+Shift+P', group: 'Mod+Alt+Shift+9' })
    const effective = effectiveShortcutOverrides(sketch)
    expect(effective).toEqual({ group: 'Mod+Alt+Shift+9' })
    expect(effectiveShortcutOverrides(sketch)).toBe(effective)
    const event = { key:'P',code:'KeyP',ctrlKey:true,shiftKey:true,altKey:false,metaKey:false,repeat:false,isComposing:false,defaultPrevented:false } as ShortcutKey
    expect(shortcutBindings(sketch).filter(b=>b.combo==='Mod+Shift+P').map(b=>b.command)).toEqual(['round-to-pixel'])
    expect(resolveShortcut(event,sketch)?.command).toBe('round-to-pixel')
    expect(resolveNativeAccelerator('duplicate','CmdOrCtrl+D',{platform:'linux',shortcutOverrides:effective})).toBe('CmdOrCtrl+D')
    await act(async()=>root.render(<KeyboardProfileSettings/>))
    const row=mount.querySelector<HTMLElement>('[data-shortcut-command="duplicate"]')!
    expect(row.dataset.inactiveOverride).toBe('true'); expect(row.dataset.customized).toBeUndefined()
    expect(row.querySelector('[role="alert"]')?.textContent).toContain(locale==='en'?'conflicts with the current scheme':'与当前方案冲突')
    expect(interfacePreference.getSnapshot().shortcutOverrides.sketch.duplicate).toBe('Mod+Shift+P')
    await act(async()=>row.querySelector<HTMLButtonElement>('[data-testid="shortcut-reset-duplicate"]')!.click())
    expect(interfacePreference.getSnapshot().shortcutOverrides.sketch).toEqual({group:'Mod+Alt+Shift+9'})
    expect(row.dataset.inactiveOverride).toBeUndefined()
  } finally { await act(async()=>root.unmount()); close(dom) }
},60000)

test('valid swaps remain active; duplicate and cascading stored overrides fail closed',()=>{
 const dom=setup()
 try {
  interfacePreference.set({uiMode:'sketch',shortcutOverrides:{figma:{},sketch:{duplicate:'Mod+G',group:'Mod+D'}}})
  expect(effectiveShortcutOverrides(sketch)).toEqual({duplicate:'Mod+G',group:'Mod+D'})
  expect(shortcutBindings(sketch).filter(b=>b.combo==='Mod+D').map(b=>b.command)).toEqual(['group'])
  interfacePreference.set({shortcutOverrides:{figma:{},sketch:{duplicate:'Mod+G',group:'Mod+Shift+P'}}})
  expect(effectiveShortcutOverrides(sketch)).toEqual({})
  expect(shortcutBindings(sketch).filter(b=>b.combo==='Mod+G').map(b=>b.command)).toEqual(['group'])
  expect(shortcutBindings(sketch).filter(b=>b.combo==='Mod+Shift+P').map(b=>b.command)).toEqual(['round-to-pixel'])
  interfacePreference.set({shortcutOverrides:{figma:{},sketch:{duplicate:'Mod+Alt+Shift+9',group:'Mod+Alt+Shift+9'}}})
  expect(effectiveShortcutOverrides(sketch)).toEqual({})
  expect(interfacePreference.getSnapshot().shortcutOverrides.sketch).toEqual({duplicate:'Mod+Alt+Shift+9',group:'Mod+Alt+Shift+9'})
 }finally{close(dom)}
})
