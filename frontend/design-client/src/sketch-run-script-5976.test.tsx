// @vitest-environment jsdom
// Focused regressions for #5976: Run Script logs, stop/abort layout isolation,
// stable settings scope/cleanup, CommonJS/top-level await, prompt bridge and
// modal focus/Escape. jsdom + real Editor/WASM; no Electron GUI claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'
import { SketchRunScriptDialog } from './SketchRunScriptDialog'
import { closeSketchRunScript, requestSketchRunScript, sketchRunScriptOpen } from './sketch-run-script-session'
import { sketchRunScriptSource } from './sketch-run-script-source'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title = 'Run Script 5976'): Editor {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

function setTextareaValue(element: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

async function openDialog(editor: Editor) {
  root = createRoot(mount!)
  await act(async () => { root!.render(<SketchRunScriptDialog editor={editor} />) })
  await act(async () => { requestSketchRunScript() })
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="sketch-run-script-input"]')!
  expect(textarea).toBeTruthy()
  return textarea
}

async function writeAndRun(source: string) {
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="sketch-run-script-input"]')!
  await act(async () => { setTextareaValue(textarea, source) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-run"]')!.click() })
}

function hasNode(editor: Editor, name: string) {
  return Object.values(editor.authoredDocument.nodes).some(node => node.name === name)
}

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = undefined
  closeSketchRunScript()
  mount?.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test('#6102 keeps console logs when a script throws and wraps only real onRun declarations', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  expect(sketchRunScriptSource(`// function onRun() {}\nconsole.log('comment')`)).toMatch(/async function onRun/)
  expect(sketchRunScriptSource(`const text = "function onRun() {}"\nconsole.log(text)`)).toMatch(/async function onRun/)
  expect(sketchRunScriptSource(`// commented\nfunction onRun(context) { console.log('real') }`)).toBe(`// commented\nfunction onRun(context) { console.log('real') }`)

  await writeAndRun(`console.log('DIAG_BEFORE_THROW'); throw new Error('BOOM_TEST')`)
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('BOOM_TEST'), { timeout: 20_000 })
  const logs = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>('[data-testid="sketch-run-script-logs"]')
    if (!element) throw new Error('logs were cleared after the script threw')
    return element
  })
  expect(logs.textContent).toContain('DIAG_BEFORE_THROW')
  expect(document.querySelector('.dialog-structured > .dialog-header')).not.toBeNull()
}, 30_000)

test('#6102 Meta/Control+Enter runs the script from the dialog', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="sketch-run-script-input"]')!
  await act(async () => { setTextareaValue(textarea, `console.log('shortcut-ran')`) })
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-logs"]')?.textContent).toContain('shortcut-ran'), { timeout: 20_000 })
}, 30_000)

test('shows bounded escaped session logs and supports copy/clear (#5976)', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const editor = makeEditor()
  await openDialog(editor)
  await writeAndRun(`log('hello from sketch'); console.log('line 2'); print('line 3'); console.log('<img src=x onerror=alert(1)>')`)
  const logs = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>('[data-testid="sketch-run-script-logs"]')
    if (!element || !element.textContent?.includes('line 3')) throw new Error('logs not shown yet')
    return element
  }, { timeout: 20_000 })
  expect(logs.textContent).toContain('hello from sketch')
  expect(logs.textContent).toContain('line 2')
  expect(logs.textContent).toContain('line 3')
  expect(logs.textContent).toContain('<img src=x onerror=alert(1)>')
  expect(logs.querySelector('img')).toBeNull()

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-copy-logs"]')!.click() })
  expect(writeText).toHaveBeenCalledTimes(1)
  expect(String(writeText.mock.calls[0][0])).toContain('hello from sketch')

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-clear-logs"]')!.click() })
  expect(document.querySelector('[data-testid="sketch-run-script-logs"]')).toBeNull()
}, 30_000)

test('Stop aborts the runtime before a delayed timer can commit (#5976)', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  await writeAndRun(`setTimeout(function () {
    const sketch = require('sketch')
    new sketch.ShapePath({ name: 'LateAfterStop', frame: { x: 0, y: 0, width: 20, height: 20 } })
  }, 150)`)
  const stop = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-stop"]')
    if (!button) throw new Error('stop button not shown')
    return button
  }, { timeout: 20_000 })
  expect(stop.disabled).toBe(false)
  expect(document.querySelector<HTMLTextAreaElement>('[data-testid=sketch-run-script-input]')?.disabled).toBe(true)
  await act(async () => { stop.click() })
  await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-run"]')?.textContent).toBe('Run'), { timeout: 10_000 })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  expect(hasNode(editor, 'LateAfterStop')).toBe(false)
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
}, 30_000)

test('switching to Figma unmounts and aborts timers without late canvas commits (#5976)', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  await writeAndRun(`setTimeout(function () {
    const sketch = require('sketch')
    new sketch.ShapePath({ name: 'LeakedAfterSwitch', frame: { x: 0, y: 0, width: 20, height: 20 } })
  }, 150)`)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-stop"]')).not.toBeNull(), { timeout: 20_000 })
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).toBeNull()
  expect(sketchRunScriptOpen()).toBe(false)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)) })
  expect(hasNode(editor, 'LeakedAfterSwitch')).toBe(false)
}, 30_000)

test('settings persist across script edits on a stable scope and legacy keys are cleaned (#5976)', async () => {
  const legacyKey = 'futureox.plugin.clientStorage.v2:pkg%3Ae9ade10c9b4ea425e2d27e95ab527d4ff7b287d5%3Alocal.sketch.run-script'
  localStorage.setItem(legacyKey, JSON.stringify({ __v: 2, items: {} }))
  const editor = makeEditor()
  await openDialog(editor)
  await vi.waitFor(() => expect(localStorage.getItem(legacyKey)).toBeNull())

  await writeAndRun(`require('sketch/settings').setSettingForKey('qaKey', 'v1'); log('saved')`)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-logs"]')?.textContent).toContain('saved'), { timeout: 20_000 })
  expect(localStorage.getItem('futureox.plugin.clientStorage.v2:local.sketch.run-script')).toBeTruthy()

  await writeAndRun(`const Settings = require('sketch/settings'); log('read=' + Settings.settingForKey('qaKey'))`)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-logs"]')?.textContent).toContain('read=v1'), { timeout: 20_000 })
  const pluginKeys = Object.keys(localStorage).filter(key => key.startsWith('futureox.plugin.clientStorage.v2:'))
  expect(pluginKeys).toEqual(['futureox.plugin.clientStorage.v2:local.sketch.run-script'])

  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Close')!.click()
  })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => { requestSketchRunScript() })
  expect(document.querySelector<HTMLTextAreaElement>('[data-testid="sketch-run-script-input"]')!.value).toContain("log('read=' + Settings.settingForKey('qaKey'))")
}, 30_000)

test('module.exports function is invoked and top-level await is supported (#5976)', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  await writeAndRun(`module.exports = function () {
    const sketch = require('sketch')
    new sketch.ShapePath({ name: 'From Module Exports', frame: { x: 0, y: 0, width: 30, height: 30 } })
    log('module-ran')
  }`)
  await vi.waitFor(() => expect(hasNode(editor, 'From Module Exports')).toBe(true), { timeout: 20_000 })
  await writeAndRun(`await new Promise(function (resolve) { setTimeout(resolve, 20) }); log('awaited-ok')`)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-logs"]')?.textContent).toContain('awaited-ok'), { timeout: 20_000 })
  await writeAndRun(`exports.onRun = function () { log('exports-onrun') }`)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-logs"]')?.textContent).toContain('exports-onrun'), { timeout: 20_000 })
}, 30_000)

test('getInputFromUser works through the host prompt bridge (#5976)', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  await writeAndRun(`const sketch = require('sketch');
const UI = require('sketch/ui');
UI.getInputFromUser('Name?', { initialValue: 'Default' }, function (err, value) {
  new sketch.ShapePath({ name: err ? 'prompt-cancelled' : String(value), frame: { x: 0, y: 0, width: 20, height: 20 } })
})`)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-input-prompt"]')).not.toBeNull(), { timeout: 20_000 })
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-input"]')!
  const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    inputSetter.call(input, 'Prompted Layer')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-prompt-confirm"]')!.click() })
  await vi.waitFor(() => expect(hasNode(editor, 'Prompted Layer')).toBe(true), { timeout: 20_000 })
}, 30_000)

test('focus stays owned during Run and Escape closes even after focus falls to BODY (#5976)', async () => {
  const editor = makeEditor()
  await openDialog(editor)
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="sketch-run-script-input"]')!
  await act(async () => { setTextareaValue(textarea, `setTimeout(function () { log('finished') }, 80)`) })
  const run = document.querySelector<HTMLButtonElement>('[data-testid="sketch-run-script-run"]')!
  await act(async () => {
    run.focus()
    run.click()
  })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-stop"]')).not.toBeNull(), { timeout: 20_000 })
  // Simulate Blink moving focus to BODY when the focused Run button disables.
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur() })
  await vi.waitFor(() => {
    const active = document.activeElement
    expect(active).not.toBe(document.body)
    expect(document.querySelector('[role="dialog"]')?.contains(active)).toBe(true)
  }, { timeout: 5_000 })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-run-script-logs"]')?.textContent).toContain('finished'), { timeout: 20_000 })
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur() })
  expect(document.activeElement).toBe(document.body)
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect(sketchRunScriptOpen()).toBe(false)
}, 30_000)

test('#7694 host read-only restrictions reject both direct and menu script requests',async()=>{
  const editor=makeEditor()
  editor.setMutationRestriction('Viewer')
  root=createRoot(mount!)
  await act(async()=>{root!.render(<SketchRunScriptDialog editor={editor}/>)})
  await act(async()=>requestSketchRunScript(editor))
  expect(sketchRunScriptOpen()).toBe(false)
  await act(async()=>requestSketchRunScript())
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).toBeNull()
  expect(sketchRunScriptOpen()).toBe(false)
})
