import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

// Use one backpressured writer per stream. Observe failures immediately, but
// report them after the host exits and the final buffered chunks are drained.
export function captureProfilerLogs(child, output) {
  const exited = child.exitCode != null || child.signalCode != null
    ? Promise.resolve([child.exitCode, child.signalCode])
    : once(child, 'exit')
  const writes = ['stdout', 'stderr'].filter(name => child[name]).map(name =>
    pipeline(child[name], createWriteStream(path.join(output, `host-${name}.log`))))
  writes.push(exited.then(([code, signal]) =>
    writeFile(path.join(output, 'host-exit.jsonl'), JSON.stringify({ at: Date.now(), code, signal }) + '\n')))
  const settled = Promise.allSettled(writes)
  return async () => {
    const errors = (await settled).filter(result => result.status === 'rejected').map(result => result.reason)
    if (errors.length) throw new AggregateError(errors, 'Unable to finish desktop profiler logs')
  }
}
