import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FUTUREOX_FD_MIME_TYPE = 'application/vnd.futureox.design'
export const FUTUREOX_FD_MIME_FILENAME = 'futureox-design.xml'

const DEFAULT_MIME_XML_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../assets/linux/futureox-design-mime.xml',
)

export function resolveLinuxMimeDataHome(env = process.env, homeDir = os.homedir()) {
  const xdg = typeof env?.XDG_DATA_HOME === 'string' ? env.XDG_DATA_HOME.trim() : ''
  if (xdg && path.isAbsolute(xdg)) return xdg
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  if (home && path.isAbsolute(home)) return path.join(home, '.local', 'share')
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
  const xml = await readFile(xmlSourcePath, 'utf8')
  const mimeDir = path.join(dataHome, 'mime')
  const packagesDir = path.join(mimeDir, 'packages')
  const targetPath = path.join(packagesDir, FUTUREOX_FD_MIME_FILENAME)
  let existing = null
  try {
    existing = await readFile(targetPath, 'utf8')
  } catch {
    existing = null
  }
  const cacheExists = existsSync(path.join(mimeDir, 'mime.cache'))
  if (existing === xml && cacheExists) {
    return { registered: true, updatedDatabase: false, targetPath }
  }
  await mkdir(packagesDir, { recursive: true })
  if (existing !== xml) {
    const tempPath = `${targetPath}.${process.pid}.tmp`
    await writeFile(tempPath, xml, 'utf8')
    try {
      await rename(tempPath, targetPath)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {})
      throw error
    }
  }
  const updatedDatabase = Boolean(await runUpdateMimeDatabase(mimeDir))
  return { registered: true, updatedDatabase, targetPath }
}
