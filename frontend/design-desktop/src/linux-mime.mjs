import { execFile } from 'node:child_process'
import { mkdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileAtomic } from './atomic-replace.mjs'

export const FUTUREOX_FD_MIME_TYPE = 'application/vnd.futureox.design'
export const FUTUREOX_FD_MIME_FILENAME = 'futureox-design.xml'

const DEFAULT_MIME_XML_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../assets/linux/futureox-design-mime.xml',
)

function isSafeAbsolutePath(value) {
  return typeof value === 'string' && value.length > 0 && !/[\u0000-\u001f\u007f]/.test(value) && path.isAbsolute(value)
}

export function resolveLinuxMimeDataHome(env = process.env, homeDir = os.homedir()) {
  const xdg = typeof env?.XDG_DATA_HOME === 'string' ? env.XDG_DATA_HOME.trim() : ''
  if (isSafeAbsolutePath(xdg)) return xdg
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  if (isSafeAbsolutePath(home)) return path.join(home, '.local', 'share')
  return null
}

export function pendingNativeFileMenuLabel(platform = process.platform) {
  if (platform === 'darwin') return 'Open Pending Finder File'
  if (platform === 'win32') return 'Open Pending Explorer File'
  return 'Open Pending File Manager File'
}

function defaultRunUpdateMimeDatabase(mimeDir) {
  return new Promise(resolve => {
    execFile('update-mime-database', [mimeDir], { timeout: 5000, windowsHide: true }, error => {
      resolve(!error)
    })
  })
}

export async function ensureLinuxFdMimeRegistered({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  xmlSourcePath = DEFAULT_MIME_XML_PATH,
  runUpdateMimeDatabase = defaultRunUpdateMimeDatabase,
} = {}) {
  if (platform !== 'linux') return { registered: false, reason: 'non_linux' }
  const dataHome = resolveLinuxMimeDataHome(env, homeDir)
  if (!dataHome) return { registered: false, reason: 'missing_data_home' }
  if (typeof xmlSourcePath !== 'string' || !xmlSourcePath.trim() || /[\u0000-\u001f\u007f]/.test(xmlSourcePath)) {
    return { registered: false, updatedDatabase: false, reason: 'xml_source_unavailable' }
  }
  let xml
  try {
    xml = await readFile(xmlSourcePath, 'utf8')
  } catch {
    return { registered: false, updatedDatabase: false, reason: 'xml_source_unavailable' }
  }
  const mimeDir = path.join(dataHome, 'mime')
  const packagesDir = path.join(mimeDir, 'packages')
  const targetPath = path.join(packagesDir, FUTUREOX_FD_MIME_FILENAME)
  let existing = null
  try {
    existing = await readFile(targetPath, 'utf8')
  } catch {
    existing = null
  }
  if (existing === xml) {
    try {
      const cache = await stat(path.join(mimeDir, 'mime.cache'))
      if (cache.isFile() && cache.mtimeMs >= (await stat(targetPath)).mtimeMs)
        return { registered: true, updatedDatabase: false, targetPath }
    } catch { /* Missing or unreadable cache needs a refresh. */ }
  }
  try {
    await mkdir(packagesDir, { recursive: true })
    if (existing !== xml) {
      await writeFileAtomic(targetPath, xml)
    }
  } catch {
    return { registered: false, updatedDatabase: false, reason: 'write_failed' }
  }
  try {
    if (await runUpdateMimeDatabase(mimeDir) === true) return { registered: true, updatedDatabase: true, targetPath }
  } catch { /* Report the same bounded result as an unsuccessful exit. */ }
  return { registered: false, updatedDatabase: false, reason: 'database_update_failed', targetPath }
}
