// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, effect, node, paint, stroke, type Paint } from './model'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { resolveShortcut, shortcutLabel } from './shortcut-profiles'
import { canvasContextItems } from './canvas-menu-model'
import { commandSearchEntries } from './command-search'
import {
  copyProperties,
  pasteSelectiveProperties,
  PROPERTY_PREFIX,
  readProperties,
} from './property-clipboard'
import { captureLayerStyle } from './sketch-layer-style'
import { sketchSelectivePasteCommandIds } from './sketch-selective-paste'
import {
  dataUriByteLength,
  decodeEmbeddedRasterRgba,
  downsampleRgba,
  encodePngDataUri,
  trimRgbaTransparency,
} from './png-rgba'
import {
  analyzeImageSizeReduction,
  applyImageSizeReduction,
  canReduceFileSize,
  canTrimImageTransparency,
  replaceImageLayerSource,
  replaceImageWithFill,
  runHostBackgroundRemoval,
  trimImageTransparency,
} from './sketch-image-commands'
import { SketchImageDialogs } from './SketchImageDialogs'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { setSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'

let mounted: { host: HTMLDivElement; root: Root } | null = null

function mount(element: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  }
  if (!predicate()) throw new Error('Timed out waiting for UI condition')
}

function makePngDataUri(
  width: number,
  height: number,
  painter: (x: number, y: number) => [number, number, number, number],
): string {
  const pixels = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = painter(x, y)
      const off = (y * width + x) * 4
      pixels[off] = r
      pixels[off + 1] = g
      pixels[off + 2] = b
      pixels[off + 3] = a
    }
  }
  return encodePngDataUri(width, height, pixels)
}

function imagePaint(uri: string, fit: NonNullable<Paint['fit']> = 'cover'): Paint {
  return { ...paint('#ffffff'), kind: 'image', image: uri, fit }
}

function makeRichSourceDoc() {
  const doc = blank('Selective Paste')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const src = node('frame', 42, 68, 180, 96)
  src.name = 'Source Card'
  src.fills = [paint('#ff3300')]
  src.strokes = [stroke('#112233', 3)]
  src.strokeWeights = [1, 2, 3, 4]
  src.effects = [
    effect('shadow'),
    effect('inner-shadow'),
    effect('blur'),
  ]
  src.sketchFade = { enabled: true, radial: false, from: [0, 0.5], to: [1, 0.5], ellipse: 1, stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }] }
  src.radii = [12, 16, 20, 24]
  src.cornerStyle = 'angled'
  src.smoothing = 0.4
  src.layout = {
    ...defaultLayout(),
    mode: 'horizontal',
    gap: 12,
    padding: [8, 12, 8, 12],
    align: 'center',
    justify: 'space-between',
    wrap: true,
  }
  src.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed' }
  src.constraints = { horizontal: 'stretch', vertical: 'center' }
  setSketchNodeBinding(doc, src, 'sketchInferredGroupLayout', 'horizontal')

  const dst = node('frame', 300, 400, 100, 50)
  dst.name = 'Target Card'
  dst.fills = [paint('#00aa55')]
  dst.strokes = [stroke('#445566', 1)]
  dst.effects = [
    { ...effect('shadow'), color: '#111111' },
    { ...effect('inner-shadow'), color: '#222222' },
    { ...effect('blur'), radius: 4 },
  ]
  dst.radii = [2, 2, 2, 2]
  dst.smoothing = 0

  const navDest = node('frame', 600, 0, 200, 200)
  navDest.name = 'Screen B'
  const tempDest = node('frame', 900, 0, 200, 200)
  tempDest.name = 'Screen C'

  doc.nodes[src.id] = src
  doc.nodes[dst.id] = dst
  doc.nodes[navDest.id] = navDest
  doc.nodes[tempDest.id] = tempDest
  doc.pages[0].children = [src.id, dst.id, navDest.id, tempDest.id]
  doc.prototype = {
    interactions: {
      [src.id]: [
        {
          trigger: 'click',
          actions: [{ kind: 'navigate', target: navDest.id }],
        },
        {
          trigger: 'hover',
          actions: [{ kind: 'navigate', target: tempDest.id }],
        },
      ],
    },
  }
  return { doc, src, dst, navDest, tempDest }
}

function mockWebClipboard() {
  let storedText = ''
  const clipboard = {
    writeText: vi.fn(async (text: string) => { storedText = text }),
    readText: vi.fn(async () => storedText),
  }
  const origDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
  return {
    clipboard,
    getText: () => storedText,
    setText: (text: string) => { storedText = text },
    restore: () => {
      if (origDescriptor) Object.defineProperty(navigator, 'clipboard', origDescriptor)
      else delete (navigator as unknown as { clipboard?: unknown }).clipboard
    },
  }
}

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
})

describe('#2241 — Sketch 2026.4.1 Selective Paste (14 Ops), ⌥⌘V / ⌃⌥⌘V Corners, ⇧⌘R, Duplicate Without Interactions', () => {
  it('matches official Sketch 2026.4.2 ⌥⌘V (Paste Style includes corners) and ⌃⌥⌘V (without corners), honoring style Include Corners', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const clip = mockWebClipboard()
    const { doc, src, dst } = makeRichSourceDoc()
    const editor = new Editor(doc)
    try {
      const ctx = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
      const ke = (code: string, extra: Partial<KeyboardEventInit> = {}) =>
        new KeyboardEvent('keydown', { key: code.slice(-1).toLowerCase(), code, metaKey: true, ...extra })
      expect(resolveShortcut(ke('KeyV', { altKey: true }), ctx)?.command).toBe('paste-properties')
      expect(resolveShortcut(ke('KeyV', { ctrlKey: true, altKey: true }), ctx)?.command).toBe('paste-properties-no-corners')
      expect(resolveShortcut(ke('KeyV', { altKey: true, shiftKey: true }), ctx)?.command).toBe('paste-as-rich-text')
      expect(resolveShortcut(ke('KeyR', { shiftKey: true }), ctx)?.command).toBe('paste-to-replace')
      expect(shortcutLabel('paste-properties-no-corners', ctx)).toBe('⌃⌥⌘V')

      // Plain layer without a linked style: ⌥⌘V copies corners, ⌃⌥⌘V strips them.
      editor.select([src.id])
      await dispatchEditorCommand(editor, 'copy-properties')
      expect(clip.getText().startsWith(PROPERTY_PREFIX)).toBe(true)

      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-properties')
      let after = editor.state.doc.nodes[dst.id]
      expect(after.fills[0].color).toBe('#ff3300')
      expect(after.radii).toEqual([12, 16, 20, 24])
      expect(after.cornerStyle).toBe('angled')
      expect(editor.state.message).toBe('粘贴样式')

      editor.undo()
      await dispatchEditorCommand(editor, 'paste-properties-no-corners')
      after = editor.state.doc.nodes[dst.id]
      expect(after.fills[0].color).toBe('#ff3300')
      expect(after.radii).toEqual([2, 2, 2, 2])
      expect(after.cornerStyle).toBeUndefined()
      expect(editor.state.message).toBe('粘贴样式而不保留角')

      // Link source to a Layer Style with sketchCorners.enabled = true: ⌥⌘V honors Include Corners
      editor.undo()
      editor.change('Link style', draft => {
        const s = captureLayerStyle(draft.nodes[src.id], 'Rounded Card')
        s.sketchCorners!.enabled = true
        draft.designSystem!.styles['style-corners'] = s
        draft.nodes[src.id].styleRefs = { fills: 'style-corners' }
      })
      editor.select([src.id])
      await dispatchEditorCommand(editor, 'copy-properties')
      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-properties')
      after = editor.state.doc.nodes[dst.id]
      expect(after.radii).toEqual([12, 16, 20, 24])
      expect(after.cornerStyle).toBe('angled')

      // ⌃⌥⌘V keeps destination corners even when the linked style includes corners.
      editor.undo()
      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-properties-no-corners')
      after = editor.state.doc.nodes[dst.id]
      expect(after.fills[0].color).toBe('#ff3300')
      expect(after.radii).toEqual([2, 2, 2, 2])
      expect(after.cornerStyle).toBeUndefined()
      expect(editor.state.message).toBe('粘贴样式而不保留角')

      // A linked style with Include Corners off skips corners for ⌥⌘V too.
      editor.undo()
      editor.change('Disable Include Corners', draft => {
        draft.designSystem!.styles['style-corners'].sketchCorners!.enabled = false
      })
      editor.select([src.id])
      await dispatchEditorCommand(editor, 'copy-properties')
      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-properties')
      after = editor.state.doc.nodes[dst.id]
      expect(after.fills[0].color).toBe('#ff3300')
      expect(after.radii).toEqual([2, 2, 2, 2])
      expect(after.cornerStyle).toBeUndefined()
    } finally {
      clip.restore()
      editor.dispose()
    }
  })

  it('executes all 14 Sketch 2026 selective paste operations atomically from both Copy Properties and Copy', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const clip = mockWebClipboard()
    const { doc, src, dst, navDest, tempDest } = makeRichSourceDoc()
    const editor = new Editor(doc)
    try {
      editor.select([src.id])
      await dispatchEditorCommand(editor, 'copy-properties')
      editor.select([dst.id])

      await dispatchEditorCommand(editor, 'paste-fills')
      expect(editor.state.doc.nodes[dst.id].fills.map(f => f.color)).toEqual(['#00aa55', '#ff3300'])
      expect(editor.state.doc.nodes[dst.id].fills[0].id).not.toBe(editor.state.doc.nodes[dst.id].fills[1].id)
      editor.undo()
      expect(editor.state.doc.nodes[dst.id].fills).toHaveLength(1)

      await dispatchEditorCommand(editor, 'paste-replace-fills')
      expect(editor.state.doc.nodes[dst.id].fills.map(f => f.color)).toEqual(['#ff3300'])
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-borders')
      expect(editor.state.doc.nodes[dst.id].strokes).toHaveLength(2)
      editor.undo()
      await dispatchEditorCommand(editor, 'paste-replace-borders')
      expect(editor.state.doc.nodes[dst.id].strokes).toHaveLength(1)
      expect(editor.state.doc.nodes[dst.id].strokes[0].width).toBe(3)
      expect(editor.state.doc.nodes[dst.id].strokeWeights).toEqual([1, 2, 3, 4])
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-shadows')
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'shadow')).toHaveLength(2)
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'inner-shadow')).toHaveLength(1)
      editor.undo()
      await dispatchEditorCommand(editor, 'paste-replace-shadows')
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'shadow')).toHaveLength(1)
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'inner-shadow')).toHaveLength(1)
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'blur')).toHaveLength(1)
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-inner-shadows')
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'inner-shadow')).toHaveLength(2)
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'shadow')).toHaveLength(1)
      editor.undo()
      await dispatchEditorCommand(editor, 'paste-replace-inner-shadows')
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'inner-shadow')).toHaveLength(1)
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'shadow')).toHaveLength(1)
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-effects')
      expect(editor.state.doc.nodes[dst.id].sketchFade?.enabled).toBe(true)
      expect(editor.state.doc.nodes[dst.id].effects.filter(e => e.kind === 'shadow')).toHaveLength(1)
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-position')
      expect(editor.state.doc.nodes[dst.id].transform.slice(4)).toEqual([42, 68])
      expect(editor.state.doc.nodes[dst.id].width).toBe(100)
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-size')
      expect(editor.state.doc.nodes[dst.id].width).toBe(180)
      expect(editor.state.doc.nodes[dst.id].height).toBe(96)
      expect(editor.state.doc.nodes[dst.id].transform.slice(4)).toEqual([300, 400])
      editor.undo()

      await dispatchEditorCommand(editor, 'paste-layout')
      expect(editor.state.doc.nodes[dst.id].layout?.mode).toBe('horizontal')
      // dst sits directly on the free canvas, so paste-layout sanitizes non-layout fill sizing to fixed (#6905/#6906).
      expect(editor.state.doc.nodes[dst.id].sizing?.width).toBe('fixed')
      expect(editor.state.doc.nodes[dst.id].constraints?.horizontal).toBe('stretch')
      expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[dst.id], 'sketchInferredGroupLayout')).toBe('horizontal')
      editor.undo()

      // Delete tempDest after copy so clipboard has one valid target (navDest) and one dangling target (tempDest)
      editor.select([tempDest.id])
      await dispatchEditorCommand(editor, 'delete')
      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-interactions')
      const pastedEvents = editor.state.doc.prototype?.interactions?.[dst.id] ?? []
      expect(pastedEvents).toHaveLength(1)
      expect(pastedEvents[0].actions[0]).toMatchObject({ kind: 'navigate', target: navDest.id })
      editor.undo()
      editor.undo() // restore tempDest

      // paste-image-as-fill from copied image layer
      const pngUri = makePngDataUri(4, 4, () => [20, 120, 220, 255])
      const imgNode = node('rectangle', 0, 0, 40, 40)
      imgNode.fills = [imagePaint(pngUri, 'cover')]
      editor.change('Add image', draft => {
        draft.nodes[imgNode.id] = imgNode
        draft.pages[0].children.push(imgNode.id)
      })
      editor.select([imgNode.id])
      await dispatchEditorCommand(editor, 'copy')
      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-image-as-fill')
      expect(editor.state.doc.nodes[dst.id].fills.at(-1)).toMatchObject({ kind: 'image', image: pngUri, fit: 'cover' })
      editor.undo()

      // Regular Copy (⌘C) also feeds selective paste
      const plainSrc = node('rectangle', 15, 25, 220, 75)
      editor.change('Add plain source', draft => {
        draft.nodes[plainSrc.id] = plainSrc
        draft.pages[0].children.push(plainSrc.id)
      })
      editor.select([plainSrc.id])
      await dispatchEditorCommand(editor, 'copy')
      editor.select([dst.id])
      await dispatchEditorCommand(editor, 'paste-size')
      expect(editor.state.doc.nodes[dst.id].width).toBe(220)
      expect(editor.state.doc.nodes[dst.id].height).toBe(75)
      editor.undo()

      // Max-16 fill stack cap fails closed without partial mutation
      const fullPacket = readProperties(copyProperties(editor.state.doc, src.id, 'all'))!
      editor.change('Fill to 16', draft => {
        draft.nodes[dst.id].fills = Array.from({ length: 16 }, () => paint('#123456'))
      })
      const beforeDraft = structuredClone(editor.state.doc)
      expect(() => pasteSelectiveProperties(beforeDraft, [dst.id], fullPacket, 'fills-append')).toThrow(/16/)
    } finally {
      clip.restore()
      editor.dispose()
    }
  })

  it('duplicates without interactions cleanly (including descendants) and preserves original interactions', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Dup Without Interactions')
    doc.schemaVersion = 4
    const group = node('frame', 0, 0, 200, 100)
    const child = node('rectangle', 10, 10, 50, 50)
    const target = node('frame', 300, 0, 200, 100)
    group.children = [child.id]
    doc.nodes[group.id] = group
    doc.nodes[child.id] = child
    doc.nodes[target.id] = target
    doc.pages[0].children = [group.id, target.id]
    doc.prototype = {
      interactions: {
        [group.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }],
        [child.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }],
      },
    }
    const editor = new Editor(doc)
    try {
      editor.select([group.id])
      await dispatchEditorCommand(editor, 'duplicate-without-interactions')
      const dupId = editor.state.selection[0]
      expect(dupId).not.toBe(group.id)
      const dupNode = editor.state.doc.nodes[dupId]
      const dupChildId = dupNode.children[0]
      expect(editor.state.doc.prototype?.interactions?.[dupId]).toBeUndefined()
      expect(editor.state.doc.prototype?.interactions?.[dupChildId]).toBeUndefined()
      expect(editor.state.doc.prototype?.interactions?.[group.id]).toHaveLength(1)
      expect(editor.state.doc.prototype?.interactions?.[child.id]).toHaveLength(1)

      editor.undo()
      expect(editor.state.doc.nodes[dupId]).toBeUndefined()
    } finally {
      editor.dispose()
    }
  })

  it('exposes all 14 selective paste ops, Paste and Replace, and Duplicate Without Interactions in Sketch context menu and command search', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, src } = makeRichSourceDoc()
    const editor = new Editor(doc)
    try {
      editor.select([src.id])
      const ctx = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
      const menuCommands = canvasContextItems(editor, ctx, 'sketch', 'canvas').map(i => i.command)
      // Sketch's Paste menu keeps its native operations; Figma's Paste to
      // replace stays available from the command bar and native Edit menu.
      expect(menuCommands).not.toContain('paste-to-replace')
      expect(menuCommands).toContain('paste-as-rich-text')
      expect(menuCommands).toContain('paste-properties-no-corners')
      expect(menuCommands).toContain('duplicate-without-interactions')
      for (const id of sketchSelectivePasteCommandIds) {
        expect(menuCommands).toContain(id)
      }
      const searchIds = commandSearchEntries(editor, ctx, 'en').map(e => e.id)
      expect(searchIds).toContain('paste-properties-no-corners')
      expect(searchIds).toContain('duplicate-without-interactions')
      for (const id of sketchSelectivePasteCommandIds) {
        expect(searchIds).toContain(id)
      }
    } finally {
      editor.dispose()
    }
  })
})

describe('#2242 — Sketch 2026.4.1 Layer > Image Suite & File > Reduce File Size…', () => {
  it('pure-TS PNG RGBA codec round-trips losslessly, trims alpha > 0 (including alpha=1), and downsamples cleanly', async () => {
    const uri = makePngDataUri(20, 20, (x, y) => {
      if (x === 3 && y === 4) return [10, 20, 30, 1]
      if (x >= 5 && x <= 14 && y >= 6 && y <= 13) return [220, 40, 60, 255]
      return [0, 0, 0, 0]
    })
    const decoded = await decodeEmbeddedRasterRgba(uri)
    expect(decoded).not.toBeNull()
    expect(decoded!.width).toBe(20)
    expect(decoded!.height).toBe(20)

    const trimmed = trimRgbaTransparency(decoded!.width, decoded!.height, decoded!.rgba)
    expect(trimmed.status).toBe('trimmed')
    if (trimmed.status !== 'trimmed') throw new Error('Expected trimmed')
    expect(trimmed).toMatchObject({ x: 3, y: 4, width: 12, height: 10 })
    expect(Array.from(trimmed.rgba.slice(0, 4))).toEqual([10, 20, 30, 1])

    const shrunk = downsampleRgba(decoded!.rgba, decoded!.width, decoded!.height, 10, 10)
    expect(shrunk.byteLength).toBe(10 * 10 * 4)
    expect(dataUriByteLength(encodePngDataUri(10, 10, shrunk))).toBeGreaterThan(0)
  })

  it('Replace…, Trim Transparency (pinned world coords + atomic undo), and Replace Image with Fill work cleanly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Image Suite')
    doc.schemaVersion = 38
    const paddedUri = makePngDataUri(20, 20, (x, y) => {
      if (x >= 4 && x < 14 && y >= 6 && y < 16) return [240, 80, 20, 255]
      return [0, 0, 0, 0]
    })
    const replacementUri = makePngDataUri(8, 8, () => [30, 180, 90, 255])

    const img = node('rectangle', 100, 50, 40, 40)
    img.name = 'Hero Photo'
    img.radii = [8, 8, 8, 8]
    img.strokes = [stroke('#000000', 2)]
    img.effects = [effect('shadow')]
    img.constraints = { horizontal: 'center', vertical: 'stretch' }
    img.fills = [imagePaint(paddedUri, 'stretch')]
    setSketchNodeBinding(doc, img, 'sketchBitmap', '1')
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]

    const editor = new Editor(doc)
    try {
      editor.select([img.id])
      expect(canTrimImageTransparency(editor)).toBe(true)

      const trimmed = await trimImageTransparency(editor)
      expect(trimmed).toMatchObject({ status: 'trimmed', trimmedCount: 1 })
      const afterTrim = editor.state.doc.nodes[img.id]
      expect(afterTrim.transform[4]).toBeCloseTo(108, 4)
      expect(afterTrim.transform[5]).toBeCloseTo(62, 4)
      expect(afterTrim.width).toBeCloseTo(20, 4)
      expect(afterTrim.height).toBeCloseTo(20, 4)
      const trimmedDecoded = await decodeEmbeddedRasterRgba(afterTrim.fills[0].image!)
      expect(trimmedDecoded?.width).toBe(10)
      expect(trimmedDecoded?.height).toBe(10)

      // Already-tight image fails closed without pushing undo
      const versionBeforeNoop = editor.state.version
      expect((await trimImageTransparency(editor)).status).toBe('optimal')
      expect(editor.state.version).toBe(versionBeforeNoop)

      editor.undo()
      expect(editor.state.doc.nodes[img.id].width).toBe(40)
      expect(editor.state.doc.nodes[img.id].transform.slice(4)).toEqual([100, 50])

      // Replace… preserves transform, corners, borders, shadows, constraints
      expect(replaceImageLayerSource(editor, img.id, replacementUri)).toBe(true)
      const afterReplace = editor.state.doc.nodes[img.id]
      expect(afterReplace.fills[0].image).toBe(replacementUri)
      expect(afterReplace.radii).toEqual([8, 8, 8, 8])
      expect(afterReplace.strokes).toHaveLength(1)
      expect(afterReplace.effects).toHaveLength(1)
      expect(afterReplace.constraints).toEqual({ horizontal: 'center', vertical: 'stretch' })
      editor.undo()

      // Replace Image with Fill preserves authored fit & clears sketchBitmap binding (#6983)
      expect(replaceImageWithFill(editor)).toBe(true)
      const afterFill = editor.state.doc.nodes[img.id]
      expect(afterFill.kind).toBe('rectangle')
      expect(afterFill.fills[0].kind).toBe('image')
      expect(afterFill.fills[0].fit).toBe('stretch')
      expect(afterFill.radii).toEqual([8, 8, 8, 8])
      expect(afterFill.strokes).toHaveLength(1)
      expect(readSketchNodeBinding(editor.state.doc, afterFill, 'sketchBitmap')).toBeUndefined()
      editor.undo()
      expect(readSketchNodeBinding(editor.state.doc, editor.state.doc.nodes[img.id], 'sketchBitmap')).toBe('1')
    } finally {
      editor.dispose()
    }
  })

  it('Reduce Image Size… and File > Reduce File Size… audit, downsample oversized bitmaps, and show savings dialog', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Reduce Size')
    const bigUri = makePngDataUri(160, 160, (x, y) => [
      (x * 37 + y * 13) & 255,
      (x * 19 + y * 53) & 255,
      (x * 71 + y * 29) & 255,
      255,
    ])
    const img = node('rectangle', 0, 0, 20, 20)
    img.name = 'Oversized Photo'
    img.fills = [imagePaint(bigUri, 'cover')]
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]

    const editor = new Editor(doc)
    try {
      expect(canReduceFileSize(editor)).toBe(true)
      const plan = await analyzeImageSizeReduction(editor.state.doc)
      expect(plan.items).toHaveLength(1)
      expect(plan.items[0].targetWidth).toBe(40)
      expect(plan.items[0].targetHeight).toBe(40)
      expect(plan.totalSavedBytes).toBeGreaterThan(0)

      const { host } = mount(<SketchImageDialogs editor={editor} />)
      await act(async () => { await dispatchEditorCommand(editor, 'sketch-reduce-file-size') })
      await waitUntil(() => {
        const btn = host.querySelector<HTMLButtonElement>('[data-testid="sketch-reduce-size-confirm"]')
        return !!btn && !btn.disabled
      })
      const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="sketch-reduce-size-confirm"]')!
      act(() => { confirmBtn.click() })
      expect(host.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()

      const reducedDecoded = await decodeEmbeddedRasterRgba(editor.state.doc.nodes[img.id].fills[0].image!)
      expect(reducedDecoded?.width).toBe(40)
      expect(reducedDecoded?.height).toBe(40)

      const secondPlan = await analyzeImageSizeReduction(editor.state.doc)
      expect(secondPlan.items).toHaveLength(0)
      expect(applyImageSizeReduction(editor, secondPlan, editor.state.doc, editor.state.version, editor.sessionGeneration)).toBe(false)

      editor.undo()
      const restored = await decodeEmbeddedRasterRgba(editor.state.doc.nodes[img.id].fills[0].image!)
      expect(restored?.width).toBe(160)
    } finally {
      editor.dispose()
    }
  })

  it('Remove Background fails closed when no host engine is configured, supports mock host bridge + cancellation, and shows Inspector actions', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('BG Remove')
    const photoUri = makePngDataUri(8, 8, () => [100, 150, 200, 255])
    const cutoutUri = makePngDataUri(8, 8, (x, y) => (x >= 2 && x < 6 && y >= 2 && y < 6 ? [100, 150, 200, 255] : [0, 0, 0, 0]))
    const img = node('rectangle', 0, 0, 80, 80)
    img.fills = [imagePaint(photoUri, 'cover')]
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]

    const editor = new Editor(doc)
    try {
      editor.select([img.id])

      const unavailable = await runHostBackgroundRemoval(editor, 'people')
      expect(unavailable.status).toBe('unavailable')
      if (unavailable.status === 'unavailable') {
        expect(unavailable.code).toBe('IMAGE_SEGMENTATION_UNAVAILABLE')
      }
      expect(editor.state.doc.nodes[img.id].fills[0].image).toBe(photoUri)

      const { host } = mount(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
      expect(host.querySelector('[data-testid="sketch-image-actions"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="sketch-image-replace"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="sketch-image-trim"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="sketch-image-reduce"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="sketch-image-to-fill"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="sketch-image-bg-people"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="sketch-image-bg-object"]')).toBeTruthy()

      ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
        version: 1,
        imageSegmentation: {
          status: vi.fn(async () => ({ status: 'ok' as const, available: true, modes: ['people', 'object'] })),
          removeBackground: vi.fn(async () => ({ status: 'ok' as const, image: cutoutUri })),
          cancel: vi.fn(async () => ({ status: 'ok' as const })),
        },
      }
      let ok: Awaited<ReturnType<typeof runHostBackgroundRemoval>> | undefined
      await act(async () => { ok = await runHostBackgroundRemoval(editor, 'object') })
      expect(ok).toEqual({ status: 'ok' })
      expect(editor.state.doc.nodes[img.id].fills[0].image).toBe(cutoutUri)
      act(() => { editor.undo() })
      expect(editor.state.doc.nodes[img.id].fills[0].image).toBe(photoUri)

      const controller = new AbortController()
      controller.abort()
      let cancelled: Awaited<ReturnType<typeof runHostBackgroundRemoval>> | undefined
      await act(async () => { cancelled = await runHostBackgroundRemoval(editor, 'people', { signal: controller.signal }) })
      expect(cancelled).toEqual({ status: 'cancelled' })
      expect(editor.state.doc.nodes[img.id].fills[0].image).toBe(photoUri)
    } finally {
      editor.dispose()
    }
  })
})
