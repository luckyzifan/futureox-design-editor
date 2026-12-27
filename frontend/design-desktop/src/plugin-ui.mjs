import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { copyFile, lstat, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { canonicalBase64DecodedLength } from './canonical-base64.mjs'
import { desktopText } from './native-locale.mjs'
import { PLUGIN_CODEGEN_UI_BYTES, PLUGIN_SKETCH_UI_BYTES, PLUGIN_UI_BYTES } from './plugin-package.mjs'
import { createPluginUiNavigationPolicy, createPluginUiNetwork, hasWildcardAllowedDomain } from './plugin-ui-network.mjs'

export const PLUGIN_MESSAGE_BYTES = 4 * 1024 * 1024
const MAX_MESSAGE_DEPTH = 32
const MAX_PENDING_POSTS = 64
const MAX_PLUGIN_DOWNLOAD_BYTES = 64 * 1024 * 1024
const DEFERRED_CLOSE_MS = 5000
export const PLUGIN_UI_LOAD_TIMEOUT_MS = 10_000
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UI_DROP_TYPES = new Set(['image/svg+xml', 'text/plain'])
const SAFE_PLUGIN_DOWNLOAD_EXTENSIONS = new Set([
  '.zip', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.pdf',
  '.css', '.scss', '.less', '.txt', '.csv', '.xml', '.md', '.yaml', '.yml', '.tokens',
])

// Isolated plugin UI sandbox only (#4665, #4780): allow runtime template
// compilers (e.g. Vue 2 `new Function`) and local blob assets such as images
// created with URL.createObjectURL while keeping all remote scripts, frames,
// objects, forms, and raw network connections blocked. The response header and
// meta tag both use this host-owned policy; document content cannot widen it.
export const PLUGIN_UI_CSP = [
  "default-src 'none'",
  'img-src data: blob:',
  "style-src 'unsafe-inline'",
  'font-src data: blob:',
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
].join('; ')

// Standard Figma themeColors token sheet injected only when a plugin passes
// `{ themeColors: true }` to `figma.showUI` (#4633).
const FIGMA_THEME_COLORS_CSS = [
  'html { height: 100%; }',
  ':root, .figma-light {',
  '  --figma-color-bg: #ffffff;',
  '  --figma-color-bg-secondary: #f5f5f5;',
  '  --figma-color-bg-tertiary: #e6e6e6;',
  '  --figma-color-bg-hover: #f5f5f5;',
  '  --figma-color-bg-pressed: #e6e6e6;',
  '  --figma-color-bg-selected: #e5f4ff;',
  '  --figma-color-bg-selected-hover: #cde9ff;',
  '  --figma-color-bg-selected-pressed: #b6dfff;',
  '  --figma-color-bg-selected-secondary: #f2f9ff;',
  '  --figma-color-bg-selected-strong: #0d99ff;',
  '  --figma-color-bg-selected-tertiary: #f2f9ff;',
  '  --figma-color-bg-brand: #0d99ff;',
  '  --figma-color-bg-brand-hover: #007be5;',
  '  --figma-color-bg-brand-pressed: #007be5;',
  '  --figma-color-bg-brand-secondary: #0768cf;',
  '  --figma-color-bg-brand-tertiary: #e5f4ff;',
  '  --figma-color-bg-component: #9747ff;',
  '  --figma-color-bg-component-hover: #8638e5;',
  '  --figma-color-bg-component-pressed: #8638e5;',
  '  --figma-color-bg-component-secondary: #7c2bda;',
  '  --figma-color-bg-component-tertiary: #f1e5ff;',
  '  --figma-color-bg-danger: #f24822;',
  '  --figma-color-bg-danger-hover: #dc3412;',
  '  --figma-color-bg-danger-pressed: #dc3412;',
  '  --figma-color-bg-danger-secondary: #bd2915;',
  '  --figma-color-bg-danger-tertiary: #ffe2e0;',
  '  --figma-color-bg-disabled: #d9d9d9;',
  '  --figma-color-bg-disabled-secondary: #b3b3b3;',
  '  --figma-color-bg-inverse: #2c2c2c;',
  '  --figma-color-bg-onselected: #bde3ff;',
  '  --figma-color-bg-success: #14ae5c;',
  '  --figma-color-bg-warning: #ffcd29;',
  '  --figma-color-text: rgba(0, 0, 0, 0.9);',
  '  --figma-color-text-secondary: rgba(0, 0, 0, 0.5);',
  '  --figma-color-text-tertiary: rgba(0, 0, 0, 0.3);',
  '  --figma-color-text-disabled: rgba(0, 0, 0, 0.3);',
  '  --figma-color-text-hover: rgba(0, 0, 0, 0.9);',
  '  --figma-color-text-selected: #007be5;',
  '  --figma-color-text-brand: #007be5;',
  '  --figma-color-text-brand-secondary: #007be5;',
  '  --figma-color-text-brand-tertiary: #007be5;',
  '  --figma-color-text-component: #8638e5;',
  '  --figma-color-text-danger: #dc3412;',
  '  --figma-color-text-onbrand: #ffffff;',
  '  --figma-color-text-onbrand-secondary: rgba(255, 255, 255, 0.8);',
  '  --figma-color-text-onbrand-tertiary: rgba(255, 255, 255, 0.4);',
  '  --figma-color-text-oncomponent: #ffffff;',
  '  --figma-color-text-ondanger: #ffffff;',
  '  --figma-color-text-ondisabled: #ffffff;',
  '  --figma-color-text-oninverse: rgba(255, 255, 255, 0.9);',
  '  --figma-color-text-onselected: rgba(0, 0, 0, 0.9);',
  '  --figma-color-text-onselected-strong: #ffffff;',
  '  --figma-color-text-success: #009951;',
  '  --figma-color-text-warning: #975102;',
  '  --figma-color-icon: rgba(0, 0, 0, 0.9);',
  '  --figma-color-icon-secondary: rgba(0, 0, 0, 0.5);',
  '  --figma-color-icon-tertiary: rgba(0, 0, 0, 0.3);',
  '  --figma-color-icon-disabled: rgba(0, 0, 0, 0.3);',
  '  --figma-color-icon-hover: rgba(0, 0, 0, 0.9);',
  '  --figma-color-icon-pressed: #007be5;',
  '  --figma-color-icon-selected: #007be5;',
  '  --figma-color-icon-brand: #007be5;',
  '  --figma-color-icon-component: #8638e5;',
  '  --figma-color-icon-danger: #f24822;',
  '  --figma-color-icon-onbrand: #ffffff;',
  '  --figma-color-icon-oncomponent: #ffffff;',
  '  --figma-color-icon-ondanger: #ffffff;',
  '  --figma-color-icon-ondisabled: #ffffff;',
  '  --figma-color-icon-oninverse: rgba(255, 255, 255, 0.9);',
  '  --figma-color-icon-onselected: rgba(0, 0, 0, 0.9);',
  '  --figma-color-icon-onselected-strong: #ffffff;',
  '  --figma-color-border: #e6e6e6;',
  '  --figma-color-border-strong: #2c2c2c;',
  '  --figma-color-border-disabled: #e6e6e6;',
  '  --figma-color-border-disabled-strong: rgba(0, 0, 0, 0.3);',
  '  --figma-color-border-selected: #0d99ff;',
  '  --figma-color-border-selected-strong: #007be5;',
  '  --figma-color-border-brand: #bde3ff;',
  '  --figma-color-border-brand-strong: #007be5;',
  '  --figma-color-border-component: #e4ccff;',
  '  --figma-color-border-component-strong: #8638e5;',
  '  --figma-color-border-danger: #ffc7c2;',
  '  --figma-color-border-danger-strong: #dc3412;',
  '  --figma-color-border-onbrand: #007be5;',
  '  --figma-color-border-onbrand-strong: #ffffff;',
  '  --figma-color-border-onselected: #bde3ff;',
  '  --figma-color-border-onselected-strong: rgba(0, 0, 0, 0.9);',
  '}',
  '.figma-dark {',
  '  --figma-color-bg: #2c2c2c;',
  '  --figma-color-bg-secondary: #383838;',
  '  --figma-color-bg-tertiary: #444444;',
  '  --figma-color-bg-hover: #383838;',
  '  --figma-color-bg-pressed: #444444;',
  '  --figma-color-bg-selected: #4a5878;',
  '  --figma-color-bg-selected-strong: #0c8ce9;',
  '  --figma-color-bg-brand: #0c8ce9;',
  '  --figma-color-bg-brand-hover: #0a6dc2;',
  '  --figma-color-bg-brand-pressed: #0a6dc2;',
  '  --figma-color-bg-danger: #e03e1a;',
  '  --figma-color-bg-disabled: #757575;',
  '  --figma-color-bg-inverse: #ffffff;',
  '  --figma-color-text: #ffffff;',
  '  --figma-color-text-secondary: rgba(255, 255, 255, 0.7);',
  '  --figma-color-text-tertiary: rgba(255, 255, 255, 0.4);',
  '  --figma-color-text-disabled: rgba(255, 255, 255, 0.4);',
  '  --figma-color-text-brand: #7cc4f8;',
  '  --figma-color-text-danger: #fca397;',
  '  --figma-color-text-onbrand: #ffffff;',
  '  --figma-color-text-ondanger: #ffffff;',
  '  --figma-color-text-oninverse: rgba(0, 0, 0, 0.9);',
  '  --figma-color-icon: #ffffff;',
  '  --figma-color-icon-secondary: rgba(255, 255, 255, 0.7);',
  '  --figma-color-icon-tertiary: rgba(255, 255, 255, 0.4);',
  '  --figma-color-icon-disabled: rgba(255, 255, 255, 0.4);',
  '  --figma-color-icon-brand: #7cc4f8;',
  '  --figma-color-icon-danger: #e03e1a;',
  '  --figma-color-icon-onbrand: #ffffff;',
  '  --figma-color-border: #444444;',
  '  --figma-color-border-strong: rgba(255, 255, 255, 0.9);',
  '  --figma-color-border-selected: #0c8ce9;',
  '  --figma-color-border-brand: #105688;',
  '  --figma-color-border-brand-strong: #7cc4f8;',
  '  --figma-color-border-danger: #7c2619;',
  '  --figma-color-border-danger-strong: #fca397;',
  '}',
].join('\n')

function sanitizePluginDownloadFilename(raw) {
  if (typeof raw !== 'string') return null
  const base = path.basename(raw.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!base || base === '.' || base === '..' || base.startsWith('.') || base.length > 180) return null
  const ext = path.extname(base).toLowerCase()
  if (!ext || !SAFE_PLUGIN_DOWNLOAD_EXTENSIONS.has(ext)) return null
  return { filename: base, ext }
}

function isAllowedPluginDownloadUrl(raw) {
  if (typeof raw !== 'string') return false
  const lower = raw.toLowerCase()
  return lower.startsWith('blob:null/') || lower.startsWith('data:')
}

async function moveFileAcrossDevices(sourcePath, targetPath) {
  try {
    await rename(sourcePath, targetPath)
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    await copyFile(sourcePath, targetPath)
  }
}

function decodeSvgNumericEntities(input) {
  return input.replace(/&#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}));?/g, (_match, hex, dec) => {
    const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10)
    if (!Number.isSafeInteger(code) || code <= 0 || code > 0x10ffff) return '\ufffd'
    try { return String.fromCodePoint(code) } catch { return '\ufffd' }
  })
}

function decodeCssEscapes(input) {
  return input
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f0-9a-fA-F]))/g, (_match, hex, literal) => {
      if (literal !== undefined) return literal
      const code = Number.parseInt(hex, 16)
      if (!Number.isSafeInteger(code) || code <= 0 || code > 0x10ffff) return '\ufffd'
      try { return String.fromCodePoint(code) } catch { return '\ufffd' }
    })
}

// Dragged SVGs are static artwork. Permit local fragment references (gradients,
// masks and symbols) and leading/trailing XML comments emitted by Sketch and
// Illustrator, but no active content, external references or XML entities.
export function validDroppedSvg(value) {
  if (typeof value !== 'string' || value.includes('\0')) return false
  let text = value.replace(/^\ufeff/, '').trim().replace(/^<\?xml\s+[^?]*\?>\s*/i, '')
  while (text.startsWith('<!--')) {
    const end = text.indexOf('-->', 4)
    if (end < 0) return false
    text = text.slice(end + 3).trimStart()
  }
  while (text.endsWith('-->')) {
    const start = text.lastIndexOf('<!--')
    if (start < 0) return false
    text = text.slice(0, start).trimEnd()
  }
  if (!/^<svg(?=[\s/>])/i.test(text) || !/(?:<\/svg\s*>|\/>)$/i.test(text)) return false
  const normalized = decodeCssEscapes(decodeSvgNumericEntities(text))
  const forbiddenMarkup = /\0|<\?|<!(?:DOCTYPE|ENTITY)|<(?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|set|animate\w*)\b|\bon[a-z]+\s*=|javascript\s*:/i
  const forbiddenRefs = /\b(?:href|src)\s*=(?!\s*["']#)|@import|url\s*\((?!\s*["']?#)/i
  if (forbiddenMarkup.test(text) || forbiddenMarkup.test(normalized)) return false
  if (forbiddenRefs.test(text) || forbiddenRefs.test(normalized)) return false
  return true
}

function clonePluginValue(value, budget, seen, depth) {
  if (depth > MAX_MESSAGE_DEPTH) throw new Error('Plugin message exceeds maximum nesting depth')
  if (value === null) {
    budget.bytes += 4
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    return null
  }
  const kind = typeof value
  if (kind === 'boolean') {
    budget.bytes += value ? 4 : 5
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    return value
  }
  if (kind === 'number') {
    budget.bytes += 8
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    return Number.isFinite(value) ? value : null
  }
  if (kind === 'string') {
    budget.bytes += Buffer.byteLength(value, 'utf8') + 2
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    return value
  }
  if (kind !== 'object') throw new Error('Plugin message must be serializable up to 4 MiB')
  if (value instanceof Uint8Array) {
    budget.bytes += value.byteLength + 16
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    return new Uint8Array(value)
  }
  if (value instanceof ArrayBuffer) {
    budget.bytes += value.byteLength + 16
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    return new Uint8Array(value.slice(0))
  }
  if (seen.has(value)) throw new Error('Plugin message cannot contain circular references')
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      budget.bytes += 2
      if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
      if (budget.limit < PLUGIN_MESSAGE_BYTES) {
        budget.bytes += Math.max(0, value.length - 1)
        if (value.length > budget.limit - budget.bytes) throw new Error('Plugin drop exceeds the byte limit')
      }
      const out = new Array(value.length)
      for (let i = 0; i < value.length; i++) {
        const item = value[i]
        const empty = item === undefined || typeof item === 'function' || typeof item === 'symbol'
        out[i] = clonePluginValue(empty ? null : item, budget, seen, depth + 1)
      }
      return out
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      throw new Error('Plugin message must be plain data or Uint8Array')
    }
    budget.bytes += 2
    if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue
      budget.bytes += Buffer.byteLength(key, 'utf8') + 4
      if (budget.bytes > budget.limit) throw new Error('Plugin message exceeds 4 MiB limit')
      out[key] = clonePluginValue(entry, budget, seen, depth + 1)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

export function jsonPluginMessage(value) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new Error('Plugin message must be JSON or Uint8Array up to 4 MiB')
  }
  return clonePluginValue(value, { bytes: 0, limit: PLUGIN_MESSAGE_BYTES }, new Set(), 0)
}

export function pluginUiSize(width, height) {
  const number = (value, fallback, min, max) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
  return { width: number(width, 300, 200, 800), height: number(height, 240, 140, 800) }
}

function skipHtmlPrologueNoise(html, start) {
  let i = start
  if (i === 0 && html.charCodeAt(0) === 0xfeff) i = 1
  while (i < html.length) {
    while (i < html.length && /[ \t\r\n\f]/.test(html[i])) i++
    if (html.startsWith('<!--', i)) {
      if (html.startsWith('<!-->', i)) { i += 5; continue }
      if (html.startsWith('<!--->', i)) { i += 6; continue }
      const end = html.indexOf('-->', i + 4)
      if (end < 0) return html.length
      i = end + 3
      continue
    }
    if (html.startsWith('<?', i)) {
      const end = html.indexOf('>', i + 2)
      if (end < 0) return html.length
      i = end + 1
      continue
    }
    break
  }
  return i
}

function readTagEnd(html, start) {
  let i = start
  let quote = ''
  while (i < html.length) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i + 1
    }
    i++
  }
  return -1
}

function matchDoctypeAt(html, pos) {
  if (html.slice(pos, pos + 9).toLowerCase() !== '<!doctype') return -1
  const next = html[pos + 9]
  if (next !== '>' && !/[ \t\r\n\f]/.test(next ?? '')) return -1
  return readTagEnd(html, pos + 9)
}

function matchStartTagAt(html, pos, tagName) {
  if (html[pos] !== '<') return -1
  const nameEnd = pos + 1 + tagName.length
  if (html.slice(pos + 1, nameEnd).toLowerCase() !== tagName) return -1
  const next = html[nameEnd]
  if (next !== '>' && next !== '/' && !/[ \t\r\n\f]/.test(next ?? '')) return -1
  return readTagEnd(html, nameEnd)
}

const LINUX_PLUGIN_TITLEBAR_HEIGHT = 28

function linuxPluginChromeHead(title, dark) {
  const bg = dark ? '#262626' : '#f4f4f5'
  const fg = dark ? '#e5e5e5' : '#27272a'
  const border = dark ? '#3f3f46' : '#e4e4e7'
  const safeTitle = JSON.stringify(String(title || 'Plugin')).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  // App-owned draggable header for frameless Linux plugin UI windows (#4977):
  // keeps `frame: false` (#3986) while letting users drag the window away from
  // the host panel and close it directly without modifying plugin scripts.
  return `<style id="futureox-linux-plugin-chrome">html{padding-top:${LINUX_PLUGIN_TITLEBAR_HEIGHT}px !important;box-sizing:border-box !important;}#futureox-linux-plugin-bar{position:fixed;top:0;left:0;right:0;height:${LINUX_PLUGIN_TITLEBAR_HEIGHT}px;display:flex;align-items:center;justify-content:space-between;padding:0 8px 0 10px;background:${bg};color:${fg};border-bottom:1px solid ${border};font:500 12px/${LINUX_PLUGIN_TITLEBAR_HEIGHT}px system-ui,-apple-system,sans-serif;box-sizing:border-box;z-index:2147483647;-webkit-app-region:drag;user-select:none;}#futureox-linux-plugin-bar button{-webkit-app-region:no-drag;border:0;background:transparent;color:inherit;width:22px;height:22px;border-radius:4px;cursor:pointer;font-size:14px;line-height:1;display:grid;place-items:center;padding:0;}#futureox-linux-plugin-bar button:hover{background:rgba(128,128,128,.2);}</style><script>(function(){function mount(){if(document.getElementById('futureox-linux-plugin-bar')||!document.documentElement)return;var bar=document.createElement('div');bar.id='futureox-linux-plugin-bar';bar.setAttribute('data-plugin-drag-bar','true');var label=document.createElement('span');label.textContent=${safeTitle};label.style.cssText='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';var btn=document.createElement('button');btn.type='button';btn.setAttribute('aria-label','Close plugin window');btn.textContent='\\u00d7';btn.addEventListener('click',function(){window.close();});bar.appendChild(label);bar.appendChild(btn);document.documentElement.appendChild(bar);}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();})();</script>`
}

function boundedUiBytes(value) {
  if (!Number.isSafeInteger(value) || value < 0) return -1
  if (value === PLUGIN_CODEGEN_UI_BYTES || value === PLUGIN_SKETCH_UI_BYTES) return value
  return Math.min(value, PLUGIN_UI_BYTES)
}

export function wrapPluginUiDocument(html, { themeColors = false, theme = 'light', linuxChrome = false, title = 'Plugin', maxUiBytes = PLUGIN_UI_BYTES } = {}) {
  if (typeof html !== 'string') throw new TypeError('Plugin UI must be a string')
  const limit = boundedUiBytes(maxUiBytes)
  if (Buffer.byteLength(html, 'utf8') > limit) {
    const error = new Error(`Plugin UI exceeds ${limit} UTF-8 bytes`)
    error.code = 'PLUGIN_UI_TOO_LARGE'
    throw error
  }
  const csp = `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_UI_CSP}">`
  const themeClass = theme === 'dark' ? 'figma-dark' : 'figma-light'
  const themeInjection = themeColors === true
    ? `<style id="figma-style">${FIGMA_THEME_COLORS_CSS}</style><script>document.documentElement.classList.add(${JSON.stringify(themeClass)});</script>`
    : ''
  const chromeInjection = linuxChrome ? linuxPluginChromeHead(title, theme === 'dark') : ''
  const injected = `${csp}${themeInjection}${chromeInjection}`
  let pos = skipHtmlPrologueNoise(html, 0)
  let doctypeEnd = -1
  const dt = matchDoctypeAt(html, pos)
  if (dt >= 0) {
    doctypeEnd = dt
    pos = skipHtmlPrologueNoise(html, dt)
  }
  let htmlEnd = -1
  const h = matchStartTagAt(html, pos, 'html')
  if (h >= 0) {
    htmlEnd = h
    pos = skipHtmlPrologueNoise(html, h)
  }
  const headEnd = matchStartTagAt(html, pos, 'head')
  if (headEnd >= 0) return `${html.slice(0, headEnd)}${injected}${html.slice(headEnd)}`
  if (htmlEnd >= 0) return `${html.slice(0, htmlEnd)}<head>${injected}</head>${html.slice(htmlEnd)}`
  if (doctypeEnd >= 0) return `${html.slice(0, doctypeEnd)}<head>${injected}</head>${html.slice(doctypeEnd)}`
  return `<!doctype html><html><head>${injected}</head><body>${html}</body></html>`
}

function pluginUiLoadError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function frameEventInfo(event, legacy, legacyIsMainFrame) {
  const details = event && typeof event === 'object' ? event : null
  const fallback = legacy && typeof legacy === 'object' ? legacy : null
  const url = typeof details?.url === 'string'
    ? details.url
    : typeof legacy === 'string' ? legacy : typeof fallback?.url === 'string' ? fallback.url : ''
  const isMainFrame = typeof details?.isMainFrame === 'boolean'
    ? details.isMainFrame
    : typeof legacyIsMainFrame === 'boolean'
      ? legacyIsMainFrame
      : typeof fallback?.isMainFrame === 'boolean' ? fallback.isMainFrame : true
  return { url, isMainFrame }
}

function sketchPluginNavigationUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 16384 || /[\u0000-\u001f\u007f]/.test(raw)) return null
  return raw.startsWith('sketch://plugin/') ? raw : null
}

export function createPluginUiHost({
  BrowserWindow,
  session,
  ipcMain,
  preloadPath,
  send,
  network = createPluginUiNetwork,
  platform = process.platform,
  reportError = null,
  dialog = null,
  getParent = null,
  getLocale = () => 'zh-CN',
  recoveryDir = null,
  loadTimeoutMs = PLUGIN_UI_LOAD_TIMEOUT_MS,
}) {
  const openLoadTimeout = Number.isFinite(loadTimeoutMs) && loadTimeoutMs > 0
    ? Math.min(60_000, Math.max(1, Math.floor(loadTimeoutMs)))
    : PLUGIN_UI_LOAD_TIMEOUT_MS
  // Multiple plugins may each own one sandboxed UI window. `child` tracks the
  // most recently opened/active window for legacy callers that omit a plugin
  // selector; `children` owns every live window keyed independently.
  let child = null
  const children = new Set()
  const windowKeys = new WeakMap()
  const windowPluginIds = new WeakMap()
  const windowGrants = new WeakMap()
  let pluginSession = null
  let listening = false
  const silent = new WeakSet()
  const scopes = new WeakMap()
  const urls = new WeakMap()
  const navigationPolicies = new WeakMap()
  const blockedNavigations = new WeakSet()
  const navigatedAway = new WeakSet()
  const ready = new WeakSet()
  const pendingPosts = new WeakMap()
  const uiPluginIds = new WeakMap()
  const loadCancels = new WeakMap()
  const networkNoticeSent = new WeakSet()
  const wildcardDomains = new WeakSet()
  const wildcardNoticeSent = new WeakSet()
  const messageNoticeSent = new WeakSet()
  const activeDownloads = new WeakMap()
  const closingDownloads = new Set()
  const deferredTimers = new WeakMap()
  const owners = new WeakMap()
  const focusedWindows = new WeakSet()
  const restoreFocusWindows = new WeakSet()
  const lastFocusAt = new WeakMap()
  const sketchUrlCounts = new WeakMap()
  const sketchUrlSeen = new WeakMap()
  const pendingTeardowns = new Set()
  const openingPendingPosts = new Map()
  const openingTokens = new Map()
  let latestOpeningKey = null
  let openSerial = 0
  let closeGeneration = 0

  function beginWindowTeardown(target) {
    if (!target) return null
    let wc = null
    try { wc = target.webContents ?? null } catch { wc = null }
    const hasRealWebContents = typeof wc?.isDestroyed === 'function'
    let winAlive = false
    try { winAlive = typeof target.isDestroyed === 'function' && !target.isDestroyed() } catch {}
    let wcAlive = false
    try { wcAlive = hasRealWebContents && !wc.isDestroyed() } catch {}
    // On Electron 44.7.0 (macOS), calling `new BrowserWindow` on the shared
    // `pluginSession` immediately after destroying a window can race
    // `RenderProcessHostImpl` teardown and abort the main process (#6929).
    // Capture `webContents` and attach teardown listeners BEFORE destroy() so
    // reading `target.webContents` never throws "Object has been destroyed".
    let closedEmitted = !winAlive
    let wcDestroyedEmitted = !wcAlive
    let finish = null
    const notify = () => finish?.()
    if (winAlive) {
      try { target.once?.('closed', () => { closedEmitted = true; notify() }) } catch {}
    }
    if (wcAlive) {
      try { wc.once?.('destroyed', () => { wcDestroyedEmitted = true; notify() }) } catch {}
    }
    return () => {
      let stillAlive = false
      try { stillAlive = typeof target.isDestroyed === 'function' && !target.isDestroyed() } catch {}
      // Synchronous mock windows without `webContents.isDestroyed` finish immediately.
      if (!hasRealWebContents && !stillAlive) return
      const teardown = new Promise(resolve => {
        let done = false
        let timer = null
        const complete = () => {
          if (done) return
          done = true
          if (timer) clearTimeout(timer)
          resolve()
        }
        const check = () => {
          let winGone = closedEmitted
          if (!winGone) {
            try { winGone = typeof target.isDestroyed !== 'function' || target.isDestroyed() } catch { winGone = true }
          }
          let wcGone = wcDestroyedEmitted || !hasRealWebContents
          if (!wcGone) {
            try { wcGone = wc.isDestroyed() } catch { wcGone = true }
          }
          if (winGone && wcGone) {
            // Yield one macrotask turn so Chromium finishes unregistering the
            // torn-down RenderProcessHostImpl from pluginSession before reuse.
            setTimeout(complete, 0).unref?.()
          }
        }
        finish = check
        timer = setTimeout(complete, 150)
        timer.unref?.()
        check()
      })
      pendingTeardowns.add(teardown)
      void teardown.finally(() => pendingTeardowns.delete(teardown))
    }
  }

  function restoreOwnerFocus(target) {
    const owner = owners.get(target)
    focusedWindows.delete(target)
    restoreFocusWindows.delete(target)
    if (!owner || owner.isDestroyed?.()) return
    // On Linux a frameless plugin window can close without the window manager
    // returning focus to the host; the next click then only activates the host
    // window instead of reaching PluginPanel's Close button (#5211).
    try { owner.focus?.() } catch {}
  }

  function forceCloseWindow(target) {
    if (!target || target.isDestroyed()) return
    if (focusedWindows.has(target) || target.isFocused?.() === true) restoreFocusWindows.add(target)
    const trackTeardown = beginWindowTeardown(target)
    // Use a single deterministic destroy() path rather than close() followed
    // synchronously by destroy(): on Electron 44.7.0 macOS, close() can be
    // deferred by windowShouldClose/beforeunload while destroy() rips down the
    // window, racing RenderProcessHostImpl registration on the next open (#6929).
    if (typeof target.destroy === 'function') {
      try { target.destroy() } catch {}
    } else {
      try { target.close?.() } catch {}
    }
    if (!target.isDestroyed()) {
      try { target.destroy?.() } catch {}
    }
    trackTeardown?.()
  }

  function releaseDeferredClose(target) {
    if (!closingDownloads.has(target)) return
    if ((activeDownloads.get(target) ?? 0) > 0) return
    closingDownloads.delete(target)
    const timer = deferredTimers.get(target)
    if (timer) {
      clearTimeout(timer)
      deferredTimers.delete(target)
    }
    forceCloseWindow(target)
  }

  function newestOpenWindow() {
    let newest = null
    for (const candidate of children) {
      if (!candidate.isDestroyed()) newest = candidate
    }
    return newest
  }

  function openWindowByWebContents(webContents) {
    if (!webContents) return null
    for (const candidate of children) {
      if (!candidate.isDestroyed() && !navigatedAway.has(candidate) && candidate.webContents === webContents) return candidate
    }
    return null
  }

  function openWindowByWebContentsId(webContentsId) {
    if (typeof webContentsId !== 'number') return null
    for (const candidate of children) {
      if (!candidate.isDestroyed() && !navigatedAway.has(candidate) && candidate.webContents?.id === webContentsId) return candidate
    }
    return null
  }

  function findDownloadWindow(webContents) {
    for (const candidate of children) {
      if (!candidate.isDestroyed() && !navigatedAway.has(candidate)) {
        if (!webContents || candidate.webContents === webContents) return candidate
      }
    }
    for (const candidate of closingDownloads) {
      if (!candidate.isDestroyed() && !navigatedAway.has(candidate) && candidate.webContents === webContents) {
        return candidate
      }
    }
    return null
  }

  function notifyNetworkBlocked(owner) {
    if (!owner || owner.isDestroyed() || navigatedAway.has(owner) || networkNoticeSent.has(owner)) return
    networkNoticeSent.add(owner)
    const rawLocale = getLocale?.()
    const locale = Object.hasOwn(desktopText, rawLocale) ? rawLocale : 'zh-CN'
    send('design-desktop:plugin-ui-notice', { kind: 'network-blocked' })
    try {
      owner.webContents?.send?.('design-desktop:plugin-ui-notice', { kind: 'network-blocked', locale })
    } catch {}
  }

  function notifyWildcardNetworkUnsupported(owner) {
    if (!owner || owner.isDestroyed() || navigatedAway.has(owner) || wildcardNoticeSent.has(owner)) return
    wildcardNoticeSent.add(owner)
    const rawLocale = getLocale?.()
    const locale = Object.hasOwn(desktopText, rawLocale) ? rawLocale : 'zh-CN'
    send('design-desktop:plugin-ui-notice', { kind: 'network-wildcard-unsupported' })
    try {
      owner.webContents?.send?.('design-desktop:plugin-ui-notice', { kind: 'network-wildcard-unsupported', locale })
    } catch {}
  }

  function notifyMessageRejected(owner) {
    if (!owner || owner.isDestroyed() || navigatedAway.has(owner) || messageNoticeSent.has(owner)) return
    messageNoticeSent.add(owner)
    send('design-desktop:plugin-ui-notice', { kind: 'message-rejected' })
  }

  function flushPending(target) {
    if (!target || target.isDestroyed() || navigatedAway.has(target) || !children.has(target)) return
    ready.add(target)
    const queue = pendingPosts.get(target)
    if (!queue?.length) return
    pendingPosts.set(target, [])
    for (const pluginMessage of queue) {
      if (target.isDestroyed() || !children.has(target)) break
      const pluginId = uiPluginIds.get(target)
      target.webContents.send('design-desktop:plugin-ui-deliver', { pluginMessage, ...(pluginId ? { pluginId } : {}) })
    }
  }

  function isTrustedSender(event, owner, requireMainFrame) {
    if (!owner || owner.isDestroyed() || navigatedAway.has(owner)) return false
    if (event.sender !== owner.webContents) return false
    if (requireMainFrame) {
      if (!event.senderFrame || event.senderFrame !== owner.webContents.mainFrame) return false
    } else if (event.senderFrame !== undefined && event.senderFrame !== owner.webContents.mainFrame) {
      return false
    }
    const expected = urls.get(owner)
    if (!expected) return false
    const frameUrl = event.senderFrame?.url
    if (typeof frameUrl === 'string' && frameUrl !== expected) {
      if (!navigationPolicies.get(owner)?.allows(frameUrl)) return false
      urls.set(owner, frameUrl)
    }
    return true
  }

  function ensure() {
    if (listening) return
    listening = true
    pluginSession = session.fromPartition('futureox-plugin-ui', { cache: false })
    pluginSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    pluginSession.setPermissionCheckHandler?.(() => false)
    pluginSession.setDevicePermissionHandler?.(() => false)
    pluginSession.on?.('will-download', (event, item, webContents) => {
      const owner = findDownloadWindow(webContents)
      // Fail closed when no host Save dialog or staging root is configured (#2765).
      if (!dialog?.showSaveDialog || typeof recoveryDir !== 'function' || !owner) {
        event?.preventDefault?.()
        item?.cancel?.()
        return
      }
      const downloadUrl = item?.getURL?.()
      const safeFile = sanitizePluginDownloadFilename(item?.getFilename?.())
      const totalBytes = typeof item?.getTotalBytes === 'function' ? item.getTotalBytes() : 0
      if (
        !isAllowedPluginDownloadUrl(downloadUrl) ||
        !safeFile ||
        (Number.isFinite(totalBytes) && totalBytes > MAX_PLUGIN_DOWNLOAD_BYTES) ||
        typeof item?.setSavePath !== 'function'
      ) {
        event?.preventDefault?.()
        item?.cancel?.()
        send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
        return
      }
      let stagingPath
      try {
        const stagingDir = path.join(recoveryDir(), 'pending-plugin-downloads')
        mkdirSync(stagingDir, { recursive: true, mode: 0o700 })
        stagingPath = path.join(stagingDir, `${randomUUID()}${safeFile.ext}`)
        item.setSavePath(stagingPath)
      } catch {
        event?.preventDefault?.()
        item?.cancel?.()
        send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
        return
      }
      activeDownloads.set(owner, (activeDownloads.get(owner) ?? 0) + 1)
      item.on?.('updated', () => {
        if ((item.getReceivedBytes?.() ?? 0) > MAX_PLUGIN_DOWNLOAD_BYTES) {
          item.cancel?.()
        }
      })
      item.once?.('done', (_doneEvent, state) => {
        void (async () => {
          const remaining = Math.max(0, (activeDownloads.get(owner) ?? 1) - 1)
          activeDownloads.set(owner, remaining)
          releaseDeferredClose(owner)
          try {
            if (state !== 'completed') {
              send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
              return
            }
            const stagedStat = await lstat(stagingPath)
            if (!stagedStat.isFile() || stagedStat.isSymbolicLink() || stagedStat.size > MAX_PLUGIN_DOWNLOAD_BYTES) {
              send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
              return
            }
            const text = desktopText[getLocale?.()] ?? desktopText['zh-CN']
            const extName = safeFile.ext.slice(1)
            const saveOptions = {
              title: text.savePluginDownload,
              defaultPath: safeFile.filename,
              filters: [{ name: `${extName.toUpperCase()} (${safeFile.ext})`, extensions: [extName] }],
            }
            // Attach the host Save dialog to the live plugin window that
            // initiated the download. On Linux the app-owned dialog embeds a
            // WebContentsView in its parent; using the main window leaves it
            // hidden behind the focused child plugin window (#6378). If the
            // plugin closed itself after starting the download (#4629), fall
            // back to the visible app window instead of a destroyed owner.
            let parentWin = owner && !owner.isDestroyed?.() &&
                !closingDownloads.has(owner) && owner.isVisible?.() !== false
              ? owner
              : getParent?.()
            if (!parentWin || parentWin.isDestroyed?.()) parentWin = getParent?.()
            const chosen = parentWin && !parentWin.isDestroyed?.()
              ? await dialog.showSaveDialog(parentWin, saveOptions)
              : await dialog.showSaveDialog(saveOptions)
            if (chosen?.canceled || typeof chosen?.filePath !== 'string' || !chosen.filePath) {
              send('design-desktop:plugin-ui-notice', { kind: 'download-cancelled' })
              return
            }
            const targetPath = chosen.filePath
            try {
              const existing = await lstat(targetPath)
              if (existing.isSymbolicLink() || !existing.isFile()) {
                send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
                return
              }
            } catch (error) {
              if (error?.code !== 'ENOENT') {
                send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
                return
              }
            }
            await moveFileAcrossDevices(stagingPath, targetPath)
            const savedStat = await lstat(targetPath)
            if (!savedStat.isFile() || savedStat.isSymbolicLink() || savedStat.size !== stagedStat.size) {
              send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
              return
            }
            send('design-desktop:plugin-ui-notice', { kind: 'download-saved', filename: path.basename(targetPath) })
          } catch {
            send('design-desktop:plugin-ui-notice', { kind: 'download-rejected' })
          } finally {
            await unlink(stagingPath).catch(() => {})
          }
        })()
      })
    })
    pluginSession.webRequest.onBeforeRequest((details, callback) => {
      const url = typeof details?.url === 'string' ? details.url : ''
      const lower = url.toLowerCase()
      const isFrame = details?.resourceType === 'mainFrame' || details?.resourceType === 'subFrame'
      if (url === 'about:blank' && !isFrame) {
        callback({ cancel: false })
        return
      }
      // URL equality does not imply ownership. Multiple windows may contain
      // identical HTML, and a closed window's ID cannot borrow a sibling's grant.
      const owner = details?.webContentsId === undefined
        ? (children.size === 1 ? newestOpenWindow() : null)
        : openWindowByWebContentsId(details.webContentsId)
      if (owner && !navigatedAway.has(owner) && urls.get(owner) === url && details?.resourceType !== 'subFrame') {
        callback({ cancel: false })
        return
      }
      if (details?.resourceType === 'mainFrame' && owner && !owner.isDestroyed()) {
        if (navigationPolicies.get(owner)?.allows(url)) {
          callback({ cancel: false })
          return
        }
        blockedNavigations.add(owner)
      }
      if (!isFrame && lower.startsWith('blob:null/')) {
        callback({ cancel: false })
        return
      }
      if (!isFrame && lower.startsWith('data:') &&
          !lower.startsWith('data:text/html') &&
          !lower.startsWith('data:application/xhtml')) {
        callback({ cancel: false })
        return
      }
      if (lower.startsWith('http://') || lower.startsWith('https://')) {
        if (owner && wildcardDomains.has(owner)) notifyWildcardNetworkUnsupported(owner)
        else if (owner) notifyNetworkBlocked(owner)
      }
      callback({ cancel: true })
    })
    pluginSession.webRequest.onHeadersReceived?.((details, callback) => {
      const nextHeaders = {}
      for (const [key, value] of Object.entries(details?.responseHeaders ?? {})) {
        if (key.toLowerCase() === 'content-security-policy') continue
        nextHeaders[key] = value
      }
      nextHeaders['Content-Security-Policy'] = [PLUGIN_UI_CSP]
      callback({ responseHeaders: nextHeaders })
    })
    ipcMain.on('design-desktop:plugin-ui-message', (event, value) => {
      const owner = openWindowByWebContents(event?.sender)
      if (!owner || !isTrustedSender(event, owner, true)) return
      try {
        const pluginId = uiPluginIds.get(owner)
        send('design-desktop:plugin-ui-message', {
          pluginMessage: jsonPluginMessage(value?.pluginMessage),
          ...(pluginId ? { pluginId } : {}),
        })
      } catch {
        // Fail closed, but never silently: report the bounded, content-free reason (#4717).
        // The host error reporter guards its own writes, so no extra catch here.
        reportError?.('plugin-ui-message')
        notifyMessageRejected(owner)
      }
    })
    ipcMain.on('design-desktop:plugin-ui-drop', (event, value) => {
      const owner = openWindowByWebContents(event?.sender)
      if (!owner || !isTrustedSender(event, owner, true)) return
      try {
        const drop = value?.pluginDrop
        if (!drop || typeof drop !== 'object') return
        const hasItems = Array.isArray(drop.items)
        const hasFiles = !hasItems && Array.isArray(drop.files)
        if (!hasItems && !hasFiles) return
        const entries = hasItems ? drop.items : drop.files
        if (entries.length === 0 || entries.length > 8) return
        const clientX = Number.isFinite(drop.clientX) ? drop.clientX : 0
        const clientY = Number.isFinite(drop.clientY) ? drop.clientY : 0
        const maxBytes = 512 * 1024
        const maxBase64Chars = 4 * Math.ceil(maxBytes / 3)
        const items = []
        const files = []
        let bytes = 0
        for (const entry of entries) {
          if (!entry || typeof entry.type !== 'string' || !UI_DROP_TYPES.has(entry.type)) return
          if (hasFiles) {
            if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 255 ||
                /[\\/:\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(entry.name) || /^\.+$/.test(entry.name.trim()) ||
                typeof entry.base64 !== 'string' || entry.base64.length > maxBase64Chars) return
            const byteLength = entry.base64 === '' ? 0 : canonicalBase64DecodedLength(entry.base64)
            if (byteLength < 0) return
            bytes += byteLength
            if (bytes > maxBytes) return
            if (entry.type === 'image/svg+xml' &&
                !validDroppedSvg(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(entry.base64, 'base64')))) return
            files.push({ name: entry.name, type: entry.type, base64: entry.base64 })
          } else {
            if (typeof entry.data !== 'string') return
            bytes += Buffer.byteLength(entry.data, 'utf8')
            if (bytes > maxBytes) return
            if (entry.type === 'image/svg+xml' && !validDroppedSvg(entry.data)) return
            items.push({ type: entry.type, data: entry.data })
          }
        }
        const dropMetadata = drop.dropMetadata === undefined ? undefined :
          clonePluginValue(drop.dropMetadata, { bytes, limit: maxBytes }, new Set(), 0)
        const pluginId = uiPluginIds.get(owner)
        send('design-desktop:plugin-ui-drop', {
          pluginDrop: { clientX, clientY, ...(hasItems ? { items } : { files }), ...(dropMetadata === undefined ? {} : { dropMetadata }) },
          ...(pluginId ? { pluginId } : {}),
        })
      } catch { /* Drop malformed pluginDrop payloads. */ }
    })
    ipcMain.handle('design-desktop:plugin-ui-fetch', async (event, value) => {
      const owner = openWindowByWebContents(event?.sender)
      if (!owner || !isTrustedSender(event, owner, true)) return { ok: false, error: 'Plugin UI network permission denied' }
      try {
        const response = await scopes.get(owner).fetch(value)
        if (children.has(owner) && !owner.isDestroyed() && !navigatedAway.has(owner)) return { ok: true, response }
      } catch (error) {
        const message = (error instanceof Error ? error.message : 'Plugin UI request failed').slice(0, 180)
        if (error?.reason === 'wildcard-unsupported' || (error?.code === 'PLUGIN_NETWORK_DENIED' && wildcardDomains.has(owner))) {
          notifyWildcardNetworkUnsupported(owner)
        } else if (error?.code === 'PLUGIN_NETWORK_DENIED' || /allowed|denied|permission|not allowed/i.test(message)) {
          notifyNetworkBlocked(owner)
        }
        return { ok: false, error: message }
      }
      return { ok: false, error: 'Plugin UI closed during the request' }
    })
  }
  function selectWindow(selector) {
    if (typeof selector === 'string' && selector) {
      for (const candidate of children) {
        if (candidate.isDestroyed()) continue
        if (windowKeys.get(candidate) === selector) return candidate
      }
      for (const candidate of children) {
        if (candidate.isDestroyed()) continue
        if (uiPluginIds.get(candidate) === selector) return candidate
      }
      return null
    }
    if (child && !child.isDestroyed()) return child
    return newestOpenWindow()
  }

  function closeWindow(target) {
    if (!target) return
    const existed = children.delete(target)
    if (child === target) child = newestOpenWindow()
    if (target.isDestroyed()) return
    if (!existed && !closingDownloads.has(target)) {
      // A window already removed from the live set is still finalized once.
    }
    silent.add(target)
    pendingPosts.delete(target)
    try { scopes.get(target)?.close() } catch {}
    if ((activeDownloads.get(target) ?? 0) > 0) {
      // Defer destroying the window briefly while a staged export finishes
      // writing to disk (e.g. Export .zip calling figma.closePlugin right
      // after `<a download>.click()`, #4629).
      if (focusedWindows.has(target) || target.isFocused?.() === true) restoreFocusWindows.add(target)
      target.hide?.()
      if (restoreFocusWindows.has(target)) restoreOwnerFocus(target)
      closingDownloads.add(target)
      const timer = setTimeout(() => {
        closingDownloads.delete(target)
        deferredTimers.delete(target)
        forceCloseWindow(target)
      }, DEFERRED_CLOSE_MS)
      timer.unref?.()
      deferredTimers.set(target, timer)
      return
    }
    forceCloseWindow(target)
  }

  return {
    open({
      html, width, height, title, visible = true, parent, allowedDomains,
      themeColors = false, theme = 'light', maxUiBytes = PLUGIN_UI_BYTES,
      pluginId = undefined, pluginKey = undefined, grant = undefined,
    }) {
      ensure()
      const resolvedPluginId = typeof pluginId === 'string' && pluginId && pluginId.length <= 128 ? pluginId : undefined
      const key = typeof pluginKey === 'string' && pluginKey
        ? pluginKey
        : resolvedPluginId ? `plugin:${resolvedPluginId}` : null
      const size = pluginUiSize(width, height)
      const safeTitle = typeof title === 'string' ? title.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ' ').trim().slice(0, 80) || 'Plugin' : 'Plugin'
      const linuxChrome = platform === 'linux'
      const windowHeight = linuxChrome ? size.height + LINUX_PLUGIN_TITLEBAR_HEIGHT : size.height
      // Defense in depth (#5136): offline codegen UI allowance applies only when no network domains are permitted.
      const hasNetworkDomains = Array.isArray(allowedDomains) && allowedDomains.some(d => typeof d === 'string' && d.trim() && d.trim() !== 'none')
      const requestedUiBytes = boundedUiBytes(maxUiBytes)
      const effectiveMaxUiBytes = hasNetworkDomains ? Math.min(requestedUiBytes, PLUGIN_UI_BYTES) : requestedUiBytes
      let document
      try {
        document = wrapPluginUiDocument(html, {
          themeColors: themeColors === true, theme, linuxChrome, title: safeTitle, maxUiBytes: effectiveMaxUiBytes,
        })
      } catch (error) {
        if (error && typeof error === 'object' && !error.code) error.code = 'PLUGIN_UI_LOAD_FAILED'
        throw error
      }
      const scope = network(allowedDomains)
      const navigation = createPluginUiNavigationPolicy(allowedDomains)
      const url = `data:text/html;charset=utf-8;base64,${Buffer.from(document, 'utf8').toString('base64')}`
      // On Linux, offset the frameless plugin window toward the left/lower area
      // of the parent window so large (e.g. 600x600) windows do not cover the
      // centered PluginPanel's top-right Close button (#4977).
      let position = {}
      if (linuxChrome && parent && !parent.isDestroyed() && typeof parent.getBounds === 'function') {
        const pb = parent.getBounds()
        if (pb && Number.isFinite(pb.x) && Number.isFinite(pb.y) && Number.isFinite(pb.width) && Number.isFinite(pb.height)) {
          const margin = 24
          const x = Math.round(pb.x + margin)
          const y = Math.round(pb.y + Math.max(margin, Math.min(pb.height - windowHeight - margin, Math.floor((pb.height - windowHeight) * 0.7))))
          position = { x, y }
        }
      }
      if (key) {
        for (const existing of [...children]) {
          if (windowKeys.get(existing) === key) closeWindow(existing)
        }
      } else if (child) {
        closeWindow(child)
      }
      const createAndLoadWindow = () => {
        const opened = new BrowserWindow({
          parent: parent && !parent.isDestroyed() ? parent : undefined,
          width: size.width,
          height: windowHeight,
          ...position,
          show: visible !== false,
          title: safeTitle,
          autoHideMenuBar: true,
          // #3986: Plugin UI is app-owned content; avoid stacking a system native
          // titlebar and OS window buttons on Linux, matching the other app-owned
          // frameless windows (prototype preview and Linux file dialog).
          ...(linuxChrome ? { frame: false } : {}),
          backgroundColor: themeColors === true && theme === 'dark' ? '#2c2c2c' : '#ffffff',
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: false,
            webviewTag: false,
            navigateOnDragDrop: false,
            allowRunningInsecureContent: false,
            preload: preloadPath,
            session: pluginSession,
            v8CacheOptions: 'bypassHeatCheck',
          },
        })
        if (platform === 'linux') opened.setMenuBarVisibility?.(false)
        owners.set(opened, parent && !parent.isDestroyed?.() ? parent : null)
        opened.on?.('focus', () => { focusedWindows.add(opened); lastFocusAt.set(opened, Date.now()) })
        opened.on?.('blur', () => focusedWindows.delete(opened))
        opened.on?.('close', () => {
          if (focusedWindows.has(opened) || opened.isFocused?.() === true) restoreFocusWindows.add(opened)
        })
        children.add(opened)
        child = opened
        windowKeys.set(opened, key)
        windowPluginIds.set(opened, resolvedPluginId)
        windowGrants.set(opened, typeof grant === 'string' && grant ? grant : undefined)
        scopes.set(opened, scope)
        if (hasWildcardAllowedDomain(allowedDomains)) wildcardDomains.add(opened)
        urls.set(opened, url)
        navigationPolicies.set(opened, navigation)
        const openingKey = key ?? '__default__'
        const buffered = openingPendingPosts.get(openingKey)
        openingPendingPosts.delete(openingKey)
        if (latestOpeningKey === openingKey) latestOpeningKey = null
        pendingPosts.set(opened, buffered ? buffered.slice(0, MAX_PENDING_POSTS) : [])
        if (resolvedPluginId) uiPluginIds.set(opened, resolvedPluginId)
        opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        let pendingAuthorizedNavigation = false
        let authorizedNavigationCommitted = false
        let settleLoad = null
        let failLoad = null
        // In Chromium/Electron, `did-start-navigation` fires and aborts an
        // in-flight `loadURL(data:...)` promise with ERR_ABORTED (-3) BEFORE
        // `will-frame-navigate` / `will-navigate` run (#4957). Track main-frame
        // navigation intent here so authorized hosted redirects (e.g.
        // drag-and-drop-hosted under themeColors) survive the superseded data:
        // abort while unauthorized targets immediately classify as blocked.
        opened.webContents.on('did-start-navigation', (event, legacyUrl, legacyInPlace, legacyIsMainFrame) => {
          const isInPlace = event?.isSameDocument === true || event?.isInPlace === true || legacyInPlace === true
          if (isInPlace) return
          const { url: nextUrl, isMainFrame } = frameEventInfo(event, legacyUrl, legacyIsMainFrame)
          if (!isMainFrame || !nextUrl || nextUrl === urls.get(opened) || sketchPluginNavigationUrl(nextUrl)) return
          if (navigation.allows(nextUrl)) {
            pendingAuthorizedNavigation = true
            authorizedNavigationCommitted = false
            return
          }
          blockedNavigations.add(opened)
        })
        const handleBlockedNavigation = (event, legacyUrl) => {
          const { url: nextUrl, isMainFrame } = frameEventInfo(event, legacyUrl)
          if (isMainFrame) {
            const sketchUrl = sketchPluginNavigationUrl(nextUrl)
            if (sketchUrl) {
              event.preventDefault()
              const now = Date.now()
              const seen = sketchUrlSeen.get(opened)
              if (seen && seen.url === sketchUrl && now - seen.at < 1000) return
              sketchUrlSeen.set(opened, { url: sketchUrl, at: now })
              const count = sketchUrlCounts.get(opened) ?? 0
              if (count < 128) {
                sketchUrlCounts.set(opened, count + 1)
                send('design-desktop:plugin-ui-sketch-url', { url: sketchUrl })
              }
              return
            }
          }
          if (isMainFrame && navigation.allows(nextUrl)) {
            pendingAuthorizedNavigation = true
            if (nextUrl !== urls.get(opened)) authorizedNavigationCommitted = false
            return
          }
          if (isMainFrame) blockedNavigations.add(opened)
          event.preventDefault()
        }
        opened.webContents.on('will-navigate', handleBlockedNavigation)
        opened.webContents.on('will-frame-navigate', handleBlockedNavigation)
        opened.webContents.on('will-redirect', handleBlockedNavigation)
        opened.webContents.on('will-attach-webview', event => { event.preventDefault() })
        opened.webContents.on('did-navigate', (_event, nextUrl) => {
          if (nextUrl === urls.get(opened)) return
          if (navigation.allows(nextUrl)) {
            urls.set(opened, nextUrl)
            authorizedNavigationCommitted = true
            return
          }
          navigatedAway.add(opened)
          try { scope.close() } catch {}
        })
        opened.webContents.on('did-navigate-in-page', (_event, nextUrl, isMainFrame) => {
          if (isMainFrame === false) return
          if (navigation.allows(nextUrl)) urls.set(opened, nextUrl)
        })
        opened.webContents.on('before-input-event', (_event, input) => {
          // Forwarding bare Escape lets the user dismiss the modal PluginPanel
          // host to return to the canvas while keeping the plugin UI running (#4977).
          if (input?.type === 'keyDown' && input.key === 'Escape' && !input.control && !input.meta && !input.alt && !input.shift && !input.isAutoRepeat && !input.isComposing) {
            send('design-desktop:plugin-ui-notice', { kind: 'dismiss-host' })
          }
        })
        opened.webContents.on('did-finish-load', () => {
          // Ignore the superseded initial data: document's did-finish-load while
          // an authorized hosted navigation is still in flight, so dead ports
          // still fail closed and queued messages deliver to the hosted page (#4957).
          if (pendingAuthorizedNavigation && !authorizedNavigationCommitted && !blockedNavigations.has(opened)) return
          pendingAuthorizedNavigation = false
          authorizedNavigationCommitted = false
          flushPending(opened)
          settleLoad?.()
        })
        opened.webContents.on('did-fail-load', (_event, errorCode, _description, _validatedUrl, isMainFrame) => {
          if (isMainFrame === false) return
          // Chromium aborts (-3) the superseded initial data: load when an
          // authorized main-frame navigation starts before load completion (#4957).
          if (errorCode === -3 && pendingAuthorizedNavigation && !blockedNavigations.has(opened)) return
          pendingAuthorizedNavigation = false
          authorizedNavigationCommitted = false
          failLoad?.()
        })
        opened.webContents.on?.('render-process-gone', (_event, details) => {
          pendingAuthorizedNavigation = false
          authorizedNavigationCommitted = false
          if (!silent.has(opened) && details?.reason !== 'clean-exit') {
            reportError?.('plugin-ui-render-gone')
          }
          failLoad?.()
          if (!opened.isDestroyed()) forceCloseWindow(opened)
        })
        opened.on('closed', () => {
          const silentClose = silent.has(opened)
          // A Linux frameless close can blur before the window manager emits
          // closed. Treat a just-focused user-closed window as focused too so
          // the owner regains keyboard focus and Close/Escape reach the manager.
          const restoreFocus = restoreFocusWindows.has(opened) || focusedWindows.has(opened) ||
            (!silentClose && Date.now() - (lastFocusAt.get(opened) ?? 0) < 1500)
          try {
            const cancelLoad = loadCancels.get(opened)
            loadCancels.delete(opened)
            try { cancelLoad?.(new Error('Plugin UI closed before loading finished')) } catch {}
            try { scope.close() } catch {}
            pendingPosts.delete(opened)
            closingDownloads.delete(opened)
            const timer = deferredTimers.get(opened)
            if (timer) {
              clearTimeout(timer)
              deferredTimers.delete(opened)
            }
          } finally {
            try {
              children.delete(opened)
              if (child === opened) child = newestOpenWindow()
              if (restoreFocus && !child) restoreOwnerFocus(opened)
              else { focusedWindows.delete(opened); restoreFocusWindows.delete(opened); owners.delete(opened) }
            } catch {}
            if (!silentClose) {
              const closedKey = windowKeys.get(opened)
              const closedPluginId = windowPluginIds.get(opened) ?? uiPluginIds.get(opened)
              const closedGrant = windowGrants.get(opened)
              try {
                send('design-desktop:plugin-ui-closed', {
                  closed: true,
                  ...(closedKey ? { pluginKey: closedKey } : {}),
                  ...(closedPluginId ? { pluginId: closedPluginId } : {}),
                  ...(closedGrant ? { grant: closedGrant } : {}),
                })
              } catch {}
            }
          }
        })
        return new Promise((resolve, reject) => {
          let settled = false
          let timer = null
          const finish = error => {
            if (settled) return false
            settled = true
            if (timer) {
              clearTimeout(timer)
              timer = null
            }
            loadCancels.delete(opened)
            if (error) reject(error)
            else resolve()
            return true
          }
          const fail = error => {
            if (finish(error)) reportError?.('plugin-ui-load')
          }
          settleLoad = () => finish(null)
          failLoad = () => {
            if (settled) return
            const blocked = blockedNavigations.has(opened)
            fail(pluginUiLoadError(
              blocked ? 'PLUGIN_UI_NAVIGATION_BLOCKED' : 'PLUGIN_UI_LOAD_FAILED',
              blocked ? 'Plugin UI navigation was blocked by host policy' : 'Plugin UI failed to load',
            ))
            if (!opened.isDestroyed()) forceCloseWindow(opened)
          }
          loadCancels.set(opened, error => finish(error))
          timer = setTimeout(() => {
            fail(pluginUiLoadError('PLUGIN_UI_LOAD_TIMEOUT', 'Plugin UI failed to load within the host timeout'))
            if (!opened.isDestroyed()) forceCloseWindow(opened)
          }, openLoadTimeout)
          timer.unref?.()
          let loading
          try {
            loading = opened.loadURL(url)
          } catch (error) {
            loading = Promise.reject(error)
          }
          Promise.resolve(loading)
            .then(() => {
              if (pendingAuthorizedNavigation && !authorizedNavigationCommitted && !blockedNavigations.has(opened)) return
              flushPending(opened)
              finish(null)
            }, error => {
              const isAborted = error?.code === 'ERR_ABORTED' || error?.errno === -3 || /\bERR_ABORTED\b|\(-3\)/.test(String(error?.message ?? ''))
              if (isAborted && pendingAuthorizedNavigation && !blockedNavigations.has(opened)) return
              failLoad()
            })
        })
      }
      if (pendingTeardowns.size === 0) return createAndLoadWindow()
      const openingKey = key ?? '__default__'
      const token = ++openSerial
      const generation = closeGeneration
      openingTokens.set(openingKey, token)
      openingPendingPosts.set(openingKey, [])
      latestOpeningKey = openingKey
      return Promise.all([...pendingTeardowns]).then(() => {
        if (generation !== closeGeneration || openingTokens.get(openingKey) !== token) {
          try { scope.close() } catch {}
          throw new Error('Plugin UI closed before loading finished')
        }
        openingTokens.delete(openingKey)
        return createAndLoadWindow()
      })
    },
    post(pluginMessage, pluginId = undefined) {
      const target = selectWindow(pluginId)
      if (!target || target.isDestroyed() || navigatedAway.has(target)) {
        const openingKey = typeof pluginId === 'string' && pluginId
          ? (openingPendingPosts.has(pluginId) ? pluginId : openingPendingPosts.has(`plugin:${pluginId}`) ? `plugin:${pluginId}` : null)
          : latestOpeningKey
        if (openingKey && openingPendingPosts.has(openingKey)) {
          const safe = jsonPluginMessage(pluginMessage)
          const queue = openingPendingPosts.get(openingKey)
          if (queue.length >= MAX_PENDING_POSTS) throw new Error('Plugin UI message queue is full')
          queue.push(safe)
        }
        return
      }
      const safe = jsonPluginMessage(pluginMessage)
      if (typeof pluginId === 'string' && pluginId && pluginId.length <= 128 && !uiPluginIds.get(target)) {
        uiPluginIds.set(target, pluginId)
      }
      if (!ready.has(target)) {
        const queue = pendingPosts.get(target)
        if (queue) {
          if (queue.length >= MAX_PENDING_POSTS) throw new Error('Plugin UI message queue is full')
          queue.push(safe)
          return
        }
      }
      const effectiveId = uiPluginIds.get(target)
      target.webContents.send('design-desktop:plugin-ui-deliver', { pluginMessage: safe, ...(effectiveId ? { pluginId: effectiveId } : {}) })
    },
    resize(width, height, selector = undefined) {
      const target = selectWindow(selector)
      if (!target || target.isDestroyed()) return
      const size = pluginUiSize(width, height)
      target.setSize?.(size.width, platform === 'linux' ? size.height + LINUX_PLUGIN_TITLEBAR_HEIGHT : size.height)
    },
    setVisible(visible, selector = undefined) {
      const target = selectWindow(selector)
      if (!target || target.isDestroyed()) return
      if (visible) target.show?.()
      else target.hide?.()
    },
    close(selector = undefined) {
      if (typeof selector === 'string' && selector) {
        for (const key of [selector, `plugin:${selector}`]) {
          openingTokens.delete(key)
          openingPendingPosts.delete(key)
          if (latestOpeningKey === key) latestOpeningKey = null
        }
        for (const candidate of [...children]) {
          if (windowKeys.get(candidate) === selector || uiPluginIds.get(candidate) === selector) closeWindow(candidate)
        }
        return
      }
      closeGeneration += 1
      openingTokens.clear()
      openingPendingPosts.clear()
      latestOpeningKey = null
      const alreadyDeferred = [...closingDownloads]
      for (const candidate of [...children]) closeWindow(candidate)
      for (const candidate of alreadyDeferred) {
        if (candidate.isDestroyed()) continue
        closingDownloads.delete(candidate)
        const timer = deferredTimers.get(candidate)
        if (timer) {
          clearTimeout(timer)
          deferredTimers.delete(candidate)
        }
        silent.add(candidate)
        forceCloseWindow(candidate)
      }
      if (!children.size) child = null
    },
  }
}
