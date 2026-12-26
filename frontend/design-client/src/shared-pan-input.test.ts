import { expect, test } from 'vitest'
import { dispatchCapturedPan } from './canvas-interaction-kinds'

test('the live camera consumes only the owning Mac left-button pan before the next animation frame', () => {
  const drag = { kind: 'pan', pointerId: 2, page: 'a', session: 7 }
  const event = { pointerType: 'mouse', pointerId: 2, buttons: 1 }
  const editor = { state: { page: 'a' }, sessionGeneration: 7 }
  expect(dispatchCapturedPan(drag, event, editor, 'darwin')).toBe(true)
  for (const delta of [{ page: 'b' }, { session: 8 }, { kind: 'move' }, { rightClickPan: true }, { sourceTap: true }])
    expect(dispatchCapturedPan({ ...drag, ...delta }, event, editor, 'darwin')).toBe(false)
  for (const delta of [{ pointerId: 3 }, { buttons: 0 }, { buttons: 2 }, { pointerType: 'touch' }, { pointerType: 'pen' }])
    expect(dispatchCapturedPan(drag, { ...event, ...delta }, editor, 'darwin')).toBe(false)
  expect(dispatchCapturedPan(drag, event, editor)).toBe(false)
  expect(dispatchCapturedPan(drag, event, editor, 'linux')).toBe(false)
})
