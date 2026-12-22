// A canvas gesture release reaches panels one transition late under the
// opt-in VITE_DESIGN_DEFERRED_PANEL_RELEASE flag: the canvas takes the
// committed state first. Every other change is adopted by the render that
// observed it, and with the flag off the hook is the plain store subscription.
// React is driven without act. Outside a React event handler a store update
// is rendered by the first scheduler task after it, and a transition by a
// later one, so one scheduler task tells the two apart. This pins render
// bookkeeping in jsdom; it says nothing about frame times in a browser.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { EXPERIMENTAL_OPT_IN_FLAGS, isOptInFlagEnabled } from './kernel/render-flag-policy'

type PanelSnapshot = Omit<Editor['state'], 'view'>
type Hook = (editor: Editor) => PanelSnapshot
type SliceHook = typeof import('./deferred-panel-release').usePanelSnapshotSlice

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, id: string, rendered: boolean, sliceRenders: number
// Set before each render; one test never mixes the two variants of the hook.
let usePanelSnapshot: Hook
let usePanelSnapshotSlice: SliceHook
let frameCallbacks: Map<number, FrameRequestCallback>
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'localStorage', 'SVGElement'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  // No act environment on purpose: the urgent render and the transition must
  // stay two separate pieces of work for these assertions.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  frameCallbacks = new Map()
  let nextFrame = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frameCallbacks.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => frameCallbacks.delete(frame))
  localStorage.clear()
  const doc = blank('Deferred panel release'), rect = node('rectangle', 0, 0, 100, 80)
  doc.nodes[rect.id] = rect; doc.pages[0].children = [rect.id]
  editor = new Editor(doc); editor.select([rect.id]); editor.set({ snap: false, snapPixels: false }); id = rect.id
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount); rendered = false
  sliceRenders = 0
})
afterEach(async () => {
  if (rendered) root.unmount()
  // React may still hold a queued scheduler task for this root; let it run
  // while the DOM globals exist instead of failing after they are restored.
  for (let i = 0; i < 4; i++) await nextTask()
  editor.dispose(); dom.window.close(); vi.unstubAllEnvs(); vi.unstubAllGlobals()
})

const microtasks = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const text = () => mount.querySelector('[data-testid="probe"]')?.textContent ?? ''
/** One task of the scheduler React uses here (setImmediate under Node). */
const task = () => new Promise<void>(resolve => setImmediate(resolve))
/** Let exactly the work React has queued so far run: its next scheduler task. */
async function nextTask() { await task(); await microtasks() }
function drawFrame() {
  const scheduled = [...frameCallbacks.values()]
  frameCallbacks.clear()
  for (const callback of scheduled) callback(performance.now())
}
/** Yield to the scheduler until the probe reads `want`; fails after 200 tasks. */
async function until(want: string) {
  for (let i = 0; i < 200 && text() !== want; i++) await nextTask()
  expect(text()).toBe(want)
}
/** `version|x|message`, read from the snapshot a panel renders with. */
function shown(snapshot: PanelSnapshot) {
  return `${snapshot.version}|${snapshot.doc.nodes[id]?.transform?.[4] ?? 0}|${snapshot.message ?? ''}`
}
function Probe({ editor }: { editor: Editor }) {
  return <div data-testid="probe">{shown(usePanelSnapshot(editor))}</div>
}
function SliceProbe({ editor }: { editor: Editor }) {
  const slice = usePanelSnapshotSlice(
    editor,
    panel => ({
      version: panel.version,
      x: panel.doc.nodes[id]?.transform?.[4] ?? 0,
      message: panel.message ?? '',
    }),
    (prev, next) => prev.version === next.version && prev.x === next.x && prev.message === next.message,
  )
  sliceRenders++
  return <div data-testid="probe">{`${slice.version}|${slice.x}|${slice.message}`}</div>
}
async function mountProbe(value: string | undefined) {
  vi.stubEnv('VITE_DESIGN_DEFERRED_PANEL_RELEASE', value); vi.resetModules()
  usePanelSnapshot = (await import('./deferred-panel-release')).usePanelSnapshot
  root.render(<Probe editor={editor} />); rendered = true
  await until(shown(editor.panelSnapshot()))
}
async function mountSliceProbe(value: string | undefined) {
  vi.stubEnv('VITE_DESIGN_DEFERRED_PANEL_RELEASE', value); vi.resetModules()
  usePanelSnapshotSlice = (await import('./deferred-panel-release')).usePanelSnapshotSlice
  root.render(<SliceProbe editor={editor} />); rendered = true
  await until(shown(editor.panelSnapshot()))
}

test('the flag is a strict opt-in and the engine tags only the snapshot a gesture release publishes', () => {
  const env = (value: string | undefined) => ({ VITE_DESIGN_DEFERRED_PANEL_RELEASE: value }) as Record<string, string | undefined>
  expect(EXPERIMENTAL_OPT_IN_FLAGS).toContain('VITE_DESIGN_DEFERRED_PANEL_RELEASE')
  expect(isOptInFlagEnabled(env('1'), 'VITE_DESIGN_DEFERRED_PANEL_RELEASE')).toBe(true)
  for (const value of ['0', 'true', 'yes', '', undefined])
    expect(isOptInFlagEnabled(env(value), 'VITE_DESIGN_DEFERRED_PANEL_RELEASE')).toBe(false)
  expect(editor.isPanelRelease(editor.panelSnapshot())).toBe(false)
  editor.begin('移动图层'); editor.preview({ [id]: { transform: [1, 0, 0, 1, 30, 40] } })
  // A preview keeps the authored snapshot; nothing is tagged while it runs.
  expect(editor.isPanelRelease(editor.panelSnapshot())).toBe(false)
  editor.commit()
  const released = editor.panelSnapshot()
  expect(editor.isPanelRelease(released)).toBe(true)
  expect(released.doc.nodes[id].transform![4]).toBe(30)
  // The same snapshot stays the tagged one until another change publishes.
  expect(editor.panelSnapshot()).toBe(released)
  editor.set({ message: 'after the release' })
  const after = editor.panelSnapshot()
  expect(after).not.toBe(released)
  expect(editor.isPanelRelease(after)).toBe(false)
  // A commit outside a canvas transaction and a cancelled gesture tag nothing.
  editor.change('Rename', d => { d.name = 'renamed' })
  expect(editor.isPanelRelease(editor.panelSnapshot())).toBe(false)
  editor.begin('Cancelled gesture'); editor.preview({ [id]: { transform: [1, 0, 0, 1, 90, 90] } }); editor.cancel()
  expect(editor.isPanelRelease(editor.panelSnapshot())).toBe(false)
})

test('with the flag off the hook is the plain subscription and a release is adopted at once', async () => {
  await mountProbe(undefined)
  const before = text()
  editor.begin('移动图层'); editor.preview({ [id]: { transform: [1, 0, 0, 1, 30, 40] } }); await microtasks()
  expect(text()).toBe(before)
  editor.commit()
  // The first render after the release already shows the committed snapshot.
  await nextTask()
  expect(text()).toBe(shown(editor.panelSnapshot()))
  expect(text()).not.toBe(before)
})

test('with the flag on a release lands one transition later and every other change at once', async () => {
  await mountProbe('1')
  const before = text()
  editor.begin('移动图层'); editor.preview({ [id]: { transform: [1, 0, 0, 1, 30, 40] } }); await microtasks()
  expect(text()).toBe(before)
  editor.commit(); await nextTask()
  // The canvas holds the committed document; the first render after the
  // release still shows the pre-release snapshot, until the transition lands.
  expect(editor.state.doc.nodes[id].transform![4]).toBe(30)
  expect(editor.panelSnapshot().doc.nodes[id].transform![4]).toBe(30)
  expect(text()).toBe(before)
  for (let turn = 0; turn < 4 && !frameCallbacks.size; turn++) await nextTask()
  drawFrame()
  await until(shown(editor.panelSnapshot()))
  // A later non-release change is adopted by the render that observed it.
  editor.set({ message: 'typed in a panel' })
  await nextTask()
  expect(text()).toBe(shown(editor.panelSnapshot()))
  editor.change('Rename', d => { d.name = 'renamed' })
  await nextTask()
  expect(text()).toBe(shown(editor.panelSnapshot()))
})

test('undo before the release frame prevents the old snapshot from landing', async () => {
  await mountProbe('1')
  editor.begin('移动图层')
  editor.preview({ [id]: { transform: [1, 0, 0, 1, 30, 40] } })
  editor.commit()
  await nextTask()
  editor.undo()
  await until(shown(editor.panelSnapshot()))
  drawFrame()
  await nextTask()
  expect(text()).toBe(shown(editor.panelSnapshot()))
  expect(editor.state.doc.nodes[id].transform![4]).toBe(0)
})

test('deferred panel slices ignore unrelated hover paint and still defer canvas release adoption', async () => {
  await mountSliceProbe('1')
  const before = shown(editor.panelSnapshot())
  const settledRenders = sliceRenders
  for (let i = 0; i < 10; i++) editor.set({ hover: id, hoverSource: 'canvas' })
  for (let i = 0; i < 3; i++) await nextTask()
  expect(text()).toBe(before)
  expect(sliceRenders).toBe(settledRenders)

  editor.begin('移动图层'); editor.preview({ [id]: { transform: [1, 0, 0, 1, 30, 40] } }); editor.commit()
  await nextTask()
  expect(text()).toBe(before)
  for (let turn = 0; turn < 4 && !frameCallbacks.size; turn++) await nextTask()
  drawFrame()
  await until(shown(editor.panelSnapshot()))
  expect(text()).not.toBe(before)
  expect(sliceRenders).toBeGreaterThan(settledRenders)

  const afterRelease = sliceRenders
  editor.set({ hover: null, hoverSource: null })
  editor.set({ message: 'typed in a panel' })
  await nextTask()
  expect(text()).toBe(shown(editor.panelSnapshot()))
  expect(sliceRenders).toBe(afterRelease + 1)
})

test('Layers and PageList read through deferred panel snapshots; the Inspector stays synchronous', () => {
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
  expect(read('./Layers.tsx')).toContain('usePanelSnapshotSlice(')
  expect(read('./PageList.tsx')).toContain('usePanelSnapshotSlice(')
  for (const name of ['./Layers.tsx', './PageList.tsx']) {
    expect(read(name)).not.toContain('useSyncExternalStore(editor.subscribe, editor.panelSnapshot)')
  }
  expect(read('./Layers.tsx')).not.toContain('usePanelSnapshot(editor)')
  // The inspector switches from a live readout to the committed value on
  // release; a pre-release snapshot for one transition would flash old values.
  expect(read('./Inspector.tsx')).toContain('useEditorPanelSlice(editor, panel =>')
  expect(read('./Inspector.tsx')).not.toContain('usePanelSnapshot(editor)')
})
