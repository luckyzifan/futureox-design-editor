import assert from 'node:assert/strict'

// A new GPU child can present a valid final frame after a crash. Keep the
// process identifiers in Electron and return only the continuity verdict.
export async function withContinuousGpu(app, action) {
  const continuity = await app.evaluateHandle(({ app }) => {
    const gpu = () => app.getAppMetrics().filter(entry => entry.type === 'GPU')
    const start = gpu()
    return () => {
      const end = gpu()
      return start.length === 1 && end.length === 1 && Number.isFinite(start[0].creationTime) &&
        start[0].pid === end[0].pid && start[0].creationTime === end[0].creationTime
    }
  })
  try {
    const result = await action()
    const sameGpuProcess = await continuity.evaluate(check => check())
    assert.ok(sameGpuProcess, 'Windows test lost its original GPU process')
    return { ...result, sameGpuProcess }
  } finally {
    await continuity.dispose()
  }
}
