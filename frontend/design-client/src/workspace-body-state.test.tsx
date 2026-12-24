// Mounted DOM/state tests plus stylesheet-source contracts. jsdom validates neither
// rendered pixel geometry nor the CSS cascade, so the sheets are read as text.
// @ts-expect-error jsdom is a test runtime dependency.
import { JSDOM } from 'jsdom'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useBodyOverlayPresence, useBodyWorkspaceState } from './workspace-body-state'

let dom: { window: { close: () => void } }, root: Root, mount: HTMLElement
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  const win = dom.window as unknown as Record<string, unknown>
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event']) vi.stubGlobal(name, name === 'window' ? dom.window : win[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const render = async (element: ReactNode) => { await act(async () => root.render(element)) }

function Shell({ uiMode, insetWindowControls, colorPicking }: { uiMode: string; insetWindowControls: boolean; colorPicking: boolean }) {
  useBodyWorkspaceState({ uiMode, insetWindowControls, colorPicking })
  return <div className="editor-shell" data-ui-mode={uiMode} data-window-controls={insetWindowControls ? 'inset' : undefined}
    data-color-picking={colorPicking} />
}

const body = () => document.body as HTMLElement

test('body mirrors the shell workspace state for the portaled-backdrop selectors', async () => {
  await render(<Shell uiMode="figma" insetWindowControls colorPicking={false} />)
  // The body:has(...) selectors replaced by body[...] read exactly these.
  expect(body().dataset.uiMode).toBe('figma')
  expect(body().dataset.windowControls).toBe('inset')
  expect(body().dataset.colorPicking).toBe('false')
  await render(<Shell uiMode="sketch" insetWindowControls colorPicking />)
  expect(body().dataset.uiMode).toBe('sketch')
  expect(body().dataset.colorPicking).toBe('true')
  await render(<Shell uiMode="sketch" insetWindowControls={false} colorPicking={false} />)
  expect(body().dataset.uiMode).toBe('sketch')
  expect(body().hasAttribute('data-window-controls')).toBe(false)
  expect(body().dataset.colorPicking).toBe('false')
})

test('unmount removes the mirrored body state', async () => {
  await render(<Shell uiMode="figma" insetWindowControls colorPicking={false} />)
  expect(body().dataset.uiMode).toBe('figma')
  await act(async () => root.unmount())
  expect(body().hasAttribute('data-ui-mode')).toBe(false)
  expect(body().hasAttribute('data-window-controls')).toBe(false)
  expect(body().hasAttribute('data-color-picking')).toBe(false)
})

test('the ordinary editor regains body state when the large-document editor exits', async () => {
  function EditorHost({ large }: { large: boolean }) {
    useBodyWorkspaceState({ uiMode: 'figma', insetWindowControls: true, colorPicking: false }, !large)
    return large ? <Shell uiMode="figma" insetWindowControls colorPicking /> : <div className="editor-shell" />
  }
  await render(<EditorHost large={false} />)
  await render(<EditorHost large />)
  expect(body().dataset.colorPicking).toBe('true')
  await render(<EditorHost large={false} />)
  expect(body().dataset.uiMode).toBe('figma')
  expect(body().dataset.windowControls).toBe('inset')
  expect(body().dataset.colorPicking).toBe('false')
})

test('body-portaled overlay presence mirrors refcounted body attributes and clears them', async () => {
  function Overlay({ id, active = true }: { id: string; active?: boolean }) {
    useBodyOverlayPresence(id, active)
    return null
  }
  function Host({ second, active = true }: { second: boolean; active?: boolean }) {
    return <><Overlay id="colorPopoverOpen" active={active} />{second && <Overlay id="colorPopoverOpen" active={active} />}</>
  }
  await render(<Host second={false} />)
  expect(body().dataset.colorPopoverOpen).toBe('true')
  await render(<Host second />)
  await render(<Host second={false} />)
  expect(body().dataset.colorPopoverOpen).toBe('true')
  await render(<Host second={false} active={false} />)
  expect(body().hasAttribute('data-color-popover-open')).toBe(false)
  await render(<Host second={false} />)
  expect(body().dataset.colorPopoverOpen).toBe('true')
  await act(async () => root.unmount())
  expect(body().hasAttribute('data-color-popover-open')).toBe(false)
})

const srcDir = fileURLToPath(new URL('.', import.meta.url))
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

test('body:has( stays allowlisted to the modal-open popover rule', () => {
  // Prose mentions (the modal-system.css header) go with the comments; a hit names its file and selector.
  const hits = readdirSync(srcDir).filter(name => name.endsWith('.css')).sort().flatMap(file =>
    [...stripComments(readFileSync(join(srcDir, file), 'utf8')).matchAll(/body:has\([^\s{]*/g)]
      .map(hit => `${file}: ${hit[0]}`))
  expect(hits).toEqual(['modal-system.css: body:has(:is('])
})

// Declarations a rule applies to its own element: between its braces, outside comments and nested rules.
function ownDeclarations(css: string, selector: string) {
  const source = stripComments(css), open = source.indexOf(`${selector} {`)
  if (open < 0) throw new Error(`no rule for ${selector}`)
  let depth = 1, own = ''
  for (let index = source.indexOf('{', open) + 1; depth > 0 && index < source.length; index++) {
    const char = source[index]
    if (char === '{') { if (depth === 1) own = own.slice(0, own.lastIndexOf(';') + 1); depth++ }
    else if (char === '}') { depth--; continue }
    if (depth === 1) own += char
  }
  return own.split(';').map(declaration => declaration.trim()).filter(Boolean)
}

test('the Sketch context menu declares an opaque surface and no backdrop filter', () => {
  const sketchCss = readFileSync(join(srcDir, 'sketch-workspace.css'), 'utf8')
  const menu = ownDeclarations(sketchCss, '.canvas-context-menu[data-ui-mode="sketch"]')
  // Anchored on the property name, so -webkit-backdrop-filter is caught alongside the unprefixed form.
  expect(menu.filter(declaration => /^(?:-webkit-)?backdrop-filter:/.test(declaration))).toEqual([])
  expect(menu.filter(declaration => /^(?:--context-menu-surface|background):/.test(declaration))).toEqual([
    '--context-menu-surface: #f9f9fa', 'background: #f9f9fa',
  ])
  // The dark appearance re-declares the surface variable; it stays opaque as well.
  expect(ownDeclarations(sketchCss, '.canvas-context-menu[data-ui-mode=sketch]'))
    .toContain('--context-menu-surface: #242424')
})
