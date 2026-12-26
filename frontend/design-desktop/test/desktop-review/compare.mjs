import { isDeepStrictEqual } from 'node:util'

const limits = {
  startup: { ratio: 0.12, slack: 200 },
  view: { ratio: 0.12, slack: 80 },
  latency: { ratio: 0.15, slack: 6 },
  frames: { direction: 'higher', slack: 1 },
}

function measurements(samples, metric) {
  if (samples.length === 0 || samples.some(value => !Number.isFinite(value) || value < 0)) {
    throw Error(`INVALID_METRIC ${metric}`)
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  return { median, low: sorted[0], high: sorted.at(-1), samples }
}

export function compareRuns(baseline, candidate, { calibration = false } = {}) {
  if (!Array.isArray(baseline) || baseline.length === 0 || baseline.length !== candidate.length)
    throw Error('UNPAIRED_RUNS')
  const failures = []
  const numbers = []
  const incomplete = []
  const timingVariance = []
  const keys = o => Object.keys(o).sort()
  const first = baseline[0]
  for (const [index, reference] of baseline.entries()) {
    const proposed = candidate[index]
    if (!isDeepStrictEqual(reference.host, proposed.host)) failures.push({ code: 'HOST_CONFIGURATION_MISMATCH', round: index + 1 })
    if (!isDeepStrictEqual(keys(reference.frames), keys(first.frames))
      || !isDeepStrictEqual(keys(reference.frames), keys(proposed.frames))) {
      failures.push({ code: 'FRAME_SET_MISMATCH', round: index + 1 })
      continue
    }
    for (const [name, frame] of Object.entries(reference.frames)) {
      const { hash: prior, ...geometry } = frame
      const { hash: next, ...nextGeometry } = proposed.frames[name]
      if (!isDeepStrictEqual(geometry, nextGeometry)) failures.push({ code: 'FRAME_GEOMETRY_MISMATCH', name, round: index + 1 })
      else if (prior !== next) failures.push({ code: 'PIXEL_MISMATCH', name, round: index + 1 })
    }
  }
  const all = [...baseline, ...candidate]
  if (all.some(result => !isDeepStrictEqual(keys(result.metrics), keys(first.metrics)))) {
    failures.push({ code: 'METRIC_SET_MISMATCH' })
    return { failures, numbers }
  }
  for (const [name, metric] of Object.entries(first.metrics)) {
    const policy = limits[metric.kind]
    if (!policy || all.some(result => result.metrics[name].kind !== metric.kind))
      throw Error(`INVALID_METRIC_POLICY ${name}`)
    if (baseline.some((run, i) => run.metrics[name].samples.length !== candidate[i].metrics[name].samples.length)) {
      failures.push({ code: 'UNPAIRED_METRIC_SAMPLES', name })
      continue
    }
    let left = baseline.flatMap(run => run.metrics[name].samples)
    let right = candidate.flatMap(run => run.metrics[name].samples)
    if (name.endsWith('-first-motion') && (left.includes(null) || right.includes(null))) {
      const paired = []
      for (let i = 0; i < left.length; i++) {
        if (left[i] !== null && right[i] !== null) paired.push(i)
        if (left[i] !== null && right[i] === null) failures.push({ code: 'MOTION_RECEIPT_LOST', name, sample: i })
      }
      incomplete.push({ name, total: left.length, paired: paired.length,
        baselineMissing: left.filter(v => v === null).length, candidateMissing: right.filter(v => v === null).length })
      if (!paired.length) continue
      left = paired.map(i => left[i])
      right = paired.map(i => right[i])
    }
    const before = measurements(left, name)
    const after = measurements(right, name)
    numbers.push({ name, kind: metric.kind, before, after })
    const regressed = policy.direction === 'higher'
      ? after.median < before.median - policy.slack || (before.low > 0 && after.low === 0)
      : after.median > before.median + Math.max(policy.slack, before.median * policy.ratio)
        || after.high > before.high + Math.max(policy.slack * 2, before.high * policy.ratio * 1.5)
    if (regressed) {
      if (calibration) timingVariance.push(name)
      else failures.push({ code: 'PERFORMANCE_REGRESSION', name })
    }
  }
  return { failures, numbers, ...(incomplete.length ? { incomplete } : {}), ...(calibration ? { timingVariance } : {}) }
}
