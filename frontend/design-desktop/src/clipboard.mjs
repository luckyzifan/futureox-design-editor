// Electron 44 uses asynchronous ClipboardItem representations. MIME keys are
// authored here; renderer payloads cannot select file/OS clipboard formats.
import { canonicalBase64DecodedLength } from './canonical-base64.mjs'

const FORMA = 'web application/x-forma-nodes-v1'
// The editor's Copy as PNG command writes this representation at 2×.
const PNG = 'web application/x-forma-png-v1'
const fail = () => Object.assign(new Error('Clipboard content exceeds limit'), {code:'CLIPBOARD_TOO_LARGE'})
function validatePngBuffer(bytes, nativeImage, { requireNativeImage = false } = {}) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 || bytes.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('Invalid clipboard PNG header')
  }
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  if (!width || !height || width > 16384 || height > 16384 || width * height > 64_000_000) {
    throw new Error('Clipboard image dimensions exceed limit')
  }
  if (bytes[24] !== 8) throw new Error('Clipboard PNG must retain 8-bit SDR samples')
  if (nativeImage || requireNativeImage) {
    const image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty() || image.getSize().width !== width || image.getSize().height !== height) {
      throw new Error('Invalid clipboard PNG pixels')
    }
  }
  return bytes
}
function pngBytes(value, nativeImage) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Invalid clipboard PNG')
  const encoded = value.slice('data:image/png;base64,'.length)
  if (canonicalBase64DecodedLength(encoded) <= 0) throw new Error('Invalid clipboard PNG')
  const bytes = Buffer.from(encoded, 'base64')
  return validatePngBuffer(bytes, nativeImage, { requireNativeImage: true })
}
const FIGMA_BUFFER_RE = /(?:<!--|&lt;!--)\(figma\)([A-Za-z0-9+/=\s]+?)(?:\(\/figma\))?(?:-->|--&gt;)/
const FIGMA_META_RE = /(?:<!--|&lt;!--)\(figmeta\)([A-Za-z0-9+/=\s]+?)(?:\(\/figmeta\))?(?:-->|--&gt;)/
const RASTER_MIMES = ['image/png', 'image/jpeg', 'image/webp']

function extractFigmaClipboard({ bufferMatch, metaMatch }) {
  if (!bufferMatch) return null
  const figma = bufferMatch[1].replace(/\s+/g, '')
  if (canonicalBase64DecodedLength(figma) <= 0) return null
  const figmaMeta = metaMatch?.[1].replace(/\s+/g, '')
  return figmaMeta && canonicalBase64DecodedLength(figmaMeta) > 0
    ? { figma, figmaMeta }
    : { figma }
}

// Read quoted attributes of actual start tags only. Plain text, comments,
// raw-text elements and quoted examples inside another attribute are inert.
function clipboardCarriers(html) {
  const result = {}
  if (!/data-forma-(?:nodes|png)|\(figma\)/i.test(html)) return result
  const tags = /<!--|<([a-z][a-z0-9:-]*)(?=[\s/>])/gi
  const attribute = /\s+([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s"'=<>]+))?/y
  for (let match; (match = tags.exec(html));) {
    if (!match[1]) {
      const end = html.indexOf('-->', tags.lastIndex)
      if (end === -1) break
      const comment = html.slice(match.index, end + 3)
      result.bufferMatch ??= FIGMA_BUFFER_RE.exec(comment)
      result.metaMatch ??= FIGMA_META_RE.exec(comment)
      tags.lastIndex = end + 3
      continue
    }
    let pos = tags.lastIndex
    const found = {}
    for (;;) {
      attribute.lastIndex = pos
      const pair = attribute.exec(html)
      if (!pair) break
      pos = attribute.lastIndex
      const name = pair[1].toLowerCase()
      const value = pair[2] ?? pair[3]
      if (!value) continue
      if (name === 'data-buffer') found.bufferMatch ??= FIGMA_BUFFER_RE.exec(value)
      if (name === 'data-metadata') found.metaMatch ??= FIGMA_META_RE.exec(value)
      if ((name === 'data-forma-nodes' || name === 'data-forma-png') &&
          canonicalBase64DecodedLength(value) > 0) found[name] = value
    }
    while (pos < html.length && /\s/.test(html[pos])) pos++
    if (html[pos] === '/') pos++
    if (html[pos] !== '>') break
    tags.lastIndex = pos + 1
    if (/^(?:script|style|textarea|title)$/i.test(match[1])) {
      const closing = new RegExp('</' + match[1] + '\\s*>', 'ig')
      closing.lastIndex = tags.lastIndex
      if (!closing.exec(html)) break
      tags.lastIndex = closing.lastIndex
    } else {
      result.graph ??= found['data-forma-nodes']
      result.png ??= found['data-forma-png']
      result.bufferMatch ??= found.bufferMatch
      result.metaMatch ??= found.metaMatch
      if (result.graph) break
    }
  }
  return result
}

function extractInlineSvg(html) {
  const tokens = /<!--|<!\[CDATA\[|<\/?([a-z][a-z0-9:.-]*)(?=[ \t\n\f\r/>])/gi
  let start = -1, depth = 0
  for (let match; (match = tokens.exec(html));) {
    if (!match[1]) {
      const close = html.indexOf(match[0] === '<!--' ? '-->' : ']]>', tokens.lastIndex)
      if (close === -1) return null
      tokens.lastIndex = close + 3
      continue
    }
    const closing = match[0][1] === '/'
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
    if (!depth && !closing && /^(?:script|style|textarea|title)$/i.test(match[1])) {
      const close = new RegExp('</' + match[1] + '\\s*>', 'ig')
      close.lastIndex = tokens.lastIndex
      if (!close.exec(html)) return null
      tokens.lastIndex = close.lastIndex
    }
    if (match[1].toLowerCase() !== 'svg' || (closing && !depth)) continue
    if (start === -1) start = match.index
    if (closing) depth--
    else if (html[end - 1] !== '/') depth++
    if (!depth) {
      const svg = html.slice(start, end + 1)
      const rest = (html.slice(0, start) + html.slice(end + 1))
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(?:head|style|script)\b[^>]*>[\s\S]*?<\/(?:head|style|script)>/gi, '')
        .replace(/<(?:meta|link)\b[^>]*>/gi, '')
      // Do not let a decorative inline <svg> icon inside copied webpage prose/images hijack paste.
      if (/<(?:svg|img|p|h[1-6]|article|section|main|nav|header|footer|ul|ol|li|table|tr|td|th|blockquote|pre|code|form)\b/i.test(rest)) {
        return null
      }
      const outsideText = rest.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      if (outsideText.length > 24) return null
      return svg
    }
  }
  return null
}

export async function writeDesignClipboard(clipboard, ClipboardItem, nativeImage, value, maxBytes) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid clipboard content')
  const entries = Object.values(value)
  if (!entries.length || entries.some(v => typeof v !== 'string')) throw new Error('Invalid clipboard content')
  if (entries.reduce((n, v) => n + Buffer.byteLength(v), 0) > maxBytes) throw fail()
  const types = {}
  if (value.text !== undefined) types['text/plain'] = value.text
  if (value.html !== undefined) types['text/html'] = value.html
  if (value.rtf !== undefined) types['text/rtf'] = value.rtf
  if (value.forma) types[FORMA] = value.forma
  if (value.svg) { types['image/svg+xml'] = value.svg; types['text/html'] ??= value.svg }
  if (value.image) {
    const bytes = pngBytes(value.image, nativeImage)
    const blob = new Blob([bytes], { type: 'image/png' })
    types[PNG] = blob
    types['image/png'] = blob
  }
  if (!Object.keys(types).length) throw new Error('Invalid clipboard content')
  await clipboard.write([new ClipboardItem(types)])
}
export async function readDesignClipboard(clipboard,maxBytes,nativeImage) {
  const items=await clipboard.read()
  if(!Array.isArray(items)||items.length>16)throw fail()
  for(const item of items) {
    let total=0
    const read = async (type, binary = false) => {
      const blob = await item.getType(type)
      const declared = blob?.size
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes - total) throw fail()
      const value = binary ? Buffer.from(await blob.arrayBuffer()) : await blob.text()
      const actual = binary ? value.byteLength : Buffer.byteLength(value, 'utf8')
      total += Math.max(declared, actual)
      if (total > maxBytes) throw fail()
      return value
    }
    const text = type => read(type)
    if(item.types.includes(FORMA)){
      const forma=await text(FORMA)
      return {forma,...(item.types.includes('text/plain')?{text:await text('text/plain')}:{})}
    }
    if(item.types.includes(PNG)){
      const bytes=await read(PNG, true)
      if(bytes.length>24*1024*1024)throw fail()
      try {
        validatePngBuffer(bytes, nativeImage)
        return {image:'data:image/png;base64,'+bytes.toString('base64'),pngScale:2}
      } catch { /* Refuse invalid PNG payloads and fall through cleanly. */ }
    }
    // Check structured design payloads in text/html (Forma nodes, official Figma
    // clipboard) BEFORE image/svg+xml so fallback SVG alongside Figma HTML never
    // downgrades structured Figma layers to flat SVG (#4678). Bounded carrier only;
    // never rendered as HTML UI.
    let inlineSvg
    let htmlPng
    let plainHtml
    let rtf
    if(item.types.includes('text/html')){
      const html=await text('text/html')
      const carriers = clipboardCarriers(html)
      const { graph, png } = carriers
      if(graph)return{forma:Buffer.from(graph,'base64').toString('utf8')}
      const figma=extractFigmaClipboard(carriers)
      if(figma)return figma
      inlineSvg=extractInlineSvg(html)
      htmlPng=png
      plainHtml=html
    }
    if(item.types.includes('image/svg+xml'))return{svg:await text('image/svg+xml')}
    if(inlineSvg)return{svg:inlineSvg}
    for(const mime of RASTER_MIMES){
      if(item.types.includes(mime)){
        const bytes=await read(mime, true)
        if(bytes.length>24*1024*1024)throw fail()
        if (mime === 'image/png') {
          try { validatePngBuffer(bytes, nativeImage) } catch { continue }
        }
        return {image:`data:${mime};base64,`+bytes.toString('base64')}
      }
    }
    if(htmlPng && nativeImage && canonicalBase64DecodedLength(htmlPng)<=24*1024*1024){
      const image='data:image/png;base64,'+htmlPng
      try { pngBytes(image,nativeImage); return { image } } catch { /* Keep the original HTML carrier. */ }
    }
    if(item.types.includes('text/rtf'))rtf=await text('text/rtf')
    if(plainHtml!==undefined||rtf!==undefined){
      return {
        ...(plainHtml!==undefined?{html:plainHtml}:{}),
        ...(rtf!==undefined?{rtf}:{}),
        ...(item.types.includes('text/plain')?{text:await text('text/plain')}:{}),
      }
    }
    if(item.types.includes('text/plain'))return{text:await text('text/plain')}
  }
  return {}
}
