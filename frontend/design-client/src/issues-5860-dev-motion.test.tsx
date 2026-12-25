import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { createClip } from './animation'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  localStorage.clear()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  host?.remove()
  dom.window.close()
  vi.restoreAllMocks()
})

function mount(current: Editor, selection: string[]) {
  editor = current
  const Host = () => {
    const snap = useSyncExternalStore(current.subscribe, current.panelSnapshot)
    return <DevInspector editor={current} document={snap.doc} page={snap.page} selection={selection} locale="en" syntax="css" onSyntaxChange={() => {}} />
  }
  act(() => { root.render(<Host />) })
}

function fixture() {
  const doc = blank('Motion inspection')
  doc.schemaVersion = 40
  const rect = node('rectangle', 10, 20, 120, 80)
  rect.name = 'Hero card'
  rect.fills = [paint('#ff0000')]
  const dest = node('frame', 200, 20, 100, 80)
  dest.name = 'Destination'
  doc.nodes = { [rect.id]: rect, [dest.id]: dest }
  doc.pages[0].children = [rect.id, dest.id]
  const clip = createClip(doc, doc.pages[0].id, [rect.id], false, 'en')
  clip.name = 'Hero intro'
  clip.durationMs = 1200
  clip.delayMs = 100
  clip.repeat = 'loop'
  clip.tracks[0].keyframes[0].value = { ...clip.tracks[0].keyframes[0].value, transform: [1, 0, 0, 1, 10, 20], opacity: 1 }
  clip.tracks[0].keyframes[0].easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
  clip.tracks[0].keyframes[1].timeMs = 1200
  clip.tracks[0].keyframes[1].value = { ...clip.tracks[0].keyframes[1].value, transform: [1, 0, 0, 1, 50, 20], opacity: 0.5 }
  clip.tracks[0].keyframes[1].easing = { kind: 'linear' }
  doc.animations = [clip]
  doc.designSystem = {
    ...emptySystem(),
    collections: { theme: { name: 'Theme', modes: ['Light'], defaultMode: 'Light' } },
    variables: {
      dur: { name: 'Duration', collection: 'theme', kind: 'timing', values: { Light: 300 } },
      curve: { name: 'Curve', collection: 'theme', kind: 'easing', values: { Light: 'cubic-bezier(0.5, 0, 0.5, 1)' } },
    },
    activeModes: { theme: 'Light' },
  }
  doc.prototype = {
    interactions: {
      [rect.id]: [{
        trigger: 'click', delayMs: 0,
        actions: [{
          kind: 'navigate', target: dest.id, durationMs: 300,
          transitionDurationVar: 'dur', transitionEasingVar: 'curve',
        }],
      }],
    },
  }
  validateDocument(doc)
  return { doc, rect }
}

test('#5860 Dev Mode inspects selected layer animation tracks, keyframes, easings and motion variables', () => {
  const { doc, rect } = fixture()
  const ed = new Editor(doc)
  const before = JSON.stringify(ed.authoredDocument)
  mount(ed, [rect.id])
  const section = host.querySelector('[data-testid="dev-motion"]')
  expect(section).not.toBeNull()
  const text = section!.textContent ?? ''
  expect(text).toContain('Hero intro')
  expect(text).toContain('1200 ms')
  expect(text).toContain('cubic-bezier(0.42, 0, 0.58, 1)')
  expect(text).toContain('Duration')
  expect(text).toContain('300 ms')
  expect(text).toContain('Curve')
  expect(text).toContain('cubic-bezier(0.5, 0, 0.5, 1)')
  expect(text).toContain('Bound')
  const keyframes = [...section!.querySelectorAll<HTMLElement>('[data-testid="dev-motion-keyframe"]')]
  expect(keyframes.map(row => [row.dataset.timeMs, row.dataset.easing])).toEqual([
    ['0', 'cubic-bezier(0.42, 0, 0.58, 1)'],
    ['1200', 'linear'],
  ])
  const variables = [...section!.querySelectorAll<HTMLElement>('[data-testid="dev-motion-variable"]')]
  expect(variables.map(row => [row.dataset.variableId, row.dataset.bound])).toEqual([
    ['dur', 'true'],
    ['curve', 'true'],
  ])
  expect(JSON.stringify(ed.authoredDocument)).toBe(before)
})

test('#5860 Dev Mode one-click copies CSS @keyframes, Lottie JSON and Animated SVG without mutating the document', async () => {
  const { doc, rect } = fixture()
  const writes: string[] = []
  const write = vi.fn(async (value: { text?: string }) => {
    writes.push(value.text ?? '')
    return { status: 'ok' as const }
  })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, clipboard: { write } }
  const ed = new Editor(doc)
  mount(ed, [rect.id])
  const before = JSON.stringify(ed.authoredDocument)
  const click = async (testId: string) => {
    const button = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
    expect(button).not.toBeNull()
    await act(async () => { button!.click() })
  }
  await click('dev-motion-copy-css')
  expect(writes.at(-1)).toContain('@keyframes')
  expect(writes.at(-1)).toContain('hero-intro')
  await click('dev-motion-copy-lottie')
  const lottie = JSON.parse(writes.at(-1) ?? '{}') as { v?: string; layers?: unknown[] }
  expect(lottie.v).toBeTruthy()
  expect(lottie.layers?.length).toBeGreaterThan(0)
  await click('dev-motion-copy-smil')
  expect(writes.at(-1)).toContain('<svg')
  expect(writes.at(-1)).toContain('<animate')
  expect(JSON.stringify(ed.authoredDocument)).toBe(before)
  expect([...host.querySelectorAll<HTMLElement>('[role="status"]')].some(element => element.textContent?.includes('Copied'))).toBe(true)
})

test('#5860 Dev Mode omits the Motion section for layers without animation tracks', () => {
  const doc = blank('Static layer')
  const rect = node('rectangle', 0, 0, 80, 40)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const ed = new Editor(doc)
  mount(ed, [rect.id])
  expect(host.querySelector('[data-testid="dev-motion"]')).toBeNull()
})

test('#5860 Dev Mode Motion inspector localizes in Chinese without leaking motion internals', () => {
  const { doc, rect } = fixture()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const ed = new Editor(doc)
  editor = ed
  const Host = () => {
    const snap = useSyncExternalStore(ed.subscribe, ed.panelSnapshot)
    return <DevInspector editor={ed} document={snap.doc} page={snap.page} selection={[rect.id]} locale="zh-CN" syntax="css" onSyntaxChange={() => {}} />
  }
  act(() => { root.render(<Host />) })
  const text = host.querySelector('[data-testid="dev-motion"]')?.textContent ?? ''
  expect(text).toContain('动效')
  expect(text).toContain('时长')
  expect(text).toContain('关键帧')
  expect(text).toContain('已绑定')
  expect(text).toContain('复制 CSS @keyframes')
  expect(text).toContain('复制 Lottie JSON')
  expect(text).toContain('复制 Animated SVG')
})
