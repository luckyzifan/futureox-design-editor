import { spawn } from 'node:child_process'
import { detachedTestProcess, stopTestTree } from './test-scratch.mjs'
import { spawnPlan } from './resolve-tool.mjs'

// Keep the failure tail and drain both pipes. Never retain an unbounded
// array of chunks (or a view into a much larger backing buffer).
export const OUTPUT_LIMIT_BYTES = 512 * 1024
function outputTail() {
  let buffer
  let total = 0
  return {
    write(chunk) {
      buffer ??= Buffer.allocUnsafe(OUTPUT_LIMIT_BYTES)
      total += chunk.length
      const take = Math.min(chunk.length, OUTPUT_LIMIT_BYTES)
      const start = (total - take) % OUTPUT_LIMIT_BYTES
      const first = Math.min(take, OUTPUT_LIMIT_BYTES - start)
      const offset = chunk.length - take
      chunk.copy(buffer, start, offset, offset + first)
      if (first < take) chunk.copy(buffer, 0, offset + first)
    },
    text() {
      if (!buffer) return ''
      if (total <= OUTPUT_LIMIT_BYTES) return buffer.toString('utf8', 0, total)
      const pos = total % OUTPUT_LIMIT_BYTES
      const tail = Buffer.concat([buffer.subarray(pos), buffer.subarray(0, pos)])
      return `[runner: omitted ${total - OUTPUT_LIMIT_BYTES} earlier bytes]\n${tail.toString('utf8')}`
    },
  }
}

export async function runBoundedCommand(command, args, { timeoutMs, captureOutput = false, ...options }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('A positive command deadline is required')
  // bun and other npm-installed CLIs are .cmd shims on Windows; the plan resolves
  // the real executable or routes a shim through cmd.exe with quoted argv.
  const plan = spawnPlan(command, args, { env: options.env ?? process.env })
  const child = spawn(plan.command, plan.args, {
    ...options,
    ...(captureOutput ? { stdio: ['ignore', 'pipe', 'pipe'] } : {}),
    shell: false,
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    detached: detachedTestProcess,
  })
  const captured = captureOutput
    ? new Promise(resolve => {
        const stdout = outputTail(), stderr = outputTail()
        let fallback
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(fallback)
          resolve({
            stdout: stdout.text(),
            stderr: stderr.text(),
          })
        }
        child.stdout?.on('data', stdout.write)
        child.stderr?.on('data', stderr.write)
        child.once('close', finish)
        child.once('error', finish)
        // The deadline/cleanup kills the whole owned tree; bound the stream wait
        // so a pipe held outside the tree cannot keep the caller alive.
        child.once('exit', () => { if (!settled) fallback = setTimeout(finish, 250) })
      })
    : null
  const exit = new Promise(resolve => {
    child.once('exit', (status, signal) => resolve({ status: status ?? 1, signal }))
    child.once('error', error => resolve({ status: 1, error }))
  })
  let stopping
  let resolveStop
  const stopped = new Promise(resolve => { resolveStop = resolve })
  const stop = (signal, status, timedOut = false) => {
    stopping ??= stopTestTree(child, signal, 2000).then(
      () => ({ status, timedOut }),
      error => ({ status, timedOut, error }),
    )
    void stopping.then(resolveStop)
  }
  const interrupt = () => stop('SIGINT', 130)
  const terminate = () => stop('SIGTERM', 143)
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  const deadline = setTimeout(() => stop('SIGTERM', 124, true), timeoutMs)
  try {
    const result = await Promise.race([exit, stopped])
    let final
    if (stopping) {
      final = await stopping
    } else {
      await stopTestTree(child)
      final = result
    }
    if (!captured) return final
    return { ...final, ...(await captured) }
  } finally {
    clearTimeout(deadline)
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
  }
}
