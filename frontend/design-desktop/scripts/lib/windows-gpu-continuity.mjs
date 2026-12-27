import assert from 'node:assert/strict'

// A new GPU child can present a valid final frame after a crash. Keep the
// process identifiers in Electron and return only the continuity verdict.
export async function withContinuousGpu(app, action) {
  const continuity = await app.evaluateHandle(({ app }) => {
    const gpu = () => app.getAppMetrics().filter(entry => entry.type === 'GPU')
    const start = gpu()
    // Record the first GPU loss even if the OS metrics snapshot is stale.
    // Only bounded categories leave the main process. Ignore other children.
    let loss = null
    const gone = (_, { type, reason }) => {
      if (type !== 'GPU' || loss !== null) return
      loss = ['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom',
        'launch-failed', 'integrity-failure', 'memory-eviction'].includes(reason) ? reason : 'unknown'
    }
    app.on('child-process-gone', gone)
    return () => {
      app.removeListener('child-process-gone', gone)
      const end = gpu()
      const same = start.length === 1 && end.length === 1 && Number.isFinite(start[0].creationTime) &&
        Number.isSafeInteger(start[0].pid) && start[0].pid > 0 &&
        start[0].pid === end[0].pid && start[0].creationTime === end[0].creationTime
      return { same, loss }
    }
  })
  try {
    let result, state
    try {
      result = await action()
    } finally {
      state = await continuity.evaluate(check => check())
      if (state.loss) throw Error(`Windows GPU process exited (${state.loss})`)
    }
    assert.ok(state.same, 'Windows test lost its original GPU process')
    return { ...result, sameGpuProcess: true }
  } finally {
    await continuity.dispose()
  }
}
