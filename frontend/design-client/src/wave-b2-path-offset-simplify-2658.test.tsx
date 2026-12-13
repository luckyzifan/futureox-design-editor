// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import {
  applyFigmaVectorOperation,
  figmaVectorOperationTarget,
  previewFigmaVectorOperation,
} from './figma-vector-menu'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { SketchOffsetPathPanel } from './SketchOffsetPathPanel'
import { OffsetPathOriginalPreview } from './VectorEditOverlay'

function mountDom() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'SVGElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'InputEvent',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return dom
}

afterEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('SketchOffsetPathPanel blocks negative offset on open paths, previews cleanly, and leaves zero unbaked pathOffset on Cancel or Undo (#2658)', async () => {
  const dom = mountDom()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('offset-undo')
  doc.schemaVersion = 19
  const line = node('line', 20, 40, 120, 1)
  line.strokes = [{
    id: 's1',
    paint: paint('#111827'),
    width: 4,
    align: 'center',
    cap: 'round',
    join: 'round',
    dash: '',
    visible: true,
  }]
  doc.nodes[line.id] = line
  doc.pages[0].children = [line.id]

  const editor = new Editor(doc)
  editor.select([line.id])
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  try {
    const render = () => act(async () => {
      root.render(
        <>
          <SketchOffsetPathPanel editor={editor} node={editor.state.doc.nodes[line.id]} />
          <svg><OffsetPathOriginalPreview editor={editor} zoom={1} /></svg>
        </>,
      )
    })
    await render()

    const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!
    const offsetInput = document.querySelector<HTMLInputElement>('input[aria-label="Path offset"]')!
    expect(Number(slider.min)).toBe(0)

    const enterOffset = async (value: string) => {
      await act(async () => {
        offsetInput.focus()
        const setNative = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
        setNative.call(offsetInput, value)
        offsetInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        offsetInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      await render()
    }

    // Negative offset on open path is rejected and never writes negative pathOffset to the document.
    await enterOffset('-5')
    expect(editor.state.doc.nodes[line.id].pathOffset ?? 0).toBe(0)
    expect(editor.canUndo).toBe(false)

    // Preview positive offset: live preview updates pathOffset without committing an undo step.
    await enterOffset('12')
    expect(editor.state.doc.nodes[line.id].pathOffset).toBe(12)
    expect(editor.canUndo).toBe(false)

    // OffsetPathOriginalPreview must render the original open path via `paths.stroke` (non-empty `d`).
    const previewPath = document.querySelector<SVGPathElement>('[data-testid="offset-path-original-preview"] path')
    expect(previewPath).toBeTruthy()
    expect(previewPath?.getAttribute('d')).toContain('M')

    // Cancel reverts preview completely with 0 undo history entries.
    const cancelBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Cancel')!
    await act(async () => { cancelBtn.click() })
    await render()
    expect(editor.state.doc.nodes[line.id].pathOffset ?? 0).toBe(0)
    expect(editor.canUndo).toBe(false)

    // Preview again, uncheck createCopy, then Finish -> 1 clean undo step, and Undo restores clean source with pathOffset=0.
    await enterOffset('10')
    const createCopyBox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    if (createCopyBox.checked) {
      await act(async () => { createCopyBox.click() })
      await render()
    }
    const finishBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-offset-finish"]')!
    await act(async () => { finishBtn.click() })
    await render()
    expect(editor.canUndo).toBe(true)
    const baked = editor.state.doc.nodes[line.id]
    expect(baked.pathOffset ?? 0).toBe(0)
    expect(baked.kind).toBe('vector')
    expect(baked.vectorGeometry?.fill ?? []).toHaveLength(0)
    expect((baked.vectorGeometry?.stroke ?? []).length).toBeGreaterThan(0)

    await act(async () => { editor.undo() })
    const restored = editor.state.doc.nodes[line.id]
    expect(restored.kind).toBe('line')
    expect(restored.pathOffset ?? 0).toBe(0)
    expect(editor.canUndo).toBe(false)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
})

test('Figma Simplify preserves smooth Bezier curves on ellipses and S-waves, simplifies straight contours in mixed vectors, and cleans stale metadata (#2658)', async () => {
  // 1. 100x100 Ellipse must stay curved (NOT smashed into a 4-point sharp diamond).
  const doc = blank('simplify-curves')
  doc.schemaVersion = 19
  const ellipse = node('ellipse', 0, 0, 100, 100)
  ellipse.fills = [paint('#3b82f6')]
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  const editor = new Editor(doc)
  try {
    editor.select([ellipse.id])
    const target = figmaVectorOperationTarget(editor, 'simplify')!
    expect(target).toBeTruthy()
    const simplified = previewFigmaVectorOperation(target, 2, 'round')!
    expect(simplified).toBeTruthy()
    expect(simplified.network?.edges.length).toBeGreaterThanOrEqual(3)
    expect(simplified.network?.edges.every(e => Boolean(e.c1 && e.c2))).toBe(true)
    expect(simplified.arc).toBeUndefined()
    expect(simplified.pathOffset).toBeUndefined()

    // 2. Mixed vector with BOTH a curved contour AND a straight collinear polygon contour
    // simplifies the straight contour instead of skipping it, and cleans stale curveModes.
    const mixed = node('vector', 0, 0, 200, 120)
    mixed.network = {
      fillRule: 'nonzero',
      vertices: [
        // Straight square with redundant collinear midpoints (8 vertices -> should simplify to 4).
        { id: 's0', x: 0, y: 0 },
        { id: 's1', x: 25, y: 0 },
        { id: 's2', x: 50, y: 0 },
        { id: 's3', x: 50, y: 25 },
        { id: 's4', x: 50, y: 50 },
        { id: 's5', x: 25, y: 50 },
        { id: 's6', x: 0, y: 50 },
        { id: 's7', x: 0, y: 25 },
        // Open smooth S-wave curve (3 cubic segments with midpoint anchor).
        { id: 'c0', x: 80, y: 60 },
        { id: 'c1', x: 120, y: 20 },
        { id: 'c2', x: 160, y: 100 },
        { id: 'c3', x: 200, y: 60 },
      ],
      edges: [
        { id: 'es0', from: 's0', to: 's1' },
        { id: 'es1', from: 's1', to: 's2' },
        { id: 'es2', from: 's2', to: 's3' },
        { id: 'es3', from: 's3', to: 's4' },
        { id: 'es4', from: 's4', to: 's5' },
        { id: 'es5', from: 's5', to: 's6' },
        { id: 'es6', from: 's6', to: 's7' },
        { id: 'es7', from: 's7', to: 's0' },
        { id: 'ec0', from: 'c0', to: 'c1', c1: { x: 93, y: 30 }, c2: { x: 107, y: 20 } },
        { id: 'ec1', from: 'c1', to: 'c2', c1: { x: 135, y: 20 }, c2: { x: 145, y: 100 } },
        { id: 'ec2', from: 'c2', to: 'c3', c1: { x: 173, y: 100 }, c2: { x: 187, y: 90 } },
      ],
      curveModes: {
        s1: 'mirrored',
        s2: 'mirrored',
        staleDeleted: 'asymmetric',
        c1: 'mirrored',
      },
    }
    mixed.radii = [8, 8, 8, 8]
    mixed.smoothing = 0.6
    doc.nodes[mixed.id] = mixed
    doc.pages[0].children.push(mixed.id)
    const mixedEditor = new Editor(doc)
    try {
      mixedEditor.select([mixed.id])
      const mixedTarget = figmaVectorOperationTarget(mixedEditor, 'simplify')!
      expect(applyFigmaVectorOperation(mixedEditor, mixedTarget, 1, 'round')?.status).toBe('committed')
      const after = mixedEditor.state.doc.nodes[mixed.id]
      expect(after.network).toBeTruthy()
      // Straight contour's redundant collinear vertices were removed (total edges < 11).
      expect(after.network!.edges.length).toBeLessThan(11)
      // Curved S-wave retained cubic handles (not flattened into straight segments).
      expect(after.network!.edges.some(e => Boolean(e.c1 && e.c2))).toBe(true)
      // Stale curveModes and primitive shape props were cleared.
      expect(after.network!.curveModes?.staleDeleted).toBeUndefined()
      expect(after.network!.curveModes?.s1).toBeUndefined()
      expect(after.network!.curveModes?.s2).toBeUndefined()
      expect(after.radii).toEqual([0, 0, 0, 0])
      expect(after.smoothing).toBe(0)
    } finally {
      mixedEditor.dispose()
    }
  } finally {
    editor.dispose()
  }
})
