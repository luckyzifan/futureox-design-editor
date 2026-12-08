import { describe, expect, test } from 'vitest'
import { PEN_PRIORITY_WINDOW_MS, PenPriority, TouchContacts, decidePointerDown, pointerKind } from './pointer-gestures'

describe('pointerKind', () => {
  test('separates pen, touch, mouse and unknown pointers', () => {
    expect(pointerKind('pen')).toBe('pen')
    expect(pointerKind('touch')).toBe('touch')
    expect(pointerKind('mouse')).toBe('mouse')
    // Synthetic events without pointerType must not become pen or touch.
    expect(pointerKind('')).toBe('other')
    expect(pointerKind(undefined)).toBe('other')
    expect(pointerKind(null)).toBe('other')
  })
})

describe('PenPriority', () => {
  test('opens a suppression window from the last pen down, move or up', () => {
    const priority = new PenPriority(800)
    expect(priority.active(0)).toBe(false)
    priority.note('pen', 1_000)
    expect(priority.active(1_000)).toBe(true)
    expect(priority.active(1_799)).toBe(true)
    expect(priority.active(1_800)).toBe(false)
    priority.note('pen', 1_600)
    expect(priority.active(2_399)).toBe(true)
    expect(priority.active(2_400)).toBe(false)
  })

  test('ignores non-pen pointers and non-finite timestamps', () => {
    const priority = new PenPriority(500)
    priority.note('touch', 10)
    priority.note('mouse', 10)
    priority.note('pen', Number.NaN)
    expect(priority.active(10)).toBe(false)
    priority.note('pen', 20)
    priority.note('touch', 30)
    expect(priority.active(100)).toBe(true)
    expect(priority.active(520)).toBe(false)
  })

  test('fails closed when a timestamp cannot be compared with the window', () => {
    const priority = new PenPriority(800)
    priority.note('pen', 5_000)
    expect(priority.active(Number.NaN)).toBe(true)
    // A clock that reports a much earlier value cannot prove the pen is idle.
    expect(priority.active(0)).toBe(false)
  })

  test('defaults to the shared suppression constant and resets', () => {
    expect(new PenPriority().windowMs).toBe(PEN_PRIORITY_WINDOW_MS)
    expect(PEN_PRIORITY_WINDOW_MS).toBe(800)
    const priority = new PenPriority()
    priority.note('pen', 10)
    priority.reset()
    expect(priority.active(10)).toBe(false)
    expect(() => new PenPriority(-1)).toThrow(RangeError)
  })
})

describe('decidePointerDown', () => {
  const touch = (over: Partial<Parameters<typeof decidePointerDown>[0]> = {}) =>
    decidePointerDown({ pointerType: 'touch', isPrimary: true, hasOwner: false, touchCount: 1, penActive: false, ...over })

  test('a pen always reaches the stroke path, primary or not', () => {
    expect(decidePointerDown({ pointerType: 'pen', isPrimary: true, hasOwner: true, touchCount: 1, penActive: true })).toEqual({ action: 'stroke' })
    expect(decidePointerDown({ pointerType: 'pen', isPrimary: false, hasOwner: false, touchCount: 0, penActive: true })).toEqual({ action: 'stroke' })
  })

  test('mouse and unknown pointers keep the legacy path', () => {
    for (const pointerType of ['mouse', '', undefined]) {
      expect(decidePointerDown({ pointerType, isPrimary: true, hasOwner: true, touchCount: 0, penActive: true })).toEqual({ action: 'ignore' })
    }
  })

  test('a single finger draws touch-only when no pen is active', () => {
    expect(touch()).toEqual({ action: 'stroke' })
    expect(touch({ isPrimary: false })).toEqual({ action: 'stroke' })
  })

  test('a single finger inside the pen window is a palm', () => {
    expect(touch({ penActive: true })).toEqual({ action: 'blocked', reason: 'palm' })
    // The palm rejection applies whether or not a stroke already owns input.
    expect(touch({ penActive: true, hasOwner: true })).toEqual({ action: 'blocked', reason: 'palm' })
  })

  test('an owner still blocks a second stroke outside the pen window', () => {
    expect(touch({ hasOwner: true })).toEqual({ action: 'blocked', reason: 'owner' })
  })

  test('two fingers are a pinch, even inside the pen window', () => {
    expect(touch({ touchCount: 2 })).toEqual({ action: 'pinch' })
    expect(touch({ touchCount: 2, penActive: true })).toEqual({ action: 'pinch' })
    expect(touch({ touchCount: 3, isPrimary: false })).toEqual({ action: 'pinch' })
  })
})

describe('TouchContacts', () => {
  test('tracks contacts in press order and ignores extra fingers for the pair', () => {
    const contacts = new TouchContacts()
    expect(contacts.pair()).toBeUndefined()
    contacts.add(7, { x: 10, y: 10 })
    expect(contacts.count()).toBe(1)
    expect(contacts.pair()).toBeUndefined()
    contacts.add(9, { x: 30, y: 50 })
    contacts.add(11, { x: 90, y: 90 })
    expect(contacts.count()).toBe(3)
    expect(contacts.ids()).toEqual([7, 9])
    expect(contacts.pair()).toEqual([{ x: 10, y: 10 }, { x: 30, y: 50 }])
    expect(contacts.move(9, { x: 40, y: 60 })).toBe(true)
    expect(contacts.pair()).toEqual([{ x: 10, y: 10 }, { x: 40, y: 60 }])
    expect(contacts.move(99, { x: 0, y: 0 })).toBe(false)
    expect(contacts.remove(7)).toBe(true)
    expect(contacts.remove(7)).toBe(false)
    expect(contacts.ids()).toEqual([9, 11])
    expect(contacts.has(7)).toBe(false)
    contacts.clear()
    expect(contacts.count()).toBe(0)
  })

  test('pair snapshots never alias live contact positions', () => {
    const contacts = new TouchContacts()
    contacts.add(1, { x: 0, y: 0 })
    contacts.add(2, { x: 10, y: 0 })
    const start = contacts.pair()!
    contacts.move(1, { x: 100, y: 100 })
    expect(start).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }])
  })
})
