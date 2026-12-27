import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { resetCommandSearchRecent } from './command-recent'
import type { ShortcutContext } from './shortcut-profiles'
import {
  blank,
  defaultLayout,
  defaultLayoutGrid,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Network,
  type Paint,
} from './model'
import { encodePngDataUri } from './png-rgba'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  canTrimImageTransparency,
  requestReplaceImagePicker,
  runHostBackgroundRemoval,
  subscribeReplaceImagePicker,
  trimImageTransparency,
} from './sketch-image-commands'
import { exportDesignTailwindHtml, tailwindClassesForNode } from './tailwind-handoff'
import {
  applyFigmaVectorOperation,
  deleteAndHealSelection,
  figmaVectorOperationTarget,
  joinFigmaVectorEndpoints,
  previewFigmaVectorOperation,
  replaceVectorPaths,
  smoothJoinSelection,
} from './figma-vector-menu'
import {
  LibraryTokenExportError,
  exportDocumentTokens,
  exportDocumentTokensCss,
  exportLibraryTokens,
  exportLibraryTokensCss,
} from './library-token-export'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { bindSketchWorkspaceActions } from './sketch-workspace-actions'
import { importSvg, svgTransform } from './import-svg'
import { VectorEngine, validate_document_json } from './generated/design-kernel/design_kernel'

const NOTO_FONT = new Uint8Array(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(ed => ed.dispose())
  interfacePreference.reset()
  shortcutPreference.reset()
  resetCommandSearchRecent()
  delete (globalThis as { window?: unknown }).window
  vi.restoreAllMocks()
})

const noise = (x: number, y: number): [number, number, number, number] => [
  (x * 37 + y * 13) & 255,
  (x * 19 + y * 53) & 255,
  (x * 71 + y * 29) & 255,
  255,
]

function makePng(width: number, height: number, painter = noise) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgba.set(painter(x, y), (y * width + x) * 4)
  }
  return encodePngDataUri(width, height, rgba)
}

function imagePaint(image: string, extra: Partial<Paint> = {}): Paint {
  return { ...paint('#ffffff'), kind: 'image', image, fit: 'cover', ...extra }
}

function expectTokenErrorCode(fn: () => unknown, code: string) {
  try {
    fn()
    throw new Error(`Expected LibraryTokenExportError(${code})`)
  } catch (error) {
    expect(error).toBeInstanceOf(LibraryTokenExportError)
    expect((error as LibraryTokenExportError).code).toBe(code)
  }
}

describe('#7639 sketch-image-commands.ts regressions', () => {
  test('trimImageTransparency blocks locked descendants and active auto-layout containers, and clears stretch alignSelf/justifySelf', async () => {
    const paddedUri = makePng(20, 20, (x, y) =>
      x >= 5 && x < 15 && y >= 5 && y < 15 ? [239, 68, 68, 255] : [0, 0, 0, 0],
    )
    const doc = blank('Trim Guards & Stretch')
    doc.schemaVersion = 12

    // 1. Frame containing a locked child must be rejected
    const frameWithLockedChild = node('frame', 0, 0, 100, 100)
    frameWithLockedChild.fills = [imagePaint(paddedUri)]
    const lockedChild = node('rectangle', 30, 30, 20, 20)
    lockedChild.locked = true
    frameWithLockedChild.children = [lockedChild.id]

    // 2. Frame containing a locked grandchild must also be rejected
    const frameWithLockedGrandchild = node('frame', 120, 0, 100, 100)
    frameWithLockedGrandchild.fills = [imagePaint(paddedUri)]
    const midGroup = node('group', 10, 10, 40, 40)
    const lockedGrandchild = node('rectangle', 5, 5, 10, 10)
    lockedGrandchild.locked = true
    midGroup.children = [lockedGrandchild.id]
    frameWithLockedGrandchild.children = [midGroup.id]

    // 3. Active auto-layout frame must be rejected
    const autoContainer = node('frame', 240, 0, 100, 100)
    autoContainer.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    autoContainer.fills = [imagePaint(paddedUri)]

    // 4. Child inside a grid parent with alignSelf: 'stretch' and justifySelf: 'stretch'
    const gridParent = node('frame', 0, 150, 200, 200)
    gridParent.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 0, lineGap: 0, padding: [0, 0, 0, 0] }
    const stretchedChild = node('rectangle', 0, 0, 100, 100)
    stretchedChild.fills = [imagePaint(paddedUri)]
    stretchedChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', alignSelf: 'stretch', justifySelf: 'stretch' }
    gridParent.children = [stretchedChild.id]

    doc.nodes = {
      [frameWithLockedChild.id]: frameWithLockedChild,
      [lockedChild.id]: lockedChild,
      [frameWithLockedGrandchild.id]: frameWithLockedGrandchild,
      [midGroup.id]: midGroup,
      [lockedGrandchild.id]: lockedGrandchild,
      [autoContainer.id]: autoContainer,
      [gridParent.id]: gridParent,
      [stretchedChild.id]: stretchedChild,
    }
    doc.pages[0].children = [
      frameWithLockedChild.id,
      frameWithLockedGrandchild.id,
      autoContainer.id,
      gridParent.id,
    ]

    const editor = makeEditor(doc)

    editor.select([frameWithLockedChild.id])
    expect(canTrimImageTransparency(editor)).toBe(false)
    expect(await trimImageTransparency(editor)).toEqual({ status: 'ineligible', trimmedCount: 0 })
    expect(editor.state.doc.nodes[lockedChild.id].transform).toEqual([1, 0, 0, 1, 30, 30])

    editor.select([frameWithLockedGrandchild.id])
    expect(canTrimImageTransparency(editor)).toBe(false)
    expect(await trimImageTransparency(editor)).toEqual({ status: 'ineligible', trimmedCount: 0 })

    editor.select([autoContainer.id])
    expect(canTrimImageTransparency(editor)).toBe(false)
    expect(await trimImageTransparency(editor)).toEqual({ status: 'ineligible', trimmedCount: 0 })

    editor.select([stretchedChild.id])
    expect(canTrimImageTransparency(editor)).toBe(true)
    expect(await trimImageTransparency(editor)).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const afterStretched = editor.state.doc.nodes[stretchedChild.id]
    expect(afterStretched.sizing?.width).toBe('fixed')
    expect(afterStretched.sizing?.height).toBe('fixed')
    expect(afterStretched.sizing?.alignSelf).toBeNull()
    expect(afterStretched.sizing?.justifySelf).toBeUndefined()
    expect(Object.hasOwn(afterStretched.sizing ?? {}, 'justifySelf')).toBe(false)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('analyzeImageSizeReduction honors animation keyframe scaling and applyImageSizeReduction updates inline animation URIs', async () => {
    const bigRaster = makePng(200, 200)
    const bigInline = makePng(160, 160)
    const rasterKey = 'fd-raster:22222222-3333-4444-8555-666666666666'
    const doc = blank('Animated Image Reduction')
    doc.schemaVersion = 28
    doc.designSystem = { ...emptySystem(), rasterAssets: { [rasterKey]: bigRaster } }

    // Thumbnail starts at 20x20 at rest but scales to 200x200 in an animation keyframe.
    const animatedThumb = node('rectangle', 0, 0, 20, 20)
    animatedThumb.name = 'AnimatedThumb'
    animatedThumb.fills = [imagePaint(rasterKey)]

    // Inline bitmap starts and animates at 20x20 (only translates); keyframe holds a duplicate inline URI.
    const inlineRect = node('rectangle', 50, 0, 20, 20)
    inlineRect.name = 'InlineAnim'
    inlineRect.fills = [imagePaint(bigInline)]

    doc.nodes = { [animatedThumb.id]: animatedThumb, [inlineRect.id]: inlineRect }
    doc.pages[0].children = [animatedThumb.id, inlineRect.id]
    doc.animations = [
      {
        id: 'clip-1',
        name: 'Zoom',
        pageId: doc.pages[0].id,
        durationMs: 1000,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: animatedThumb.id,
            rotationTurns: 0,
            keyframes: [
              {
                timeMs: 0,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 0, 0],
                  width: 20,
                  height: 20,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [],
                  strokes: [],
                  effects: [],
                },
              },
              {
                timeMs: 1000,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 0, 0],
                  width: 200,
                  height: 200,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [],
                  strokes: [],
                  effects: [],
                },
              },
            ],
          },
          {
            nodeId: inlineRect.id,
            rotationTurns: 0,
            keyframes: [
              {
                timeMs: 0,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 50, 0],
                  width: 20,
                  height: 20,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [imagePaint(bigInline)],
                  strokes: [],
                  effects: [],
                },
              },
              {
                timeMs: 1000,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 120, 0],
                  width: 20,
                  height: 20,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [imagePaint(bigInline)],
                  strokes: [],
                  effects: [],
                },
              },
            ],
            authoredKeyframes: [
              {
                timeMs: 1000,
                easing: { kind: 'linear' },
                value: {
                  kind: 'rectangle',
                  transform: [1, 0, 0, 1, 120, 0],
                  width: 20,
                  height: 20,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [imagePaint(bigInline)],
                  strokes: [],
                  effects: [],
                },
              },
            ],
          },
        ],
      },
    ]

    const editor = makeEditor(doc)
    const plan = await analyzeImageSizeReduction(editor.state.doc)
    // Shared fd-raster animated up to 200x200 must NOT be over-downsampled to 40x40.
    expect(plan.items.find(item => item.sourceUri === rasterKey)).toBeUndefined()
    // Inline 160x160 shown at 20x20 everywhere IS reduced to 40x40.
    const inlineItem = plan.items.find(item => item.sourceUri === bigInline)
    expect(inlineItem).toBeDefined()
    expect(inlineItem?.targetWidth).toBe(40)
    expect(inlineItem?.targetHeight).toBe(40)

    const applied = applyImageSizeReduction(
      editor,
      plan,
      editor.state.doc,
      editor.sessionGeneration,
      editor.state.version,
    )
    expect(applied).toBe(true)
    const reducedUri = inlineItem?.reducedUri
    expect(editor.state.doc.nodes[inlineRect.id].fills[0].image).toBe(reducedUri)
    const inlineTrack = editor.state.doc.animations?.[0].tracks.find(t => t.nodeId === inlineRect.id)
    expect(inlineTrack?.keyframes.every(kf => kf.value.fills[0].image === reducedUri)).toBe(true)
    expect(inlineTrack?.authoredKeyframes?.every(kf => kf.value.fills[0].image === reducedUri)).toBe(true)
  })

  test('requestReplaceImagePicker validates node existence, image fill, and instanceOrigin for explicit nodeId', () => {
    const imgUri = makePng(16, 16)
    const doc = blank('Replace Picker Validation')
    const txt = node('text', 0, 0, 100, 24)
    txt.text = 'Hello'
    const imgRect = node('rectangle', 0, 40, 40, 40)
    imgRect.fills = [imagePaint(imgUri)]

    const master = node('frame', 0, 100, 80, 80)
    const masterImg = node('rectangle', 0, 0, 40, 40)
    masterImg.fills = [imagePaint(imgUri)]
    master.children = [masterImg.id]

    doc.nodes = { [txt.id]: txt, [imgRect.id]: imgRect, [master.id]: master, [masterImg.id]: masterImg }
    doc.pages[0].children = [txt.id, imgRect.id, master.id]

    const editor = makeEditor(doc)
    editor.select([master.id])
    editor.createComponent()
    const compId = editor.state.selection[0]
    editor.insertComponent(compId)
    const instId = editor.state.selection[0]
    const instChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'rectangle',
    )
    expect(instChild).toBeDefined()

    const received: string[] = []
    const unsub = subscribeReplaceImagePicker(req => received.push(req.nodeId))
    try {
      expect(requestReplaceImagePicker(editor, txt.id)).toBe(false)
      expect(requestReplaceImagePicker(editor, instChild?.id)).toBe(false)
      expect(requestReplaceImagePicker(editor, instId)).toBe(false)
      expect(requestReplaceImagePicker(editor, 'does-not-exist-id')).toBe(false)
      expect(received).toEqual([])

      expect(requestReplaceImagePicker(editor, imgRect.id)).toBe(true)
      expect(received).toEqual([imgRect.id])
    } finally {
      unsub()
    }
  })

  test('runHostBackgroundRemoval catches bridge.status() and bridge.removeBackground() rejections cleanly', async () => {
    const imgUri = makePng(16, 16)
    const doc = blank('Host BG Removal Rejection')
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.fills = [imagePaint(imgUri)]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])

    Object.defineProperty(globalThis, 'window', {
      value: {
        coreDesktop: {
          version: 1,
          imageSegmentation: {
            status: async () => { throw new Error('IPC worker crashed') },
            removeBackground: async () => ({ status: 'ok', image: imgUri }),
            cancel: async () => ({ status: 'ok' }),
          },
        },
      },
      configurable: true,
    })

    const statusErr = await runHostBackgroundRemoval(editor, 'object')
    expect(statusErr.status).toBe('error')
    if (statusErr.status === 'error') {
      expect(statusErr.code).toBe('IMAGE_SEGMENTATION_HOST_ERROR')
      expect(statusErr.message).not.toContain('IPC worker crashed')
    }

    Object.defineProperty(globalThis, 'window', {
      value: {
        coreDesktop: {
          version: 1,
          imageSegmentation: {
            status: async () => ({ status: 'ok', available: true, modes: ['people', 'object'] }),
            removeBackground: async () => { throw new Error('GPU OOM secret path /tmp/x') },
            cancel: async () => ({ status: 'ok' }),
          },
        },
      },
      configurable: true,
    })

    const runErr = await runHostBackgroundRemoval(editor, 'people')
    expect(runErr.status).toBe('error')
    if (runErr.status === 'error') {
      expect(runErr.code).toBe('IMAGE_SEGMENTATION_HOST_ERROR')
      expect(runErr.message).not.toContain('/tmp/x')
    }
  })
})

describe('#7640 tailwind-handoff.ts regressions', () => {
  test('resolves node.styleRefs for fills, strokes, effects, and textStyle', () => {
    const doc = blank('StyleRefs Tailwind')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.styles.fillCard = { name: 'Card/Fill', kind: 'paint', value: [paint('#2563eb')] }
    system.styles.borderCard = { name: 'Card/Border', kind: 'paint', value: [], strokes: [stroke('#0f172a', 2)] }
    system.styles.shadowCard = {
      name: 'Card/Shadow',
      kind: 'effect',
      value: [{ ...effect('shadow'), x: 0, y: 4, radius: 12, spread: 0, color: '#000000', opacity: 0.2 }],
    }
    system.styles.headingText = {
      name: 'Type/Heading',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 28, weight: 700, color: '#1e293b', align: 'center' },
    }

    const card = node('frame', 0, 0, 240, 120)
    card.fills = []
    card.strokes = []
    card.effects = []
    card.styleRefs = { fills: 'fillCard', strokes: 'borderCard', effects: 'shadowCard' }

    const title = node('text', 0, 0, 200, 36)
    title.text = 'Styled Title'
    title.fills = []
    title.styleRefs = { textStyle: 'headingText' }
    card.children = [title.id]

    doc.nodes = { [card.id]: card, [title.id]: title }
    doc.pages[0].children = [card.id]

    const result = exportDesignTailwindHtml(doc)
    expect(result.classesByNode[card.id]).toContain('bg-[#2563eb]')
    expect(result.classesByNode[card.id]).toContain('border-[2px]')
    expect(result.classesByNode[card.id]).toContain('border-[#0f172a]')
    expect(result.classesByNode[card.id]).toContain('shadow-[0px_4px_12px_0px_rgba(0,0,0,0.2)]')
    expect(result.classesByNode[title.id]).toContain('text-[#1e293b]')
    expect(result.classesByNode[title.id]).toContain('font-bold')
    expect(result.classesByNode[title.id]).toContain('text-center')
    expect(result.snippet).toContain('<h1')
  })

  test('preserves multi-line text line breaks and emits accurate skew/matrix transforms without bogus scale-y', () => {
    const doc = blank('Text & Shear')
    const multiLine = node('text', 0, 0, 200, 80)
    multiLine.text = 'Line 1\nLine 2\nLine 3'
    multiLine.fontSize = 28
    multiLine.fills = [paint('#818cf8')]

    const noWrapMulti = node('text', 0, 90, 200, 80)
    noWrapMulti.text = 'A\nB'
    noWrapMulti.textStyle = { ...defaultTextStyle(), wrap: false }

    const shearX = node('rectangle', 0, 0, 100, 50)
    shearX.transform = [1, 0, 0.5, 1, 0, 0]

    const shearY = node('rectangle', 0, 0, 100, 50)
    shearY.transform = [1, 0.5, 0, 1, 0, 0]

    const combinedShear = node('rectangle', 0, 0, 100, 50)
    combinedShear.transform = [2, 0, 0.5, 1, 0, 0]

    expect(tailwindClassesForNode(multiLine, true, null, doc)).toContain('whitespace-pre-wrap')
    expect(tailwindClassesForNode(noWrapMulti, true, null, doc)).toContain('whitespace-pre')

    const shearXCls = tailwindClassesForNode(shearX, false, null, doc)
    expect(shearXCls).toContain('skew-x-[26.57deg]')
    expect(shearXCls).not.toContain('scale-y')

    const shearYCls = tailwindClassesForNode(shearY, false, null, doc)
    expect(shearYCls).toContain('skew-y-[26.57deg]')
    expect(shearYCls).not.toContain('scale-x')

    const combinedCls = tailwindClassesForNode(combinedShear, false, null, doc)
    expect(combinedCls).toContain('[transform:matrix(2,0,0.5,1,0,0)]')
    expect(combinedCls).not.toContain('scale-y')
  })

  test('deduplicates nested nodeIds, rejects invalid maxNodes fail-closed, and aligns SVG vs CSS default linear gradient angle', () => {
    const doc = blank('Roots, MaxNodes & Gradient Angle')
    const parent = node('frame', 0, 0, 200, 200)
    parent.name = 'ParentBox'
    const child = node('rectangle', 10, 10, 80, 40)
    child.name = 'ChildBox'
    parent.children = [child.id]

    const extra = Array.from({ length: 4 }, (_, i) => {
      const r = node('rectangle', i * 30, 220, 20, 20)
      r.name = `Extra-${i}`
      return r
    })

    const defaultGradPaint: Paint = {
      id: 'g1',
      kind: 'linear',
      color: '#ff0000',
      opacity: 1,
      visible: true,
      angle: undefined as unknown as number,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      fit: 'cover',
      blend: 'normal',
    }
    const gradRect = node('rectangle', 0, 260, 100, 50)
    gradRect.fills = [defaultGradPaint]
    const gradVec = node('polygon', 120, 260, 100, 50)
    gradVec.fills = [{ ...defaultGradPaint, id: 'g2' }]

    doc.nodes = {
      [parent.id]: parent,
      [child.id]: child,
      ...Object.fromEntries(extra.map(r => [r.id, r])),
      [gradRect.id]: gradRect,
      [gradVec.id]: gradVec,
    }
    doc.pages[0].children = [parent.id, ...extra.map(r => r.id), gradRect.id, gradVec.id]

    // Duplicate + nested nodeIds render ChildBox exactly once
    const deduped = exportDesignTailwindHtml(doc, { nodeIds: [parent.id, child.id, child.id] })
    expect(deduped.nodeCount).toBe(2)
    expect(deduped.snippet.match(/data-name="ChildBox"/g)).toHaveLength(1)

    // Invalid maxNodes fail closed
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -5, 2.5]) {
      expect(() => exportDesignTailwindHtml(doc, { maxNodes: bad })).toThrow(/maxNodes/i)
    }
    const capped = exportDesignTailwindHtml(doc, { maxNodes: 3 })
    expect(capped.nodeCount).toBe(3)
    expect(capped.truncated).toBe(true)

    // Default linear gradient angle matches between CSS (270deg = right-to-left) and SVG (100%,50% -> 0%,50%)
    const gradRes = exportDesignTailwindHtml(doc, { nodeIds: [gradRect.id, gradVec.id] })
    expect(gradRes.classesByNode[gradRect.id]).toContain('linear-gradient(270deg,')
    expect(gradRes.snippet).toContain('x1="100%" y1="50%" x2="0%" y2="50%"')
  })
})

describe('#7642 figma-vector-menu.ts regressions', () => {
  function setupVectorEditor(network: Network) {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Figma Vector Fixes')
    const vec = node('vector', 0, 0, 100, 100)
    vec.network = network
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]
    const editor = makeEditor(doc)
    editor.select([vec.id])
    return { editor, vec }
  }

  test('simplifyNetwork refuses to collapse a 3-vertex closed triangle into 2 antiparallel edges', () => {
    const tri: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 10, y: 0 },
        { id: 'v2', x: 5, y: 10 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
      fillRule: 'nonzero',
    }
    const { editor, vec } = setupVectorEditor(tri)
    const target = figmaVectorOperationTarget(editor, 'simplify')
    expect(target).not.toBeNull()
    if (!target) return
    expect(previewFigmaVectorOperation(target, 50, 'round')).toBeUndefined()
    const res = applyFigmaVectorOperation(editor, target, 50)
    expect(res?.status).toBe('unchanged')
    expect(editor.authoredDocument.nodes[vec.id].network?.vertices).toHaveLength(3)
    expect(editor.authoredDocument.nodes[vec.id].network?.edges).toHaveLength(3)
  })

  test('deleteAndHealSelection removes layer instead of leaving a 1-vertex 0-edge ghost vector', () => {
    const open3: Network = {
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 50, y: 0 },
        { id: 'c', x: 100, y: 0 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'c' },
      ],
      fillRule: 'nonzero',
    }
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Delete And Heal Ghost Vector')
    const vec = node('vector', 0, 0, 100, 100)
    vec.network = open3
    const keep = node('rectangle', 200, 0, 40, 40)
    doc.nodes = { [vec.id]: vec, [keep.id]: keep }
    doc.pages[0].children = [vec.id, keep.id]
    const editor = makeEditor(doc)
    editor.select([vec.id])
    editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'c'] })
    expect(deleteAndHealSelection(editor)).toBe(true)
    expect(editor.state.doc.nodes[vec.id]).toBeUndefined()
    expect(editor.state.doc.nodes[keep.id]).toBeDefined()
    expect(editor.state.editingVertices).toEqual([])
  })

  test('joinFigmaVectorEndpoints rejects welding coincident endpoints of a 2-edge open V into parallel edges', () => {
    const coincidentV: Network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 50 },
        { id: 'v2', x: 0, y: 0 },
      ],
      edges: [
        { id: 'e1', from: 'v0', to: 'v1' },
        { id: 'e2', from: 'v1', to: 'v2' },
      ],
      fillRule: 'nonzero',
    }
    const { editor, vec } = setupVectorEditor(coincidentV)
    editor.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0', 'v2'] })
    expect(joinFigmaVectorEndpoints(editor)).toBe(false)
    expect(editor.state.doc.nodes[vec.id].network?.vertices).toHaveLength(3)
    expect(editor.state.doc.nodes[vec.id].network?.edges).toHaveLength(2)
  })

  test('replaceVectorPaths enforces effective lock and instanceOrigin guards', () => {
    const splitNet: Network = {
      vertices: [
        { id: 'a', x: 0, y: 0 }, { id: 'b', x: 20, y: 0 },
        { id: 'c', x: 40, y: 0 }, { id: 'd', x: 60, y: 0 },
      ],
      edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'c', to: 'd' }],
      fillRule: 'nonzero',
    }
    const pieceA: Network = { vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 20, y: 0 }], edges: [{ id: 'e1', from: 'a', to: 'b' }], fillRule: 'nonzero' }
    const pieceB: Network = { vertices: [{ id: 'c', x: 40, y: 0 }, { id: 'd', x: 60, y: 0 }], edges: [{ id: 'e2', from: 'c', to: 'd' }], fillRule: 'nonzero' }

    const { editor, vec } = setupVectorEditor(splitNet)
    editor.change('lock vector', draft => { draft.nodes[vec.id].locked = true })
    expect(replaceVectorPaths(editor, editor.state.doc.nodes[vec.id], [pieceA, pieceB], '拆分矢量')).toBe(false)
    expect(editor.state.doc.nodes[vec.id].network?.vertices).toHaveLength(4)

    // Ancestor lock also blocks
    const group = node('group', 0, 0, 100, 100)
    group.locked = true
    const unlockedChild = node('vector', 0, 0, 60, 10)
    unlockedChild.network = splitNet
    group.children = [unlockedChild.id]
    editor.change('add locked parent', draft => {
      draft.nodes[group.id] = group
      draft.nodes[unlockedChild.id] = unlockedChild
      draft.pages[0].children.push(group.id)
    })
    expect(replaceVectorPaths(editor, editor.state.doc.nodes[unlockedChild.id], [pieceA, pieceB], '拆分矢量')).toBe(false)

    // Component instanceOrigin child also blocks
    const master = node('frame', 0, 200, 80, 80)
    const masterVec = node('vector', 0, 0, 60, 10)
    masterVec.network = splitNet
    master.children = [masterVec.id]
    editor.change('add master', draft => {
      draft.nodes[master.id] = master
      draft.nodes[masterVec.id] = masterVec
      draft.pages[0].children.push(master.id)
    })
    editor.select([master.id])
    editor.createComponent()
    const compId = editor.state.selection[0]
    editor.insertComponent(compId)
    const instId = editor.state.selection[0]
    const instChild = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === instId && n.kind === 'vector',
    )
    expect(instChild).toBeDefined()
    if (instChild) {
      expect(replaceVectorPaths(editor, instChild, [pieceA, pieceB], '拆分矢量')).toBe(false)
    }
  })

  test('Offset Path deletes justifySelf instead of writing null, and smoothJoinSelection succeeds in select mode with lingering editingVertices', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Offset & SmoothJoin')
    const grid = node('frame', 0, 0, 200, 200)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 2, gap: 8, lineGap: 8 }
    const rect = node('rectangle', 0, 0, 60, 40)
    rect.fills = [paint('#3b82f6')]
    rect.sizing = { ...defaultSizing(), alignSelf: 'stretch', justifySelf: 'stretch' }
    grid.children = [rect.id]

    const openV = node('vector', 0, 220, 100, 50)
    openV.network = {
      vertices: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 50, y: 50 },
        { id: 'c', x: 100, y: 0 },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'e2', from: 'b', to: 'c' },
      ],
      fillRule: 'nonzero',
    }

    doc.nodes = { [grid.id]: grid, [rect.id]: rect, [openV.id]: openV }
    doc.pages[0].children = [grid.id, openV.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    const offsetTarget = figmaVectorOperationTarget(editor, 'offset')
    expect(offsetTarget).not.toBeNull()
    if (!offsetTarget) return
    const preview = previewFigmaVectorOperation(offsetTarget, 10, 'round')
    expect(preview).toBeDefined()
    expect(Object.hasOwn(preview?.sizing ?? {}, 'justifySelf')).toBe(false)
    const committed = applyFigmaVectorOperation(editor, offsetTarget, 10, 'round')
    expect(committed?.status).toBe('committed')
    const serialized = JSON.stringify(editor.authoredDocument.nodes[rect.id])
    expect(serialized).not.toContain('"justifySelf":null')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    // smoothJoinSelection in select mode with lingering open-endpoint editingVertices
    editor.select([openV.id])
    editor.set({ tool: 'select', editingVertex: 'a', editingVertices: ['a', 'c'] })
    expect(smoothJoinSelection(editor)).toBe(true)
    const smoothed = editor.authoredDocument.nodes[openV.id].network
    expect(smoothed?.curveModes?.b).toBe('mirrored')
    expect(smoothed?.edges).toHaveLength(2)
  })
})

describe('#7656 library-token-export.ts regressions', () => {
  function baseTokenDoc() {
    const doc = blank('Token Validation')
    doc.schemaVersion = 42
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    return { doc, system }
  }

  test('rejects dots in variable and style names to prevent DTCG path collisions', () => {
    const { doc, system } = baseTokenDoc()
    system.variables.v1 = { name: 'spacing/1.5', kind: 'number', collection: 'c1', values: { Light: 12, Dark: 12 } }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'variable-name-invalid')
    delete system.variables.v1

    system.variables.ok = { name: 'spacing/sm', kind: 'number', collection: 'c1', values: { Light: 8, Dark: 8 } }
    system.styles.dotStyle = { name: 'Card/v1.5', kind: 'paint', value: [paint('#ffffff')] }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'style-name-invalid')
  })

  test('rejects self-referencing and multi-hop variable alias cycles in JSON and CSS exports', () => {
    const { doc, system } = baseTokenDoc()
    system.variables.self = {
      name: 'num/self',
      kind: 'number',
      collection: 'c1',
      values: { Light: { alias: 'self' }, Dark: 10 },
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'variable-alias-invalid')
    expectTokenErrorCode(() => exportLibraryTokensCss(doc, 'c1'), 'variable-alias-invalid')
    expectTokenErrorCode(() => exportDocumentTokens(doc), 'variable-alias-invalid')
    expectTokenErrorCode(() => exportDocumentTokensCss(doc), 'variable-alias-invalid')
    delete system.variables.self

    system.variables.a = {
      name: 'color/a',
      kind: 'color',
      collection: 'c1',
      values: { Light: { alias: 'b' }, Dark: '#000000' },
    }
    system.variables.b = {
      name: 'color/b',
      kind: 'color',
      collection: 'c1',
      values: { Light: { alias: 'a' }, Dark: '#ffffff' },
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'variable-alias-invalid')
    expectTokenErrorCode(() => exportLibraryTokensCss(doc, 'c1'), 'variable-alias-invalid')
  })

  test('CSS export fails closed on missing mode, NaN, broken alias, and negative timing', () => {
    const { doc, system } = baseTokenDoc()
    system.variables.missingMode = {
      name: 'space/missing',
      kind: 'number',
      collection: 'c1',
      values: { Light: 8 },
    }
    expectTokenErrorCode(() => exportLibraryTokensCss(doc, 'c1'), 'variable-mode-missing')
    delete system.variables.missingMode

    system.variables.nanVal = {
      name: 'space/nan',
      kind: 'number',
      collection: 'c1',
      values: { Light: Number.NaN, Dark: 8 },
    }
    expectTokenErrorCode(() => exportLibraryTokensCss(doc, 'c1'), 'variable-value-invalid')
    delete system.variables.nanVal

    system.variables.broken = {
      name: 'col/broken',
      kind: 'color',
      collection: 'c1',
      values: { Light: { alias: 'nonexistent' }, Dark: '#000000' },
    }
    expectTokenErrorCode(() => exportLibraryTokensCss(doc, 'c1'), 'variable-alias-missing')
    delete system.variables.broken

    system.variables.negDur = {
      name: 'dur/neg',
      kind: 'timing',
      collection: 'c1',
      values: { Light: -100, Dark: 200 },
    }
    expectTokenErrorCode(() => exportLibraryTokensCss(doc, 'c1'), 'variable-value-invalid')
    expectTokenErrorCode(() => exportDocumentTokensCss(doc), 'variable-value-invalid')
  })

  test('rejects slashes in external alias collection names, prevents hidden variable leakage in style bindings, and emits valid schemaVersion 2 collection references', () => {
    const { doc, system } = baseTokenDoc()
    system.collections.extSlash = { name: 'Brand/Core', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.extSlash = 'Light'
    system.variables.extAccent = {
      name: 'accent',
      kind: 'color',
      collection: 'extSlash',
      values: { Light: '#2563eb' },
    }
    system.variables.refSlash = {
      name: 'ui/accent',
      kind: 'color',
      collection: 'c1',
      values: { Light: { alias: 'extAccent' }, Dark: '#2563eb' },
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'variable-alias-invalid')
    delete system.variables.refSlash
    delete system.variables.extAccent
    delete system.collections.extSlash

    // Hidden same-collection variable must not leak or be marked external: true
    system.collections.c2 = { name: 'Secondary', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c2 = 'Light'
    system.variables.vVisible = {
      name: 'accent',
      kind: 'color',
      collection: 'c1',
      values: { Light: '#112233', Dark: '#445566' },
    }
    system.variables.vDupName = {
      name: 'accent',
      kind: 'color',
      collection: 'c2',
      values: { Light: '#aa0000' },
    }
    system.variables.vHidden = {
      name: 'secret/token',
      kind: 'color',
      collection: 'c1',
      hiddenFromPublishing: true,
      values: { Light: '#ff00ff', Dark: '#ff00ff' },
    }
    system.styles.card = {
      name: 'Card',
      kind: 'paint',
      value: [paint('#112233'), paint('#ff00ff')],
      bindings: { 'fills.0.color': 'vVisible', 'fills.1.color': 'vHidden' },
    }

    const single = JSON.parse(exportLibraryTokens(doc, 'c1').json) as Record<string, any>
    const singleBindings = single.styles.paint.Card.$extensions['com.futureox.variableBindings']
    expect(singleBindings['fills.0.color']).toBeDefined()
    expect(singleBindings['fills.1.color']).toBeUndefined()
    expect(JSON.stringify(single)).not.toContain('secret/token')

    // SchemaVersion 2 references resolve inside root.collections[index].variables
    const full = JSON.parse(exportDocumentTokens(doc).json) as Record<string, any>
    expect(Object.hasOwn(full, 'variables')).toBe(false)
    const fullBindings = full.styles.paint.Card.$extensions['com.futureox.variableBindings']
    expect(fullBindings['fills.1.color']).toBeUndefined()
    const refLight: string = fullBindings['fills.0.color'].references.Light
    expect(refLight).toMatch(/^\{collections\.\d+\.variables\.Light\.accent\}$/)
    const segments = refLight.slice(1, -1).split('.')
    let cursor: any = full
    for (const seg of segments) cursor = cursor[seg]
    expect(cursor.$type).toBe('color')
    expect(cursor.$extensions['com.figma.variableId']).toBe('vVisible')

    // With includeHidden: true, hidden variable is exported and bound with real references (not external: true)
    const withHidden = JSON.parse(exportDocumentTokens(doc, { includeHidden: true }).json) as Record<string, any>
    const hiddenBinding = withHidden.styles.paint.Card.$extensions['com.futureox.variableBindings']['fills.1.color']
    expect(hiddenBinding.external).toBeUndefined()
    expect(hiddenBinding.references.Light).toMatch(/^\{collections\.\d+\.variables\.Light\.secret\.token\}$/)
  })

  test('encodeEffect and encodeGrid validate opacity and non-negative dimensions fail-closed', () => {
    const { doc, system } = baseTokenDoc()
    system.variables.ok = { name: 'ok', kind: 'number', collection: 'c1', values: { Light: 1, Dark: 1 } }

    system.styles.badEffectOpacity = {
      name: 'FX/BadOpacity',
      kind: 'effect',
      value: [{ ...effect('shadow'), opacity: 5 }],
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'style-value-invalid')
    delete system.styles.badEffectOpacity

    system.styles.badEffectRadius = {
      name: 'FX/BadRadius',
      kind: 'effect',
      value: [{ ...effect('shadow'), radius: -20 }],
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'style-value-invalid')
    delete system.styles.badEffectRadius

    system.styles.badGridOpacity = {
      name: 'Grid/BadOpacity',
      kind: 'grid',
      value: [{ ...defaultLayoutGrid(), opacity: -2 }],
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'style-value-invalid')
    delete system.styles.badGridOpacity

    system.styles.badGridGutter = {
      name: 'Grid/BadGutter',
      kind: 'grid',
      value: [{ ...defaultLayoutGrid(), gutter: -10 }],
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'style-value-invalid')
    delete system.styles.badGridGutter

    system.styles.badGridSection = {
      name: 'Grid/BadSection',
      kind: 'grid',
      value: [{ ...defaultLayoutGrid(), sectionSize: -5 }],
    }
    expectTokenErrorCode(() => exportLibraryTokens(doc, 'c1'), 'style-value-invalid')
  })
})

describe('#7660 command-search.ts regressions', () => {
  const figmaCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const sketchCtx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

  test('blocks writes on external read-only library pages in commandSearchEntries and runCommandSearch', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Protected Library Page')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    const libPageId = 'lib-page-1'
    const libCompA = node('frame', 0, 0, 80, 40)
    libCompA.component = { variants: {}, properties: {} }
    const libCompB = node('frame', 100, 0, 80, 40)
    libCompB.component = { variants: {}, properties: {} }
    const libRect = node('rectangle', 0, 60, 60, 40)
    libRect.fills = [paint('#ffffff')]
    system.libraries['lib-ext-1'] = {
      name: 'External Library',
      version: 1,
      digest: 'd1',
      componentIds: [libCompA.id, libCompB.id],
      nodeMap: {},
      pageId: libPageId,
    }
    doc.pages.push({ id: libPageId, name: 'External Library', background: '#ffffff', children: [libCompA.id, libCompB.id, libRect.id] })
    doc.nodes[libCompA.id] = libCompA
    doc.nodes[libCompB.id] = libCompB
    doc.nodes[libRect.id] = libRect

    const editor = makeEditor(doc)
    editor.switchPage(libPageId)
    editor.select([libRect.id])

    const entries = commandSearchEntries(editor, figmaCtx, 'en')
    const dropShadow = entries.find(e => e.id === 'effect-add-drop-shadow')
    const addFill = entries.find(e => e.id === 'style-add-fill')
    expect(dropShadow?.disabled).toBe(true)
    expect(addFill?.disabled).toBe(true)

    // Even a stale enabled entry must be refused by runCommandSearch
    if (dropShadow) {
      await runCommandSearch(editor, { ...dropShadow, disabled: false, reason: undefined }, figmaCtx)
    }
    expect(editor.state.doc.nodes[libRect.id].effects).toHaveLength(0)

    // Navigation & read-only copy remain available
    expect(entries.find(e => e.id === `go-to-page-${doc.pages[0].id}`)?.disabled).toBe(false)
    expect(entries.find(e => e.id === 'copy')?.disabled).toBe(false)

    // combine-as-variants is also disabled on protected library page
    editor.select([libCompA.id, libCompB.id])
    const combine = commandSearchEntries(editor, figmaCtx, 'en').find(e => e.id === 'combine-as-variants')
    expect(combine?.disabled).toBe(true)
  })

  test('disables all 7 write sketch-action items in read-only mode while preserving read-only workspace actions', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('ReadOnly Sketch Actions')
    const editor = makeEditor(doc)
    editor.setMutationRestriction('Read-only', 'file-readonly')

    const dispatched: string[] = []
    const unbind = bindSketchWorkspaceActions(editor, action => dispatched.push(action))
    try {
      const entries = commandSearchEntries(editor, sketchCtx, 'en')
      const writeIds = [
        'sketch-replace-graphic-template',
        'sketch-insert-text-style',
        'sketch-insert-layer-style',
        'sketch-insert-frame-template',
        'sketch-insert-graphic-template',
        'sketch-add-library',
        'sketch-document-settings',
      ]
      for (const id of writeIds) {
        const row = entries.find(e => e.id === id)
        expect(row, id).toBeDefined()
        expect(row?.disabled, id).toBe(true)
        if (row) {
          await runCommandSearch(editor, { ...row, disabled: false, reason: undefined }, sketchCtx)
        }
      }
      expect(dispatched).toEqual([])

      // Read-only navigation/view actions stay enabled
      for (const roId of ['sketch-show-canvas', 'sketch-show-assets', 'sketch-manage-libraries']) {
        const row = entries.find(e => e.id === roId)
        expect(row?.disabled, roId).toBe(false)
      }
    } finally {
      unbind()
    }
  })

  test('isolates Sketch templates, empty-selection style insertion, and geometry-divide from Figma, and preserves same-named assets', () => {
    // Global preference is Sketch, but caller requests Figma entries via context.uiMode = 'figma'
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Layout Isolation & Dedup')
    doc.schemaVersion = 32
    const system = (doc.designSystem = emptySystem())
    system.collections.c = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c = 'Light'
    system.styles.sPaint = { name: 'Primary', kind: 'paint', value: [paint('#2563eb')] }
    system.styles.sText = { name: 'Primary', kind: 'text', value: { ...defaultTextStyle(), fontSize: 18 } }
    system.variables.vPrimary = { name: 'Primary', kind: 'color', collection: 'c', values: { Light: '#2563eb' } }

    const tpl = node('frame', 0, 0, 120, 80)
    tpl.name = 'Primary'
    tpl.sketchTemplate = true
    doc.nodes[tpl.id] = tpl
    doc.pages[0].children = [tpl.id]

    const editor = makeEditor(doc)
    editor.clearSelection()

    const figmaEntries = commandSearchEntries(editor, figmaCtx, 'en')
    // No Sketch templates leak into Figma
    expect(figmaEntries.some(e => e.id.startsWith('place-template-'))).toBe(false)
    // No geometry-divide leaks into Figma
    expect(figmaEntries.some(e => e.id === 'geometry-divide')).toBe(false)
    // Empty-selection style row is disabled in Figma (no Sketch "Insert shared style" leak)
    const figmaStyle = figmaEntries.find(e => e.id === 'apply-style-sPaint')
    expect(figmaStyle?.disabled).toBe(true)
    // Same-named paint style, text style, and variable ALL survive deduplication
    const figmaPrimaryIds = figmaEntries.filter(e => e.label === 'Primary').map(e => e.id)
    expect(figmaPrimaryIds).toEqual(expect.arrayContaining(['apply-style-sPaint', 'apply-style-sText', 'bind-variable-vPrimary']))

    const sketchEntries = commandSearchEntries(editor, sketchCtx, 'en')
    expect(sketchEntries.some(e => e.id === 'geometry-divide')).toBe(true)
    expect(sketchEntries.some(e => e.id === `place-template-${tpl.id}`)).toBe(true)
    expect(sketchEntries.find(e => e.id === 'apply-style-sPaint')?.disabled).toBe(false)
    const sketchPrimaryIds = sketchEntries.filter(e => e.label === 'Primary').map(e => e.id)
    expect(sketchPrimaryIds).toEqual(
      expect.arrayContaining(['apply-style-sPaint', 'apply-style-sText', 'bind-variable-vPrimary', `place-template-${tpl.id}`]),
    )
  })
})

describe('#7675 import-svg-core.ts regressions', () => {
  test('allows objectBoundingBox mask/clip on paint-order and pattern-wrapped rect/text while still rejecting true groups', () => {
    const paintOrderRectMask = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
      <defs>
        <mask id="obb" maskContentUnits="objectBoundingBox"><rect x="0" y="0" width="1" height="1" fill="#ffffff"/></mask>
      </defs>
      <rect x="10" y="10" width="80" height="50" fill="#ff0000" stroke="#0000ff" stroke-width="4" paint-order="stroke fill" mask="url(#obb)"/>
    </svg>`
    const res1 = importSvg(paintOrderRectMask)
    expect(() => validate_document_json(JSON.stringify(res1.document))).not.toThrow()

    const patternRectMask = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">
      <defs>
        <pattern id="pat" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="5" height="5" fill="#00aa00"/></pattern>
        <mask id="obb" maskContentUnits="objectBoundingBox"><rect x="0" y="0" width="1" height="1" fill="#ffffff"/></mask>
      </defs>
      <rect x="10" y="10" width="60" height="40" fill="url(#pat)" mask="url(#obb)"/>
    </svg>`
    const res2 = importSvg(patternRectMask)
    expect(() => validate_document_json(JSON.stringify(res2.document))).not.toThrow()

    const paintOrderTextClip = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80">
      <defs>
        <clipPath id="obbClip" clipPathUnits="objectBoundingBox"><rect x="0" y="0" width="1" height="1"/></clipPath>
      </defs>
      <text x="10" y="40" font-size="20" fill="#111111" stroke="#ff0000" stroke-width="2" paint-order="stroke fill" clip-path="url(#obbClip)">Hello</text>
    </svg>`
    const res3 = importSvg(paintOrderTextClip)
    expect(() => validate_document_json(JSON.stringify(res3.document))).not.toThrow()

    // Genuine <g> with objectBoundingBox mask must still fail closed
    const groupObbMask = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
      <defs><mask id="obb" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="#fff"/></mask></defs>
      <g mask="url(#obb)"><rect width="40" height="40" fill="#f00"/></g>
    </svg>`
    expect(() => importSvg(groupObbMask)).toThrow(/objectBoundingBox/)
  })

  test('preserves elliptical rounded corners on rect rx!=ry under non-uniform non-scaling-stroke', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150">
      <rect x="10" y="10" width="100" height="60" rx="20" ry="10" transform="scale(2,1)" fill="#3b82f6" stroke="#111827" stroke-width="4" vector-effect="non-scaling-stroke"/>
    </svg>`
    const imported = importSvg(svg)
    expect(() => validate_document_json(JSON.stringify(imported.document))).not.toThrow()
    const nodes = Object.values(imported.document.nodes)
    const fillNode = nodes.find(n => n.name.endsWith('/ fill'))
    const strokeNode = nodes.find(n => n.name.endsWith('/ stroke'))
    expect(fillNode?.network?.edges.some(e => Boolean(e.c1 || e.c2))).toBe(true)
    const strokeHasCubics = strokeNode?.vectorGeometry?.stroke?.some(
      cmd => typeof cmd === 'object' && 'cubic' in cmd,
    )
    expect(strokeHasCubics).toBe(true)
  })

  test('fails closed on skewX(90), skewY(90), and oversized pattern tiles exceeding Rust ±1e7 bounds', () => {
    expect(() => svgTransform('skewX(90)')).toThrow()
    expect(() => svgTransform('skewY(90)')).toThrow()
    expect(() => importSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="40" height="40" transform="skewX(90)" fill="#f00"/></svg>',
    )).toThrow()
    expect(() => importSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
        <defs><pattern id="big" width="20000000" height="10" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="#0f0"/></pattern></defs>
        <rect width="80" height="80" fill="url(#big)"/>
      </svg>`,
    )).toThrow()
  })

  test('stripSafeSvgDoctype allows <!ENTITY mentions inside XML comments and text while blocking real DTD entity declarations', () => {
    const commentSvg = `<!-- Note: do not use <!ENTITY in untrusted XML -->
      <svg xmlns="http://www.w3.org/2000/svg" width="100" height="60">
        <!-- Another comment with <!DOCTYPE svg [ <!ENTITY x "y"> ]> -->
        <rect x="0" y="0" width="50" height="30" fill="#2563eb"/>
        <text x="5" y="20" font-size="12">Avoid &lt;!ENTITY in XML</text>
      </svg>`
    const imported = importSvg(commentSvg)
    expect(() => validate_document_json(JSON.stringify(imported.document))).not.toThrow()

    const xxeSvg = `<?xml version="1.0"?>
      <!DOCTYPE svg [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
      <svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text>&xxe;</text></svg>`
    expect(() => importSvg(xxeSvg)).toThrow()

    const bareEntity = `<!ENTITY foo "bar"><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>`
    expect(() => importSvg(bareEntity)).toThrow()
  })

  test('textPath startOffset="50%" + text-anchor="middle" renders glyphs centered at path midpoint in Rust WASM and bounds huge offsets', () => {
    const tpSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="80">
      <defs><path id="line" d="M10 45 H210"/></defs>
      <text font-size="16" fill="#ff0000" text-anchor="middle">
        <textPath href="#line" startOffset="50%">HI</textPath>
      </text>
    </svg>`
    const imported = importSvg(tpSvg)
    const doc = validateDocument(imported.document)
    const textNode = Object.values(doc.nodes).find(n => n.kind === 'text')
    expect(textNode?.textStyle?.align).toBe('center')
    expect(textNode?.textPath?.offset).toBeCloseTo(0, 6)
    expect(textNode?.width).toBeCloseTo(200, 6)

    // Verify rendered red pixels sit centered around x = 110 (midpoint of M10..210)
    const engine = new VectorEngine()
    try {
      engine.load_font(NOTO_FONT)
      engine.load_document(JSON.stringify(doc))
      const rgba = engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id,
        width: 220,
        height: 80,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        grid: false,
        rasterProfile: 'analytic',
      }))
      let minX = 220
      let maxX = -1
      for (let y = 0; y < 80; y++) {
        for (let x = 0; x < 220; x++) {
          const idx = (y * 220 + x) * 4
          if (rgba[idx + 3] > 64 && rgba[idx] > 180) {
            minX = Math.min(minX, x)
            maxX = Math.max(maxX, x)
          }
        }
      }
      expect(maxX).toBeGreaterThan(minX)
      const centerX = (minX + maxX) / 2
      expect(centerX).toBeGreaterThan(95)
      expect(centerX).toBeLessThan(125)
    } finally {
      engine.free()
    }

    // Extreme startOffset beyond Rust ±1e7 fails closed cleanly
    const hugeOffsetSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80">
      <defs><path id="line" d="M0 40 H200"/></defs>
      <text font-size="14" fill="#000"><textPath href="#line" startOffset="20000000">HI</textPath></text>
    </svg>`
    expect(() => importSvg(hugeOffsetSvg)).toThrow()
  })
})
