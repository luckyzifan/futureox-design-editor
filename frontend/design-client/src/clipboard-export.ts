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
import { isEffectivelyHidden } from './layer-lock'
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

function collectSubtreeNodeIds(doc: DesignDocument, roots: readonly string[], limit = ALL_LAYERS_CSS_MAX_NODES): string[] {
  const seen = new Set<string>()
  const parents = allParents(doc)
  const pending = roots.filter(id => !isEffectivelyHidden(doc, id, parents)).reverse()
  while (pending.length && seen.size < limit) {
    const id = pending.pop()
    if (!id || seen.has(id)) continue
    const item = doc.nodes[id]
    if (!item?.visible) continue
    seen.add(id)
    for (let i = item.children.length - 1; i >= 0; i--) pending.push(item.children[i])
  }
  return [...seen]
}

function findAnimationClipForSelection(doc: DesignDocument, pageId: string, selection: readonly string[]) {
  if (!doc.animations?.length) return
  const subtree = new Set(collectSubtreeNodeIds(doc, selection, Infinity))
  const selected = (track: { nodeId: string }) => subtree.has(track.nodeId)
  for (const clip of doc.animations) {
    if (clip.pageId !== pageId) continue
    const unsupported = clip.motion?.pathTrims?.some(selected) || clip.motion?.textAnimations?.some(selected)
    if (unsupported || clip.tracks.some(selected)) return { clip, unsupported }
  }
}

const CLIPBOARD_NOTICE = {
  en: {
    copied: 'Copied Animated SVG (SMIL).',
    missing: 'No animation clip found for the selected layers.',
    unsupported: 'SVG SMIL cannot preserve path trims or text animations. Use video export for this selection.',
    hidden: 'Select a visible layer to copy CSS.',
    cancelled: 'Copy cancelled.',
    changed: 'Copy cancelled because the document or selection changed.',
    oversized: 'The image exceeds the clipboard limit. Export a PNG instead.',
    cssAll: (count: number) => `Copied CSS for ${count} layer${count === 1 ? '' : 's'}.`,
  },
  'zh-CN': {
    copied: '已复制动态 SVG（SMIL）。',
    missing: '所选图层没有可复制为动态 SVG 的动效片段。',
    unsupported: 'SVG SMIL 无法保留路径修剪或文字动画，请将此选区导出为视频。',
    hidden: '请选择可见图层以复制 CSS。',
    cancelled: '复制已取消',
    changed: '复制已取消：文档或选区已变化',
    oversized: '剪贴板图像超过大小限制，请使用 PNG 导出',
    cssAll: (count: number) => `已复制全部 ${count} 个图层的 CSS。`,
  },
} as const

export async function copySelectionAsset(editor: Editor, format: 'png'|'svg'|'css'|'css-all'|'animated-svg'|'html'|'tailwind'|'swiftui'|'compose', signal?: AbortSignal) {
  if (signal?.aborted) return
  if (!commitExportEdits(editor)) return
  const { locale, uiMode } = interfacePreference.getSnapshot()
  const en = locale === 'en'
  const notice = CLIPBOARD_NOTICE[locale]
  if (!editor.state.selection.length) throw new Error(en ? 'Select a layer to copy.' : '请选择要复制的图层')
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
      if (!request.isCurrent()) return
      const scaledDoc = applyAncestorScaleForDevCss(request.document, request.selection, allParents(request.document))
      const result = exportDesignCode(scaledDoc, { pageId: request.page, nodeIds: [...request.selection], maxNodes: 500 })
      const text = formatHtmlCssSnippet(result)
      assertClipboardSize(text, en)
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
        if (!targetIds.length) {
          editor.notify(notice.hidden, { key: 'cssNoVisibleLayers' })
          return
        }
        const ids = targetIds
        const parents = allParents(request.document)
        const parts: string[] = []
        for (const id of ids) {
          const scaledDoc = applyAncestorScaleForDevCss(request.document, [id], parents)
          const single = sketchCssAttributes(scaledDoc, request.page, [id], { includeLayoutDimensions: true })
          if (single.text.trim()) parts.push(single.text.trim())
        }
        text = parts.join('\n\n')
      } else {
        const ids = targetIds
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
      assertClipboardSize(text, en)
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
          editor.notify(notice.cssAll(targetIds.length), { key: 'codeCopied', format: 'css-all' })
        } else {
          editor.notify(cssCopyNotice(warnings.map(w => w.code), en), { key: 'codeCopied', format: 'css' })
        }
      }
      return
    }
    if (format === 'animated-svg') {
      const current = () => request.isCurrent()
      if (!current()) return
      const match = findAnimationClipForSelection(request.document, request.page, request.selection)
      if (!match) {
        editor.notify(notice.missing, { key: 'animatedSvgUnavailable' })
        return
      }
      // The SMIL exporter explicitly omits trim and text effects. Preserve
      // the clipboard instead of writing an empty or unrelated animation.
      if (match.unsupported) {
        editor.notify(notice.unsupported, { key: 'animatedSvgUnsupportedMotion' })
        return
      }
      const { exportAnimationSvgSmil } = await import('./animation-export')
      if (!current()) return
      const svg = exportAnimationSvgSmil(request.document, match.clip).svg
      assertClipboardSize(svg, en)
      if (!current()) return
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({ svg, text: svg })
        if (result.status !== 'ok') throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      } else {
        if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
        await navigator.clipboard.writeText(svg)
      }
      if (current()) editor.notify(notice.copied, { key: 'codeCopied', format: 'animated-svg' })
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
      assertClipboardSize(text, en)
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
    const asset = managedPng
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
    if (!request.isCurrent() || !asset) throw new Error(notice.changed)
    const { blob } = asset
    const payload = format === 'svg'
      ? { svg: await readBlobText(blob, request.signal) }
      : { image: await dataUrl(blob, request.signal) }
    if (!request.isCurrent()) throw new Error(notice.changed)
    const native=desktopBridge()?.clipboard
    if(native) {
      const result=await native.write(payload.svg === undefined ? payload : { svg: payload.svg, text: payload.svg })
      if(result.status!=='ok') throw new Error(result.status==='cancelled'?notice.cancelled:result.message)
    } else if (payload.svg !== undefined) {
      if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      await navigator.clipboard.writeText(payload.svg)
    } else {
      if(!navigator.clipboard?.write || typeof ClipboardItem==='undefined') throw new Error(en ? 'Image copying is unavailable. Export a PNG instead.' : '当前浏览器不支持图像剪贴板，请使用 PNG 导出')
      await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
    }
    if(request.isCurrent()) editor.notify(managedPng
      ? (en ? 'Copied 2× PNG as 8-bit sRGB.' : '已复制 2× PNG（8 位 sRGB）。')
      : en ? (format === 'png' ? 'Copied 2× PNG.' : 'Copied SVG.') : `已复制 ${format.toUpperCase()}${format==='png'?'（2×）':''}`)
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
  if (signal?.aborted) throw new Error(CLIPBOARD_NOTICE[interfacePreference.getSnapshot().locale].cancelled)
  if (typeof blob.text === 'function') {
    const text = await abortable(blob.text(), signal)
    if (signal?.aborted || text === undefined) throw new Error(CLIPBOARD_NOTICE[interfacePreference.getSnapshot().locale].cancelled)
    return text
  }
  const bytes = await abortable(readBlobBytes(blob), signal)
  if (signal?.aborted || bytes === undefined) throw new Error(CLIPBOARD_NOTICE[interfacePreference.getSnapshot().locale].cancelled)
  return new TextDecoder().decode(bytes)
}
async function dataUrl(blob: Blob, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error(CLIPBOARD_NOTICE[interfacePreference.getSnapshot().locale].cancelled)
  if(blob.size>24*1024*1024) throw new Error(CLIPBOARD_NOTICE[interfacePreference.getSnapshot().locale].oversized)
  const bytes = await abortable(readBlobBytes(blob), signal)
  if (signal?.aborted || bytes === undefined) throw new Error(CLIPBOARD_NOTICE[interfacePreference.getSnapshot().locale].cancelled)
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
    const { createExportSession, compatibleSketchSvg } = await import('./export')
    if (signal?.aborted) return {}
    // SVG and PNG describe one immutable clipboard revision. Reuse its
    // prepared page and release the worker after both representations.
    const session = signal ? createExportSession(doc, signal) : createExportSession(doc)
    try {
      try {
        if (signal?.aborted) return {}
        let svgAsset
        try {
          svgAsset = await abortable(session.exportImage(pageId, 'svg', 1, undefined, target, { svgIncludeId: true }), signal)
        } catch {
          if (signal?.aborted) return {}
          svgAsset = compatibleSketchSvg(doc, pageId, target, 1, 'none', true)
        }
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
