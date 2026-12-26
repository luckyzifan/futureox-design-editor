// Private pipeline key only. Uniforms, packets and draw accounting keep mode 25.
export const WINDOWS_NORMAL_BACKDROP = 99

/** Derive the managed replacement from the shipped shader, including coverage,
 * knockout and backdrop-base rounding. Only the over() selector is constant.
 * Keep the generic mode on source drift or if the private key becomes occupied. */
export function withNormalBackdrop(source: string): string | undefined {
  const guard = 'if(mode==25){'
  const blend = 'over(dst,src,i32(u(4).y))'
  const needle = 'let value=addRN4(' + blend
  const at = source.indexOf(needle)
  if (at < 0 || at !== source.lastIndexOf(needle) || /\bmode\s*==\s*99\b/.test(source)) return
  const start = source.lastIndexOf('\n', at) + 1
  const end = source.indexOf('\n', at)
  if (end < 0) return
  const line = source.slice(start, end).trim()
  if (!line.startsWith(guard) || !line.endsWith('return value;}') ||
      line.indexOf(blend) !== line.lastIndexOf(blend)) return
  const normal = line.replace(guard, `if(mode==${WINDOWS_NORMAL_BACKDROP}){`).replace(blend, 'over(dst,src,0)')
  return source.slice(0, start) + normal + '\n' + source.slice(start)
}
