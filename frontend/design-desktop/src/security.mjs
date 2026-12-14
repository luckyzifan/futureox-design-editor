import path from 'node:path'
import { DOCUMENT_BYTE_LIMIT } from './document-capacity.mjs'
import { realpath, stat } from 'node:fs/promises'

export const APP_URL = 'design-app://app/index.html'
export const MAX_DOCUMENT_BYTES = DOCUMENT_BYTE_LIMIT
export const MAX_FRAME_BYTES = 64 * 1024 * 1024
export const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src blob:",
  "font-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export function isAppResource(value) {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'design-app:' &&
      url.hostname === 'app' &&
      !url.port &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

export function assertSender(event, window) {
  if (
    !window ||
    window.isDestroyed() ||
    event.sender !== window.webContents ||
    !event.senderFrame ||
    event.senderFrame !== window.webContents.mainFrame ||
    event.senderFrame.url !== APP_URL
  ) {
    throw new Error('Untrusted desktop IPC sender')
  }
}

// The renderer/font roots are fixed host configuration, never caller input.
// Resolve each root once (promise-cached so concurrent first requests share
// one syscall); every request still realpaths the candidate and re-checks
// containment, so symlink escapes inside the bundle remain fail-closed.
const resolvedRoots = new Map()
function resolvedRoot(root) {
  let pending = resolvedRoots.get(root)
  if (!pending) {
    pending = realpath(root)
    resolvedRoots.set(root, pending)
    pending.catch(() => resolvedRoots.delete(root))
  }
  return pending
}

export async function resourcePath(root, value) {
  if (!isAppResource(value)) throw new Error('Invalid resource origin')
  const url = new URL(value)
  let name = decodeURIComponent(url.pathname)
  if (!name || name === '/') name = '/index.html'
  if (name.includes('\\') || name.includes('\0') || name.split('/').includes('..')) {
    throw new Error('Invalid resource path')
  }
  const rootPath = await resolvedRoot(root)
  const candidate = await realpath(path.resolve(rootPath, `.${name}`))
  const relative = path.relative(rootPath, candidate)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Resource outside renderer bundle')
  }
  const info = await stat(candidate)
  if (!info.isFile()) {
    throw new Error('Resource must be a regular file')
  }
  return candidate
}

export function record(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new Error('Invalid desktop request')
  return value
}

export function documentFromString(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_DOCUMENT_BYTES) {
    throw new Error('Document exceeds the available document working-memory allowance')
  }
  const parsed = JSON.parse(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('Invalid document')
  return parsed
}

export function validHandle(value) {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)
}

const FORBIDDEN_EXTERNAL_URL_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const FORBIDDEN_EXTERNAL_URL_WS_RE = /[\u0000-\u0020\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
const FORBIDDEN_HOST_CHAR_RE = /[!"#$%&'()*+,/:;<=>?@[\\\]^`{|}~]/

/** Fail-closed external URL validation shared by Electron main and prototype
 * window IPC handlers. Mirrors Rust `normalize_safe_prototype_url` and TS
 * `normalizeSafePrototypeUrl`: allows only `https:`, `http:`, and `mailto:`,
 * rejecting userinfo (`@`), invalid host/port, and Unicode BiDi/control chars. */
export function normalizeSafeExternalUrl(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || FORBIDDEN_EXTERNAL_URL_RE.test(trimmed)) return undefined
  const encoded = trimmed.includes(' ') ? trimmed.replaceAll(' ', '%20') : trimmed
  if (encoded.length > 2048 || FORBIDDEN_EXTERNAL_URL_WS_RE.test(encoded)) return undefined
  const colon = encoded.indexOf(':')
  if (colon <= 0) return undefined
  const scheme = encoded.slice(0, colon).toLowerCase()
  const rest = encoded.slice(colon + 1)
  if (scheme === 'https' || scheme === 'http') {
    if (!rest.startsWith('//')) return undefined
    const afterSlashes = rest.slice(2)
    const end = afterSlashes.search(/[/?#]/)
    const authority = end === -1 ? afterSlashes : afterSlashes.slice(0, end)
    if (!authority || authority.includes('@') || authority.includes('\\') || /^\.+$/.test(authority)) return undefined
    if (authority.startsWith('[')) {
      const close = authority.indexOf(']')
      if (close < 0) return undefined
      const tail = authority.slice(close + 1)
      if (tail && !/^:\d{1,5}$/.test(tail)) return undefined
    } else {
      const colonIdx = authority.indexOf(':')
      const host = colonIdx === -1 ? authority : authority.slice(0, colonIdx)
      const port = colonIdx === -1 ? undefined : authority.slice(colonIdx + 1)
      if (port !== undefined && !/^\d{1,5}$/.test(port)) return undefined
      if (port !== undefined && Number(port) > 65535) return undefined
      if (!host || host.startsWith('.') || host.includes('..') || FORBIDDEN_HOST_CHAR_RE.test(host)) return undefined
      const trimmedHost = host.endsWith('.') ? host.slice(0, -1) : host
      const labels = trimmedHost.split('.')
      if (!trimmedHost || labels.some(l => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return undefined
    }
    const candidate = `${scheme}://${afterSlashes}`
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== `${scheme}:` || !parsed.hostname || parsed.username || parsed.password) return undefined
      return candidate
    } catch {
      return undefined
    }
  }
  if (scheme === 'mailto') {
    if (!rest || rest.startsWith('//')) return undefined
    const end = rest.search(/[?#]/)
    const recipient = end === -1 ? rest : rest.slice(0, end)
    if (!recipient) return undefined
    return `mailto:${rest}`
  }
  return undefined
}

const workspaceEnglish = {
  WORKSPACE_CONFLICT: 'This document has a newer version in the local library. Reopen it or save a copy. The current edit was kept.',
  WORKSPACE_MUTATION_CONFLICT: 'The save request id does not match its content. The local data was not overwritten.',
  WORKSPACE_STORAGE_FULL: 'The local document library is out of space, so this write did not happen. The current canvas was kept. Free some space and try again. Reopen the library if you need the last committed version.',
  WORKSPACE_WRITE_FAILED: 'The local document library did not write this time. The last committed version can still be opened, and the current canvas was kept.',
  WORKSPACE_MIGRATION: 'The local document library upgrade did not finish. The previous structure and documents were left unchanged. This write did not happen.',
  SOURCE_STORAGE_FULL: 'The source working copy is out of space, so this write did not happen. The original file and the last consistent copy were not changed.',
  SOURCE_WRITE_FAILED: 'The source working copy was not written. The original file and the last consistent copy were not changed.',
  WORKSPACE_UNAVAILABLE: 'The local document library is unavailable. The current canvas was kept. You can save a portable file.',
  WORKSPACE_NOT_FOUND: 'That local document or version does not exist.',
  WORKSPACE_INVALID: 'The local document library could not be read. The original database was kept.',
  WORKSPACE_FUTURE_VERSION: 'The local document library comes from a newer app version. The original database was kept.',
  WORKSPACE_LIMIT: 'The local document library reached its capacity. Back up and organize documents.',
  CLIPBOARD_TOO_LARGE: 'The clipboard is larger than the import limit. The current document was not changed.',
  LOCAL_WINDOW_LIMIT: 'Close unused local windows before opening another.',
}

const HOST_PATH_OR_OS_ERROR_RE = /(?:^|[\s"'(:=])(?:\/[^\s"'`<>|:,;)]+\/[^\s"'`<>|:,;)]*|[A-Za-z]:[\\/][^\s"'`<>|:,;)]*|\\\\[^\\\s"'`<>|]+\\[^\s"'`<>|:,;)]*|file:\/\/[^\s"'`<>|]+)|\(os error \d+\)|\b(?:ENOENT|EACCES|EPERM|EROFS|ENOSPC|EIO|EISDIR|ENOTDIR|ELOOP)\b|permission denied|no such file or directory/i

export function hasHostPathOrOsError(value) {
  return typeof value === 'string' && HOST_PATH_OR_OS_ERROR_RE.test(value)
}

function safeLargeDocumentMessage(raw, locale) {
  const fallback = locale === 'en'
    ? 'Large document operation failed. The original file was not changed.'
    : '大型文档操作失败，原文件保持不变。'
  if (typeof raw !== 'string') return fallback
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned || hasHostPathOrOsError(cleaned)) return fallback
  const bounded = cleaned.slice(0, 240)
  return locale === 'en' ? `Large document: ${bounded}` : `大型文档：${bounded}`
}

export function resultError(error, locale = 'zh-CN') {
  const code = typeof error?.code === 'string' ? error.code : 'INVALID_REQUEST'
  const messages = {
    WORKSPACE_CONFLICT: '本机库中的文档已有新版本。请重新打开或保存副本，当前修改已保留。',
    WORKSPACE_MUTATION_CONFLICT: '保存请求标识与内容不一致，已拒绝覆盖本机数据。',
    WORKSPACE_STORAGE_FULL: '本机文档库空间不足，这次没有写入。当前画布已保留。请清理空间后重试，必要时重开文档库以恢复上一份已提交版本。',
    WORKSPACE_WRITE_FAILED: '本机文档库这次没有写入。上一份已提交版本仍可打开，当前画布已保留。',
    WORKSPACE_MIGRATION: '本机文档库升级没有完成，旧结构和已有文档保持原样。这次没有写入。',
    SOURCE_STORAGE_FULL: '源工作副本空间不足，这次没有写入。原文件和上一份一致副本都未改动。',
    SOURCE_WRITE_FAILED: '源工作副本没有写入。原文件和上一份一致副本都未改动。',
    WORKSPACE_UNAVAILABLE: '本机文档库不可用，当前画布已保留，可另存为便携文件。',
    WORKSPACE_JOURNAL_UNAVAILABLE: '此位置无法提供本机文档库所需的预写日志。请把文档库移到本地磁盘后重开。',
    WORKSPACE_NOT_FOUND: '本机文档或版本不存在。',
    WORKSPACE_INVALID: '本机文档库无法读取，原数据库已保留。',
    WORKSPACE_FUTURE_VERSION: '本机文档库来自更新的应用版本，原数据库已保留。',
    WORKSPACE_LIMIT: '本机文档库已达到容量限制，请备份并整理文档。',
    CLIPBOARD_TOO_LARGE: '剪贴板内容超过可导入大小，未修改当前文档。',
    LOCAL_WINDOW_LIMIT: '请先关闭不再使用的本机窗口',

    DIRECTORY_LIMIT: 'The active folder must remain available. Close its document before selecting another folder.',
    STALE_DIRECTORY: 'This folder is no longer authorized or has changed. Select it again using the native folder dialog.',
    DIRECTORY_RESELECT: 'This folder is no longer authorized or has changed. Select it again using the native folder dialog.',
    CATALOG_INVALID: 'The local project catalog could not be read. Your design files have been preserved.',
    CONFLICT:
      'The file changed outside this window. Open it again or use Save As to keep both versions.',
    BACKEND_UNAVAILABLE:
      'The local Rust backend is unavailable. Your canvas remains open; restart the app to recover the last snapshot.',
    BACKEND_TIMEOUT:
      'The local backend did not finish in time. Verify the file before trying again.',
    INVALID_DOCUMENT: 'The file is not a supported, valid Futureox Design document.',
    INVALID_PATH: 'The selected file path is invalid or cannot be opened. The current canvas has been preserved.',
    NOT_FOUND: 'The selected file could not be found. The current canvas has been preserved.',
    ENOENT: 'The selected file could not be found. The current canvas has been preserved.',
    EACCES: 'The selected file could not be read due to file permissions. The current canvas has been preserved.',
    UNSUPPORTED_FORMAT: 'Unsupported file format. Choose a .fd, .sketch, .fig, .svg, .pdf, .json, or image file.',
    DOCUMENT_RESOURCE_LIMIT: 'This document needs more working memory than this session can safely admit. Stored bytes and the current canvas are preserved.',
    DOCUMENT_TOO_LARGE: 'This document exceeds the current working-memory allowance. Stored bytes and the current canvas are preserved.',
    SKETCH_ARCHIVE_TOO_LARGE: locale === 'en'
      ? 'Native Sketch mode supports files up to 64 MiB. Use “Open large JSON / Sketch…” in the editor’s file menu to open this file on demand.'
      : '原生 Sketch 模式仅支持不超过 64 MiB 的文件。请在编辑器的文件菜单中选择「打开大型 JSON / Sketch…」，按需打开此文件。',
    TOO_LARGE: 'The document exceeds the available working-memory allowance. Close other documents or use a machine with more memory.',
    RECOVERY_LIMIT:
      'The recovery store is full. Recover and save an earlier snapshot to free space, or save this design manually.',
    BUSY: 'Another file operation is in progress. Please try again after it finishes.',
    INVALID_EXTERNAL_URL: 'External links only allow valid http, https, or mailto URLs.',
    PLUGIN_STORAGE_SESSION: 'The plugin storage session has ended.',
    PLUGIN_STORAGE_LIMIT: 'Plugin storage is full.',
    PLUGIN_STORAGE_BUSY: 'Plugin storage is busy.',
    PLUGIN_STORAGE_FAILED: 'Local plugin storage is unavailable.',
    PLUGIN_STORAGE_INVALID: 'The plugin storage request was invalid.',
    PLUGIN_SOURCE_LIMIT: 'The plugin TypeScript entry exceeds the source limit.',
    PLUGIN_SOURCE_UNSUPPORTED: 'This TypeScript entry needs a built JavaScript bundle.',
    PLUGIN_NETWORK_DENIED: 'The plugin request is outside its network permissions.',
  }
  return {
    status: code === 'CONFLICT' || code === 'WORKSPACE_CONFLICT' ? 'conflict' : 'error',
    code,
    message:
      (error?.outcomeUnknown ? 'The backend stopped before confirming this change. It may have been applied. Verify the file or session state before trying again.' : (locale === 'en' && workspaceEnglish[code]) || messages[code]) ||
      (code === 'LARGE_DOCUMENT_ERROR'
        ? safeLargeDocumentMessage(error?.message, locale)
        : 'The local file operation failed. The current canvas has been preserved.'),
  }
}
