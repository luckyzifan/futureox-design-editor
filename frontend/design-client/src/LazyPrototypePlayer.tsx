import { lazy, Suspense, type ComponentProps } from 'react'

const PrototypePlayer = lazy(async () => ({
  default: (await import('./PrototypePlayer')).PrototypePlayer,
}))

export function LazyPrototypePlayer(props: ComponentProps<typeof PrototypePlayer>) {
  return <Suspense fallback={null}><PrototypePlayer {...props} /></Suspense>
}
