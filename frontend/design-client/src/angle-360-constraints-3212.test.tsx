import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { rotateNode, rotateNodeAround, selectionLocalBounds } from './canvas-view'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { nodeDegreesForPanelAngle } from './rotation-field'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()

const srcDir = path.dirname(fileURLToPath(import.meta.url))

describe('#3212 Angle 360 normalization, constraint preservation & summary label wrap', () => {
  let dom: any
  let mount: HTMLDivElement
  let root: Root

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
    for (const name of [
      'window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
      'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage', 'DOMRect',
    ]) {
      vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
    }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    interfacePreference.reset()
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    interfacePreference.reset()
    vi.restoreAllMocks()
    dom.window.close()
    vi.unstubAllGlobals()
  })

  test('rotateNode and rotateNodeAround treat equivalent mod-360 angles (360, -360, 720) as exact no-ops without transform drift or constraint changes', () => {
    const doc = blank('Angle360')
    const frame = node('frame', 0, 0, 180, 200)
    const shape = node('vector', 0, 3, 180, 130)
    shape.constraints = { horizontal: 'stretch', vertical: 'start', referenceWidth: 180, referenceHeight: 200 }
    frame.children = [shape.id]
    doc.nodes = { [frame.id]: frame, [shape.id]: shape }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      const beforeTransform = [...editor.state.doc.nodes[shape.id].transform]
      const beforeVersion = editor.state.version

      for (const deg of [360, -360, 720, 0]) {
        editor.updateProperties([shape.id], n =>
          rotateNode(n, nodeDegreesForPanelAngle(deg, 'figma'), selectionLocalBounds(editor.state.doc, n.id)),
        )
        expect(editor.lastChangeOutcome).toBe('unchanged')
        expect(editor.state.version).toBe(beforeVersion)
        expect(editor.state.doc.nodes[shape.id].transform).toEqual(beforeTransform)
        expect(editor.state.doc.nodes[shape.id].constraints).toEqual({
          horizontal: 'stretch',
          vertical: 'start',
          referenceWidth: 180,
          referenceHeight: 200,
        })
      }

      // Direct rotateNodeAround also leaves transform exact on mod-360 no-op
      const pivotShape = structuredClone(editor.state.doc.nodes[shape.id])
      rotateNodeAround(pivotShape, -360, { x: 90, y: 68 })
      expect(pivotShape.transform).toEqual(beforeTransform)

      // Real rotation (45°) still rotates and cleanly undoes while preserving constraints
      editor.updateProperties([shape.id], n =>
        rotateNode(n, nodeDegreesForPanelAngle(45, 'figma'), selectionLocalBounds(editor.state.doc, n.id)),
      )
      expect(editor.lastChangeOutcome).toBe('committed')
      expect(editor.state.doc.nodes[shape.id].constraints?.horizontal).toBe('stretch')
      expect(editor.state.doc.nodes[shape.id].constraints?.vertical).toBe('start')
      editor.undo()
      expect(editor.state.doc.nodes[shape.id].transform).toEqual(beforeTransform)
      expect(editor.state.doc.nodes[shape.id].constraints?.horizontal).toBe('stretch')
      expect(editor.state.doc.nodes[shape.id].constraints?.vertical).toBe('start')
    } finally {
      editor.dispose()
    }
  })

  test('typing 360 + Enter in Figma Inspector Angle field normalizes display to 0 without pushing an edit or altering constraints', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Angle360UI')
    const frame = node('frame', 0, 0, 180, 200)
    const shape = node('vector', 0, 3, 180, 130)
    shape.constraints = { horizontal: 'stretch', vertical: 'start', referenceWidth: 180, referenceHeight: 200 }
    frame.children = [shape.id]
    doc.nodes = { [frame.id]: frame, [shape.id]: shape }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    editor.select([shape.id])
    try {
      await act(async () => { root.render(<Inspector editor={editor} />) })
      const angleInput = mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
      expect(angleInput).not.toBeNull()
      expect(angleInput.value).toBe('0')
      const beforeVersion = editor.state.version

      await act(async () => {
        angleInput.focus()
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
        setter.call(angleInput, '360')
        angleInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await act(async () => {
        angleInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })

      expect(angleInput.value).toBe('0')
      expect(editor.state.version).toBe(beforeVersion)
      expect(editor.canUndo).toBe(false)
      expect(editor.state.doc.nodes[shape.id].constraints).toEqual({
        horizontal: 'stretch',
        vertical: 'start',
        referenceWidth: 180,
        referenceHeight: 200,
      })
      expect(mount.querySelector('.figma-constraints-badge')?.textContent).toBe('左右拉伸 · 顶部')
    } finally {
      editor.dispose()
    }
  })

  test('figma-constraints-disclosure summary keeps the label and constraint badge on one row', () => {
    const css = readFileSync(path.join(srcDir, 'figma-editor-workspace.css'), 'utf8')
    // #3212 stopped a single CJK glyph from orphaning; #3217 keeps the label
    // and the Figma scale summary together instead of wrapping the badge.
    expect(css).toMatch(/\.figma-constraints-disclosure > summary\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*nowrap;/)
    expect(css).toMatch(/\.figma-constraints-disclosure > summary > span:first-child\s*\{[^}]*flex:\s*none;[^}]*white-space:\s*nowrap;/)
    expect(css).toMatch(/\.figma-constraints-disclosure > summary > \.figma-constraints-badge\s*\{[^}]*flex:\s*0 1 auto;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/)
  })
})
