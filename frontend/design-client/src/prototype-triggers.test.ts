import { expect, test } from 'vitest'
import { applyPrototypePointer, interactionMatches, normalizePrototypeKey } from './prototype-triggers'

test('drag, keyboard and mouse down or up are separate from hover and press ends', () => {
  expect(normalizePrototypeKey('a')).toBe('A')
  expect(normalizePrototypeKey('Enter')).toBe('Enter')
  expect(normalizePrototypeKey(' ')).toBe('Space')
  expect(normalizePrototypeKey('Gamepad:01')).toBeUndefined()
  expect(normalizePrototypeKey('Gamepad:0')).toBe('Gamepad:0')
  expect(interactionMatches({ trigger: 'key', key: 'Enter' }, 'key', 'Enter', false)).toBe(true)
  expect(interactionMatches({ trigger: 'key', key: 'Enter' }, 'key', 'a', false)).toBe(false)
  expect(interactionMatches({ trigger: 'click' }, 'click', undefined, false)).toBe(true)

  let gesture = null as ReturnType<typeof applyPrototypePointer>['gesture']
  let suppress = false
  const cues: string[] = []
  const step = (event: Parameters<typeof applyPrototypePointer>[2]) => {
    const next = applyPrototypePointer(gesture, suppress, event)
    gesture = next.gesture
    suppress = next.suppressClick
    cues.push(...next.cues.map(cue => `${cue.trigger}:${cue.phase}`))
  }
  step({ type: 'down', id: 'hot', x: 0, y: 0 })
  step({ type: 'move', id: 'hot', x: 3, y: 0 })
  step({ type: 'up', id: 'hot' })
  step({ type: 'click', id: 'hot' })
  expect(cues).toEqual([
    'mouse-down:run', 'while-pressing:run', 'mouse-up:run', 'while-pressing:end', 'click:run',
  ])
  cues.length = 0
  step({ type: 'down', id: 'hot', x: 0, y: 0 })
  step({ type: 'move', id: 'hot', x: 5, y: 0 })
  step({ type: 'up', id: 'hot' })
  step({ type: 'click', id: 'hot' })
  expect(cues).toEqual([
    'mouse-down:run', 'while-pressing:run', 'drag:run', 'mouse-up:run', 'while-pressing:end',
  ])
  cues.length = 0
  step({ type: 'enter', id: 'hot' })
  step({ type: 'leave', id: 'hot' })
  expect(cues).toEqual(['hover:run', 'while-hovering:run', 'leave:run', 'while-hovering:end'])
})
