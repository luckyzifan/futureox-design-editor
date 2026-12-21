export type PrototypeScrollOffset = { left: number; top: number }

type ScrollHistoryState = {
  current: string
  history: string[]
  navigation?: { preserveScroll: boolean }
}

export type ScrollHistoryTransition = {
  stack: PrototypeScrollOffset[]
  scroll: PrototypeScrollOffset
}

const copy = (offset: PrototypeScrollOffset): PrototypeScrollOffset => ({ left: offset.left, top: offset.top })

/** Keep one saved scroll offset per frame on the Back history stack. Forward
 * navigation stores the departing offset; Back restores the popped frame's
 * offset instead of the current screen's scroll position. */
export function applyScrollHistoryTransition(
  stack: readonly PrototypeScrollOffset[],
  previous: ScrollHistoryState,
  next: ScrollHistoryState,
  departing: PrototypeScrollOffset,
): ScrollHistoryTransition {
  let nextStack = stack.map(copy)
  const popped = next.history.length < previous.history.length
  let restored: PrototypeScrollOffset | undefined
  if (popped) {
    const count = previous.history.length - next.history.length
    for (let index = 0; index < count; index++) {
      const value = nextStack.pop()
      if (value) restored = value
    }
  } else {
    const grew = next.history.length > previous.history.length
    const stepped = next.history.length === previous.history.length &&
      next.current !== previous.current &&
      next.navigation?.preserveScroll === true
    if (grew || stepped) nextStack.push(copy(departing))
  }
  while (nextStack.length > next.history.length) nextStack.shift()
  const preserve = next.navigation?.preserveScroll === true
  const scroll = !preserve
    ? { left: 0, top: 0 }
    : popped
      ? copy(restored ?? departing)
      : copy(departing)
  return { stack: nextStack, scroll }
}
