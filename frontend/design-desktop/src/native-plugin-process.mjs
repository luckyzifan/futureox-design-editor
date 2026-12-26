import { killProcessTree } from './process-tree.mjs'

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
export async function terminateNativeProcessTree(child, { platform = process.platform, killTree = killProcessTree } = {}) {
  if (!child) return
  const pid = child.pid
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return
  if (platform === 'win32') {
    if (child.exitCode != null || child.signalCode != null) return
    // Windows holds the staged executable and working directory open until
    // the process exits. Subscribe before taskkill so a fast exit cannot race
    // cleanup. The shared tree killer is bounded to three seconds.
    await new Promise(resolve => {
      const done = () => {
        clearTimeout(deadline)
        child.off('close', done)
        resolve()
      }
      const deadline = setTimeout(() => { safeKill(child); done() }, 5000)
      child.once('close', done)
      void killTree(pid).then(ok => { if (!ok) safeKill(child) }, () => safeKill(child))
    })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // ESRCH can mean a live non-leader has no group with its own pid.
    if (child.exitCode == null && child.signalCode == null) safeKill(child)
  }
}
