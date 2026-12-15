// @ts-expect-error jsdom is a test-only dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { appendDroppedFiles } from './append-drop-files'
import { dispatchEditorCommand } from './editor-commands'
import { bindImportWarnings } from './import-warnings-bus'
import { ImportNotice, importWarningText } from './ImportNotice'
import { importFailureKind, importFailureText } from './import-failure-text'
import { LocalHome } from './LocalHome'
import { interfacePreference } from './interface-preference'
import { EMBEDDED_FONT_WARNING } from './svg-font-embedding'
import { EDITABLE_TEXT_WARNING } from './svg-editable-text'
import { export_fig_json } from './generated/design-kernel/design_kernel'
import { translateProfessional } from './professional-dialog-messages'

let dom: JSDOM
let host: HTMLDivElement | null = null
let root: Root | null = null
const editors: Editor[] = []

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage', 'DOMParser',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  host?.remove()
  host = null
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#2825-3: LocalHome single-error UX when selecting an image', () => {
  test('throwing image-needs-canvas error from onOpenFile shows ONE alert and NO conflicting cancel status notice', async () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const onOpenFile = vi.fn(async () => {
      throw new Error('请先打开画布，再导入图片')
    })
    await act(async () => {
      root!.render(
        <LocalHome
          source={{ kind: 'desktop-files', list: async () => [], open: async () => false }}
          ready
          currentName="Untitled"
          importError="请先打开画布，再导入图片"
          onResume={() => {}}
          onNew={async () => false}
          onOpenFile={onOpenFile}
          onSettings={() => {}}
        />,
      )
      await Promise.resolve()
    })
    const openBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('打开设计文件'))!
    await act(async () => { openBtn.click(); await Promise.resolve() })
    const alerts = host.querySelectorAll('[role="alert"]')
    const statuses = [...host.querySelectorAll('[role="status"]')].filter(el => el.textContent?.includes('取消'))
    expect(alerts).toHaveLength(1)
    expect(alerts[0].textContent).toContain('请先打开画布，再导入图片')
    expect(statuses).toHaveLength(0)
  })
})

describe('#2825-4 & #2825-6: Canvas SVG drop preserves warnings and reports skipped unsupported files', () => {
  test('appendDroppedFiles returns SVG warnings and includes skipped count in commit notice', async () => {
    const editor = new Editor(blank('drop-warnings'))
    editors.push(editor)
    const svgWithWarnings = new File([
      '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><image href="https://example.invalid/pic.png" width="60" height="40"/><foreignObject width="10" height="10"/></svg>',
    ], 'warned.svg', { type: 'image/svg+xml' })
    const result = await appendDroppedFiles(
      editor,
      [svgWithWarnings],
      { x: 20, y: 20 },
      async () => ({ uri: 'data:image/png;base64,AA==', width: 10, height: 10 }),
      undefined,
      2,
    )
    expect(result.status).toBe('committed')
    expect(result.count).toBe(1)
    expect(result.warnings).toContain('SVG 外链图片已替换为占位图层（未加载外部链接）')
    expect(result.warnings).toContain('已跳过不支持的 SVG foreignObject 内容')
    expect(editor.state.message).toContain('已导入 1 个图层；已跳过 2 个不支持的文件')
    expect(translateProfessional('已导入 1 个图层；已跳过 2 个不支持的文件', 'en')).toBe('Imported 1 layer; skipped 2 unsupported files.')
  })
})

describe('#2825-6: Clipboard SVG and Figma paste preserve warnings and run Figma font matching', () => {
  test('SVG clipboard paste forwards imported warnings through bindImportWarnings', async () => {
    const editor = new Editor(blank('paste-svg'))
    editors.push(editor)
    const reported: Array<{ documentId: string; warnings: string[] }> = []
    const unbind = bindImportWarnings(editor, report => reported.push(report))
    try {
      const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><image href="https://example.invalid/x.png" width="40" height="40"/></svg>'
      vi.stubGlobal('window', {
        ...dom.window,
        coreDesktop: {
          version: 1,
          clipboard: {
            read: async () => ({ status: 'ok', svg: svgPayload }),
          },
        },
      })
      await dispatchEditorCommand(editor, 'paste')
      expect(reported).toHaveLength(1)
      expect(reported[0].documentId).toBe(editor.state.doc.id)
      expect(reported[0].warnings).toContain('SVG 外链图片已替换为占位图层（未加载外部链接）')
    } finally {
      unbind()
    }
  })

  test('Figma clipboard paste runs bundled font matching and reports resulting font warnings', async () => {
    const sourceDoc = blank('fig-source')
    sourceDoc.schemaVersion = 4
    const txt = node('text', 0, 0, 120, 32)
    txt.name = 'Headline'
    txt.text = 'Hello Figma'
    sourceDoc.nodes[txt.id] = txt
    sourceDoc.pages[0].children = [txt.id]
    sourceDoc.designSystem = {
      collections: {}, activeModes: {}, variables: {}, styles: {}, libraries: {},
      fontSources: { [txt.id]: { style: 'NonExistentBrandFont Regular' } },
    }
    const figBytes = export_fig_json(JSON.stringify(sourceDoc))
    const figBase64 = Buffer.from(figBytes).toString('base64')

    const editor = new Editor(blank('paste-fig'))
    editors.push(editor)
    const reported: Array<{ documentId: string; warnings: string[] }> = []
    const unbind = bindImportWarnings(editor, report => reported.push(report))
    try {
      vi.stubGlobal('window', {
        ...dom.window,
        coreDesktop: {
          version: 1,
          clipboard: {
            read: async () => ({ status: 'ok', figma: figBase64 }),
          },
        },
      })
      await dispatchEditorCommand(editor, 'paste')
      expect(Object.keys(editor.state.doc.nodes).length).toBeGreaterThan(0)
      expect(reported.length).toBeGreaterThanOrEqual(1)
      expect(reported[0].warnings.some(w => /未捆绑|匹配|字体/.test(w))).toBe(true)
    } finally {
      unbind()
    }
  })
})

describe('#2825-6: Bidirectional ImportNotice and import-failure-text localization', () => {
  test('English ImportNotice translates all FIG font warnings, SVG blend/child/baseline/marker warnings, and PDF warnings with zero leaked CJK', async () => {
    const chineseWarnings = [
      '字体 Inter 的来源摘要 deadbeef1234 与随包文件不一致，不能把同名的另一个文件当成这份文字的字形或换行。文字已保留，显示用当前回退。',
      '字体 Inter SemiBold 没有同名文件，已用 Inter Bold 显示',
      '字体 ABeeZee Bold 没有同名随包文件。不能把 Regular 或 Italic 的换行当成这个请求的结果。文字已保留，显示用当前回退。',
      '字体 Acme Sans 未捆绑。许可 OFL-1.1，下载：https://example.invalid/acme',
      '字体 MissingPro 未捆绑，文字已保留，显示用当前回退。',
      '不支持的 SVG 混合模式 plus-lighter，已回退为 normal',
      'SVG 文本子节点 textPath 暂不支持，已跳过',
      'SVG 文本基线 dominant-baseline=central 已近似换算，请核对垂直位置',
      'SVG <marker> 端点标记已映射为内置描边端点，自定义尺寸或造型可能与原文件略有差异',
      'SVG 路径标记 <marker>（marker-mid）暂不能无损导入，已保留主路径',
      'PDF Helvetica 文字已转为可编辑文字，使用随包替代字体 Inter，字形和字距可能有差异',
      'PDF 中使用未支持字体、编码或绘制模式的文字未转换',
      'PDF 中未支持的剪裁、透明度模式、图形或图像指令未完整转换',
    ]
    for (const warning of chineseWarnings) {
      const en = importWarningText(warning, 'en')
      expect(en, warning).not.toBe(warning)
      expect(en, warning).not.toMatch(/[\u4e00-\u9fff]/)
    }

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'figma' })
      root!.render(<ImportNotice warnings={chineseWarnings} onClose={() => {}} />)
    })
    const items = [...host.querySelectorAll('li')].map(el => el.textContent ?? '')
    expect(items).toHaveLength(chineseWarnings.length)
    for (const text of items) {
      expect(text).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  test('Chinese ImportNotice translates English SVG warnings and FIG unresolved-style / variable-binding warnings', () => {
    const englishWarnings = [
      'Editable SVG imports its validated text model; unavailable font IDs use the built-in font. Visual equivalence is not guaranteed.',
      EDITABLE_TEXT_WARNING,
      EMBEDDED_FONT_WARNING,
      'FIG Card: unresolved shared style inheritFillStyleID',
      'FIG Button: variable bindings retained as source metadata, not executable',
    ]
    for (const warning of englishWarnings) {
      const zh = importWarningText(warning, 'zh-CN')
      expect(zh, warning).not.toBe(warning)
      expect(zh, warning).toMatch(/[\u4e00-\u9fff]/)
    }
    expect(importWarningText(englishWarnings[3], 'zh-CN')).toContain('Card')
    expect(importWarningText(englishWarnings[4], 'zh-CN')).toContain('Button')
  })

  test('importFailureText localizes non-Sketch Rust PDF/raster errors and desktop admission errors in zh-CN and en', () => {
    const cases: Array<[string, ReturnType<typeof importFailureKind>]> = [
      ['encrypted pdf documents are not supported', 'pdf-encrypted'],
      ['malformed pdf xref table', 'pdf-invalid'],
      ['High-precision bitmap requires a color-managed document; source bytes retained', 'raster-high-precision'],
      ['ICC source must be RGB or Gray; CMYK needs a matching decoder layout', 'raster-icc-unsupported'],
      ['ICC source must be CMYK for CMYK pixels; profile color space does not match decoder layout', 'raster-icc-unsupported'],
      ['Multi-page TIFF is not imported; only a single page is supported', 'raster-multipage-tiff'],
      ['BigTIFF is not a supported single-page TIFF', 'raster-bigtiff'],
      ['GIF bytes do not match the declared image type', 'raster-type-mismatch'],
      ['Image bytes do not match the declared type', 'raster-type-mismatch'],
      ['Invalid EXIF orientation value (expected 1 through 8)', 'raster-exif-invalid'],
      ['Selected image exceeds the 8 MB import limit', 'image-too-large'],
      ['Unsupported native file format', 'unsupported-native-format'],
      ['Application profile files cannot be opened directly', 'native-path-invalid'],
      ['The selected file path is invalid or cannot be opened. The current canvas has been preserved.', 'native-path-invalid'],
      ['Selected file exceeds the current working-memory allowance', 'file-too-large'],
    ]
    for (const [raw, expectedKind] of cases) {
      expect(importFailureKind(new Error(raw)), raw).toBe(expectedKind)
      const zhHome = importFailureText(raw, 'zh-CN', false)!
      const enHome = importFailureText(raw, 'en', false)!
      const zhCanvas = importFailureText(raw, 'zh-CN', true)!
      const enCanvas = importFailureText(raw, 'en', true)!
      expect(zhHome).toMatch(/[\u4e00-\u9fff]/)
      expect(zhCanvas).toMatch(/[\u4e00-\u9fff]/)
      expect(enHome).not.toMatch(/[\u4e00-\u9fff]/)
      expect(enCanvas).not.toMatch(/[\u4e00-\u9fff]/)
    }
    // Unclassified arbitrary messages stay undefined.
    expect(importFailureKind(new Error('some unrelated runtime note'))).toBeUndefined()
  })
})
