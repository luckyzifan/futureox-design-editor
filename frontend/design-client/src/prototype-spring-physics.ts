/** Pure analytical damped harmonic oscillator physics for prototype spring
 * transitions, mirroring `design-studio/crates/design-kernel/src/spring_physics.rs`. */
import type { PrototypeAction, PrototypeEasing, SpringParams, SpringPreset } from './prototype'

export const SPRING_PRESETS: Record<Exclude<SpringPreset, 'custom'>, SpringParams> = {
  gentle: { mass: 1, stiffness: 100, damping: 15 },
  quick: { mass: 1, stiffness: 300, damping: 20 },
  bouncy: { mass: 1, stiffness: 600, damping: 15 },
  slow: { mass: 1, stiffness: 80, damping: 20 },
}

export function defaultSpringForEasing(kind: PrototypeEasing | undefined): SpringParams | undefined {
  switch (kind) {
    case 'spring':
    case 'custom-spring': return { mass: 1, stiffness: 170, damping: 18 }
    case 'gentle-spring': return SPRING_PRESETS.gentle
    case 'quick-spring': return SPRING_PRESETS.quick
    case 'bouncy-spring': return SPRING_PRESETS.bouncy
    case 'slow-spring': return SPRING_PRESETS.slow
    default: return undefined
  }
}

export function authoredSpring(action: PrototypeAction) {
  return action.springParams ?? (action.springPreset && action.springPreset !== 'custom' ? SPRING_PRESETS[action.springPreset] : undefined)
}

export function springParamsForEasing(kind: PrototypeEasing, override?: SpringParams): SpringParams | undefined {
  const fallback = defaultSpringForEasing(kind)
  if (!fallback) return undefined
  return override && Number.isFinite(override.mass) && override.mass > 0 &&
    Number.isFinite(override.stiffness) && override.stiffness > 0 &&
    Number.isFinite(override.damping) && override.damping > 0 &&
    (override.initialVelocity === undefined || (Number.isFinite(override.initialVelocity) && Math.abs(override.initialVelocity) <= 1e6))
    ? override : fallback
}

export function automaticSpringDuration(action: PrototypeAction, easing: PrototypeEasing | undefined) {
  if (action.transitionStyle === 'none') return undefined
  const fallback = defaultSpringForEasing(easing)
  if (!fallback) return undefined
  return springSettlingDurationMs(authoredSpring(action) ?? fallback) ?? undefined
}

/** Variable values are resolved in the player's live scope, never inferred from the static field. */
export function springDurationPreview(action: PrototypeAction) {
  if (action.transitionDurationVar || action.transitionEasingVar) return undefined
  return automaticSpringDuration(action, action.easingCurve)
}

/** Minimum settling duration in milliseconds (~1 frame at 60 Hz). */
export const MIN_SETTLING_DURATION_MS = 16
/** Maximum settling duration in milliseconds (matches `prototype::validate` cap). */
export const MAX_SETTLING_DURATION_MS = 10_000
const POSITION_EPSILON = 0.001
const VELOCITY_EPSILON = 0.005

function validatedParams(params: SpringParams | null | undefined): [number, number, number, number] | null {
  if (!params || typeof params !== 'object') return null
  const m = params.mass
  const k = params.stiffness
  const c = params.damping
  const v0 = params.initialVelocity ?? 0
  if (
    !Number.isFinite(m) || !Number.isFinite(k) || !Number.isFinite(c) || !Number.isFinite(v0) ||
    m < 0.01 || m > 100 || k < 1 || k > 10_000 || c < 0.1 || c > 1_000 || Math.abs(v0) > 1e6
  ) {
    return null
  }
  return [m, k, c, v0]
}

/** Evaluate exact `{ position, velocity }` at `timeSec >= 0` for a unit step `0 -> 1`.
 * Returns `null` fail-closed on invalid/non-finite parameters or negative time. */
export function evaluateSpring(
  params: SpringParams,
  timeSec: number,
): { position: number; velocity: number } | null {
  if (!Number.isFinite(timeSec) || timeSec < 0) return null
  const valid = validatedParams(params)
  if (!valid) return null
  const [m, k, c, v0] = valid
  if (timeSec === 0) return { position: 0, velocity: v0 }
  const omega0 = Math.sqrt(k / m)
  const zeta = c / (2 * Math.sqrt(k * m))
  const a = -1

  let err: number
  let vel: number
  if (zeta < 1 - 1e-6) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta)
    const decay = Math.exp(-zeta * omega0 * timeSec)
    const b = (v0 + zeta * omega0 * a) / omegaD
    const cosT = Math.cos(omegaD * timeSec)
    const sinT = Math.sin(omegaD * timeSec)
    err = decay * (a * cosT + b * sinT)
    vel = decay * ((b * omegaD - zeta * omega0 * a) * cosT - (a * omegaD + zeta * omega0 * b) * sinT)
  } else if (zeta <= 1 + 1e-6) {
    const decay = Math.exp(-omega0 * timeSec)
    const b = v0 + omega0 * a
    err = (a + b * timeSec) * decay
    vel = (b - omega0 * (a + b * timeSec)) * decay
  } else {
    const root = Math.sqrt(zeta * zeta - 1)
    const r1 = -omega0 * (zeta - root)
    const r2 = -omega0 * (zeta + root)
    const c1 = (v0 - r2 * a) / (r1 - r2)
    const c2 = a - c1
    const exp1 = Math.exp(r1 * timeSec)
    const exp2 = Math.exp(r2 * timeSec)
    err = c1 * exp1 + c2 * exp2
    vel = c1 * r1 * exp1 + c2 * r2 * exp2
  }
  if (!Number.isFinite(err) || !Number.isFinite(vel)) return null
  return { position: 1 + err, velocity: vel }
}

/** Compute physical settling duration in milliseconds for `params`, clamped to
 * `[16, 10000]`. Returns `null` fail-closed on invalid/non-finite parameters. */
export function springSettlingDurationMs(params: SpringParams): number | null {
  const valid = validatedParams(params)
  if (!valid) return null
  const [m, k, c, v0] = valid
  const omega0 = Math.sqrt(k / m)
  const zeta = c / (2 * Math.sqrt(k * m))
  const maxSec = MAX_SETTLING_DURATION_MS / 1000

  let settledSec: number
  if (zeta < 1 - 1e-6) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta)
    const a = -1
    const b = (v0 + zeta * omega0 * a) / omegaD
    const amp = Math.hypot(a, b)
    const velAmp = Math.hypot(b * omegaD - zeta * omega0 * a, a * omegaD + zeta * omega0 * b)
    const rate = zeta * omega0
    const tPos = amp > POSITION_EPSILON ? Math.log(amp / POSITION_EPSILON) / rate : 0
    const tVel = velAmp > VELOCITY_EPSILON ? Math.log(velAmp / VELOCITY_EPSILON) / rate : 0
    settledSec = Math.max(0, Math.min(maxSec, Math.max(tPos, tVel)))
  } else {
    const isSettled = (t: number): boolean => {
      const sample = evaluateSpring(params, t)
      return sample !== null &&
        Math.abs(sample.position - 1) <= POSITION_EPSILON &&
        Math.abs(sample.velocity) <= VELOCITY_EPSILON
    }
    if (!isSettled(maxSec)) {
      settledSec = maxSec
    } else {
      let hiMs = MAX_SETTLING_DURATION_MS
      let coarseMs = MAX_SETTLING_DURATION_MS
      while (coarseMs >= 10) {
        const probe = coarseMs - 10
        if (isSettled(probe / 1000)) {
          hiMs = probe
          coarseMs = probe
        } else {
          break
        }
      }
      const loMs = Math.max(0, hiMs - 10)
      let bestMs = hiMs
      for (let ms = hiMs; ms >= loMs; ms--) {
        if (isSettled(ms / 1000)) bestMs = ms
        else break
      }
      settledSec = bestMs / 1000
    }
  }

  const ms = Math.ceil(settledSec * 1000)
  if (!Number.isFinite(ms)) return null
  return Math.max(MIN_SETTLING_DURATION_MS, Math.min(MAX_SETTLING_DURATION_MS, ms))
}
