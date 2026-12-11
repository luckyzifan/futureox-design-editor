// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DocumentOpening, documentOpeningSuppressesCanvasLoading, openingMatches, useDocumentOpening } from './document-opening'

let mount: HTMLDivElement
let root: Root
let opening: ReturnType<typeof useDocumentOpening>

function Harness() {
  opening = useDocumentOpening()
  return <DocumentOpening activity={opening.activity} english />
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  act(() => root.render(<Harness />))
})

afterEach(() => {
  act(() => root.unmount())
  mount.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const overlay = () => mount.querySelector<HTMLElement>('[data-testid=document-opening]')
const progress = () => mount.querySelector('[role=progressbar]')
const scope = { document: {}, pageId: 'page', epoch: 1 }

test('one indicator spans file reading, adoption and the accepted canvas frame', () => {
  let token = 0
  act(() => { token = opening.begin('import') })
  const element = overlay()
  expect(element?.dataset.phase).toBe('reading')
  expect(progress()?.getAttribute('aria-valuenow')).toBe('0')
  act(() => opening.settle(token, 'ready'))
  expect(overlay()?.dataset.phase).toBe('reading')
  act(() => {
    opening.canvas(token, scope)
    opening.cancelReading(token)
  })
  expect(overlay()).toBe(element)
  expect(overlay()?.dataset.phase).toBe('canvas')
  expect(progress()?.getAttribute('aria-valuenow')).toBe('1')
  act(() => opening.settle(token, 'ready'))
  expect(overlay()).toBe(element)
  expect(progress()?.getAttribute('aria-valuenow')).toBe('2')
  act(() => vi.advanceTimersByTime(180))
  expect(overlay()).toBeNull()
})

test('a superseded import or its exit timer cannot close a newer opening', () => {
  let first = 0
  let second = 0
  act(() => {
    first = opening.begin('import')
    opening.canvas(first, scope)
    opening.settle(first, 'ready')
  })
  act(() => { second = opening.begin('open') })
  act(() => {
    opening.cancelReading(first)
    opening.settle(first, 'failed')
    opening.settle(first, 'ready')
    vi.advanceTimersByTime(180)
  })
  expect(overlay()?.dataset.phase).toBe('reading')
  expect(progress()?.getAttribute('aria-valuetext')).toBe('Opening design')
  act(() => opening.settle(second, 'failed'))
  expect(overlay()).toBeNull()
})

test('the opening frame must belong to the same snapshot, page, and edit session', () => {
  expect(openingMatches(scope, { ...scope })).toBe(true)
  expect(openingMatches(scope, { ...scope, document: {} })).toBe(false)
  expect(openingMatches(scope, { ...scope, epoch: 2 })).toBe(false)
  expect(openingMatches(scope, { ...scope, pageId: 'another' })).toBe(false)
})

test('global opening overlay keeps inner canvas drawing placeholders suppressed throughout ready exit fade', () => {
  expect(documentOpeningSuppressesCanvasLoading(opening.activity)).toBe(false)
  let token = 0
  act(() => { token = opening.begin('import') })
  expect(documentOpeningSuppressesCanvasLoading(opening.activity)).toBe(true)
  act(() => opening.canvas(token, scope))
  expect(documentOpeningSuppressesCanvasLoading(opening.activity)).toBe(true)
  act(() => opening.settle(token, 'ready'))
  expect(overlay()?.dataset.phase).toBe('ready')
  expect(documentOpeningSuppressesCanvasLoading(opening.activity)).toBe(true)
  act(() => vi.advanceTimersByTime(180))
  expect(overlay()).toBeNull()
  expect(documentOpeningSuppressesCanvasLoading(opening.activity)).toBe(false)
})
