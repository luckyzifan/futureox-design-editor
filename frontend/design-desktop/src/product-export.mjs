// Explicit desktop writes for exports that must not use the
// generic blob allowlist. The renderer cannot choose a directory, an extension,
// or a network URL. FD bytes must be a version-2 checksum container. ZIP bytes
// carry a validated manifest. PDF panel exports use the kernel's PDF container.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, open, realpath, rename, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { hostResourceLimits } from './resource-budget.mjs'
import {
  fileExtension,
  hasKnownFileExtension,
  isWindowsReservedFilename,
  utf8ByteLength,
  WINDOWS_INVALID_FILENAME_RE,
  WINDOWS_RESERVED_FILENAME_RE,
} from './save-filename.mjs'

const hostLimits = hostResourceLimits()
export const FD_EXPORT_BYTE_LIMIT = hostLimits.maxProductFdBytes
export const HTML_ZIP_BYTE_LIMIT = hostLimits.maxProductHtmlZipBytes
export const ASSET_ZIP_BYTE_LIMIT = hostLimits.maxProductAssetZipBytes
const PDF_EXPORT_BYTE_LIMIT = hostLimits.maxProductPdfBytes
const MOTION_EXPORT_BYTE_LIMIT = hostLimits.maxMotionBytes
const MOTION_SVG_BYTE_LIMIT = hostLimits.maxMotionSvgBytes
const MOTION_VIDEO_BYTE_LIMIT = hostLimits.maxMotionVideoBytes
const MAX_MOTION_PNG_ZIP_ENTRIES = hostLimits.maxPdfBookFrames
export const MAX_PDF_SET_FILES = hostLimits.maxPdfSetFiles
const PRODUCT_TYPES = new Map([
  ['fd', { extension: '.fd', filename: 'design.fd', limit: FD_EXPORT_BYTE_LIMIT }],
  ['html-zip', { extension: '.zip', filename: 'design-html.zip', limit: HTML_ZIP_BYTE_LIMIT }],
  ['tailwind-zip', { extension: '.zip', filename: 'design-tailwind.zip', limit: HTML_ZIP_BYTE_LIMIT }],
  ['assets-zip', { extension: '.zip', filename: 'design-assets.zip', limit: ASSET_ZIP_BYTE_LIMIT }],
  ['pdf', { extension: '.pdf', filename: 'design.pdf', limit: PDF_EXPORT_BYTE_LIMIT }],
  ['motion-gif', { extension: '.gif', filename: 'motion.gif', limit: MOTION_EXPORT_BYTE_LIMIT }],
  ['motion-apng', { extension: '.png', filename: 'motion.png', limit: MOTION_EXPORT_BYTE_LIMIT }],
  ['motion-svg', { extension: '.svg', filename: 'motion.svg', limit: MOTION_SVG_BYTE_LIMIT }],
  ['motion-png-zip', { extension: '.zip', filename: 'motion-frames.zip', limit: MOTION_EXPORT_BYTE_LIMIT }],
  ['motion-mp4', { extension: '.mp4', filename: 'motion.mp4', limit: MOTION_VIDEO_BYTE_LIMIT }],
  ['motion-webm', { extension: '.webm', filename: 'motion.webm', limit: MOTION_VIDEO_BYTE_LIMIT }],
  ['motion-css', { extension: '.css', filename: 'motion.css', limit: HTML_ZIP_BYTE_LIMIT }],
  ['motion-lottie', { extension: '.json', filename: 'motion.lottie.json', limit: MOTION_SVG_BYTE_LIMIT }],
])
const MAX_ZIP_ENTRIES = 503
export const MAX_ASSET_ZIP_ENTRIES = hostLimits.maxAssetZipEntries
const ZIP_LOCAL = 0x04034b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_EOCD = 0x06054b50
const REQUIRED = ['index.html', 'styles.css', 'design-manifest.json']
const TAILWIND_REQUIRED = ['index.html', 'tailwind-classes.json']
const ASSET_NAME = /^assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpg|webp|gif|avif)$/
const CODE_POLICY = "default-src 'none'; style-src 'self'; img-src 'self' data: https: http:; script-src 'none'; object-src 'none'; base-uri 'none'"
function reject(reason, extra = {}) {
  throw Object.assign(new Error(reason), { code: 'PRODUCT_EXPORT_REJECTED', reason, ...extra })
}

export function coerceExportBytes(value, limit) {
  const view = Buffer.isBuffer(value) || value instanceof Uint8Array ? value : null
  if (!view || Array.isArray(value)) reject('bytes')
  const size = view.byteLength
  if (!Number.isSafeInteger(size) || size < 1 || size > limit) reject('size')
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

function validateFd(bytes) {
  if (bytes.length < 15) reject('size')
  if (bytes[0] !== 0x46 || bytes[1] !== 0x58 || bytes[2] !== 0x44 || bytes[3] !== 0x4b) reject('magic')
  if (bytes.readUInt16LE(4) !== 2) reject('version')
  const actual = bytes.subarray(6, 14)
  const expected = createHash('sha256').update(bytes.subarray(14)).digest().subarray(0, 8)
  if (!timingSafeEqual(actual, expected)) reject('checksum')
  return bytes
}

function need(bytes, offset, length) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > bytes.length) reject('truncated')
}

function decodeName(raw) {
  let name
  try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw) }
  catch { reject('name') }
  if (!name || utf8ByteLength(name) > 200 || /[\u0000-\u001f\u007f\\]/.test(name) || name.startsWith('/')) reject('name')
  const parts = name.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..' || utf8ByteLength(part) > 180)) reject('name')
  return name
}

function imageBytes(name, bytes) {
  const extension = name.slice(name.lastIndexOf('.') + 1)
  if (extension === 'png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  if (extension === 'jpg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (extension === 'gif') return bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')
  if (extension === 'webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (extension === 'avif') return bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp'
  return false
}

function text(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { reject('bundle') }
}

// Only the static geometry emitted by the local HTML handoff belongs in a
// bundle. Parse its small, case-sensitive grammar instead of allowing SVG in
// general. Numeric paths and fragment references cannot introduce new markup.
const VECTOR_CHILDREN = {
  svg: ['defs', 'path', 'image'],
  defs: ['linearGradient', 'radialGradient', 'clipPath', 'mask'],
  linearGradient: ['stop'], radialGradient: ['stop'],
  clipPath: ['path'], mask: ['rect', 'path'],
}
const VECTOR_NUMBERS = new Set([
  'x', 'y', 'x1', 'x2', 'y1', 'y2', 'width', 'height', 'offset', 'viewBox',
  'opacity', 'fill-opacity', 'stroke-opacity', 'stroke-width', 'stroke-miterlimit',
  'stroke-dashoffset', 'stroke-dasharray',
])
function vectorAttribute(tag, name, value, files) {
  if (VECTOR_NUMBERS.has(name)) return /^[\dE+e., -]+$/.test(value)
  if (name === 'd') return tag === 'path' && /^[MmLlHhVvCcSsQqTtAaZz\dE+e., -]+$/.test(value)
  if (name === 'href') return tag === 'image' && ASSET_NAME.test(value) && files.has(value)
  if (name === 'class' || name === 'id') return /^[a-zA-Z0-9_-]+$/.test(value)
  if (name === 'gradientTransform') return /^matrix\([\dE+e., -]+\)$/.test(value)
  if (name === 'mask' || name === 'clip-path') return /^url\(#[a-zA-Z0-9_-]+\)$/.test(value)
  if (name === 'fill' || name === 'stroke' || name === 'stop-color') {
    return /^(?:none|#[\da-fA-F]{3,8}|url\(#[a-zA-Z0-9_-]+\)|rgba?\([\dE+e.,% /-]+\)|color\((?:srgb|display-p3) [\dE+e.,% /-]+\))$/.test(value)
  }
  if (name === 'fill-rule' || name === 'clip-rule') return value === 'nonzero' || value === 'evenodd'
  if (name === 'stroke-linecap') return ['butt', 'round', 'square'].includes(value)
  if (name === 'stroke-linejoin') return ['miter', 'round', 'bevel'].includes(value)
  if (name === 'color-interpolation') return value === 'sRGB'
  if (name === 'spreadMethod') return (tag === 'linearGradient' || tag === 'radialGradient') && ['pad', 'repeat', 'reflect'].includes(value)
  if (name === 'clipPathUnits' || name === 'maskUnits') return value === 'userSpaceOnUse'
  if (name === 'preserveAspectRatio') return ['none', 'xMidYMid meet', 'xMidYMid slice'].includes(value)
  return (name === 'aria-hidden' && value === 'true') || (name === 'focusable' && value === 'false')
}

function assertBundleVectors(html, files) {
  const opening = /<\/?svg\b/ig
  const token = /<(\/?)([a-zA-Z]+)((?: [a-zA-Z0-9-]+="[^"<>&]*")*)\s*(\/?)>/y
  for (let start; (start = opening.exec(html));) {
    const stack = []
    token.lastIndex = start.index
    do {
      const match = token.exec(html)
      if (!match) reject('bundle')
      const [, close, tag, attrs, empty] = match
      if (close) {
        if (attrs || empty || stack.pop() !== tag) reject('bundle')
        continue
      }
      if (!stack.length) {
        if (tag !== 'svg' || !attrs.startsWith(' class="design-vector"')) reject('bundle')
      } else if (!VECTOR_CHILDREN[stack.at(-1)]?.includes(tag)) reject('bundle')
      const seen = new Set()
      for (const [, name, value] of attrs.matchAll(/ ([a-zA-Z0-9-]+)="([^"]*)"/g)) {
        if (seen.has(name) || !vectorAttribute(tag, name, value, files)) reject('bundle')
        seen.add(name)
      }
      if (tag === 'svg' && !['viewBox', 'width', 'height', 'preserveAspectRatio', 'aria-hidden', 'focusable']
          .every(name => seen.has(name))) reject('bundle')
      if (tag === 'path' && !seen.has('d')) reject('bundle')
      if (tag === 'image' && !seen.has('href')) reject('bundle')
      if (empty) {
        if (Object.hasOwn(VECTOR_CHILDREN, tag)) reject('bundle')
      } else {
        if (!Object.hasOwn(VECTOR_CHILDREN, tag)) reject('bundle')
        stack.push(tag)
      }
    } while (stack.length)
    opening.lastIndex = token.lastIndex
  }
}


function stripHtmlComments(raw, reason = 'bundle') {
  const cleaned = raw.replace(/<!--[\s\S]*?-->/g, '')
  if (cleaned.includes('<!--')) reject(reason)
  return cleaned
}

function decodeMarkupEntities(raw) {
  let value = raw
  for (let pass = 0; pass < 2; pass += 1) {
    const next = value
      .replace(/&#x([0-9a-fA-F]{1,8});?/gi, (_, hex) => {
        const cp = parseInt(hex, 16)
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
      })
      .replace(/&#([0-9]{1,8});?/g, (_, dec) => {
        const cp = parseInt(dec, 10)
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
      })
      .replace(/&(colon|tab|newline|amp|lt|gt|quot|apos);/gi, (_, name) => ({
        colon: ':', tab: '\t', newline: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
      }[name.toLowerCase()] ?? ''))
    if (next === value) break
    value = next
  }
  return value
}

function unescapeCssForCheck(css) {
  const stripped = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
  return stripped
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => {
      const cp = parseInt(hex, 16)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
    .replace(/\\(.)/g, '$1')
}

function parseStrictHtmlAttrs(tagText, tagName) {
  const match = new RegExp(`^<${tagName}((?:\\s+[a-zA-Z][a-zA-Z0-9-]*(?:=(?:"[^"<]*"|'[^'<]*'))?)*)\\s*/?>$`, 'i').exec(tagText)
  if (!match) return null
  const rawAttrs = match[1]
  const attrs = new Map()
  for (const [, name, dbl, sgl] of rawAttrs.matchAll(/\s+([a-zA-Z][a-zA-Z0-9-]*)(?:=(?:"([^"]*)"|'([^']*)'))?/g)) {
    const key = name.toLowerCase()
    if (attrs.has(key)) return null
    attrs.set(key, dbl ?? sgl ?? '')
  }
  return attrs
}

function assertBundle(files) {
  for (const name of REQUIRED) if (!files.has(name)) reject('bundle')
  const assets = []
  for (const name of files.keys()) {
    if (REQUIRED.includes(name)) continue
    if (!ASSET_NAME.test(name)) reject('entries')
    assets.push(name)
  }
  const html = text(files.get('index.html'))
  const css = text(files.get('styles.css'))
  const cleanHtml = stripHtmlComments(html, 'bundle')
  if (!cleanHtml.toLowerCase().startsWith('<!doctype html>') ||
      !/<main class="design-scene"(?: data-export-slice="[^"<>]+")?>/.test(cleanHtml) ||
      /<(?:script|iframe|object|embed|base|form|math|style|applet)\b/i.test(cleanHtml) ||
      /<[^>]*[\s/]on[a-z]+\s*=/i.test(cleanHtml)) reject('bundle')
  let hasCspMeta = false
  for (const match of cleanHtml.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseStrictHtmlAttrs(match[0], 'meta')
    if (!attrs) reject('bundle')
    if (attrs.has('http-equiv')) {
      if (attrs.size !== 2 || attrs.get('http-equiv')?.toLowerCase() !== 'content-security-policy' ||
          attrs.get('content') !== CODE_POLICY) reject('bundle')
      hasCspMeta = true
    }
  }
  if (!hasCspMeta) reject('bundle')
  for (const match of cleanHtml.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseStrictHtmlAttrs(match[0], 'link')
    if (!attrs || attrs.size !== 2 || attrs.get('rel')?.toLowerCase() !== 'stylesheet' ||
        attrs.get('href') !== 'styles.css') reject('bundle')
  }
  for (const match of cleanHtml.matchAll(/(?:^|[\s/])(?:xlink:)?(?:href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
    const rawVal = match[1] ?? match[2] ?? match[3] ?? ''
    const normalized = decodeMarkupEntities(rawVal).replace(/[\u0000-\u0020]+/g, '').toLowerCase()
    if (/^(?:javascript:|vbscript:|data:text\/html|data:image\/svg\+xml)/.test(normalized)) reject('bundle')
  }
  assertBundleVectors(cleanHtml, files)
  if (!css.includes('.design-scene{') || /@import\b/i.test(unescapeCssForCheck(css))) reject('bundle')
  let manifest
  try { manifest = JSON.parse(text(files.get('design-manifest.json'))) }
  catch { reject('bundle') }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) reject('bundle')
  if (manifest.format !== 'futureox.design-code.v1' || manifest.language !== 'html-css' || manifest.fidelity !== 'approximate') reject('bundle')
  if (Object.hasOwn(manifest, 'html') || Object.hasOwn(manifest, 'css')) reject('bundle')
  for (const key of ['sourceDocumentId', 'pageId']) {
    const value = manifest[key]
    if (typeof value !== 'string' || !value || value.length > 128 || /[\u0000-\u001f]/.test(value)) reject('bundle')
  }
  if (!manifest.nodeIdMap || typeof manifest.nodeIdMap !== 'object' || Array.isArray(manifest.nodeIdMap) || !Array.isArray(manifest.assets) || !Array.isArray(manifest.warnings)) reject('bundle')
  const emitted = new Set()
  for (const asset of manifest.assets) {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset) || Object.hasOwn(asset, 'dataUrl')) reject('bundle')
    if (asset.emitted === true && typeof asset.path === 'string') emitted.add(asset.path)
  }
  for (const name of assets) {
    if (!emitted.has(name) || !imageBytes(name, files.get(name))) reject('bundle')
  }
}

// Tailwind handoff is a distinct fixed bundle: the generator emits exactly
// index.html and tailwind-classes.json. Reject any other entry set or shape so
// the renderer cannot smuggle arbitrary archives under this kind.
const TAILWIND_NUMBER_LIST = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:[ ,]+-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)*$/
const TAILWIND_COLOR = /^(?:none|currentColor|#[\da-fA-F]{3,8}|url\(#[a-zA-Z0-9_-]+\)|rgba?\([\dE+e.,% /-]+\)|color\((?:srgb|display-p3) [\dE+e.,% /-]+\))$/
const TAILWIND_PATH = /^[Mm][MmLlHhVvCcSsQqTtAaZz\dEe+., -]*$/
const TAILWIND_SAFE_CLASS_VALUE = (value, limit = 65536) =>
  typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f<>]/.test(value) && !/javascript:/i.test(value)
const TAILWIND_DATA_IMAGE_CLASS = /url\('data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+'\)/gi

function parseTailwindTag(tagText) {
  const match = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b((?:\s+[a-zA-Z][a-zA-Z0-9-]*="[^"<]*")*)\s*(\/?)>$/.exec(tagText)
  if (!match) return null
  const rawAttrs = match[3]
  const attrs = []
  const seen = new Set()
  for (const [, name, value] of rawAttrs.matchAll(/\s+([a-zA-Z][a-zA-Z0-9-]*)="([^"]*)"/g)) {
    if (seen.has(name)) return null
    seen.add(name)
    attrs.push([name, value])
  }
  if (rawAttrs.replace(/\s+[a-zA-Z][a-zA-Z0-9-]*="[^"]*"/g, '') !== '') return null
  return { close: Boolean(match[1]), tag: match[2].toLowerCase(), attrs, selfClose: Boolean(match[4]) }
}

function assertTailwindStrictTag(parsed) {
  const { close, tag, attrs, selfClose } = parsed
  if (close) {
    if (attrs.length || selfClose) reject('bundle')
    return
  }
  const names = new Set(attrs.map(([name]) => name))
  if (names.size !== attrs.length) reject('bundle')
  if (tag === 'span') {
    for (const [name, value] of attrs) {
      if (name !== 'class' || !TAILWIND_SAFE_CLASS_VALUE(value)) reject('bundle')
    }
    if (selfClose) reject('bundle')
    return
  }
  if (tag === 'a') {
    for (const [name, value] of attrs) {
      if (name === 'class') {
        if (!TAILWIND_SAFE_CLASS_VALUE(value)) reject('bundle')
      } else if (name === 'href') {
        if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f\u007f"'<>]/.test(value) ||
            !/^(?:https?:\/\/|mailto:)/i.test(value) || /javascript:/i.test(value)) reject('bundle')
      } else if (name === 'rel') {
        if (value !== 'noopener noreferrer') reject('bundle')
      } else reject('bundle')
    }
    if (!names.has('href') || selfClose) reject('bundle')
    return
  }
  if (tag === 'svg') {
    for (const [name, value] of attrs) {
      if (name === 'class') {
        if (!TAILWIND_SAFE_CLASS_VALUE(value)) reject('bundle')
      } else if (name === 'viewBox') {
        if (!TAILWIND_NUMBER_LIST.test(value) || value.trim().split(/[ ,]+/).length !== 4) reject('bundle')
      } else if (name === 'preserveAspectRatio') {
        if (!['none', 'xMidYMid meet', 'xMidYMid slice'].includes(value)) reject('bundle')
      } else if (name === 'aria-hidden') {
        if (value !== 'true') reject('bundle')
      } else if (name === 'focusable') {
        if (value !== 'false') reject('bundle')
      } else if (name === 'fill' || name === 'stroke') {
        if (!TAILWIND_COLOR.test(value)) reject('bundle')
      } else if (['stroke-width', 'stroke-dasharray', 'stroke-miterlimit', 'opacity', 'fill-opacity', 'stroke-opacity', 'x', 'y', 'width', 'height', 'rx', 'ry'].includes(name)) {
        if (!TAILWIND_NUMBER_LIST.test(value)) reject('bundle')
      } else if (name === 'fill-rule' || name === 'clip-rule') {
        if (value !== 'nonzero' && value !== 'evenodd') reject('bundle')
      } else if (name === 'stroke-linecap') {
        if (!['butt', 'round', 'square'].includes(value)) reject('bundle')
      } else if (name === 'stroke-linejoin') {
        if (!['miter', 'round', 'bevel'].includes(value)) reject('bundle')
      } else reject('bundle')
    }
    if (!names.has('viewBox')) reject('bundle')
    return
  }
  if (tag === 'path') {
    for (const [name, value] of attrs) {
      if (name === 'd') {
        if (!TAILWIND_PATH.test(value)) reject('bundle')
      } else if (name === 'fill' || name === 'stroke') {
        if (!TAILWIND_COLOR.test(value)) reject('bundle')
      } else if (name === 'fill-rule' || name === 'clip-rule') {
        if (value !== 'nonzero' && value !== 'evenodd') reject('bundle')
      } else if (['stroke-width', 'stroke-dasharray', 'stroke-miterlimit', 'opacity', 'fill-opacity', 'stroke-opacity'].includes(name)) {
        if (!TAILWIND_NUMBER_LIST.test(value)) reject('bundle')
      } else reject('bundle')
    }
    if (!names.has('d')) reject('bundle')
    if (selfClose) return
    reject('bundle')
  }
  if (tag === 'rect') {
    for (const [name, value] of attrs) {
      if (name === 'fill' || name === 'stroke') {
        if (!TAILWIND_COLOR.test(value)) reject('bundle')
      } else if (['x', 'y', 'width', 'height', 'rx', 'ry', 'stroke-width', 'opacity', 'fill-opacity', 'stroke-opacity'].includes(name)) {
        if (!TAILWIND_NUMBER_LIST.test(value)) reject('bundle')
      } else reject('bundle')
    }
    if (!['x', 'y', 'width', 'height'].every(name => names.has(name))) reject('bundle')
    if (selfClose) return
    reject('bundle')
  }
}

function validTailwindClassValue(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f<>]/.test(value)) return false
  if (value.length <= 4096) return true
  if (value.length > HTML_ZIP_BYTE_LIMIT || /javascript:/i.test(value)) return false
  const dataUrls = value.match(TAILWIND_DATA_IMAGE_CLASS)
  if (!dataUrls?.length) return false
  const remainder = value.replace(TAILWIND_DATA_IMAGE_CLASS, '')
  return remainder.length <= 4096 && !/data:/i.test(remainder)
}

function assertTailwindWrapperTag(parsed) {
  const { close, tag, attrs, selfClose } = parsed
  if (close) {
    if (tag === 'meta' || attrs.length || selfClose) reject('bundle')
    return
  }
  if (tag === 'meta') {
    const map = new Map(attrs.map(([k, v]) => [k.toLowerCase(), v]))
    if (map.size !== attrs.length) reject('bundle')
    if (attrs.length === 1 && map.get('charset')?.toLowerCase() === 'utf-8') return
    if (attrs.length === 2 && map.get('name')?.toLowerCase() === 'viewport') {
      const content = map.get('content')
      if (typeof content === 'string' && content.length <= 128 && /^[a-zA-Z0-9,=.\s-]+$/.test(content)) return
    }
    reject('bundle')
  }
  if (selfClose) reject('bundle')
  if (tag === 'head' || tag === 'title') {
    if (attrs.length) reject('bundle')
    return
  }
  if (tag === 'html') {
    for (const [name, value] of attrs) {
      if (name !== 'lang' || !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(value)) reject('bundle')
    }
    return
  }
  if (tag === 'body') {
    for (const [name, value] of attrs) {
      if (name !== 'class' || !TAILWIND_SAFE_CLASS_VALUE(value)) reject('bundle')
    }
    return
  }
  for (const [name, value] of attrs) {
    if (name === 'class') {
      if (!TAILWIND_SAFE_CLASS_VALUE(value) && !validTailwindClassValue(value)) reject('bundle')
    } else if (name === 'data-name') {
      if (!TAILWIND_SAFE_CLASS_VALUE(value)) reject('bundle')
    } else reject('bundle')
  }
}

function assertTailwindBundle(files) {
  if (files.size !== TAILWIND_REQUIRED.length) reject('entries')
  for (const name of TAILWIND_REQUIRED) if (!files.has(name)) reject('entries')
  const html = text(files.get('index.html'))
  const cleanHtml = stripHtmlComments(html, 'bundle')
  if (!cleanHtml.toLowerCase().startsWith('<!doctype html>') || !/<main class="relative(?: [^"<>]*)?"/.test(cleanHtml) ||
      !cleanHtml.trimEnd().toLowerCase().endsWith('</html>') ||
      /<[^>]*[\s/]on[a-z]+\s*=/i.test(cleanHtml)) reject('bundle')
  const afterDoctype = cleanHtml.slice('<!doctype html>'.length)
  if (/<[!?]/.test(afterDoctype)) reject('bundle')
  const allowedTags = new Set(['html', 'head', 'meta', 'title', 'body', 'main', 'section', 'div', 'h1', 'h2', 'h3', 'p', 'span', 'a', 'svg', 'path', 'rect'])
  const strictTags = new Set(['span', 'a', 'svg', 'path', 'rect'])
  const stack = []
  for (const match of afterDoctype.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g)) {
    const tag = match[1].toLowerCase()
    if (!allowedTags.has(tag)) reject('bundle')
    const parsed = parseTailwindTag(match[0])
    if (!parsed || parsed.tag !== tag) reject('bundle')
    if (!strictTags.has(tag)) {
      assertTailwindWrapperTag(parsed)
      continue
    }
    assertTailwindStrictTag(parsed)
    if (parsed.close) {
      if (stack.pop() !== tag) reject('bundle')
    } else if (parsed.selfClose) {
      if (tag === 'svg' || tag === 'span' || tag === 'a') reject('bundle')
      if ((tag === 'path' || tag === 'rect') && !stack.includes('svg')) reject('bundle')
    } else {
      if (tag === 'path' || tag === 'rect') reject('bundle')
      if (tag === 'svg' && stack.length) reject('bundle')
      if ((tag === 'span' || tag === 'a') && stack.includes('svg')) reject('bundle')
      if (stack.length && (stack.at(-1) === 'a' || stack.at(-1) === 'span')) {
        // Nested text spans/links are not emitted by the bounded generator.
        reject('bundle')
      }
      if (tag === 'svg' && (stack.includes('span') || stack.includes('a'))) reject('bundle')
      stack.push(tag)
    }
  }
  if (stack.length) reject('bundle')
  let manifest
  try { manifest = JSON.parse(text(files.get('tailwind-classes.json'))) }
  catch { reject('bundle') }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      Object.keys(manifest).sort().join(',') !== 'classesByNode,nodeCount,truncated') reject('bundle')
  if (!Number.isSafeInteger(manifest.nodeCount) || manifest.nodeCount < 0 || manifest.nodeCount > 100000 ||
      typeof manifest.truncated !== 'boolean') reject('bundle')
  const classes = manifest.classesByNode
  if (!classes || typeof classes !== 'object' || Array.isArray(classes) || Object.keys(classes).length > manifest.nodeCount) reject('bundle')
  for (const [id, value] of Object.entries(classes)) {
    if (!id || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id) ||
        !validTailwindClassValue(value)) reject('bundle')
  }
}

const ASSET_EXPORT_EXTENSIONS = { png: 'png', jpeg: 'jpg', jpg: 'jpg', webp: 'webp', avif: 'avif', svg: 'svg', pdf: 'pdf', 'pdf-vector': 'pdf', eps: 'eps', tiff: 'tiff', heic: 'heic' }
const WINDOWS_RESERVED_ASSET_SEGMENT = WINDOWS_RESERVED_FILENAME_RE
const ALLOWED_DIRECTORY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.avif', '.svg', '.pdf', '.eps', '.tiff', '.heic'])

function assetSegments(name) {
  const parts = name.split('/')
  if (!name || utf8ByteLength(name) > 200 || parts[0].normalize('NFC').toLowerCase() === 'manifest.json' ||
      parts.some(part => !part || part === '.' || part === '..' || utf8ByteLength(part) > 180 || /[. ]$/.test(part) ||
        /[\\:*?"<>|\u0000-\u001f\u007f-\u009f]/.test(part) || WINDOWS_RESERVED_ASSET_SEGMENT.test(part))) reject('name')
  return parts
}

export function isSafeRelativeAssetPath(value) {
  if (typeof value !== 'string' || !value || utf8ByteLength(value) > 200) return false
  if (/[\u0000-\u001f\u007f-\u009f\\:*?"<>|]/.test(value) || value.startsWith('/') || value.endsWith('/')) return false
  const parts = value.split('/')
  if (parts[0].normalize('NFC').toLowerCase() === 'manifest.json') return false
  if (parts.some(part => !part || part === '.' || part === '..' || utf8ByteLength(part) > 180 || /[. ]$/.test(part) || WINDOWS_RESERVED_ASSET_SEGMENT.test(part))) return false
  return ALLOWED_DIRECTORY_EXTENSIONS.has(path.extname(parts.at(-1)).toLowerCase())
}

function assertAssetBundle(files) {
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) reject('bundle')
  let manifest
  try { manifest = JSON.parse(text(manifestBytes)) }
  catch { reject('bundle') }
  if (manifest?.kind !== 'futureox-all-assets' || manifest.version !== 1 ||
      !Array.isArray(manifest.items) || manifest.items.length > MAX_ASSET_ZIP_ENTRIES - 1) reject('bundle')
  const names = new Set()
  const directories = new Set()
  for (const item of manifest.items) {
    if (!item || typeof item.path !== 'string') reject('bundle')
    if (item.status !== 'delivered') continue
    const normalized = item.path.normalize('NFC')
    const name = normalized.toLowerCase()
    const parts = assetSegments(normalized)
    if (names.has(name)) reject('entries')
    let prefix = ''
    for (const part of parts.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${part}` : part
      directories.add(prefix.toLowerCase())
    }
    const extension = Object.hasOwn(ASSET_EXPORT_EXTENSIONS, item.format) ? ASSET_EXPORT_EXTENSIONS[item.format] : null
    const data = files.get(item.path)
    if (!extension || !item.path.endsWith('.' + extension) || !data?.length || data.length !== item.bytes ||
        createHash('sha256').update(data).digest('hex') !== item.sha256) reject('bundle')
    names.add(name)
  }
  if (!names.size || names.size !== files.size - 1 || [...directories].some(name => names.has(name))) reject('entries')
}
function productLimit(kind) {
  const product = PRODUCT_TYPES.get(kind)
  if (!product) reject('kind')
  return product.limit
}

function validateZip(bytes, limit, validateBundle, minEntries, maxEntries = MAX_ZIP_ENTRIES) {
  if (bytes.length < 22 || bytes.readUInt32LE(bytes.length - 22) !== ZIP_EOCD) reject('eocd')
  const eocd = bytes.length - 22
  if (bytes.readUInt16LE(eocd + 4) !== 0 || bytes.readUInt16LE(eocd + 6) !== 0) reject('disk')
  const count = bytes.readUInt16LE(eocd + 8)
  if (count !== bytes.readUInt16LE(eocd + 10) || count < minEntries || count > maxEntries) reject('entries')
  const directorySize = bytes.readUInt32LE(eocd + 12)
  const directoryOffset = bytes.readUInt32LE(eocd + 16)
  if (bytes.readUInt16LE(eocd + 20) !== 0 || directoryOffset >= eocd || directoryOffset + directorySize !== eocd) reject('layout')
  const entries = []
  let cursor = directoryOffset
  for (let index = 0; index < count; index += 1) {
    need(bytes, cursor, 46)
    if (bytes.readUInt32LE(cursor) !== ZIP_CENTRAL) reject('central')
    const flags = bytes.readUInt16LE(cursor + 8)
    const method = bytes.readUInt16LE(cursor + 10)
    const crc = bytes.readUInt32LE(cursor + 16)
    const compressedSize = bytes.readUInt32LE(cursor + 20)
    const uncompressedSize = bytes.readUInt32LE(cursor + 24)
    const nameLength = bytes.readUInt16LE(cursor + 28)
    if ((flags & ~0x800) !== 0 || (method !== 0 && method !== 8)) reject(method === 0 || method === 8 ? 'flags' : 'method')
    if (bytes.readUInt16LE(cursor + 30) !== 0 || bytes.readUInt16LE(cursor + 32) !== 0 || bytes.readUInt16LE(cursor + 34) !== 0) reject('extra')
    if (bytes.readUInt16LE(cursor + 36) !== 0 || bytes.readUInt32LE(cursor + 38) !== 0) reject('attributes')
    const localOffset = bytes.readUInt32LE(cursor + 42)
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) reject('zip64')
    need(bytes, cursor + 46, nameLength)
    const name = decodeName(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    cursor += 46 + nameLength
    entries.push({ flags, method, crc, compressedSize, uncompressedSize, localOffset, name })
  }
  if (cursor !== eocd) reject('layout')
  const occupied = []
  const occupy = (start, end) => {
    if (end > directoryOffset) reject('layout')
    for (const [left, right] of occupied) if (start < right && left < end) reject('overlap')
    occupied.push([start, end])
  }
  const files = new Map()
  let uncompressedTotal = 0
  let firstOffset = Infinity
  for (const entry of entries) {
    if (files.has(entry.name)) reject('entries')
    if (entry.localOffset >= directoryOffset) reject('layout')
    need(bytes, entry.localOffset, 30)
    if (bytes.readUInt32LE(entry.localOffset) !== ZIP_LOCAL) reject('local')
    const flags = bytes.readUInt16LE(entry.localOffset + 6)
    const method = bytes.readUInt16LE(entry.localOffset + 8)
    const crc = bytes.readUInt32LE(entry.localOffset + 14)
    const compressedSize = bytes.readUInt32LE(entry.localOffset + 18)
    const uncompressedSize = bytes.readUInt32LE(entry.localOffset + 22)
    const nameLength = bytes.readUInt16LE(entry.localOffset + 26)
    const extraLength = bytes.readUInt16LE(entry.localOffset + 28)
    if (flags !== entry.flags || method !== entry.method || crc !== entry.crc || compressedSize !== entry.compressedSize || uncompressedSize !== entry.uncompressedSize || extraLength !== 0) reject('local')
    need(bytes, entry.localOffset + 30, nameLength)
    if (decodeName(bytes.subarray(entry.localOffset + 30, entry.localOffset + 30 + nameLength)) !== entry.name) reject('local')
    const dataStart = entry.localOffset + 30 + nameLength
    const dataEnd = dataStart + compressedSize
    need(bytes, dataStart, compressedSize)
    occupy(entry.localOffset, dataEnd)
    if (uncompressedSize > limit || uncompressedTotal + uncompressedSize > limit) reject('size')
    uncompressedTotal += uncompressedSize
    const compressed = bytes.subarray(dataStart, dataEnd)
    let inflated
    if (method === 0) {
      if (compressedSize !== uncompressedSize) reject('method')
      // A stored entry is already the delivered bytes. Keep the exact view of
      // the admitted archive instead of copying every stored entry again; the
      // caller owns `bytes` for the whole validation and no entry is mutated.
      inflated = compressed
    } else {
      try { inflated = inflateRawSync(compressed, { maxOutputLength: uncompressedSize }) }
      catch { reject('inflate') }
      if (inflated.length !== uncompressedSize) reject('inflate')
    }
    if (crc32(inflated) !== entry.crc) reject('crc')
    files.set(entry.name, inflated)
    if (entry.localOffset < firstOffset) firstOffset = entry.localOffset
  }
  occupied.sort((left, right) => left[0] - right[0])
  let packed = 0
  for (const [start, end] of occupied) {
    if (start !== packed) reject('layout')
    packed = end
  }
  if (firstOffset !== 0 || packed !== directoryOffset) reject('layout')
  validateBundle(files)
  return files
}

function assertMotionPngZipBundle(files) {
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) reject('bundle')
  let manifest
  try { manifest = JSON.parse(text(manifestBytes)) }
  catch { reject('bundle') }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) reject('bundle')
  if (typeof manifest.name !== 'string' || !Number.isFinite(manifest.fps) || manifest.fps < 1 || manifest.fps > 120) reject('bundle')
  if (!Number.isSafeInteger(manifest.frameCount) || manifest.frameCount < 1 || manifest.frameCount > MAX_MOTION_PNG_ZIP_ENTRIES - 1) reject('bundle')
  if (!Number.isFinite(manifest.durationMs) || manifest.durationMs < 0) reject('bundle')
  if (files.size !== manifest.frameCount + 1) reject('entries')
  for (const [name, data] of files) {
    if (name === 'manifest.json') continue
    if (!/^frame_\d{4,5}\.png$/.test(name) || !imageBytes(name, data)) reject('entries')
  }
}

function validateMotionSvg(bytes) {
  const svg = text(bytes).trim()
  if (!svg || svg.includes('\0')) reject('container')
  if (/<!(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet\b|<!\[CDATA\[/i.test(svg)) reject('container')
  const stripped = stripHtmlComments(svg, 'container').trim()
  if (!/^(?:<\?xml\b[^>]*>\s*)?<svg\b/i.test(stripped) || !/<\/svg>\s*$/i.test(stripped)) reject('container')
  if (/<(?:script|foreignObject|iframe|object|embed|style|base|form|meta|link|applet|audio|video|handler|listener)\b/i.test(stripped)) reject('container')
  if (/<[^>]*[\s/]on[a-z]+\s*=/i.test(stripped)) reject('container')
  if (/<(?:animate|set)\b[^>]*\battributeName\s*=\s*(?:"[^"]*(?:href|on[a-z])[^"]*"|'[^']*(?:href|on[a-z])[^']*'|[^\s>]*?(?:href|on[a-z]))/i.test(stripped)) reject('container')
  const decoded = decodeMarkupEntities(stripped)
  if (/(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|image\/svg\+xml|application\/)/i.test(decoded)) reject('container')
  for (const match of stripped.matchAll(/(?:^|[\s/])(?:xlink:)?(?:href|src|action|from|to|values)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
    const rawVal = match[1] ?? match[2] ?? match[3] ?? ''
    const normalized = decodeMarkupEntities(rawVal).replace(/[\u0000-\u0020]+/g, '').toLowerCase()
    if (/javascript:|vbscript:|data:text\/html|data:image\/svg\+xml|data:application\//.test(normalized)) reject('container')
  }
  for (const match of stripped.matchAll(/<(?:use|image|feImage)\b[^>]*>/gi)) {
    for (const hrefMatch of match[0].matchAll(/(?:^|[\s/])(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
      const rawVal = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? ''
      const normalized = decodeMarkupEntities(rawVal).replace(/[\u0000-\u0020]+/g, '').toLowerCase()
      if (/^(?:https?:|\/\/|file:)/.test(normalized)) reject('container')
    }
  }
  return bytes
}

export function validateProductExport(kind, value, limit = productLimit(kind)) {
  if (!Number.isSafeInteger(limit) || limit < 1) reject('size')
  const bounded = Math.min(limit, productLimit(kind))
  const bytes = coerceExportBytes(value, bounded)
  if (kind === 'fd') return validateFd(bytes)
  if (kind === 'pdf') {
    const tail = bytes.subarray(-64).toString('latin1')
    const offset = Number(/\nstartxref\n(\d{1,12})\n%%EOF\n$/.exec(tail)?.[1])
    if (bytes.toString('latin1', 0, 9) !== '%PDF-1.7\n' ||
        !Number.isSafeInteger(offset) || offset < 15 || offset >= bytes.length - 24 ||
        bytes.toString('latin1', offset, offset + 5) !== 'xref\n') reject('container')
    return bytes
  }
  if (kind === 'motion-gif') {
    if (!imageBytes('motion.gif', bytes)) reject('container')
    return bytes
  }
  if (kind === 'motion-apng') {
    if (!imageBytes('motion.png', bytes)) reject('container')
    return bytes
  }
  if (kind === 'motion-svg') return validateMotionSvg(bytes)
  if (kind === 'motion-mp4') {
    if (bytes.length < 12 || !bytes.subarray(0, 64).includes(Buffer.from('ftyp'))) reject('container')
    return bytes
  }
  if (kind === 'motion-webm') {
    if (bytes.length < 4 || bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) reject('container')
    return bytes
  }
  if (kind === 'motion-css') {
    const css = text(bytes)
    if (css.includes('\0')) reject('container')
    const unescaped = unescapeCssForCheck(css)
    if (/@import\b|expression\s*\(|javascript\s*:|behavior\s*:|-moz-binding\s*:|url\s*\(\s*['"]?\s*(?:https?:|\/\/|javascript:|data\s*:\s*text\/html)/i.test(unescaped)) {
      reject('container')
    }
    return bytes
  }
  if (kind === 'motion-lottie') {
    let parsed
    try { parsed = JSON.parse(text(bytes)) }
    catch { reject('container') }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) reject('container')
    if (typeof parsed.v !== 'string' || !parsed.v.trim() ||
        typeof parsed.fr !== 'number' || !Number.isFinite(parsed.fr) || parsed.fr <= 0 ||
        typeof parsed.ip !== 'number' || !Number.isFinite(parsed.ip) ||
        typeof parsed.op !== 'number' || !Number.isFinite(parsed.op) || parsed.op < parsed.ip ||
        typeof parsed.w !== 'number' || !Number.isFinite(parsed.w) || parsed.w <= 0 ||
        typeof parsed.h !== 'number' || !Number.isFinite(parsed.h) || parsed.h <= 0 ||
        !Array.isArray(parsed.layers) ||
        (parsed.assets !== undefined && !Array.isArray(parsed.assets))) {
      reject('container')
    }
    return bytes
  }
  if (kind === 'motion-png-zip') validateZip(bytes, bounded, assertMotionPngZipBundle, 2, MAX_MOTION_PNG_ZIP_ENTRIES)
  else if (kind === 'tailwind-zip') validateZip(bytes, bounded, assertTailwindBundle, TAILWIND_REQUIRED.length, TAILWIND_REQUIRED.length)
  else if (kind === 'html-zip') validateZip(bytes, bounded, assertBundle, REQUIRED.length, MAX_ZIP_ENTRIES)
  else validateZip(bytes, bounded, assertAssetBundle, 2, MAX_ASSET_ZIP_ENTRIES)
  return bytes
}

export function readAssetExportFolder(value) {
  return validateZip(coerceExportBytes(value, ASSET_ZIP_BYTE_LIMIT), ASSET_ZIP_BYTE_LIMIT, assertAssetBundle, 2, MAX_ASSET_ZIP_ENTRIES)
}

function validPdfName(filename) {
  return typeof filename === 'string' && utf8ByteLength(filename) > 4 && utf8ByteLength(filename) <= 80 &&
    filename === filename.normalize('NFC') && !/^[. ]|[. ]\.pdf$/i.test(filename) &&
    !/[\u0000-\u001f\u007f-\u009f\\/:*?"<>|]/.test(filename) &&
    !isWindowsReservedFilename(filename) &&
    path.extname(filename).toLowerCase() === '.pdf'
}

export function validatePdfSet(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PDF_SET_FILES) reject('entries')
  const names = new Set()
  let remaining = PDF_EXPORT_BYTE_LIMIT
  return Array.from(value, file => {
    if (!file || typeof file !== 'object' || Object.keys(file).some(key => key !== 'filename' && key !== 'bytes') ||
        !validPdfName(file.filename)) reject('name')
    const key = file.filename.toLowerCase()
    if (names.has(key)) reject('name')
    names.add(key)
    const bytes = validateProductExport('pdf', file.bytes, remaining)
    remaining -= bytes.length
    return { filename: file.filename, bytes }
  })
}

export function exportDialogName(kind, filename) {
  const { filename: fallback, extension: expected } = PRODUCT_TYPES.get(kind) ?? PRODUCT_TYPES.get('html-zip')
  if (!PRODUCT_TYPES.has(kind) || typeof filename !== 'string') return fallback
  if (kind === 'pdf') return validPdfName(filename) ? filename : fallback
  if (utf8ByteLength(filename) > 80 || filename.length < expected.length + 1 || path.basename(filename) !== filename) return fallback
  if (WINDOWS_INVALID_FILENAME_RE.test(filename) || filename.includes('..') || isWindowsReservedFilename(filename) || filename === '.' || filename === '..') return fallback
  if (path.extname(filename).toLowerCase() !== expected) return fallback
  return filename
}

export function normalizeExportChoice(kind, filePath) {
  const expected = PRODUCT_TYPES.get(kind)?.extension
  if (!expected) reject('kind')
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0') || !path.isAbsolute(filePath)) reject('path', { actual: '' })
  let selected = filePath
  let appended = false
  const current = fileExtension(selected)
  if (current !== expected.slice(1)) {
    if (!current || !hasKnownFileExtension(selected)) {
      selected += expected
      appended = true
    }
  }
  const actual = path.extname(selected).toLowerCase()
  if (actual !== expected) reject('extension', { actual })
  const basename = path.basename(selected)
  if (
    !basename ||
    basename === '.' ||
    basename === '..' ||
    basename.includes('..') ||
    utf8ByteLength(basename) > 200 ||
    /[. ]$/.test(basename) ||
    WINDOWS_INVALID_FILENAME_RE.test(basename) ||
    isWindowsReservedFilename(basename)
  ) reject('name', { actual })
  return { directory: path.dirname(selected), basename, appended }
}

// Directory durability is best-effort: some volumes and network shares refuse
// to open or flush a directory handle, and that must never report a completed
// export as failed. `openDirectory` exists so tests can force both failures.
export async function syncExportDirectory(directory, openDirectory = open) {
  try {
    const handle = await openDirectory(directory, constants.O_RDONLY | (constants.O_DIRECTORY || 0))
    try { await handle.sync() } catch { /* Best-effort after the rename. */ }
    finally { await handle.close().catch(() => {}) }
  } catch { /* Best-effort after the rename. */ }
}

const EXPORT_READBACK_CHUNK_BYTES = 1024 * 1024

/** Exact staged-byte verification through the owned write handle. The staged
 * file must hold `payload` and nothing more; a short, long or differing file
 * rejects identically to a whole-file comparison. */
async function verifyStagedExport(handle, payload) {
  // Size the window to the file so a folder export of many small assets does
  // not allocate a megabyte per entry.
  const chunk = Buffer.alloc(Math.max(1, Math.min(EXPORT_READBACK_CHUNK_BYTES, payload.length)))
  for (let offset = 0; offset < payload.length;) {
    const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, payload.length - offset), offset)
    if (!bytesRead || !chunk.subarray(0, bytesRead).equals(payload.subarray(offset, offset + bytesRead))) reject('write')
    offset += bytesRead
  }
  const { bytesRead } = await handle.read(chunk, 0, 1, payload.length)
  if (bytesRead) reject('write')
}

async function stageProductExportFile(target, bytes) {
  const payload = Buffer.from(bytes)
  const temporary = path.join(path.dirname(target), `.futureox-export-${randomUUID()}.tmp`)
  // O_RDWR so the staged bytes can be verified through the handle we already own.
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0)
  const handle = await open(temporary, flags, 0o600)
  try {
    await handle.writeFile(payload)
    await handle.sync()
    // Validate the bytes we own before publishing. A separate export may
    // replace the destination once this rename has completed. Reading back
    // through the handle we already own keeps the verification exact without
    // a second whole-file Buffer.
    await verifyStagedExport(handle, payload)
    await handle.close()
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  return { temporary, payload }
}

async function writeProductExportFile(target, bytes) {
  const { temporary } = await stageProductExportFile(target, bytes)
  try { await rename(temporary, target) }
  catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  await syncExportDirectory(path.dirname(target))
}

export async function publishProductExport(choice, bytes, { confirmReplace } = {}) {
  const directory = await realpath(choice.directory)
  const directoryInfo = await lstat(directory)
  if (!directoryInfo.isDirectory()) reject('path')
  const target = path.resolve(directory, choice.basename)
  if (path.relative(directory, target) !== choice.basename) reject('path')
  let existing = null
  try { existing = await lstat(target) }
  catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && !existing.isFile()) reject('path')
  if (existing && choice.appended) {
    if (typeof confirmReplace !== 'function') reject('exists')
    if (!(await confirmReplace())) reject('cancelled')
    existing = null
    try { existing = await lstat(target) }
    catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing && !existing.isFile()) reject('path')
  }
  await writeProductExportFile(target, bytes)
  return target
}

export function publishPdfSet(selectedDirectory, filename, files) {
  const base = exportDialogName('pdf', filename).slice(0, -4)
  return publishExportFolder(selectedDirectory, `${base}-PDF-${randomUUID()}`, '.futureox-pdf-', async staging => {
    for (const file of files) await writeProductExportFile(path.join(staging, file.filename), file.bytes)
  })
}

export function publishAssetExportFolder(directoryChoice, filename, files) {
  const suggested = exportDialogName('assets-zip', filename).slice(0, -4)
  const base = suggested.replace(/^[. ]+|[. ]+$/g, '').replace(/[:*?"<>|\u007f-\u009f]/g, '_')
    .replace(WINDOWS_RESERVED_ASSET_SEGMENT, '$1_')
  const displayName = `${base || 'design-assets'}-${randomUUID().slice(0, 12)}`
  return publishExportFolder(directoryChoice, displayName, '.futureox-assets-', async staging => {
    for (const [name, bytes] of files) {
      const parts = name === 'manifest.json' ? [name] : assetSegments(name)
      const child = path.join(staging, ...parts)
      await mkdir(path.dirname(child), { recursive: true })
      await writeProductExportFile(child, bytes)
    }
  })
}

async function publishExportFolder(directoryChoice, displayName, temporaryPrefix, writeFiles) {
  if (typeof directoryChoice !== 'string' || !path.isAbsolute(directoryChoice)) reject('path')
  const directory = await realpath(directoryChoice)
  if (!(await lstat(directory)).isDirectory()) reject('path')
  const target = path.join(directory, displayName)
  const staging = await mkdtemp(path.join(directory, temporaryPrefix))
  try {
    await writeFiles(staging)
    const exists = await lstat(target).then(() => true, error => {
      if (error?.code !== 'ENOENT') throw error
      return false
    })
    if (exists) reject('exists')
    await rename(staging, target)
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  await syncExportDirectory(directory)
  return displayName
}

export function validateAssetDirectoryEntries(entries, limit = ASSET_ZIP_BYTE_LIMIT) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_ASSET_ZIP_ENTRIES - 1) reject('entries')
  const seen = new Set()
  let totalBytes = 0
  const validated = []
  for (const item of entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => key !== 'path' && key !== 'bytes')) reject('entries')
    if (!isSafeRelativeAssetPath(item.path)) reject('name')
    const key = item.path.normalize('NFC').toLowerCase()
    if (seen.has(key)) reject('entries')
    seen.add(key)
    const buffer = coerceExportBytes(item.bytes, limit)
    totalBytes += buffer.byteLength
    if (totalBytes > limit) reject('size')
    validated.push({ path: item.path, bytes: buffer })
  }
  for (const name of seen) {
    for (let slash = name.indexOf('/'); slash !== -1; slash = name.indexOf('/', slash + 1)) {
      if (seen.has(name.slice(0, slash))) reject('entries')
    }
  }
  return validated
}

async function optionalFileInfo(filename) {
  try { return await lstat(filename) }
  catch (error) { if (error?.code !== 'ENOENT') throw error }
}

function sameExportFile(actual, expected) {
  if (!actual || !expected) return actual === expected
  return actual.isFile() && actual.dev === expected.dev && actual.ino === expected.ino &&
    actual.size === expected.size && actual.mtimeMs === expected.mtimeMs
}

export async function existingAssetDirectoryTargets(rootDirectory, entries) {
  const root = await realpath(rootDirectory)
  const rootInfo = await lstat(root)
  if (!rootInfo.isDirectory()) reject('path')
  const validated = validateAssetDirectoryEntries(entries)
  const existingNames = []
  for (const entry of validated) {
    const parts = entry.path.split('/')
    const basename = parts.pop()
    let directory = root
    let complete = true
    for (const part of parts) {
      directory = path.join(directory, part)
      let info
      try { info = await lstat(directory) }
      catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (!info) { complete = false; break }
      if (info.isSymbolicLink() || !info.isDirectory() || await realpath(directory) !== directory) reject('path')
    }
    if (!complete) continue
    try {
      const info = await lstat(path.join(directory, basename))
      if (info.isSymbolicLink() || !info.isFile()) reject('path')
      existingNames.push(entry.path)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  return existingNames
}

export async function publishAssetsDirectory(rootDirectory, entries) {
  const root = await realpath(rootDirectory)
  const rootInfo = await lstat(root)
  if (!rootInfo.isDirectory()) reject('path')
  const validated = validateAssetDirectoryEntries(entries)
  const directories = new Map([[root, true]])
  const assets = []
  for (const entry of validated) {
    const parts = entry.path.split('/')
    const basename = parts.pop()
    let directory = root
    for (const part of parts) {
      const parent = directory
      directory = path.join(directory, part)
      if (directories.has(directory)) continue
      const info = directories.get(parent) ? await optionalFileInfo(directory) : undefined
      if (info && !info.isDirectory()) reject('path')
      directories.set(directory, !!info)
    }
    const target = path.join(directory, basename)
    const existing = directories.get(directory) ? await optionalFileInfo(target) : undefined
    if (existing && !existing.isFile()) reject('path')
    assets.push({ ...entry, target, directory, existing, published: false })
  }

  const createdDirectories = []
  let completed = false
  try {
    for (const [directory, existing] of directories) {
      if (existing) continue
      if (await realpath(path.dirname(directory)) !== path.dirname(directory)) reject('path')
      await mkdir(directory)
      createdDirectories.push(directory)
    }
    for (const asset of assets) {
      if (await realpath(asset.directory) !== asset.directory) reject('path')
      if (!sameExportFile(await optionalFileInfo(asset.target), asset.existing)) reject('path')
      asset.temporary = (await stageProductExportFile(asset.target, asset.bytes)).temporary
      asset.stagedInfo = await lstat(asset.temporary)
      if (asset.existing) {
        const backup = path.join(asset.directory, `.futureox-export-${randomUUID()}.bak`)
        await copyFile(asset.target, backup, constants.COPYFILE_EXCL)
        asset.backup = backup
      }
    }
    for (const asset of assets) {
      if (await realpath(asset.directory) !== asset.directory ||
          !sameExportFile(await optionalFileInfo(asset.target), asset.existing)) reject('path')
      await rename(asset.temporary, asset.target)
      asset.published = true
    }
    completed = true
    return { count: assets.length, displayName: path.basename(root) }
  } catch (error) {
    let rollbackFailed = false
    for (const asset of [...assets].reverse()) {
      if (!asset.published) continue
      try {
        if (await realpath(asset.directory) !== asset.directory ||
            !sameExportFile(await optionalFileInfo(asset.target), asset.stagedInfo)) {
          throw new Error('Export target changed before rollback')
        }
        if (asset.backup) await rename(asset.backup, asset.target)
        else await rm(asset.target)
        asset.published = false
      } catch {
        rollbackFailed = true
      }
    }
    if (rollbackFailed) {
      throw Object.assign(new Error('Export rollback was incomplete. Existing copies are retained.'), { code: 'PRODUCT_EXPORT_ROLLBACK_INCOMPLETE' })
    }
    throw error
  } finally {
    for (const asset of assets) {
      if (await realpath(asset.directory).catch(() => '') !== asset.directory) continue
      if (asset.temporary) await rm(asset.temporary, { force: true }).catch(() => {})
      if (asset.backup && (completed || !asset.published)) await rm(asset.backup, { force: true }).catch(() => {})
    }
    if (!completed) {
      for (const directory of createdDirectories.reverse()) await rmdir(directory).catch(() => {})
    }
  }
}
