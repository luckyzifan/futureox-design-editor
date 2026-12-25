// Isolated Electron session security, download bounds, and design-app:// protocol handler.
import { randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync } from 'node:fs'
import { lstat, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { copyFileAtomic } from './atomic-replace.mjs'
import { resolveAuthenticatedOfflineFont } from './offline-font-pack.mjs'
import { createHostMessageBox } from './dialog-box.mjs'

export const APP_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
}

const ALLOWED_DOWNLOAD_EXTENSIONS = new Set([
  '.png', '.gif', '.svg', '.svgz', '.jpg', '.jpeg', '.webp', '.tiff', '.tif', '.heic', '.pdf', '.json', '.fdlib', '.sketch', '.fig', '.jam', '.deck', '.md',
])
const ARCHIVE_DOWNLOAD_EXTENSIONS = new Set(['.sketch', '.fig', '.jam', '.deck'])
const MOTION_DOWNLOAD_MIME = new Map([['.mp4', 'video/mp4'], ['.webm', 'video/webm']])
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
const MAX_ARCHIVE_DOWNLOAD_BYTES = 512 * 1024 * 1024
const IMMUTABLE_ASSET_RE = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:js|css|wasm|woff2?|ttf)$/
const HASHED_FONT_OR_KERNEL_RE = /^\/fonts\/[A-Za-z0-9_./-]+\.ttf$/
const SHA256_RE = /^[0-9a-f]{64}$/
// Assets at or above this size are streamed from disk rather than buffered whole
// in the main-process heap (the WASM kernel and CJK fonts are tens of MiB).
const STREAM_THRESHOLD_BYTES = 1024 * 1024

/** Publish a completed staged download at the host-selected destination.
 * Same-volume renames replace atomically; cross-volume EXDEV falls back to a
 * target-directory temp copy with fsync then rename, never an in-place copy. */
export async function publishStagedDownload(tempFile, dest, {
  renameFile = rename,
  copyAtomic = copyFileAtomic,
} = {}) {
  const existing = await lstat(dest).catch(() => null)
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error('Refusing symlink or non-regular destination')
  }
  try {
    await renameFile(tempFile, dest)
  } catch (err) {
    if (err?.code === 'EXDEV') {
      await copyAtomic(tempFile, dest)
    } else {
      throw err
    }
  }
}

function sanitizeDownloadFilename(raw) {
  return Array.from(path.basename(raw))
    .map(character => (character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || '/\\'.includes(character) ? '_' : character))
    .join('')
    .slice(0, 200)
}

export async function configureIsolatedSession({
  isolated,
  appUrl,
  csp,
  mimeTypes,
  rendererRoot,
  sharedFontsRoot,
  offlineFontPackRoot,
  isAppResource,
  resourcePath,
  getWindow,
  getLocale,
  desktopText,
  dialog,
  messageBox,
  renderCheck,
  serveRenderCheck,
  serveSourceBitmap,
  bitmapOwner,
  recoveryDir,
  maxArchiveDownloadBytes = MAX_ARCHIVE_DOWNLOAD_BYTES,
  onProtocolFailure,
}) {
  const showMessage = typeof messageBox === 'function' ? messageBox : createHostMessageBox({ dialog })
  const archiveDownloadCap = Number.isSafeInteger(maxArchiveDownloadBytes) && maxArchiveDownloadBytes > MAX_DOWNLOAD_BYTES
    ? Math.min(maxArchiveDownloadBytes, MAX_ARCHIVE_DOWNLOAD_BYTES)
    : MAX_DOWNLOAD_BYTES
  const downloadLimitFor = extension => (ARCHIVE_DOWNLOAD_EXTENSIONS.has(extension) ? archiveDownloadCap : MAX_DOWNLOAD_BYTES)
  const tooLargeMessage = (text, limitBytes) => {
    const mib = Math.max(1, Math.round(limitBytes / (1024 * 1024)))
    return typeof text.exportTooLargeForLimit === 'function' ? text.exportTooLargeForLimit(mib) : text.exportTooLarge
  }
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.setDevicePermissionHandler(() => false)

  isolated.on('will-download', (event, item, contents) => {
    const name = sanitizeDownloadFilename(item.getFilename())
    const extension = path.extname(name).toLowerCase()
    const currentWindow = getWindow()
    const text = desktopText[getLocale()]
    if (
      !currentWindow ||
      contents !== currentWindow.webContents ||
      contents.mainFrame.url !== appUrl ||
      item.getInitiatorOrigin() !== 'design-app://app' ||
      !/^blob:design-app:\/\/app\/[0-9a-f-]+$/.test(item.getURL())
    ) {
      event.preventDefault()
      return
    }
    // FD, HTML/asset ZIP, and motion PNG ZIP panel exports use export-product-file.
    const motionMime = MOTION_DOWNLOAD_MIME.get(extension)
    const expectedMime = extension === '.md' ? 'text/markdown' : motionMime
    if ((!ALLOWED_DOWNLOAD_EXTENSIONS.has(extension) && !motionMime) ||
        (expectedMime && item.getMimeType?.()?.split(';', 1)[0] !== expectedMime)) {
      event.preventDefault()
      void showMessage(currentWindow, { type: 'error', message: text.rejectedDownload(extension) })
      return
    }
    const downloadLimit = downloadLimitFor(extension)
    const total = item.getTotalBytes()
    if (!Number.isSafeInteger(total) || total <= 0) {
      event.preventDefault()
      void showMessage(currentWindow, { type: 'error', message: text.exportUnknownSize })
      return
    }
    if (total > downloadLimit) {
      event.preventDefault()
      void showMessage(currentWindow, { type: 'error', message: tooLargeMessage(text, downloadLimit) })
      return
    }
    // Existing React export buttons use Blob downloads. Retain them behind a Save
    // dialog without exposing paths, arbitrary MIME writes, network downloads or shell APIs.
    const saveDialogOptions = {
      title: text.exportDesign,
      defaultPath: name,
      filters: [{ name: text.exportFileFilter, extensions: [path.extname(name).slice(1)] }],
      properties: ['showOverwriteConfirmation'],
    }
    item.setSaveDialogOptions(saveDialogOptions)
    let sizeFailed = false
    const sketchURL = extension === '.sketch' ? item.getURL() : null
    const useLinuxAppSaveDialog = typeof dialog?.isAppDialogActive === 'function' && dialog.isAppDialogActive('save') && typeof item.setSavePath === 'function'
    let stagingPath = null
    if (useLinuxAppSaveDialog) {
      const stagingDir = path.join(recoveryDir(), 'pending-downloads')
      stagingPath = path.join(stagingDir, `${randomUUID()}${extension}`)
      try { mkdirSync(stagingDir, { recursive: true, mode: 0o700 }) } catch {}
      item.setSavePath(stagingPath)
    }
    item.once('done', async (_event, state) => {
      if (stagingPath) {
        const tempFile = stagingPath
        stagingPath = null
        let completed = false
        try {
          if (state === 'completed' && !sizeFailed) {
            const liveWindow = getWindow()
            const selection = await dialog.showSaveDialog(liveWindow, saveDialogOptions)
            if (!selection.canceled && selection.filePath) {
              let dest = selection.filePath
              if (!path.extname(dest)) dest += extension
              await publishStagedDownload(tempFile, dest)
              completed = true
            }
          } else if (state === 'interrupted') {
            const liveWindow = getWindow()
            if (liveWindow && !liveWindow.isDestroyed()) {
              void showMessage(liveWindow, { type: 'error', message: desktopText[getLocale()].exportInterrupted })
            }
          }
        } catch {
          const liveWindow = getWindow()
          if (liveWindow && !liveWindow.isDestroyed()) {
            void showMessage(liveWindow, { type: 'error', message: desktopText[getLocale()].exportInterrupted })
          }
        } finally {
          await rm(tempFile, { force: true }).catch(() => {})
        }
        if (sketchURL && !contents.isDestroyed() && contents.mainFrame.url === appUrl) {
          contents.send('design-desktop:sketch-download', {
            url: sketchURL, completed,
          })
        }
        return
      }
      if (sketchURL && !contents.isDestroyed() && contents.mainFrame.url === appUrl) {
        contents.send('design-desktop:sketch-download', {
          url: sketchURL, completed: state === 'completed' && !sizeFailed,
        })
      }
      const liveWindow = getWindow()
      if (state === 'interrupted' && liveWindow && !liveWindow.isDestroyed()) {
        void showMessage(liveWindow, { type: 'error', message: desktopText[getLocale()].exportInterrupted })
      }
    })
    item.on('updated', () => {
      if (!sizeFailed && (item.getReceivedBytes() > downloadLimit || item.getTotalBytes() > downloadLimit)) {
        sizeFailed = true
        item.cancel()
        void showMessage(getWindow(), {
          type: 'error',
          message: tooLargeMessage(desktopText[getLocale()], downloadLimit),
        })
      }
    })
  })

  isolated.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        !isAppResource(details.url) &&
        !details.url.startsWith('blob:design-app://app/') &&
        !details.url.startsWith('data:'),
    })
  })

  await isolated.protocol.handle('design-app', async request => {
    try {
      const appResource = isAppResource(request.url)
      const asset = appResource ? new URL(request.url) : null
      if (asset && asset.pathname.startsWith('/source-image/')) {
        return await serveSourceBitmap(request, bitmapOwner, recoveryDir())
      }
      if (renderCheck && asset) {
        const response = await serveRenderCheck(request)
        if (response) return response
      }
      if (request.method !== 'GET' || !asset) {
        onProtocolFailure()
        return new Response('Forbidden', { status: 403 })
      }
      // Packaged Electron apps ship NotoSansSC.ttf once in Resources/fonts/ rather than
      // duplicating the 17.77 MiB font inside app.asar/renderer/fonts/. Slimmed packages
      // may additionally serve SHA-256-authenticated offline font extension packs.
      const resource = asset.pathname === '/fonts/NotoSansSC.ttf'
        ? await resourcePath(sharedFontsRoot, request.url).catch(() => resourcePath(rendererRoot, request.url))
        : await resourcePath(rendererRoot, request.url)
      const mime = mimeTypes[path.extname(resource)]
      if (!mime) {
        onProtocolFailure()
        return new Response('Not found', { status: 404 })
      }
      const info = await stat(resource).catch(() => null)
      const immutable = IMMUTABLE_ASSET_RE.test(asset.pathname) ||
        (asset.pathname === '/kernel/design_kernel_bg.wasm' || HASHED_FONT_OR_KERNEL_RE.test(asset.pathname)) &&
          SHA256_RE.test(asset.searchParams.get('v') ?? '')
      if (!info) {
        if (HASHED_FONT_OR_KERNEL_RE.test(asset.pathname) && offlineFontPackRoot) {
          const verified = await resolveAuthenticatedOfflineFont({ offlineFontPackRoot, pathname: asset.pathname })
          if (verified) {
            const headers = {
              'Content-Type': mime,
              'Content-Length': String(verified.size),
              'Content-Security-Policy': csp,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
            }
            // resolveAuthenticatedOfflineFont already read and SHA-verified the
            // bytes into memory; never open a second read stream for the same file.
            return new Response(verified.bytes, { headers })
          }
        }
        onProtocolFailure()
        return new Response('Not found', { status: 404 })
      }
      const headers = {
        'Content-Type': mime,
        'Content-Length': String(info.size),
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
        // Cross-origin isolation for the editor document: exposes
        // SharedArrayBuffer + Atomics.waitAsync so preparation cancellation
        // wakes immediately instead of polling. Every bundle asset is
        // same-origin design-app://app (blob:/data: stay creator-origin), so
        // require-corp never blocks a renderer resource.
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
      }
      if (info.size >= STREAM_THRESHOLD_BYTES) {
        return new Response(Readable.toWeb(createReadStream(resource)), { headers })
      }
      return new Response(await readFile(resource), { headers })
    } catch {
      onProtocolFailure()
      return new Response('Not found', { status: 404 })
    }
  })
}
