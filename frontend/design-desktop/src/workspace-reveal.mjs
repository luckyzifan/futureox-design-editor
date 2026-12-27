import { lstatSync } from 'node:fs'
import path from 'node:path'

/** Show the workspace database in the OS file manager. The renderer supplies
 * no path, and the result never contains one. Workspace designs are rows in
 * this library, not separate documents on disk. */
export function revealWorkspaceLibrary(shell, workspaceDb) {
  const unavailable = { status: 'error', code: 'WORKSPACE_REVEAL_UNAVAILABLE', message: '本机文档库不可显示' }
  if (typeof shell?.showItemInFolder !== 'function') return unavailable
  if (typeof workspaceDb !== 'string' || !path.isAbsolute(workspaceDb) || workspaceDb.includes('\0')) return unavailable
  let stat
  try {
    stat = lstatSync(workspaceDb)
  } catch {
    return unavailable
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return unavailable
  try {
    shell.showItemInFolder(workspaceDb)
  } catch {
    return unavailable
  }
  return { status: 'ok' }
}
