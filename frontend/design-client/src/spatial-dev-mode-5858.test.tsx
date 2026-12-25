// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { generateDevCode } from './dev-codegen'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { pageId: string }) => <div data-testid="kernel-surface" data-page-id={props.pageId} />,
}))
vi.mock('./history-pixel-diff', () => ({ renderHistoryPixelDiff: vi.fn() }))
import { DocumentHistoryDialog } from './DocumentHistoryDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function spatialDocument() {
  const doc = blank('Spatial Dev Mode')
  doc.schemaVersion = 43
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Spatial Card'
  frame.fills = [paint('#818cf8', 'solid')]
  frame.spatial = {
    perspective: { distance: 720, visible: true, origin: [0.2, 0.8] },
    preserve3d: true,
    pose: {
      rotateX: 15,
      rotateY: -25,
      rotateZ: 5,
      depth: 40,
      origin: [0.2, 0.8],
      backfaceVisible: false,
      visible: true,
    },
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  return { doc, frame }
}

describe('#5858 Dev Mode spatial transform inspection and codegen', () => {
  test('DevInspector shows 3D transform parameters and exposes Compare changes', async () => {
    const { doc, frame } = spatialDocument()
    editor = new Editor(doc)
    editor.select([frame.id])
    const onCompareChanges = vi.fn()
    await act(async () => {
      root!.render(
        <DevInspector editor={editor!} document={editor!.state.doc} page={doc.pages[0].id}
          selection={[frame.id]} locale="en" onCompareChanges={onCompareChanges} />,
      )
    })
    const group = host!.querySelector<HTMLElement>('[data-testid="dev-property-group-spatial"]')
    expect(group).not.toBeNull()
    expect(group!.textContent).toContain('3D Transform')
    const section = group!.closest('section')!
    const text = section.textContent ?? ''
    expect(text).toContain('Rotation X')
    expect(text).toContain('15°')
    expect(text).toContain('-25°')
    expect(text).toContain('5°')
    expect(text).toContain('Depth')
    expect(text).toContain('40')
    expect(text).toContain('Origin')
    expect(text).toContain('20% / 80%')
    expect(text).toContain('Backface')
    expect(text).toContain('Hidden')
    expect(text).toContain('Perspective')
    expect(text).toContain('720')
    expect(text).toContain('Vanishing point')
    expect(text).toContain('Preserve 3D')
    const compare = host!.querySelector<HTMLButtonElement>('[data-testid="dev-compare-changes"]')
    expect(compare).not.toBeNull()
    expect(compare!.textContent).toContain('Compare changes')
    await act(async () => compare!.click())
    expect(onCompareChanges).toHaveBeenCalledTimes(1)
  })

  test('Tailwind, SwiftUI and Compose codegen preserve 3D pose, perspective and preserve-3d', () => {
    const { doc, frame } = spatialDocument()
    const options = { pageId: doc.pages[0].id, nodeIds: [frame.id] }
    const tailwind = generateDevCode(doc, { ...options, platform: 'tailwind', unit: 'px' })
    expect(tailwind).toContain('perspective-[720px]')
    expect(tailwind).toContain('[perspective-origin:20%_80%]')
    expect(tailwind).toContain('[transform-style:preserve-3d]')
    expect(tailwind).toContain('translate-z-[40px]')
    expect(tailwind).toContain('rotate-x-[15deg]')
    expect(tailwind).toContain('rotate-y-[-25deg]')
    expect(tailwind).toContain('rotate-z-[5deg]')
    expect(tailwind).toContain('[transform-origin:20%_80%]')
    expect(tailwind).toContain('backface-hidden')

    const swift = generateDevCode(doc, { ...options, platform: 'swiftui', unit: 'pt' })
    expect(swift).toContain('preserve3d')
    expect(swift).toContain('.rotation3DEffect(.degrees(15), axis: (x: 1, y: 0, z: 0), anchor: UnitPoint(x: 0.2, y: 0.8), perspective: 0.278)')
    expect(swift).toContain('.rotation3DEffect(.degrees(-25), axis: (x: 0, y: 1, z: 0), anchor: UnitPoint(x: 0.2, y: 0.8), perspective: 0.278)')
    expect(swift).toContain('.rotation3DEffect(.degrees(5), axis: (x: 0, y: 0, z: 1), anchor: UnitPoint(x: 0.2, y: 0.8), perspective: 0.278)')
    expect(swift).toContain('.offset(z: 40)')
    expect(swift).toContain('backface hidden')
    expect(swift).toContain('perspective origin: 20% 80%')

    const compose = generateDevCode(doc, { ...options, platform: 'compose', unit: 'dp' })
    expect(compose).toContain('preserve3d')
    expect(compose).toContain('.graphicsLayer {')
    expect(compose).toContain('rotationX = 15f')
    expect(compose).toContain('rotationY = -25f')
    expect(compose).toContain('rotationZ = 5f')
    expect(compose).toContain('translationZ = 40f')
    expect(compose).toContain('transformOrigin = TransformOrigin(0.2f, 0.8f)')
    expect(compose).toContain('cameraDistance = 720f')
    expect(compose).toContain('backface hidden')
    expect(compose).toContain('perspective origin: 20% 80%')
  })

  test('DocumentHistoryDialog initialCompare auto-opens the latest two saved revisions', async () => {
    const before = blank('Spatial Dev Mode')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.name = 'Before'
    before.nodes[rect.id] = rect
    before.pages[0].children = [rect.id]
    const after = structuredClone(before)
    after.nodes[rect.id].name = 'After'
    const api = {
      route: 'local',
      list: vi.fn(async () => ({ entries: [{ revision: 2, createdAt: 2000 }, { revision: 1, createdAt: 1000 }], hasMore: false })),
      load: vi.fn(async (_id: string, revision: number) => ({ document: revision === 2 ? after : before, revision })),
      restore: vi.fn(async () => null),
    }
    historyMock.api = api
    await act(async () => {
      root!.render(
        <DocumentHistoryDialog documentId={before.id} documentName={before.name} unsaved={false}
          initialCompare onLocalAdopt={() => true} onClose={() => {}} />,
      )
    })
    await vi.waitFor(() => expect(host!.textContent).toContain('Version 1 → 2'))
    expect(api.load).toHaveBeenCalledWith(before.id, 1)
    expect(api.load).toHaveBeenCalledWith(before.id, 2)
  })
})
