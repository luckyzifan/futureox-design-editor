// The straight RGBA8 round trip on each CPU tap maps a premultiplied
// channel to min(channel, alpha). Bright glass rims can exceed alpha.
// Apply this identity before the spatial sum, never to the final average.
// WGSL and GLSL share this unsigned expression. Software uses other taps.
export function windowsByteResolve(source: string, windows: boolean, managed: boolean) {
  if (!windows || managed) return source
  const raw = 'return figmaQuarterSum(a+b+c+d);'
  const start = source.indexOf('figmaDevicePair(')
  const offset = source.indexOf(raw)
  if (start < 0 || offset < start || offset !== source.lastIndexOf(raw) ||
      source.indexOf('figmaSpatialResolve(', start) <= offset) {
    throw Error('Unexpected Windows byte resolve shader')
  }
  return source.replace(raw, 'return figmaQuarterSum(min(a,a.wwww)+min(b,b.wwww)+min(c,c.wwww)+min(d,d.wwww));')
}
