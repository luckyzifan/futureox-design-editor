import {boundedVectorColors, figmaSliceIncludesPageBackground, hasExtendedSketchPreview, sliceExportTarget} from './export-metadata'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import {interfacePreference} from './interface-preference'
import {assertClipboardSize} from './clipboard-adapter'
import { desktopBridge } from './desktop'
import { commitExportEdits, ExportOwner } from './export-ownership'
import { sketchCssAttributes } from './automation/export'
import { bytesToDataUrl, readBlobBytes } from './shared/encoding'
const active = new WeakMap<Editor, ExportOwner>()
function allowsSdrClipboard(doc: DesignDocument, selected: readonly string[]) {
  if (!doc.colorManagement) return true
  if (doc.colorManagement.documentSpace !== 'srgb' && doc.colorManagement.documentSpace !== 'display-p3') return false
  const seen = new Set<string>()
  const pending = [...selected]
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const node = doc.nodes[id]
    if (!node?.visible) continue
    if (!boundedVectorColors(node) || hasExtendedSketchPreview(doc, node)) return false
    for (const child of node.children) pending.push(child)
  }
  return true
}

export async function copySelectionAsset(editor: Editor, format: 'png'|'svg'|'css'|'html'|'tailwind'|'swiftui'|'compose') {
  if (!commitExportEdits(editor)) return
  if (!editor.state.selection.length) throw new Error('请选择要复制的图层')
  const { locale, uiMode } = interfacePreference.getSnapshot()
  const en = locale === 'en'
  if (format === 'png' && !allowsSdrClipboard(editor.state.doc, editor.state.selection))
    throw new Error(en ? 'Use color-managed PNG export to keep the original HDR or extended values.'
      : '请使用保留色彩配置的 PNG 导出，以保留原始 HDR 或扩展色值。')
  active.get(editor)?.dispose()
  const owner=new ExportOwner();active.set(editor,owner);owner.activate(editor)
  const request=owner.begin(editor,`clipboard:${format}`)
  if (!request) { owner.dispose(); active.delete(editor); return }
  try {
    if (format === 'html') {
      const [{ exportDesignCode }, { formatHtmlCssSnippet }] = await Promise.all([
        import('./automation/export'),
        import('./html-handoff-utils'),
      ])
      const en = interfacePreference.getSnapshot().locale === 'en'
      if (!request.isCurrent()) return
      const result = exportDesignCode(request.document, { pageId: request.page, nodeIds: [...request.selection], maxNodes: 500 })
      const text = formatHtmlCssSnippet(result)
      assertClipboardSize(text)
      if (!request.isCurrent()) return
      const native = desktopBridge()?.clipboard
      if (native) {
        const res = await native.write({ text })
        if (res.status !== 'ok') throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      } else {
        if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
        await navigator.clipboard.writeText(text)
      }
      if (request.isCurrent()) {
        editor.notify(en ? 'Copied HTML + CSS (approximate Flex/Grid handoff).' : '已复制 HTML + CSS（Flex/Grid 近似语义交付）。')
      }
      return
    }
    if (format === 'css') {
      const current = () => request.isCurrent() && interfacePreference.getSnapshot().uiMode === uiMode
      if (!current()) return
      const {text,warnings} = sketchCssAttributes(request.document,request.page,[...request.selection],{ includeLayoutDimensions: uiMode === 'figma' })
      assertClipboardSize(text)
      if (!current()) return
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({text})
        if (result.status !== 'ok') throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      } else {
        if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
        await navigator.clipboard.writeText(text)
      }
      if (current()) editor.notify(cssCopyNotice(warnings.map(w=>w.code),en))
      return
    }
    if (format === 'tailwind' || format === 'swiftui' || format === 'compose') {
      const current = () => request.isCurrent()
      if (!current()) return
      let text: string
      if (format === 'tailwind') {
        const { exportDesignTailwindHtml } = await import('./tailwind-handoff')
        if (!current()) return
        text = exportDesignTailwindHtml(request.document, {
          pageId: request.page,
          nodeIds: [...request.selection],
        }).snippet
      } else {
        const { generateDevCode } = await import('./dev-codegen')
        if (!current()) return
        text = generateDevCode(request.document, {
          pageId: request.page,
          nodeIds: [...request.selection],
          platform: format,
          unit: format === 'swiftui' ? 'pt' : 'dp',
        })
      }
      assertClipboardSize(text)
      if (!current()) return
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({ text })
        if (result.status !== 'ok') throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      } else {
        if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
        await navigator.clipboard.writeText(text)
      }
      if (current()) {
        const notices = {
          tailwind: { 'zh-CN': '已复制 Tailwind CSS HTML。', en: 'Copied Tailwind CSS HTML.' },
          swiftui: { 'zh-CN': '已复制 SwiftUI 代码。', en: 'Copied SwiftUI code.' },
          compose: { 'zh-CN': '已复制 Jetpack Compose 代码。', en: 'Copied Jetpack Compose code.' },
        } as const
        editor.notify(notices[format][locale], { key: 'codeCopied', format })
      }
      return
    }
    const { exportImage, exportRasterBatch } = await import('./export')
    const managedPng = format === 'png' && !!request.document.colorManagement
    const first = request.selection[0]
    const figmaMode = interfacePreference.getSnapshot().uiMode === 'figma'
    const firstNode = request.document.nodes[first]
    const slice = request.selection.length === 1 && firstNode?.kind === 'slice'
      ? sliceExportTarget(request.document, first) : undefined
    const target = slice
      ? (slice.kind === 'slice' && figmaSliceIncludesPageBackground(request.document, firstNode, figmaMode)
        ? { ...slice, includePageBackground: true }
        : slice)
      : {kind:'selection' as const, nodeIds:[...request.selection]}
    const { blob } = managedPng
      ? (await exportRasterBatch(request.document, request.page, [2], target,
        { space: 'srgb', toneMap: 'clip' }, request.signal, 'clipboard-png'))[0]
      : await exportImage(request.document, request.page, format, format === 'png' ? 2 : 1, undefined, request.signal, target)
    if (!request.isCurrent()) throw new Error('复制已取消：文档或选区已变化')
    const svg = format === 'svg' ? await blob.text() : undefined
    const payload = svg !== undefined ? {svg, text:svg} : {image:await dataUrl(blob)}
    if(!request.isCurrent()) throw new Error('复制已取消：文档或选区已变化')
    const native=desktopBridge()?.clipboard
    if(native) {
      const result=await native.write(payload)
      if(result.status!=='ok') throw new Error(result.status==='cancelled'?'复制已取消':result.message)
    } else if(format==='svg') await navigator.clipboard.writeText(payload.text!)
    else {
      if(!navigator.clipboard?.write || typeof ClipboardItem==='undefined') throw new Error('当前浏览器不支持图像剪贴板，请使用 PNG 导出')
      await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
    }
    if(request.isCurrent()) editor.notify(managedPng
      ? (en ? 'Copied 2× PNG as 8-bit sRGB.' : '已复制 2× PNG（8 位 sRGB）。')
      : `已复制 ${format.toUpperCase()}${format==='png'?'（2×）':''}`)
  } finally {owner.dispose();if(active.get(editor)===owner)active.delete(editor)}
}
async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return await blob.text()
  const bytes = await readBlobBytes(blob)
  return new TextDecoder().decode(bytes)
}
async function dataUrl(blob: Blob) {
  if(blob.size>24*1024*1024) throw new Error('剪贴板图像超过大小限制，请使用 PNG 导出')
  return bytesToDataUrl(await readBlobBytes(blob), 'image/png')
}

/** Generate cross-app clipboard representations (vector SVG + 2× PNG) for
 * normal ⌘C/⌘X in both Figma and Sketch modes so pasting into Figma Desktop,
 * Keynote, Slack, Preview, or browsers yields crisp vector or 2× bitmap art
 * while keeping internal `forma` lossless (#3146, #4678). */
export async function renderSketchClipboardRepresentations(
  doc: DesignDocument,
  pageId: string,
  selection: readonly string[],
): Promise<{ svg?: string; image?: string }> {
  if (!selection.length) return {}
  const figmaMode = interfacePreference.getSnapshot().uiMode === 'figma'
  const firstNode = doc.nodes[selection[0]]
  const slice = selection.length === 1 && firstNode?.kind === 'slice'
    ? sliceExportTarget(doc, selection[0])
    : undefined
  const target = slice
    ? (slice.kind === 'slice' && figmaSliceIncludesPageBackground(doc, firstNode, figmaMode)
      ? { ...slice, includePageBackground: true }
      : slice)
    : { kind: 'selection' as const, nodeIds: [...selection] }
  let svg: string | undefined
  let image: string | undefined
  try {
    const { createExportSession } = await import('./export')
    // SVG and PNG describe one immutable clipboard revision. Reuse its
    // prepared page and release the worker after both representations.
    const session = createExportSession(doc)
    try {
      try {
        const svgAsset = await session.exportImage(pageId, 'svg', 1, undefined, target)
        const svgText = await readBlobText(svgAsset.blob)
        if (svgText && svgText.length <= 8 * 1024 * 1024) svg = svgText
      } catch { /* SVG is best-effort alongside internal forma */ }
      if (allowsSdrClipboard(doc, selection)) {
        try {
          const managedPng = !!doc.colorManagement
          const pngAsset = managedPng
            ? (await session.exportRasterBatch(pageId, [2], target, { space: 'srgb', toneMap: 'clip' }, 'clipboard-png'))[0]
            : await session.exportImage(pageId, 'png', 2, undefined, target)
          if (pngAsset?.blob && pngAsset.blob.size > 0 && pngAsset.blob.size <= 16 * 1024 * 1024) {
            image = await dataUrl(pngAsset.blob)
          }
        } catch { /* 2× PNG is best-effort alongside internal forma */ }
      }
    } finally { session.dispose() }
  } catch { /* ignore if export module unavailable */ }
  return { ...(svg ? { svg } : {}), ...(image ? { image } : {}) }
}

/** Keep the generator's fidelity notices visible without copying warnings
 * into the CSS or exposing arbitrary remote URLs in a status line. */
export function cssCopyNotice(codes:string[],en:boolean) {
  const reasons = new Set<string>()
  for (const code of codes) {
    if (code === 'APPROXIMATE_HTML') continue
    const category = /GRADIENT|RADIAL/.test(code) ? ['渐变','gradients']
      : /TEXT|FONT/.test(code) ? ['文字','typography']
      : /IMAGE|ASSET/.test(code) ? ['图片','images']
      : /INTERACTION|PROTOTYPE/.test(code) ? ['交互','interactions']
      : /COLOR/.test(code) ? ['色彩','colors']
      : /SHAPE|GEOMETRY|MASK|REPEAT|CORNER/.test(code) ? ['图形','geometry']
      : /STROKE/.test(code) ? ['边框','borders']
      : /LAYOUT|PARENT/.test(code) ? ['布局','layout'] : ['效果','effects']
    reasons.add(category[en?1:0])
  }
  if (!reasons.size) return en ? 'Copied CSS attributes. Appearance may differ.' : '已拷贝 CSS 代码。显示效果可能与画布不同。'
  const list = [...reasons].join(en?', ':'、')
  return en ? `Copied CSS attributes. Some ${list} may differ or be omitted.` : `已拷贝 CSS 代码。部分${list}可能有差异或被省略。`
}
