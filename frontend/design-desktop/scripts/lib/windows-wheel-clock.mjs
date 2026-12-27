import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

// Test-only pacing. setTimeout(4) can take a whole 15.6 ms Windows tick.
// Keep the actual protocol send intervals separate from the browser trace.
export async function startWheelClock() {
  const clock = spawn(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./windows-wheel-clock.ps1', import.meta.url))],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 120000 })
  const closed = new Promise(resolve => clock.once('close', resolve))
  clock.on('error', () => {})
  clock.stdin.on('error', () => {})
  const lines = createInterface({ input: clock.stdout })[Symbol.asyncIterator]()
  const gaps = []
  const stop = async () => {
    if (clock.exitCode === null) clock.kill()
    await closed
  }
  try {
    assert.equal((await lines.next()).value, 'ready', 'High-resolution timer unavailable')
  } catch (error) {
    await stop()
    throw error
  }
  async function burst(send) {
    const requests = []
    let last
    clock.stdin.write('run\n')
    try {
      for (let i = 0; i < 24; i++) {
        assert.equal((await lines.next()).value, 'tick', 'Wheel clock stopped')
        const now = performance.now()
        if (last != null) gaps.push(now - last)
        last = now
        // Attach rejection handlers immediately, including for a partial burst.
        requests.push(Promise.resolve(send()).then(() => true, () => false))
      }
    } finally {
      assert.ok((await Promise.all(requests)).every(Boolean), 'Wheel input failed')
    }
  }
  return { burst, gaps, stop }
}
