import { desktopBridge, type DesktopClipboard } from './desktop'
import { base64ToBytes, bytesToDataUrl, readBlobBytes, utf8ByteLength } from './shared/encoding'
import { resourceLimits } from './resource-budget'

export const MAX_CLIPBOARD_BYTES = resourceLimits().maxClipboardPacketBytes
export const MAX_CLIPBOARD_IMAGE_BYTES = resourceLimits().maxFigImageBytes
export const CLIPBOARD_TEXT_PREFIX = 'FORMA-NODES-V1\n'
export const CLIPBOARD_FORMA_TYPE = 'web application/x-forma-nodes-v1'
const nativePngType = 'web application/x-forma-png-v1'
const priority = [CLIPBOARD_FORMA_TYPE, 'application/x-forma-nodes-v1', nativePngType, 'text/html', 'image/svg+xml', 'image/png', 'image/jpeg', 'image/webp', 'text/plain'] as const
const richTextPriority = [CLIPBOARD_FORMA_TYPE, 'application/x-forma-nodes-v1', nativePngType, 'text/html', 'text/rtf', 'image/svg+xml', 'image/png', 'image/jpeg', 'image/webp', 'text/plain'] as const
const figmaBufferRe = /(?:<!--|&lt;!--)\(figma\)([A-Za-z0-9+/=\s]+?)(?:\(\/figma\))?(?:-->|--&gt;)/
const figmaMetaRe = /(?:<!--|&lt;!--)\(figmeta\)([A-Za-z0-9+/=\s]+?)(?:\(\/figmeta\))?(?:-->|--&gt;)/
const base64Re = /^[A-Za-z0-9+/]+={0,2}$/

export function extractInlineSvg(html: string) {
  const tokens = /<!--|<\/?svg(?=[ \t\n\f\r/>])/gi
  let start = -1, depth = 0
  for (let match: RegExpExecArray | null; (match = tokens.exec(html));) {
    if (match[0] === '<!--') {
      const close = html.indexOf('-->', tokens.lastIndex)
      if (close === -1) return null
      tokens.lastIndex = close + 3
      continue
    }
    const closing = match[0][1] === '/'
    if (closing && !depth) continue
    if (start === -1) start = match.index
    let end = tokens.lastIndex, quote = ''
    for (; end < html.length; end++) {
      const ch = html[end]
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
    }
    if (end === html.length) return null
    tokens.lastIndex = end + 1
    if (closing) depth--
    else if (html[end - 1] !== '/') depth++
    if (!depth) {
      const svg = html.slice(start, end + 1)
      const rest = (html.slice(0, start) + html.slice(end + 1))
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(?:head|style|script)\b[^>]*>[\s\S]*?<\/(?:head|style|script)>/gi, '')
        .replace(/<(?:meta|link)\b[^>]*>/gi, '')
      if (/<(?:img|p|h[1-6]|article|section|main|nav|header|footer|ul|ol|li|table|tr|td|th|blockquote|pre|code|form)\b/i.test(rest)) {
        return null
      }
      const outsideText = rest.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      if (outsideText.length > 24) return null
      return svg
    }
  }
  return null
}

function extractHtmlClipboard(html: string): DesktopClipboard | { htmlSvg: string } | { htmlPng: string } | null {
  const graph = /data-forma-nodes=["']([A-Za-z0-9+/=]+)["']/.exec(html)?.[1]
  if (graph && graph.length % 4 !== 1 && base64Re.test(graph)) {
    return { forma: new TextDecoder().decode(base64ToBytes(graph)) }
  }
  const bufferMatch = figmaBufferRe.exec(html)
  if (bufferMatch) {
    const figma = bufferMatch[1].replace(/\s+/g, '')
    if (figma && figma.length % 4 !== 1 && base64Re.test(figma)) {
      const metaMatch = figmaMetaRe.exec(html)
      const figmaMeta = metaMatch?.[1].replace(/\s+/g, '')
      return figmaMeta && figmaMeta.length % 4 !== 1 && base64Re.test(figmaMeta)
        ? { figma, figmaMeta }
        : { figma }
    }
  }
  const svg = extractInlineSvg(html)
  if (svg !== null) return { htmlSvg: svg }
  const png = /data-forma-png=["']([A-Za-z0-9+/=]+)["']/.exec(html)?.[1]
  if (png && png.length % 4 !== 1 && base64Re.test(png)) return { htmlPng: png }
  return null
}

export function assertClipboardSize(value: string, en = false) {
  if (utf8ByteLength(value) <= MAX_CLIPBOARD_BYTES) return
  const limit = Math.round(MAX_CLIPBOARD_BYTES / 1024 / 1024)
  throw new Error(en ? `Clipboard content exceeds ${limit} MiB.` : `剪贴板内容超过 ${limit} MiB`)
}
function unsupported(error: unknown) { return error instanceof Error && error.name === 'NotSupportedError' }
async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text()
  if (typeof blob.arrayBuffer === 'function') return new TextDecoder().decode(await blob.arrayBuffer())
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : new TextDecoder().decode(reader.result as ArrayBuffer))
      reader.onerror = () => reject(reader.error ?? new Error('Blob decode failed'))
      reader.readAsText(blob)
    })
  }
  return ''
}
async function imageDataUrl(blob: Blob, mime: string) {
  if (blob.size > MAX_CLIPBOARD_IMAGE_BYTES) throw new Error(`剪贴板图像超过 ${Math.round(MAX_CLIPBOARD_IMAGE_BYTES / 1024 / 1024)} MiB`)
  return bytesToDataUrl(await readBlobBytes(blob), mime)
}

/** Read a single lossless representation. Never downgrade denied/invalid rich
 * content to text or an old in-memory copy. The document admission boundary
 * remains importClipboard/importSvg/image.decode in dispatchEditorCommand. */
export async function readEditorClipboard(options: { richText?: boolean } = {}): Promise<DesktopClipboard | null> {
  const native = desktopBridge()?.clipboard
  if (native) {
    const result = await native.read()
    if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '读取剪贴板已取消' : result.message)
    return result
  }
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (clipboard?.read) {
    let items: ClipboardItems
    try { items = await clipboard.read() }
    catch (error) { if (!unsupported(error)) throw error; return readTextOnly(clipboard) }
    if (items.length > 16) throw new Error('剪贴板项目过多')
    let htmlSvg: string | undefined
    let htmlPng: string | undefined
    let plainHtml: string | undefined
    let rtf: string | undefined
    let plainText: string | undefined
    const order = options.richText ? richTextPriority : priority
    for (const mime of order) {
      if ((mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp' || mime === 'text/plain') && htmlSvg) {
        return { svg: htmlSvg }
      }
      if (mime === 'text/plain' && htmlPng) return { image: `data:image/png;base64,${htmlPng}` }
      const item = items.find(item => item.types.includes(mime))
      if (!item) continue
      const blob = await item.getType(mime)
      if (blob.size > MAX_CLIPBOARD_BYTES) throw new Error(`剪贴板内容超过 ${Math.round(MAX_CLIPBOARD_BYTES / 1024 / 1024)} MiB`)
      // A MIME declaration must agree with the Blob; custom web types carry
      // their underlying type, so the exact custom type need not match.
      if (!mime.startsWith('web ') && blob.type && blob.type !== mime &&
          !(mime === 'text/rtf' && blob.type === 'application/rtf')) throw new Error('剪贴板 MIME 类型不一致')
      if (mime === nativePngType) {
        if (blob.type && !['image/png', 'application/x-forma-png-v1', nativePngType].includes(blob.type)) throw new Error('剪贴板 MIME 类型不一致')
        return { image: await imageDataUrl(blob, 'image/png'), pngScale: 2 }
      }
      if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp') {
        return { image: await imageDataUrl(blob, mime) }
      }
      const text = await blobText(blob); assertClipboardSize(text)
      if (mime === 'text/html') {
        const extracted = extractHtmlClipboard(text)
        if (!extracted) {
          if (options.richText) plainHtml = text
          continue
        }
        if ('htmlSvg' in extracted) { htmlSvg = extracted.htmlSvg; continue }
        if ('htmlPng' in extracted) { htmlPng = extracted.htmlPng; continue }
        return extracted
      }
      if (mime === 'text/rtf') { rtf = text; continue }
      if (mime === 'image/svg+xml') return { svg: text }
      if (mime === 'text/plain') {
        if (options.richText && (plainHtml !== undefined || rtf !== undefined)) { plainText = text; continue }
        return { text }
      }
      return { forma: text }
    }
    if (htmlSvg) return { svg: htmlSvg }
    if (htmlPng) return { image: `data:image/png;base64,${htmlPng}` }
    if (options.richText && (plainHtml !== undefined || rtf !== undefined || plainText !== undefined)) {
      return {
        ...(plainHtml !== undefined ? { html: plainHtml } : {}),
        ...(rtf !== undefined ? { rtf } : {}),
        ...(plainText !== undefined ? { text: plainText } : {}),
      }
    }
    // An available clipboard with no supported types must not revive a prior
    // internal copy. This differs deliberately from an unavailable API (null).
    if (items.length) throw new Error('剪贴板没有支持的图层、SVG、图片或文字格式')
    return {}
  }
  return readTextOnly(clipboard)
}
async function readTextOnly(clipboard: Pick<Clipboard, 'readText'> | undefined): Promise<DesktopClipboard | null> {
  if (!clipboard?.readText) return null
  const text = await clipboard.readText(); assertClipboardSize(text)
  return { text }
}

/** Keep interoperable text packets on browsers without custom-format support.
 * A permission denial never causes a second clipboard API attempt. */
export async function writeWebGraphClipboard(
  forma: string,
  extra?: { text?: string; svg?: string; image?: string },
) {
  assertClipboardSize(forma)
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  const text = CLIPBOARD_TEXT_PREFIX + forma
  assertClipboardSize(text)
  if (clipboard?.write && typeof ClipboardItem !== 'undefined' && ClipboardItem.supports?.(CLIPBOARD_FORMA_TYPE)) {
    const items: Record<string, Blob> = {
      [CLIPBOARD_FORMA_TYPE]: new Blob([forma], { type: 'application/x-forma-nodes-v1' }),
      'text/plain': new Blob([extra?.text !== undefined ? extra.text : text], { type: 'text/plain' }),
    }
    if (extra?.svg) {
      if (ClipboardItem.supports?.('image/svg+xml')) {
        items['image/svg+xml'] = new Blob([extra.svg], { type: 'image/svg+xml' })
      }
      items['text/html'] = new Blob([extra.svg], { type: 'text/html' })
    }
    if (extra?.image && /^data:image\/png;base64,/.test(extra.image)) {
      const b64 = extra.image.slice('data:image/png;base64,'.length)
      items['image/png'] = new Blob([base64ToBytes(b64)], { type: 'image/png' })
    }
    try {
      await clipboard.write([new ClipboardItem(items)])
      return
    } catch (error) { if (!unsupported(error)) throw error }
  }
  if (!clipboard?.writeText) throw new Error('系统剪贴板不可用，原图层已保留')
  await clipboard.writeText(text)
}
