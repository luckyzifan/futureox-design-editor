// @vitest-environment jsdom
// Issue #5944: Linux Sketch layout Layer > Combine rows must dispatch their
// own boolean commands. This pins the host linuxCommandMenu rows, AppMenuBar
// clicks, Editor operand order, Inspector highlight and undo label together.
// jsdom DOM dispatch only; no Linux Electron window or physical pointer claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { AppMenuBar } from './AppMenuBar'
import { Inspector } from './Inspector'
import type { DesktopBridge, DesktopCommand } from './desktop'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
// @ts-expect-error desktop host module has no TypeScript declarations
import { editHistoryMenuLabels } from '../../design-desktop/src/application-menu.mjs'
// @ts-expect-error desktop host module has no TypeScript declarations
import { linuxCommandMenu } from '../../design-desktop/src/app-menu-template.mjs'
import sketchPrototypeMenu from '../../design-desktop/src/sketch-prototype-menu.json'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false, pixelFitting: false,
}

function linuxSketchMenuGroups() {
  return linuxCommandMenu({
    interfaceMode: 'sketch', interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty', shortcutProfile: 'sketch-like',
    sketchView,
    figmaView: { pixelGrid: false, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false },
    figmaPropertyLabels: false, figmaReview: { comments: true, annotations: true }, guidesLocked: false,
    editHistory: { canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' },
    sketchLibrarySwap: 'none', sketchPrototypeMenu, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: false, sketchPathAction: 'close',
    sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    enabled: undefined, appearance: 'system',
  }) as Array<Array<{ command: string; group: string; label: string; shortcut: string; disabled: boolean }>>
}

function linuxBridge(groups: ReturnType<typeof linuxSketchMenuGroups>): DesktopBridge {
  return {
    linuxMenuModel: async () => ({ status: 'ok', mode: 'sketch', locale: 'zh-CN', groups }),
  } as unknown as DesktopBridge
}

function menuButton(dropdown: HTMLElement, label: string) {
  return [...dropdown.querySelectorAll<HTMLButtonElement>('button')].find(button =>
    button.querySelector('span')?.textContent?.trim() === label)
}

function layerTrigger() {
  return [...document.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
    .find(button => button.textContent?.trim() === '图层')
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

async function openLayerMenu() {
  const trigger = layerTrigger()
  expect(trigger).toBeTruthy()
  await act(async () => { trigger?.click(); await flush() })
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')
  expect(dropdown).not.toBeNull()
  if (!dropdown) throw new Error('Layer menu did not open')
  return dropdown
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function closedVector(name: string, x: number, y: number, size: number, color: string) {
  const shape = node('vector', x, y, size, size)
  shape.name = name
  shape.fills = [paint(color)]
  shape.strokes = []
  shape.network = {
    fillRule: 'nonzero',
    vertices: [
      { id: 'v0', x: 0, y: 0 }, { id: 'v1', x: size, y: 0 },
      { id: 'v2', x: size, y: size }, { id: 'v3', x: 0, y: size },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v0' },
    ],
  }
  return shape
}

function booleanFixture() {
  const doc = blank('Linux Sketch combine #5944')
  const back = closedVector('矢量 3', 20, 20, 10, '#3366ff')
  const front = closedVector('矢量 4', 24, 24, 10, '#ff3366')
  doc.nodes = { [back.id]: back, [front.id]: front }
  doc.pages[0].children = [back.id, front.id]
  return { doc, back, front }
}

const combineRows = [
  ['结合 › 添加', 'boolean-add'],
  ['结合 › 联集', 'boolean-union'],
  ['结合 › 减去顶层', 'boolean-subtract'],
  ['结合 › 交集', 'boolean-intersect'],
  ['结合 › 差集', 'boolean-exclude'],
  ['结合 › 合并', 'flatten'],
] as const

test('Linux Sketch host menu rows label all Combine commands correctly in order', async () => {
  const groups = linuxSketchMenuGroups()
  const layer = groups[3]
  expect(layer.filter(row => row.group === '结合' && row.command.startsWith('boolean-')).map(row => [row.label, row.command, row.shortcut])).toEqual([
    ['添加', 'boolean-add', 'Ctrl+Alt+A'],
    ['联集', 'boolean-union', 'Ctrl+Alt+U'],
    ['减去顶层', 'boolean-subtract', 'Ctrl+Alt+S'],
    ['交集', 'boolean-intersect', 'Ctrl+Alt+I'],
    ['差集', 'boolean-exclude', 'Ctrl+Alt+X'],
  ])

  const received: DesktopCommand[] = []
  await act(async () => {
    root?.render(<AppMenuBar uiMode="sketch" locale="zh-CN" desktop={linuxBridge(groups)}
      onCommand={command => received.push(command)} />)
    await flush()
  })

  let dropdown = await openLayerMenu()
  expect([...dropdown.querySelectorAll<HTMLButtonElement>('button')]
    .map(button => button.querySelector('span')?.textContent?.trim())
    .filter((text): text is string => !!text && text.startsWith('结合 › '))).toEqual(combineRows.map(([label]) => label))

  for (const [label, command] of combineRows) {
    if (!document.querySelector('.app-menu-dropdown')) dropdown = await openLayerMenu()
    else dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown') ?? await openLayerMenu()
    const button = menuButton(dropdown, label)
    expect(button, label).toBeTruthy()
    await act(async () => { button?.click(); await flush() })
    expect(received.at(-1), label).toBe(command)
  }
  expect(received).toEqual(combineRows.map(([, command]) => command))
})

test('Linux Sketch renderer fallback menu keeps Combine labels and commands paired', async () => {
  const received: DesktopCommand[] = []
  await act(async () => {
    root?.render(<AppMenuBar uiMode="sketch" locale="zh-CN" onCommand={command => received.push(command)} />)
    await flush()
  })
  const fallbackRows = [
    ['添加', 'boolean-add'],
    ['联集', 'boolean-union'],
    ['减去顶层', 'boolean-subtract'],
    ['交集', 'boolean-intersect'],
    ['差集', 'boolean-exclude'],
    ['合并', 'flatten'],
  ] as const
  for (const [label, command] of fallbackRows) {
    const dropdown = await openLayerMenu()
    const button = menuButton(dropdown, label)
    expect(button, label).toBeTruthy()
    await act(async () => { button?.click(); await flush() })
    expect(received.at(-1), label).toBe(command)
  }
  expect(received).toEqual(fallbackRows.map(([, command]) => command))
})

for (const [label, command, operation] of [
  ['结合 › 联集', 'boolean-union', 'union'],
  ['结合 › 减去顶层', 'boolean-subtract', 'subtract'],
  ['结合 › 交集', 'boolean-intersect', 'intersect'],
  ['结合 › 差集', 'boolean-exclude', 'exclude'],
] as const) {
  test(`clicking Linux Sketch ${label} creates ${operation} with authored operand order, inspector highlight and undo`, async () => {
    const { doc, back, front } = booleanFixture()
    editor = new Editor(doc)
    editor.select([front.id, back.id])
    const before = editor.state.doc

    const received: DesktopCommand[] = []
    let pending: Promise<void> = Promise.resolve()
    await act(async () => {
      root?.render(<AppMenuBar uiMode="sketch" locale="zh-CN" desktop={linuxBridge(linuxSketchMenuGroups())}
        onCommand={value => {
          received.push(value)
          const resolved = resolveDesktopEditorCommand(value)
          if (resolved) pending = dispatchEditorCommand(editor as Editor, resolved)
        }} />)
      await flush()
    })

    const dropdown = await openLayerMenu()
    const button = menuButton(dropdown, label)
    expect(button).toBeTruthy()
    await act(async () => { button?.click(); await pending; await flush() })

    expect(received).toEqual([command])
    const [id] = editor.state.selection
    const result = editor.state.doc.nodes[id]
    expect(result.name).toBe('形状结合')
    expect(result.booleanOperation).toBe(operation)
    // Scene children stay bottom-to-top even when the top layer was selected first.
    expect(result.children).toEqual([back.id, front.id])
    if (operation === 'subtract') {
      expect(editor.undoLabel).toBe('减去')
      expect(editHistoryMenuLabels('zh-CN', { undoLabel: editor.undoLabel }).undo).toBe('撤销 减去')
    }

    await act(async () => { root?.render(<Inspector editor={editor as Editor} />) })
    const section = host?.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')
    expect(section?.dataset.booleanOperation).toBe(operation)
    const pressed = section?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    expect(pressed?.dataset.booleanOp).toBe(operation)
    const subtractButton = section?.querySelector<HTMLButtonElement>('button[data-boolean-op="subtract"]')
    const intersectButton = section?.querySelector<HTMLButtonElement>('button[data-boolean-op="intersect"]')
    expect(subtractButton?.textContent).toBe('减去')
    expect(intersectButton?.textContent).toBe('交集')
    expect(subtractButton?.getAttribute('aria-pressed')).toBe(operation === 'subtract' ? 'true' : 'false')
    expect(intersectButton?.getAttribute('aria-pressed')).toBe(operation === 'intersect' ? 'true' : 'false')

    await act(async () => { editor?.undo() })
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.selection).toEqual([front.id, back.id])
  })
}
