import { useRef } from 'react'

/** Keep a mutable per-mount owner without rebuilding it on every camera tick. */
export function useLazyRef<T>(create: () => T) {
  const ref = useRef<{ current: T } | null>(null)
  if (ref.current === null) ref.current = { current: create() }
  return ref.current
}
