/** Local verification tools that are not npm dependencies. Everything here is
 * opt-in by environment override first, then a platform candidate list, and a
 * missing tool raises a clear error instead of being skipped silently. Script
 * paths must come from fileURLToPath, never URL.pathname, which turns a Windows
 * drive path into a POSIX-looking "/D:/..." that spawn and Vite cannot open. */
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Python 3 interpreter. Windows installers ship `python`; POSIX ships `python3`. */
export function pythonCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.PYTHON) return env.PYTHON
  return platform === 'win32' ? 'python' : 'python3'
}

function candidateChrome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  if (platform === 'win32')
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
      .filter((base): base is string => !!base)
      .map((base) => join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  return ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']
}

/** Absolute Chrome executable, or a hard failure naming every candidate tried. */
export function chromePath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const candidates = [
    env.CHROME_PATH,
    env.PUPPETEER_EXECUTABLE_PATH,
    ...candidateChrome(env, platform),
  ].filter((value): value is string => !!value)
  const found = candidates.find(candidate => {
    try { return statSync(candidate, { throwIfNoEntry: false })?.isFile() === true }
    catch { return false }
  })
  if (!found)
    throw Error(
      `Chrome executable not found on ${platform}; set CHROME_PATH or PUPPETEER_EXECUTABLE_PATH (tried: ${candidates.join(', ') || 'no candidates'})`,
    )
  return resolve(found)
}
