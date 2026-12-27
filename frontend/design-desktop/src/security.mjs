import path from 'node:path'
import { isIPv4 } from 'node:net'
import { domainToASCII } from 'node:url'
import { DOCUMENT_BYTE_LIMIT } from './document-capacity.mjs'
import { hostResourceLimits } from './resource-budget.mjs'
import { realpath, stat } from 'node:fs/promises'

export const APP_URL = 'design-app://app/index.html'
export const MAX_DOCUMENT_BYTES = DOCUMENT_BYTE_LIMIT
export const MAX_FRAME_BYTES = 64 * 1024 * 1024
export const CODE_PREVIEW_BRIDGE_SCRIPT_HASH = 'sha256-KdHyHZRQLk+kbQ4ViiOXywUZja1LgQ6qWpnzKl0VaGE='
export const CSP = [
  "default-src 'none'",
  `script-src 'self' 'wasm-unsafe-eval' '${CODE_PREVIEW_BRIDGE_SCRIPT_HASH}'`,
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

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)(?:;[a-z0-9.+-]+(?:=[a-z0-9.+-]+)?)*,/i
const SAFE_FONT_DATA_URL_RE = /^data:(?:font\/(?:woff2?|ttf|otf)|application\/(?:font-woff2?|x-font-ttf|x-font-woff|vnd\.ms-fontobject))(?:;[a-z0-9.+-]+(?:=[a-z0-9.+-]+)?)*,/i

/** Allow only static image/font data: subresources in their matching non-executable resourceType. */
export function isSafeSubresourceDataUrl(url, resourceType) {
  if (typeof url !== 'string') return false
  if (resourceType === 'image') return SAFE_IMAGE_DATA_URL_RE.test(url)
  if (resourceType === 'font') return SAFE_FONT_DATA_URL_RE.test(url)
  return false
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
  let name
  try {
    name = decodeURIComponent(url.pathname)
  } catch {
    throw new Error('Invalid resource path')
  }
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
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid desktop request')
  }
  const proto = Object.getPrototypeOf(value)
  if (
    (proto !== Object.prototype && proto !== null) ||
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
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
}

const FORBIDDEN_EXTERNAL_URL_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/
const FORBIDDEN_EXTERNAL_URL_WS_RE = /[\u0000-\u0020\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const ENCODED_CONTROL_CHAR_RE = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i
const FORBIDDEN_HOST_CHAR_RE = /[!"#$%&'()*+,/:;<=>?@[\\\]^`{|}~]/
const IPV4_LABEL_RE = /^(?:0|[1-9]\d{0,2})$/
const MAILBOX_ATOM_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i
const MAIL_DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function isStrictIpv4Host(host) {
  const labels = host.split('.')
  return labels.length === 4 && labels.every(label => IPV4_LABEL_RE.test(label) && Number(label) <= 255)
}

function validMailto(rest) {
  if (!rest || rest.startsWith('//')) return false
  try {
    if (FORBIDDEN_EXTERNAL_URL_RE.test(decodeURIComponent(rest))) return false
    const [recipients] = rest.split(/[?#]/, 1)
    return recipients.split(',').every(recipient => {
      const [local, domain, extra] = decodeURIComponent(recipient).split('@')
      if (!local || !domain || extra !== undefined || FORBIDDEN_HOST_CHAR_RE.test(domain) ||
          FORBIDDEN_EXTERNAL_URL_WS_RE.test(domain)) return false
      return local.split('.').every(atom => MAILBOX_ATOM_RE.test(atom)) &&
        domainToASCII(domain).split('.').every(label => MAIL_DOMAIN_LABEL_RE.test(label))
    })
  } catch {
    return false
  }
}

/** Fail-closed external URL validation shared by Electron main and prototype
 * window IPC handlers. Validates the authority or recipients before handing
 * `https:`, `http:`, and `mailto:` URLs to the operating system. */
export function normalizeSafeExternalUrl(raw) {
  if (typeof raw !== 'string' || FORBIDDEN_EXTERNAL_URL_RE.test(raw) || LONE_SURROGATE_RE.test(raw)) return undefined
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
    if (ENCODED_CONTROL_CHAR_RE.test(afterSlashes)) return undefined
    try {
      const decoded = decodeURIComponent(afterSlashes)
      if (FORBIDDEN_EXTERNAL_URL_RE.test(decoded) || LONE_SURROGATE_RE.test(decoded)) return undefined
    } catch {
      return undefined
    }
    const end = afterSlashes.search(/[/?#]/)
    const authority = end === -1 ? afterSlashes : afterSlashes.slice(0, end)
    const restAfterAuthority = end === -1 ? '' : afterSlashes.slice(end)
    if (!authority || authority.includes('@') || authority.includes('\\') || /^\.+$/.test(authority)) return undefined
    let strictIpv4Host = false
    let canonicalAuthority = authority
    if (authority.startsWith('[')) {
      const close = authority.indexOf(']')
      if (close < 0) return undefined
      const hostPart = authority.slice(0, close + 1)
      const tail = authority.slice(close + 1)
      if (tail) {
        if (!/^:\d{1,5}$/.test(tail)) return undefined
        const portNum = Number(tail.slice(1))
        if (portNum < 1 || portNum > 65535) return undefined
        const isDefault = (scheme === 'https' && portNum === 443) || (scheme === 'http' && portNum === 80)
        canonicalAuthority = isDefault ? hostPart : `${hostPart}:${portNum}`
      }
    } else {
      const colonIdx = authority.indexOf(':')
      const host = colonIdx === -1 ? authority : authority.slice(0, colonIdx)
      const port = colonIdx === -1 ? undefined : authority.slice(colonIdx + 1)
      if (port !== undefined) {
        if (!/^\d{1,5}$/.test(port)) return undefined
        const portNum = Number(port)
        if (portNum < 1 || portNum > 65535) return undefined
        const isDefault = (scheme === 'https' && portNum === 443) || (scheme === 'http' && portNum === 80)
        canonicalAuthority = isDefault ? host : `${host}:${portNum}`
      }
      if (!host || host.startsWith('.') || host.includes('..') || FORBIDDEN_HOST_CHAR_RE.test(host)) return undefined
      const trimmedHost = host.endsWith('.') ? host.slice(0, -1) : host
      const labels = trimmedHost.split('.')
      if (!trimmedHost || labels.some(l => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return undefined
      strictIpv4Host = isStrictIpv4Host(trimmedHost)
    }
    const candidate = `${scheme}://${canonicalAuthority}${restAfterAuthority}`
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== `${scheme}:` || !parsed.hostname || parsed.username || parsed.password) return undefined
      if (parsed.port === '0' || (isIPv4(parsed.hostname) && !strictIpv4Host)) return undefined
      return candidate
    } catch {
      return undefined
    }
  }
  if (scheme === 'mailto' && validMailto(rest)) return `mailto:${rest}`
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
  WORKSPACE_FUTURE_SCHEMA: 'The local document library comes from a newer app version. The original database was kept.',
  WORKSPACE_CORRUPT: 'The local document library is damaged and could not be read safely. The original database was kept.',
  WORKSPACE_LIMIT: 'The local document library reached its capacity. Back up and organize documents.',
  WORKSPACE_FULL: 'The local document library reached its capacity. Back up and organize documents.',
  WORKSPACE_MILESTONE_LIMIT: 'This document reached its milestone revision limit. Remove older milestones or save a copy.',
  WORKSPACE_LOCKED: 'This design is being edited in another local window. Close it there or try again.',
  WORKSPACE_BUSY: 'Another local library operation is in progress. Wait for it to finish and try again.',
  WORKSPACE_DELETED: 'That local document or version does not exist.',
  WORKSPACE_NOT_TRASHED: 'Only designs in the trash can be permanently deleted.',
  WORKSPACE_ERROR: 'The local document library operation failed. The current canvas was kept.',
  CLIPBOARD_TOO_LARGE: 'The clipboard is larger than the import limit. The current document was not changed.',
  LOCAL_WINDOW_LIMIT: 'Close unused local windows before opening another.',
}

const englishMessages = {
  ...workspaceEnglish,
  WORKSPACE_JOURNAL_UNAVAILABLE: 'This location does not support the write-ahead log required by the local document library. Move the library to a local disk and reopen it.',
  DIRECTORY_LIMIT: 'The active folder must remain available. Close its document before selecting another folder.',
  STALE_DIRECTORY: 'This folder is no longer authorized or has changed. Select it again using the folder dialog.',
  DIRECTORY_RESELECT: 'This folder is no longer authorized or has changed. Select it again using the folder dialog.',
  CATALOG_INVALID: 'The local project catalog could not be read. Your design files have been preserved.',
  CONFLICT: 'The file changed outside this window. Open it again or use Save As to keep both versions.',
  BACKEND_UNAVAILABLE: 'The local Rust backend is unavailable. Your canvas remains open; restart the app to recover the last snapshot.',
  BACKEND_TIMEOUT: 'The local backend did not finish in time. Verify the file before trying again.',
  INVALID_DOCUMENT: 'The file is not a supported, valid Futureox Design document.',
  INVALID_PATH: 'The selected file path is invalid or cannot be opened. The current canvas has been preserved.',
  NOT_FOUND: 'The selected file could not be found. The current canvas has been preserved.',
  ENOENT: 'The selected file could not be found. The current canvas has been preserved.',
  EACCES: 'The selected file could not be read due to file permissions. The current canvas has been preserved.',
  UNSUPPORTED_FORMAT: 'Unsupported file format. Choose a .fd, .sketch, .fig, .svg, .pdf, .json, or image file.',
  IMAGE_TOO_LARGE: 'The selected image exceeds the 8 MB import limit. The current canvas has been preserved.',
  FONT_TOO_LARGE: `The selected font file exceeds the ${Math.round(hostResourceLimits().maxDocumentFontBytes / 1024 / 1024)} MiB import limit. The document was not changed.`,
  IMPORT_COUNT_LIMIT: 'Too many files were selected. Choose fewer files and try again.',
  DOCUMENT_RESOURCE_LIMIT: 'This document needs more working memory than this session can safely admit. Stored bytes and the current canvas are preserved.',
  DOCUMENT_TOO_LARGE: 'This document exceeds the current working-memory allowance. Stored bytes and the current canvas are preserved.',
  SKETCH_ARCHIVE_TOO_LARGE: 'Native Sketch mode supports files up to 64 MiB. Use “Open large JSON / Sketch…” in the editor’s file menu to open this file on demand.',
  TOO_LARGE: 'The document exceeds the available working-memory allowance. Close other documents or use a machine with more memory.',
  RECOVERY_LIMIT: 'The recovery store is full. Recover and save an earlier snapshot to free space, or save this design manually.',
  BUSY: 'Another file operation is in progress. Please try again after it finishes.',
  INVALID_EXTERNAL_URL: 'External links only allow valid http, https, or mailto URLs.',
  PLUGIN_STORAGE_SESSION: 'The plugin storage session has ended.',
  PLUGIN_STORAGE_LIMIT: 'Plugin storage is full.',
  PLUGIN_STORAGE_BUSY: 'Plugin storage is busy.',
  PLUGIN_STORAGE_FAILED: 'Local plugin storage is unavailable.',
  PLUGIN_STORAGE_INVALID: 'The plugin storage request was invalid.',
  PLUGIN_SOURCE_LIMIT: 'The plugin TypeScript entry exceeds the source limit.',
  PLUGIN_SOURCE_UNSUPPORTED: 'This TypeScript entry needs a built JavaScript bundle.',
  PLUGIN_UI_TOO_LARGE: 'The plugin UI file exceeds the 512 KiB size limit.',
  PLUGIN_UI_LOAD_FAILED: 'The plugin UI failed to load.',
  PLUGIN_UI_NAVIGATION_BLOCKED: 'The plugin UI navigation is outside its host policy.',
  PLUGIN_UI_LOAD_TIMEOUT: 'The plugin UI did not finish loading in time.',
  PLUGIN_FILE_TOO_LARGE: 'The plugin file exceeds the allowed size limit.',
  PLUGIN_MANIFEST_TOO_LARGE: 'The plugin manifest exceeds the 64 KiB size limit.',
  PLUGIN_FILE_MISSING: 'A file declared by the plugin manifest is missing. Build the plugin before loading it.',
  PLUGIN_NETWORK_DENIED: 'The plugin request is outside its network permissions.',
  PLUGIN_GRANT: 'The plugin is no longer authorized.',
  PLUGIN_LAYOUT_MISMATCH: 'This plugin belongs to another editor layout. Switch layouts before running it.',
  PLUGIN_DISABLED: 'This plugin is disabled.',
  PLUGIN_PROCESS_DENIED: 'This plugin process request is not authorized.',
  PLUGIN_PROCESS_FAILED: 'The plugin process request could not be completed.',
  PLUGIN_ENABLE_INVALID: 'Invalid plugin enabled state.',
  PLUGIN_ENABLE_BUSY: 'Stop the running plugin before changing its enabled state.',
  PLUGIN_ENABLE_STATE: 'Could not read or save the local plugin enabled state.',
  PLUGIN_SAFE_MODE: 'Local plugins are disabled in Safe Mode for this launch.',
  PLUGIN_REVEAL_INVALID: 'The selected plugin cannot be shown in the file manager.',
  NATIVE_PLUGIN_FAILED: 'The native plugin failed.',
  NATIVE_POLICY_DENIED: 'The host policy has not authorized this native plugin.',
  NATIVE_DIGEST_MISMATCH: 'The native plugin executable does not match host policy.',
  NATIVE_SIGNATURE_DENIED: 'The native plugin signature is invalid.',
  NATIVE_PERMISSION_DENIED: 'The native plugin requested a permission that was not granted.',
  NATIVE_PLATFORM_UNSUPPORTED: 'This native plugin is not supported on this platform.',
  NATIVE_EXECUTABLE_MISSING: 'The native plugin executable is missing.',
  NATIVE_EXECUTABLE_DENIED: 'The native plugin executable is not allowed.',
  NATIVE_PROTOCOL_ERROR: 'The native plugin returned an invalid protocol response.',
  NATIVE_OUTPUT_LIMIT: 'The native plugin output exceeded the host limit.',
  NATIVE_TIMEOUT: 'The native plugin timed out.',
  NATIVE_INPUT_LIMIT: 'The native plugin input exceeded the host limit.',
  NATIVE_STORAGE_DENIED: 'Native plugin storage is unavailable or over its limit.',
  NATIVE_NETWORK_DENIED: 'Native plugin network access is outside its host policy.',
  NATIVE_HOST_ERROR: 'The native plugin host request failed.',
  INVALID_VALUE: 'The plugin value is invalid.',
  PLUGIN_CATALOG_NETWORK: 'The official plugin catalog could not be reached. Try again later.',
  PLUGIN_CATALOG_NETWORK_DENIED: 'The plugin catalog request was blocked by host network policy (restricted IP or disallowed address).',
  PLUGIN_CATALOG_INVALID: 'The plugin catalog response or request was invalid.',
  PLUGIN_CATALOG_UNAVAILABLE: 'That plugin is not available in the official catalog.',
  PLUGIN_CATALOG_DOWNLOAD: 'The plugin download failed or exceeded the allowed size limit.',
  PLUGIN_CATALOG_ARCHIVE: 'The plugin archive is invalid or exceeds the allowed limits.',
  PLUGIN_CATALOG_MANIFEST: 'The plugin archive must contain one valid plugin manifest.',
  PLUGIN_CATALOG_UNUSABLE: 'The plugin package does not contain the files its manifest requires.',
  PLUGIN_CATALOG_CONFLICT: 'Another installed plugin already uses the same plugin id. Remove it before installing this catalog plugin.',
  PLUGIN_CATALOG_BUSY: 'Stop the running plugin before updating it.',
  PLUGIN_CATALOG_LIMIT: 'The local plugin limit has been reached. Remove a plugin before installing another.',
  PLUGIN_INSTALL_INVALID: 'The selected folder is not a valid plugin. No plugin was installed and existing plugins were kept.',
  PLUGIN_INSTALL_PLATFORM_UNSUPPORTED: 'This native plugin does not include an executable for this platform and architecture. No plugin was installed and existing plugins were kept.',
  PLUGIN_INSTALL_LAYOUT_MISMATCH: 'This plugin is for another editor layout. Switch layouts before importing it; no plugin was installed.',
  PLUGIN_INSTALL_LIMIT: 'The local plugin limit has been reached. Remove a plugin before loading another.',
  PLUGIN_INSTALL_FAILED: 'Could not install the local plugin. Existing plugins were kept.',
  PLUGIN_INSTALL_SKETCH_CASE_REPAIR: 'The Sketch plugin manifest has case-mismatched script paths. Confirm repair to import a corrected copy; the original package is not modified.',
  PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS: 'The Sketch plugin contains ambiguous script paths that differ only by letter case. Import was refused.',
  PLUGIN_REMOVE_INVALID: 'The selected plugin cannot be removed.',
  PLUGIN_REMOVE_NOT_FOUND: 'The plugin is no longer installed.',
  PLUGIN_REMOVE_BUSY: 'Stop the running plugin before removing it.',
  PLUGIN_REMOVE_FAILED: 'Could not remove the local plugin.',
  PLUGIN_NETWORK_WILDCARD_UNSUPPORTED: 'This plugin declares wildcard network access allowedDomains ["*"], which is not supported by the local host policy.',
}

const HOST_PATH_RE = /(?:^|[\s"'`(:=\[{,<])(?:\/[^\s"'`<>|:,;)]+\/[^\s"'`<>|:,;)]*|~[\\/][^\s"'`<>|:,;)]*|\.{1,2}[\\/][^\s"'`<>|:,;)]*|[A-Za-z]:[\\/][^\s"'`<>|:,;)]*|\\\\[^\\\s"'`<>|]+\\[^\s"'`<>|:,;)]*|file:\/\/[^\s"'`<>|]+)|(?:^|[\s"'`(:=\[{,</\\])\.\.[\\/][^\s"'`<>|:,;)]*/i
const OS_ERROR_RE = /\(os error \d+\)|\b(?:ENOENT|EACCES|EPERM|EROFS|ENOSPC|EIO|EISDIR|ENOTDIR|ELOOP|EMFILE|ENFILE|EBUSY|EEXIST|EXDEV|ENAMETOOLONG|ETIMEDOUT)\b|permission denied|no such file or directory/i
const SAFE_ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/

function isEnglishLocale(locale) {
  return typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim())
}

export function hasHostPathOrOsError(value) {
  return typeof value === 'string' && (HOST_PATH_RE.test(value) || OS_ERROR_RE.test(value))
}

function safeLargeDocumentMessage(raw, locale) {
  const en = isEnglishLocale(locale)
  const fallback = en
    ? 'Large document operation failed. The original file was not changed.'
    : '大型文档操作失败，原文件保持不变。'
  if (typeof raw !== 'string') return fallback
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned || hasHostPathOrOsError(cleaned)) return fallback
  const bounded = cleaned.slice(0, 240)
  return en ? `Large document: ${bounded}` : `大型文档：${bounded}`
}

const zhMessages = {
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
  WORKSPACE_FUTURE_SCHEMA: '本机文档库来自更新的应用版本，原数据库已保留。',
  WORKSPACE_CORRUPT: '本机文档库已损坏，无法安全读取，原数据库已保留。',
  WORKSPACE_LIMIT: '本机文档库已达到容量限制，请备份并整理文档。',
  WORKSPACE_FULL: '本机文档库已达到容量限制，请备份并整理文档。',
  WORKSPACE_MILESTONE_LIMIT: '本文档的里程碑版本数量已达上限，请删除旧里程碑或另存副本。',
  WORKSPACE_LOCKED: '该设计正在另一个本机窗口中编辑，请先在原窗口关闭或稍后重试。',
  WORKSPACE_BUSY: '本机文档库正在执行另一项操作，请稍后重试。',
  WORKSPACE_DELETED: '本机文档或版本不存在。',
  WORKSPACE_NOT_TRASHED: '只有回收站中的设计才能永久删除。',
  WORKSPACE_ERROR: '本机文档库操作失败，当前画布已保留。',
  CLIPBOARD_TOO_LARGE: '剪贴板内容超过可导入大小，未修改当前文档。',
  LOCAL_WINDOW_LIMIT: '请先关闭不再使用的本机窗口',
  DIRECTORY_LIMIT: '当前活动文件夹必须保持可用。请先关闭该文件夹下的文档，再选择其他文件夹。',
  STALE_DIRECTORY: '此文件夹的授权已失效或已变更，请通过文件夹对话框重新选择。',
  DIRECTORY_RESELECT: '此文件夹的授权已失效或已变更，请通过文件夹对话框重新选择。',
  CATALOG_INVALID: '本机项目目录无法读取，原设计文件已保留。',
  CONFLICT: '文件已在此窗口之外被修改。请重新打开或使用「另存为」保留两个版本。',
  BACKEND_UNAVAILABLE: '本机 Rust 后端不可用。当前画布保持打开状态；重启应用可恢复上一份快照。',
  BACKEND_TIMEOUT: '本机后端未能在规定时间内完成操作。请检查文件后再试。',
  INVALID_DOCUMENT: '该文件不是受支持的有效 Futureox Design 文档。',
  INVALID_PATH: '所选文件路径无效或无法打开，当前画布已保留。',
  NOT_FOUND: '找不到所选文件，当前画布已保留。',
  ENOENT: '找不到所选文件，当前画布已保留。',
  EACCES: '没有读取所选文件的权限，当前画布已保留。',
  UNSUPPORTED_FORMAT: '不支持此文件格式。请选择 .fd、.sketch、.fig、.svg、.pdf、.json 或图片文件。',
  IMAGE_TOO_LARGE: '所选图片超过 8 MB 导入限制，当前画布已保留。',
  FONT_TOO_LARGE: `所选字体文件超过 ${Math.round(hostResourceLimits().maxDocumentFontBytes / 1024 / 1024)} MiB 导入限制，未修改文档。`,
  IMPORT_COUNT_LIMIT: '一次选择的文件过多，请减少数量后重试。',
  DOCUMENT_RESOURCE_LIMIT: '此文档所需的工作内存超出当前会话可安全承载的范围。已保存内容与当前画布均已保留。',
  DOCUMENT_TOO_LARGE: '此文档超出当前工作内存上限。已保存内容与当前画布均已保留。',
  SKETCH_ARCHIVE_TOO_LARGE: '原生 Sketch 模式仅支持不超过 64 MiB 的文件。请在编辑器的文件菜单中选择「打开大型 JSON / Sketch…」，按需打开此文件。',
  TOO_LARGE: '此文档超出可用工作内存上限。请关闭其他文档，或在更大内存的设备上打开。',
  RECOVERY_LIMIT: '恢复存储已满。请先恢复并保存早期快照以释放空间，或手动保存当前设计。',
  BUSY: '另一项文件操作正在进行中，请等待完成后再试。',
  INVALID_EXTERNAL_URL: '外部链接仅允许有效的 http、https 或 mailto 地址。',
  PLUGIN_STORAGE_SESSION: '插件存储会话已结束。',
  PLUGIN_STORAGE_LIMIT: '插件存储空间已满。',
  PLUGIN_STORAGE_BUSY: '插件存储正忙，请稍后重试。',
  PLUGIN_STORAGE_FAILED: '本机插件存储不可用。',
  PLUGIN_STORAGE_INVALID: '插件存储请求无效。',
  PLUGIN_SOURCE_LIMIT: '插件 TypeScript 入口超出源码大小限制。',
  PLUGIN_SOURCE_UNSUPPORTED: '此 TypeScript 入口需要已构建的 JavaScript 产物。',
  PLUGIN_UI_TOO_LARGE: '插件界面文件超过 512 KiB 大小限制。',
  PLUGIN_UI_LOAD_FAILED: '插件界面加载失败。',
  PLUGIN_UI_NAVIGATION_BLOCKED: '宿主策略不允许插件界面跳转到该地址。',
  PLUGIN_UI_LOAD_TIMEOUT: '插件界面加载超时。',
  PLUGIN_FILE_TOO_LARGE: '插件文件超出允许的大小限制。',
  PLUGIN_MANIFEST_TOO_LARGE: '插件清单文件超过 64 KiB 大小限制。',
  PLUGIN_FILE_MISSING: '插件清单声明的文件缺失，请先构建插件后再加载。',
  PLUGIN_NETWORK_DENIED: '插件请求超出其声明的网络权限范围。',
  PLUGIN_GRANT: '插件授权已失效。',
  PLUGIN_LAYOUT_MISMATCH: '此插件属于另一编辑器布局，请先切换布局后再运行。',
  PLUGIN_DISABLED: '此插件已禁用。',
  PLUGIN_PROCESS_DENIED: '未授权执行此插件进程请求。',
  PLUGIN_PROCESS_FAILED: '插件进程请求未能完成。',
  PLUGIN_ENABLE_INVALID: '无效的插件启用状态。',
  PLUGIN_ENABLE_BUSY: '请先停止正在运行的插件，再更改其启用状态。',
  PLUGIN_ENABLE_STATE: '无法读取或保存本机插件启用状态。',
  PLUGIN_SAFE_MODE: '本次启动处于安全模式，本地插件已全部禁用。',
  PLUGIN_REVEAL_INVALID: '无法在文件管理器中显示所选插件。',
  NATIVE_PLUGIN_FAILED: '原生插件执行失败。',
  NATIVE_POLICY_DENIED: '本机宿主策略未授权此原生插件。',
  NATIVE_DIGEST_MISMATCH: '原生插件可执行文件与宿主策略不匹配。',
  NATIVE_SIGNATURE_DENIED: '原生插件签名校验失败。',
  NATIVE_PERMISSION_DENIED: '原生插件请求了未授权的权限。',
  NATIVE_PLATFORM_UNSUPPORTED: '当前平台不支持此原生插件。',
  NATIVE_EXECUTABLE_MISSING: '找不到原生插件可执行文件。',
  NATIVE_EXECUTABLE_DENIED: '原生插件可执行文件不被允许。',
  NATIVE_PROTOCOL_ERROR: '原生插件返回了无效的协议消息。',
  NATIVE_OUTPUT_LIMIT: '原生插件输出超出宿主限制。',
  NATIVE_TIMEOUT: '原生插件运行超时。',
  NATIVE_INPUT_LIMIT: '原生插件输入超出宿主限制。',
  NATIVE_STORAGE_DENIED: '原生插件存储不可用或超出限制。',
  NATIVE_NETWORK_DENIED: '原生插件网络访问超出宿主策略范围。',
  NATIVE_HOST_ERROR: '原生插件宿主请求失败。',
  INVALID_VALUE: '插件参数值无效。',
  PLUGIN_CATALOG_NETWORK: '无法连接官方插件目录，请稍后重试。',
  PLUGIN_CATALOG_NETWORK_DENIED: '插件目录请求被本机网络安全策略拦截（目标域名解析到了受限网段或不在允许范围内）。',
  PLUGIN_CATALOG_INVALID: '插件目录请求或返回内容无效。',
  PLUGIN_CATALOG_UNAVAILABLE: '官方插件目录中没有该插件。',
  PLUGIN_CATALOG_DOWNLOAD: '插件下载失败或超出允许的大小限制。',
  PLUGIN_CATALOG_ARCHIVE: '插件压缩包无效或超出允许的限制。',
  PLUGIN_CATALOG_MANIFEST: '插件压缩包必须包含一个有效的插件清单。',
  PLUGIN_CATALOG_UNUSABLE: '插件包缺少清单所需的文件，无法加载。',
  PLUGIN_CATALOG_CONFLICT: '已安装的其他插件使用了相同的插件 ID，请先移除后再安装此目录插件。',
  PLUGIN_CATALOG_BUSY: '请先停止正在运行的插件，再更新该插件。',
  PLUGIN_CATALOG_LIMIT: '已达到本机插件数量上限，请先移除插件后再安装。',
  PLUGIN_INSTALL_INVALID: '所选文件夹不是有效的插件，未安装插件，已有插件保持不变。',
  PLUGIN_INSTALL_PLATFORM_UNSUPPORTED: '此原生插件不包含适用于当前平台和架构的可执行文件，未安装插件，已有插件保持不变。',
  PLUGIN_INSTALL_LAYOUT_MISMATCH: '此插件属于另一编辑器布局。请先切换布局再导入；未安装插件。',
  PLUGIN_INSTALL_LIMIT: '已达到本机插件数量上限，请先移除插件后再加载。',
  PLUGIN_INSTALL_FAILED: '安装本机插件失败，已有插件保持不变。',
  PLUGIN_INSTALL_SKETCH_CASE_REPAIR: 'Sketch 插件清单中的脚本路径大小写与包内文件不一致。确认修复后将导入修正副本，原始插件包不会被修改。',
  PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS: 'Sketch 插件包含仅大小写不同的歧义脚本路径，已拒绝导入。',
  PLUGIN_REMOVE_INVALID: '无法移除所选插件。',
  PLUGIN_REMOVE_NOT_FOUND: '该插件未安装或已被移除。',
  PLUGIN_REMOVE_BUSY: '请先停止正在运行的插件，再执行移除。',
  PLUGIN_REMOVE_FAILED: '移除本机插件失败。',
  PLUGIN_NETWORK_WILDCARD_UNSUPPORTED: '此插件声明了通配网络权限 allowedDomains ["*"]，本机宿主安全策略不支持通配域名。',
}

export function resultError(error, locale = 'zh-CN') {
  const en = isEnglishLocale(locale)
  const rawCode = typeof error?.code === 'string' ? error.code : ''
  const code = SAFE_ERROR_CODE_RE.test(rawCode) ? rawCode : 'INVALID_REQUEST'
  const messageKey = code === 'PLUGIN_NETWORK_DENIED' && error?.reason === 'wildcard-unsupported'
    ? 'PLUGIN_NETWORK_WILDCARD_UNSUPPORTED'
    : code
  const messageTable = en ? englishMessages : zhMessages
  const localized = Object.hasOwn(messageTable, messageKey) ? messageTable[messageKey] : undefined
  const unknownOutcomeMessage = en
    ? 'The backend stopped before confirming this change. It may have been applied. Verify the file or session state before trying again.'
    : '后端在确认本次更改前已停止，更改可能已生效。请先核对文件或会话状态后再试。'
  const genericFallback = en
    ? 'The local file operation failed. The current canvas has been preserved.'
    : '本地文件操作失败，当前画布已保留。'
  return {
    status: code === 'CONFLICT' || code === 'WORKSPACE_CONFLICT' ? 'conflict' : 'error',
    code,
    message:
      (error?.outcomeUnknown ? unknownOutcomeMessage : localized) ||
      (code === 'LARGE_DOCUMENT_ERROR'
        ? safeLargeDocumentMessage(error?.message, locale)
        : genericFallback),
  }
}
