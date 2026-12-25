// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, defaultLayout, defaultTextStyle, LAYOUT_GAP_LIMIT, node, paint, uid } from './model'
import { initializePicking, kernelSpatialDocument } from './kernel/picking'
import { validateKernelDocument } from './kernel/module'
import { interfacePreference } from './interface-preference'
import { canvasContextItems } from './canvas-menu-model'
import { CanvasContextMenu } from './CanvasContextMenu'
import { adjustLayoutHandle, layoutHandles } from './canvas-layout-handles'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { localizeEditHistoryLabel, translateProfessional } from './professional-dialog-messages'
import { ColorInput } from './ColorInput'
import { PendingEditContext } from './pending-edit-context'
import { SketchAssetSpectrum } from './SketchAssetSpectrum'
import { AppSelect } from './AppSelect'
import { nextUniqueSketchFrameName } from './sketch-container-commands'
import { Inspector } from './Inspector'
import { booleanOperationLabel } from './property-interface-messages'
import { dispatchEditorCommand } from './editor-commands'
import { paperDocument } from './sketch-appearance'
import { setSketchPageColor } from './sketch-page-color'
import { currentPreparedDocumentJson, prepareDocument } from './prepared-document'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { maskCropBySibling } from './mask-crop'
import { LayerRowsCache } from './layer-tree'
import { serializeDocumentJson } from './document-compact-json'

const sketchWorkspaceCss = readFileSync(resolve(process.cwd(), 'src/sketch-workspace.css'), 'utf8')
const stylesCss = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8')
const sketchPrototypingCss = readFileSync(resolve(process.cwd(), 'src/sketch-prototyping.css'), 'utf8')
const colorPickerSource = readFileSync(resolve(process.cwd(), 'src/ColorPickerPopover.tsx'), 'utf8')
const assetSpectrumSource = readFileSync(resolve(process.cwd(), 'src/SketchAssetSpectrum.tsx'), 'utf8')

beforeAll(async () => {
  await initializePicking()
})

let host: HTMLDivElement | undefined
let root: Root | undefined

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  host?.remove()
  host = undefined
  root = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#4623 Sketch context menu stack layout, prototype actions and thumbnail alignment', () => {
  test('active stack shows only Remove Stack Layout (single and multi-select), while non-stack shows Add Stack Layout and Figma stays unchanged', () => {
    const doc = blank('Stack Menu')
    const stackA = node('frame', 0, 0, 200, 120)
    stackA.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
    const stackB = node('frame', 240, 0, 200, 120)
    stackB.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const plain = node('frame', 480, 0, 200, 120)
    doc.nodes = { [stackA.id]: stackA, [stackB.id]: stackB, [plain.id]: plain }
    doc.pages[0].children = [stackA.id, stackB.id, plain.id]
    const editor = new Editor(doc)
    try {
      const ctx = (uiMode: 'sketch' | 'figma') => ({
        profile: (uiMode === 'sketch' ? 'sketch-like' : 'figma-like') as 'sketch-like' | 'figma-like',
        platform: 'mac' as const,
        uiMode,
      })
      // Single active stack in Sketch mode: no contradictory Add Stack Layout.
      interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
      editor.select([stackA.id])
      const singleSketch = canvasContextItems(editor, ctx('sketch'), 'sketch').map(i => i.command)
      expect(singleSketch).toContain('remove-auto-layout')
      expect(singleSketch).not.toContain('auto-layout')

      // Multiple active stacks in Sketch mode: still Remove Stack Layout only.
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      editor.select([stackA.id, stackB.id])
      const multiSketch = canvasContextItems(editor, ctx('sketch'), 'sketch')
      expect(multiSketch.map(i => i.command)).toContain('remove-auto-layout')
      expect(multiSketch.map(i => i.command)).not.toContain('auto-layout')
      expect(multiSketch.find(i => i.command === 'remove-auto-layout')?.label).toBe('Remove Stack Layout')

      // Non-stack frame in Sketch mode: shows Add Stack Layout, not Remove.
      interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
      editor.select([plain.id])
      const plainSketch = canvasContextItems(editor, ctx('sketch'), 'sketch').map(i => i.command)
      expect(plainSketch).toContain('auto-layout')
      expect(plainSketch).not.toContain('remove-auto-layout')

      // Figma non-conflict control: Figma mode retains its existing behavior on single stack.
      interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
      editor.select([stackA.id])
      const singleFigma = canvasContextItems(editor, ctx('figma'), 'figma').map(i => i.command)
      expect(singleFigma).toContain('remove-auto-layout')
    } finally {
      editor.dispose()
    }
  })

  test('Sketch prototype context items surface and execute cleanly, and sketch-set-thumbnail aligns flush-left with trailing checkmark', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Proto Menu')
    doc.schemaVersion = 4
    const frameA = node('frame', 0, 0, 300, 200)
    frameA.name = 'Screen A'
    const frameB = node('frame', 400, 0, 300, 200)
    frameB.name = 'Screen B'
    const btn = node('rectangle', 20, 20, 100, 40)
    btn.name = 'CTA'
    frameA.children = [btn.id]
    doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [btn.id]: btn }
    doc.pages[0].children = [frameA.id, frameB.id]
    doc.prototype = {
      interactions: {
        [btn.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id }] }],
      },
    }
    const editor = new Editor(doc)
    try {
      const renderMenu = async () => {
        await act(async () => {
          root!.render(
            <>
              <div data-testid="canvas" tabIndex={0} />
              <CanvasContextMenu
                editor={editor}
                x={40}
                y={40}
                worldPoint={{ x: 10, y: 10 }}
                candidates={[]}
                onClose={() => {}}
              />
            </>,
          )
        })
      }
      // Top-level Frame: set-prototype-start and sketch-set-thumbnail both appear.
      editor.select([frameA.id])
      await renderMenu()
      const startBtn = document.querySelector<HTMLButtonElement>('[data-menu-command="set-prototype-start"]')!
      expect(startBtn).not.toBeNull()
      expect(startBtn.textContent).toContain('将画框设为起点')
      expect(document.querySelector('[data-menu-command="convert-to-hotspot"]')).toBeNull()
      // frameA contains child btn with a prototype link, so Remove All Interactions surfaces for its subtree.
      expect(document.querySelector('[data-menu-command="remove-prototype-links"]')).not.toBeNull()

      // sketch-set-thumbnail unchecked: zero SVG inside .context-label (no 19px leading gutter).
      const thumbBtn = document.querySelector<HTMLButtonElement>('[data-menu-command="sketch-set-thumbnail"]')!
      expect(thumbBtn).not.toBeNull()
      expect(thumbBtn.getAttribute('role')).toBe('menuitemcheckbox')
      expect(thumbBtn.getAttribute('aria-checked')).toBe('false')
      expect(thumbBtn.querySelector('.context-label svg')).toBeNull()
      expect(thumbBtn.querySelector('.context-trailing-check')).toBeNull()

      // Click sketch-set-thumbnail -> checked state shows trailing checkmark outside .context-label.
      await act(async () => { thumbBtn.click(); await Promise.resolve() })
      await renderMenu()
      const thumbChecked = document.querySelector<HTMLButtonElement>('[data-menu-command="sketch-set-thumbnail"]')!
      expect(thumbChecked.getAttribute('aria-checked')).toBe('true')
      expect(thumbChecked.querySelector('.context-label svg')).toBeNull()
      expect(thumbChecked.querySelector('.context-trailing-check')).not.toBeNull()

      // Click set-prototype-start -> sets frameA as prototype start.
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-menu-command="set-prototype-start"]')!.click()
        await Promise.resolve()
      })
      expect(editor.state.doc.prototype?.startNode).toBe(frameA.id)

      // Child button with link -> convert-to-hotspot and remove-prototype-links both appear.
      editor.select([btn.id])
      await renderMenu()
      expect(document.querySelector('[data-menu-command="convert-to-hotspot"]')).not.toBeNull()
      expect(document.querySelector('[data-menu-command="remove-prototype-links"]')).not.toBeNull()
      expect(document.querySelector('[data-menu-command="set-prototype-start"]')).toBeNull()

      // Clicking remove-prototype-links clears btn's interactions.
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-menu-command="remove-prototype-links"]')!.click()
        await Promise.resolve()
      })
      expect(editor.state.doc.prototype?.interactions?.[btn.id]).toBeUndefined()

      // English labels check.
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      const enItems = canvasContextItems(editor, { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }, 'sketch')
      expect(enItems.find(i => i.command === 'convert-to-hotspot')?.label).toBe('Convert to Hotspot Layer')
    } finally {
      editor.dispose()
    }
  })
})

describe('#4625 Sketch spacing handles preserveSpaceWhenHidden & 1e5 padding cap', () => {
  test('layoutHandles keeps gap handles for hidden Sketch children with preserveSpaceWhenHidden while skipping ordinary hidden children', () => {
    const doc = blank('Hidden Space')
    const stack = node('frame', 0, 0, 300, 100)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 20, padding: [0, 0, 0, 0] }
    const a = node('rectangle', 0, 0, 60, 40)
    const b = node('rectangle', 80, 0, 60, 40)
    b.visible = false
    const c = node('rectangle', 160, 0, 60, 40)
    stack.children = [a.id, b.id, c.id]
    doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [stack.id]

    // Ordinary hidden child (Figma & Sketch default): 1 gap handle between A and C.
    const ordinaryGaps = layoutHandles(doc, stack.id).filter(h => h.property === 'gap')
    expect(ordinaryGaps).toHaveLength(1)
    expect(ordinaryGaps[0].point.x).toBeCloseTo(110, 4)

    // Sketch preserveSpaceWhenHidden: true -> 2 gap handles (A<->B at x=70, B<->C at x=150).
    setSketchNodeBinding(doc, b, 'sketchModernLayout', JSON.stringify({ flexItem: { preserveSpaceWhenHidden: true } }))
    const reservedGaps = layoutHandles(doc, stack.id).filter(h => h.property === 'gap')
    expect(reservedGaps).toHaveLength(2)
    expect(reservedGaps.map(h => h.point.x)).toEqual([70, 150])
  })

  test('adjustLayoutHandle clamps padding at LAYOUT_GAP_LIMIT (1e5) so Rust validation never rejects large drags', () => {
    const doc = blank('Padding Limit')
    const stack = node('frame', 0, 0, 200, 100)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
    doc.nodes = { [stack.id]: stack }
    doc.pages[0].children = [stack.id]

    const topHandle = layoutHandles(doc, stack.id).find(h => h.key === 'top')!
    const adjusted = adjustLayoutHandle(stack.layout, topHandle, 500_000, {
      alt: false, shift: false, ctrl: true, gapMin: 0,
    })
    expect(adjusted.padding[0]).toBe(LAYOUT_GAP_LIMIT)
    expect(adjusted.padding[0]).toBe(100_000)

    stack.layout = adjusted
    expect(() => validateKernelDocument(JSON.stringify(doc))).not.toThrow()
  })
})

describe('#4627 English history labels, narrow 1040px Sketch zoom button, and color picker thumb bounds', () => {
  test('localizeEditHistoryLabel and translateProfessional cover Sketch/Figma history actions without Han leaks', () => {
    const cases: Array<[string, 'sketch' | 'figma', string]> = [
      ['设置自动布局', 'sketch', 'Add Stack Layout'],
      ['移除自动布局', 'sketch', 'Remove Stack Layout'],
      ['设置自动布局', 'figma', 'Set Auto Layout'],
      ['移除自动布局', 'figma', 'Remove Auto Layout'],
      ['创建切片', 'sketch', 'Create Slice'],
      ['创建画框 2', 'sketch', 'Create Frame 2'],
      ['制作网格', 'sketch', 'Make Grid'],
      ['转换容器类型', 'sketch', 'Convert Container Type'],
      ['修改切片组内容导出', 'sketch', 'Edit Slice Group Export'],
      ['修改切片背景色', 'sketch', 'Edit Slice Background Color'],
      ['粘贴样式', 'sketch', 'Paste Style'],
      ['粘贴样式而不保留角', 'sketch', 'Paste Style without Corners'],
      ['粘贴样式及圆角', 'sketch', 'Paste Style and Corners'],
      ['移动图层层级', 'sketch', 'Reorder Layer'],
      ['调整 旋转 °', 'sketch', 'Adjust Rotation °'],
      ['批量修改 填充', 'sketch', 'Batch Edit Fill'],
    ]
    for (const [zh, mode, expected] of cases) {
      const label = localizeEditHistoryLabel(zh, 'en', mode)
      expect(label, `${mode}:${zh}`).toBe(expected)
      expect(/[\u3400-\u9fff]/.test(label!)).toBe(false)
      interfacePreference.set({ uiMode: mode, locale: 'en' })
      expect(translateProfessional(`撤销：${zh}`, 'en')).toBe(`Undo: ${expected}`)
      expect(translateProfessional(`重做：${zh}`, 'en')).toBe(`Redo: ${expected}`)
    }
    // Fail-closed on unknown Chinese strings & verbatim in zh-CN.
    expect(localizeEditHistoryLabel('未登记中文动作', 'en', 'sketch')).toBeUndefined()
    expect(localizeEditHistoryLabel('设置自动布局', 'zh-CN', 'sketch')).toBe('设置自动布局')
  })

  test('narrow 1040px Sketch zoom summary uses auto width with adequate min-width and non-shrinking chevron', () => {
    expect(sketchWorkspaceCss).toMatch(/\.editor-header \.sketch-window-zoom \.view-menu > summary\s*\{[^}]*width:\s*auto;\s*min-width:\s*87px;[^}]*white-space:\s*nowrap;/)
    expect(sketchWorkspaceCss).toMatch(/\.editor-header \.sketch-window-zoom \.view-menu > summary::after\s*\{\s*flex:\s*none;\s*\}/)
    expect(sketchWorkspaceCss).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.editor-header \.sketch-window-zoom \.view-menu > summary\s*\{\s*width:\s*auto;\s*min-width:\s*76px;\s*padding:\s*0 10px;\s*\}/)
  })

  test('ColorPickerPopover and SketchAssetSpectrum clamp thumb center inside .property-color-area at #FFFFFF and #000000', async () => {
    expect(stylesCss).toMatch(/\.property-color-area > i\s*\{[^}]*box-sizing:\s*border-box;/)
    expect(colorPickerSource).toContain('left: `clamp(8px, ${hsb.s * 100}%, calc(100% - 8px))`')
    expect(colorPickerSource).toContain('top: `clamp(8px, ${(1 - hsb.b) * 100}%, calc(100% - 8px))`')
    expect(assetSpectrumSource).toContain('left: `clamp(8px, ${percent(s)}, calc(100% - 8px))`')
    expect(assetSpectrumSource).toContain('top: `clamp(8px, ${percent(1 - b)}, calc(100% - 8px))`')
    const doc = blank('Color Clamp')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.fills = [paint('#ffffff')]
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editor.select([rect.id])
    try {
      await act(async () => {
        root!.render(
          <PendingEditContext.Provider value={editor}>
            <ColorInput
              label="Fill"
              value={rect.fills[0].color}
              onChange={() => {}}
              target={{ kind: 'solid-fill', nodeId: rect.id, fillId: rect.fills[0].id, fillIndex: 0 }}
            />
          </PendingEditContext.Provider>,
        )
      })
      const swatch = host!.querySelector<HTMLButtonElement>('button.color-swatch-trigger')!
      expect(swatch).not.toBeNull()
      await act(async () => { swatch.click(); await Promise.resolve() })
      const popoverThumb = document.querySelector<HTMLElement>('.property-color-area > i')!
      expect(popoverThumb).not.toBeNull()
      expect(popoverThumb.style.left).toContain('clamp(')
      expect(popoverThumb.style.left).toContain('8px')
      expect(popoverThumb.style.left).toContain('calc(100% - 8px)')
      expect(popoverThumb.style.top).toContain('clamp(')
      expect(popoverThumb.style.top).toContain('8px')
      expect(popoverThumb.style.top).toContain('calc(100% - 8px)')

      await act(async () => {
        root!.render(
          <SketchAssetSpectrum
            color={{ hex: '#000000', bytes: [0, 0, 0], channels: [0, 0, 0], percent: 100, alpha: 1, space: 'srgb' }}
            disabled={false}
            en={true}
            commit={() => true}
          />,
        )
      })
      const assetThumb = host!.querySelector<HTMLElement>('.asset-spectrum .property-color-area > i')!
      expect(assetThumb).not.toBeNull()
      expect(assetThumb.style.left).toContain('clamp(')
      expect(assetThumb.style.left).toContain('calc(100% - 8px)')
      expect(assetThumb.style.top).toContain('clamp(')
      expect(assetThumb.style.top).toContain('calc(100% - 8px)')
    } finally {
      editor.dispose()
    }
  })
})

describe('#4661 Sketch prototype preview display mode select and sequential frame naming', () => {
  test('sketch-prototyping.css scopes icon button grid rule away from .app-select-trigger and preserves single-line inline-flex', () => {
    expect(sketchPrototypingCss).toMatch(/\.prototype-native header button:not\(\.app-select-trigger\)/)
    expect(sketchPrototypingCss).not.toMatch(/\.prototype-native header button,/m)
    expect(sketchPrototypingCss).toMatch(/\.prototype-native \.prototype-player > header > \.app-select\.prototype-display-select\s*\{[^}]*width:\s*auto;\s*min-width:\s*max-content;/)
    expect(sketchPrototypingCss).toMatch(/\.prototype-native \.prototype-player > header > \.app-select \.app-select-trigger\s*\{[^}]*display:\s*inline-flex;[^}]*padding:\s*0 8px;/)
  })

  test('AppSelect renders clean label on trigger and separate trailing shortcut badge inside listbox options', async () => {
    await act(async () => {
      root!.render(
        <AppSelect
          ariaLabel="显示模式"
          triggerTestId="display-trigger"
          menuTestId="display-menu"
          value="fit"
          options={[
            { value: 'fit', label: '适应窗口', shortcut: '⇧0' },
            { value: 'width', label: '填满宽度', shortcut: '⇧1' },
            { value: 'actual', label: '实际大小', shortcut: 'Z' },
          ]}
          onChange={() => {}}
        />,
      )
    })
    const trigger = host!.querySelector<HTMLButtonElement>('[data-testid="display-trigger"]')!
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('适应窗口')
    expect(trigger.textContent).not.toContain('⇧0')

    await act(async () => { trigger.click() })
    const menu = document.querySelector<HTMLElement>('[data-testid="display-menu"]')!
    const firstOption = menu.querySelector<HTMLButtonElement>('[data-value="fit"]')!
    expect(firstOption.querySelector('.app-select-option-label')?.textContent).toBe('适应窗口')
    expect(firstOption.querySelector('.app-select-shortcut')?.textContent).toBe('⇧0')
  })

  test('nextUniqueSketchFrameName generates sequential per-page Sketch frame names without colliding across pages', () => {
    const doc = blank('Frames')
    const page1 = doc.pages[0]
    const page2 = { id: 'p2', name: 'Page 2', children: [] as string[], background: '#ffffff' }
    doc.pages.push(page2)

    expect(nextUniqueSketchFrameName(doc, page1.id, '画框')).toBe('画框')
    const f1 = node('frame', 0, 0, 100, 100); f1.name = '画框'
    doc.nodes[f1.id] = f1; page1.children.push(f1.id)
    expect(nextUniqueSketchFrameName(doc, page1.id, '画框')).toBe('画框 2')
    expect(nextUniqueSketchFrameName(doc, page2.id, '画框')).toBe('画框')

    const f2 = node('frame', 120, 0, 100, 100); f2.name = '画框 2'
    doc.nodes[f2.id] = f2; page1.children.push(f2.id)
    expect(nextUniqueSketchFrameName(doc, page1.id, '画框')).toBe('画框 3')

    // English naming sequence.
    const e1 = node('frame', 0, 0, 100, 100); e1.name = 'Frame'
    doc.nodes[e1.id] = e1; page2.children.push(e1.id)
    expect(nextUniqueSketchFrameName(doc, page2.id, 'Frame')).toBe('Frame 2')
  })
})

describe('#4662 Part 1 Sketch inspector details, boolean terminology and frame-edge labels', () => {
  test('sketch-workspace.css widens Sketch multi-fill opacity column while Figma styles.css also reserves 56px for 100% (#6193)', () => {
    expect(sketchWorkspaceCss).toMatch(/\.inspector \.multi-fill-row\s*\{[^}]*grid-template-columns:\s*16px minmax\(52px, 1fr\) minmax\(56px, 60px\) auto auto;/)
    expect(stylesCss).toContain('.multi-fill-row { display: grid; grid-template-columns: 16px minmax(56px, 1fr) minmax(0, 56px) auto auto; gap: 2px; align-items: center; min-height: 28px; margin-top: 4px; }')
  })

  test('booleanOperationLabel returns Sketch Chinese terms in Sketch mode and preserves Figma terms in Figma mode', () => {
    expect(booleanOperationLabel('union', 'zh-CN', 'sketch')).toBe('合并')
    expect(booleanOperationLabel('subtract', 'zh-CN', 'sketch')).toBe('减去')
    expect(booleanOperationLabel('intersect', 'zh-CN', 'sketch')).toBe('交集')
    expect(booleanOperationLabel('exclude', 'zh-CN', 'sketch')).toBe('差集')

    expect(booleanOperationLabel('union', 'zh-CN', 'figma')).toBe('联集')
    expect(booleanOperationLabel('intersect', 'zh-CN', 'figma')).toBe('相交')
    expect(booleanOperationLabel('exclude', 'zh-CN', 'figma')).toBe('排除')
  })

  test('English Sketch inspector renders distinct X/Y and R/B frame-edge labels without hiding .number-scrub text', async () => {
    expect(sketchWorkspaceCss).not.toMatch(/\.geometry-position:has\(\+ \.geometry-frame-edges\), \.geometry-frame-edges\s*\{[^}]*font-size:\s*0/)
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Edge Labels')
    const frame = node('frame', 0, 0, 400, 300)
    const box = node('rectangle', 40, 50, 100, 80)
    frame.children = [box.id]
    doc.nodes = { [frame.id]: frame, [box.id]: box }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      editor.select([box.id])
      await act(async () => { root!.render(<Inspector editor={editor} />) })
      const edgeFieldset = host!.querySelector<HTMLElement>('.geometry-frame-edges')!
      expect(edgeFieldset).not.toBeNull()
      const captions = [...edgeFieldset.querySelectorAll('.number-scrub')].map(el => el.textContent)
      expect(captions).toEqual(['R', 'B'])
      expect(edgeFieldset.querySelector('input[aria-label="Distance to right"]')).not.toBeNull()
      expect(edgeFieldset.querySelector('input[aria-label="Distance to bottom"]')).not.toBeNull()

      // Switch to Chinese: localized right/bottom edge labels preserved.
      await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
      const zhCaptions = [...host!.querySelectorAll('.geometry-frame-edges .number-scrub')].map(el => el.textContent)
      expect(zhCaptions).toEqual(['右', '下'])
      expect(host!.querySelector('input[aria-label="距画框右边"]')).not.toBeNull()
    } finally {
      editor.dispose()
    }
  })

  test('Sketch Blur header has single + Add entry and Sketch Boolean hides redundant combobox for standard ops', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Single Entry')
    doc.schemaVersion = 4
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('ellipse', 30, 30, 80, 80)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = new Editor(doc)
    try {
      editor.select([a.id])
      await act(async () => { root!.render(<Inspector editor={editor} />) })
      expect(host!.querySelector('button[aria-label="添加模糊"]')).toBeNull()
      expect(host!.querySelector('button.app-select-trigger[aria-label="添加效果"]')).not.toBeNull()

      await act(async () => {
        editor.select([a.id, b.id])
        dispatchEditorCommand(editor, 'boolean-union')
        root!.render(<Inspector editor={editor} />)
      })
      const boolSection = host!.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')!
      expect(boolSection.querySelector('button[role="combobox"]')).toBeNull()
      expect([...boolSection.querySelectorAll('.boolean-op-strip button')].map(btn => btn.textContent)).toEqual([
        '合并', '减去', '交集', '差集',
      ])
    } finally {
      editor.dispose()
    }
  })
})

describe('#4662 Part 2 Large-document performance & multi-page/multi-doc cache governance', () => {
  test('whole-document paperDocument preserves identical DesignDocument reference across 34 Sketch pages and keeps exact prepared JSON', () => {
    const raw = blank('34 Pages')
    raw.schemaVersion = 32
    const pageIds = Array.from({ length: 34 }, () => uid())
    raw.pages = pageIds.map((id, i) => {
      const r = node('rectangle', i * 10, 0, 50, 50)
      raw.nodes[r.id] = r
      return { id, name: `Page ${i + 1}`, children: [r.id], background: '#ffffff' }
    })
    // Give page 5 an explicit authored color; paper projection must never overwrite it.
    setSketchPageColor(raw, pageIds[5], { enabled: true, color: '#223344' })

    const editor = new Editor(blank())
    try {
      editor.load(prepareDocument(raw))
      const authored = editor.state.doc
      const p0 = paperDocument(authored, pageIds[0], '#f5f5f5')
      const p15 = paperDocument(authored, pageIds[15], '#f5f5f5')
      const p33 = paperDocument(authored, pageIds[33], '#f5f5f5')

      // All 34 pages share ONE projected document identity -> zero PageResidencyCache resets!
      expect(p0).toBe(p15)
      expect(p0).toBe(p33)
      expect(p0.pages[0].background).toBe('#f5f5f5')
      expect(p0.pages[33].background).toBe('#f5f5f5')
      expect(p0.pages[5].background).toBe('#223344')

      // Prepared JSON projection matches compact wire JSON byte-for-byte without stringifying p0.
      const expectedExact = serializeDocumentJson(p0)
      const stringify = vi.spyOn(JSON, 'stringify')
      const derived = currentPreparedDocumentJson(p0)
      expect(derived).toBe(expectedExact)
      expect(stringify.mock.calls.some(([arg]) => arg === p0)).toBe(false)

      // Certified flat schema-32 document & its paper projection skip re-serialization in kernelSpatialDocument.
      stringify.mockClear()
      expect(kernelSpatialDocument(authored)).toBe(authored)
      expect(kernelSpatialDocument(p0)).toBe(p0)
      expect(stringify.mock.calls.some(([arg]) => arg === authored || arg === p0)).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  test('CanvasSceneSnapshots reuses immutable pages via bounded 8-page LRU while still revoking borrows on page ABA', () => {
    const raw = blank('12 Pages')
    const pageIds = Array.from({ length: 12 }, () => uid())
    raw.pages = pageIds.map((id, i) => {
      const r = node('rectangle', i * 20, 0, 40, 40)
      raw.nodes[r.id] = r
      return { id, name: `Page ${i}`, children: [r.id], background: '#ffffff' }
    })
    const editor = new Editor(blank())
    try {
      editor.load(prepareDocument(raw))
      const doc = editor.state.doc
      const store = new CanvasSceneSnapshots()

      // Visit page 0, take borrow, switch to page 1, switch back to page 0.
      store.begin(editor, editor.sessionGeneration, pageIds[0], true)
      const snap0 = store.currentScene(doc, pageIds[0])
      const borrow0 = store.borrowCurrentScene(doc, pageIds[0], editor.sessionGeneration)!
      expect(borrow0.entriesFor(doc, pageIds[0], editor.sessionGeneration)).toBe(snap0.entries)

      store.begin(editor, editor.sessionGeneration, pageIds[1], true)
      const snap1 = store.currentScene(doc, pageIds[1])
      expect(snap1).not.toBe(snap0)

      store.begin(editor, editor.sessionGeneration, pageIds[0], true)
      const snap0Again = store.currentScene(doc, pageIds[0])
      expect(snap0Again).toBe(snap0)
      // Old borrow must STILL be revoked after page ABA!
      expect(borrow0.entriesFor(doc, pageIds[0], editor.sessionGeneration)).toBeUndefined()

      // Sweep 10 more pages -> oldest evicted beyond 8-page LRU cap.
      for (let i = 2; i < 12; i++) {
        store.begin(editor, editor.sessionGeneration, pageIds[i], true)
        store.currentScene(doc, pageIds[i])
      }
      store.begin(editor, editor.sessionGeneration, pageIds[0], true)
      expect(store.currentScene(doc, pageIds[0])).not.toBe(snap0)

      // clearInactivePages drops cached pages cleanly on memory reclaim.
      store.begin(editor, editor.sessionGeneration, pageIds[11], true)
      const snap11 = store.currentScene(doc, pageIds[11])
      store.begin(editor, editor.sessionGeneration, pageIds[10], true)
      store.currentScene(doc, pageIds[10])
      store.clearInactivePages()
      store.begin(editor, editor.sessionGeneration, pageIds[11], true)
      expect(store.currentScene(doc, pageIds[11])).not.toBe(snap11)
    } finally {
      editor.dispose()
    }
  })

  test('maskCropBySibling scopes to active page and LayerRowsCache caches Sketch<->Figma mode & page switches per doc', () => {
    const doc = blank('Layers Perf')
    const page1 = doc.pages[0]
    const page2 = { id: 'page-2', name: 'Page 2', children: [] as string[], background: '#ffffff' }
    doc.pages.push(page2)

    const mask1 = node('rectangle', 0, 0, 100, 100); mask1.mask = true
    const crop1 = node('rectangle', 10, 10, 50, 50)
    const mask2 = node('rectangle', 0, 0, 100, 100); mask2.mask = true
    const crop2 = node('rectangle', 10, 10, 50, 50)
    const frame1 = node('frame', 0, 0, 200, 200); frame1.children = [mask1.id, crop1.id]
    const frame2 = node('frame', 0, 0, 200, 200); frame2.children = [mask2.id, crop2.id]
    const text1 = node('text', 0, 0, 80, 24); text1.text = 'Hello'; text1.textStyle = defaultTextStyle()
    frame1.children.push(text1.id)
    doc.nodes = {
      [frame1.id]: frame1, [mask1.id]: mask1, [crop1.id]: crop1, [text1.id]: text1,
      [frame2.id]: frame2, [mask2.id]: mask2, [crop2.id]: crop2,
    }
    page1.children = [frame1.id]
    page2.children = [frame2.id]

    // Active-page scoped maskCropBySibling scans only page1.
    const page1Crops = maskCropBySibling(doc, page1.id)
    expect(page1Crops.has(crop1.id)).toBe(true)
    expect(page1Crops.has(crop2.id)).toBe(false)
    // Whole-doc fallback (omitted pageId) still scans all pages.
    expect(maskCropBySibling(doc).has(crop2.id)).toBe(true)

    // LayerRowsCache reuses rows across Sketch <-> Figma toggle and page1 <-> page2 switches.
    const cache = new LayerRowsCache()
    const sketchExp = { rootFramesOpen: true, overrides: new Map<string, boolean>() }
    const figmaExp = { rootFramesOpen: false, overrides: new Map<string, boolean>() }

    const sRows1 = cache.read(doc, page1.id, sketchExp, '', false)
    const fRows1 = cache.read(doc, page1.id, figmaExp, '', true)
    const sRows2 = cache.read(doc, page2.id, sketchExp, '', false)
    expect(cache.stats.builds).toBe(3)

    // Returning to previous modes & pages hits LRU with zero extra builds.
    expect(cache.read(doc, page1.id, sketchExp, '', false)).toBe(sRows1)
    expect(cache.read(doc, page1.id, figmaExp, '', true)).toBe(fRows1)
    expect(cache.read(doc, page2.id, sketchExp, '', false)).toBe(sRows2)
    expect(cache.stats.builds).toBe(3)
  })
})
