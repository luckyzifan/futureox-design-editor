import {figmaSliceIncludesPageBackground, selectionHasUnboundedColor, sliceExportTarget} from './export-metadata'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import {interfacePreference} from './interface-preference'
import {assertClipboardSize} from './clipboard-adapter'
import { desktopBridge } from './desktop'
import { commitExportEdits, ExportOwner } from './export-ownership'
import { sketchCssAttributes } from './automation/export'
import { applyAncestorScaleForDevCss } from './dev-handoff'
import { allParents } from './geometry'
import { bytesToDataUrl, readBlobBytes } from './shared/encoding'
const active = new WeakMap<Editor, ExportOwner>()
function allowsSdrClipboard(doc: DesignDocument, pageId: string, selected: readonly string[]) {
  if (!doc.colorManagement) return true
  if (doc.colorManagement.documentSpace !== 'srgb' && doc.colorManagement.documentSpace !== 'display-p3') return false
  return !selectionHasUnboundedColor(doc, pageId, selected)
}

export function cancelClipboardAsset(editor: Editor) {
  const owner = active.get(editor)
  if (!owner) return
  active.delete(editor)
  owner.dispose()
}

const ALL_LAYERS_CSS_MAX_NODES = 500

function collectSubtreeNodeIds(doc: DesignDocument, roots: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const walk = (id: string) => {
    if (out.length >= ALL_LAYERS_CSS_MAX_NODES || seen.has(id)) return
    const item = doc.nodes[id]
    if (!item || !item.visible) return
    seen.add(id)
    out.push(id)
    for (const childId of item.children) walk(childId)
  }
  for (const id of roots) walk(id)
  return out
}

function findAnimationClipForSelection(doc: DesignDocument, pageId: string, selection: readonly string[]) {
  const clips = (doc.animations ?? []).filter(clip => clip.pageId === pageId)
  if (!clips.length) return undefined
  const subtree = new Set(collectSubtreeNodeIds(doc, selection))
  return clips.find(clip => clip.tracks.some(track => subtree.has(track.nodeId))) ?? clips[0]
}

const ANIMATED_SVG_NOTICE = {
  en: {
    copied: 'Copied Animated SVG (SMIL).',
    missing: 'No animation clip on this page to copy as Animated SVG.',
    cssAll: (count: number) => `Copied CSS for ${count} layer${count === 1 ? '' : 's'}.`,
  },
  'zh-CN': {
    copied: '已复制动态 SVG（SMIL）。',
    missing: '当前页面没有可复制为动态 SVG 的动效片段。',
    cssAll: (count: number) => `已复制全部 ${count} 个图层的 CSS。`,
  },
} as const

export async function copySelectionAsset(editor: Editor, format: 'png'|'svg'|'css'|'css-all'|'animated-svg'|'html'|'tailwind'|'swiftui'|'compose', signal?: AbortSignal) {
  if (signal?.aborted) return
  if (!commitExportEdits(editor)) return
  if (!editor.state.selection.length) throw new Error('请选择要复制的图层')
  const { locale, uiMode } = interfacePreference.getSnapshot()
  const en = locale === 'en'
  if (format === 'png' && !allowsSdrClipboard(editor.state.doc, editor.state.page, editor.state.selection))
    throw new Error(en ? 'Use color-managed PNG export to keep the original HDR or extended values.'
      : '请使用保留色彩配置的 PNG 导出，以保留原始 HDR 或扩展色值。')
  cancelClipboardAsset(editor)
  const owner=new ExportOwner();active.set(editor,owner);owner.activate(editor)
  const cancel = () => { if (active.get(editor) === owner) active.delete(editor); owner.dispose() }
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) { signal.removeEventListener('abort', cancel); cancel(); return }
  const request=owner.begin(editor,`clipboard:${format}`)
  if (!request) { signal?.removeEventListener('abort', cancel); cancel(); return }
  try {
    if (format === 'html') {
      const [{ exportDesignCode }, { formatHtmlCssSnippet }] = await Promise.all([
        import('./automation/export'),
        import('./html-handoff-utils'),
      ])
      const en = interfacePreference.getSnapshot().locale === 'en'
      if (!request.isCurrent()) return
      const scaledDoc = applyAncestorScaleForDevCss(request.document, request.selection, allParents(request.document))
      const result = exportDesignCode(scaledDoc, { pageId: request.page, nodeIds: [...request.selection], maxNodes: 500 })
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
    if (format === 'css' || format === 'css-all') {
      const current = () => request.isCurrent() && interfacePreference.getSnapshot().uiMode === uiMode
      if (!current()) return
      const targetIds = format === 'css-all'
        ? collectSubtreeNodeIds(request.document, request.selection)
        : [...request.selection]
      let text: string
      let warnings: readonly { code: string }[] = []
      if (format === 'css-all') {
        const ids = targetIds.length ? targetIds : [...request.selection]
        const parents = allParents(request.document)
        const parts: string[] = []
        for (const id of ids) {
          const scaledDoc = applyAncestorScaleForDevCss(request.document, [id], parents)
          const single = sketchCssAttributes(scaledDoc, request.page, [id], { includeLayoutDimensions: true })
          if (single.text.trim()) parts.push(single.text.trim())
        }
        text = parts.join('\n\n')
      } else {
        const ids = targetIds.length ? targetIds : [...request.selection]
        const scaledDoc = applyAncestorScaleForDevCss(request.document, ids, allParents(request.document))
        const single = sketchCssAttributes(
          scaledDoc,
          request.page,
          ids,
          { includeLayoutDimensions: uiMode === 'figma' },
        )
        text = single.text
        warnings = single.warnings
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
        if (format === 'css-all') {
          editor.notify(ANIMATED_SVG_NOTICE[locale].cssAll(targetIds.length || request.selection.length), { key: 'codeCopied', format: 'css-all' })
        } else {
          editor.notify(cssCopyNotice(warnings.map(w => w.code), en), { key: 'codeCopied', format: 'css' })
        }
      }
      return
    }
    if (format === 'animated-svg') {
      const current = () => request.isCurrent()
      if (!current()) return
      const clip = findAnimationClipForSelection(request.document, request.page, request.selection)
      if (!clip) {
        editor.notify(ANIMATED_SVG_NOTICE[locale].missing, { key: 'animatedSvgUnavailable' })
        return
      }
      const { exportAnimationSvgSmil } = await import('./animation-export')
      if (!current()) return
      const svg = exportAnimationSvgSmil(request.document, clip).svg
      assertClipboardSize(svg)
      if (!current()) return
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({ svg, text: svg })
        if (result.status !== 'ok') throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      } else {
        if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
        await navigator.clipboard.writeText(svg)
      }
      if (current()) editor.notify(ANIMATED_SVG_NOTICE[locale].copied, { key: 'codeCopied', format: 'animated-svg' })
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
    const batch = managedPng
      ? await abortable(exportRasterBatch(request.document, request.page, [2], target,
        { space: 'srgb', toneMap: 'clip' }, request.signal, 'clipboard-png'), request.signal)
      : undefined
    let asset = managedPng
      ? batch?.[0]
      : format === 'svg'
        ? await abortable(exportImage(request.document, request.page, format, 1, undefined, request.signal, target, { svgIncludeId: true }), request.signal)
          .catch(async error => {
            if (request.signal?.aborted) throw error
            try {
              const { compatibleSketchSvg } = await import('./export')
              return compatibleSketchSvg(request.document, request.page, target, 1, 'none', true)
            } catch { throw error }
          })
        : await abortable(exportImage(request.document, request.page, format, format === 'png' ? 2 : 1, undefined, request.signal, target), request.signal)
    if (!request.isCurrent()) throw new Error('复制已取消：文档或选区已变化')
    if (!asset) throw new Error('复制已取消：文档或选区已变化')
    const { blob } = asset
    const svg = format === 'svg' ? await readBlobText(blob, request.signal) : undefined
    if (!request.isCurrent()) throw new Error('复制已取消：文档或选区已变化')
    if (format === 'svg' && svg === undefined) throw new Error('复制已取消：文档或选区已变化')
    const payload = svg !== undefined ? {svg, text:svg} : {image:await dataUrl(blob, signal)}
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
  } catch (error) {
    if (signal?.aborted) return
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    owner.dispose()
    if(active.get(editor)===owner)active.delete(editor)
  }
}
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise
  if (signal.aborted) {
    void promise.then(() => undefined, () => undefined)
    return Promise.resolve(undefined)
  }
  return new Promise<T | undefined>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      resolve(undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}
async function readBlobText(blob: Blob, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('复制已取消')
  if (typeof blob.text === 'function') {
    const text = await abortable(blob.text(), signal)
    if (signal?.aborted || text === undefined) throw new Error('复制已取消')
    return text
  }
  const bytes = await abortable(readBlobBytes(blob), signal)
  if (signal?.aborted || bytes === undefined) throw new Error('复制已取消')
  return new TextDecoder().decode(bytes)
}
async function dataUrl(blob: Blob, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('复制已取消')
  if(blob.size>24*1024*1024) throw new Error('剪贴板图像超过大小限制，请使用 PNG 导出')
  const bytes = await abortable(readBlobBytes(blob), signal)
  if (signal?.aborted || bytes === undefined) throw new Error('复制已取消')
  return bytesToDataUrl(bytes, 'image/png')
}

/** Generate cross-app clipboard representations (vector SVG + 2× PNG) for
 * normal ⌘C/⌘X in both Figma and Sketch modes so pasting into Figma Desktop,
 * Keynote, Slack, Preview, or browsers yields crisp vector or 2× bitmap art
 * while keeping internal `forma` lossless (#3146, #4678). */
export async function renderSketchClipboardRepresentations(
  doc: DesignDocument,
  pageId: string,
  selection: readonly string[],
  signal?: AbortSignal,
): Promise<{ svg?: string; image?: string }> {
  if (!selection.length || signal?.aborted) return {}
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
    if (signal?.aborted) return {}
    const { createExportSession } = await import('./export')
    if (signal?.aborted) return {}
    // SVG and PNG describe one immutable clipboard revision. Reuse its
    // prepared page and release the worker after both representations.
    const session = signal ? createExportSession(doc, signal) : createExportSession(doc)
    try {
      try {
        if (signal?.aborted) return {}
        const svgAsset = await abortable(session.exportImage(pageId, 'svg', 1, undefined, target), signal)
        if (signal?.aborted) return {}
        if (svgAsset) {
          const svgText = await readBlobText(svgAsset.blob, signal)
          if (signal?.aborted) return {}
          if (svgText && svgText.length <= 8 * 1024 * 1024) svg = svgText
        }
      } catch { /* SVG is best-effort alongside internal forma */ }
      if (signal?.aborted) return {}
      if (allowsSdrClipboard(doc, pageId, selection)) {
        try {
          if (signal?.aborted) return {}
          const managedPng = !!doc.colorManagement
          const pngAsset = managedPng
            ? (await abortable(session.exportRasterBatch(pageId, [2], target, { space: 'srgb', toneMap: 'clip' }, 'clipboard-png'), signal))?.[0]
            : await abortable(session.exportImage(pageId, 'png', 2, undefined, target), signal)
          if (signal?.aborted) return {}
          if (pngAsset?.blob && pngAsset.blob.size > 0 && pngAsset.blob.size <= 16 * 1024 * 1024) {
            image = await dataUrl(pngAsset.blob, signal)
          }
        } catch { /* 2× PNG is best-effort alongside internal forma */ }
      }
    } finally { session.dispose() }
  } catch { /* ignore if export module unavailable */ }
  if (signal?.aborted) return {}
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
