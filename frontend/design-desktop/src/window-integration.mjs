import path from 'node:path'

export const MAC_TABBING_IDENTIFIER = 'futureox-design-document'
export const PRINT_HTML_BYTE_LIMIT = 32 * 1024 * 1024
export const PRINT_NAMED_PAGE_SIZES = new Set(['A4', 'A3', 'Letter', 'Legal', 'Tabloid'])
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
])
const PRINT_MARGIN_KEYS = new Set(['top', 'bottom', 'left', 'right'])
const FORBIDDEN_PRINT_HTML_RE = /<\s*(?:script|iframe|object|embed|applet)\b|javascript\s*:|https?:\/\//i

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
  return `${stem}.pdf`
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
    if (FORBIDDEN_PRINT_HTML_RE.test(value.html)) {
      throw new TypeError('Printable document contains forbidden active or external content')
    }
    html = value.html
  }

  const filename = value.filename === undefined ? 'Untitled.pdf' : sanitizePrintPdfName(value.filename)
  return { mode, landscape, pageSize, marginsType, margins, scaleFactor: Math.round(scaleFactor), printBackground, html, filename }
}

function electronPageSizeForPdf(pageSize) {
  if (typeof pageSize === 'string') return pageSize
  // Electron printToPDF expects inches when an object is given; validatePrintRequest stores microns.
  return {
    width: pageSize.width / 25_400,
    height: pageSize.height / 25_400,
  }
}

export async function runHostPrint({
  BrowserWindow,
  dialog,
  parentWindow,
  session,
  text,
  value,
  writeFile,
}) {
  const options = validatePrintRequest(value)
  if (!parentWindow || parentWindow.isDestroyed?.()) {
    return { status: 'error', code: 'WINDOW_UNAVAILABLE', message: text.printFailed }
  }
  let tempWindow = null
  applyWindowProgress(parentWindow, 0.15)
  try {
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
        },
      })
      tempWindow.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
      tempWindow.webContents.on?.('will-navigate', event => event.preventDefault())
      tempWindow.webContents.on?.('will-redirect', event => event.preventDefault())
      tempWindow.webContents.on?.('will-attach-webview', event => event.preventDefault())
      await tempWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(options.html)}`)
      targetContents = tempWindow.webContents
    }

    applyWindowProgress(parentWindow, 0.55)
    if (options.mode === 'pdf') {
      const pdfBytes = await targetContents.printToPDF({
        landscape: options.landscape,
        pageSize: electronPageSizeForPdf(options.pageSize),
        printBackground: options.printBackground,
        preferCSSPageSize: false,
        scale: options.scaleFactor / 100,
        ...(options.margins
          ? { margins: options.margins }
          : options.marginsType === 'none'
            ? { margins: { top: 0, bottom: 0, left: 0, right: 0 } }
            : {}),
      })
      applyWindowProgress(parentWindow, 0.85)
      const selection = await dialog.showSaveDialog(parentWindow, {
        title: text.printSavePdfTitle,
        defaultPath: options.filename,
        filters: [{ name: text.printPdfFilter, extensions: ['pdf'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      })
      if (selection.canceled || !selection.filePath) return { status: 'cancelled' }
      let outPath = selection.filePath
      if (!path.extname(outPath)) outPath += '.pdf'
      if (path.extname(outPath).toLowerCase() !== '.pdf') {
        return {
          status: 'error',
          code: 'PRINT_PDF_EXTENSION',
          message: text.productExportExtension(path.extname(outPath), '.pdf'),
        }
      }
      await writeFile(outPath, pdfBytes)
      return { status: 'ok', displayName: path.basename(outPath) }
    }

    const marginsOpt =
      options.margins
        ? { marginType: 'custom', ...options.margins }
        : { marginType: options.marginsType }
    const printResult = await new Promise((resolve) => {
      targetContents.print(
        {
          silent: false,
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
    })
    return printResult
  } finally {
    if (tempWindow && !tempWindow.isDestroyed?.()) {
      try { tempWindow.destroy?.() ?? tempWindow.close?.() } catch {}
    }
    applyWindowProgress(parentWindow, -1)
  }
}
