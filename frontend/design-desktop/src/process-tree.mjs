import { execFile } from 'node:child_process'

// Windows has no signal delivery: child.kill() terminates only the direct
// child, so descendants (agent, ffmpeg, render workers) can outlive it.
// taskkill /T walks the tree while the parent still anchors it. Output is
// discarded; failures are non-fatal because the caller's kill remains the
// final fallback.
export function killProcessTree(pid, {
  platform = process.platform,
  execFileImpl = execFile,
  env = process.env,
  timeoutMs = 3_000,
} = {}) {
  if (platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(false)
  const root = env.SystemRoot || env.windir
  const executable = root ? `${root}\\System32\\taskkill.exe` : 'taskkill'
  return new Promise(resolve => {
    execFileImpl(executable, ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: timeoutMs,
    }, error => resolve(!error))
  })
}
