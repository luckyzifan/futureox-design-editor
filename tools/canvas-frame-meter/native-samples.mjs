import assert from 'node:assert/strict'

/** Reject an idle/failed native lane even when its worker fallback looks fast.
 * These UI observations do not contribute to the independent window FPS. */
export function checkNativeSamples(run) {
  const {requests,cached,rejected} = run.nativeMotion
  assert.equal(rejected, 0, 'native preview was rejected')
  assert.ok(Number.isSafeInteger(requests) && Number.isSafeInteger(cached) &&
    cached > 0 && requests >= cached, 'no completed native capture')
  for (const kind of ['pan','zoom']) {
    const trials = run.trials.filter(t => !t.warmup && t.kind === kind)
    assert.ok(trials.length && trials.every(({ camera }) => {
      const sample = camera.motion
      return sample && Number.isSafeInteger(sample.changingSamples) && sample.changingSamples > 3 &&
        Number.isSafeInteger(sample.visibleSamples) && sample.visibleSamples > sample.changingSamples &&
        sample.visibleSamples <= camera.intervals.length + 1 && sample.missingTitles === 0
    }), 'missing native movement or hidden title on '+kind)
  }
}
