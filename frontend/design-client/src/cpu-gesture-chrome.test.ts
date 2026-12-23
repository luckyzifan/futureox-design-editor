import { expect, test } from 'vitest'
import { cpuGestureChromeHoldsLiveDocument } from './cpu-gesture-chrome'
import { blank } from './model'

const live = blank('live')
const shown = blank('shown')
const drag = { kind: 'move', moved: true, session: 2, page: 'page' }
const hold = { session: 2, page: 'page', selection: ['a'] }
const base = {
  presented: { document: shown, epoch: 2, pageId: 'page', preview: false, computeBackend: 'cpu' as const },
  liveDocument: live, page: 'page', session: 2, selection: ['a'],
  ownedDrag: drag, hold,
}

test('CPU gesture chrome follows the live document while retained presentation lags', () => {
  expect(cpuGestureChromeHoldsLiveDocument(base)).toBe(true)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: { ...drag, moved: false }, hold: null })).toBe(false)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: { ...drag, kind: 'marquee' }, hold: null })).toBe(false)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, presented: { ...base.presented, computeBackend: 'webgpu' as never } })).toBe(false)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, page: 'other' })).toBe(false)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, selection: ['b'], ownedDrag: null })).toBe(false)
})

test('CPU gesture hold survives release and undo until the matching presentation arrives', () => {
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: null })).toBe(true)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: null, presented: { ...base.presented, document: live } })).toBe(false)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: null, presented: { ...base.presented, document: live, preview: true } })).toBe(true)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: null, hold: null })).toBe(false)
  expect(cpuGestureChromeHoldsLiveDocument({ ...base, ownedDrag: null, hold: { ...hold, session: 1 } })).toBe(false)
})
