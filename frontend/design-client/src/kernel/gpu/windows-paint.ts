// Private pipeline keys. All packets and bindings keep their original mode 2.
export const WINDOWS_FILL = 100
export const WINDOWS_IMAGE = 101
export const WINDOWS_SOLID = 102

/** Split the managed paint entry before DXC inlines image filtering into
 * the gradient program. Keep the common setup and mask verbatim. Only
 * remove the branch the draw's paint kind proves unreachable. */
export function withWindowsPaint(source: string, solidOnly = false) {
  const guard = 'if(mode==2||mode==16){'
  const start = source.indexOf(guard)
  if (start < 0 || start !== source.lastIndexOf(guard) || /\bmode\s*==\s*10[012]\b/.test(source)) return
  const end = source.indexOf('return result;}', start)
  if (end < 0) return
  const body = source.slice(start + guard.length, end + 'return result;}'.length)
  const fill = body.indexOf('let sketch=kind==1&&u(49).w==-1.;')
  const image = body.indexOf('if(kind==3){')
  const mask = body.indexOf('if(u(46).w>0.5){paint=round(paint*255.)/255.;}')
  if (!(fill > 0 && image > fill && mask > image)) return
  const setup = body.slice(0, fill)
  const color = body.slice(fill, image)
  const bitmap = body.slice(image, mask)
  const finish = body.slice(mask)
  const fills = 'let sketch=kind==1&&u(49).w==-1.;' +
    'if(sketch){paint=sketchGradientPaint(q);}' +
    '{if(kind==0){paint=mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(60).y)),vec4<f32>(opacity));}' +
    'if(!sketch&&(kind==1||kind==2||kind==4||kind==5)){paint=mulRN4(linearGradient(p),vec4<f32>(opacity));}}'
  if (!setup.includes('let kind=i32(u(7).x);') || color.replace(/\s+/g, '') !== fills.replaceAll(' ', '') ||
      !bitmap.includes('linearImage(p)') || !finish.includes('if(mode==16)')) return
  // Do not discard any trailing work added outside the image conditional.
  let depth = 0
  for (let i = bitmap.indexOf('{'); i < bitmap.length; i++) {
    if (bitmap[i] === '{') depth++
    if (bitmap[i] === '}' && --depth === 0 && bitmap.slice(i + 1).trim()) return
  }
  if (depth !== 0) return
  const entry = (mode: number, paint: string) => `if(mode==${mode}){${setup}${paint}${finish}\n`
  if (!solidOnly) return source.slice(0, start) + entry(WINDOWS_FILL, color) + entry(WINDOWS_IMAGE, bitmap) + source.slice(start)
  // The validated kind-zero arm retains both round-to-nearest operations.
  const solid = color.slice(color.indexOf('if(kind==0)'), color.indexOf('if(!sketch'))
  if (!solid.startsWith('if(kind==0)') || !solid.trimEnd().endsWith('}')) return
  return source.slice(0, start) + entry(WINDOWS_SOLID, solid) + source.slice(start)
}
export function windowsPaintModes(modes: Set<number>, split?: boolean) {
  if (!split || !modes.has(2)) return modes
  // Keep the scene's demand set intact for independent filter preparation.
  const result = new Set<number>()
  for (const mode of modes) {
    if (mode === 2) result.add(WINDOWS_FILL).add(WINDOWS_IMAGE)
    else result.add(mode)
  }
  return result
}
