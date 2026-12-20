import { validDisplayFrequencyHz } from './tile-scheduler'

/** Refresh changes adjust interactive scheduling only. Exact output always
 * uses the same render contract and resource admission policy. */
export function displayTiming(input?: number) {
  const hz = input !== undefined && validDisplayFrequencyHz(input) ? input : undefined
  if (hz === undefined || hz <= 60) return { hz, releaseMs: 12, poseWaitMs: 17, encodeSliceMs: 4 }
  return {
    hz,
    releaseMs: Math.max(4, Math.min(12, Math.ceil(750 / hz))),
    poseWaitMs: Math.max(5, Math.min(17, Math.ceil(1000 / hz) + 1)),
    encodeSliceMs: Math.min(4, Math.max(1.5, Math.floor((1000 / hz) * 0.45 * 2) / 2)),
  }
}
