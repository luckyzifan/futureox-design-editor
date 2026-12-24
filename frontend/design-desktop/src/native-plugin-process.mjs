import { spawn } from 'node:child_process'

/** POSIX native plugins run as their own process group so timeout/cancel can
 * reap the whole child tree. Windows uses taskkill /T /F instead. */
export function nativeChildSpawnOptions(platform = process.platform) {
  return {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
    detached: platform !== 'win32',
  }
}

function safeKill(child) {
  try { child?.kill?.('SIGKILL') } catch { /* already gone */ }
}

/** Terminate one spawned native plugin and every descendant it created. */
export function terminateNativeProcessTree(child, { platform = process.platform, spawnKill = spawn } = {}) {
  if (!child) return
  const pid = child.pid
  if (platform === 'win32') {
    if (Number.isInteger(pid) && pid > 0 && typeof spawnKill === 'function') {
      try {
        const killer = spawnKill('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        killer?.on?.('error', () => safeKill(child))
        killer?.unref?.()
        return
      } catch { /* fall through to direct kill */ }
    }
    safeKill(child)
    return
  }
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL')
      return
    } catch (error) {
      if (error?.code === 'ESRCH') return
    }
  }
  safeKill(child)
}
