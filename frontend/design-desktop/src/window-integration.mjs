import path from 'node:path'
import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import {
  appendMissingExtension,
  isWindowsReservedFilename,
  utf8ByteLength,
  WINDOWS_INVALID_FILENAME_RE,
} from './save-filename.mjs'
import { writePrintPdfAtomic } from './print-pdf-write.mjs'

export const MAC_TABBING_IDENTIFIER = 'futureox-design-document'
export const PRINT_HTML_BYTE_LIMIT = 32 * 1024 * 1024
export const PRINT_NAMED_PAGE_SIZES = new Set(['A4', 'A3', 'Letter', 'Legal', 'Tabloid'])
/** Hidden print windows must still load and print on Linux, where a
 * background-throttled/presentation-gated renderer can leave printToPDF
 * pending forever. */
export const PRINT_LOAD_TIMEOUT_MS = 30_000
export const PRINT_PDF_TIMEOUT_MS = 120_000
export const PRINT_WRITE_TIMEOUT_MS = 30_000
const PRINT_REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** Host-owned registry of hidden print windows. A renderer can only close a
 * window it created itself, addressed by the opaque request id it submitted. */
const activeHostPrints = new Map()
const PRINT_ALLOWED_KEYS = new Set([
  'mode',
  'landscape',
  'pageSize',
  'marginsType',
  'margins',
  'scaleFactor',
  'printBackground',
  'html',
  'filename',
  'requestId',
  'deviceName',
])
const PRINT_MARGIN_KEYS = new Set(['top', 'bottom', 'left', 'right'])
const FORBIDDEN_PRINT_TAG_RE = /<\s*(?:script|iframe|object|embed|applet|base|link)\b|<\s*meta\b[^>]*http-equiv\s*=\s*['"]?\s*refresh\b/i
const FORBIDDEN_PRINT_SCHEME_RE = /(?:javascript|vbscript)\s*:/i
const FORBIDDEN_PRINT_ATTR_URL_RE = /\b(?:src|href|action|formaction|poster|data|srcset|xlink:href|cite|background|codebase)\s*=\s*(?:["']\s*(?:https?:|file:|ftp:|\/\/)|(?:https?:|file:|ftp:|\/\/))/i
const PRINT_RESOURCE_ATTRIBUTE = /^(?:src|href|action|formaction|poster|data|srcset|xlink:href|cite|background|codebase|style|ping|srcdoc)$/
const FORBIDDEN_PRINT_CSS_URL_RE = /url\(\s*['"]?\s*(?:https?:|file:|ftp:|\/\/)/i

function decodePrintCssEscapes(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '\uFFFD'
      try { return String.fromCodePoint(code) } catch { return '\uFFFD' }
    })
    .replace(/\\([^\n\r\f0-9a-f])/gi, '$1')
}

function hasForbiddenPrintCss(css) {
  const decoded = decodePrintCssEscapes(css)
  return /@import\b/i.test(decoded) || FORBIDDEN_PRINT_CSS_URL_RE.test(decoded) || FORBIDDEN_PRINT_SCHEME_RE.test(decoded)
}

/** Event handler attributes are only active inside a parsed tag and outside
 * quoted values. Scanning the tag attributes avoids whole-document false
 * positives from titles/text such as "Online=1" or base64 payloads. */
function hasForbiddenPrintMarkup(html) {
  for (let index = 0; index < html.length; index++) {
    if (html[index] !== '<') continue
    if (html.startsWith('<!--', index)) {
      const end = html.indexOf('-->', index + 4)
      if (end < 0) return true
      index = end + 2
      continue
    }
    let cursor = index + 1
    if (html[cursor] === '/') cursor++
    if (!/[a-z]/i.test(html[cursor] ?? '')) continue
    const tagStart = cursor
    while (cursor < html.length && !/[\s/>]/.test(html[cursor])) cursor++
    const tagName = html.slice(tagStart, cursor).toLowerCase()
    const styleBlock = tagName === 'style' && html[index + 1] !== '/'
    while (cursor < html.length) {
      while (cursor < html.length && /[\s/]/.test(html[cursor])) cursor++
      if (cursor >= html.length || html[cursor] === '>') break
      const nameStart = cursor
      while (cursor < html.length && !/[\s=/>]/.test(html[cursor])) cursor++
      const name = html.slice(nameStart, cursor).toLowerCase()
      if (cursor === nameStart) { cursor++; continue }
      while (cursor < html.length && /\s/.test(html[cursor])) cursor++
      let hasValue = false
      if (html[cursor] === '=') {
        hasValue = true
        cursor++
        while (cursor < html.length && /\s/.test(html[cursor])) cursor++
        const valueStart = cursor
        if (html[cursor] === '"' || html[cursor] === "'") {
          const quote = html[cursor++]
          const endQuote = html.indexOf(quote, cursor)
          if (endQuote < 0) return true
          cursor = endQuote + 1
        } else {
          while (cursor < html.length && !/[\s>]/.test(html[cursor])) cursor++
        }
        const rawValue = html.slice(valueStart, cursor)
        // Raster print resources are self-contained. Encoded attribute values
        // are unnecessary here, but remain valid in titles and alt text.
        if (name === 'srcdoc') return true
        if (PRINT_RESOURCE_ATTRIBUTE.test(name) && rawValue.includes('&')) return true
        if (name === 'style' && hasForbiddenPrintCss(rawValue)) return true
        if (tagName === 'meta' && name === 'http-equiv') {
          const unquoted = rawValue.replace(/^["']|["']$/g, '').trim()
          if (unquoted.includes('&') || /^refresh$/i.test(unquoted)) return true
        }
      }
      if (hasValue && name.length > 2 && name.startsWith('on')) return true
    }
    if (styleBlock) {
      const closeStyle = /<\/style\b/ig
      closeStyle.lastIndex = cursor
      const close = closeStyle.exec(html)
      if (!close || hasForbiddenPrintCss(html.slice(cursor, close.index))) return true
      cursor = close.index - 1
    }
    index = cursor
  }
  return false
}

function hasForbiddenPrintHtml(html) {
  return (
    FORBIDDEN_PRINT_TAG_RE.test(html) ||
    FORBIDDEN_PRINT_SCHEME_RE.test(html) ||
    hasForbiddenPrintMarkup(html) ||
    FORBIDDEN_PRINT_ATTR_URL_RE.test(html) ||
    FORBIDDEN_PRINT_CSS_URL_RE.test(html)
  )
}

// Native caption buttons retain system hit testing, snapping and window state.
// Their transparent background lets the renderer paint the whole tab strip.
export function desktopTitleBarOptions(platform, nativeTheme) {
  if (platform !== 'win32' && platform !== 'linux') return {}
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      height: 38,
      color: '#00000000',
      symbolColor: nativeTheme?.shouldUseDarkColors ? '#ffffff' : '#282828',
    },
  }
}

/** macOS-specific BrowserWindow presentation and native tab grouping options. */
export function macWindowOptions(platform) {
  if (platform !== 'darwin') return {}
  return {
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 },
    tabbingIdentifier: MAC_TABBING_IDENTIFIER,
  }
}

/** Sync the macOS title-bar proxy icon / represented filename for a real local file,
 * or clear it ('') for unsaved documents and Home. */
export function syncRepresentedFilename(targetWindow, filePath, platform) {
  if (platform !== 'darwin') return null
  if (!targetWindow || targetWindow.isDestroyed?.()) return null
  if (typeof targetWindow.setRepresentedFilename !== 'function') return null
  const next =
    typeof filePath === 'string' &&
    filePath.length > 0 &&
    filePath.length <= 32768 &&
    !filePath.includes('\0') &&
    path.isAbsolute(filePath)
      ? filePath
      : ''
  targetWindow.setRepresentedFilename(next)
  return next
}

let cachedMacDockIcon

/** Apply host-owned macOS Dock artwork. Packaged apps already embed the
 * multi-resolution `.icns`, so only unpackaged development sessions substitute
 * Electron's default Dock tile. The 512 px downscale is cached across window
 * rebuilds to avoid repeating the synchronous decode/resize. */
export function applyMacDockIcon(brandIcon, { platform = process.platform, isPackaged = false, app, nativeImage } = {}) {
  if (platform !== 'darwin' || isPackaged || !brandIcon || typeof nativeImage?.createFromPath !== 'function') return null
  if (!cachedMacDockIcon || cachedMacDockIcon.path !== brandIcon) {
    const source = nativeImage.createFromPath(brandIcon)
    if (!source || (typeof source.isEmpty === 'function' && source.isEmpty())) return null
    cachedMacDockIcon = { path: brandIcon, image: source.resize({ width: 512, height: 512 }) }
  }
  app?.dock?.setIcon?.(cachedMacDockIcon.image)
  return cachedMacDockIcon.image
}

/** Host-owned validation for BrowserWindow.setProgressBar.
 * Accepts -1 (clear) or a finite ratio in [0, 1]. Fails closed on anything else. */
export function normalizeWindowProgress(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Window progress must be -1 or a finite number between 0 and 1')
  }
  if (value === -1) return -1
  if (value < 0 || value > 1) {
    throw new TypeError('Window progress must be -1 or a finite number between 0 and 1')
  }
  return value
}

export function applyWindowProgress(targetWindow, value) {
  const normalized = normalizeWindowProgress(value)
  if (targetWindow && !targetWindow.isDestroyed?.() && typeof targetWindow.setProgressBar === 'function') {
    targetWindow.setProgressBar(normalized)
  }
  return normalized
}

export function sanitizePrintPdfName(raw) {
  const base = typeof raw === 'string' ? path.basename(raw.trim()) : ''
  const cleaned = Array.from(base)
    .map(ch => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 || '/\\:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
  const stem = cleaned.replace(/\.pdf$/i, '') || 'Untitled'
  return isWindowsReservedFilename(stem) ? 'Untitled.pdf' : stem + '.pdf'
}

/** Validate host-bounded print / printToPDF request from the renderer. */
export function validatePrintRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Print request must be an object')
  }
  for (const key of Object.keys(value)) {
    if (!PRINT_ALLOWED_KEYS.has(key)) {
      throw new TypeError(`Unexpected print option: ${key}`)
    }
  }
  const mode = value.mode ?? 'print'
  if (mode !== 'print' && mode !== 'pdf') {
    throw new TypeError('Unsupported print mode')
  }
  const landscape = value.landscape ?? false
  if (typeof landscape !== 'boolean') {
    throw new TypeError('Invalid print orientation')
  }
  let pageSize = value.pageSize ?? 'A4'
  if (typeof pageSize === 'string') {
    if (!PRINT_NAMED_PAGE_SIZES.has(pageSize)) {
      throw new TypeError('Unsupported print page size')
    }
  } else if (pageSize && typeof pageSize === 'object' && !Array.isArray(pageSize)) {
    const keys = Object.keys(pageSize)
    if (keys.length !== 2 || !keys.includes('width') || !keys.includes('height')) {
      throw new TypeError('Custom print page size must contain width and height')
    }
    const { width, height } = pageSize
    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 50_000 ||
      width > 2_000_000 ||
      height < 50_000 ||
      height > 2_000_000
    ) {
      throw new TypeError('Custom print page size out of bounds')
    }
    pageSize = { width: Math.round(width), height: Math.round(height) }
  } else {
    throw new TypeError('Invalid print page size')
  }

  const marginsType = value.marginsType ?? 'default'
  if (!['default', 'none', 'minimum'].includes(marginsType)) {
    throw new TypeError('Invalid print margins type')
  }

  let margins
  if (value.margins !== undefined) {
    if (!value.margins || typeof value.margins !== 'object' || Array.isArray(value.margins)) {
      throw new TypeError('Invalid print margins')
    }
    for (const key of Object.keys(value.margins)) {
      if (!PRINT_MARGIN_KEYS.has(key)) throw new TypeError(`Unexpected print margin key: ${key}`)
    }
    margins = {}
    for (const key of PRINT_MARGIN_KEYS) {
      const v = value.margins[key]
      if (v === undefined) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 4) {
        throw new TypeError('Print margins must be between 0 and 4 inches')
      }
      margins[key] = v
    }
  }

  const scaleFactor = value.scaleFactor ?? 100
  if (typeof scaleFactor !== 'number' || !Number.isFinite(scaleFactor) || scaleFactor < 10 || scaleFactor > 400) {
    throw new TypeError('Print scale factor must be between 10 and 400')
  }
  const printBackground = value.printBackground ?? true
  if (typeof printBackground !== 'boolean') {
    throw new TypeError('Invalid printBackground option')
  }

  let html
  if (value.html !== undefined) {
    if (typeof value.html !== 'string' || value.html.length === 0) {
      throw new TypeError('Invalid printable HTML document')
    }
    const bytes = Buffer.byteLength(value.html, 'utf8')
    if (bytes > PRINT_HTML_BYTE_LIMIT) {
      throw new TypeError('Printable document exceeds 32 MiB host limit')
    }
    if (hasForbiddenPrintHtml(value.html)) {
      throw new TypeError('Printable document contains forbidden active or external content')
    }
    html = value.html
  }

  const filename = value.filename === undefined ? 'Untitled.pdf' : sanitizePrintPdfName(value.filename)
  const requestId = value.requestId === undefined
    ? undefined
    : typeof value.requestId === 'string' && PRINT_REQUEST_ID_RE.test(value.requestId)
      ? value.requestId
      : (() => { throw new TypeError('Invalid print request id') })()
  let deviceName
  if (value.deviceName !== undefined) {
    if (typeof value.deviceName !== 'string' || value.deviceName.length === 0 || value.deviceName.length > 256 ||
        /[\u0000-\u001f\u007f]/.test(value.deviceName)) {
      throw new TypeError('Invalid printer device name')
    }
    deviceName = value.deviceName
  }
  return { mode, landscape, pageSize, marginsType, margins, scaleFactor: Math.round(scaleFactor), printBackground, html, filename, requestId, deviceName }
}

function electronPageSizeForPdf(pageSize) {
  if (typeof pageSize === 'string') return pageSize
  // Electron printToPDF expects inches when an object is given; validatePrintRequest stores microns.
  return {
    width: pageSize.width / 25_400,
    height: pageSize.height / 25_400,
  }
}

function timeoutError(code, message) {
  return Object.assign(new Error(message), { code })
}

function withTimeout(promise, ms, code, message) {
  if (!(ms > 0) || !Number.isFinite(ms)) return promise
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError(code, message)), ms)
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}

/** A data: URL is capped by Chromium's URL length (~2 MiB). Twenty-one 2x
 * sheets already exceed it, so large printable documents are staged as a
 * local file and loaded by URL instead of being percent-encoded into a URL
 * that the renderer may never finish navigating. */
export async function stagePrintableHtml(html, writeFile) {
  const directory = await mkdtemp(path.join(tmpdir(), 'forma-print-'))
  const file = path.join(directory, 'print.html')
  try {
    // Enforce host policy before any caller markup is parsed, even for CSS
    // syntax the admission scanner doesn't recognize. Preserve standards mode.
    const policy = '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
    const staged = '<!doctype html>' + policy + html.replace(/^\s*<!doctype\s+html\s*>/i, '')
    await writeFile(file, staged, 'utf8')
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return {
    url: pathToFileURL(file).href,
    async cleanup() {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    },
  }
}

/** Cancel one submitted print/PDF job. Closing the hidden window makes a
 * pending loadURL/printToPDF reject promptly instead of waiting for the host
 * timeout. Unknown or already-finished ids are a harmless no-op. */
export function cancelHostPrint(requestId) {
  if (typeof requestId !== 'string' || !PRINT_REQUEST_ID_RE.test(requestId)) {
    throw new TypeError('Invalid print request id')
  }
  const active = activeHostPrints.get(requestId)
  if (!active) return { status: 'cancelled' }
  active.cancelled = true
  const target = active.window
  if (target && !target.isDestroyed?.()) {
    try { target.destroy?.() ?? target.close?.() } catch {}
  }
  active.cancel?.()
  return { status: 'cancelled' }
}

export async function runHostPrint({
  BrowserWindow,
  dialog,
  // Host-owned app message box (createHostMessageBox). The overwrite
  // confirmation must never fall through to the OS-native dialog (#5828).
  messageBox,
  parentWindow,
  session,
  text,
  value,
  writeFile,
  loadTimeoutMs = PRINT_LOAD_TIMEOUT_MS,
  pdfTimeoutMs = PRINT_PDF_TIMEOUT_MS,
  writeTimeoutMs = PRINT_WRITE_TIMEOUT_MS,
}) {
  const options = validatePrintRequest(value)
  if (!parentWindow || parentWindow.isDestroyed?.()) {
    return { status: 'error', code: 'WINDOW_UNAVAILABLE', message: text.printFailed }
  }
  let tempWindow = null
  let stagedHtml = null
  if (options.requestId && activeHostPrints.has(options.requestId)) {
    return { status: 'error', code: 'BUSY', message: text.printFailed }
  }
  const active = options.requestId ? { cancelled: false, window: null, cancel: null } : undefined
  if (options.requestId) activeHostPrints.set(options.requestId, active)
  try {
    applyWindowProgress(parentWindow, 0.15)
    // Choose the destination before doing any expensive PDF work. The dialog
    // stays responsive and a cancelled save performs no rasterization.
    let pdfPath
    if (options.mode === 'pdf') {
      const selection = await dialog.showSaveDialog(parentWindow, {
        title: text.printSavePdfTitle,
        defaultPath: options.filename,
        filters: [{ name: text.printPdfFilter, extensions: ['pdf'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      })
      if (selection.canceled || !selection.filePath) return { status: 'cancelled' }
      const normalizedName = appendMissingExtension(selection.filePath, 'pdf')
      pdfPath = normalizedName.path
      if (path.extname(pdfPath).toLowerCase() !== '.pdf') {
        return {
          status: 'error',
          code: 'PRINT_PDF_EXTENSION',
          message: text.productExportExtension(path.extname(pdfPath), '.pdf'),
        }
      }
      const pdfBasename = path.basename(pdfPath)
      if (
        !pdfBasename ||
        pdfBasename === '.' ||
        pdfBasename === '..' ||
        pdfBasename.includes('..') ||
        utf8ByteLength(pdfBasename) > 180 ||
        /[. ]$/.test(pdfBasename) ||
        WINDOWS_INVALID_FILENAME_RE.test(pdfBasename) ||
        isWindowsReservedFilename(pdfBasename)
      ) {
        return { status: 'error', code: 'PRINT_PDF_EXTENSION', message: text.exportSaveRejected }
      }
      let existing = null
      try { existing = await lstat(pdfPath) }
      catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
        return { status: 'error', code: 'PRINT_PDF_EXTENSION', message: text.exportSaveRejected }
      }
      if (normalizedName.appended && existing) {
        const confirmMessage = typeof messageBox === 'function'
          ? messageBox
          : typeof messageBox?.showMessageBox === 'function'
            ? (target, opts) => messageBox.showMessageBox(target, opts)
            : null
        if (!confirmMessage) {
          return { status: 'error', code: 'PRINT_PDF_EXTENSION', message: text.exportSaveRejected }
        }
        const answer = await confirmMessage(parentWindow, {
          type: 'warning',
          title: text.exportReplaceTitle,
          message: text.exportReplaceMessage(pdfBasename),
          detail: text.exportReplaceDetail('.pdf'),
          buttons: [text.cancel, text.replace],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        if (answer.response !== 1) return { status: 'cancelled' }
        let current = null
        try { current = await lstat(pdfPath) }
        catch (error) { if (error?.code !== 'ENOENT') throw error }
        if (current && (current.isSymbolicLink() || !current.isFile())) {
          return { status: 'error', code: 'PRINT_PDF_EXTENSION', message: text.exportSaveRejected }
        }
      }
    }
    if (active?.cancelled) return { status: 'cancelled' }

    let targetContents = parentWindow.webContents
    if (options.html) {
      tempWindow = new BrowserWindow({
        show: false,
        width: 1024,
        height: 768,
        parent: parentWindow,
        webPreferences: {
          session,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false,
          webviewTag: false,
          javascript: false,
          navigateOnDragDrop: false,
          devTools: false,
          // Linux can throttle a hidden renderer enough that printToPDF never
          // reaches a printable frame.
          backgroundThrottling: false,
          paintWhenInitiallyHidden: true,
        },
      })
      if (active) active.window = tempWindow
      tempWindow.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
      tempWindow.webContents.on?.('will-navigate', event => event.preventDefault())
      tempWindow.webContents.on?.('will-frame-navigate', event => event.preventDefault())
      tempWindow.webContents.on?.('will-redirect', event => event.preventDefault())
      tempWindow.webContents.on?.('will-attach-webview', event => event.preventDefault())
      stagedHtml = await stagePrintableHtml(options.html, writeFile)
      await withTimeout(
        tempWindow.loadURL(stagedHtml.url),
        loadTimeoutMs,
        'PRINT_LOAD_TIMEOUT',
        text.printTimeout,
      )
      targetContents = tempWindow.webContents
    }
    if (active?.cancelled) return { status: 'cancelled' }

    applyWindowProgress(parentWindow, 0.55)
    const MINIMUM_MARGIN_INCHES = Number((5 / 25.4).toFixed(4))
    const MINIMUM_MARGIN_PX = Math.round((5 / 25.4) * 96)
    if (options.mode === 'pdf') {
      const pdfScale = Math.min(2, Math.max(0.1, options.scaleFactor / 100))
      const pdfMargins = options.margins
        ? { margins: options.margins }
        : options.marginsType === 'none'
          ? { margins: { top: 0, bottom: 0, left: 0, right: 0 } }
          : options.marginsType === 'minimum'
            ? { margins: { top: MINIMUM_MARGIN_INCHES, bottom: MINIMUM_MARGIN_INCHES, left: MINIMUM_MARGIN_INCHES, right: MINIMUM_MARGIN_INCHES } }
            : {}
      const pdfBytes = await withTimeout(
        targetContents.printToPDF({
          landscape: options.landscape,
          pageSize: electronPageSizeForPdf(options.pageSize),
          printBackground: options.printBackground,
          preferCSSPageSize: false,
          scale: pdfScale,
          ...pdfMargins,
        }),
        pdfTimeoutMs,
        'PRINT_PDF_TIMEOUT',
        text.printTimeout,
      )
      applyWindowProgress(parentWindow, 0.85)
      if (active?.cancelled) return { status: 'cancelled' }
      await withTimeout(
        writePrintPdfAtomic(pdfPath, pdfBytes, writeFile),
        writeTimeoutMs,
        'PRINT_WRITE_TIMEOUT',
        text.printTimeout,
      )
      return { status: 'ok', displayName: path.basename(pdfPath) }
    }

    const inchesToPx = inches => Math.max(0, Math.round(inches * 96))
    const marginsOpt =
      options.margins
        ? {
            marginType: 'custom',
            ...(options.margins.top !== undefined ? { top: inchesToPx(options.margins.top) } : {}),
            ...(options.margins.right !== undefined ? { right: inchesToPx(options.margins.right) } : {}),
            ...(options.margins.bottom !== undefined ? { bottom: inchesToPx(options.margins.bottom) } : {}),
            ...(options.margins.left !== undefined ? { left: inchesToPx(options.margins.left) } : {}),
          }
        : options.marginsType === 'minimum'
          ? {
              marginType: 'custom',
              top: MINIMUM_MARGIN_PX,
              right: MINIMUM_MARGIN_PX,
              bottom: MINIMUM_MARGIN_PX,
              left: MINIMUM_MARGIN_PX,
            }
          : { marginType: options.marginsType }
    const printResult = await new Promise((resolve) => {
      if (active) active.cancel = () => resolve({ status: 'cancelled' })
      targetContents.print(
        {
          // The app-owned PrintDialog selects the printer; never open the OS
          // native print panel from the hidden print window.
          silent: true,
          ...(options.deviceName ? { deviceName: options.deviceName } : {}),
          printBackground: options.printBackground,
          landscape: options.landscape,
          pageSize: options.pageSize,
          margins: marginsOpt,
          scaleFactor: options.scaleFactor,
        },
        (success, failureReason) => {
          if (success) resolve({ status: 'ok' })
          else if (failureReason === 'cancelled') resolve({ status: 'cancelled' })
          else resolve({ status: 'error', code: 'PRINT_FAILED', message: text.printFailed })
        },
      )
      if (active?.cancelled) resolve({ status: 'cancelled' })
    })
    if (active) active.cancel = null
    return printResult
  } catch (error) {
    if (active?.cancelled) return { status: 'cancelled' }
    if (error?.code === 'PRINT_LOAD_TIMEOUT' || error?.code === 'PRINT_PDF_TIMEOUT' || error?.code === 'PRINT_WRITE_TIMEOUT') {
      return { status: 'error', code: error.code, message: text.printTimeout ?? text.printFailed }
    }
    throw error
  } finally {
    if (active) active.cancel = null
    if (options.requestId) activeHostPrints.delete(options.requestId)
    if (tempWindow && !tempWindow.isDestroyed?.()) {
      try { tempWindow.destroy?.() ?? tempWindow.close?.() } catch {}
    }
    await stagedHtml?.cleanup()
    applyWindowProgress(parentWindow, -1)
  }
}
