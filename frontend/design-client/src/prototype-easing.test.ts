import { expect, test } from 'vitest'
import { blank, node } from './model'
import { emptySystem } from './design-system'
import { binfmt_decode, binfmt_encode } from './generated/design-kernel/design_kernel'
import { prototypeEase, prototypeEvent, initialPrototype, type PrototypeAction } from './prototype'

test('prototype easing maps time through the kernel curve set', () => {
  expect(prototypeEase(undefined, 0.5)).toBe(0.5)
  expect(prototypeEase('linear', 0.25)).toBe(0.25)
  expect(prototypeEase('ease-in', 0.5)).toBeLessThan(0.5)
  expect(prototypeEase('ease-out', 0.5)).toBeGreaterThan(0.5)
  const inout = prototypeEase('ease-in-out', 0.5)
  expect(inout).toBeCloseTo(0.5, 3)
  // cubic anchors: ease-in-out at t=0.25 sits below the diagonal
  expect(prototypeEase('ease-in-out', 0.25)).toBeLessThan(0.25)
  // boundaries are exact and never exceed the sampler domain
  expect(prototypeEase('ease-in', 0)).toBe(0)
  expect(prototypeEase('spring', 1)).toBe(1)
  // the default animation spring settles near 1 without leaving [0,1]+overshoot
  const settled = prototypeEase('spring', 0.999)
  expect(Math.abs(settled - 1)).toBeLessThan(0.35)
})

test('prototype events carry the easing curve into the transition state', () => {
  const d = blank()
  const a = node('frame', 0, 0, 100, 100),
    b = node('frame', 120, 0, 100, 100)
  d.nodes[a.id] = a
  d.nodes[b.id] = b
  d.pages[0].children = [a.id, b.id]
  d.prototype = {
    interactions: {
      [a.id]: [
        {
          trigger: 'click',
          actions: [
            {
              kind: 'navigate',
              target: b.id,
              durationMs: 400,
              easingCurve: 'ease-in-out',
            },
          ],
        },
      ],
    },
  }
  const state = prototypeEvent(d, initialPrototype(d), a.id, 'click')
  expect(state.transitionMs).toBe(400)
  expect(state.transitionEasing).toBe('ease-in-out')
  expect(state.current).toBe(b.id)
})

test('native documents preserve motion variables, and the player resolves their values', () => {
  const d = blank()
  const start = node('frame', 0, 0, 100, 100), end = node('frame', 120, 0, 100, 100)
  d.nodes = { [start.id]: start, [end.id]: end }
  d.pages[0].children = [start.id, end.id]
  d.schemaVersion = 36
  d.designSystem = emptySystem()
  d.designSystem.collections.motion = { name: 'Motion', modes: ['Value'], defaultMode: 'Value' }
  d.designSystem.variables.timing = { kind: 'timing', name: 'Timing', collection: 'motion', values: { Value: 240 } }
  d.designSystem.variables.curve = { kind: 'easing', name: 'Easing', collection: 'motion', values: { Value: 'cubic-bezier(0.42, 0, 1, 1)' } }
  d.prototype = { interactions: { [start.id]: [{ trigger: 'click', actions: [{
    kind: 'navigate', target: end.id, transitionStyle: 'dissolve', transitionDurationVar: 'timing', transitionEasingVar: 'curve',
  }] }] } }
  const decoded = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(d)))) as typeof d
  expect(decoded.designSystem?.variables).toEqual(d.designSystem.variables)
  const state = prototypeEvent(decoded, initialPrototype(decoded), start.id, 'click')
  expect(state).toMatchObject({ current: end.id, transitionMs: 240, transitionEasing: 'cubic-bezier(0.42, 0, 1, 1)' })
  expect(prototypeEase(state.transitionEasing, 0.5)).toBeCloseTo(prototypeEase('ease-in', 0.5), 4)
  expect(() => binfmt_encode(JSON.stringify({ ...d, schemaVersion: 35 }))).toThrow()
  d.designSystem.variables.curve.values.Value = 'cubic-bezier(2, 0, 1, 1)'
  expect(() => binfmt_encode(JSON.stringify(d))).toThrow()
})

test('spring playback uses the saved velocity and settles automatically only for omitted durations (#6673)', () => {
  const d = blank()
  d.schemaVersion = 44
  const a = node('frame', 0, 0, 100, 100), b = node('frame', 120, 0, 100, 100)
  d.nodes = { [a.id]: a, [b.id]: b }
  d.pages[0].children = [a.id, b.id]
  d.designSystem = emptySystem()
  d.designSystem.collections.motion = { name: 'Motion', modes: ['Day'], defaultMode: 'Day' }
  d.designSystem.variables.time = { kind: 'timing', name: 'Time', collection: 'motion', values: { Day: 420 } }
  d.designSystem.variables.ease = { kind: 'easing', name: 'Ease', collection: 'motion', values: { Day: 'slow-spring' } }
  const play = (motion: Partial<PrototypeAction>) => {
    d.prototype = { interactions: { [a.id]: [{ trigger: 'click', actions: [
      { kind: 'navigate', target: b.id, transitionStyle: 'dissolve', ...motion },
    ] }] } }
    const decoded = JSON.parse(binfmt_decode(binfmt_encode(JSON.stringify(d)))) as typeof d
    return prototypeEvent(decoded, initialPrototype(decoded), a.id, 'click')
  }
  const spring = { easingCurve: 'custom-spring', springParams: { mass: 1, stiffness: 100, damping: 10, initialVelocity: -4 } } as const
  expect(play(spring)).toMatchObject({ current: b.id, transitionMs: 1594, transitionSpringParams: spring.springParams })
  expect(play({ easingCurve: 'spring', springPreset: 'slow' }).transitionMs).toBe(1355)
  expect(play({ transitionEasingVar: 'ease' }).transitionMs).toBe(1355)
  expect(play({ ...spring, transitionDurationVar: 'time' }).transitionMs).toBe(420)
  expect(play({ ...spring, durationMs: 450 }).transitionMs).toBe(450)
  expect(play({ ...spring, durationMs: 0 }).transitionMs).toBe(0)
  expect(play({ ...spring, transitionStyle: 'none' }).transitionMs).toBe(0)
  expect(play({ easingCurve: 'linear' }).transitionMs).toBe(300)
  expect(() => play({ ...spring, springParams: { ...spring.springParams, initialVelocity: -1000001 } })).toThrow()
})

test('a Back link may inherit the arrival spring or declare its own (#6673)', () => {
  const d = blank()
  const a = node('frame', 0, 0, 100, 100), b = node('frame', 120, 0, 100, 100)
  d.nodes = { [a.id]: a, [b.id]: b }
  d.pages[0].children = [a.id, b.id]
  const params = { mass: 1, stiffness: 100, damping: 10, initialVelocity: -4 }
  d.prototype = { interactions: {
    [a.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: b.id, transitionStyle: 'dissolve',
      easingCurve: 'spring', durationMs: 450, springParams: params }] }],
    [b.id]: [
      { trigger: 'click', actions: [{ kind: 'back' }] },
      { trigger: 'hover', actions: [{ kind: 'back', easingCurve: 'slow-spring' }] },
    ],
  } }
  const arrived = prototypeEvent(d, initialPrototype(d), a.id, 'click')
  expect(prototypeEvent(d, arrived, b.id, 'click')).toMatchObject({
    current: a.id, transitionMs: 450, transitionEasing: 'spring', transitionSpringParams: params,
  })
  const own = prototypeEvent(d, arrived, b.id, 'hover')
  expect(own).toMatchObject({ current: a.id, transitionMs: 1355, transitionEasing: 'slow-spring' })
  expect(own.transitionSpringParams).toBeUndefined()
})
