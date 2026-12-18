import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// True when the module at `moduleUrl` is the script the runtime was asked to
// run, and false when another script or a test imported it.
//
// `process.argv[1]` keeps the spelling the caller used while the module URL is
// the real path, so an absolute path that goes through a symlinked directory
// has to be compared by what it points to. Comparing the spellings made such a
// script exit silently with a pass, because its command-line body never ran.
export function isMainScript(moduleUrl) {
  const entry = process.argv[1]
  if (entry === undefined) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl))
  } catch {
    return false
  }
}
