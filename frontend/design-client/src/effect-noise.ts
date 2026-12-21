import type { Effect } from './model'

export type NoiseSettings = NonNullable<Effect['noise']>

/** Resolve authored noise fields with the same defaults the Inspector uses,
 * keeping the shader-facing `amount` and authored `noise.density` in sync. */
export function noiseSettings(effect: Effect): NoiseSettings {
  const current = effect.noise
  const density = current?.density ??
    (Number.isFinite(effect.amount) && effect.amount > 0 ? Math.max(0, Math.min(1, effect.amount)) : 0.5)
  return {
    ...(current ?? {}),
    mode: current?.mode ?? 'monotone',
    density,
    noiseSize: current?.noiseSize ? [current.noiseSize[0], current.noiseSize[1]] : [4, 4],
    seed: current?.seed ?? 1,
    ...(current?.secondaryColor !== undefined ? { secondaryColor: current.secondaryColor } : {}),
  }
}

export function patchNoiseSettings(effect: Effect, mutate: (noise: NoiseSettings) => void) {
  const next = noiseSettings(effect)
  mutate(next)
  next.density = Math.max(0, Math.min(1, Number.isFinite(next.density) ? next.density : 0.5))
  next.noiseSize = [
    Math.max(0.001, Math.min(10000, next.noiseSize[0])),
    Math.max(0.001, Math.min(10000, next.noiseSize[1])),
  ]
  if (next.seed !== undefined) next.seed = Math.max(0, Math.round(next.seed))
  if (next.mode !== 'duotone') delete next.secondaryColor
  effect.noise = next
  // `amount` is still read by the shader/CPU noise path; mirror density so
  // editing either representation never drifts from the rendered grain.
  effect.amount = next.density
}
