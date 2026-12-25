// Execute only the requested number of launchers at a time. Command output
// and failure attribution remain in declaration order, even on slow machines.
export async function runTestLanes(items, concurrency, run) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid test concurrency')
  const results = new Array(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index], index)
    }
  })
  // A failed spawn must not let the caller race other lanes for tree cleanup.
  const settled = await Promise.allSettled(lanes)
  const firstFailure = settled.find(lane => lane.status === 'rejected')
  if (firstFailure) throw firstFailure.reason
  return results
}

// Vitest processes in the same package share node_modules/.vite/vitest.
// Serialize those launches while allowing other suites to run alongside them.
export function runSuiteLanes(suites, concurrency, run) {
  let tail = Promise.resolve()
  return runTestLanes(suites, concurrency, suite => {
    if (!suite.args.includes('vitest')) return run(suite)
    const result = tail.then(() => run(suite))
    tail = result.catch(() => {})
    return result
  })
}

// CLI flags on direct test runners avoid a second CPU-sized pool per lane.
// Other package commands keep their own launchers and dependency resolution.
export function limitTestWorkers(command, args, concurrency, maxPerLane = 2) {
  const workers = Math.max(1, Math.min(concurrency, maxPerLane))
  if (command === process.execPath && args[0] === '--test' && !args.some(arg => arg.startsWith('--test-concurrency'))) {
    return [args[0], `--test-concurrency=${workers}`, ...args.slice(1)]
  }
  const existingMaxWorkers = args.findIndex(arg => arg.startsWith('--maxWorkers='))
  if (existingMaxWorkers >= 0) {
    const next = [...args]
    next[existingMaxWorkers] = `--maxWorkers=${workers}`
    return next
  }
  if (args.includes('vitest')) return [...args, `--maxWorkers=${workers}`]
  return args
}
