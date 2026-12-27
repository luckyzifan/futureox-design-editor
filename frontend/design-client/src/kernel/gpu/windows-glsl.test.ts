import { describe, expect, test } from 'vitest'
import { rectangleAreaGlsl } from './area-shader'
import { fixedGlFragment, fixedGlMode, integerRectangle, windowsFragment } from './windows-glsl'
import vector from './vector.glsl?raw'
import sampling from './sampling.glsl?raw'

describe('Windows ANGLE compositor specialization', () => {
  test('only the component of the uniform is selected in scalar code', () => {
    const source = windowsFragment(vector)
    expect(source).toContain('uniformLane(u[52u+index/4u],int(index%4u))')
    expect(source).toContain('uniformLane(u[slot/4],int(slot%4))')
    expect(source).not.toMatch(/\bu\[[^\]\n]+\]\[/)
    expect(source.match(/float uniformLane\(/g)).toHaveLength(1)
    expect(windowsFragment('return local[channel];')).toBe('return local[channel];')
  })

  test('integer samples preserve the managed four-texel corner and rounding rules', () => {
    const source = windowsFragment(vector)
    expect(sampling).toContain('return bsCorner4(a,b,c,d);')
    for (const mode of [0, 3, 14]) {
      const shader = fixedGlFragment(source, mode)
      expect(shader).toContain('return bsCorner4(at(tex,p,r),at(tex,p+vec2(1,0),r),at(tex,p+vec2(0,1),r),at(tex,p+vec2(1,1),r))')
      expect(shader).toContain('corner(sourceA,p,u[1])')
      expect(shader.slice(shader.indexOf('vec4 analyticDisplayColor(')))
        .toBe(source.slice(source.indexOf('vec4 analyticDisplayColor(')))
    }
    const normal = fixedGlFragment(source, 3)
    expect(normal).toContain('opacity=mulRN(opacity,at(sourceC,p,u[3]).a)')
    expect(normal).toContain('over(corner(sourceB,p,u[2]),src,0)')
    expect(fixedGlFragment(source, 2)).toContain('mulRN4(paint,vec4(at(sourceA,p,u[1]).a))')
    expect(() => fixedGlFragment(source, 11)).toThrow()
    expect(() => fixedGlFragment('', 0)).toThrow()
  })

  test('fractional origins, blend variants, large coordinates and byte paints stay generic', () => {
    const u = new Float32Array(256)
    u.set([-120, 8, 64, 40])
    for (const mode of [0, 3, 14]) {
      u[16] = mode
      expect(fixedGlMode(u)).toBe(mode)
      for (const slot of mode === 3 ? [0, 1, 4, 5, 8, 9, 17] : [0, 1, 4, 5]) {
        const old = u[slot]
        for (const value of [1.25, -2.5, 2 ** 23, NaN]) {
          u[slot] = value
          expect(fixedGlMode(u)).toBeUndefined()
        }
        u[slot] = old
      }
    }
    u[3] = 40.5
    expect(fixedGlMode(u)).toBeUndefined()
    u[16] = 2
    expect(fixedGlMode(u)).toBe(2)
    for (const slot of [28, 187]) {
      u[slot] = 1
      expect(fixedGlMode(u)).toBeUndefined()
      u[slot] = 0
    }
  })

  test('padded integer rectangles require all endpoint limbs, including low bits, to be zero', () => {
    const data = new Float32Array(32)
    data.set([1, 0, 14, 18, 1, 13, 0, 0, 1, 17, 0, 0], 4)
    expect(integerRectangle(data, 4)).toBe(true)
    expect(integerRectangle(data.subarray(0, 31), 4)).toBe(false)
    for (const slot of [0, 6, 7, 10, 11, ...Array.from({ length: 16 }, (_, i) => 12 + i)]) {
      const changed = data.slice()
      changed[4 + slot] = slot === 0 ? 4 : 1
      expect(integerRectangle(changed, 4)).toBe(false)
    }
    expect(rectangleAreaGlsl(true)).toContain('pixel.x>=int(xr.x)&&pixel.x<int(xr.y)&&pixel.y>=int(yr.x)&&pixel.y<int(yr.y)')
    expect(rectangleAreaGlsl(false)).toContain('return cvProduct(x,y);')
  })
})
