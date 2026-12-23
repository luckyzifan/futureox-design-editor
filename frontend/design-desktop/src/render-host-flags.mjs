/** Host-owned Rust kernel opt-in flags. The renderer can only display these
 * trusted host environment bits; renderer storage, documents and callers can
 * never enable them. Keep this list in sync with
 * `RUST_KERNEL_OPT_IN_FLAGS` in frontend/design-client/src/kernel/render-flag-policy.ts. */
export const RUST_KERNEL_OPT_IN_FLAGS = Object.freeze([
  'FUTUREOX_CUDA_PREVIEW',
  'FUTUREOX_LINE_BASIS_STRICT',
  'FUTUREOX_PARALLEL_TILE_GEOMETRY',
])
export const RUST_KERNEL_FLAG_ARGUMENT_PREFIX = '--desktop-rust-kernel-flag='

/** Strict opt-in: only the exact string `'1'` enables a Rust kernel flag. */
export function selectHostRustKernelFlags(env = process.env) {
  return RUST_KERNEL_OPT_IN_FLAGS.filter(flag => env?.[flag] === '1')
}

export function hostRustKernelFlagArguments(flags) {
  if (!Array.isArray(flags) || flags.some((flag, index) =>
    typeof flag !== 'string' || !RUST_KERNEL_OPT_IN_FLAGS.includes(flag) || flags.indexOf(flag) !== index))
    throw new TypeError('Invalid host Rust kernel flag selection')
  return flags.map(flag => `${RUST_KERNEL_FLAG_ARGUMENT_PREFIX}${flag}`)
}
