// @vitest-environment jsdom
// Focused contracts for #4823 (Sketch export preflight/localization) and
// #4826 (Sketch canvas layout, zoom chrome, handles and 2026.4.2 parity).
// DOM/state/source contracts only; no Electron pixel or real-GPU result claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, effect, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { resolveShortcut } from './shortcut-profiles'
import { Inspector } from './Inspector'
import { ExportRefusalChoiceDialog } from './ExportRefusalChoiceDialog'
import { DEFAULT_SKETCH_MESH_RASTER_SIZE, sketchExportMeshPresent, useSketchExportReview, type SketchExportReviewChoice } from './SketchExportReview'
import { useAdaptivePanels } from './AdaptivePanels'
import { PendingEditContext } from './pending-edit-context'
import { canAddSketchEffect } from './blur-settings'
import {
  sketchExportBlockedLayers,
  sketchExportFailureNotice,
  sketchExportFailureText,
  sketchExportFallbackKind,
  sketchExportNoticeText,
  sketchExportRefusalCode,
} from './sketch-export-failure-text'
import {
  sketchRevealTopMargin,
  sketchRulerInsetPx,
  sketchToolbarBottom,
} from './sketch-layout-metrics'
import { revealInView } from './canvas-camera'
import { cameraAtAnimationProgress } from './canvas-camera-animation'
import { beginSketchActualSizePreview, endSketchActualSizePreview, sketchActualSizePreviewActive } from './sketch-actual-size-preview'
import { makeSolidAvatarPngDataUrl } from './sketch-data'

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const editors: Editor[] = []
const roots: { root: Root; host: HTMLDivElement }[] = []

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function makeEditor(doc = blank('4823/4826')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function renderInspector(editor: Editor) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} onOpenDocumentColors={() => {}} /></PendingEditContext.Provider>)
  })
  return host
}

test('#4823 Sketch refusals localize every class, never leak UUIDs, and expose structured codes', () => {
  const cases: [string, string, string][] = [
    ['unsupported lossless conversion: Sketch export cannot preserve editable 3D effects [sketch-refusal:spatial-3d-effects]', '3D', 'spatial-3d-effects'],
    ['Sketch export cannot preserve text on a path; save FD [sketch-refusal:text-on-path]', '路径文字', 'text-on-path'],
    ['Sketch cannot preserve editable vector brush on layer `11111111-2222-3333-4444-555555555555` [sketch-refusal:vector-brush]', '矢量笔刷', 'vector-brush'],
    ['Sketch export cannot preserve Luminance masks [sketch-refusal:luminance-mask]', '亮度蒙版', 'luminance-mask'],
    ['Sketch cannot preserve non-destructive repeated transforms on layer `11111111-2222-3333-4444-555555555555` [sketch-refusal:repeated-transforms]', '重复变换', 'repeated-transforms'],
    ['Sketch export cannot preserve editable connector on layer `11111111-2222-3333-4444-555555555555` [sketch-refusal:connector]', '连接线', 'connector'],
    ['Sketch export cannot preserve component set on layer `11111111-2222-3333-4444-555555555555` [sketch-refusal:component-set-placement]', '组件集', 'component-set-placement'],
    ['Sketch export cannot preserve the clipping component set on layer `11111111-2222-3333-4444-555555555555` [sketch-refusal:clipping-component-set]', '裁剪', 'clipping-component-set'],
    ['Sketch export cannot preserve assigned component slots on instance `11111111-2222-3333-4444-555555555555` [sketch-refusal:assigned-component-slots]', '插槽', 'assigned-component-slots'],
    ['Sketch only supports sRGB or Display P3 document profiles, not Pq [sketch-refusal:unsupported-color-profile]', '色彩配置', 'unsupported-color-profile'],
  ]
  for (const [raw, needle, code] of cases) {
    expect(sketchExportRefusalCode(raw)).toBe(code)
    const zh = sketchExportFailureText(raw, 'zh-CN')!
    expect(zh, raw).toContain('无法导出 Sketch')
    expect(zh, raw).toContain(needle)
    expect(zh, raw).not.toContain('11111111-2222-3333-4444-555555555555')
    expect(zh, raw).not.toMatch(/unsupported lossless conversion|sketch-refusal|Sketch (?:export )?cannot/)
    const en = sketchExportFailureText(raw, 'en')!
    expect(en, raw).toMatch(/^Cannot export Sketch/)
    expect(en, raw).not.toContain('11111111-2222-3333-4444-555555555555')
  }
  const doc = blank('layer names')
  const named = node('rectangle', 0, 0, 40, 40)
  named.name = '主卡片'
  doc.nodes[named.id] = named
  const raw = `Sketch cannot preserve editable vector brush on layer \`${named.id}\` [sketch-refusal:vector-brush]`
  expect(sketchExportBlockedLayers(raw, doc, 'zh-CN')).toEqual(['主卡片'])
  expect(sketchExportFailureText(raw, 'zh-CN', id => doc.nodes[id]?.name)).toContain('主卡片')
  expect(sketchExportFallbackKind(raw)).toBe('discard')
  expect(sketchExportFallbackKind('Sketch rounded oval export requires an explicit vector conversion')).toBe('bake')
  // Unknown English kernel refusals collapse to a generic localized message.
  const unknown = sketchExportFailureNotice('Error: unsupported lossless conversion: Sketch internal failure 11111111-2222-3333-4444-555555555555', 'zh-CN')
  expect(unknown).not.toContain('internal failure')
  expect(unknown).not.toContain('11111111-2222-3333-4444-555555555555')
  expect(unknown).toContain('无法导出 Sketch')
})

test('#4823 lossy notices cover mesh resolution, video, noise, width profile, animation and variables', () => {
  expect(sketchExportNoticeText('Sketch: fill-mesh-rasterized:1024x1024', 'zh-CN')).toContain('1024×1024')
  expect(sketchExportNoticeText('Sketch: fill-mesh-rasterized:1024x1024', 'en')).toContain('1024×1024')
  for (const [token, zh, en] of [
    ['video-fill-exported-as-static-poster', '视频填充', 'Video fills'],
    ['effect-noise-omitted', '噪声', 'noise'],
    ['effect-texture-omitted', '纹理', 'Texture'],
    ['stroke-variable-width-flattened', '变宽', 'Variable-width'],
    ['document-animation-timeline-omitted', '动画时间轴', 'animation timeline'],
    ['document-reviews-and-comments-omitted', '评论', 'Comments'],
    ['dev-status-omitted', 'Dev Status', 'Dev Status'],
    ['document-non-swatch-variables-omitted', '非色板变量', 'Non-swatch variables'],
    ['document-variable-modes-projected', '多模式变量', 'Multi-mode variable'],
  ]) {
    const notice = `Sketch: ${token}`
    expect(sketchExportNoticeText(notice, 'zh-CN'), token).toContain(zh)
    expect(sketchExportNoticeText(notice, 'en'), token).toContain(en)
    expect(sketchExportNoticeText(notice, 'zh-CN')).not.toContain(token)
  }
  const doc = blank('mesh')
  const rect = node('rectangle', 0, 0, 100, 100)
  rect.fills = [paint('#ff0000', 'mesh')]
  doc.nodes[rect.id] = rect
  expect(sketchExportMeshPresent(doc)).toBe(true)
  expect(DEFAULT_SKETCH_MESH_RASTER_SIZE).toBe(512)
  expect(sketchExportMeshPresent(blank('plain'))).toBe(false)
  const reviewSource = source('./SketchExportReview.tsx')
  expect(reviewSource).toContain('网格渐变烘焙分辨率')
  expect(reviewSource).toContain('sketch-export-review')
})

test('#4826 ruler inset scales with interface scale, guides delete across toolbar band and reveal reserves title space', () => {
  expect(sketchToolbarBottom(1.5)).toBe(78)
  expect(sketchToolbarBottom(0.75)).toBe(39)
  expect(sketchRevealTopMargin(1)).toBeGreaterThanOrEqual(52 + 20 + 24)
  expect(sketchRevealTopMargin(1.5)).toBeGreaterThanOrEqual(78 + 20 + 24)
  const sketchCss = source('./sketch-workspace.css')
  expect(sketchCss).toContain('--sketch-ruler-inset: calc(52px * var(--workspace-ui-scale, 1) + var(--sketch-status-offset, 0px))')
  expect(sketchCss).toContain('.canvas-workspace .pencil-controls { top: calc(var(--sketch-ruler-inset) + 26px); }')
  const stylesCss = source('./styles.css')
  expect(stylesCss).not.toContain('--sketch-ruler-inset')
  const guidesSource = source('./CanvasGuides.tsx')
  expect(guidesSource).toContain('sketchRulerInsetPx(host.current)')
  expect(guidesSource).not.toContain('Number.parseFloat(getComputedStyle(host.current!)')
  const host = document.createElement('div')
  const ruler = document.createElement('div')
  ruler.className = 'canvas-ruler horizontal'
  host.append(ruler)
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect)
  vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({ top: 78, bottom: 98, left: 0, right: 800, width: 800, height: 20, x: 0, y: 78, toJSON() {} } as DOMRect)
  expect(sketchRulerInsetPx(host, 1.5)).toBe(78)
  // At 150% the old 52px inset put the ruler under the 78px toolbar; reveal now protects 78 + 20 + 24.
  const view = { x: 0, y: 0, zoom: 1 }
  const revealed = revealInView(view, { x: 0, y: 0, width: 402, height: 400 }, { width: 1000, height: 800 }, 48, 122)!
  expect(revealed.y).toBeCloseTo(122, 6)
  expect(revealInView({ x: 48, y: 122, zoom: 1 }, { x: 0, y: 0, width: 402, height: 400 }, { width: 1000, height: 800 }, 48, 122)).toBeNull()
})

test('#4826 narrow toolbar exposes the overflow menu, panels scale-aware, and section header wraps safely', () => {
  const tools = source('./SketchWindowTools.tsx')
  expect(tools).toContain("menu('overflow'")
  expect(tools).toContain('sketch-toolbar-overflow')
  const css = source('./sketch-workspace.css')
  expect(css).toMatch(/@container\s*\(width\s*<\s*410px\)\s*\{[\s\S]*sketch-toolbar-overflow[^}]*display:\s*inline-grid/)
  expect(css).toContain('flex-wrap: nowrap;')
  expect(css).toContain('button.design-status-check')
  const adaptive = source('./AdaptivePanels.tsx')
  expect(adaptive).toContain('viewport.width / interfaceScale')
  expect(adaptive).toContain('const density = shellDensity(width)')
})

test('#4826 Sketch canvas handles use blue theme and stack layout action no longer leaks Figma wording', () => {
  const smart = source('./CanvasSmartSelection.tsx')
  const layout = source('./CanvasLayoutHandles.tsx')
  expect(smart).toContain('SKETCH_SELECTION')
  expect(smart).toContain('data-ui-mode={uiMode}')
  expect(layout).toContain('SKETCH_SELECTION')
  expect(layout).toContain('rgba(89,91,255,0.14)')
  const styles = source('./styles.css')
  expect(styles).toContain('.canvas-layout-handles[data-ui-mode="sketch"] .layout-handle-capsule{background:#595bff}')
  const engine = source('./engine.ts')
  expect(engine).toContain('sketchStackHistoryLabel')
  expect(engine).not.toContain("this.change('创建自动布局'")
  expect(source('./sketch-compat-messages.ts')).toContain("'创建层叠布局'")
})

test('#4826 multi-blur stacking, frame tints, color profile switch, camera straight-line zoom, backquote preview and 64px avatars', async () => {
  const shape = node('rectangle', 0, 0, 80, 60)
  const first = effect('gaussian-blur')
  expect(canAddSketchEffect('background-blur', [first])).toBe(true)
  expect(canAddSketchEffect('glass', [first])).toBe(true)

  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('tints and profile')
  const frame = node('frame', 0, 0, 402, 874)
  frame.name = 'iPhone 17'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)
  editor.select([frame.id])
  const inspector = await renderInspector(editor)
  expect(inspector.querySelector('[data-property-section="tints"]')).not.toBeNull()
  await act(async () => { editor.clearSelection() })
  const toggle = inspector.querySelector<HTMLButtonElement>('[data-testid="sketch-document-color-profile-switch"]')
  expect(toggle).not.toBeNull()
  await act(async () => { toggle?.click() })
  const dialog = inspector.querySelector<HTMLElement>('[data-testid="sketch-color-profile-switch-dialog"]')
  expect(dialog).not.toBeNull()
  expect(editor.state.doc.colorManagement?.documentSpace).toBeUndefined()
  await act(async () => { dialog?.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-convert"]')?.click() })
  expect(editor.state.doc.colorManagement?.documentSpace).toBe('display-p3')
  await act(async () => { toggle?.click() })
  const back = inspector.querySelector<HTMLElement>('[data-testid="sketch-color-profile-switch-dialog"]')
  await act(async () => { back?.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-convert"]')?.click() })
  expect(editor.state.doc.colorManagement?.documentSpace).toBe('srgb')

  const motion = source('./CanvasMaterialAndShapeHandlesSvg.tsx')
  expect(motion).toContain('concentric-parent-reference')
  expect(motion).toContain('同心圆角跟随父级圆角')

  const from = { x: 0, y: 0, zoom: 1 }
  const to = { x: -300, y: -200, zoom: 4 }
  const middle = cameraAtAnimationProgress(from, to, 0.5)
  expect(middle.zoom).toBe(1 + 3 * 0.875)
  expect(middle.x).toBe(-300 * 0.875)
  expect(middle.y).toBe(-200 * 0.875)

  const preview = makeEditor(blank('preview'))
  preview.setViewFromCommand({ x: 30, y: 40, zoom: 2 })
  expect(beginSketchActualSizePreview(preview)).toBe(true)
  expect(sketchActualSizePreviewActive(preview)).toBe(true)
  expect(preview.state.view.zoom).toBe(1)
  expect(endSketchActualSizePreview(preview)).toBe(true)
  expect(preview.state.view).toEqual({ x: 30, y: 40, zoom: 2 })
  const sketchMac = { profile: 'sketch-like' as const, platform: 'mac' as const, uiMode: 'sketch' as const }
  expect(resolveShortcut({ key: '`', code: 'Backquote', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }, sketchMac)?.command).toBe('preview-actual-size')
  const figmaUk = { profile: 'figma-like' as const, platform: 'mac' as const, uiMode: 'figma' as const, keyboardLayout: 'uk-qwerty' as const }
  expect(resolveShortcut({ key: '§', code: 'Backquote', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false }, figmaUk)?.command).toBe('toggle-ui')

  const dataUrl = makeSolidAvatarPngDataUrl([37, 99, 235], [219, 234, 254])
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64')
  expect(bytes.readUInt32BE(16)).toBe(64)
  expect(bytes.readUInt32BE(20)).toBe(64)

  const settings = source('./SettingsDialog.tsx')
  expect(settings).toContain("id: 'data'")
  expect(settings).toContain('sketch-data-settings-panel')
  const layers = source('./Layers.tsx')
  expect(layers).toContain('uiMode === \'sketch\' ? <DrawLayerThumbnail')
})


test('#4823 Sketch export review dialog shows notices and returns a chosen mesh bake resolution', async () => {
  let choice: SketchExportReviewChoice | undefined
  function Harness() {
    const review = useSketchExportReview('zh-CN')
    return <>
      <button type="button" onClick={() => {
        void review.approve(['Sketch: fill-mesh-rasterized:512x512', 'Sketch: effect-noise-omitted'], new AbortController().signal, { hasMesh: true })
          .then(result => { choice = result })
      }}>review</button>
      {review.dialog}
    </>
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  await act(async () => { root.render(<Harness />) })
  await act(async () => { host.querySelector('button')!.click() })
  const dialog = document.body.querySelector<HTMLElement>('[data-testid="sketch-export-review"]')!
  expect(dialog).not.toBeNull()
  expect(dialog.textContent).toContain('网格渐变已栅格化为 512×512')
  expect(dialog.textContent).toContain('过程噪声')
  expect(dialog.querySelector('select')).toBeNull()
  const select = dialog.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => { select.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="128"]')!.click()
  })
  expect(select.dataset.value).toBe('128')
  const confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '继续导出')!
  await act(async () => { confirm.click() })
  await vi.waitFor(() => expect(choice).toEqual({ approved: true, meshRasterSize: 128 }))
})

test('#4823 refusal dialog shows blocked layer names and offers rasterized PNG fallback for 3D', async () => {
  const doc = blank('3d')
  const frame = node('frame', 0, 0, 100, 100)
  frame.name = 'Hero 3D'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  await act(async () => {
    root.render(<ExportRefusalChoiceDialog
      prompt={{
        kind: 'sketch', fallback: 'rasterize-png', document: doc, label: 'design',
        session: 1, version: 1, reason: '无法导出 Sketch：文档包含可编辑的 3D 变换或透视效果。',
        blockedLayers: ['Hero 3D'],
      }}
      busy={false} onCancel={() => {}} onConfirm={() => {}} />)
  })
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain('受阻图层')
  expect(dialog.textContent).toContain('Hero 3D')
  expect(dialog.textContent).toContain('栅格化并导出 PNG')
})

test('#4826 AdaptivePanels collapses side panels at 1024px with 125% interface scale', async () => {
  const original = window.innerWidth
  const originalMatch = window.matchMedia
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  interfacePreference.set({ uiMode: 'sketch', interfaceScale: 1.25 })
  function Probe() {
    const panels = useAdaptivePanels(false)
    return <div data-density={panels.density} data-left-open={String(panels.leftOpen)} data-right-open={String(panels.rightOpen)} />
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  await act(async () => { root.render(<Probe />) })
  const probe = host.querySelector<HTMLElement>('div')!
  expect(probe.dataset.density).toBe('narrow')
  expect(probe.dataset.leftOpen).toBe('false')
  expect(probe.dataset.rightOpen).toBe('false')
  Object.defineProperty(window, 'innerWidth', { value: original, configurable: true })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatch })
})
