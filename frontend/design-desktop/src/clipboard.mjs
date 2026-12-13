// Electron 44 uses asynchronous ClipboardItem representations. MIME keys are
// authored here; renderer payloads cannot select file/OS clipboard formats.
const FORMA = 'web application/x-forma-nodes-v1'
// The editor's Copy as PNG command writes this representation at 2×.
const PNG = 'web application/x-forma-png-v1'
const fail = () => Object.assign(new Error('Clipboard content exceeds limit'), {code:'CLIPBOARD_TOO_LARGE'})
function pngBytes(value, nativeImage) {
  if(!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))throw new Error('Invalid clipboard PNG')
  const bytes=Buffer.from(value.slice('data:image/png;base64,'.length),'base64')
  if(bytes.length<33 || !bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes.readUInt32BE(8)!==13 || bytes.subarray(12,16).toString('ascii')!=='IHDR')throw new Error('Invalid clipboard PNG header')
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20)
  if(!width||!height||width>16384||height>16384||width*height>64_000_000)throw new Error('Clipboard image dimensions exceed limit')
  if(bytes[24]!==8)throw new Error('Clipboard PNG must retain 8-bit SDR samples')
  const image=nativeImage.createFromBuffer(bytes)
  if(image.isEmpty()||image.getSize().width!==width||image.getSize().height!==height)throw new Error('Invalid clipboard PNG pixels')
  return bytes
}
const FIGMA_BUFFER_RE = /(?:<!--|&lt;!--)\(figma\)([A-Za-z0-9+/=\s]+?)(?:\(\/figma\))?(?:-->|--&gt;)/
const FIGMA_META_RE = /(?:<!--|&lt;!--)\(figmeta\)([A-Za-z0-9+/=\s]+?)(?:\(\/figmeta\))?(?:-->|--&gt;)/
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const RASTER_MIMES = ['image/png', 'image/jpeg', 'image/webp']

function extractFigmaClipboard(html) {
  const bufferMatch = FIGMA_BUFFER_RE.exec(html)
  if (!bufferMatch) return null
  const figma = bufferMatch[1].replace(/\s+/g, '')
  if (!figma || figma.length % 4 === 1 || !BASE64_RE.test(figma)) return null
  const metaMatch = FIGMA_META_RE.exec(html)
  const figmaMeta = metaMatch?.[1].replace(/\s+/g, '')
  return figmaMeta && figmaMeta.length % 4 !== 1 && BASE64_RE.test(figmaMeta)
    ? { figma, figmaMeta }
    : { figma }
}

function isTagBoundary(ch) {
  return ch === '>' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '/'
}

function extractInlineSvg(html) {
  const lower = html.toLowerCase()
  let start = -1
  for (let i = 0; i < lower.length; ) {
    const idx = lower.indexOf('<svg', i)
    if (idx < 0) return null
    if (isTagBoundary(lower[idx + 4])) {
      start = idx
      break
    }
    i = idx + 4
  }
  if (start < 0) return null
  let depth = 0
  let pos = start
  while (pos < lower.length) {
    const nextOpen = lower.indexOf('<svg', pos === start ? start : pos + 1)
    const nextClose = lower.indexOf('</svg', pos + 1)
    if (nextOpen >= 0 && (nextClose < 0 || nextOpen < nextClose)) {
      if (isTagBoundary(lower[nextOpen + 4])) {
        const tagEnd = lower.indexOf('>', nextOpen + 4)
        if (tagEnd < 0) return null
        if (lower[tagEnd - 1] !== '/') depth++
        else if (depth === 0) return html.slice(start, tagEnd + 1)
        pos = tagEnd
        continue
      }
      pos = nextOpen + 4
      continue
    }
    if (nextClose < 0) return null
    if (!isTagBoundary(lower[nextClose + 5])) {
      pos = nextClose + 5
      continue
    }
    const closeEnd = lower.indexOf('>', nextClose + 5)
    if (closeEnd < 0) return null
    depth--
    if (depth <= 0) return html.slice(start, closeEnd + 1)
    pos = closeEnd
  }
  return null
}

export async function writeDesignClipboard(clipboard, ClipboardItem, nativeImage, value, maxBytes) {
  const entries = Object.values(value)
  if (!entries.length || entries.some(v => typeof v !== 'string')) throw new Error('Invalid clipboard content')
  if (entries.reduce((n, v) => n + Buffer.byteLength(v), 0) > maxBytes) throw fail()
  const types = {}
  if (value.text !== undefined) types['text/plain'] = value.text
  if (value.forma) types[FORMA] = value.forma
  else if (value.svg) { types['image/svg+xml'] = value.svg; types['text/html'] = value.svg }
  if (value.image) {
    const bytes = pngBytes(value.image, nativeImage)
    types[PNG] = new Blob([bytes], { type: 'image/png' })
    types['image/png'] = new Blob([bytes], { type: 'image/png' })
  }
  if (!Object.keys(types).length) throw new Error('Invalid clipboard content')
  await clipboard.write([new ClipboardItem(types)])
}
export async function readDesignClipboard(clipboard,maxBytes) {
  const items=await clipboard.read()
  if(!Array.isArray(items)||items.length>16)throw fail()
  for(const item of items) {
    let total=0
    const read=async(type)=>{
      const blob=await item.getType(type)
      if(!blob || !Number.isSafeInteger(blob.size) || blob.size<0 || blob.size>maxBytes || (total+=blob.size)>maxBytes)throw fail()
      return blob
    }
    const text=async(type)=>await(await read(type)).text()
    if(item.types.includes(FORMA)){
      const forma=await text(FORMA)
      return {forma,...(item.types.includes('text/plain')?{text:await text('text/plain')}:{})}
    }
    if(item.types.includes(PNG)){
      const bytes=Buffer.from(await(await read(PNG)).arrayBuffer())
      if(bytes.length>24*1024*1024)throw fail()
      return {image:'data:image/png;base64,'+bytes.toString('base64'),pngScale:2}
    }
    if(item.types.includes('image/svg+xml'))return{svg:await text('image/svg+xml')}
    // Bounded HTML data carrier (Forma nodes, Figma clipboard, inline SVG, legacy PNG); never rendered as HTML UI.
    let htmlPng
    if(item.types.includes('text/html')){
      const html=await text('text/html')
      const graph=/data-forma-nodes=["']([A-Za-z0-9+/=]+)["']/.exec(html)?.[1]
      if(graph)return{forma:Buffer.from(graph,'base64').toString('utf8')}
      const figma=extractFigmaClipboard(html)
      if(figma)return figma
      const inlineSvg=extractInlineSvg(html)
      if(inlineSvg)return{svg:inlineSvg}
      htmlPng=/data-forma-png=["']([A-Za-z0-9+/=]+)["']/.exec(html)?.[1]
    }
    for(const mime of RASTER_MIMES){
      if(item.types.includes(mime)){
        const bytes=Buffer.from(await(await read(mime)).arrayBuffer())
        if(bytes.length>24*1024*1024)throw fail()
        return {image:`data:${mime};base64,`+bytes.toString('base64')}
      }
    }
    if(htmlPng)return{image:'data:image/png;base64,'+htmlPng}
    if(item.types.includes('text/plain'))return{text:await text('text/plain')}
  }
  return {}
}
